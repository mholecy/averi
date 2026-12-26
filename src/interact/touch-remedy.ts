import { rectArea, STRUCTURAL_ROLES, type UiNode } from '../adapters/types.js';
import { type Cut } from '../ui-tree/scroll-clips.js';
import { nodeText } from '../ui-tree/node-words.js';
import { cutPinnedRemedyText, noScrollRemedyText, presentedOr } from '../ui-tree/remedy-text.js';
import { isInteractive } from '../ui-tree/selectors.js';
import { noScrollHelps, type RemedyCase, type TouchRemedied } from '../ui-tree/standing.js';
import { cutRemedy, dismissKeyboardFirstText, hideClause, keyboardUpText, ridingKeyboard, wholeThinWayPast, type KeyboardUp } from './target-text.js';

export function touchRemedyText(standing: TouchRemedied, keyboard?: KeyboardUp): string {
  switch (standing.kind) {
    case 'cut': {
      const { cut, minPiece } = standing;
      const { by } = cut;
      return presentedOr(standing.remedy, 'touch', (remedy) =>
        remedy.of === 'bothPinned'
          ? cutByPinnedRemedy(remedy, keyboard, minPiece)
          : by === undefined
            ? `${cutRemedy(cut.edge)} (${cutWayPast(cut)})`
            : cutByRemedy(cut, by, keyboard, minPiece),
      );
    }
    case 'covered':
      return presentedOr(standing.remedy, 'touch', (remedy) => (noScrollHelps(remedy) ? noScrollRemedyText(remedy, 'touch') : (positionerRemedy(standing.cover.node) ?? 'scroll_until it first')));
    default: {
      const unhandled: never = standing;
      return unhandled;
    }
  }
}

/** Clear of that edge: a child flush with it is refused as cut too. */
const OWN_CUT_WAY_PAST = 'if it is whole and only its own content runs to that edge, no scroll shows more: tap a child of it that lies clear of that edge, or tap by coordinates';
const INHERITED_CUT_WAY_PAST =
  'if what it lies in is whole and only its content runs to that edge, no scroll shows more: tap something in it that lies clear of that edge, or tap by coordinates';

export const cutWayPast = (cut: Cut): string =>
  cut.by !== undefined ? wholeThinWayPast(cut.by) : cut.within === undefined ? OWN_CUT_WAY_PAST : INHERITED_CUT_WAY_PAST;

/** Not `cutRemedy`: the rest lies under `by`, not past an edge that scrolls. */
function cutByRemedy(cut: Cut, by: UiNode, up: KeyboardUp | undefined, minPiece: number): string {
  const way = `scroll_until it out from under that ${by.role} first (${cutWayPast(cut)})`;
  return ridingFirst(by, up, minPiece, (dismiss) => `${dismiss} — or ${way}`, way);
}

/** No scroll helps here, so the keyboard is named even when `by` only may be riding on it. */
function cutByPinnedRemedy(remedy: RemedyCase<'bothPinned'>, up: KeyboardUp | undefined, minPiece: number): string {
  const by = remedy.under;
  const way = cutPinnedRemedyText(remedy);
  if (ridingKeyboard(by, up, minPiece) === undefined && up !== undefined && stackedOnKeyboard(by, up)) return `${keyboardMayMoveText(up, by)} — else ${way}`;
  return ridingFirst(by, up, minPiece, (dismiss) => `${dismiss} — else ${way}`, way);
}

/** Room for one more such node beneath `by`: buttons stacked in a riding bar, the cut one on top. */
function stackedOnKeyboard(by: UiNode, { lineY }: KeyboardUp): boolean {
  const gap = lineY - (by.rect.y + by.rect.height);
  return gap >= 0 && gap <= by.rect.height;
}

const keyboardMayMoveText = ({ lineY, remedy }: KeyboardUp, by: UiNode): string => `${keyboardUpText(lineY)}: hiding it may move that ${by.role} (${hideClause(remedy)})`;

function ridingFirst(by: UiNode, up: KeyboardUp | undefined, minPiece: number, riding: (dismiss: string) => string, not: string): string {
  const keyboard = ridingKeyboard(by, up, minPiece);
  return keyboard === undefined ? not : riding(dismissKeyboardFirstText(keyboard));
}

export function stuckCutText(standing: Extract<TouchRemedied, { kind: 'cut' }>, keyboard?: KeyboardUp): string {
  const { cut, minPiece } = standing;
  const quote = presentedOr(standing.remedy, 'touch', () => cutWayPast(cut));
  const rest =
    cut.by === undefined
      ? "The rest of it stays past its container's edge at the end of the content — a layout defect (no room beyond it?), or its own content runs to its edge, which reads as cut"
      : `The rest of it may stay under that ${cut.by.role} at the end of the content — ${ridingFirst(cut.by, keyboard, minPiece, (dismiss) => `${dismiss}, and scroll again`, 'a layout defect (no clearance for a pinned bar?)')} — or it is only that thin, laid flush against it`;
  return `${rest}; a tap refuses it so cut (${quote})`;
}

/** Android's floating action button fills about 18 % of its host. */
const SMALL_CHILD_FRACTION = 0.25;

/**
 * The tree cannot tell a floating action button's host from a container that swallows touches, so the refusal stands
 * and only the advice changes.
 */
function positionerRemedy(cover: UiNode): string | undefined {
  if (!STRUCTURAL_ROLES.has(cover.role) || cover.children.length !== 1) return undefined;
  const [child] = cover.children;
  const area = rectArea(child.rect);
  if (!isInteractive(child) || !(area > 0 && area <= rectArea(cover.rect) * SMALL_CHILD_FRACTION)) return undefined;
  return `the wrapper may only position its one child, ${nodeText(child)}: tap that child when it is the target; otherwise scroll_until this element out of the wrapper's band first`;
}
