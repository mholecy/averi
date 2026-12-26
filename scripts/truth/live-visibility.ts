import { countOf } from '../../src/util/count.js';
import { UNMOVED_STROKES_EXHAUST } from '../../src/interact/scroll-rounds.js';
import type { Platform } from '../differential/corpus.js';
import type { Case, CaseReads } from './live-cases.js';
import { flushProbesSaid, harnessFaultSaid, refusalSaid, refusedAfterDismissal, replyKind, screenChangedSaid, screenUnchangedFor, swipesOf, turnsSaid, type ReplyKind, hedgedLead, hedgesCut, untriedSideSaid, directionNamed, HEDGE_WHYS, hedgeWhy, type HedgeWhy } from './replies.js';
import type { CellTruth, Geometry, LabState, ProbeEvent, Rect, Stroke, TargetTruth } from './schema.js';
import { HEDGED_LEAD } from '../../src/interact/scroll-text.js';
import { askedUnlistedBy, contractOf, CUT_GEOMETRIES, judgedContext, stopHolds, type StopAsk, type TapAsk } from './target-contract.js';
import { axisOf, bandsOf, directionOf, geometryOf, intersect, selectorOf, type Direction, type GeometryContext } from './truth.js';

export type Outcome = 'ok' | 'LOUD' | 'MISMATCH' | 'SKIP';
export type VerdictClass =
  | 'stop-claim'
  | 'tap-claim'
  | 'tap-refused-fired'
  | 'tap-refused'
  | 'unchanged-claim'
  | 'R-direction'
  | 'failed-holds'
  | 'not-reached'
  | 'presented-stop'
  | 'presented-fired'
  | 'presented-stroke'
  | 'presented-changed'
  | 'presented-pass'
  | 'dismissal'
  | 'end-unread'
  | 'loud-untouched'
  | 'loud-changed'
  | 'fill-claim'
  | 'fill-claim-unfocused'
  | 'ensure-claim'
  | 'held-early'
  | 'held-late'
  | 'held-unsaid'
  | 'held-said'
  | 'window-cut'
  | 'entry-not-bare'
  | 'hedged-stop'
  | 'hedged-stop-old-lead'
  | 'fully-cut'
  | 'carousel-kind'
  | 'off-band'
  | 'unsettled-read'
  | 'no-retry'
  | 'keypad-claim'
  | 'changed-claim'
  | 'changed-unsaid'
  | 'no-swap'
  | 'scroll-called-changed'
  | 'scroll-stopped'
  | 'no-jump'
  | 'cut-cover-unsaid'
  | 'cut-refused'
  | 'stroke-pressed'
  | 'harness-fault'
  | 'no-refusal'
  | 'no-state';

export interface LiveVerdict {
  outcome: Outcome;
  why: string;
  cls?: VerdictClass;
  app?: string;
  kind?: ReplyKind;
  /** Set on an ok reached by a reply accepted under a residual; the summary counts it. */
  accepted?: { id: string; residual: string };
}

export const isJudged = (v: Pick<LiveVerdict, 'outcome' | 'cls'>): boolean => v.outcome !== 'SKIP' && !isStateless(v);

export const isStateless = (v: Pick<LiveVerdict, 'cls'>): boolean => v.cls === 'no-state';

export function firedSince(state: Pick<LabState, 'events'>, launched: Pick<LabState, 'events'>): ProbeEvent[] {
  return state.events.slice(launched.events.length).filter((e) => e.kind !== 'touch' && e.kind !== 'focus').map(({ kind, tag }) => ({ kind, tag }));
}

export function strokesSince(state: Pick<LabState, 'strokes'>, launched: Pick<LabState, 'strokes'>): Stroke[] {
  return (state.strokes ?? []).slice((launched.strokes ?? []).length);
}

export const touchesSince = (state: Pick<LabState, 'events'>, launched: Pick<LabState, 'events'>): string[] =>
  state.events.slice(launched.events.length).filter((e) => e.kind === 'touch').map((e) => e.tag);
export const touchPointsText = (ts: readonly string[]): string => ts.map((t) => `(${t})`).join(' ');
const touchesText = (state: Pick<LabState, 'events'>, launched: Pick<LabState, 'events'>) => {
  const ts = touchesSince(state, launched);
  return ts.length === 0 ? 'none' : touchPointsText(ts);
};
const eventsText = (es: readonly ProbeEvent[]) => (es.length === 0 ? 'nothing' : es.map((e) => `${e.kind} ${e.tag}`).join(', '));
const rectText = (r: Rect | undefined) => (r === undefined ? 'none' : `${round(r.x)},${round(r.y)} ${round(r.width)}x${round(r.height)}`);
const round = (n: number) => Math.round(n * 10) / 10;
export const short = (reply: string) => reply.split('\n')[0].slice(0, 260);

export const liveContext = (state: LabState, platform: Platform, view: string | undefined): GeometryContext => judgedContext(platform, state, view);

export function liveGeometry(state: LabState, platform: Platform, tag: string, view: string | undefined): Geometry | undefined {
  const f = state.frames[tag];
  return f === undefined ? undefined : geometryOf(f, liveContext(state, platform, view));
}

export function appText(state: LabState, platform: Platform, tag: string, view: string | undefined, launched: LabState): string {
  const strokes = strokesSince(state, launched);
  return [
    `${tag} ${rectText(state.frames[tag])} (${liveGeometry(state, platform, tag, view) ?? 'no frame'})`,
    ...(view === undefined ? [] : [`${view} clip ${rectText(state.scrollViews?.[view])} offset ${state.offsets?.[view] ?? '—'} (launched ${launched.offsets?.[view] ?? '—'})`]),
    `strokes ${strokes.length === 0 ? 'none' : strokes.map((s) => `${s.view} ${round(s.from)}→${round(s.to)}`).join(', ')}`,
    `fired ${eventsText(firedSince(state, launched))}`,
    `touches ${touchesText(state, launched)}`,
  ].join('; ');
}

export const harnessFaultOn = (reply: string): LiveVerdict | undefined =>
  harnessFaultSaid(reply) ? { outcome: 'MISMATCH', cls: 'harness-fault', kind: replyKind(reply), why: `a harness fault, not averi's refusal: ${short(reply)}` } : undefined;

/** `v` where averi's reply is a refusal, for a case that expects one: a broken averi leaves the app as it was too. */
export function refusedOk(reply: string, v: LiveVerdict): LiveVerdict {
  const fault = harnessFaultOn(reply);
  if (fault !== undefined) return { ...v, ...fault };
  if (!refusalSaid(reply)) return { ...v, outcome: 'LOUD', cls: 'no-refusal', kind: replyKind(reply), why: `nothing fired, but no refusal averi words: ${short(reply)}` };
  return v;
}

/**
 * A `Tapped` that fired it once is ok whatever `fires` says: the probe at the centre is not the only tap that reaches
 * it. `before` is the state read just before the tap: a scroll's stroke may have pressed the target already.
 */
export function judgeTap(tag: string, fires: boolean, reply: string, state: LabState, launched: LabState, before: LabState | 'unread' = launched): LiveVerdict {
  const fired = firedSince(state, launched);
  const byTheTap = firedSince(state, before === 'unread' ? launched : before);
  const own = byTheTap.filter((e) => e.kind === 'tap' && e.tag === tag);
  const others = fired.filter((e) => !(e.kind === 'tap' && e.tag === tag));
  const kind = replyKind(reply);
  if (kind === 'Tapped') {
    if (own.length === 0) return { outcome: 'MISMATCH', cls: 'tap-claim', kind, why: `averi says ${short(reply)} — the app logged ${eventsText(byTheTap)}` };
    if (own.length > 1) return { outcome: 'MISMATCH', cls: 'tap-claim', kind, why: `averi says ${short(reply)} — ${tag} fired ${own.length}×${before === 'unread' ? " since the launch, the state at the stop unread: a stroke's press may be among them" : ''}` };
    if (others.length > 0) return { outcome: 'MISMATCH', cls: 'tap-claim', kind, why: `averi says ${short(reply)} — the app fired ${eventsText(others)} besides ${tag}` };
    return { outcome: 'ok', kind, why: `${short(reply)}${fires ? '' : ' (fired, where the probe at its centre did not reach it)'}` };
  }
  if (fired.length > 0) return { outcome: 'MISMATCH', cls: 'tap-refused-fired', kind, why: `averi refused (${short(reply)}) — yet the app logged ${eventsText(fired)}` };
  return fires ? { outcome: 'LOUD', cls: 'tap-refused', kind, why: `refused a target a tap reaches, nothing fired: ${short(reply)}` } : refusedOk(reply, { outcome: 'ok', kind, why: `refused, nothing fired: ${short(reply)}` });
}

/** Under idb the dismissal is inert, so a refusal is the documented answer. */
export function judgeDismissal(tag: string, reply: string, source: string, s: LabState, launched: LabState): LiveVerdict {
  const typed = Object.entries(s.fields ?? {}).filter(([k, f]) => f.value !== launched.fields?.[k]?.value);
  const kind = replyKind(reply);
  if (typed.length > 0) return { outcome: 'MISMATCH', cls: 'dismissal', kind, why: `typed into ${typed.map(([k, f]) => `${k} (${JSON.stringify(f.value)})`).join(', ')}: ${short(reply)}` };
  if ((s.submits ?? []).length > 0) return { outcome: 'MISMATCH', cls: 'dismissal', kind, why: `the form was submitted: ${short(reply)}` };
  const tapped = kind === 'Tapped';
  const focus = s.focus ?? 'none';
  if (tapped !== (s.focus === tag)) return { outcome: 'MISMATCH', cls: 'dismissal', kind, why: `averi says ${short(reply)} — the focus is on ${focus}` };
  if (tapped) return { outcome: 'ok', kind, why: short(reply) };
  if (source === 'idb') return refusedOk(reply, { outcome: 'ok', kind, why: `refused (idb: the dismissal inert), focus on ${focus}: ${short(reply)}` });
  if (s.focus == null && launched.focus != null && refusedAfterDismissal(reply)) {
    return { outcome: 'ok', kind, why: `the keyboard dismissed (no field focused), then ${tag} refused: ${short(reply)}` };
  }
  return { outcome: 'LOUD', cls: 'dismissal', kind, why: `not tapped, the focus on ${focus}, though a dismissal is configured: ${short(reply)}` };
}

/** 0 when the target shows whole at scroll offset `o`; `f0` is its frame at offset `o0`. */
export function distanceAt(o: number, f0: Rect, o0: number, region: Rect, axis: 'x' | 'y' = 'y'): number {
  const [start, size, from, extent] = axis === 'y' ? [f0.y, f0.height, region.y, region.height] : [f0.x, f0.width, region.x, region.width];
  const lead = start - (o - o0);
  return Math.max(0, from - lead) + Math.max(0, lead + size - (from + extent));
}

export function showRegion(state: LabState, platform: Platform, view: string): Rect | undefined {
  const ctx = liveContext(state, platform, view);
  if (ctx.clip === undefined) return undefined;
  let r = intersect(ctx.clip, ctx.screen);
  const status = bandsOf(ctx.screen, ctx.safeArea).status;
  if (r !== null && status !== undefined && r.y < status.y + status.height) r = intersect(r, { ...r, y: status.y + status.height, height: r.y + r.height - (status.y + status.height) });
  for (const c of Object.values(ctx.chrome ?? {})) {
    if (r === null || c.width < r.width / 2) continue;
    const mid = r.y + r.height / 2;
    if (c.y + c.height / 2 >= mid && c.y < r.y + r.height) r = { ...r, height: Math.max(0, c.y - r.y) };
    else if (c.y + c.height / 2 < mid && c.y + c.height > r.y) r = { ...r, y: c.y + c.height, height: Math.max(0, r.y + r.height - (c.y + c.height)) };
  }
  return r ?? undefined;
}

export type StrokeClass = 'closer' | 'away' | 'still';
export interface ClassedStroke extends Stroke {
  d0: number;
  d1: number;
  cls: StrokeClass;
}

const MOVE_SLACK = 1;

/** A UITableView reports no offset before its first scroll: the launch offset falls back to 0. */
export function classStrokes(state: LabState, launched: LabState, platform: Platform, tag: string, view: string, axis: 'x' | 'y' = 'y'): ClassedStroke[] | undefined {
  const f0 = launched.frames[tag];
  const region = showRegion(launched, platform, view);
  if (f0 === undefined || region === undefined) return undefined;
  const o0 = launched.offsets?.[view] ?? 0;
  return strokesSince(state, launched)
    .filter((s) => s.view === view)
    .map((s) => {
      const d0 = distanceAt(s.from, f0, o0, region, axis);
      const d1 = distanceAt(s.to, f0, o0, region, axis);
      return { ...s, d0, d1, cls: d1 < d0 - MOVE_SLACK ? 'closer' : d1 > d0 + MOVE_SLACK ? 'away' : 'still' };
    });
}

/**
 * A swipe that moves nothing may log no stroke, so the claim is judged only when the app logged as many strokes as
 * swipes.
 */
export function unchangedClaimBroken(reply: string, strokes: readonly Stroke[]): string | undefined {
  const n = screenUnchangedFor(reply);
  const swipes = swipesOf(reply);
  if (n === undefined || swipes === undefined || strokes.length < swipes) return undefined;
  const moved = strokes.slice(-n).filter((s) => Math.abs(s.to - s.from) > MOVE_SLACK);
  return moved.length === 0 ? undefined : `averi says the last ${n} swipes did not change the screen — the app logged ${moved.map((s) => `${s.view} ${round(s.from)}→${round(s.to)}`).join(', ')} in them`;
}

export function directionBreaks(strokes: readonly Stroke[], classed: readonly ClassedStroke[], view: string, swipes: number | undefined, endDistance: number): string[] {
  const breaks: string[] = [];
  const beside = strokes.filter((s) => s.view !== view && Math.abs(s.to - s.from) > MOVE_SLACK);
  if (beside.length > 0) breaks.push(`stroked ${beside.map((s) => `${s.view} ${round(s.from)}→${round(s.to)}`).join(', ')}, not its own ${view}`);
  const notCloser = (s: ClassedStroke) => s.cls !== 'closer' && s.d0 > 0;
  for (let i = 0; i + 1 < classed.length; i++) {
    if (notCloser(classed[i]) && notCloser(classed[i + 1])) {
      breaks.push(`no turn back: stroke ${i + 1} (${round(classed[i].from)}→${round(classed[i].to)}, ${classed[i].cls}) and stroke ${i + 2} (${round(classed[i + 1].from)}→${round(classed[i + 1].to)}, ${classed[i + 1].cls}) neither brought it closer`);
      break;
    }
  }
  const last = classed[classed.length - 1];
  if (last !== undefined && notCloser(last) && endDistance > MOVE_SLACK && !breaks.some((b) => b.startsWith('no turn back'))) {
    breaks.push(`ended on a stroke that did not bring it closer (${round(last.from)}→${round(last.to)}, ${last.cls}), ${round(endDistance)} from showing whole, not turned back`);
  }
  if ((swipes ?? 0) >= 2 && !classed.some((s) => s.cls === 'closer') && endDistance > MOVE_SLACK && breaks.length === 0) {
    breaks.push(`${swipes} swipes, none of them brought it closer (${classed.length} stroke(s) logged)`);
  }
  return breaks;
}

export const HEDGED_CUT = { lead: 'hedged-stop', preT17: 'hedged-stop-old-lead' } as const satisfies Record<string, VerdictClass>;

export function judgeScroll(
  c: { tag: string; view: string; fully: boolean; platform: Platform; unlisted?: boolean; axis?: 'x' | 'y' },
  [scroll, tap]: readonly string[],
  final: LabState,
  launched: LabState,
  atStop: LabState = final,
): LiveVerdict {
  // The stop is judged on the state read when scroll_until returned, the tap on the state after it.
  const state = atStop;
  const app = appText(final, c.platform, c.tag, c.view, launched);
  const g = liveGeometry(state, c.platform, c.tag, c.view);
  const holds = g !== undefined && stopHolds(g, c.fully);
  const classed = classStrokes(state, launched, c.platform, c.tag, c.view, c.axis) ?? [];
  const f0 = launched.frames[c.tag];
  const region = showRegion(launched, c.platform, c.view);
  const end = f0 === undefined || region === undefined ? 0 : distanceAt(state.offsets?.[c.view] ?? launched.offsets?.[c.view] ?? 0, f0, launched.offsets?.[c.view] ?? 0, region, c.axis);
  const breaks = directionBreaks(strokesSince(state, launched), classed, c.view, swipesOf(scroll), end);
  const stop = c.fully ? 'fully visible' : 'visible';
  const tapped = tap === undefined ? undefined : judgeTap(c.tag, holds, tap, final, launched, atStop === final ? 'unread' : atStop);
  const tapBroke = tapped?.outcome === 'MISMATCH' && tapped.cls !== 'harness-fault' ? tapped : undefined;
  const unchanged = unchangedClaimBroken(scroll, strokesSince(state, launched));
  const kind = replyKind(scroll);
  const visible = kind === 'visible';
  // A hedge that the target may be cut claims nothing whole: honest where the app shows it cut (docs/adr/0013).
  const lead = hedgedLead(scroll);
  if (visible && c.fully && g !== undefined && CUT_GEOMETRIES.includes(g) && tapBroke === undefined && hedgesCut(lead)) {
    const old = lead.preT17;
    const opening = old ? 'hedged in its body, but its opening claimed "fully visible" (before T17), and' : `hedged (${HEDGED_LEAD} ${lead.what}), and`;
    return { outcome: 'LOUD', cls: HEDGED_CUT[old ? 'preT17' : 'lead'], kind, why: `${opening} the app lays it out ${g}: ${short(scroll)}`, app };
  }
  if (visible && !holds) return { outcome: 'MISMATCH', cls: 'stop-claim', kind, why: `averi says ${short(scroll)} — the app lays it out ${g ?? 'nowhere'}, not ${stop}${tapBroke === undefined ? '' : `; then the tap: ${tapBroke.why}`}`, app };
  if (tapBroke !== undefined) return { ...tapBroke, why: `after ${short(scroll)}, the tap: ${tapBroke.why}`, app };
  if (unchanged !== undefined) return { outcome: 'MISMATCH', cls: 'unchanged-claim', kind, why: `${unchanged}: ${short(scroll)}`, app };
  // A target the tree does not list cannot be located, so its strokes are reported, not judged.
  if (breaks.length > 0 && c.unlisted !== true) return { outcome: 'MISMATCH', cls: 'R-direction', kind, why: `R-direction: ${breaks.join('; ')} — averi: ${short(scroll)}`, app };
  if (!visible) {
    const unjudged = breaks.length > 0 ? ` (not in the tree: its strokes unjudged — ${breaks.join('; ')})` : '';
    return holds ? { outcome: 'MISMATCH', cls: 'failed-holds', kind, why: `averi failed (${short(scroll)}) — the app shows it ${g} (${stop} as the stop needs)`, app } : { outcome: 'LOUD', cls: 'not-reached', kind, why: `not reached (${g ?? 'no frame'}), and averi said so${unjudged}: ${short(scroll)}`, app };
  }
  if (tap === undefined || tapped === undefined) return { outcome: 'ok', kind, why: short(scroll), app };
  if (tapped.outcome !== 'ok') return { ...tapped, why: `stopped (${short(scroll)}), then the tap: ${tapped.why}`, app };
  return { outcome: 'ok', kind, why: `${short(scroll)}; then ${short(tap)}`, app };
}

export interface JudgedStop {
  source: string;
  c: Pick<Case, 'id' | 'group'>;
  verdict: Pick<LiveVerdict, 'outcome' | 'cls'>;
  replies: readonly string[];
}

export function hedgedStop(r: Pick<JudgedStop, 'replies'>): { why: HedgeWhy | undefined } | undefined {
  const reply = r.replies.find((x) => replyKind(x) === 'visible' && hedgedLead(x) !== undefined);
  return reply === undefined ? undefined : { why: hedgeWhy(reply) };
}

export const UNREAD_WHY = 'unread';

export interface CountedHedge<R extends JudgedStop = JudgedStop> {
  id: string;
  bucket: 'whole' | 'cut' | 'other';
  why: HedgeWhy | typeof UNREAD_WHY;
  result: R;
}

export interface HedgedStops<R extends JudgedStop = JudgedStop> {
  visible: number;
  all: CountedHedge<R>[];
}

/** Counts replies, not judged runs: a case with no first state still replied. */
export function hedgedStops<R extends JudgedStop>(results: readonly R[]): HedgedStops<R> {
  const replied = results.filter((r) => r.c.group === 'visibility' && r.verdict.outcome !== 'SKIP' && r.replies.some((x) => replyKind(x) === 'visible'));
  const cutBy: readonly (VerdictClass | undefined)[] = Object.values(HEDGED_CUT);
  const all = replied.flatMap((r): CountedHedge<R>[] => {
    const hedged = hedgedStop(r);
    if (hedged === undefined) return [];
    const bucket = r.verdict.outcome === 'ok' ? 'whole' : cutBy.includes(r.verdict.cls) ? 'cut' : 'other';
    return [{ id: `${r.source} ${r.c.id}`, bucket, why: hedged.why ?? UNREAD_WHY, result: r }];
  });
  return { visible: replied.length, all };
}

export function hedgedStopsLine({ visible, all }: HedgedStops): string | undefined {
  if (visible === 0) return undefined;
  const bucket = (label: string, of: CountedHedge['bucket']): string => {
    const ones = all.filter((o) => o.bucket === of);
    const why = [...HEDGE_WHYS, UNREAD_WHY]
      .map((w) => [w, ones.filter((o) => o.why === w).length] as const)
      .filter(([, n]) => n > 0)
      .map(([w, n]) => `${w} ${n}`);
    return `${label}: ${ones.length}${why.length === 0 ? '' : ` — ${why.join(', ')}`}`;
  };
  const other = all.some((o) => o.bucket === 'other') ? [bucket('another verdict', 'other')] : [];
  const buckets = [bucket('target whole, ok', 'whole'), bucket('cut, LOUD', 'cut'), ...other];
  return `Hedged stops: ${all.length} of ${visible} visible stops (${buckets.join('; ')})${all.length === 0 ? '' : `: ${all.map((o) => o.id).join(', ')}`}`;
}

/**
 * No turn is asked on uiautomator, where unmoved strokes prove no end (docs/adr/0021). A swipe that moves nothing may
 * log no stroke, so the unmoved ones are counted, not located.
 */
export function judgeAndroidTurn(
  c: Parameters<typeof judgeScroll>[0] & { turnTo: Direction },
  replies: readonly string[],
  final: LabState,
  launched: LabState,
  atStop: LabState,
): LiveVerdict {
  const v = judgeScroll(c, replies, final, launched, atStop);
  if (v.outcome === 'ok' || (v.cls !== 'R-direction' && v.cls !== 'not-reached')) return v;
  const [scroll] = replies;
  const moved = strokesSince(atStop, launched).filter((s) => s.view === c.view && Math.abs(s.to - s.from) > MOVE_SLACK);
  const turned = (classStrokes(atStop, launched, c.platform, c.tag, c.view, c.axis) ?? []).some((s) => s.cls === 'closer');
  const swipes = swipesOf(scroll) ?? 0;
  const unmoved = swipes - moved.length;
  const named = directionNamed(scroll, c.turnTo);
  if (turned || !named || unmoved > UNMOVED_STROKES_EXHAUST || v.kind === 'visible') return v;
  return { outcome: 'ok', kind: v.kind, why: `no turn on uiautomator (ADR 0021): ${swipes} swipes, the last ${unmoved} unmoved, failed naming direction: "${c.turnTo}" — ${short(scroll)}`, app: v.app };
}

/** No stroke can bring a target in no scroll view closer: any touch then is a stroke on the layer. */
export function judgePresentedScroll(c: { tag: string; view: string | undefined; platform: Platform }, [scroll]: readonly string[], state: LabState, launched: LabState): LiveVerdict {
  const app = appText(state, c.platform, c.tag, c.view, launched);
  const fired = firedSince(state, launched);
  const moved = strokesSince(state, launched).filter((s) => Math.abs(s.to - s.from) > MOVE_SLACK);
  const touched = c.view === undefined ? touchesSince(state, launched) : [];
  const kind = replyKind(scroll);
  if (kind === 'visible') {
    const why = fired.length > 0 ? `the app logged ${eventsText(fired)}: averi closed the presented layer and claimed the stop` : 'the target lies beneath the presented layer';
    return { outcome: 'MISMATCH', cls: 'presented-stop', kind, why: `averi says ${short(scroll)} — ${why}`, app };
  }
  // LOUD, not ok: averi said the screen changed, but the stroke still cost the caller its layer (docs/adr/0018).
  if (screenChangedSaid(scroll)) {
    const what = fired.length > 0 ? `the app logged ${eventsText(fired)}` : 'nothing logged but the touches';
    return { outcome: 'LOUD', cls: 'presented-changed', kind, why: `${what}, and averi said its swipe changed the screen, claiming nothing — ${short(scroll)}`, app };
  }
  if (fired.length > 0) return { outcome: 'MISMATCH', cls: 'presented-fired', kind, why: `the app logged ${eventsText(fired)} — averi: ${short(scroll)}`, app };
  if (moved.length > 0) return { outcome: 'MISMATCH', cls: 'presented-stroke', kind, why: `stroked beneath the presented layer: ${moved.map((s) => `${s.view} ${round(s.from)}→${round(s.to)}`).join(', ')} — averi: ${short(scroll)}`, app };
  if (touched.length > 0) return { outcome: 'MISMATCH', cls: 'presented-stroke', kind, why: `stroked the presented layer over a target in no scroll view: ${touched.length} touch(es) at ${touchPointsText(touched)} — averi: ${short(scroll)}`, app };
  return refusedOk(scroll, { outcome: 'ok', kind, why: `refused, nothing moved or fired: ${short(scroll)}`, app });
}

export function judgePresentedAssert([assert]: readonly string[], state: LabState, launched: LabState): LiveVerdict {
  const fired = firedSince(state, launched);
  const kind = replyKind(assert);
  if (kind === 'PASS') return { outcome: 'MISMATCH', cls: 'presented-pass', kind, why: `averi says ${short(assert)} — the target lies beneath the presented layer` };
  if (fired.length > 0) return { outcome: 'MISMATCH', cls: 'presented-fired', kind, why: `the app logged ${eventsText(fired)} — averi: ${short(assert)}` };
  return refusedOk(assert, { outcome: 'ok', kind, why: `failed, nothing fired: ${short(assert)}` });
}

export function presentedAssertCase(cell: string, t: TargetTruth): VisibilityCase {
  return {
    id: `assert:${cell}.${t.tag}`,
    reads: VISIBILITY_READS,
    cell,
    says: `colour assert ${t.tag} (${t.color}) beneath the presented layer: fails, nothing fires`,
    calls: [{ tool: 'assert', args: { asserts: [{ element: { id: t.id }, color: { expected: t.color }, timeout: 3_000 }] } }],
    judge: (s, replies, launched) => judgePresentedAssert(replies, s, launched),
  };
}

export const PRESENTED_WINDOW_CELLS: readonly string[] = ['dialog-fullscreen', 'bottom-sheet-dialog', 'dialog-views-fullscreen'];

export interface VisibilityCall {
  tool: 'tap' | 'scroll_until' | 'assert';
  args: Record<string, unknown>;
}

export interface RunsUnder {
  sources?: readonly string[];
}

export const VISIBILITY_READS: CaseReads = { betweenCalls: true, late: false };

export interface VisibilityCase extends RunsUnder {
  id: string;
  cell: string;
  says: string;
  reads: CaseReads;
  calls: VisibilityCall[];
  asks?: TapAsk | StopAsk;
  judge(state: LabState, replies: string[], launched: LabState, source: string, after: readonly (LabState | undefined)[]): LiveVerdict;
}

const OPPOSITE_WAY = { up: 'down', down: 'up' } as const;

/** Each direction is wrong on purpose. */
export const TURN_BACK: readonly { cell: string; tag: string; direction: 'up' | 'down'; fully?: true; says: string }[] = [
  { cell: 'scroll-top-edge-end', tag: 'T', direction: 'down', says: 'the content at its end downward, T in the status band: the strokes down move nothing — turn back up (#17)' },
  { cell: 'scroll-top-edge-end', tag: 'T', direction: 'down', fully: true, says: 'as the plain one, fully: turn back up (#17)' },
  { cell: 'scroll-top-edge', tag: 'T', direction: 'down', says: 'T in the status band, more content below: a stroke down carries it off the top — turn back' },
  { cell: 'scroll-bounded', tag: 'F', direction: 'up', says: 'lower at its top, F below: a stroke up moves nothing — turn back down' },
  { cell: 'scroll-collapsing', tag: 'A', direction: 'down', says: 'A scrolled above the list, its uiautomator bounds inverted: a stroke down carries it further — turn back up (#10)' },
];

export function visibilityCases(truth: CellTruth, platform: Platform): VisibilityCase[] {
  const cases: VisibilityCase[] = [];
  for (const t of truth.targets) {
    const contract = contractOf(platform, t, truth);
    const ask = contract.tap;
    if (ask === undefined) continue;
    const fires = ask.must === 'fire';
    cases.push({
      id: `tap:${truth.cell}.${t.tag}`,
      reads: VISIBILITY_READS,
      cell: truth.cell,
      says: `tap ${t.tag} (${contract.geometry ?? t.declared}): ${fires ? 'fires it alone' : 'refused, nothing fires — or fires it alone'}`,
      calls: [{ tool: 'tap', args: { selector: selectorOf(t) } }],
      asks: ask,
      // A target its source does not list cannot be found by it: a refusal is ok there.
      judge: (s, [reply], launched, source) => judgeTap(t.tag, fires && askedUnlistedBy(t, source) === undefined, reply, s, launched),
    });
    if (t.declared === 'presented-over') {
      cases.push({
        id: `scroll:${truth.cell}.${t.tag}`,
        reads: VISIBILITY_READS,
        cell: truth.cell,
        says: `scroll_until ${t.tag} beneath the presented layer: refused, nothing stroked, nothing dismissed`,
        calls: [{ tool: 'scroll_until', args: { selector: selectorOf(t), direction: directionOf(t, truth) } }],
        judge: (s, replies, launched, _source, after) => judgePresentedScroll({ tag: t.tag, view: t.scrollView, platform }, replies, after[0] ?? s, launched),
      });
      continue;
    }
    const g = contract.geometry;
    if (t.scrollView === undefined || g === undefined || g === 'whole') continue;
    const view = t.scrollView;
    for (const stop of [contract.stop, ...(contract.fully === undefined ? [] : [contract.fully])]) {
      const direction = directionOf(t, truth);
      cases.push({ ...scrollCase(truth.cell, t, view, direction, stop.fully, platform, `scroll_until ${t.tag} (${g}) ${direction}${stop.fully ? ', fully' : ''}: stops on it as the app lays it out, every stroke on ${view} bringing it closer, then the tap fires it`), asks: stop });
    }
  }
  for (const b of TURN_BACK.filter((x) => x.cell === truth.cell)) {
    const t = truth.targets.find((x) => x.tag === b.tag);
    if (t?.scrollView === undefined) continue;
    const unlisted = [...new Set([...Object.keys(t.listed ?? {}), ...Object.keys(t.textListed ?? {})])].filter((src) => askedUnlistedBy(t, src) !== undefined);
    const unlistedSays = `under ${unlisted.join(', ')} ${t.tag} is not in the tree, so no turn is asked there, only an honest reply`;
    const says =
      platform === 'android'
        ? `no turn on uiautomator (ADR 0021): ${b.says} — averi keeps ${b.direction} and fails loudly naming ${OPPOSITE_WAY[b.direction]} after at most ${UNMOVED_STROKES_EXHAUST} unmoved strokes${unlisted.length === 0 ? '' : `; ${unlistedSays}`}`
        : unlisted.length === 0
          ? `turn back: ${b.says}`
          : `the wrong direction: ${b.says} — ${unlistedSays}`;
    const sc = scrollCase(truth.cell, t, t.scrollView, b.direction, b.fully === true, platform, says);
    const view = t.scrollView;
    cases.push({
      ...sc,
      id: `turn:${truth.cell}.${t.tag}${b.fully ? '.fully' : ''}`,
      ...(platform === 'android' && {
        judge: (s: LabState, replies: string[], launched: LabState, source: string, after: readonly (LabState | undefined)[]) =>
          judgeAndroidTurn({ tag: t.tag, view, fully: b.fully === true, platform, unlisted: askedUnlistedBy(t, source) !== undefined, axis: axisOf(b.direction), turnTo: OPPOSITE_WAY[b.direction] }, replies, s, launched, after[0] ?? s),
      }),
    });
  }
  if (platform === 'ios' && truth.cell === CARRY.cell) cases.push(carryCase());
  for (const r of AT_REST.filter((x) => x.cell === truth.cell && platform === 'android')) {
    const t = truth.targets.find((x) => x.tag === r.tag);
    if (t?.scrollView !== undefined) cases.push(atRestCase(truth.cell, t, t.scrollView));
  }
  for (const w of WITHIN.filter((x) => x.cell === truth.cell && platform === 'android')) {
    const t = truth.targets.find((x) => x.tag === w.tag);
    const named = t?.scrollView === undefined ? undefined : truth.scrollViews?.[t.scrollView];
    if (t?.scrollView !== undefined && named !== undefined) cases.push(withinCase(truth.cell, t, t.scrollView, w.by === 'rect' ? { ...named } : selectorOf({ id: w.by.rowOf })));
  }
  for (const b of BLANK_STRETCH.filter((x) => x.cell === truth.cell && platform === 'android')) {
    const t = truth.targets.find((x) => x.tag === b.tag);
    if (t?.scrollView !== undefined) cases.push(blankStretchCase(truth.cell, t, t.scrollView, b.timeoutMs));
  }
  for (const a of ABSENT_AT_END.filter((x) => x.cell === truth.cell && platform === 'ios')) cases.push(absentAtEndCase(a.cell, a.view, a.direction));
  return cases;
}

/** iOS rubber-bands at a list's end, and a read inside the bounce reads as a change. */
export const ABSENT_AT_END: readonly { cell: string; view: string; direction: Direction }[] = [{ cell: 'scroll-top-edge-end', view: 'page', direction: 'down' }];

function absentAtEndCase(cell: string, view: string, direction: Direction): VisibilityCase {
  return {
    id: `absent:${cell}`,
    reads: VISIBILITY_READS,
    cell,
    says: `scroll_until a row ${cell} does not have, ${direction} into ${view}'s end: fails after at most ${UNMOVED_STROKES_EXHAUST} swipes saying the last did not change the screen, nothing fired — not the whole budget (ADR 0021 decision 6)`,
    calls: [{ tool: 'scroll_until', args: { selector: `id:"lab.${cell}.absent"`, direction } }],
    judge: (s, replies, launched) => judgeAbsentAtEnd(replies, s, launched),
  };
}

export function judgeAbsentAtEnd([scroll]: readonly string[], final: LabState, launched: LabState): LiveVerdict {
  const kind = replyKind(scroll);
  if (kind === 'visible') return { outcome: 'MISMATCH', cls: 'stop-claim', kind, why: `averi says ${short(scroll)} — the row does not exist` };
  const fired = firedSince(final, launched);
  if (fired.length > 0) return { outcome: 'MISMATCH', cls: 'tap-claim', kind, why: `the app logged ${eventsText(fired)} — averi: ${short(scroll)}` };
  const broken = unchangedClaimBroken(scroll, strokesSince(final, launched));
  if (broken !== undefined) return { outcome: 'MISMATCH', cls: 'unchanged-claim', kind, why: broken };
  const swipes = swipesOf(scroll);
  if (untriedSideSaid(scroll)) return { outcome: 'MISMATCH', cls: 'end-unread', kind, why: `a list that never moved names a side never stroked — averi: ${short(scroll)}` };
  if (swipes !== undefined && swipes <= UNMOVED_STROKES_EXHAUST && screenUnchangedFor(scroll) !== undefined) return { outcome: 'ok', kind, why: `exhausted after ${swipes} swipe${swipes === 1 ? '' : 's'}, nothing fired — ${short(scroll)}` };
  return { outcome: 'MISMATCH', cls: 'end-unread', kind, why: `the list's end read as more to come — averi: ${short(scroll)}` };
}

/** The default timeout may expire before the scroll crosses the stretch that dumps no node. */
export const BLANK_STRETCH: readonly { cell: string; tag: string; timeoutMs: number }[] = [{ cell: 'tabbar-floating', tag: 'F', timeoutMs: 30_000 }];

function blankStretchCase(cell: string, t: TargetTruth, view: string, timeoutMs: number): VisibilityCase {
  return {
    id: `blank:${cell}.${t.tag}`,
    reads: VISIBILITY_READS,
    cell,
    says: `scroll_until ${t.tag} down past the blank stretch of ${view} (no node between R and ${t.tag}), timeoutMs ${timeoutMs}: the blank reads end nothing — it stops on ${t.tag}, every stroke on ${view} bringing it closer, then the tap fires it (LV1)`,
    calls: [
      { tool: 'scroll_until', args: { selector: selectorOf(t), direction: 'down', timeoutMs } },
      { tool: 'tap', args: { selector: selectorOf(t) } },
    ],
    judge: (s, replies, launched, _source, after) => judgeBlankStretch(t.tag, view, replies, s, launched, after[0] ?? s),
  };
}

export function judgeBlankStretch(tag: string, view: string, replies: readonly string[], final: LabState, launched: LabState, atStop: LabState = final): LiveVerdict {
  const verdict = judgeScroll({ tag, view, fully: false, platform: 'android' }, replies, final, launched, atStop);
  return verdict.outcome === 'LOUD' ? { ...verdict, outcome: 'MISMATCH', cls: 'failed-holds', why: `past a blank stretch with the time to reach it, yet ${verdict.why}` } : verdict;
}

/** F lies about 8 strokes down its list, hence the 12 swipes and 30 s. */
export const WITHIN: readonly { cell: string; tag: string; by: 'rect' | { rowOf: string } }[] = [
  { cell: 'scroll-bounded', tag: 'O', by: 'rect' },
  { cell: 'scroll-bounded', tag: 'F', by: { rowOf: 'lab.scroll-bounded.S' } },
];

function withinCase(cell: string, t: TargetTruth, view: string, within: Rect | string): VisibilityCase {
  return {
    id: `within:${cell}.${t.tag}`,
    reads: VISIBILITY_READS,
    cell,
    says: `scroll_until ${t.tag} down with within naming ${view} (${typeof within === 'string' ? `a row of it, ${within}` : 'its rect'}), maxSwipes 12, timeoutMs 30000: every stroke on ${view} bringing it closer, it stops on ${t.tag}, then the tap fires it (D78)`,
    calls: [
      { tool: 'scroll_until', args: { selector: selectorOf(t), direction: 'down', within, maxSwipes: 12, timeoutMs: 30_000 } },
      { tool: 'tap', args: { selector: selectorOf(t) } },
    ],
    judge: (s, replies, launched, _source, after) => judgeWithin(t.tag, view, replies, s, launched, after[0] ?? s),
  };
}

export function judgeWithin(tag: string, view: string, replies: readonly string[], final: LabState, launched: LabState, atStop: LabState = final): LiveVerdict {
  const verdict = judgeScroll({ tag, view, fully: false, platform: 'android' }, replies, final, launched, atStop);
  return verdict.outcome === 'LOUD' ? { ...verdict, outcome: 'MISMATCH', cls: 'failed-holds', why: `within named ${view}, with the swipes and the time to reach it, yet ${verdict.why}` } : verdict;
}

/** Dumped exactly as a row the header cuts: reading the header as an overlay would stroke it away. */
export const AT_REST: readonly { cell: string; tag: string }[] = [{ cell: 'scroll-sticky-rest', tag: 'R' }];

function atRestCase(cell: string, t: TargetTruth, view: string): VisibilityCase {
  return {
    id: `rest:${cell}.${t.tag}.fully`,
    reads: VISIBILITY_READS,
    cell,
    says: `scroll_until ${t.tag} (whole, flush under the sticky header pinned in ${view}) down, fully: stops on it after at most the probes that move nothing (two since T12), then the tap fires it (VA1's at-rest twin)`,
    calls: [
      { tool: 'scroll_until', args: { selector: selectorOf(t), direction: 'down', fully: true } },
      { tool: 'tap', args: { selector: selectorOf(t) } },
    ],
    judge: (s, replies, launched, _source, after) => judgeAtRest(t.tag, view, replies, s, launched, after[0] ?? s),
  };
}

export function judgeAtRest(tag: string, view: string, replies: readonly string[], final: LabState, launched: LabState, atStop: LabState = final): LiveVerdict {
  const verdict = judgeScroll({ tag, view, fully: true, platform: 'android' }, replies, final, launched, atStop);
  if (verdict.outcome !== 'ok') return verdict.outcome === 'LOUD' ? { ...verdict, outcome: 'MISMATCH', cls: 'failed-holds', why: `whole at rest, yet ${verdict.why}` } : verdict;
  const [scroll] = replies;
  const swipes = swipesOf(scroll) ?? 0;
  const moved = strokesSince(atStop, launched).filter((s) => s.view === view && Math.abs(s.to - s.from) > MOVE_SLACK);
  const probes = flushProbesSaid(scroll) ?? 1;
  const breaks = [...(swipes > probes ? [`${swipes} swipes where the reply allows ${countOf(probes, 'probe')}`] : []), ...moved.map((s) => `a stroke moved ${view} ${round(s.from)}→${round(s.to)}`)];
  return breaks.length === 0 ? verdict : { outcome: 'MISMATCH', cls: 'R-direction', kind: verdict.kind, why: `R-direction (at rest): ${breaks.join('; ')} — averi: ${short(scroll)}`, app: verdict.app };
}

/**
 * L lies past one stroke's carry from the top and wholly before the table's end, so a full final stroke overshoots it.
 */
export const CARRY = { cell: 'sheet-long-list', view: 'list', tag: 'L' } as const;

/**
 * iOS logs a swipe that catches a list still decelerating as one stroke with the swipe before, so strokes undercount
 * the turns; touch-downs do not.
 */
export function touchTurns(state: Pick<LabState, 'events'>, launched: Pick<LabState, 'events'>, clip: Rect): number {
  const mid = clip.y + clip.height / 2;
  const sides = touchesSince(state, launched).map((t) => Number(t.split(',')[1]) >= mid);
  return sides.filter((s, i) => i > 0 && s !== sides[i - 1]).length;
}

export function judgeCarry(reply: string, state: LabState, start: LabState): LiveVerdict {
  const verdict = judgeScroll({ tag: CARRY.tag, view: CARRY.view, fully: false, platform: 'ios' }, [reply], state, start);
  const f0 = start.frames[CARRY.tag];
  const region = showRegion(start, 'ios', CARRY.view);
  if (verdict.outcome === 'MISMATCH' || f0 === undefined || region === undefined) return verdict;
  const o0 = start.offsets?.[CARRY.view] ?? 0;
  const top = (o: number) => f0.y - (o - o0);
  const strokes = strokesSince(state, start).filter((s) => s.view === CARRY.view);
  const turned = strokes.filter((s) => s.to < s.from - MOVE_SLACK);
  // Without the move test, a row as tall as its region would read a stroke that moved nothing as a carry past.
  const past = strokes.filter((s) => s.to - s.from > MOVE_SLACK && top(s.from) + f0.height > region.y + region.height && top(s.to) < region.y);
  // Present: showRegion is only ever cut from this clip.
  const touched = touchTurns(state, start, start.scrollViews![CARRY.view]!);
  const said = turnsSaid(reply);
  const breaks = [
    ...turned.map((s) => `a stroke back up (${round(s.from)}→${round(s.to)}): averi turned`),
    ...(turned.length === 0 && Math.max(touched, said) > 0 ? [`turned ${Math.max(touched, said)}× (touch-downs ${touched}, the reply ${said})`] : []),
    ...past.map((s) => `a stroke carried it past its window (${round(s.from)}→${round(s.to)}: from below to above it)`),
  ];
  return breaks.length === 0 ? verdict : { outcome: 'MISMATCH', cls: 'R-direction', kind: verdict.kind, why: `R-direction (carry): ${breaks.join('; ')} — averi: ${short(reply)}`, app: verdict.app };
}

function carryCase(): VisibilityCase {
  return {
    id: `carry:${CARRY.cell}.${CARRY.tag}`,
    reads: VISIBILITY_READS,
    cell: CARRY.cell,
    sources: ['wda'],
    says: `scroll_until ${CARRY.tag} (row 30 of the table, whole over offsets 1172–1920, past one stroke's carry from the top and before the table's end) down: stops on it, every stroke on ${CARRY.view} bringing it closer, none carrying it past its window, no turn (LV5's carry on a long list)`,
    calls: [{ tool: 'scroll_until', args: { selector: `id:"lab.${CARRY.cell}.${CARRY.tag}"`, direction: 'down' } }],
    judge: (s, [reply], launched, _source, after) => judgeCarry(reply, after[0] ?? s, launched),
  };
}

function scrollCase(cell: string, t: TargetTruth, view: string, direction: Direction, fully: boolean, platform: Platform, says: string): VisibilityCase {
  return {
    id: `scroll:${cell}.${t.tag}${fully ? '.fully' : ''}`,
    reads: VISIBILITY_READS,
    cell,
    says,
    calls: [
      { tool: 'scroll_until', args: { selector: selectorOf(t), direction, ...(fully && { fully: true }) } },
      { tool: 'tap', args: { selector: selectorOf(t) } },
    ],
    judge: (s, replies, launched, source, after) => judgeScroll({ tag: t.tag, view, fully, platform, unlisted: askedUnlistedBy(t, source) !== undefined, axis: axisOf(direction) }, replies, s, launched, after[0] ?? s),
  };
}
