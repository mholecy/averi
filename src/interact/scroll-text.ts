import { sameRect, type DeviceScreen, type Point, type Rect, type ScrollAxis, type UiNode } from '../adapters/types.js';
import { axisOfEdge, containsPoint, frameText, OPPOSITE_EDGE, rectText, wholePast, type Edge } from '../ui-tree/geometry.js';
import { coverText, labelWords, nodeText, outsideScrollViewText, quoted, type QuotedNode } from '../ui-tree/node-words.js';
import { CLIP_LINE, type EyesFinding, type SurfaceFinding } from '../ui-tree/eyes.js';
import { UNLOCATED_KEYBOARD } from '../ui-tree/keyboard-cover.js';
import { tapPoint } from '../ui-tree/selectors.js';
import { bareNote, ONLY_ZERO_AREA, TOP_LAYER_ONLY_HINT, unreadWords, withMissNote, withReadAdvice } from '../ui-tree/miss.js';
import type { KeyboardRemedy } from '../ui-tree/soft-keyboard.js';
import { coverClause, marginBand, type Cover } from '../ui-tree/cover.js';
import { ownContent, ownContentText, type OwnContent } from '../ui-tree/listed-beside.js';
import { presentedRemedy, presentedStop } from '../ui-tree/remedy-text.js';
import { outsideItsScrollView, type ScrollViewCut } from '../ui-tree/standing.js';
import { partlyUnderSystemBar, pinnedUnder, systemBarName, underSystemBar } from '../ui-tree/system-bar.js';
import { revealText, SIDES } from '../ui-tree/sides.js';
import { countOf } from '../util/count.js';
import { CHECKED_AFTER_HOLDS } from './flush-check.js';
import { absenceError, describeTarget, type WaitEvidence } from './resolve.js';
import { fullyClaimed, shortOf, unfitRoom, keyboardUpOf, type AppliedKeyboard, type ClipCause, type Judged, type Unfit } from './scroll-read.js';
import { UNMOVED_STROKES_EXHAUST, type BoundBy, type DetentMove, type EndProof, type EndTurn, type Flush, type FlushCut, type FlushPlace, type PastSide, type ScrollOutcome, type Shortfall } from './scroll-rounds.js';
import type { CarriedUnder, UnseenStrokes } from './motion-ledger.js';
import type { ClickableUnder, PresentedTouchDown, RoomSide, StrokedAcross, StrokedBeside, TouchedOn, UntoldPress } from './stroke-plan.js';
import { axisOf, EDGE_TOWARD, OPPOSITE, OTHER_AXIS, type Direction } from './swipe.js';
import { isRect, WithinRefusedError, type Within, type WithinRefusal } from './within.js';
import { cutSliverText, hideClause, hideKeyboardBriefly, hideKeyboardHow, hideKeyboardInFlow, pastSideText, ridingKeyboard, underKeyboardText, untriedSideText, type KeyboardUp } from './target-text.js';
import { stuckCutText, touchRemedyText } from './touch-remedy.js';

export interface ScrollUntilResult {
  swipes: number;
  visible: number;
  clipped: Edge[];
  /** Sides where the tree source cut the rect at the screen's edge, so `visible` is an upper bound. */
  unknownPast?: Edge[];
  /** `idb-band`: a keyboard line read off idb's tree by its shape, with no witness that it is shown (ADR 0006). */
  keyboard?: { state: 'shown'; frame: Rect; source?: 'idb-band' } | { state: 'unlocated' };
  settled?: false;
  flush?: Flush;
  covered?: { by: QuotedNode; shows: number };
  eyes?: EyesFinding;
  seenClear?: readonly { readonly by: QuotedNode; readonly edge: 'top' | 'bottom'; readonly depth: number }[];
  ownContent?: readonly OwnContent<QuotedNode>[];
  detent?: DetentMove;
  endTurn?: EndTurn;
}

export function scrollResult(o: Extract<ScrollOutcome, { kind: 'visible' }>): ScrollUntilResult {
  const { judged } = o;
  const { facts } = judged.standing;
  const keyboard: ScrollUntilResult['keyboard'] =
    judged.under !== undefined
      ? { state: 'shown', frame: judged.under.topCover, ...(!judged.under.line.witnessed && { source: 'idb-band' as const }) }
      : o.unlocated
        ? { state: 'unlocated' }
        : undefined;
  const by = facts.covers.at(-1)?.node;
  const seenClear = (facts.peersSeen ?? []).filter((m) => m.as === 'margin' && m.seen === 'clear').map(({ peer }) => ({ by: quoted(peer), ...marginBand(judged.node.rect, peer.rect) }));
  const content = ownContent(facts.peersSeen ?? []);
  return {
    swipes: o.swipes,
    visible: facts.visible,
    clipped: [...facts.clipped],
    ...(facts.unknownPast !== undefined && { unknownPast: [...facts.unknownPast] }),
    ...(keyboard !== undefined && { keyboard }),
    ...(!o.settled && { settled: false as const }),
    ...(o.flush !== undefined && { flush: o.flush }),
    ...(by !== undefined && { covered: { by: quoted(by), shows: facts.shows } }),
    ...(o.eyes !== undefined && { eyes: o.eyes }),
    ...(seenClear.length > 0 && { seenClear }),
    ...(content.length > 0 && { ownContent: content.map(({ node, as }) => ({ node: quoted(node), as })) }),
    ...(o.detent !== undefined && { detent: o.detent }),
    ...(o.endTurn !== undefined && { endTurn: o.endTurn }),
  };
}

/** Never 100: something is missing wherever a share is quoted. */
const percent = (fraction: number): number => Math.min(Math.round(fraction * 100), 99);

function underText({ judged, cover }: { readonly judged: Judged; readonly cover: Cover }): string {
  const { facts } = judged.standing;
  const clause = coverClause(cover, { of: 'touch', ...(cover === facts.centreCover && { centre: tapPoint(judged.node) }) });
  if (cover.order.kind === 'overlaid') return clause;
  const looked = facts.peersSeen?.find((m) => m.peer === cover.node);
  const eyes =
    looked?.seen === 'untold'
      ? ` — a screenshot could not tell whether it draws over it (${looked.why})`
      : looked?.seen === 'under'
        ? ` — a screenshot shows it drawn over ${looked.as === 'link' ? 'it' : `its ${marginBandText(judged.node.rect, cover.node.rect)}`}`
        : '';
  return `${clause} — ${percent(facts.shows)}% of it shows${eyes}`;
}

/** `px`: asked on Android only, where tree units are pixels. */
const marginBandText = (target: Rect, text: Rect): string => {
  const { edge, depth } = marginBand(target, text);
  return `${edge} ${depth} px`;
};

const seenClearText = ({ by, edge, depth }: NonNullable<ScrollUntilResult['seenClear']>[number]): string =>
  `${nodeText(by)}, drawn after it, overlaps its ${edge} ${depth} px with nothing a screenshot shows (Android dumps a control's touch target, past what it draws)`;

const stoppedWhen = (swipes: number): string => (swipes === 0 ? 'before any swipe' : `after ${swipesText(swipes)}, without swiping further`);

const keyboardUnder = ({ under }: Judged): KeyboardUp | undefined => (under === undefined ? undefined : keyboardUpOf(under));

function sliverText({ judged, standing }: Pick<Extract<Shortfall, { of: 'sliver' }>, 'judged' | 'standing'>): string {
  return cutSliverText(standing.cut, judged.node.rect, standing.minPiece, judged.under?.line.y);
}

function describeClip({ clipped, visible, unknownPast }: ClipFacts, topCover?: Rect): string {
  const where = topCover === undefined ? 'the viewport' : `the viewport above the soft keyboard over ${frameText(topCover)}`;
  return `CLIPPED at ${clipped.join('/')}, ${shareText(visible, unknownPast)} of it is in ${where}${unknownPastText(unknownPast)}`;
}

type ClipFacts = { readonly clipped: readonly Edge[]; readonly visible: number; readonly unknownPast?: readonly Edge[] };

const boundedBy = (unknownPast: readonly Edge[] | undefined): unknownPast is readonly Edge[] => unknownPast !== undefined && unknownPast.length > 0;

const shareText = (visible: number, unknownPast: readonly Edge[] | undefined): string => `${boundedBy(unknownPast) ? 'at most ' : ''}${percent(visible)}%`;

/** The window's edge, not the screen's: a dialog's node is cut at its dialog. */
const unknownPastText = (unknownPast: readonly Edge[] | undefined): string =>
  boundedBy(unknownPast) ? ` — uiautomator does not say how far it runs past the window's ${unknownPast.join('/')} edge` : '';

const clippedDrawnHead = (describe: string, swipes: number, where: string, at: string, facts: Omit<ClipFacts, 'clipped'>): string =>
  `scroll_until ${describe} failed after ${swipesText(swipes)} — ${clippedDrawn(where, at, facts)}`;

const clippedDrawn = (where: string, at: string, { visible, unknownPast }: Omit<ClipFacts, 'clipped'>): string =>
  `element is ${where} but CLIPPED at ${at}: ${shareText(visible, unknownPast)} of it is drawn${unknownPastText(unknownPast)}`;

const swipesText = (n: number): string => countOf(n, 'swipe');

const UNLOCATED_TEXT = `${UNLOCATED_KEYBOARD} — it was not judged and may cover the element`;

export const HEDGED_LEAD = 'NOT CONFIRMED';

export const HEDGE_WHATS = ['WHOLE', 'UNCOVERED', 'WHOLE OR UNCOVERED'] as const;
export type HedgeWhat = (typeof HEDGE_WHATS)[number];
const [WHOLE, UNCOVERED, WHOLE_OR_UNCOVERED] = HEDGE_WHATS;

const flushHedged = (flush: ScrollUntilResult['flush']): flush is Flush & { checked: false } => flush !== undefined && !flush.checked;

export function stopHedges(r: ScrollUntilResult): HedgeWhat | undefined {
  if (!fullyClaimed({ clipped: r.clipped, covered: r.covered !== undefined }) || r.eyes?.sees === 'surface') return undefined;
  const cut = flushHedged(r.flush);
  const keyboard = r.keyboard?.state === 'unlocated';
  if (cut) return keyboard ? WHOLE_OR_UNCOVERED : WHOLE;
  return keyboard ? UNCOVERED : undefined;
}

export function describeScrollResult(r: ScrollUntilResult): string {
  const n = swipesText(r.swipes);
  const topCover = r.keyboard?.state === 'shown' ? r.keyboard.frame : undefined;
  const moving = r.settled === false ? `; ${STILL_MOVING}` : '';
  const surface = r.eyes?.sees === 'surface' ? r.eyes : undefined;
  const own = (r.ownContent ?? []).map(ownContentText);
  if (fullyClaimed({ clipped: r.clipped, covered: r.covered !== undefined }) && surface === undefined) {
    const unjudged = r.eyes?.sees === 'unjudged' ? r.eyes : undefined;
    const visible = unjudged === undefined ? `visible after ${n}` : `visible by the tree after ${n}`;
    const eyes = unjudged === undefined ? '' : `; ${unjudgedText(unjudged)}`;
    const excused = [...(r.seenClear ?? []).map(seenClearText), ...own];
    const clear = excused.length === 0 ? '' : ` — ${excused.join('; ')}`;
    const tail = `${clear}${eyes}${moving}${endTurnText(r.endTurn)}${detentText(r.detent)}`;
    // A hedged stop never opens with `fully visible` (ADR 0013).
    const what = stopHedges(r);
    if (what !== undefined) {
      const cut = r.flush !== undefined && what !== UNCOVERED ? flushText(r.flush) : undefined;
      const keyboard = what === WHOLE ? undefined : UNLOCATED_TEXT;
      const above = topCover === undefined ? '' : ` — judged above the soft keyboard over ${frameText(topCover)}`;
      const checked = r.flush !== undefined && r.flush.checked ? `; ${flushText(r.flush)}` : '';
      return `${visible}, ${HEDGED_LEAD} ${what}: ${[cut, keyboard].filter((h) => h !== undefined).join('; ')}${above}${checked}${tail}`;
    }
    const above = topCover === undefined ? '' : `, judged above the soft keyboard over ${frameText(topCover)}`;
    const flush = r.flush === undefined ? '' : `; ${flushText(r.flush)}`;
    return `fully ${visible}${above}${flush}${tail}`;
  }
  const covered =
    r.covered === undefined ? undefined : `PARTLY UNDER ${nodeText(r.covered.by)}, drawn over it — ${percent(r.covered.shows)}% of it shows, its centre clear`;
  const unlisted = surface === undefined ? undefined : `${unlistedText(surface)}, its centre clear`;
  const clip = r.clipped.length === 0 ? undefined : describeClip(r, topCover);
  const measures = clip !== undefined ? 'the CLIPPED box' : 'what is drawn over it too';
  return `visible after ${n} — ${[clip, covered, unlisted, ...own].filter((t) => t !== undefined).join('; ')}. A rect assert or screenshot on this element will measure ${measures}${moving}${endTurnText(r.endTurn)}${detentText(r.detent)}`;
}

/** `pt` at a clip line, which only idb's flat list leaves untold; flush neighbours are Android's, in pixels. */
function surfaceText({ edge, by, depth, surface, own }: SurfaceFinding): string {
  if (by === CLIP_LINE) return `its ${edge} ${depth} pt read as the screen beside them (${surface}), not its own ${own}: cut at the edge of a scroll view the tree does not list (a screenshot)`;
  return `its ${edge} ${depth} px show ${surface}, the colour beside ${nodeText(by)} drawn after it, not its own ${own} (a screenshot)`;
}

function carriedUnderText(under: CarriedUnder): string {
  const it = under.part ? 'part of it' : 'it';
  const seen = `where its content was seen moving (${rectText(under.region)})`;
  if (under.by === 'still') {
    return (
      `${it} lay past the ${under.edge} edge of ${seen}, toward ${nodeText(under.still)}, which held still while it moved — ` +
      `the tree lists no scroll view, so whether it is drawn there, or lies under that (a header, a bar), it cannot tell, and no stop was claimed on it`
    );
  }
  const at = `${axisOfEdge(under.edge) === 'vertical' ? 'y' : 'x'} ${under.line}`;
  return (
    `${it} lay ${SIDES[under.edge].past} ${at}, where a stroke over ${seen} touches down carrying content away from its ${under.edge} edge — in the band ${rectText(under.band)} or past it — ` +
    `the tree lists no scroll view and lists a row carried under a header or a bar where it would lie, so whether it is drawn there it cannot tell, and no stop was claimed on it`
  );
}

const UNTOLD_SCROLL_VIEW_REMEDY = 'under treeSource: wda the tree lists the scroll view, and scroll_until judges the element in it';

const unlistedText = (finding: SurfaceFinding): string =>
  `${finding.by === CLIP_LINE ? 'CUT at a line' : 'PARTLY UNDER a surface'} the tree does not list: ${surfaceText(finding)}`;

function unjudgedText({ edge, by, why }: Extract<EyesFinding, { sees: 'unjudged' }>): string {
  return `its ${edge} edge lies flush with ${nodeText(by)}, drawn after it outside its scroll view, whose surface may draw past that node over it — the tree lists none there, and a screenshot could not tell (${why})`;
}

function unmovedText({ after, unmoved, way }: EndTurn): string {
  if (unmoved >= after) return `${swipesText(after)} ${way} did not move it`;
  return `${swipesText(after)} ${way}, the last ${unmoved === 1 ? '' : `${unmoved} `}of which did not move it`;
}

const endText = ({ way, scrollView }: EndProof): string => `the tree lists the content of ${nodeText(scrollView)} ending at its ${EDGE_TOWARD[way]}`;

export const endTurnText = (turn: EndTurn | undefined): string =>
  turn === undefined ? '' : `; ${unmovedText(turn)} — ${endText(turn)} — so averi turned ${turn.to}, as the tree places the element ${SIDES[EDGE_TOWARD[turn.to]].past} it`;

const detentText = (detent: DetentMove | undefined): string => (detent === undefined ? '' : `; the sheet moved from its ${detent.from} detent to ${detent.to}`);

export function flushText(flush: Flush): string {
  const cut = "it may be cut there, a rect assert or screenshot may measure part of it";
  const box = rectText(flush.container);
  if ('edges' in flush) {
    if (flush.pinned !== undefined) {
      const [start, end] = flush.edges;
      return (
        `it spans its scroll container (${box}) from the edge of ${nodeText(flush.pinned)}, pinned at the container's ${start} and drawn after it, ` +
        `to the container's ${end} edge — its ${start} edge lies on that node's, its ${end} edge on the container's, where Android cuts a node's bounds ` +
        `at a node drawn over it or to the container, and no probe swipe can tell which side, if either, is cut — ${cut}; check with a screenshot`
      );
    }
    return (
      `it fills its scroll container (${box}) exactly — its ${flush.edges.join(' and ')} edges lie on ` +
      `the container's, where Android cuts a node's bounds to the container, and no probe swipe can tell which side, if either, is cut — ${cut}; ` +
      'usual for a card as tall as its carousel — check with a screenshot'
    );
  }
  const { where, cuts } = flushEdgeText(flush, 'lies');
  if (flush.checked) return `${where}, and ${CHECKED_AFTER_HOLDS} probe swipes toward it moved nothing — nothing of it is cut there`;
  // A cut a swipe proved is never called uncut (ADR 0013).
  if (flush.why === 'held') return `${where}, ${cuts}, and a swipe toward it showed ${flush.revealed} px more of it, then 2 swipes after it moved nothing — the content ended there or the app did not take them — ${cut}; calling again tells`;
  const unchecked = {
    budget: 'no swipe or time was left to check it',
    room: 'no scroll container around it has room for a probe swipe to check it',
    axis: `every scroll container around it from that one outward scrolls only ${axisOfEdge(flush.edge) === 'vertical' ? 'sideways' : 'up and down'}, so no probe swipe can move its ${flush.edge} edge into view to check it`,
    tap: 'the probe swipe was too short to tell from a tap',
  }[flush.why];
  return `${where}, ${cuts}, and ${unchecked} — ${cut}`;
}

function flushEdgeText({ edge, container, pinned }: FlushPlace, lies: 'lies' | 'still lies'): { where: string; cuts: string } {
  const box = rectText(container);
  return {
    where:
      pinned === undefined
        ? `its ${edge} edge ${lies} on its scroll container's (${box})`
        : `its ${edge} edge ${lies} on the edge of ${nodeText(pinned)}, pinned at its scroll container's (${box}) ${edge} and drawn after it`,
    cuts: pinned === undefined ? "where Android cuts a node's bounds to the container" : "where Android cuts a node's bounds at a node drawn over it",
  };
}

/** Never worded as a probe "toward it moved nothing": scripts/truth/replies.ts reads that as a checked side. */
function flushCutText(cut: FlushCut): string {
  const { where, cuts } = flushEdgeText(cut, 'still lies');
  const unrevealed = {
    budget: '',
    room: ', and no scroll container around it has room for a swipe to reveal the rest',
    axis: `, and every scroll container around it from that one outward scrolls only ${axisOfEdge(cut.edge) === 'vertical' ? 'sideways' : 'up and down'}, so no swipe can reveal the rest`,
    tap: ', and the swipe that followed to reveal the rest moved nothing but was too short to tell from a tap',
  }[cut.why];
  return `${where}, ${cuts}, and a probe swipe toward it showed ${cut.revealed} px more of it — part of it lay past that edge, so it may still be cut there${unrevealed}`;
}

const STILL_MOVING = 'still moving at the last read (a fling not yet over, or an animated element?) — a rect or screenshot taken now may not match';

function hideToJudgeWholeScreen(remedy: KeyboardRemedy): string {
  return hideClause(remedy, `to reach it with the keyboard down, hide it first (${hideKeyboardHow(remedy)}) and scroll again`);
}

const frameWords = (viewport: DeviceScreen, cover: AppliedKeyboard | undefined): string =>
  cover?.above === undefined
    ? `${viewport.width}x${viewport.height} viewport`
    : `${cover.above.width}x${cover.above.height} screen above the soft keyboard over ${frameText(cover.topCover)}`;

const systemBarText = ({ judged, bar, band }: Extract<Shortfall, { of: 'systemBar' }>): string =>
  band === undefined ? `its centre stays ${underSystemBar(tapPoint(judged.node), bar)}` : `it stays ${partlyUnderSystemBar(bar)}`;

const centreClear = ({ judged }: Extract<Shortfall, { of: 'systemBar' }>): string =>
  judged.standing.facts.centreCover === undefined ? 'its centre is clear: a plain scroll_until stops on it, and a tap lands' : 'its centre is clear of the bar';

const whenInFrame = (swipes: number): string => (swipes === 0 ? 'before the first swipe' : `after swipe ${swipes}`);

const otherWayText = (otherWay: Extract<ScrollOutcome, { kind: 'stuck' }>['otherWay'], back: Direction): string =>
  otherWay === 'unmoved'
    ? `, nor does swiping ${back}`
    : otherWay === 'untried'
      ? `, and swiping ${back} was never tried (no swipe or time was left)`
      : otherWay === 'outward'
        ? `, and swiping ${back} would only push it out through that edge`
        : `, and swiping ${back} was tried earlier in the scroll`;

export const touchDownText = (next: PresentedTouchDown | undefined): string => (next === undefined ? '' : `, and the next swipe would touch down at ${landingText(next)}`);

/** Android lists a dialog's window alone, at its own rect: a touch beside it lands on the dim, which dismisses it. */
const landingText = ({ touchDown, surface, reach }: PresentedTouchDown): string =>
  `${pointText(touchDown)} on ${containsPoint(reach, touchDown) ? '' : 'the dim outside '}${coverText(surface, reach)}`;

const pointText = (p: Point): string => `(${p.x},${p.y})`;

/** Only a failure with `absence` may become an ElementNotFoundError, which an `optional:` step skips as not present. */
export function scrollFailure(o: Exclude<ScrollOutcome, { kind: 'visible' }>, describe: string, remedy: WithinRemedyForm = 'rect'): Error {
  const { message, absence, unread } = failureText(o, describe, WITHIN_REMEDY[remedy]);
  const full = `${message}${endTurnText(o.endTurn)}${detentText(o.detent)}`;
  if (o.kind === 'within') return new WithinRefusedError(full, o.refused.of);
  // A last read that failed is never absence, so no ElementNotFoundError is lost here.
  if (unread !== undefined) return withReadAdvice(full, unread);
  return absence === undefined ? new Error(full) : absenceError(full, absence);
}

const CONTENT_STOPS_SHORT: Record<ScrollViewCut['stopsShort'], string> = {
  after: 'its content ends before the element does (no room after it — a layout defect)',
  before: 'its content begins after the element does (no room before it — a layout defect)',
  both: 'its content stops short of the element at those edges (no room past them — a layout defect)',
};

function cutWords({ edges, scroller, longer, stopsShort }: ScrollViewCut, clipped: readonly Edge[]): { at: string; rest: string } {
  const byScreen = clipped.filter((edge) => !edges.includes(edge));
  const past = byScreen.length > 0 ? 'those edges' : edges.length > 1 ? "that scroll view's edges" : "that scroll view's edge";
  return {
    at: `${edges.join('/')} ${outsideScrollViewText(scroller, 'by')}${byScreen.length === 0 ? '' : ` and at ${byScreen.join('/')} by the viewport`}`,
    rest:
      longer !== undefined
        ? `It is ${longer} than what of its scroll view the screen shows: no scroll shows it whole`
        : `The rest lies past ${past}: either the swipes do not scroll that scroll view (swipe inside it), or ${CONTENT_STOPS_SHORT[stopsShort]}`,
  };
}

function failureText(
  o: Exclude<ScrollOutcome, { kind: 'visible' }>,
  describe: string,
  remedy: WithinRemedy,
): { message: string; absence?: WaitEvidence; unread?: Error } {
  switch (o.kind) {
    case 'stuck': {
      const { short, viewport } = o;
      const { judged } = short;
      const n = swipesText(o.swipes);
      const last = `Last rect ${JSON.stringify(judged.node.rect)} in a ${viewport.width}x${viewport.height} viewport`;
      const back = OPPOSITE[o.lastStroke];
      // `stroked` is said only in the system bar's sentence, which would otherwise advise that way.
      const neither = o.otherWay === 'stroked' ? '' : otherWayText(o.otherWay, back);
      if (short.of === 'systemBar') {
        const pinned = pinnedUnder(short.bar.edge);
        const reach = short.band === undefined ? 'no step taps it' : `fully: true never stops on it (${centreClear(short)})`;
        const other =
          o.otherWay === 'untried'
            ? ` — try direction: "${back}"; if no direction moves it, ${pinned}, and ${reach}. `
            : `${otherWayText(o.otherWay, back)} — ${pinned}, and ${reach}. `;
        return {
          message:
            `scroll_until ${describe} failed after ${n} — ${systemBarText(short)}, and the content is exhausted: ` +
              `swiping ${o.lastStroke} no longer moves it out from under the ${systemBarName(short.bar.edge)}${other}${last}`,
        };
      }
      if (short.of === 'sliver') {
        return {
          message:
            `scroll_until ${describe} failed after ${n} — element is in the viewport but ${sliverText(short)} — and the content is exhausted: ` +
              `swiping ${o.lastStroke} no longer moves it${neither}. ${stuckCutText(short.standing, keyboardUnder(judged))}. ${last}`,
        };
      }
      if (short.of === 'unlisted') {
        const neighbour = short.finding.by;
        if (neighbour === CLIP_LINE) {
          return {
            message:
              `scroll_until ${describe} failed after ${n} — element is in the viewport but ${surfaceText(short.finding)} — and swiping ${o.lastStroke} no longer moves it${neither}. ` +
                `The tree lists no scroll view, so the strokes went over the screen, perhaps not over the one that holds it — under treeSource: wda the tree lists it, ` +
                `and scroll_until strokes over it. ${last}`,
          };
        }
        // Offered by the reading, not witnessed: hence the sentence's "if".
        const keyboard = ridingKeyboard(neighbour, short.offered, judged.standing.facts.minPiece ?? 0);
        const away = o.otherWay === 'outward' ? `, and swiping ${back} would only push it further under that surface` : neither;
        const why =
          keyboard === undefined
            ? 'a layout defect (no clearance for a pinned bar?)'
            : `if the soft keyboard is still up (the window state reads its top edge at y ${keyboard.lineY}, that node riding on it), dismiss it first (${hideClause(keyboard.remedy)}) — a bar riding on it goes down with it — and scroll again; else a layout defect (no clearance for a pinned bar?)`;
        return {
          message:
            `scroll_until ${describe} failed after ${n} — element is in the viewport but ${surfaceText(short.finding)} — and the content is exhausted: ` +
              `swiping ${o.lastStroke} no longer moves it${away}. That surface stays over it at the end of the content — ${why}. ${last}`,
        };
      }
      if (short.of === 'flushCut') {
        return {
          message: `scroll_until ${describe} failed after ${n} — element is in the viewport but ${flushCutText(short)} — and swiping ${o.lastStroke} no longer moves it${neither}; check with a screenshot. ${last}`,
        };
      }
      if (short.of === 'carriedUnder') {
        return {
          message:
            `scroll_until ${describe} failed after ${n} — element is on the screen but ${carriedUnderText(short.under)} — and swiping ${o.lastStroke} no longer moves it${neither}; ` +
              `${UNTOLD_SCROLL_VIEW_REMEDY}. ${last}`,
        };
      }
      if (short.of === 'covered') {
        return {
          message:
            `scroll_until ${describe} failed after ${n} — element is in the viewport but ${underText(short)} — and the content is exhausted: ` +
              `swiping ${o.lastStroke} no longer moves it${neither}. The app draws that over it at the end of the content — a layout defect ` +
              `(no clearance for a pinned bar?), not a scroll that needs more swipes. ${last}`,
        };
      }
      const { facts } = judged.standing;
      const { clipped } = facts;
      switch (short.cause.of) {
        case 'keyboard': {
          const { keyboard } = short.cause;
          return {
            message:
              `scroll_until ${describe} failed after ${n} — element is in the viewport but ` +
                `${describeClip(facts, keyboard.topCover)}, and the content is exhausted: swiping ${o.lastStroke} ` +
                `no longer moves it${neither}. The soft keyboard covers the rest — ${hideToJudgeWholeScreen(keyboard.remedy)}; only if it ` +
                `stays clipped with the keyboard down is it a layout defect. ${last}`,
          };
        }
        case 'scrollView': {
          const { at, rest } = cutWords(short.cause.cut, clipped);
          return {
            message:
              `${clippedDrawnHead(describe, o.swipes, 'in the viewport', at, facts)}, and the content is exhausted: ` +
                `swiping ${o.lastStroke} no longer moves it${neither}. ${rest}. ${last}`,
          };
        }
        // A cover that clips only the top still words the frame the element is clipped in; the cut is the viewport's.
        case 'viewport':
          return {
            message:
              `scroll_until ${describe} failed after ${n} — ` +
                `element is in the viewport but ${describeClip(facts, judged.under?.topCover)}, ` +
                `and the content is exhausted: swiping ${o.lastStroke} no longer moves it${neither}. ` +
                `The element cannot be fully revealed — that is a layout defect ` +
                `(no clearance for an overlay?), not a scroll that needs more swipes. ${last}`,
          };
        default: {
          const unworded: never = short.cause;
          return unworded;
        }
      }
    }
    case 'covered': {
      const { cover, viewport } = o;
      const seenAs = o.evidence.sighted ? 'the element is in the tree but under the soft keyboard' : withMissNote('element never appeared in the tree', o.evidence.miss);
      return {
        message:
          `scroll_until ${describe} failed after ${swipesText(o.swipes)} — ${seenAs}; the soft keyboard over ` +
            `${frameText(cover.topCover)} ${cover.topCover.y + cover.topCover.height >= viewport.height ? 'covers the whole screen' : 'leaves nothing of the screen above its top edge'}, so nothing under it can be judged and no swipe was sent — ` +
            hideToJudgeWholeScreen(cover.remedy),
        absence: o.evidence,
      };
    }
    case 'presented': {
      const { judged, viewport, next } = o;
      const when = stoppedWhen(o.swipes);
      const layer = next === undefined ? o.layer : next.layer;
      if (judged === undefined) {
        return { message: `scroll_until ${describe} stopped ${when} — element is not in the tree${touchDownText(next)} — ${presentedStop(layer)}, so ${o.swipes === 0 ? 'none' : 'no further swipe'} was sent.` };
      }
      const where =
        next === undefined
          ? `element is in the viewport but ${underText({ judged, cover: o.cover })}`
          : `${notInViewportText(judged, viewport)}${touchDownText(next)}`;
      return {
        message:
          `scroll_until ${describe} stopped ${when} — ${where} — ${presentedStop(layer)}, so ${o.swipes === 0 ? 'none' : 'no further swipe'} was sent. ` +
            `Last rect ${JSON.stringify(judged.node.rect)} in a ${viewport.width}x${viewport.height} viewport`,
      };
    }
    case 'overlapped': {
      const { judged, viewport, standing } = o;
      const what = standing.kind === 'covered' ? underText({ judged, cover: standing.cover }) : sliverText({ judged, standing });
      const way = touchRemedyText(standing, keyboardUnder(judged));
      return {
        message:
          `scroll_until ${describe} stopped ${stoppedWhen(o.swipes)} — element is in the viewport but ${what}; ` +
            `${o.swipes === 0 ? 'no swipe' : 'no further swipe'} was sent — ${way}. ` +
            `Last rect ${JSON.stringify(judged.node.rect)} in a ${viewport.width}x${viewport.height} viewport`,
      };
    }
    case 'unfit':
      return { message: unfitText(o, describe) };
    case 'unaimable':
      return { message: unaimableText(o, describe) };
    case 'bound': {
      const turned =
        o.turns > 0 ? `. It was turned round ${countOf(o.turns, 'time')}: a swipe carried it past the viewport (a fling), or it lay at the edge the swipes push it out through, so the next was drawn the other way` : '';
      const shown =
        o.keyboard !== undefined
          ? `. The soft keyboard was up over ${frameText(o.keyboard.cover.topCover)} in ${o.keyboard.rounds} of the ${o.keyboard.read} rounds read: ` +
            `in those, visibility was judged, and the swipe drawn, in the screen above it — ${hideToJudgeWholeScreen(o.keyboard.cover.remedy)}`
          : '';
      const unlocated = o.unlocated ? `; ${UNLOCATED_KEYBOARD} — the swipes may have landed on it; hide or dock it and scroll again` : '';
      const presented =
        o.presented === undefined
          ? ''
          : `. The next swipe would have touched down at ${landingText(o.presented)} — ${presentedRemedy('touch', o.presented.layer)}`;
      return {
        message: `scroll_until ${describe} failed ${boundText(o.by, o.swipes, remedy)} — ${shortText(o.short)}${turned}${shown}${unlocated}${presented}`,
        absence: o.evidence,
        ...quotedRead(o.short),
      };
    }
    case 'changed':
      return { message: changedText(o, describe) };
    case 'within':
      return { message: `scroll_until ${describe} stopped ${stoppedWhen(o.swipes)} — ${withinText(o.within, o.refused, remedy)}` };
    case 'across': {
      const { judged, viewport, short } = o;
      const held = short.of === 'flushCut' || short.of === 'unlisted' || short.of === 'carriedUnder';
      const where = judged === undefined || held ? shortText(short) : notInViewportText(judged, viewport);
      const last = judged === undefined || held ? '' : `. Last rect ${JSON.stringify(judged.node.rect)} in a ${viewport.width}x${viewport.height} viewport`;
      const why = o.unfound === true ? acrossUnfoundText(o.across, o.toward, o.swipes, o.unread === true, remedy) : acrossStopText(o.across, o.toward, o.swipes, o.unread === true);
      return {
        message: `scroll_until ${describe} stopped ${stoppedWhen(o.swipes)} — ${where} — ${why}${last}`,
        ...(judged === undefined || held ? quotedRead(short) : {}),
      };
    }
    case 'zone': {
      const { judged, viewport, short } = o;
      const held = short.of === 'flushCut' || short.of === 'unlisted' || short.of === 'carriedUnder';
      const where = judged === undefined || held ? shortText(short) : notInViewportText(judged, viewport);
      const last = judged === undefined || held ? '' : `. Last rect ${JSON.stringify(judged.node.rect)} in a ${viewport.width}x${viewport.height} viewport`;
      return {
        message: `scroll_until ${describe} stopped ${stoppedWhen(o.swipes)} — ${where} — ${zoneStopText(o.rect, o.toward, o.line, o.swipes)}${last}`,
        ...(judged === undefined || held ? quotedRead(short) : {}),
      };
    }
    case 'clickable': {
      const { judged, viewport, short } = o;
      const held = short.of === 'flushCut' || short.of === 'unlisted' || short.of === 'carriedUnder';
      const cut = judged === undefined || held || judged.standing.kind !== 'clipped' ? undefined : shortOf(judged);
      const cause = o.unmoved !== undefined && cut?.of === 'clipped' ? cut.cause : undefined;
      const words = judged !== undefined && cause?.of === 'scrollView' ? cutWords(cause.cut, judged.standing.facts.clipped) : undefined;
      const where =
        judged === undefined || held ? shortText(short) : words !== undefined ? clippedDrawn('in the viewport', words.at, judged.standing.facts) : notInViewportText(judged, viewport);
      const last = judged === undefined || held ? '' : `. Last rect ${JSON.stringify(judged.node.rect)} in a ${viewport.width}x${viewport.height} viewport`;
      const why = o.unmoved === undefined ? clickableStopText(o.node, o.toward, o.swipes, o.unsearched) : untoldPressText(o.unmoved, { judged, cause, rest: words?.rest, unsearched: o.unsearched });
      return {
        message: `scroll_until ${describe} stopped ${stoppedWhen(o.swipes)} — ${where} — ${why}${last}`,
        ...(judged === undefined || held ? quotedRead(short) : {}),
      };
    }
  }
}

function zoneStopText(rect: Rect, toward: Direction, line: number, swipes: number): string {
  const sent = swipes === 0 ? ', and none was sent' : '';
  return (
    `a swipe ${toward} inside the element's scroll view ${rectText(rect)} would start in iOS's home-indicator zone, from y ${line}, ` +
    `where iOS may take it as going home or switching apps, and too little of that scroll view lies above y ${line} for one${sent} — ` +
    `bring more of it above y ${line}, or swipe inside it yourself starting above that line (swipe, its coordinates), then scroll_until it`
  );
}

function clickableStopText(node: QuotedNode, toward: Direction, swipes: number, unsearched: ClickableUnder['unsearched']): string {
  const sent = swipes === 0 ? ', and none was sent' : '';
  const line = noLineText('the screen', unsearched);
  const upright = unsearched === undefined ? '' : UPRIGHT;
  return (
    `a swipe ${toward} over the screen whole would touch down and lift off inside ${nodeText(node)}, which takes a click, and may press it — ` +
    `${line}${sent} — if the element lies in content that scrolls there, swipe that content ` +
    `yourself (swipe, with coordinates that start or end off that node), then scroll_until it${upright}`
  );
}

const noLineText = (over: string, unsearched: ClickableUnder['unsearched']): string =>
  unsearched === undefined
    ? `no line across ${over} keeps a swipe clear of it`
    : `a line clear of it is looked for only on a screen taller than wide, and this one reads ${unsearched.width}x${unsearched.height}`;

const UPRIGHT = ' — or, if the device is held sideways, turn it upright, where such a line is looked for';

function untoldPressText(
  { node, view, toward }: UntoldPress,
  { judged, cause, rest, unsearched }: { judged: Judged | undefined; cause: ClipCause | undefined; rest: string | undefined; unsearched: ClickableUnder['unsearched'] },
): string {
  const target = judged?.node;
  const itself = target !== undefined && sameRect(target.rect, node.rect) && target.identifier === node.identifier && target.label === node.label;
  const pressed =
    `the swipe ${toward} over the scroll view ${rectText(view)} moved nothing, and it touched down and lifted off inside ${itself ? 'the element itself' : nodeText(node)}, ` +
    `which takes a click, so it may have pressed it (${noLineText('that scroll view', unsearched)})`;
  const LOOK = 'look at the screen first';
  if (cause?.of === 'scrollView' && cause.cut.longer !== undefined) return `${pressed} — ${LOOK}. ${rest}`;
  const across = OTHER_AXIS[axisOf(toward)];
  const ways = cause === undefined || judged === undefined ? undefined : new Set(judged.standing.facts.clipped.map((edge) => SIDES[edge].reveals));
  const sideways = ways === undefined ? DIRECTIONS_ON[across] : [...ways].filter((way) => axisOf(way) === across).join(' or ');
  const offers = [
    ...(ways === undefined || ways.has(toward) ? [`if it did not react, scroll_until it again with direction ${toward}`] : []),
    ...(ways?.has(OPPOSITE[toward]) === true ? [`scroll_until it with direction ${OPPOSITE[toward]}`] : []),
    ...(ways === undefined ? [`if it stops here again, the content may end that way: scroll_until it with direction ${OPPOSITE[toward]}`] : []),
    ...(sideways === '' ? [] : [`if that scroll view scrolls ${across}ly, which the tree does not tell, scroll_until it with direction ${sideways}`]),
  ].join('; ');
  const advice = `${LOOK}; ${offers}${unsearched === undefined ? '' : UPRIGHT}`;
  if (cause?.of === 'keyboard') return `${pressed} — ${LOOK}. The soft keyboard covers the rest — ${hideToJudgeWholeScreen(cause.keyboard.remedy)}`;
  if (cause?.of === 'viewport') return `${pressed}. The rest lies past the viewport's edge: either the swipe was not taken, or it cannot be fully revealed (a layout defect: no clearance for an overlay?) — ${advice}`;
  return rest === undefined ? `${pressed} — ${advice}` : `${pressed}. ${rest} — ${advice}`;
}

/** `unread`: no tree was walked this round, so nothing is said of its other scroll views. */
function acrossUnfoundText({ rect, axis, along }: StrokedAcross, toward: Direction, swipes: number, unread: boolean, remedy: WithinRemedy): string {
  const { scrolls, mayScroll, way } = acrossWords(axis);
  const moves = `so a swipe ${toward} over it would move nothing but may press what it touches down on${swipes === 0 ? ', and none was sent' : ''}`;
  const view = `the scroll view a swipe would go over, ${rectText(rect)}, ${scrolls}`;
  const inIt = `if the element lies in that scroll view, scroll_until it with direction ${DIRECTIONS_ON[axis]}`;
  if (unread) return `${view}, ${moves} — ${inIt}`;
  if (along === undefined) {
    return `${view} and the tree shows none that ${mayScroll}, ${moves} — ${inIt}; if it lies in a ${way} list the tree does not show as one, swipe inside that list (swipe, its coordinates), then scroll_until it`;
  }
  const into = along.noRoom === true ? 'swipe inside it (swipe, its coordinates), then scroll_until it' : `scroll_until it again ${remedy.into(along.view.rect)}`;
  const why = along.noRoom === true ? 'but which had no room for a swipe' : 'and which a swipe would not go over';
  return `${view}, ${moves}; the tree shows ${nodeText(along.view)}, which scrolls ${way}ly, ${why} — ${inIt}; if it lies in the ${way} one, ${into}`;
}

function acrossStopText({ rect, axis, along }: StrokedAcross, toward: Direction, swipes: number, unread: boolean): string {
  const { scrolls, mayScroll, way, directions } = acrossWords(axis);
  const moves = `so a swipe ${toward} over it would move nothing but may press what it touches down on${swipes === 0 ? ', and none was sent' : ''}`;
  const view = `its scroll view ${rectText(rect)} ${scrolls}`;
  if (unread) return `${view}, ${moves} — ${directions}`;
  if (along === undefined) return `${view} and the tree shows none that ${mayScroll}, ${moves} — ${directions}`;
  const why = along.noRoom === true ? 'but which had no room for a swipe' : "which is not one of the element's scroll views";
  return `${view}, ${moves}; the tree shows ${nodeText(along.view)}, which scrolls ${way}ly, ${why} — ${directions}, or swipe inside that one (swipe, its coordinates), then scroll_until it`;
}

export const withinRect = ({ x, y, width, height }: Rect): string => JSON.stringify({ x, y, width, height });

const withinSaid = (within: Within): string => (isRect(within) ? withinRect(within) : describeTarget(within));

const DIRECTIONS_ON: Readonly<Record<ScrollAxis, string>> = { vertical: 'up or down', horizontal: 'left or right' };

function acrossWords(axis: ScrollAxis): { scrolls: string; mayScroll: string; way: ScrollAxis; directions: string } {
  const way = OTHER_AXIS[axis];
  return { scrolls: `scrolls ${axis}ly`, mayScroll: `may scroll ${way}ly`, way, directions: `scroll_until with direction ${DIRECTIONS_ON[axis]}` };
}

const asWithin = (n: QuotedNode): string => `${nodeText(n)} as within: ${withinRect(n.rect)}`;

export interface WithinRemedy {
  readonly listed: (n: QuotedNode) => string;
  readonly into: (rect: Rect) => string;
  readonly intoOneOf: string;
  readonly absent: string;
  readonly ambiguous: string;
  readonly hideKeyboard: (remedy: KeyboardRemedy) => string;
  readonly showMore: string;
  readonly again: string;
}

/** A list with no id or text of its own (RN, Compose) is named through a row; a flow takes no rect. */
const SPEC_REMEDY_SENTENCE = 'naming that scroll view by an element spec of it or of an element inside it (within: { id: … })';

export const WITHIN_REMEDY = {
  rect: {
    listed: asWithin,
    into: (rect) => `with within: ${withinRect(rect)}`,
    intoOneOf: "with that one's within",
    absent: 'give a selector of the scroll view or of an element inside it, or its rect (ui_snapshot)',
    ambiguous: ", or give the scroll view's rect",
    hideKeyboard: hideKeyboardBriefly,
    showMore: 'swipe the screen so more of the scroll view shows',
    again: 'scroll_until it again',
  },
  spec: {
    listed: nodeText,
    into: () => SPEC_REMEDY_SENTENCE,
    intoOneOf: SPEC_REMEDY_SENTENCE,
    absent: 'give an element spec of the scroll view or of an element inside it',
    ambiguous: '',
    hideKeyboard: hideKeyboardInFlow,
    showMore: 'add a swipe: step before this one so more of the scroll view shows',
    again: 'run the flow again',
  },
} as const satisfies Record<string, WithinRemedy>;

export type WithinRemedyForm = keyof typeof WITHIN_REMEDY;

function withinText(within: Within, refused: WithinRefusal, remedy: WithinRemedy): string {
  const w = `within ${withinSaid(within)}`;
  switch (refused.of) {
    case 'absent':
      return `${w} matches ${refused.zeroArea === true ? ONLY_ZERO_AREA : 'nothing in the tree'}, so it names no scroll view — ${remedy.absent}`;
    case 'ambiguous':
      return `${w} matches ${refused.matches.length} elements: ${refused.matches.map(nodeText).join(', ')} — narrow it so exactly one matches${remedy.ambiguous}`;
    case 'unscrolled':
      return `${w} matches ${nodeText(refused.node)}, which is no scroll view and lies in none — name a scroll view or an element inside one`;
    case 'stale': {
      const { views, axis, across } = refused;
      const offered = views.map(({ node, untold }) => (untold === true ? `${nodeText(node)} (its axis not told) as within: ${withinRect(node.rect)}` : asWithin(node)));
      const shows =
        views.length > 0
          ? `${views.length === 1 ? 'a scroll view that may scroll' : `${views.length} scroll views that may scroll`} ${axis}ly: ${offered.join(', ')}`
          : across === 0
            ? 'no scroll view'
            : `no scroll view that may scroll ${axis}ly — ${across === 1 ? 'the one it shows scrolls' : `the ${across} it shows scroll`} ${OTHER_AXIS[axis]}ly`;
      return `${w} is the rect of no scroll view in the tree; the tree shows ${shows}`;
    }
    case 'across': {
      const { scrolls, mayScroll, way, directions } = acrossWords(refused.axis);
      return `${w} names the scroll view ${rectText(refused.rect)}, which ${scrolls} and holds none that ${mayScroll}, so a swipe ${refused.toward} over it would move nothing — ${directions}, or name a scroll view that scrolls ${way}ly`;
    }
    case 'zone':
      return (
        `${w} names the scroll view ${rectText(refused.rect)}, which lies wholly in iOS's home-indicator zone, ` +
        `at or below y ${refused.line}, where iOS may take a swipe as going home or switching apps — ` +
        `${remedy.showMore} above y ${refused.line}, then ${remedy.again}`
      );
    case 'untold':
      return `${w} cannot be resolved: idb lists no scroll view — set app.ios.treeSource: wda, or swipe inside it by coordinates (swipe) until the element shows, then scroll_until it without within`;
    case 'noRoom':
      return `${w} ${noRoomText(refused, remedy)}`;
  }
}

const SIDE_WORDS: Readonly<Record<RoomSide, { readonly of: string; readonly swipe: string }>> = {
  height: { of: 'height', swipe: 'a swipe' },
  width: { of: 'width', swipe: 'a swipe' },
  'height above the line': { of: 'height above the keyboard', swipe: 'a sideways swipe' },
};

function noRoomText({ rect, toward, side: measured, room, floor, keyboard }: Extract<WithinRefusal, { of: 'noRoom' }>, remedy: WithinRemedy): string {
  const { of: side, swipe } = SIDE_WORDS[measured];
  const needs = `${floor} ${swipe} needs`;
  const covers = keyboard === undefined ? '' : `the keyboard covers it from y ${keyboard.lineY}, `;
  const tooShort = covers === '' ? `${room} of its ${side} lies on the screen` : `${covers}leaving ${room} of its ${side}`;
  const cut = covers === '' ? `what is drawn over it leaves too little of the ${room} of its ${side} on the screen` : `${covers}and what is drawn over it leaves too little of the ${room} of its ${side} left`;
  const short = room < floor ? `${tooShort}, under the ${needs}` : cut;
  const way =
    keyboard === undefined
      ? `${remedy.showMore}, then ${remedy.again}`
      : hideClause(keyboard.remedy, `${remedy.showMore}, or hide the keyboard first (${remedy.hideKeyboard(keyboard.remedy)}), then ${remedy.again}`);
  return `names the scroll view ${rectText(rect)}, which has no room for a swipe ${toward}: ${short} — ${way}`;
}

const SIZE_WORDS: Readonly<Record<Unfit['along'], { readonly as: string; readonly more: string; readonly moved: string }>> = {
  vertical: { as: 'tall', more: 'taller', moved: 'up and down' },
  horizontal: { as: 'wide', more: 'wider', moved: 'sideways' },
};

function unfitText(o: Extract<ScrollOutcome, { kind: 'unfit' }>, describe: string): string {
  const { judged, viewport, unfit } = o;
  const { facts } = judged.standing;
  const where = judged.under === undefined ? 'in the viewport' : `in the viewport above the soft keyboard over ${frameText(judged.under.topCover)}`;
  const words = SIZE_WORDS[unfit.along];
  const inferred = unfit.inferred === true ? ` (the tree does not say which way it scrolls: the swipes over it moved the element ${words.moved})` : '';
  const view = `its scroll view ${nodeText(unfit.scrollView)}${inferred}`;
  const why =
    unfit.size > unfitRoom(unfit)
      ? `${words.more} than ${view}: no scroll offset shows all of it`
      : `as ${words.as} as ${view}: fully: true holds at one exact scroll offset only, which no swipe can be aimed at`;
  return (
    `${clippedDrawnHead(describe, o.swipes, where, facts.clipped.join('/'), facts)}, ` +
    `and it is ${unfit.size} ${words.as} (tree units), ${why} — drop fully: true, or accept what it shows. ` +
    `Last rect ${JSON.stringify(judged.node.rect)} in a ${viewport.width}x${viewport.height} viewport`
  );
}

function unaimableText(o: Extract<ScrollOutcome, { kind: 'unaimable' }>, describe: string): string {
  const { aim, viewport } = o;
  const { overshoot } = aim;
  const { where, cuts } = flushEdgeText(aim, 'still lies');
  const side = OPPOSITE_EDGE[aim.edge];
  return (
    `scroll_until ${describe} stopped ${stoppedWhen(o.swipes)} — element is on screen but ${where}, ${cuts}, ` +
    `and the last swipe toward it showed ${aim.revealed} px more of it — part of it likely lies past that edge still; ` +
    `in this call a ${overshoot.drawn}-px swipe, no longer than the next would be, moved it ${overshoot.moved} px, and only ${overshoot.room} px of room remain on its ${side} side, ` +
    `so another swipe would most likely push its ${side} side out past its scroll container rather than show it whole — ` +
    `act on the part that shows (a tap, or an assert on a child inside it), or drop fully: true; more swipes are unlikely to help. ` +
    `Last rect ${JSON.stringify(aim.judged.node.rect)} in a ${viewport.width}x${viewport.height} viewport`
  );
}

function changedText(o: Extract<ScrollOutcome, { kind: 'changed' }>, describe: string): string {
  const { touchDowns, inside } = o.change;
  if (inside !== undefined) return changedInsideText(o, describe, inside);
  const { ids, target } = changedEvidence(o, '', 'screen');
  const at = touchDowns.map(pointText).join(', ');
  return (
    `scroll_until ${describe} stopped after ${swipesText(o.swipes)} — the swipe CHANGED THE SCREEN: ${ids}, ` +
    `and nothing it touched down on at ${at} is still listed — it most likely dismissed a sheet or a modal presented over the screen, ` +
    `or the app left the screen. ${target}, and no further swipe was sent. ` +
    'If a sheet or a modal was open, it is gone: reopen it if the flow needs it — a target beneath one is reached by closing it first, never by scroll_until'
  );
}

function changedInsideText(o: Extract<ScrollOutcome, { kind: 'changed' }>, describe: string, inside: string): string {
  const container = `id:${JSON.stringify(inside)}`;
  const { ids, target } = changedEvidence(o, ' inside it', 'page');
  const at = o.change.touchDowns.map(pointText).join(', ');
  return (
    `scroll_until ${describe} stopped after ${swipesText(o.swipes)} — the swipe CHANGED THE SCREEN inside ${container}: ${ids}, ` +
    `and nothing inside it that it touched down on at ${at} is still listed — ` +
    `${container} itself stayed, so the app most likely swapped the page it shows (a fragment, a tab), keeping what lies around it. ` +
    `${target}, and no further swipe was sent. ` +
    'If the flow needs the page before, go back to it — a target on it is reached there, never by scroll_until'
  );
}

function changedEvidence(o: Extract<ScrollOutcome, { kind: 'changed' }>, where: string, shown: string): { ids: string; target: string } {
  const { gone } = o.change;
  const quoted = quotedIds(gone);
  const ids =
    gone.length === 1
      ? `the one element the read before it listed by id${where} (${quoted}) is not in the tree after it`
      : `none of the ${gone.length} elements the read before it listed by id${where} (${quoted}) is in the tree after it`;
  const target = o.found
    ? `The element is in the tree only after that change, on the new ${shown}: not judged, not claimed visible`
    : 'The element is not in the tree after it either';
  return { ids, target };
}

const quotedIds = (gone: readonly string[]): string =>
  `${gone.slice(0, CHANGED_IDS_QUOTED).map((id) => `id:${JSON.stringify(id)}`).join(', ')}${gone.length > CHANGED_IDS_QUOTED ? ', …' : ''}`;

const CHANGED_IDS_QUOTED = 3;

function notInViewportText(judged: Judged, viewport: Rect): string {
  const { standing, node } = judged;
  if (standing.kind === 'underKeyboard') return `element lies ${underKeyboardText(tapPoint(node), standing.line.y)}`;
  if (standing.facts.visible === 0) {
    if (outsideItsScrollView(standing)) return `element lies ${outsideScrollViewText(standing.scroller)}: nothing of it is drawn`;
    const side = wholePast(node.rect, viewport);
    return `element lies ${side === undefined ? 'outside the viewport' : pastSideText(side, node.clippedOut === side)}`;
  }
  return `element is in the viewport but ${shortClause(judged)}`;
}

function shortClause(judged: Judged): string {
  const short = shortOf(judged);
  switch (short.of) {
    case 'clipped':
      return describeClip(judged.standing.facts, judged.under?.topCover);
    case 'sliver':
      return sliverText(short);
    case 'systemBar':
      return systemBarText(short);
    case 'covered':
      return underText(short);
  }
}

export function boundText(by: BoundBy, swipes: number, remedy: WithinRemedy = WITHIN_REMEDY.rect): string {
  switch (by.of) {
    case 'exhausted': {
      // `touched` is named first: "content exhausted" alone reads as the end of the list, and the tree cannot say
      // whether that node takes touches.
      const verb = by.unchanged === 'tree' ? 'did not change the screen' : 'did not move it';
      if (by.ends !== undefined) {
        const which = by.ends.unmoved === 1 ? `swiping ${by.ends.way}` : `the last ${by.ends.unmoved}, swiping ${by.ends.way},`;
        return `after ${swipesText(swipes)} (${which} ${verb}: ${endText(by.ends)} — content exhausted)`;
      }
      const others = by.unchanged === 'tree' ? 'content exhausted, still loading' : 'content exhausted';
      const untaken = `${others}, or the swipes were not taken${by.unlisted !== undefined ? ` — ${TOP_LAYER_ONLY_HINT[by.unlisted]}` : ''}`;
      const why =
        by.touched !== undefined
          ? `${touchedText(by.touched)} (else: ${by.beside === undefined ? '' : `${besideText(by.beside, remedy)}; else: `}${others})`
          : by.across !== undefined
            ? `${acrossText(by.across, remedy)}; else: ${untaken}`
            : by.beside !== undefined
              ? `${besideText(by.beside, remedy)}; else: ${untaken}`
              : untaken;
      return `after ${swipesText(swipes)} (the last ${UNMOVED_STROKES_EXHAUST}, swiping ${by.lastStroke}, ${verb}: ${why})`;
    }
    case 'movesWith':
      return `after ${swipesText(swipes)} (the text drawn over it moved with it, both by ${by.offset.dx},${by.offset.dy} since a screenshot saw it there: it scrolls with the element, so no swipe brings the element out from under it)`;
    case 'maxSwipes':
      return `after ${swipesText(swipes)} (maxSwipes${boundBeside(by.beside, ': ', remedy)})`;
    case 'timeout':
      return timeoutText(by, swipes, remedy);
  }
}

export function timeoutText(by: Extract<BoundBy, { of: 'timeout' }>, swipes: number, remedy: WithinRemedy = WITHIN_REMEDY.rect): string {
  const sent = swipes === 0 ? 'no swipe was sent' : `${swipesText(swipes)} sent`;
  const { count, totalMs, lastMs } = by.reads;
  const ms = (n: number): string => `${Math.round(n)}ms`;
  const reads = `${countOf(count, 'tree read')} took ${ms(totalMs)}${count > 1 ? `, the last ${ms(lastMs)}` : ''}`;
  return `after ${ms(by.elapsedMs)} (timeout ${by.timeoutMs}ms; ${sent}; ${reads}${boundBeside(by.beside, '; ', remedy)})`;
}

function boundBeside(beside: StrokedBeside | undefined, lead: ': ' | '; ', remedy: WithinRemedy): string {
  return beside === undefined ? '' : `${lead}${besideText(beside, remedy)}; else: raise maxSwipes or timeoutMs`;
}

function acrossText({ rect, axis, along }: StrokedAcross, remedy: WithinRemedy): string {
  const { scrolls, mayScroll, way } = acrossWords(axis);
  const drawn = `each went across the scroll view it was drawn over, ${rectText(rect)}, which ${scrolls}, and the tree shows`;
  if (along !== undefined) {
    const why = along.noRoom === true ? 'but which had no room for a swipe' : 'and which the swipes did not go over';
    // Once a read found the target its own scroll views are the candidates, and `within` would be ignored.
    const into =
      along.noRoom === true || along.targetRead === true
        ? 'swipe inside it (swipe, its coordinates), then scroll_until it'
        : `scroll_until it again ${remedy.into(along.view.rect)}`;
    return `${drawn} ${nodeText(along.view)}, which scrolls ${way}ly, ${why} — ${into}`;
  }
  return `${drawn} no scroll view that ${mayScroll} — if the element lies in a ${way} list the tree does not show as one, swipe inside that list (swipe, its coordinates), then scroll_until it`;
}

function besideText({ strokedOver, at, landed, axis, others }: StrokedBeside, remedy: WithinRemedy): string {
  const where = at === undefined ? '' : `, touching down at ${at.x},${at.y}${landed === undefined ? '' : ` inside the scroll view ${rectText(landed)}`}`;
  const went = strokedOver === undefined ? `the swipes were drawn over the screen whole (aimed at no scroll view)${where}` : `the swipes went over the scroll view ${rectText(strokedOver)} only`;
  const one = others.length === 1;
  const some = one ? `${strokedOver === undefined ? 'a' : 'another'} scroll view that scrolls` : `${others.length} ${strokedOver === undefined ? '' : 'other '}scroll views that scroll`;
  const named = others
    .slice(0, BESIDE_NAMED)
    .map((n) => (one ? nodeText(n) : remedy.listed(n)))
    .join(', ');
  const names = others.length > BESIDE_NAMED ? `${named} and ${others.length - BESIDE_NAMED} more` : named;
  const way = one ? `it, scroll_until it again ${remedy.into(others[0].rect)}` : `one of them, scroll_until it again ${remedy.intoOneOf}`;
  return `${went}; the tree shows ${some} ${axis}ly, ${UNTRIED_LEAD}${names}${UNTRIED_END}${way}`;
}

export const UNTRIED_LEAD = 'which the swipes did not go over: ';
export const UNTRIED_END = ' — if the element lies in ';

const BESIDE_NAMED = 3;

function touchedText({ at, on, container }: TouchedOn): string {
  const label = on.label !== null && on.label !== '' ? ` ${labelWords(on)}` : '';
  const id = on.identifier !== null ? ` (id ${on.identifier})` : '';
  return `they touched down at ${at.x},${at.y} on ${on.role}${label}${id} at ${rectText(on.rect)}, drawn over the list ${rectText(container)}, which may have taken them`;
}

function unseenText({ strokes, within, toward }: UnseenStrokes): string {
  const which = strokes === 1 ? 'the last swipe' : `the last ${strokes} swipes`;
  return (
    `after ${which} over the scroll container ${rectText(within)} the tree listed none of its content where a swipe's motion would show ` +
    `(blank space, content with no node, or a node cut at both of the container's edges), so how far ${strokes === 1 ? 'it' : 'they'} moved it is unknown — ` +
    `the element may lie further ${toward}: raise maxSwipes or timeoutMs`
  );
}

const quotedRead = (short: Shortfall): { unread?: Error } =>
  short.of === 'readFailed' || short.of === 'neverRead' ? { unread: short.error } : {};

function shortText(short: Shortfall): string {
  switch (short.of) {
    case 'readFailed':
      return unreadWords(short.error);
    case 'neverRead':
      return `no UI tree read succeeded, and no swipe is drawn blind (it could land on a sheet, alert or cover over the screen) — ${unreadWords(short.error)}`;
    case 'bare':
      return `no swipe is drawn on a bare read — ${bareNote(short.reading)}`;
    case 'clipped': {
      const { judged } = short;
      const { facts } = judged.standing;
      return `element reached the viewport but stayed ${describeClip(facts, judged.under?.topCover)} (last rect ${JSON.stringify(judged.node.rect)})`;
    }
    case 'covered': {
      const { judged } = short;
      return `element reached the viewport but stayed ${underText(short)} (last rect ${JSON.stringify(judged.node.rect)})`;
    }
    case 'unlisted':
      return `element reached the viewport but stayed ${unlistedText(short.finding)} (last rect ${JSON.stringify(short.judged.node.rect)})`;
    case 'carriedUnder':
      return `element reached the screen but ${carriedUnderText(short.under)} (last rect ${JSON.stringify(short.judged.node.rect)}); ${UNTOLD_SCROLL_VIEW_REMEDY}`;
    case 'flushCut':
      return `element reached the viewport but ${flushCutText(short)} (last rect ${JSON.stringify(short.judged.node.rect)}); ${short.why === 'budget' ? 'raise maxSwipes or timeoutMs' : 'check with a screenshot'}`;
    case 'systemBar': {
      const { judged } = short;
      const region = short.band === undefined ? '' : ` — fully: true stops only with none of it under the bar (${centreClear(short)})`;
      return `element reached the viewport but ${systemBarText(short)}${region} (last rect ${JSON.stringify(judged.node.rect)})`;
    }
    case 'sliver': {
      const remedy = touchRemedyText(short.standing, keyboardUnder(short.judged));
      return `element reached the viewport but stayed ${sliverText(short)} (last rect ${JSON.stringify(short.judged.node.rect)}) — a tap refuses it so cut: ${remedy}`;
    }
    case 'absent':
      return `${withMissNote('element never appeared in the tree', short.miss)}${short.unsearched !== undefined ? ` — ${untriedSideText(short.unsearched)}` : ''}${short.unseen !== undefined ? `; ${unseenText(short.unseen)}` : ''}`;
    case 'gone':
      return `element was in the viewport ${whenInFrame(short.inFrameAfter)} but did not stay — it is no longer in the tree (a fling carried it off? a lazy list drops what scrolls away)`;
    case 'left':
      if (short.past !== undefined) {
        return `element was in the tree ${whenInFrame(short.inTreeAfter)}, ${pastText(short.past)}, never in the viewport, and is no longer in the tree (a lazy list drops what scrolls away) — ${revealText(short.past.side)}`;
      }
      return `element was in the tree ${whenInFrame(short.inTreeAfter)} (off the viewport, or under the soft keyboard), never in the viewport, and is no longer in the tree — a swipe carried it out (a fling?) and a lazy list drops what scrolls away`;
    case 'offFrame': {
      const offFrame = short.outside !== undefined ? outsideScrollViewText(short.outside) : `the ${frameWords(short.viewport, short.cover)}${short.eitherWayUp ? ' either way up' : ''}`;
      const rect = `(last rect ${JSON.stringify(short.rect)})`;
      const past = short.past !== undefined ? ` — it lay ${pastText(short.past, short.outside)}: ${revealText(short.past.side)}` : '';
      return short.inFrameAfter !== undefined
        ? `element was in the viewport ${whenInFrame(short.inFrameAfter)} but did not stay (a fling?) — in tree, ${short.outside !== undefined ? '' : 'off '}${offFrame} at the last read ${rect}${past}`
        : short.outside !== undefined
          ? `element in tree but never drawn: it lies ${offFrame} ${rect}${past}`
          : `element in tree but never intersected ${offFrame} ${rect}${past}`;
    }
  }
}

const pastText = ({ side, clippedOut }: PastSide, scrollView?: UiNode): string => `${pastSideText(side, clippedOut, scrollView)}, past the edge the swipes push it out through`;
