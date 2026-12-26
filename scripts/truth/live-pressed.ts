import type { Platform } from '../differential/corpus.js';
import type { SwipeEntry } from './live-carousel.js';
import type { Case, CaseReads, DeviceLog } from './live-cases.js';
import { firedSince, refusedOk, short, touchesSince, touchPointsText, VISIBILITY_READS, type LiveVerdict } from './live-visibility.js';
import { replyKind, swipesOf } from './replies.js';
import { labSelector, type LabState } from './schema.js';
import type { Direction } from './truth.js';

export type PressedPath = 'unread-across' | 'screen-box' | 'unread-untold' | 'read-untold';

export interface PressedAsk {
  cell: string;
  direction: Direction;
  path: PressedPath;
  platforms?: readonly Platform[];
  over: string;
  /** The target asked for with `fully: true`; unset, a row the cell does not have. */
  fully?: string;
}

export const STROKE_PRESSED: readonly PressedAsk[] = [
  { cell: 'open', direction: 'up', path: 'screen-box', platforms: ['android'], over: 'the screen box over four targets in no scroll view' },
  { cell: 'open', direction: 'down', path: 'screen-box', platforms: ['ios'], over: 'the screen box over four targets in no scroll view' },
  { cell: 'card-tall', direction: 'down', path: 'screen-box', over: 'the screen box inside one card covering the screen\'s middle' },
  { cell: 'card-tall', direction: 'up', path: 'screen-box', over: 'the screen box inside one card covering the screen\'s middle' },
  { cell: 'dialog-carousel-cut', direction: 'down', path: 'unread-across', platforms: ['android'], over: 'a carousel told horizontal, the only candidate, its card C under it' },
  { cell: 'dialog-carousel-lazy', direction: 'down', path: 'unread-untold', platforms: ['android'], over: 'a LazyRow whose axis the tree does not tell, the only candidate, its card C under it' },
  { cell: 'dialog-carousel-lazy', direction: 'down', path: 'read-untold', platforms: ['android'], over: 'a LazyRow whose axis the tree does not tell, holding C, cut', fully: 'C' },
];

const PRESSES: ReadonlySet<string> = new Set(['tap', 'dismissed']);

/** Nothing on iOS: the hook wraps the Android adapter alone. */
const strokesText = (strokes: readonly SwipeEntry[] | undefined): string =>
  strokes === undefined || strokes.length === 0 ? '' : `, drawn ${strokes.map((e) => `(${e.from.x},${e.from.y})→(${e.to.x},${e.to.y})`).join(' ')}`;

export function judgeStrokePressed(ask: Pick<PressedAsk, 'path' | 'fully'>, [scroll]: readonly string[], atStop: LabState, launched: LabState, strokes?: readonly SwipeEntry[]): LiveVerdict {
  const kind = replyKind(scroll);
  const pressed = firedSince(atStop, launched).filter((e) => PRESSES.has(e.kind));
  const touches = touchesSince(atStop, launched);
  const swipes = swipesOf(scroll);
  const sent = `${touches.length} touch(es)${touches.length === 0 ? '' : ` at ${touchPointsText(touches)}`}, ${swipes === undefined ? 'no swipe count said' : `${swipes} swipe(s) said`}${strokesText(strokes)}`;
  if (pressed.length > 0) {
    return { outcome: 'MISMATCH', cls: 'stroke-pressed', kind, why: `${ask.path}: the strokes pressed ${pressed.map((e) => `${e.kind} ${e.tag}`).join(', ')} — ${sent} — averi: ${short(scroll)}` };
  }
  if (kind === 'visible' && ask.fully === undefined) return { outcome: 'MISMATCH', cls: 'stop-claim', kind, why: `averi says ${short(scroll)} — the row does not exist` };
  const ok: LiveVerdict = { outcome: 'ok', kind, why: `${ask.path}: nothing pressed — ${sent} — averi: ${short(scroll)}` };
  return kind === 'visible' ? ok : refusedOk(scroll, ok);
}

export const PRESSED_READS = { ...VISIBILITY_READS, swipes: {} } as const satisfies CaseReads;

export const pressedCases = (platform: Platform): Omit<Case, 'group'>[] =>
  STROKE_PRESSED.filter((ask) => ask.platforms === undefined || ask.platforms.includes(platform)).map((ask) => ({
    id: `pressed:${ask.cell}.${ask.fully === undefined ? '' : `${ask.fully}.fully.`}${ask.direction}`,
    cell: ask.cell,
    ...(ask.platforms !== undefined && { platforms: ask.platforms }),
    reads: PRESSED_READS,
    says: `scroll_until ${ask.fully === undefined ? `a row ${ask.cell} does not have` : `${ask.cell}'s ${ask.fully}, fully: true`}, ${ask.direction} (${ask.path}: ${ask.over}): no stroke presses anything — no tap, nothing dismissed`,
    calls: [{ tool: 'scroll_until' as const, args: { selector: labSelector(ask.cell, ask.fully ?? 'absent'), direction: ask.direction, ...(ask.fully !== undefined && { fully: true }) } }],
    judge: (state: LabState, replies: string[], _source: string, launched: LabState, _after: readonly (LabState | undefined)[], log?: DeviceLog) =>
      judgeStrokePressed(ask, replies, state, launched, log?.swipes),
  }));
