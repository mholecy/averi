import { BOUNDS_PATTERN, parseBounds } from './android-bounds.js';
import { rectArea, rectIntersection, rectText, sameRect, type FocusedWindow, type KeyboardWitness, type Rect, type SideGestureInsets, type SoftKeyboard, type Stroke, inwardFromSideInset } from './types.js';

const DISPLAY_HEADER = 'Display: mDisplayId=';

const DEFAULT_DISPLAY = 0;

const WINDOW_DISPLAY_RE = /^ {4}mDisplayId=(\d+) /m;

/** A dump with no display header is one display's, whole. */
function defaultDisplayBlock(dump: string): string | undefined {
  const [whole, ...blocks] = dump.split(DISPLAY_HEADER);
  if (blocks.length === 0) return whole;
  return blocks.find((block) => Number.parseInt(block, 10) === DEFAULT_DISPLAY);
}

interface DefaultDisplayFocusRead {
  lines: string;
  focused: WindowBlock;
  windows: WindowBlock[];
}

/**
 * FOCUSED_WINDOW_COMMAND's grep prints no display headers, so the default display's focus line is the one whose
 * window's block names that display. Two such lines, or none, give no answer.
 */
function defaultDisplayFocusRead(dump: string): DefaultDisplayFocusRead | undefined {
  const windows = windowBlocks(dump).filter((w) => w.display === DEFAULT_DISPLAY);
  const starts = [...dump.matchAll(CURRENT_FOCUS_LINE_RE)].map((m) => m.index);
  const perDisplay = starts.map((at, i) => dump.slice(at, starts[i + 1]));
  const focus = perDisplay.flatMap((lines) => {
    const focused = windows.find((w) => w.hash === focusLines(lines)[0]?.hash);
    return focused === undefined ? [] : [{ lines, focused }];
  });
  return focus.length === 1 ? { ...focus[0], windows } : undefined;
}

interface WindowBlock {
  hash: string;
  display: number;
  text: string;
}

function windowBlocks(dump: string): WindowBlock[] {
  const headers = [...dump.matchAll(WINDOW_HEADER_RE)];
  return headers.map((m, i) => {
    const text = dump.slice(m.index, headers[i + 1]?.index ?? dump.length);
    const display = WINDOW_DISPLAY_RE.exec(text)?.[1];
    return { hash: m[1], display: display === undefined ? DEFAULT_DISPLAY : Number(display), text };
  });
}

/** Anchored on both sides, so a longer name ending in `mInputShown=` or a value like `trueish` is no answer. */
const INPUT_SHOWN_RE = /(?:^|\s)mInputShown=(true|false)(?=\s|$)/g;

export const DISPLAYS_ARGV = ['dumpsys', 'window', 'displays'] as const;

/** `-w`, so an earlier line with a longer name cannot be the one `-m1` returns. */
export const INPUT_SHOWN_COMMAND = 'dumpsys input_method | grep -m1 -w mInputShown';

export function parseInputShown(out: string): KeyboardWitness {
  const values = new Set([...out.matchAll(INPUT_SHOWN_RE)].map((m) => m[1]));
  if (values.size !== 1) return 'unknown';
  return values.has('true') ? 'shown' : 'hidden';
}

/**
 * No `-m1` on the region: two lines that disagree must be seen. `true` keeps a grep with no match from failing the
 * call.
 */
export const TOUCHABLE_COMMAND = `${INPUT_SHOWN_COMMAND}; dumpsys window InputMethod | grep -F 'touchable region='; true`;

/** API 33 prints `mCurrentFocus` in `displays`, not in `windows`. */
export const FOCUSED_WINDOW_COMMAND = "dumpsys window displays | grep -E 'mCurrentFocus=|DisplayFrames w='; dumpsys window windows";

const CURRENT_FOCUS_RE = /mCurrentFocus=Window\{([0-9a-f]+) (?:u\d+ ([^\s/}]+\/[^\s}]+)\})?/g;

const CURRENT_FOCUS_LINE_RE = /mCurrentFocus=/g;

const focusLines = (dump: string): { hash: string; component: string | undefined }[] =>
  [...dump.matchAll(CURRENT_FOCUS_RE)].map(([, hash, component]) => ({ hash, component }));
const WINDOW_HEADER_RE = /^ {2}Window #\d+ Window\{([0-9a-f]+) [^\n]*:$/gm;
const WINDOW_TYPE_RE = /\bty=([A-Z_]+|\d+)/;
const WINDOW_FRAME_RE = /^ +Frames: .*? frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/m;
const WINDOW_VISIBLE_RE = /^ {4}isVisible=true$/m;

/**
 * Application windows are types 1-99 and sub-windows 1000-1999 (WindowManager.LayoutParams); a type with no name is
 * dumped as its number.
 */
const APP_WINDOW_TYPES: Readonly<Record<string, number>> = {
  BASE_APPLICATION: 1,
  APPLICATION: 2,
  APPLICATION_STARTING: 3,
  DRAWN_APPLICATION: 4,
  APPLICATION_PANEL: 1000,
  APPLICATION_MEDIA: 1001,
  APPLICATION_SUB_PANEL: 1002,
  APPLICATION_ATTACHED_DIALOG: 1003,
  APPLICATION_MEDIA_OVERLAY: 1004,
  APPLICATION_ABOVE_SUB_PANEL: 1005,
};
const TYPE_BASE_APPLICATION = 1;
const TYPE_APPLICATION_STARTING = 3;
const isAppWindow = (type: number): boolean => (type >= 1 && type <= 99) || (type >= 1000 && type <= 1999);

interface WmWindow {
  hash: string;
  type: number | undefined;
  frame: Rect | undefined;
  visible: boolean;
}

/**
 * `screenAlone` only when no other app window is visible: a translucent activity, a popup or a starting window beside
 * the focus makes it `unknown`. The frame is clipped to the display, as the dump clips its root.
 */
export function parseFocusedWindow(dump: string): FocusedWindow {
  const read = defaultDisplayFocusRead(dump);
  if (read === undefined) return { of: 'unknown' };
  const [, w, h] = /DisplayFrames w=(\d+) h=(\d+)/.exec(read.lines) ?? [];
  if (w === undefined) return { of: 'unknown' };
  const screen = { width: Number(w), height: Number(h) };
  const windows = read.windows.map(wmWindow);
  const focused = wmWindow(read.focused);
  if (focused.type === undefined || focused.frame === undefined || !isAppWindow(focused.type)) return { of: 'unknown' };
  const frame = rectIntersection(focused.frame, { x: 0, y: 0, ...screen });
  if (frame === undefined) return { of: 'unknown' };
  if (focused.type === TYPE_BASE_APPLICATION) {
    const beside = windows.some((x) => x.hash !== focused.hash && x.visible && (x.type === undefined || isAppWindow(x.type)));
    return beside ? { of: 'unknown' } : { of: 'screenAlone', frame };
  }
  if (focused.type === TYPE_APPLICATION_STARTING) return { of: 'unknown' };
  return { of: 'stacked', frame, screen };
}

function wmWindow({ hash, text: block }: WindowBlock): WmWindow {
  const ty = WINDOW_TYPE_RE.exec(block)?.[1];
  const f = WINDOW_FRAME_RE.exec(block);
  const [l, t, r, b] = f === null ? [] : f.slice(1, 5).map(Number);
  return {
    hash,
    type: ty === undefined ? undefined : /^\d+$/.test(ty) ? Number(ty) : APP_WINDOW_TYPES[ty] ?? 0,
    frame: f === null ? undefined : { x: l, y: t, width: r - l, height: b - t },
    visible: WINDOW_VISIBLE_RE.test(block),
  };
}

const TOUCHABLE_REGION_RE = /(?:^|\s)touchable region=SkRegion\(((?:\s*\(\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*\))*)\s*\)/;
const TOUCHABLE_RECT_RE = /\(\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\)/g;

/**
 * Format: `touchable region=SkRegion((left,top,right,bottom)…)`, in screen pixels. Anything not wholly of that shape,
 * or lines that disagree, is `undefined`, never a guess.
 */
export function parseTouchableRegion(out: string): readonly Rect[] | undefined {
  const lines = out.split('\n').filter((line) => line.includes('touchable region='));
  if (lines.length === 0) return undefined;
  const bodies = new Set<string>();
  for (const line of lines) {
    const body = line.match(TOUCHABLE_REGION_RE)?.[1];
    if (body === undefined) return undefined;
    bodies.add(body.replace(/\s+/g, ''));
  }
  if (bodies.size !== 1) return undefined;
  const [body] = bodies;
  const rects: Rect[] = [];
  for (const [, l, t, r, b] of body.matchAll(TOUCHABLE_RECT_RE)) {
    const [left, top, right, bottom] = [l, t, r, b].map(Number);
    if (right < left || bottom < top) return undefined;
    rects.push({ x: left, y: top, width: right - left, height: bottom - top });
  }
  return rects;
}

export interface TouchableRead {
  witness: KeyboardWitness;
  region: readonly Rect[] | undefined;
}

export const touchableRead = (out: string): TouchableRead => ({ witness: parseInputShown(out), region: parseTouchableRegion(out) });

export type RegionRefusal =
  | { kind: 'unreadable' }
  | { kind: 'witness-not-shown'; witness: Exclude<KeyboardWitness, 'shown'> }
  | { kind: 'no-band-rect' }
  | { kind: 'rects-dropped'; dropped: number };

function refusalText(refusal: RegionRefusal): string {
  switch (refusal.kind) {
    case 'unreadable':
      return 'the region could not be read';
    case 'witness-not-shown':
      return `the input method said ${refusal.witness} in the same call`;
    case 'no-band-rect':
      return 'no rect of it is the band';
    case 'rects-dropped':
      return `${refusal.dropped} of its rects lie outside the screen the band spans, or have no area`;
  }
}

/**
 * The region counts only beside a shown band, with `mInputShown` true in the same call and the band itself among its
 * rects: a hidden keyboard's region is not empty, and after a rotation it is stale.
 * docs/bugs/2026-10-05-android-floating-gboard-keyboard.md
 */
export function panelsBeyond(band: Rect, read: TouchableRead): { panels: readonly Rect[]; refused?: RegionRefusal } {
  const { witness, region } = read;
  if (region === undefined) {
    return witness === 'shown' ? { panels: [], refused: { kind: 'unreadable' } } : { panels: [] };
  }
  const beyond = region.filter((r) => !sameRect(r, band));
  if (beyond.length === 0) return { panels: [] };
  if (witness !== 'shown') return { panels: [], refused: { kind: 'witness-not-shown', witness } };
  if (!region.some((r) => sameRect(r, band))) return { panels: [], refused: { kind: 'no-band-rect' } };
  const right = band.x + band.width;
  const bottom = band.y + band.height;
  const panels = beyond.filter((r) => rectArea(r) > 0 && r.x >= 0 && r.y >= 0 && r.x + r.width <= right && r.y + r.height <= bottom);
  const dropped = beyond.length - panels.length;
  return dropped === 0 ? { panels } : { panels, refused: { kind: 'rects-dropped', dropped } };
}

export function regionNotice(band: Rect, read: TouchableRead, panels: readonly Rect[], refused: RegionRefusal): string {
  const region = read.region === undefined ? 'region' : `region ${read.region.map(rectText).join(' + ') || '(empty)'}`;
  return (
    `averi: the soft keyboard window's touchable ${region} beside its band ${rectText(band)} — ` +
    `${refusalText(refused)}, so ${panels.length === 0 ? 'no panel of it is' : 'only part of it is'} judged as covered ` +
    '(docs/bugs/2026-10-05-android-floating-gboard-keyboard.md)'
  );
}

const INSETS_SOURCE_LINE_RE = /^[ \t]*InsetsSource (.*)$/gm;
/** `ITYPE_*` names are Android 13's and older; the others are from 14. */
const IME_INSETS_TYPES = new Set(['ITYPE_IME', 'ime']);
const STATUS_BAR_INSETS_TYPES = new Set(['ITYPE_STATUS_BAR', 'statusBars']);
const NAVIGATION_BAR_INSETS_TYPES = new Set(['ITYPE_NAVIGATION_BAR', 'navigationBars']);
const LEFT_GESTURES_INSETS_TYPE = 'ITYPE_LEFT_GESTURES';
const RIGHT_GESTURES_INSETS_TYPE = 'ITYPE_RIGHT_GESTURES';
/** From Android 14 one type serves both sides, told apart by the frame alone. */
const SYSTEM_GESTURES_INSETS_TYPE = 'systemGestures';
const DISPLAY_FRAMES_RE = /^[ \t]*DisplayFrames w=(\d+) h=(\d+) r=(\d+)[ \t]*$/gm;
/** Anchored on both sides: a longer key with the same ending, or a longer value, must not be read as this one. */
const INSETS_TYPE_RE = /(?:^|\s)type=(\S+)/;
const INSETS_FRAME_RE = new RegExp(String.raw`(?:^|\s)frame=(${BOUNDS_PATTERN})(?=\s|$)`);
const INSETS_VISIBLE_RE = /(?:^|\s)visible=(true|false)(?=\s|$)/;
const IME_SHOWING_LINE_RE = /^[ \t]*mIsImeShowing=(true|false)[ \t]*$/gm;

/**
 * `visible=` decides, never the frame: a keyboard animating out keeps its full frame. `unknown` whenever the dump is
 * incomplete or disagrees with itself: a false `shown` would press back and navigate, a false `hidden` switches the
 * guard off.
 */
export function parseImeInsets(dump: string): SoftKeyboard {
  const unknown: SoftKeyboard = { state: 'unknown' };
  const block = defaultDisplayBlock(dump);
  if (block === undefined) return unknown;
  let recognised = 0;
  const entries = new Set<string>();
  for (const [, body] of block.matchAll(INSETS_SOURCE_LINE_RE)) {
    const type = body.match(INSETS_TYPE_RE)?.[1];
    const frame = body.match(INSETS_FRAME_RE)?.[1];
    const visible = body.match(INSETS_VISIBLE_RE)?.[1];
    const reads = type !== undefined && frame !== undefined && visible !== undefined;
    if (reads) recognised++;
    if (type === undefined || !IME_INSETS_TYPES.has(type)) continue;
    if (!reads) return unknown;
    entries.add(visible === 'true' ? frame : 'hidden');
  }
  const flags = new Set([...block.matchAll(IME_SHOWING_LINE_RE)].map((m) => m[1]));
  if (recognised === 0 || entries.size > 1 || flags.size > 1) return unknown;
  const [entry] = entries;
  const [showing] = flags;
  if (entry === undefined) return showing === 'false' ? { state: 'hidden' } : unknown;
  if (entry === 'hidden') return showing === 'true' ? unknown : { state: 'hidden' };
  const rect = parseBounds(entry);
  if (rect.width <= 0 || rect.height <= 0 || showing === 'false') return unknown;
  return { state: 'shown', frame: rect };
}

export function parseStatusBand(dump: string): number | undefined {
  const block = defaultDisplayBlock(dump);
  if (block === undefined) return undefined;
  const entries = new Set<number | 'none'>();
  for (const [, body] of block.matchAll(INSETS_SOURCE_LINE_RE)) {
    const type = body.match(INSETS_TYPE_RE)?.[1];
    if (type === undefined || !STATUS_BAR_INSETS_TYPES.has(type)) continue;
    const frame = body.match(INSETS_FRAME_RE)?.[1];
    const visible = body.match(INSETS_VISIBLE_RE)?.[1];
    const rect = frame === undefined ? undefined : parseBounds(frame);
    entries.add(rect === undefined || visible !== 'true' || rect.y !== 0 || rect.width <= 0 || rect.height <= 0 ? 'none' : rect.height);
  }
  const [band] = entries;
  return entries.size === 1 && band !== 'none' ? band : undefined;
}

/**
 * The top of a bar across the bottom of an upright portrait display. A turned or natural-landscape display has none:
 * the band is kept, and would be applied to the turned screen after a rotation.
 */
export function parseNavigationBand(dump: string): number | undefined {
  const block = defaultDisplayBlock(dump);
  if (block === undefined) return undefined;
  const size = uprightDisplaySize(block);
  if (size === undefined) return undefined;
  const { w, h } = size;
  const entries = new Set<number | 'none'>();
  for (const [, body] of block.matchAll(INSETS_SOURCE_LINE_RE)) {
    const type = body.match(INSETS_TYPE_RE)?.[1];
    if (type === undefined || !NAVIGATION_BAR_INSETS_TYPES.has(type)) continue;
    const frame = body.match(INSETS_FRAME_RE)?.[1];
    const visible = body.match(INSETS_VISIBLE_RE)?.[1];
    const rect = frame === undefined ? undefined : parseBounds(frame);
    const acrossTheBottom = rect !== undefined && rect.x === 0 && rect.width === w && rect.y > 0 && rect.y + rect.height === h && rect.height > 0 && rect.height < rect.width;
    entries.add(rect === undefined || visible !== 'true' || !acrossTheBottom ? 'none' : rect.y);
  }
  const [band] = entries;
  return entries.size === 1 && band !== 'none' ? band : undefined;
}

function uprightDisplaySize(block: string): { w: number; h: number } | undefined {
  const frames = [...block.matchAll(DISPLAY_FRAMES_RE)];
  if (new Set(frames.map(([line]) => line.trim())).size !== 1) return undefined;
  const [, w, h, r] = frames[0].map(Number);
  return r !== 0 || w > h ? undefined : { w, h };
}

/**
 * API 33 lists the insets with empty frames under 3-button navigation: no inset. Left is the frame's right edge, right
 * its left edge.
 */
export function parseSideGestureInsets(dump: string): SideGestureInsets {
  const block = defaultDisplayBlock(dump);
  if (block === undefined) return {};
  const size = uprightDisplaySize(block);
  if (size === undefined) return {};
  const { w, h } = size;
  const left = new Set<number | 'none'>();
  const right = new Set<number | 'none'>();
  for (const [, body] of block.matchAll(INSETS_SOURCE_LINE_RE)) {
    const type = body.match(INSETS_TYPE_RE)?.[1];
    const rect = parseBounds(body.match(INSETS_FRAME_RE)?.[1]);
    const shown = body.match(INSETS_VISIBLE_RE)?.[1] === 'true' && rect.y === 0 && rect.height === h && rect.width > 0 && 2 * rect.width < w;
    const atLeft = shown && rect.x === 0;
    const atRight = shown && rect.x + rect.width === w;
    if (type === LEFT_GESTURES_INSETS_TYPE) left.add(atLeft ? rect.width : 'none');
    else if (type === RIGHT_GESTURES_INSETS_TYPE) right.add(atRight ? rect.x : 'none');
    else if (type === SYSTEM_GESTURES_INSETS_TYPE && atLeft) left.add(rect.width);
    else if (type === SYSTEM_GESTURES_INSETS_TYPE && atRight) right.add(rect.x);
  }
  const edge = (entries: Set<number | 'none'>): number | undefined => {
    const [inset] = entries;
    return entries.size === 1 && inset !== 'none' ? inset : undefined;
  };
  const l = edge(left);
  const r = edge(right);
  return { ...(l !== undefined && { left: l }), ...(r !== undefined && { right: r }) };
}

const OUTER_SHARE = 8;

/**
 * `screen` is the display in its natural rotation and never turns with it, so a point outside it is no candidate. With
 * no insets kept, the outer eighth of the width on each side counts.
 */
export function mayBeBackGesture(stroke: Stroke, screen: { width: number; height: number }, kept: SideGestureInsets | undefined): boolean {
  const { width, height } = screen;
  const inside = ({ x, y }: { x: number; y: number }): boolean => x >= 0 && x < width && y >= 0 && y < height;
  if (height <= width || !inside(stroke.from) || !inside(stroke.to)) return false;
  const insets = kept !== undefined && (kept.left !== undefined || kept.right !== undefined) ? kept : { left: width / OUTER_SHARE, right: width - width / OUTER_SHARE };
  return inwardFromSideInset(stroke, insets) !== undefined;
}

export const CHOOSER_FOCUS_COMMAND = "dumpsys window displays | grep -E 'Display: mDisplayId=|mCurrentFocus=|mFocusedApp='";

// The component capture is written twice, here and in CURRENT_FOCUS_RE, on purpose: Stryker mutates only regex
// literals.
/**
 * API 29 wraps the ActivityRecord in a window token. The component ends at `}` on API 33 and at the space before the
 * task on API 36.
 */
const FOCUSED_APP_RE = /mFocusedApp=[^\n]*?ActivityRecord\{[0-9a-f]+ u\d+ ([^\s/}]+\/[^\s}]+)[ }]/;

export interface DisplayFocus {
  app?: string;
  window?: string;
}

export function defaultDisplayFocus(dump: string): DisplayFocus {
  const block = defaultDisplayBlock(dump) ?? '';
  const app = FOCUSED_APP_RE.exec(block)?.[1];
  const window = focusLines(block).find((line) => line.component !== undefined)?.component;
  return { ...(app !== undefined && { app }), ...(window !== undefined && { window }) };
}
