import type { Platform } from '../differential/corpus.js';
import type { SwipeEntry } from './live-carousel.js';
import type { Case, CaseReads, DeviceLog } from './live-cases.js';
import { firedSince, short, touchesSince, touchPointsText, VISIBILITY_READS, type LiveVerdict } from './live-visibility.js';
import { replyKind, swipesOf } from './replies.js';
import { labSelector, type LabState } from './schema.js';
import type { Direction } from './truth.js';

/**
 * The live golden's pressed cases (backlog D89; ADR 0010's amendment "No stroke toward a read target over a scroll view
 * told across it", its residual (1)): a `scroll_until` for a row no cell has (lab.<cell>.absent), so the target is never
 * read, on a cell where the strokes averi sends before a read land on a clickable. The 2026-12-03 amendment stops a
 * stroke toward a READ target across a scroll view; these are the strokes still sent:
 *
 * - `unread-across`: before a read, every candidate scrolls across the stroke (stroke-plan.ts#planStroke, D59b's `'any
 *   axis'` pass in stroke-plan.ts#strokeRoom) — dialog-carousel-cut's carousel, told horizontal, asked for `down`;
 * - `screen-box`: no candidate at all, so the stroke goes over the gesture box whole (swipe.ts#screenBox) — `open`'s
 *   four targets in no scroll view, and `card-tall`'s one card covering the screen's middle (Base.kt, Base.swift), so a
 *   stroke over the screen box touches down and lifts off on it.
 *
 * The oracle is the app's own log (LabState.events): a `tap` or `dismissed` logged between the launch and the state read
 * right after the call (`after[0]`) is what a stroke pressed. The strokes averi drew are logged too (CaseReads.swipes),
 * so each verdict names where they ran — on Android: the SwipeHook wraps the Android adapter alone
 * (live-factory.ts#liveFactory), so an iOS record's `swipes` is empty and its touches (LabState.events) say where. Not in the default groups: `--groups pressed`, a
 * measurement whose outcome ADR 0010's D89 section records (docs/truth/live-records/*-d89-*.json); pure, pinned without
 * a device (tests/truth/live-pressed.test.ts).
 */

/** Which path of the strokes sent before a read a case lands on (the header's list). */
export type PressedPath = 'unread-across' | 'screen-box';

export interface PressedAsk {
  cell: string;
  direction: Direction;
  path: PressedPath;
  /** The platforms whose lab app builds the cell and whose strokes take the path (both when unset). */
  platforms?: readonly Platform[];
  /** What the strokes land on. */
  over: string;
}

/**
 * The pressed cases' table, in the catalog's order of their cells. `open` is asked `up` on Android, where its screen
 * box's stroke up touches down near the top, and `down` on iOS; `card-tall` both ways everywhere.
 */
export const STROKE_PRESSED: readonly PressedAsk[] = [
  { cell: 'open', direction: 'up', path: 'screen-box', platforms: ['android'], over: 'the screen box over four targets in no scroll view' },
  { cell: 'open', direction: 'down', path: 'screen-box', platforms: ['ios'], over: 'the screen box over four targets in no scroll view' },
  { cell: 'card-tall', direction: 'down', path: 'screen-box', over: 'the screen box inside one card covering the screen\'s middle' },
  { cell: 'card-tall', direction: 'up', path: 'screen-box', over: 'the screen box inside one card covering the screen\'s middle' },
  { cell: 'dialog-carousel-cut', direction: 'down', path: 'unread-across', platforms: ['android'], over: 'a carousel told horizontal, the only candidate, its card C under it' },
];

/** What a stroke may press: the app's own `tap` (a target's action) and `dismissed` (a layer gone). */
const PRESSES: ReadonlySet<string> = new Set(['tap', 'dismissed']);

/** The strokes the hook logged, `(x,y)→(x,y)` each, or nothing where none was logged (iOS). */
const strokesText = (strokes: readonly SwipeEntry[] | undefined): string =>
  strokes === undefined || strokes.length === 0 ? '' : `, drawn ${strokes.map((e) => `(${e.from.x},${e.from.y})→(${e.to.x},${e.to.y})`).join(' ')}`;

/**
 * One pressed case's verdict, on the state read right after its scroll_until (`atStop`): anything it pressed
 * (`PRESSES`) is MISMATCH `stroke-pressed`, the touches, the reply's swipes and the strokes logged (`strokes`) said;
 * the row claimed found is MISMATCH `stop-claim` (it does not exist); else ok, the same said — what the measurement
 * reads either way.
 */
export function judgeStrokePressed(ask: Pick<PressedAsk, 'path'>, [scroll]: readonly string[], atStop: LabState, launched: LabState, strokes?: readonly SwipeEntry[]): LiveVerdict {
  const kind = replyKind(scroll);
  const pressed = firedSince(atStop, launched).filter((e) => PRESSES.has(e.kind));
  const touches = touchesSince(atStop, launched);
  const swipes = swipesOf(scroll);
  const sent = `${touches.length} touch(es)${touches.length === 0 ? '' : ` at ${touchPointsText(touches)}`}, ${swipes === undefined ? 'no swipe count said' : `${swipes} swipe(s) said`}${strokesText(strokes)}`;
  if (pressed.length > 0) {
    return { outcome: 'MISMATCH', cls: 'stroke-pressed', kind, why: `${ask.path}: the strokes pressed ${pressed.map((e) => `${e.kind} ${e.tag}`).join(', ')} — ${sent} — averi: ${short(scroll)}` };
  }
  if (kind === 'visible') return { outcome: 'MISMATCH', cls: 'stop-claim', kind, why: `averi says ${short(scroll)} — the row does not exist` };
  return { outcome: 'ok', kind, why: `${ask.path}: nothing pressed — ${sent} — averi: ${short(scroll)}` };
}

/** A pressed case's reads: the visibility cases' (the state right after the call), and the strokes logged. */
export const PRESSED_READS = { ...VISIBILITY_READS, swipes: {} } as const satisfies CaseReads;

/** One case per row of STROKE_PRESSED on `platform`: `pressed:<cell>.<direction>`. */
export const pressedCases = (platform: Platform): Omit<Case, 'group'>[] =>
  STROKE_PRESSED.filter((ask) => ask.platforms === undefined || ask.platforms.includes(platform)).map((ask) => ({
    id: `pressed:${ask.cell}.${ask.direction}`,
    cell: ask.cell,
    ...(ask.platforms !== undefined && { platforms: ask.platforms }),
    reads: PRESSED_READS,
    says: `scroll_until a row ${ask.cell} does not have, ${ask.direction} (${ask.path}: ${ask.over}): no stroke presses anything — no tap, nothing dismissed`,
    calls: [{ tool: 'scroll_until' as const, args: { selector: labSelector(ask.cell, 'absent'), direction: ask.direction } }],
    judge: (state: LabState, replies: string[], _source: string, launched: LabState, after: readonly (LabState | undefined)[], log?: DeviceLog) =>
      judgeStrokePressed(ask, replies, after[0] ?? state, launched, log?.swipes),
  }));
