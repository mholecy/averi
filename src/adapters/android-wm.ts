import { BOUNDS_PATTERN, parseBounds } from './android-bounds.js';
import { rectArea, rectIntersection, rectText, sameRect, type FocusedWindow, type KeyboardWitness, type Rect, type SideGestureInsets, type SoftKeyboard, type Stroke, inwardFromSideInset } from './types.js';

/**
 * The window manager's and the input method's dumps (`dumpsys window …`, `dumpsys input_method`) as the adapter reads
 * them: each read's shell line and its parser, with no device call here (android.ts sends the lines) — and the API-33
 * rules that decide what of the keyboard window's touchable region to trust (`panelsBeyond`, with `RegionRefusal` and
 * the notice that says a refusal, `regionNotice`), which the adapter's keyboard oracle applies before it answers.
 *
 * The reads of `dumpsys window displays` and `dumpsys window windows` (parseImeInsets, parseStatusBand,
 * parseNavigationBand, parseFocusedWindow, defaultDisplayFocus) answer for one display, the default one: another
 * display's lines are never read (ADR 0041's A35 amendment). The input method's reads (parseInputShown,
 * parseTouchableRegion) have no display in them and are read whole.
 */

/** What opens each display's block in `dumpsys window displays`, its id after it: `Display: mDisplayId=0 (organized)`. */
const DISPLAY_HEADER = 'Display: mDisplayId=';

/**
 * The default display (`Display.DEFAULT_DISPLAY`): where `am start` with no `--display` starts the app and the link,
 * and what `input tap`/`swipe` and `screencap` with no `-d` act on — the display averi verifies.
 */
const DEFAULT_DISPLAY = 0;

/** A window block's display: the `mDisplayId=<n> rootTaskId=…` line its header opens on (API 33, tests/fixtures). */
const WINDOW_DISPLAY_RE = /^ {4}mDisplayId=(\d+) /m;

/**
 * The default display's block of `dumpsys window displays` (whole or grepped), from its header to the next; `undefined`
 * when the dump heads blocks but none is the default display's. A dump with no header is one display's, whole: every
 * captured one-display dump is the default display's.
 */
function defaultDisplayBlock(dump: string): string | undefined {
  const [whole, ...blocks] = dump.split(DISPLAY_HEADER);
  if (blocks.length === 0) return whole;
  return blocks.find((block) => Number.parseInt(block, 10) === DEFAULT_DISPLAY);
}

/** The default display's part of FOCUSED_WINDOW_COMMAND's answer. */
interface DefaultDisplayFocusRead {
  /** Its focus line and the lines after it, up to the next display's focus line: its `DisplayFrames` size. */
  lines: string;
  /** The focused window's block. */
  focused: WindowBlock;
  /** Its window blocks, in the dump's order, the focused one among them. */
  windows: WindowBlock[];
}

/**
 * The default display's part of FOCUSED_WINDOW_COMMAND's answer. The grep prints no display headers, but each display's
 * `mCurrentFocus` line comes before its own `DisplayFrames` line, and each window block names its display
 * (`mDisplayId=<n>`; a block that names none is the default display's). The default display's focus line is the one
 * whose window's block is that display's. `undefined` when no focus line is: a `null` focus (only the top-focused
 * display has a window focus), one whose window the dump does not list (no display can be told), or two that both
 * name a window of the default display's (no one focus).
 */
function defaultDisplayFocusRead(dump: string): DefaultDisplayFocusRead | undefined {
  const windows = windowBlocks(dump).filter((w) => w.display === DEFAULT_DISPLAY);
  // The windows dump prints no focus or size line (the census, tests/adapters/android-wm.test.ts), so the last
  // display's lines may run on into it.
  const starts = [...dump.matchAll(CURRENT_FOCUS_LINE_RE)].map((m) => m.index);
  const perDisplay = starts.map((at, i) => dump.slice(at, starts[i + 1]));
  const focus = perDisplay.flatMap((lines) => {
    const focused = windows.find((w) => w.hash === focusLines(lines)[0]?.hash);
    return focused === undefined ? [] : [{ lines, focused }];
  });
  return focus.length === 1 ? { ...focus[0], windows } : undefined;
}

/** One window block of `dumpsys window windows`: its hash, its display, its text to the next block. */
interface WindowBlock {
  hash: string;
  display: number;
  text: string;
}

/** Each window block of `dumpsys window windows`, in the dump's order. A block that names no display is the default display's. */
function windowBlocks(dump: string): WindowBlock[] {
  const headers = [...dump.matchAll(WINDOW_HEADER_RE)];
  return headers.map((m, i) => {
    const text = dump.slice(m.index, headers[i + 1]?.index ?? dump.length);
    const display = WINDOW_DISPLAY_RE.exec(text)?.[1];
    return { hash: m[1], display: display === undefined ? DEFAULT_DISPLAY : Number(display), text };
  });
}

/**
 * `mInputShown=<bool>` as a whole `key=value` word: it follows whitespace (it
 * is the LAST word of a line of such words) and its value ends at whitespace
 * or the line's end, so neither `…mInputShown=` as the tail of a longer name
 * (`mPrevmInputShown=`) nor
 * `mInputShown=trueish` reads as an answer.
 */
const INPUT_SHOWN_RE = /(?:^|\s)mInputShown=(true|false)(?=\s|$)/g;

/**
 * The window manager's displays dump as one `shell` argv (android.ts#AndroidAdapter.keyboardState, and #systemBands
 * beside it): the IME's inset band and the system bars, read by parseImeInsets, parseStatusBand and
 * parseNavigationBand. Exported so a
 * sampler asks it word for word (scripts/perf/keyboard-rounds.ts).
 */
export const DISPLAYS_ARGV = ['dumpsys', 'window', 'displays'] as const;

/**
 * A `rawShell` line (the adapter's named exception to quoted argv, adb-shell.ts):
 * ONE argument for `adb shell`, run by the device's sh as written, so the
 * pipe runs on the device. Every word in it is a constant that needs no
 * quoting. Exported so the live goldens ask it word for word.
 */
export const INPUT_SHOWN_COMMAND = 'dumpsys input_method | grep -m1 -w mInputShown';

/**
 * The input method manager's own "is the keyboard shown" out of (a grep of)
 * `dumpsys input_method`. One value, or several that agree; anything else —
 * no such word, an unreadable value, two that disagree — is `unknown`. (The
 * device-side `grep -m1` returns one line, so "two that disagree" only
 * guards multi-line input: fixtures, or a future unfiltered read.)
 */
export function parseInputShown(out: string): KeyboardWitness {
  const values = new Set([...out.matchAll(INPUT_SHOWN_RE)].map((m) => m[1]));
  if (values.size !== 1) return 'unknown';
  return values.has('true') ? 'shown' : 'hidden';
}

/**
 * keyboardTouchable's one `rawShell` line: the witness's own filtered read,
 * then every `touchable region=` line of the IME window's dump (no `-m1`:
 * two that disagree must be seen, parseTouchableRegion reads them as none),
 * then `true`, so a grep that matched nothing does not fail the call. Every
 * word a constant. Exported so the live goldens ask it word for word.
 */
export const TOUCHABLE_COMMAND = `${INPUT_SHOWN_COMMAND}; dumpsys window InputMethod | grep -F 'touchable region='; true`;

/**
 * The window manager's word on the focused window, in one shell line: the focus and the display's size out of `dumpsys
 * window displays` (API 33 prints `mCurrentFocus` there, not in `windows`; one pair each per display, the focus line
 * first, the top-focused display last, no display header), then `dumpsys window windows` — each window's hash, display
 * (`mDisplayId=`), type (`mAttrs … ty=`), frame (`Frames: … frame=`) and `isVisible=`; defaultDisplayFocusRead tells
 * the default display's lines from them. Every word a constant; the line's status is the last command's.
 */
export const FOCUSED_WINDOW_COMMAND = "dumpsys window displays | grep -E 'mCurrentFocus=|DisplayFrames w='; dumpsys window windows";

/**
 * The focused window, one line a display: `mCurrentFocus=Window{c6f91da u0 dev.averi.lab/…}` (`mCurrentFocus=null` in
 * a transition) — its hash, and its component when the record names one (`u<user> <pkg>/<class>}`, ended by the
 * record's `}`; a window named by a title, `Window{… u0 NotificationShade}`, has none). The hash is read of any
 * `Window{<hash> ` record, the component of the user-token shape only (every captured line has the token:
 * tests/adapters/android-wm.test.ts).
 */
const CURRENT_FOCUS_RE = /mCurrentFocus=Window\{([0-9a-f]+) (?:u\d+ ([^\s/}]+\/[^\s}]+)\})?/g;

/** A focus line, `null` or not: each display prints one, and the focus read is cut at each. */
const CURRENT_FOCUS_LINE_RE = /mCurrentFocus=/g;

const focusLines = (dump: string): { hash: string; component: string | undefined }[] =>
  [...dump.matchAll(CURRENT_FOCUS_RE)].map(([, hash, component]) => ({ hash, component }));
/** One window's block of `dumpsys window windows`: its header, `  Window #9 Window{c6f91da u0 …}:`. */
const WINDOW_HEADER_RE = /^ {2}Window #\d+ Window\{([0-9a-f]+) [^\n]*:$/gm;
/** A window's type, the first `ty=` of its block — `mAttrs`'s (its `paramsForRotation` follow): a name, or a number for a type with none. */
const WINDOW_TYPE_RE = /\bty=([A-Z_]+|\d+)/;
/** A window's frame on the display: `Frames: parent=… display=… frame=[0,66][1080,2153] last=…`. */
const WINDOW_FRAME_RE = /^ +Frames: .*? frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/m;
/** A window shown on the display: WindowState.isVisible's own line. */
const WINDOW_VISIBLE_RE = /^ {4}isVisible=true$/m;

/**
 * The window types of an app (`WindowManager.LayoutParams`): application windows 1–99 and sub-windows 1000–1999, by
 * the names the dump prints for them. A type the dump prints as a number (`ty=2040`) is read as that number.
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
 * The focused window out of FOCUSED_WINDOW_COMMAND's answer (types.ts#FocusedWindow):
 * - `stacked` — the focus is an app's window that is not the activity's own (TYPE_BASE_APPLICATION) nor a starting
 *   window: a Dialog's (TYPE_APPLICATION), a panel; with its frame and the display's size;
 * - `screenAlone` — the focus is the activity's own window and no OTHER window of an app is visible (a translucent
 *   activity over another, a non-focusable popup, a starting window all fail this); with its frame;
 * - `unknown` — anything else: no focus (a transition), a focus the windows dump does not list, no display size, a
 *   system window focused (the notification shade), a dump cut short or not this one.
 * The frame is clipped to the display, as the dump clips its root: the window manager may lay a window past the
 * screen's edge (dialog-fullscreen's `Requested w=1081` of a 1080 screen; API 33's `Frames: … frame=` prints it
 * clipped, `mAttrs` does not). A frame wholly off the display is none: `unknown`. Which window of the dump the
 * uiautomator root is, is not decided here: ui-tree/window-mark.ts matches the frame.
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

/** `touchable region=SkRegion(<rects>)` — the whole line's value, the rects read by TOUCHABLE_RECT_RE. */
const TOUCHABLE_REGION_RE = /(?:^|\s)touchable region=SkRegion\(((?:\s*\(\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\s*\))*)\s*\)/;
/** One `(l,t,r,b)` of an SkRegion. */
const TOUCHABLE_RECT_RE = /\(\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\)/g;

/**
 * The IME window's touchable region out of (a grep of) `dumpsys window
 * InputMethod`. The shape, measured on API 33:
 *   touchable region=SkRegion((359,1269,1040,1912)(0,2088,1080,2220))   floating Gboard
 *   touchable region=SkRegion((0,1398,1080,2220))                       docked
 * — Skia's region as `(left,top,right,bottom)` per rect, any number of them,
 * in screen pixels (uiautomator's units). Read as rects `{x, y, width,
 * height}`; whitespace between the numbers and groups is tolerated. Never
 * guessed: no such line, a line whose region is not wholly `(l,t,r,b)`
 * groups (a different notation, a truncated dump), a rect with right < left
 * or bottom < top, or several lines that do not all say the same thing →
 * `undefined`, and the caller reads no panel (the band alone). `SkRegion()`
 * — an empty region — is `[]`.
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

/**
 * What TOUCHABLE_COMMAND read, in one call (android.ts#AndroidAdapter.keyboardTouchable): the input method's own
 * "shown" (the same fact as the oracle's `witness()`, from the same call as the region, so the two are of one moment)
 * and the keyboard window's touchable region as rects in screen units — `undefined` when the call failed, printed no
 * region, or printed one parseTouchableRegion could not read whole. Raw facts, no policy: what of it counts is
 * `panelsBeyond`'s. Exported as android.ts#AndroidAdapter.keyboardTouchable's answer, and for the tests'
 * tests/helpers/android-dumps.ts#admitted.
 */
export interface TouchableRead {
  witness: KeyboardWitness;
  region: readonly Rect[] | undefined;
}

/** TOUCHABLE_COMMAND's output read as one `TouchableRead`: both facts from the same text, so of one moment. */
export const touchableRead = (out: string): TouchableRead => ({ witness: parseInputShown(out), region: parseTouchableRegion(out) });

/**
 * Why `panelsBeyond` refused a region, or part of one — a closed set, one
 * case per rule it applies (not a free string, so a test or a caller need
 * not match its wording):
 * - `unreadable`: the input method said `shown` in the same call and the
 *   region line was missing or could not be read whole;
 * - `witness-not-shown`: the region held rects beside the band, but the
 *   input method said `hidden` or `unknown` in the same call;
 * - `no-band-rect`: no rect of the region is the band, byte for byte;
 * - `rects-dropped`: `dropped` of its rects lie outside the screen the band
 *   spans or have no area (the rest are admitted).
 * Rendered in one place, `refusalText`.
 */
export type RegionRefusal =
  | { kind: 'unreadable' }
  | { kind: 'witness-not-shown'; witness: Exclude<KeyboardWitness, 'shown'> }
  | { kind: 'no-band-rect' }
  | { kind: 'rects-dropped'; dropped: number };

/** The clause the refusal notice says for a refusal — the one rendering of `RegionRefusal`. */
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
 * Which rects of the keyboard window's touchable region count as covered
 * BESIDE the inset band (the floating-Gboard device check, the bug note
 * below), and — when the region held something it did NOT admit, or could
 * not be read although the input method said shown — why (`refused`, for the
 * one-line notice the adapter writes, `regionNotice`: a device check must be able to tell
 * "no panel" from "a panel refused, and for which reason"). `refused`
 * is absent for a region that is just the band (docked) and for a call that
 * failed whole (nothing was learned). Measured on API 33 (emulator-5554,
 * 1080x2220): a floating Gboard's band was its 132-px collapse strip
 * `[0,2088][1080,2220]` and its region
 * `SkRegion((359,1269,1040,1912)(0,2088,1080,2220))` — the panel is the
 * second rect; a docked one's region was exactly its band; a HIDDEN one's
 * region was not empty, and after a landscape keyboard it was stale, in
 * landscape coordinates, in portrait. So the region is never evidence on
 * its own, and the rules are:
 * - only beside a `shown` band — the oracle's `panels(band)` is asked only then;
 * - only when the input method, in the same call, says SHOWN (its
 *   `mInputShown`) — `hidden` and `unknown` alike admit nothing: this is a
 *   precondition for new evidence, not the veto over a band the window
 *   state already reported (ui-tree/keyboard-cover.ts#witnessDenies), so a witness that cannot be
 *   asked leaves the band alone;
 * - only a region that holds the band itself, byte for byte — every shown
 *   region measured did; one that does not is not of this moment (the
 *   stale-rotation case) or not of a shape that was measured, and is
 *   ignored whole;
 * - of the rest, every rect with positive area that lies inside the screen
 *   the band spans — from 0,0 to the band's right and bottom edges, the
 *   current orientation by construction (a docked or collapsed band runs
 *   the screen's width to its bottom) — and is not the band.
 * Fail open everywhere, as the keyboard reading does: an unreadable region
 * (`undefined`) is none. Docked: nothing beyond the band.
 * docs/bugs/2026-10-05-android-floating-gboard-keyboard.md
 *
 * THE BRITTLE PART: the exact-band test. A floating
 * keyboard whose region strip is not equal to its inset frame — another
 * navigation mode, a strip that leaves out the nav bar, an IME whose
 * touchable insets differ from its content insets, a band that is not full
 * width (a side nav bar, landscape, a split keyboard), where Skia's region
 * would merge a panel sharing its rows into other rects — has its whole
 * region dropped, and the panel goes back to being invisible: the `d`-key
 * tap of the device check, no worse than with no panel read. None of these is
 * measured; each refusal is SAID once (`refused`), so a device check can
 * tell them apart.
 *
 * Applied by android.ts#AndroidAdapter.keyboardPanels, and by the live golden's kf judges (measuredPanel in
 * scripts/truth/live-forms.ts), which admit a floating panel by these rules and no others.
 */
export function panelsBeyond(band: Rect, read: TouchableRead): { panels: readonly Rect[]; refused?: RegionRefusal } {
  const { witness, region } = read;
  if (region === undefined) {
    // Said only when the input method said shown in the same call: the call ran, and the region line was missing or
    // unreadable.
    return witness === 'shown' ? { panels: [], refused: { kind: 'unreadable' } } : { panels: [] };
  }
  const beyond = region.filter((r) => !sameRect(r, band));
  if (beyond.length === 0) return { panels: [] }; // the band alone (docked), or an empty region
  if (witness !== 'shown') return { panels: [], refused: { kind: 'witness-not-shown', witness } };
  if (!region.some((r) => sameRect(r, band))) return { panels: [], refused: { kind: 'no-band-rect' } };
  const right = band.x + band.width;
  const bottom = band.y + band.height;
  const panels = beyond.filter((r) => rectArea(r) > 0 && r.x >= 0 && r.y >= 0 && r.x + r.width <= right && r.y + r.height <= bottom);
  const dropped = beyond.length - panels.length;
  return dropped === 0 ? { panels } : { panels, refused: { kind: 'rects-dropped', dropped } };
}

/**
 * The one-line `averi:` notice for a region `panelsBeyond` refused: the read's region, the band, why
 * (`refusalText`), and how much of it is still judged — `panels`, what was admitted. The adapter writes it on stderr,
 * each distinct line once (android.ts#AndroidAdapter.keyboardPanels).
 */
export function regionNotice(band: Rect, read: TouchableRead, panels: readonly Rect[], refused: RegionRefusal): string {
  const region = read.region === undefined ? 'region' : `region ${read.region.map(rectText).join(' + ') || '(empty)'}`;
  return (
    `averi: the soft keyboard window's touchable ${region} beside its band ${rectText(band)} — ` +
    `${refusalText(refused)}, so ${panels.length === 0 ? 'no panel of it is' : 'only part of it is'} judged as covered ` +
    '(docs/bugs/2026-10-05-android-floating-gboard-keyboard.md)'
  );
}

/** One `InsetsSource …` entry of a display's InsetsState, as `dumpsys window displays` lists it. */
const INSETS_SOURCE_LINE_RE = /^[ \t]*InsetsSource (.*)$/gm;
/** The IME's insets type: `ITYPE_IME` up to Android 13, `ime` (WindowInsets.Type.toString) from 14. */
const IME_INSETS_TYPES = new Set(['ITYPE_IME', 'ime']);
/** The status bar's insets type: `ITYPE_STATUS_BAR` up to Android 13, `statusBars` from 14 (both in the real dumps, tests/fixtures). */
const STATUS_BAR_INSETS_TYPES = new Set(['ITYPE_STATUS_BAR', 'statusBars']);
/** The navigation bar's insets type: `ITYPE_NAVIGATION_BAR` up to Android 13 (in the real dumps, tests/fixtures), `navigationBars` from 14. */
const NAVIGATION_BAR_INSETS_TYPES = new Set(['ITYPE_NAVIGATION_BAR', 'navigationBars']);
/** The side gesture insets' types, `ITYPE_LEFT_GESTURES` and `ITYPE_RIGHT_GESTURES` up to Android 13 (in the real dumps, tests/fixtures). */
const LEFT_GESTURES_INSETS_TYPE = 'ITYPE_LEFT_GESTURES';
const RIGHT_GESTURES_INSETS_TYPE = 'ITYPE_RIGHT_GESTURES';
/** The system gestures' type from Android 14 (WindowInsets.Type.toString), its side told by its frame alone: no fixture holds one. */
const SYSTEM_GESTURES_INSETS_TYPE = 'systemGestures';
/** A display's size and rotation as `dumpsys window displays` lists it, one line a display: `DisplayFrames w=1080 h=2220 r=0` (API 33 and 36 alike, tests/fixtures). */
const DISPLAY_FRAMES_RE = /^[ \t]*DisplayFrames w=(\d+) h=(\d+) r=(\d+)[ \t]*$/gm;
/**
 * The three tokens of an InsetsSource entry parseImeInsets reads. Each is anchored on BOTH sides — a token starts the entry or
 * follows whitespace, and its value ends at whitespace or the line's end —
 * because the entry is a run of `key=value` words and an unanchored match
 * reads a neighbour: `frame=` is the tail of `visibleFrame=` (API ≤ 33
 * prints both, and the hidden keyboard's visibleFrame is NOT empty),
 * `visible=` the tail of any `…visible=`, `type=` of any `…type=`; and
 * `visible=trueish` must not read as true. All pinned.
 */
const INSETS_TYPE_RE = /(?:^|\s)type=(\S+)/;
const INSETS_FRAME_RE = new RegExp(String.raw`(?:^|\s)frame=(${BOUNDS_PATTERN})(?=\s|$)`);
const INSETS_VISIBLE_RE = /(?:^|\s)visible=(true|false)(?=\s|$)/;
/**
 * DisplayPolicy's own line in the same dump — the second witness
 * parseImeInsets asks. A whole line, nothing else on it: the same text
 * mid-line (inside some other object's toString) is not that field.
 */
const IME_SHOWING_LINE_RE = /^[ \t]*mIsImeShowing=(true|false)[ \t]*$/gm;

/**
 * Read the soft keyboard's state out of `dumpsys window displays`.
 *
 * The line it reads is the display's InsetsState entry for the IME — the
 * insets the window manager hands to apps, i.e. the screen area the keyboard
 * takes from them, in screen pixels (uiautomator's units):
 *
 *   API 33, shown   (measured on the emulator, Settings search):
 *     InsetsSource type=ITYPE_IME frame=[0,1398][1080,2220] visibleFrame=[0,1398][1080,2220] visible=true insetsRoundedCornerFrame=false
 *   API 33, hidden  (same device):
 *     InsetsSource type=ITYPE_IME frame=[0,0][0,0] visibleFrame=[0,2088][1080,2220] visible=false insetsRoundedCornerFrame=false
 *   API 33, ~0.4 s after `back` hid it (the hide animation still running):
 *     InsetsSource type=ITYPE_IME frame=[0,1398][1080,2220] visibleFrame=[0,1398][1080,2220] visible=false insetsRoundedCornerFrame=false
 *   API 36, a booted device that has not shown a keyboard yet (measured):
 *   NO ime entry — the list holds only
 *     InsetsSource id=ab460000 type=statusBars frame=[0,0][1080,66] visible=true flags= sideHint=TOP boundingRects=null
 *   API 37, shown (tests/fixtures/truth/android-averi_lab37-api37/form-keyboard.ime.json):
 *     InsetsSource id=3 type=ime frame=[0,1398][1080,2220] visibleFrame=[0,1398][1080,2220] visible=true flags= sideHint=BOTTOM
 *   API 37, hidden again: `frame=[0,0][0,0] visibleFrame=[0,2088][1080,2220] visible=false flags=INVALID`
 *
 * What the measurements force:
 * - `visible=` decides, never the frame alone: a hidden keyboard keeps a
 *   non-empty `visibleFrame` (the nav-bar strip) and, while it animates out,
 *   its full `frame`. `visibleFrame` is not read at all (every version
 *   measured prints it, see the table above).
 * - Only the `InsetsSource …` lines that START a line are read — the state
 *   list. The same text recurs as `mSource=InsetsSource …` under each
 *   provider, and `InsetsSourceControl …` is a different object.
 *
 * The second witness: DisplayPolicy's `mIsImeShowing=<bool>` line,
 * printed in the same dump. Measured:
 * `mIsImeShowing=true` (with `mImeHeight=756`) beside the shown line on API
 * 33, `mIsImeShowing=false` beside the hidden one, and `mIsImeShowing=false`
 * on the API 36 device with no ime entry. Its value DURING the show/hide
 * animations was not captured. On API 30–32 the line may not be printed at
 * all — UNVERIFIED, no such device was at hand — which is why its absence is
 * tolerated where the InsetsSource entry speaks for itself.
 *
 * Never guess (the answer gates a `back` key press, which NAVIGATES when no
 * keyboard is up — so the worst outcome is a false `shown`, the second worst
 * a silent `hidden`; `unknown` costs nothing):
 * - no InsetsSource entry that reads fully (type, frame, visible) → unknown:
 *   the format is not one this parser knows;
 * - an IME entry that does not read fully, or a visible one with an empty
 *   frame → unknown;
 * - several IME entries, or several `mIsImeShowing` lines, that do not all
 *   say the same thing (state, and frame when visible) → unknown: one
 *   display prints one of each, so this is a dump not of the known shape.
 *   Another display's entry and witness are not read at all
 *   (defaultDisplayBlock: each display prints its own IME entry and
 *   `mIsImeShowing`, tests/fixtures/*-two-display-*); no default display's
 *   block among the headers → unknown;
 * - `shown` = a visible IME entry with a frame, and `mIsImeShowing` not
 *   saying false (true, or absent);
 * - `hidden` = an IME entry with visible=false, and `mIsImeShowing` not
 *   saying true (false, or absent);
 * - NO IME entry: `hidden` only when `mIsImeShowing=false` says so (the API
 *   36 measurement). Otherwise unknown — a dump truncated before the entry,
 *   or an Android that renamed the type, must not silently switch the guard
 *   off or stop `dismissKeyboard` pressing back.
 */
export function parseImeInsets(dump: string): SoftKeyboard {
  const unknown: SoftKeyboard = { state: 'unknown' };
  const block = defaultDisplayBlock(dump);
  if (block === undefined) return unknown;
  let recognised = 0;
  /** What each IME entry says: 'hidden', or the frame text of a visible one. */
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
  const [showing] = flags; // 'true' | 'false' | undefined (line absent)
  if (entry === undefined) return showing === 'false' ? { state: 'hidden' } : unknown;
  if (entry === 'hidden') return showing === 'true' ? unknown : { state: 'hidden' };
  const rect = parseBounds(entry);
  if (rect.width <= 0 || rect.height <= 0 || showing === 'false') return unknown;
  return { state: 'shown', frame: rect };
}

/**
 * The VISIBLE system status bar's height, in screen pixels, out of `dumpsys
 * window displays` — the band at the top of the screen a tap
 * goes to the bar in (types.ts#DeviceScreen.statusBand). The line it reads
 * is the display's InsetsState entry for the status bar, the same list
 * parseImeInsets reads (and with the same anchored tokens):
 *
 *   API 33 (tests/fixtures/dumpsys-window-displays-api33-*.txt, emulator
 *   Pixel_3a, 1080x2220; a device check read the same line under Google
 *   Contacts):
 *     InsetsSource type=ITYPE_STATUS_BAR frame=[0,0][1080,66] visible=true insetsRoundedCornerFrame=false
 *   API 36 (…-api36-no-ime-source.txt, Pixel_4 AVD, 1080x2280):
 *     InsetsSource id=ab460000 type=statusBars frame=[0,0][1080,66] visible=true flags= sideHint=TOP boundingRects=null
 *
 * The band is the frame's BOTTOM, of a frame that starts at the screen's
 * top and is not empty. Not measured: a hidden bar (an immersive app) —
 * read by `visible=false`, as a hidden keyboard is, so no band; a
 * landscape screen, whose bar is still at the top (no band is cut in
 * landscape — a residual of ui-tree/standing.ts#Scene).
 *
 * Never guesses — no band (the judgements fail open) on: no status-bar entry; one that does not read fully (type, frame,
 * visible); a hidden one; an empty frame or one below the top; several
 * entries that do not all say the same band (a dump not of the known shape:
 * one display prints one). The default display's entry alone is read
 * (defaultDisplayBlock); no block of its among the headers, no band.
 */
export function parseStatusBand(dump: string): number | undefined {
  const block = defaultDisplayBlock(dump);
  if (block === undefined) return undefined;
  /** What each status-bar entry says: its band, or 'none' (hidden, unread, empty, not at the top). */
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
 * The VISIBLE navigation bar's TOP, in screen pixels, out of `dumpsys window
 * displays` (types.ts#DeviceScreen.navigationBand) — the band at the bottom
 * of the screen held upright that is the system's, not the app's. The line
 * it reads is the display's InsetsState entry for the navigation bar,
 * beside the status bar's (parseStatusBand: the same anchored tokens, the
 * same refusals):
 *
 *   API 33 (tests/fixtures/dumpsys-window-displays-api33-*.txt, emulator
 *   Pixel_3a, 1080x2220, gesture navigation):
 *     DisplayFrames w=1080 h=2220 r=0
 *     InsetsSource type=ITYPE_NAVIGATION_BAR frame=[0,2154][1080,2220] visible=true insetsRoundedCornerFrame=false
 *   API 37 (tests/fixtures/truth/android-averi_lab37-api37/open.displays.txt, the same screen):
 *     InsetsSource id=… type=navigationBars frame=[0,2154][1080,2220] visible=true flags=SUPPRESS_SCRIM|ANIMATE_RESIZING sideHint=BOTTOM
 *   The API 36 fixture lists no navigation-bar entry at all.
 *
 * The bottom is the display's own, read from the same dump: its
 * `DisplayFrames w=… h=… r=…` line, the size the insets frames are laid out
 * in. The band is the frame's TOP, of a frame that spans the display's
 * width from x 0, starts below the top, is wider than it is tall and ENDS
 * AT THE BOTTOM (`h`) — a bar at the left or right side, or one the width
 * of half the display, is no bottom band. Only on a display in its natural
 * rotation (`r=0`) that is itself portrait (`w <= h`): a turned display
 * (landscape, where 3-button navigation moves the bar to a side) has no
 * band, and neither has a display whose natural rotation is landscape (a
 * tablet, `w=2560 h=1600 r=0`) — its band, kept with the status band until
 * a launch or a fresh read, would be applied to the turned portrait box
 * after a rotation: `scroll_until`'s stop would refuse every centre from
 * 1504 down (the tap's refusal reads the bands again first). So a band, when
 * there is one, is always the portrait screen's own: the only portrait box
 * of that device. Portrait phones only, a residual. Never
 * guesses — no band on: no entry; one that does not read fully (type,
 * frame, visible); a hidden one (an immersive app); a frame of any other
 * shape; no DisplayFrames line, or several that do not all say the same
 * size; several entries that do not all say the same band. The default
 * display's lines alone are read (defaultDisplayBlock): another display's
 * size is not this band's bottom; no block of its among the headers, no band.
 */
export function parseNavigationBand(dump: string): number | undefined {
  const block = defaultDisplayBlock(dump);
  if (block === undefined) return undefined;
  const size = uprightDisplaySize(block);
  if (size === undefined) return undefined;
  const { w, h } = size;
  /** What each navigation-bar entry says: its top, or 'none' (hidden, unread, or not a bar across the display's bottom). */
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

/**
 * The display's size out of its one `DisplayFrames w=… h=… r=…` line, when it is held upright: in its natural rotation
 * (`r=0`) and itself portrait (`w <= h`). Undefined on no such line, several that do not all say the same, a turned
 * display or a natural-landscape one — parseNavigationBand's reasons, which parseSideGestureInsets shares.
 */
function uprightDisplaySize(block: string): { w: number; h: number } | undefined {
  const frames = [...block.matchAll(DISPLAY_FRAMES_RE)];
  if (new Set(frames.map(([line]) => line.trim())).size !== 1) return undefined; // none, or several that differ
  const [, w, h, r] = frames[0].map(Number);
  return r !== 0 || w > h ? undefined : { w, h };
}

/**
 * Android's side gesture insets out of `dumpsys window displays` (types.ts#SideGestureInsets): with gesture navigation, a
 * drag that starts in one and moves inward is the back gesture (ADR 0010's A227 and A228 amendments, measured on API
 * 33). The lines it reads are the display's InsetsState entries beside the bars' (parseNavigationBand: the same
 * anchored tokens, the same display in its natural portrait rotation):
 *
 *   API 33 (tests/fixtures/dumpsys-window-displays-api33-*.txt, emulator Pixel_3a, 1080x2220, gesture navigation):
 *     InsetsSource type=ITYPE_LEFT_GESTURES frame=[0,0][82,2220] visible=true insetsRoundedCornerFrame=false
 *     InsetsSource type=ITYPE_RIGHT_GESTURES frame=[998,0][1080,2220] visible=true insetsRoundedCornerFrame=false
 *   API 33, 3-button navigation (tests/fixtures/truth/android-averi_lab-api33/bands-three-button.displays.txt): the
 *     same entries with empty frames, `[0,0][0,2220]` and `[1080,0][1080,2220]` — no inset;
 *   API 37, gesture navigation (tests/fixtures/truth/android-averi_lab37-api37/open.displays.txt):
 *     InsetsSource id=… type=systemGestures frame=[0,0][82,2220] visible=true flags= sideHint=LEFT
 *     InsetsSource id=… type=systemGestures frame=[998,0][1080,2220] visible=true flags= sideHint=RIGHT
 *     The type is the bars' too: an entry of a side inset's shape is read as that side's, any other is skipped (the
 *     API 36 fixture is a keyguard capture and lists none, which says nothing of an unlocked screen).
 *
 * The left inset is the frame's RIGHT edge (82), the right inset its LEFT edge (998), of a frame that runs down the
 * whole display (y 0 to `h`) from that side's edge, is not empty and is narrower than half the display. Never guesses,
 * side by side — no inset on that side on: no entry; an ITYPE entry that does not read fully (type, frame, visible), a
 * hidden one or one of any other shape; several entries that do not all say the same. No display in its natural
 * portrait rotation (a turned one, a natural-landscape one, no DisplayFrames line), neither side.
 */
export function parseSideGestureInsets(dump: string): SideGestureInsets {
  const block = defaultDisplayBlock(dump);
  if (block === undefined) return {};
  const size = uprightDisplaySize(block);
  if (size === undefined) return {};
  const { w, h } = size;
  /** What each side's entries say: its inset's inner edge, or 'none'. */
  const left = new Set<number | 'none'>();
  const right = new Set<number | 'none'>();
  for (const [, body] of block.matchAll(INSETS_SOURCE_LINE_RE)) {
    const type = body.match(INSETS_TYPE_RE)?.[1];
    const rect = parseBounds(body.match(INSETS_FRAME_RE)?.[1]); // no frame: an empty rect, no inset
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

/** The share of the screen's width at each side a swipe may start in to be weighed with no inset kept (`mayBeBackGesture`). */
const OUTER_SHARE = 8;

/**
 * Whether a raw swipe already sent may be the back gesture, asked with no adb call (AndroidAdapter.sideGestureInsets
 * then reads the insets afresh only when it may). `screen` is `wm size`'s box, the display in its natural rotation,
 * which never turns with it: any coordinate outside it, or a box wider than tall, is no candidate. Weighed against the
 * insets the last band read kept, when it kept one; with none, against the outer eighth of the width on either side
 * (135 px of 1080, past the 82-px inset).
 */
export function mayBeBackGesture(stroke: Stroke, screen: { width: number; height: number }, kept: SideGestureInsets | undefined): boolean {
  const { width, height } = screen;
  const inside = ({ x, y }: { x: number; y: number }): boolean => x >= 0 && x < width && y >= 0 && y < height;
  if (height <= width || !inside(stroke.from) || !inside(stroke.to)) return false;
  const insets = kept !== undefined && (kept.left !== undefined || kept.right !== undefined) ? kept : { left: width / OUTER_SHARE, right: width - width / OUTER_SHARE };
  return inwardFromSideInset(stroke, insets) !== undefined;
}

/**
 * Each display's focus lines, in one shell line, under its header (`Display: mDisplayId=0 …`): `mCurrentFocus` (the
 * focused window, `Window{<hash> u0 <component>}`, or `null` in a transition) and `mFocusedApp` (the focused
 * activity: `ActivityRecord{<hash> u0 <component>} t<task>}` on API 33, `… u0 <component> t<task>}` on API 36; API 29
 * wraps it in its window token). `dumpsys window displays` prints one pair per display, on API 29 and later
 * (measured on 33; the API 36 fixture holds them too). When nothing prints, grep exits 1 and the call fails: no
 * chooser. Every word a constant.
 */
export const CHOOSER_FOCUS_COMMAND = "dumpsys window displays | grep -E 'Display: mDisplayId=|mCurrentFocus=|mFocusedApp='";

// The component capture is written twice, here and in CURRENT_FOCUS_RE, on purpose: Stryker mutates only regex
// literals.
/**
 * The focused activity's component: an ActivityRecord anywhere on the `mFocusedApp` line — the line itself on API 30
 * and later, inside `AppWindowToken{… token=Token{… ActivityRecord{…}}}` on API 29 (AOSP 10's dump, not captured).
 * Only a space or `}` ends the component: `}` on API 33 (`…ResolverActivity} t2641}`: batch-9's and batch-10's every
 * read), the space before the task on API 36 (`…NexusLauncherActivity t2}`). A line cut right after the component,
 * at a newline or the end, names nothing. Why API 33's brace was missed until D55r: ADR 0041's D55r amendment.
 */
const FOCUSED_APP_RE = /mFocusedApp=[^\n]*?ActivityRecord\{[0-9a-f]+ u\d+ ([^\s/}]+\/[^\s}]+)[ }]/;

/** The default display's focus as CHOOSER_FOCUS_COMMAND prints it: the focused activity's and window's components. */
export interface DisplayFocus {
  /** `mFocusedApp`'s component, when its line names one. */
  app?: string;
  /** `mCurrentFocus`'s component: the first focus line's of the block that names one. */
  window?: string;
}

/**
 * The focused activity and window of the default display (defaultDisplayBlock), so both are one display's pair: another
 * display's focus is not a link's started on display 0; no block of its among the headers, neither.
 * android-chooser.ts#chooserInFocus decides which of the two counts.
 */
export function defaultDisplayFocus(dump: string): DisplayFocus {
  const block = defaultDisplayBlock(dump) ?? '';
  const app = FOCUSED_APP_RE.exec(block)?.[1];
  const window = focusLines(block).find((line) => line.component !== undefined)?.component;
  return { ...(app !== undefined && { app }), ...(window !== undefined && { window }) };
}
