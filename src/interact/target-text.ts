import type { Point, Rect, UiNode } from '../adapters/types.js';
import { cutAtLaterText } from '../ui-tree/cover.js';
import { rectText, type Edge } from '../ui-tree/geometry.js';
import { type Cut } from '../ui-tree/scroll-clips.js';
import { outsideScrollViewText } from '../ui-tree/node-words.js';
import type { KeyboardLine } from '../ui-tree/keyboard-position.js';
import { cannotHide, type KeyboardRemedy } from '../ui-tree/soft-keyboard.js';
import { clippedOutText, SIDES } from '../ui-tree/sides.js';

export function pastSideText(side: Edge, clippedOut: boolean, scrollView?: UiNode): string {
  if (clippedOut) return clippedOutText([side]);
  return scrollView === undefined ? `${SIDES[side].past} the viewport` : outsideScrollViewText(scrollView, SIDES[side].past);
}

export function underKeyboardText(centre: Point, lineY: number): string {
  return `under the soft keyboard: its centre (${centre.x},${centre.y}) lies below the keyboard's top edge at y ${lineY}`;
}

export function untriedSideText(side: Edge): string {
  return `if it lies ${SIDES[side].lies}, try direction: "${SIDES[side].reveals}"`;
}

export function cutSliverText(cut: Cut, shown: Rect, minPiece: number, lineY?: number): string {
  if (cut.by !== undefined) return cutByText(cut.by, cut, shown, minPiece, lineY);
  const within = cut.within === undefined ? '' : `, as is the ${rectText(cut.within)} it lies in`;
  return (
    `cut at its scroll container's ${cut.edge} edge (container ${rectText(cut.container)})${within}; only a ${shown.width}x${shown.height} part of it shows, ` +
    `${cut.depth} deep across that edge, under the ${minPiece} a tap needs`
  );
}

/**
 * The part that shows is cut at the keyboard's line, the depth is not. "May lie under": the dump cannot tell a cut from
 * a control that is only that thin.
 */
function cutByText(by: UiNode, cut: Cut, rect: Rect, minPiece: number, lineY: number | undefined): string {
  const above = lineY !== undefined && lineY < rect.y + rect.height;
  const height = above ? Math.max(0, lineY - rect.y) : rect.height;
  const shows =
    height === 0
      ? `nothing of it shows above the soft keyboard (its strip lies at ${rectText(rect)})`
      : `only a ${rect.width}x${height} part of it shows${above ? ' above the soft keyboard' : ''}, at ${rect.x},${rect.y}`;
  return `${cutAtLaterText(cut.edge, by)}; ${shows}, ${cut.depth} deep across that edge, under the ${minPiece} a tap needs`;
}

export interface KeyboardUp {
  readonly lineY: number;
  readonly remedy: KeyboardRemedy;
}

export function keyboardUp(line: KeyboardLine, remedy: KeyboardRemedy): KeyboardUp;
export function keyboardUp(line: KeyboardLine | undefined, remedy: KeyboardRemedy): KeyboardUp | undefined;
export function keyboardUp(line: KeyboardLine | undefined, remedy: KeyboardRemedy): KeyboardUp | undefined {
  return line === undefined ? undefined : { lineY: line.y, remedy };
}

const NEUTRAL_TAP = 'tap a neutral element such as the screen title';

const A_TAP_STEP = ' — a tap: step';

export const hideKeyboardHow = (remedy: KeyboardRemedy): string =>
  remedy.dismissal === 'back' ? `${hideKeyboardBriefly(remedy)} from the MCP tools; ${hideKeyboardInFlow(remedy)} in a flow` : `${NEUTRAL_TAP}${A_TAP_STEP} in a flow`;

export const hideKeyboardBriefly = ({ dismissal }: KeyboardRemedy): string => (dismissal === 'back' ? 'press_key back' : NEUTRAL_TAP);

export const hideKeyboardInFlow = ({ dismissal }: KeyboardRemedy): string =>
  dismissal === 'back' ? '`dismissKeyboard: true` on the fill before this step' : `${NEUTRAL_TAP}${A_TAP_STEP} before this one`;

export const keyboardUpText = (lineY: number): string => `the soft keyboard is up (its top edge at y ${lineY})`;

export function hideClause(remedy: KeyboardRemedy, clause: string = hideKeyboardHow(remedy)): string {
  return remedy.dismissal === 'back' ? clause : `${clause}; ${cannotHide(remedy.advice)}`;
}

export function dismissKeyboardFirstText({ lineY, remedy }: KeyboardUp): string {
  return `${keyboardUpText(lineY)}: dismiss it first (${hideClause(remedy)}) — a bar riding on it goes down with it`;
}

export function keyboardMayCoverText({ lineY, remedy }: KeyboardUp, unlisted: string): string {
  return `${keyboardUpText(lineY)} and ${unlisted}, so the element may lie there — ${hideKeyboardBriefly(remedy)} to hide it, then try again`;
}

/** Hiding the keyboard moves a bar riding on it, not a top bar or a sticky header that cut the target. */
export function ridingKeyboard(by: UiNode, keyboard: KeyboardUp | undefined, minPiece: number): KeyboardUp | undefined {
  if (keyboard === undefined) return undefined;
  const gap = keyboard.lineY - (by.rect.y + by.rect.height);
  return gap >= 0 && gap <= minPiece ? keyboard : undefined;
}

/** Conditioned on a screenshot: on a field that is cut, a coordinate tap is the very tap the refusal prevents. */
export const wholeThinWayPast = (by: UiNode): string => `only if a screenshot shows it whole — a control that thin laid flush against that ${by.role} — no scroll shows more: tap by coordinates`;

/** `down` is `scroll_until`'s default. */
export function cutRemedy(edge: Edge): string {
  const direction = SIDES[edge].reveals;
  return direction === 'down' ? 'scroll_until it first' : `scroll_until it with direction: ${direction} first`;
}
