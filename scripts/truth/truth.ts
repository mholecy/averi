import { parseInputShown, parseTouchableRegion } from '../../src/adapters/android-wm.js';
import { AXIS_BY_CLASS } from '../../src/adapters/android-tree-dialect.js';
import { sameRect, type ScrollAxis } from '../../src/adapters/types.js';
import type { Platform, SourceKind } from '../differential/corpus.js';
import { DRAWN, pct, type CatalogField, type CatalogForm, type CellTruth, type Direction, type ControlTruth, type Geometry, type Insets, type LabState, type NavigationMode, type ProbeEvent, type Rect, type Situation, type TargetTruth } from './schema.js';

/**
 * A rule that averi is judged by is restated here, never imported, so that a change to averi's cannot move the truth
 * with it. Only a reading of a source's own words is imported from src.
 */

/** In the tree's units. */
export const TOUCH_SLACK = 2;

export function probePoint(frame: Rect): { x: number; y: number } {
  return { x: Math.round(frame.x + frame.width / 2), y: Math.round(frame.y + frame.height / 2) };
}

export const within = (p: { x: number; y: number }, r: Rect) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

export const nearPoint = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.abs(p.x - q.x) <= TOUCH_SLACK && Math.abs(p.y - q.y) <= TOUCH_SLACK;

export function situationOf(frame: Rect | undefined, s: LabState, form: CatalogForm, own: { tag: string; inSheet: boolean }, panels: readonly Rect[] = []): Situation {
  if (frame === undefined) return 'not-rendered';
  const cy = frame.y + frame.height / 2;
  if (cy < 0 || cy >= s.screen.height) return 'off-screen';
  const sheet = s.frames.sheet;
  if (!own.inSheet && form.picker?.open === true && sheet !== undefined && cy >= sheet.y) return 'presented-over';
  const k = s.keyboard?.visible === true ? s.keyboard.frame : undefined;
  if (k !== undefined && frame.y >= k.y) return 'under-keyboard';
  if (k !== undefined && frame.y + frame.height > k.y) return 'covered';
  if (panels.some((p) => within({ x: frame.x + frame.width / 2, y: cy }, p))) return 'under-keyboard';
  if (panels.some((p) => intersect(frame, p) !== null)) return 'covered';
  const bar = s.frames[`${form.submit.tag}.bar`];
  if (form.submit.pinned === true && own.tag !== form.submit.tag && bar !== undefined && within({ x: frame.x + frame.width / 2, y: cy }, bar)) return 'covered';
  return 'open';
}

export type AssertElement = { id: string } | { text: string } | { label: string };
export const elementOf = (t: Pick<TargetTruth, 'id' | 'text' | 'label'>): AssertElement =>
  t.text !== undefined ? { text: t.text } : t.label !== undefined ? { label: t.label } : { id: t.id };
export const selectorOf = (t: Pick<TargetTruth, 'id' | 'text' | 'label'>) => {
  const e = elementOf(t);
  return 'text' in e ? `text:"${e.text}"` : 'label' in e ? `label:"${e.label}"` : `id:"${e.id}"`;
};

export const decodeXml = (v: string) =>
  v.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()],
  );
const spaced = (v: string) => v.replace(/\s+/g, ' ').trim();

/** A payload that is not what its source writes throws: an empty tree would be recorded as "not listed". */
function rawNodes(payload: string, source: SourceKind): Record<string, unknown>[] {
  if (source === 'uiautomator') {
    if (!payload.trimStart().startsWith('<')) throw new Error(`a uiautomator payload that is no XML dump: ${JSON.stringify(payload.slice(0, 80))}`);
    return [...payload.matchAll(/<node\b[^>]*>/g)].map(([node]) => Object.fromEntries([...node.matchAll(/\s([\w-]+)="([^"]*)"/g)].map((m) => [m[1], decodeXml(m[2])])));
  }
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch (e) {
    throw new Error(`a ${source} payload that is no JSON: ${(e as Error).message}`);
  }
  const nodes: Record<string, unknown>[] = [];
  const visit = (n: unknown): void => {
    if (n === null || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    nodes.push(n as Record<string, unknown>);
    Object.values(n).forEach(visit);
  };
  visit(json);
  return nodes;
}

/** Android's label is the `content-desc`, or the `text` where that is empty, as averi reads it. */
function isTarget(o: Record<string, unknown>, source: SourceKind, by: AssertElement): boolean {
  if ('id' in by) return (source === 'uiautomator' ? [o['resource-id']] : source === 'idb' ? [o.AXUniqueId] : [o.rawIdentifier, o.name]).some((v) => v === by.id);
  if ('label' in by) return (source === 'uiautomator' ? o['content-desc'] || o.text : source === 'idb' ? o.AXLabel : o.label) === by.label;
  const values = source === 'uiautomator' ? [o.text, o['content-desc']] : source === 'idb' ? [o.AXLabel] : [o.label];
  return values.some((v) => typeof v === 'string' && spaced(v) === spaced(by.text));
}

export function listedIn(payload: string, source: SourceKind, id: string): boolean {
  return rawNodes(payload, source).some((o) => isTarget(o, source, { id }));
}

export function nodeFramesIn(payload: string, source: SourceKind, by: AssertElement): Rect[] {
  const frames: Rect[] = [];
  for (const o of rawNodes(payload, source)) {
    if (!isTarget(o, source, by)) continue;
    const r = rawFrame(o, source);
    if (r !== undefined && !frames.some((f) => f.x === r.x && f.y === r.y && f.width === r.width && f.height === r.height)) frames.push(r);
  }
  return frames;
}

function rawFrame(o: Record<string, unknown>, source: SourceKind): Rect | undefined {
  if (source === 'uiautomator') {
    const b = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(typeof o.bounds === 'string' ? o.bounds : '');
    return b === null ? undefined : { x: +b[1], y: +b[2], width: +b[3] - +b[1], height: +b[4] - +b[2] };
  }
  const r = (source === 'idb' ? o.frame : o.rect) as Partial<Rect> | null | undefined;
  return typeof r?.x === 'number' && typeof r.y === 'number' && typeof r.width === 'number' && typeof r.height === 'number' ? { x: r.x, y: r.y, width: r.width, height: r.height } : undefined;
}

/** A copy of src/adapters/wda-source.ts#SCROLL_TYPES by design; tests/truth/truth.test.ts holds the two equal. */
export const WDA_SCROLLERS: ReadonlySet<string> = new Set(['ScrollView', 'Table', 'CollectionView']);

/** idb lists no scroll view: ADR 0010. */
export function scrollerListedIn(payload: string, source: SourceKind, clip: Rect): boolean {
  if (source === 'idb') return false;
  const scroller = (o: Record<string, unknown>) => (source === 'uiautomator' ? o.scrollable === 'true' : typeof o.type === 'string' && WDA_SCROLLERS.has(o.type));
  return rawNodes(payload, source).some((o) => scroller(o) && atClip(o, source, clip));
}

export const edgesWithinPixel = (a: Rect, b: Rect): boolean =>
  Math.abs(a.x - b.x) <= 1 &&
  Math.abs(a.y - b.y) <= 1 &&
  Math.abs(a.x + a.width - (b.x + b.width)) <= 1 &&
  Math.abs(a.y + a.height - (b.y + b.height)) <= 1;

function atClip(o: Record<string, unknown>, source: SourceKind, clip: Rect): boolean {
  const r = rawFrame(o, source);
  return r !== undefined && edgesWithinPixel(r, clip);
}

export function scrollAxisToldIn(payload: string, source: SourceKind, clip: Rect): ScrollAxis | undefined {
  if (source !== 'uiautomator') return undefined;
  for (const o of rawNodes(payload, source)) {
    if (o.scrollable !== 'true' || !atClip(o, source, clip)) continue;
    const axis = AXIS_BY_CLASS[typeof o.class === 'string' ? (o.class.split('.').pop() ?? '') : ''];
    if (axis !== undefined) return axis;
  }
  return undefined;
}

export function textListedIn(payload: string, source: SourceKind, text: string): boolean {
  const want = spaced(text);
  const fields = (o: Record<string, unknown>) => (source === 'uiautomator' ? [o.text, o['content-desc']] : Object.values(o));
  return rawNodes(payload, source).some((o) => fields(o).some((v) => typeof v === 'string' && spaced(v) === want));
}

export function probeEvents(state: LabState | undefined, since: number): ProbeEvent[] {
  return (state?.events ?? []).slice(since).map(({ kind, tag }) => ({ kind, tag }));
}

export function touchesAt(events: readonly ProbeEvent[], point: { x: number; y: number }): ProbeEvent[] {
  return events.filter((e) => {
    if (e.kind !== 'touch') return false;
    const [x, y] = e.tag.split(',').map(Number);
    return nearPoint({ x, y }, point);
  });
}

export function readTargetProbe(events: readonly ProbeEvent[], tag: string): { reached: boolean; probe: ProbeEvent[] } {
  const hit = (e: ProbeEvent) => e.kind === 'tap' && e.tag === tag;
  return { reached: events.some(hit), probe: events.filter((e) => !hit(e)) };
}

/**
 * A field focused on appear keeps the focus when another window takes the tap, so the tap's touch must be logged too.
 */
export function readControlProbe(
  events: readonly ProbeEvent[],
  control: { tag: string; kind: ControlTruth['kind'] },
  field: CatalogField | undefined,
  focusAfter: string | null | undefined,
): { reached: boolean; probe: ProbeEvent[] } {
  const hit = (e: ProbeEvent) =>
    control.kind === 'row' ? e.kind === 'select' && control.tag.endsWith(`.${e.tag}`)
    : control.kind === 'button' ? e.kind === 'submit'
    : field?.kind === 'country' ? e.kind === 'tap' && e.tag === control.tag
    : e.kind === 'focus' && e.tag === control.tag;
  const focusStays = control.kind === 'field' && field?.kind !== 'country' && focusAfter === control.tag && events.some((e) => e.kind === 'touch');
  return { reached: events.some(hit) || focusStays, probe: events.filter((e) => !hit(e)) };
}

export function readDismissalProbe(events: readonly ProbeEvent[]): { reached: boolean; probe: ProbeEvent[] } {
  const hit = (e: ProbeEvent) => e.kind === 'focus' && e.tag === '';
  return { reached: events.some(hit) && events.some((e) => e.kind === 'touch'), probe: events.filter((e) => !hit(e)) };
}

/** A focus change and a dismissal are no control firing: either may follow a tap that hit no control. */
export function otherControlsFired(probe: readonly ProbeEvent[], tag: string): ProbeEvent[] {
  return probe.filter((e) => e.kind === 'submit' || e.kind === 'select' || e.kind === 'button' || e.kind === 'tab' || (e.kind === 'tap' && e.tag !== tag));
}

export const centreOnScreen = (frame: Rect, screen: { width: number; height: number }) => within(probePoint(frame), { x: 0, y: 0, width: screen.width, height: screen.height });
export const pointText = (p: { x: number; y: number }) => `(${p.x},${p.y})`;

export function unprobedReason(
  t: Pick<TargetTruth, 'frame' | 'geometry'>,
  screen: { width: number; height: number } | undefined,
): { why: 'off-screen' | 'centre-off-screen'; says: string } | undefined {
  const offScreen = (why: 'off-screen' | 'centre-off-screen') => ({ why, says: `its centre ${pointText(probePoint(t.frame))} lies off the ${screen === undefined ? '' : `${screen.width}x${screen.height} `}screen` });
  if (t.geometry === 'off-screen') return offScreen('off-screen');
  if (screen !== undefined && !centreOnScreen(t.frame, screen)) return offScreen('centre-off-screen');
  return undefined;
}

const NOT_DELIVERED = 'the probe tap left no touch in the app (the positive control): it was not delivered, so "not reached" says nothing';

export function consistency(
  t: TargetTruth,
  platform?: Platform,
  screen?: { width: number; height: number },
  navigation?: NavigationMode,
): string | undefined {
  const g = t.geometry ?? 'whole';
  const probed = t.reached || t.probe.length > 0;
  switch (unprobedReason(t, screen)?.why) {
    case 'off-screen':
      return probed || t.reachedAtPiece !== undefined ? 'off-screen, never probed, but the truth holds a probe' : undefined;
    case 'centre-off-screen':
      if (t.geometry === undefined && t.declared === 'open') return `declared open, but its centre ${pointText(probePoint(t.frame))} lies off the screen: never probed`;
      return probed ? `its centre ${pointText(probePoint(t.frame))} off the screen, never probed, but the truth holds a probe` : undefined;
  }
  if (systemBarSwallows(platform, g)) return t.reached ? `${g}, but the probe tap reached it through the system bar` : undefined;
  const takes = navigationBandTakes(platform, g, navigation);
  if (takes === 'unrecorded') return `nav-band on Android under ${navigation ?? 'no recorded'} navigation (CellTruth.navigation): unmeasured, the probe says nothing`;
  if (takes === 'bar') return t.reached ? `nav-band under ${navigation} navigation, whose bar takes the tap, but the probe reached it` : undefined;
  if (touchesAt(t.probe, probePoint(t.frame)).length === 0) {
    if (statusBarMaySwallow(platform, g, probePoint(t.frame))) return t.reached ? `${g}, but the probe tap reached it with no touch logged` : undefined;
    return NOT_DELIVERED;
  }
  if (t.declared === 'presented-over') return t.reached ? 'declared presented-over, but the probe tap reached it' : undefined;
  if (t.declared === 'covered') return t.reached ? 'declared covered, but the probe tap reached it' : t.drawn >= DRAWN ? `declared covered, but drawn ${pct(t.drawn)}` : undefined;
  if (g === 'whole') return t.reached && t.drawn >= DRAWN ? undefined : `declared open, but reached ${t.reached}, drawn ${pct(t.drawn)}`;
  // Android's gesture handle is drawn over its band, so `drawn` is held on iOS only.
  if (takes === 'app' && !(t.reached && (platform !== 'ios' || t.drawn >= DRAWN))) return `nav-band, the tap the app's, but reached ${t.reached}${platform === 'ios' ? `, drawn ${pct(t.drawn)}` : ''}`;
  if (g === 'partly-centre-in' && !t.reached) return 'declared open, cut with its centre showing, but the probe tap did not reach it';
  if (isOverlap(g) && !t.reached) return `${g}, its centre clear, but the probe tap did not reach it`;
  if ((g === 'centre-out' || g === 'outside-scroll-view') && t.reached) return `${g}, but the probe tap at its centre reached it`;
  return undefined;
}

/** Android's status bar is the system's window: a raw tap in it never reaches the app. */
export const systemBarSwallows = (platform: Platform | undefined, g: Geometry) => platform === 'android' && g === 'status-band';

/**
 * In points, measured on the iPhone 17 simulator with iOS 27.0: the bar swallows a tap above this and passes one from
 * it on. Another device or OS may differ. See docs/truth/band-probes-2026-10-16.md.
 */
export const IOS_STATUS_BAR_SWALLOWS_ABOVE = 54;

export const statusBarMaySwallow = (platform: Platform | undefined, g: Geometry, at: { y: number }) =>
  platform === 'ios' && g === 'status-band' && at.y < IOS_STATUS_BAR_SWALLOWS_ABOVE;

/**
 * Measured (docs/truth/band-probes-2026-10-16.md): on Android the app takes the tap under gestures and the bar under
 * three buttons; two buttons were not measured. On iOS the app always takes it.
 */
export function navigationBandTakes(platform: Platform | undefined, g: Geometry, navigation: NavigationMode | undefined): 'app' | 'bar' | 'unrecorded' | undefined {
  if (g !== 'nav-band') return undefined;
  if (platform !== 'android') return 'app';
  return navigation === 'gesture' ? 'app' : navigation === 'three-button' ? 'bar' : 'unrecorded';
}

type KindOf<G> = G extends `${infer K}:${string}` ? K : G;
export type GeometryKind = KindOf<Geometry>;
export function parseGeometry(g: Geometry): { kind: GeometryKind; name?: string } {
  const i = g.indexOf(':');
  return i < 0 ? { kind: g as GeometryKind } : { kind: g.slice(0, i) as GeometryKind, name: g.slice(i + 1) };
}
export type OverlapGeometry = Extract<Geometry, `band-overlap:${string}` | `chrome-overlap:${string}`>;
export function isOverlap(g: Geometry | undefined): g is OverlapGeometry {
  if (g === undefined) return false;
  const { kind } = parseGeometry(g);
  return kind === 'band-overlap' || kind === 'chrome-overlap';
}

export const area = (r: Rect) => Math.max(0, r.width) * Math.max(0, r.height);
export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const r = { x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y };
  return r.width > 0 && r.height > 0 ? r : null;
}
export const rectInside = (inner: Rect, outer: Rect): boolean =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
export function subtract(r: Rect, cut: Rect): Rect[] {
  const o = intersect(r, cut);
  if (o === null) return [r];
  const parts: Rect[] = [
    { x: r.x, y: r.y, width: r.width, height: o.y - r.y },
    { x: r.x, y: o.y + o.height, width: r.width, height: r.y + r.height - (o.y + o.height) },
    { x: r.x, y: o.y, width: o.x - r.x, height: o.height },
    { x: o.x + o.width, y: o.y, width: r.x + r.width - (o.x + o.width), height: o.height },
  ];
  return parts.filter((p) => p.width > 0 && p.height > 0);
}

export interface GeometryContext {
  screen: Rect;
  safeArea?: Insets;
  clip?: Rect;
  chrome?: Record<string, Rect>;
}

export function bandsOf(screen: Rect, safeArea: Insets | undefined): { status?: Rect; nav?: Rect } {
  if (safeArea === undefined) return {};
  return {
    ...(safeArea.top > 0 && { status: { x: screen.x, y: screen.y, width: screen.width, height: safeArea.top } }),
    ...(safeArea.bottom > 0 && { nav: { x: screen.x, y: screen.y + screen.height - safeArea.bottom, width: screen.width, height: safeArea.bottom } }),
  };
}

/** averi's `MIN_TAP_PIECE_FRACTION`, restated (ADR 0013). */
export const SLIVER_FRACTION = 0.06;
export const minPiece = (screen: Rect) => Math.round(SLIVER_FRACTION * Math.min(screen.width, screen.height));

/** In tree units: averi's `PIXEL_OVERLAP_SLACK`, restated (ADR 0002). */
export const OVERLAP_SLACK = 2;
export const overlapsPastSlack = (a: Rect, b: Rect) => {
  const o = intersect(a, b);
  return o !== null && Math.min(o.width, o.height) > OVERLAP_SLACK;
};
/** The inset of averi's colour sampler on each side, restated (ADR 0001). */
export const COLOUR_SAMPLE_INSET = 0.12;
export const sampleOf = (r: Rect): Rect => ({
  x: r.x + r.width * COLOUR_SAMPLE_INSET,
  y: r.y + r.height * COLOUR_SAMPLE_INSET,
  width: r.width * (1 - 2 * COLOUR_SAMPLE_INSET),
  height: r.height * (1 - 2 * COLOUR_SAMPLE_INSET),
});

export function regionOverlap(region: Rect, ctx: Pick<GeometryContext, 'screen' | 'safeArea' | 'chrome'>): OverlapGeometry | undefined {
  const bands = bandsOf(ctx.screen, ctx.safeArea);
  if (bands.status !== undefined && overlapsPastSlack(region, bands.status)) return 'band-overlap:status';
  if (bands.nav !== undefined && overlapsPastSlack(region, bands.nav)) return 'band-overlap:nav';
  const chrome = Object.entries(ctx.chrome ?? {}).sort(([a], [b]) => a.localeCompare(b)).find(([, r]) => overlapsPastSlack(region, r));
  return chrome === undefined ? undefined : `chrome-overlap:${chrome[0]}`;
}

export function visibleOf(frame: Rect, ctx: GeometryContext): Rect | null {
  const on = intersect(frame, ctx.screen);
  return on === null || ctx.clip === undefined ? on : intersect(on, ctx.clip);
}

export function pieceOf(frame: Rect, ctx: GeometryContext): Rect | null {
  const visible = visibleOf(frame, ctx);
  if (visible === null) return null;
  const bands = bandsOf(ctx.screen, ctx.safeArea);
  const covers = [bands.status, bands.nav, ...Object.values(ctx.chrome ?? {})].filter((r): r is Rect => r !== undefined);
  return largestPiece(visible, covers);
}

/** Compose's minimum interactive component size. */
export const MIN_TOUCH_DP = 48;
export function touchTargetOf(frame: Rect, density: number | undefined): Rect {
  if (density === undefined) return frame;
  const min = MIN_TOUCH_DP * density;
  const w = Math.max(frame.width, min);
  const h = Math.max(frame.height, min);
  return { x: Math.round(frame.x - (w - frame.width) / 2), y: Math.round(frame.y - (h - frame.height) / 2), width: Math.round(w), height: Math.round(h) };
}

export function largestPiece(visible: Rect, covers: readonly Rect[]): Rect | null {
  const pieces = covers.reduce<Rect[]>((ps, c) => ps.flatMap((p) => subtract(p, c)), [visible]);
  return pieces.reduce<Rect | null>((best, p) => (best === null || area(p) > area(best) ? p : best), null);
}

/**
 * Cleared of the submit's own frame, not its bar's: the bar's padding may let a tap through, which the probe at the
 * piece tells.
 */
export function controlPiece(frame: Rect, s: LabState, form: CatalogForm, own: { tag: string }, panels: readonly Rect[] = []): Rect | null {
  const visible = intersect(frame, screenOf(s));
  if (visible === null) return null;
  const k = s.keyboard?.visible === true ? s.keyboard.frame : undefined;
  const submit = pinnedSubmit(s, form, own);
  return largestPiece(visible, [k, submit, ...panels].filter((r): r is Rect => r !== undefined));
}

export function pieceAfterBack(frame: Rect, after: LabState, form: CatalogForm, own: { tag: string }): Rect | null {
  const target = intersect(touchTargetOf(frame, after.density), screenOf(after));
  if (target === null) return null;
  const submit = pinnedSubmit(after, form, own);
  return largestPiece(target, submit === undefined ? [] : [submit]);
}

const screenOf = (s: Pick<LabState, 'screen'>): Rect => ({ x: 0, y: 0, width: s.screen.width, height: s.screen.height });
const pinnedSubmit = (s: LabState, form: CatalogForm, own: { tag: string }) => (form.submit.pinned === true && own.tag !== form.submit.tag ? s.frames[form.submit.tag] : undefined);

/**
 * Only a cut by the scroll view's clip can be a sliver (ADR 0013): a target cut by the screen's edge is judged by its
 * centre.
 */
export function clipCuts(frame: Rect, visible: Rect, clip: Rect | undefined): { edge: 'top' | 'bottom' | 'left' | 'right'; depth: number }[] {
  if (clip === undefined) return [];
  const cuts: { edge: 'top' | 'bottom' | 'left' | 'right'; depth: number }[] = [];
  if (frame.y < clip.y && visible.y === clip.y) cuts.push({ edge: 'top', depth: visible.height });
  if (frame.y + frame.height > clip.y + clip.height && visible.y + visible.height === clip.y + clip.height) cuts.push({ edge: 'bottom', depth: visible.height });
  if (frame.x < clip.x && visible.x === clip.x) cuts.push({ edge: 'left', depth: visible.width });
  if (frame.x + frame.width > clip.x + clip.width && visible.x + visible.width === clip.x + clip.width) cuts.push({ edge: 'right', depth: visible.width });
  return cuts;
}

/** In averi's judging order (ADR 0005): off the screen, outside the clip, the system bands, cut, covered. */
export function geometryOf(frame: Rect, ctx: GeometryContext): Geometry {
  if (intersect(frame, ctx.screen) === null) return 'off-screen';
  const visible = visibleOf(frame, ctx);
  if (visible === null) return 'outside-scroll-view';
  // The rounded point that the probe taps, not the float centre: averi judges the rounded one too.
  const c = probePoint(frame);
  const bands = bandsOf(ctx.screen, ctx.safeArea);
  if (bands.status !== undefined && within(c, bands.status)) return 'status-band';
  if (bands.nav !== undefined && within(c, bands.nav)) return 'nav-band';
  const chrome = Object.entries(ctx.chrome ?? {}).sort(([a], [b]) => a.localeCompare(b)).find(([, r]) => within(c, r));
  const underChrome = chrome === undefined ? undefined : (`under-chrome:${chrome[0]}` as const);
  if (area(visible) < area(frame)) {
    if (clipCuts(frame, visible, ctx.clip).some((cut) => cut.depth < minPiece(ctx.screen))) return 'sliver';
    if (!within(c, visible)) return 'centre-out';
    return underChrome ?? 'partly-centre-in';
  }
  return underChrome ?? regionOverlap(visible, ctx) ?? 'whole';
}

export const measuresGeometry = (s: Pick<LabState, 'safeArea' | 'scrollViews' | 'chrome'>) => s.safeArea !== undefined || s.scrollViews !== undefined || s.chrome !== undefined;

export function measuredGeometry(frame: Rect, s: LabState, scrollView: string | undefined): Pick<TargetTruth, 'geometry' | 'visible' | 'piece'> {
  if (!measuresGeometry(s)) return {};
  const clip = scrollView === undefined ? undefined : s.scrollViews?.[scrollView];
  if (scrollView !== undefined && clip === undefined) throw new Error(`the state reports no scroll view ${scrollView}`);
  const ctx: GeometryContext = { screen: s.screen, ...(s.safeArea !== undefined && { safeArea: s.safeArea }), ...(clip !== undefined && { clip }), ...(s.chrome !== undefined && { chrome: s.chrome }) };
  return { geometry: geometryOf(frame, ctx), visible: visibleOf(frame, ctx), piece: pieceOf(frame, ctx) };
}

export function pieceProbePoint(frame: Rect, piece: Rect | null | undefined): { x: number; y: number } | undefined {
  if (piece === null || piece === undefined) return undefined;
  const a = probePoint(frame);
  const b = probePoint(piece);
  return nearPoint(a, b) ? undefined : b;
}

/**
 * Android's IME draws in a process of its own, so the app logs no touch on it; touches on iOS's keyboard are logged.
 */
export function outOfProcessKeyboard(platform: Platform, keyboard: Rect | undefined, panels: readonly Rect[] = []): Rect[] {
  return platform === 'android' && keyboard !== undefined ? [keyboard, ...panels] : [];
}

/** Every rect but the band: averi's own rule (`panelsBeyond`) is what the golden checks, so it is not used here. */
export function imePanels(touchable: string, band: Rect): Rect[] {
  if (parseInputShown(touchable) !== 'shown') return [];
  return (parseTouchableRegion(touchable) ?? []).filter((p) => !sameRect(p, band));
}

/** A `covered` control is held to neither answer: its centre may or may not be hidden. */
export function controlConsistency(c: ControlTruth, outOfProcess: readonly Rect[]): string | undefined {
  const probed = c.frame !== undefined && c.situation !== 'off-screen' && c.situation !== 'not-rendered';
  if (probed) {
    const at = probePoint(c.frame!);
    if (touchesAt(c.probe, at).length === 0 && !outOfProcess.some((k) => within(at, k))) return NOT_DELIVERED;
  } else if (c.reached || c.probe.length > 0) {
    return `${c.situation}, never probed, but the truth holds a probe`;
  }
  if (c.situation === 'covered') return undefined;
  if (c.situation === 'open' && !c.reached) return 'open, but the probe tap did not reach it';
  if (c.situation !== 'open' && c.reached) return `${c.situation}, but the probe tap reached it`;
  return undefined;
}

export type { Direction };

export function directionOf(t: Pick<TargetTruth, 'frame' | 'visible' | 'scrollView'>, cell: Pick<CellTruth, 'screen' | 'scrollViews'>): Direction {
  const clip = t.scrollView === undefined ? undefined : cell.scrollViews?.[t.scrollView];
  if (clip !== undefined && t.frame.y < clip.y + clip.height && clip.y < t.frame.y + t.frame.height) {
    if (t.frame.x >= clip.x + clip.width) return 'right';
    if (t.frame.x + t.frame.width <= clip.x) return 'left';
  }
  const shown = t.visible ?? { x: 0, y: 0, width: cell.screen.width, height: cell.screen.height };
  return t.frame.y + t.frame.height / 2 >= shown.y + shown.height / 2 ? 'down' : 'up';
}

export const axisOf = (d: Direction): 'x' | 'y' => (d === 'left' || d === 'right' ? 'x' : 'y');

export const otherAxis = (axis: 'x' | 'y'): 'x' | 'y' => (axis === 'x' ? 'y' : 'x');
