import { everyNode, rectArea, sameRect, SWIPE_DEFAULT_MS, type Point, type Rect, type ScrollAxis, type Stroke, type UiNode } from '../adapters/types.js';
import { containsPoint, rectIntersection } from '../ui-tree/geometry.js';
import { type ListedContent, type NestedScrollView, type ScrollAxes } from '../ui-tree/scroll-clips.js';
import { quoted, type QuotedNode } from '../ui-tree/node-words.js';
import type { PresentedPress } from '../ui-tree/presentation.js';
import { scrolls } from '../ui-tree/scroll-containers.js';
import { isInteractive } from '../ui-tree/selectors.js';
import type { TreeFacts } from './scroll-read.js';
import type { StillNeeds } from './course.js';
import type { KeyboardUp } from './target-text.js';
import { axisOf, EDGE_TOWARD, OTHER_AXIS, shortenStroke, strokeLength, swipeVector, swipeVectorAbove, TOUCH_SLOP, type Direction } from './swipe.js';

/**
 * `scroll_until`'s STROKE PLAN: of one round, which scroll view the stroke goes over, the box it is drawn in, the cover
 * it keeps clear of, the points the driver sends — and what lies at its touch-down — decided in one place. The round
 * asks the plan once a round and the driver sends the points the plan made — the points the touch-down question was
 * asked at ARE the points sent, by construction, not by two calls of one pure function that had to be kept in step.
 *
 * The interface, which is also the test surface (tests/interact/stroke-plan.test.ts):
 * - `startStrokes()` — the plan's memory before any read; `seeRead(memory, read)` — what one read that read leaves
 *   for the strokes after it: the keyboard its strokes stay above, and, when it found the target, the target's
 *   scroll views with what that read draws over each — on a tree that tells none, the region the target's motion
 *   showed, as the round's motion ledger tells it (`SeenRead.region`, interact/motion-ledger.ts#regionOf). One call a
 *   read that read; the round holds the memory and reads none of it.
 * - `planStroke(memory, ask)` — the stroke toward the target this round would draw (`toward` and `reach` are the
 *   round's course, `round`'s to decide; `screenBox` the motion ledger's), over this round's gesture box, with this
 *   round's facts or none, answered ONCE (`StrokePlan`): send the `PlannedStroke` (its points among it), hold it for
 *   the presented surface its touch-down lies on (`PresentedTouchDown`, asked of the scene at the points as sent:
 *   ui-tree/standing.ts#Scene.presentedAt), or refuse it (`StrokeRefusal`) — or, with no gesture box, none to draw
 *   (`noBox`); only a stroke to be sent has points — with ONE memory to keep whatever the round does with the stroke (held for a presented screen's confirming
 *   read, held back at a bound, refused, or sent).
 * - `planProbe(memory, ask)` — the `fully: true` flush check's probe (flush-check.ts), answered once (`ProbePlan`):
 *   sent over the first of the given scroll views with room, never the screen box — or refused, when every one scrolls
 *   only across it or none has room.
 * - `strokeSent(memory)` — the plan's stroke (or probe) was sent: the scroll view it chose becomes the one the last
 *   stroke went over (for `touchedOn`). The one thing the round adds to a plan's memory, and only on sending: a plan
 *   held for a confirming read keeps the candidates it judged, never the scroll view it would have gone over.
 * - `touchedOn(memory, facts, drawn)` — the node drawn over the container the last stroke sent went over that its
 *   touch-down hit (ui-tree/draw-order.ts#DrawOrder.drawnOverAt), for the fast fail's sentence.
 *
 * Presentation is asked through its interface — `Scene.presentedAt` and the draw order's `drawnOver` / `drawnOverAt` —
 * whose facts ui-tree/presentation.ts owns (one adapter per tree source); the plan reads no mark, no shape and no
 * window of its own.
 *
 * WHICH SCROLL VIEW, and the axis. The candidates are the target's scroll views, nearest first
 * (ui-tree/scroll-clips.ts#Clips.scrollViewsOf), once a read has found it; before that the screen's main scroll view
 * (interact/scroll-read.ts#TreeFacts.mainScroller: Android's largest clipping one; WDA's drawn largest that lists
 * content, else its drawn largest of bare rows along the stroke, and that no presented screen covers; none, the screen
 * box, under a typed layer drawn over the screen or listed alone, where every scroll view is hidden, neither lists
 * content nor runs on along the stroke, or lies under a presented screen, on Android where nothing clips, and on idb) —
 * or the scroll view the caller NAMED in its place (`scroll_until`'s `within`, D78: `nameScrollView`, resolved by
 * interact/within.ts; a row of a sibling list the main scroll view does not hold is reached only so, ADR 0010's D78
 * amendment) — then the scroll views nested in it, largest first, text inputs left out (`candidatesOf`, D59b: the axis
 * rule below takes a nested one only when the main one scrolls across the stroke — a carousel in a vertical page,
 * stroked `right` for a card not laid out yet, is stroked inside, not across the page's centre row, ADR 0010's D59b
 * amendment); none (the screen box) when the target was found in none. Once a read has found the target the named
 * scroll view counts no more. Each is remembered with its AXIS and its nested scroll views' (`ScrollView.axes`, asked
 * of the read's tree: ui-tree/scroll-clips.ts#Clips.axesOf, per source ui-tree/scroll-containers.ts#scrollAxis —
 * Android's class, WDA's `Table`, else on WDA the content's extent past the frame; unknown for a Compose lazy list, a
 * RecyclerView and on idb, which lists no scroll view). The stroke box (`strokeRoom`) takes the first with room for the
 * stroke as drawn (`toward`) above the keyboard and what is drawn over it, among those that scroll ALONG the stroke or
 * whose axis the tree cannot tell — a card of a horizontal carousel nested in a vertical page, scrolled for `down`, is
 * stroked over the page, not vertically inside the carousel; and inside the one taken, the stroke's path keeps off
 * every nested scroll view that scrolls only ACROSS it (`clearLane`: the page's content-down touch-down on a carousel
 * is moved to the longest stretch of the page clear of it — at a cost: the stroke is the stretch's 60 %, not the
 * page's, 312 pt of travel for 416 on the note's geometry, so more rounds against the swipe and time budget). Inside one
 * whose axis the tree does not tell the line also keeps off a node that takes a click and would hold both its ends, as
 * over the screen box (`pressLane`, ADR 0010's D91 amendment). The
 * fallbacks, stated: no candidate along the stroke with room — before a read has found the target, the nearest with
 * room, whatever its axis (D59b); one told to scroll only across the stroke, the target read or not, is NO stroke
 * (`StrokeRefusal`'s `across`, the round stops before any swipe): a
 * card of a carousel no vertical list holds, scrolled for `down` — mp-native's Account Detail as captured, the lab's
 * dialog-carousel-cut — is not stroked vertically inside the carousel, where each stroke moved nothing and, measured on
 * the lab, lifted off on the card and pressed it
 * (docs/bugs/2026-12-03-lab-android-scroll-until-vertical-stroke-across-a-carousel-presses-its-card.md; ADR 0010's
 * amendment "No stroke toward a read target over a scroll view told across it"); no stretch clear of a cross-axis
 * scroll view with room, or none the cut for what is drawn over it leaves room in — the stroke over it (`roomAmong`);
 * the probe (`planProbe`) never goes over a scroll view that scrolls only across it (none sent, rather than a probe
 * that moves nothing and is read as checked; a chain of such scroll views alone is refused for its own reason,
 * `probeAcrossOnly`, `flush.why: 'axis'`). Why: a gesture belongs to the view the finger first touches, and a carousel
 * touched down on by a vertical drag hands the outer list part of it at most (~51 pt a stroke on iOS, inferred; the
 * stroke keeps off it, so still unmeasured) —
 * docs/bugs/2026-10-16-lab-ios-wda-scroll-until-strokes-beside-the-targets-scroll-view.md, its residual. The lab's
 * `carousel-in-list`: on Android the carousel is a `HorizontalScrollView`, its axis known from its class, and the
 * page's strokes for B (below) and U (above) keep off it — over the stretch below it (B's `540 1899 → 935`, U's the
 * reverse), where U's content-up stroke over the whole page touched down on it on an earlier replay (y 444, inside
 * `66,380 948x234` — inferred from its touch-down at the page's 0.2, not recorded); C, the card past the carousel's
 * right clip, which uiautomator dumps as a strip at the screen's edge, is judged by the carousel's drawn frame —
 * nothing of it drawn — and stroked for inside the carousel, along its axis (lab note LE1,
 * docs/bugs/2026-10-16-lab-android-uiautomator-bounds-past-the-scroll-container-read-as-drawn.md). Captured on iOS
 * (tests/fixtures/wda-capture-lab-carousel-in-list.json): under WDA the stroke for C (`right`) goes INSIDE the carousel
 * (24,138 354x85), along its axis — the full stroke `307 181 → 95 181`, the first one cut by the carry model to `307
 * 181 → 181 181` (UNMEASURED_CARRY). ADR 0010 (docs/adr/0010-pixel-assert-keyboard-first.md) records both stroke rules:
 * the candidates — the target's own scroll views, nearest first — and their axis.
 *
 * A THIRD DIALECT, MOTION: idb's flat list tells no scroll view at all (ui-tree/scroll-clips.ts#ScrollViewsOf, untold),
 * so its strokes went over the screen box, and a content-up stroke touched down at the screen's 0.2 — on
 * `tabbar-floating`, y 175, in the 200-pt header above the list: it moved nothing (lab note LV3). There the scroll
 * view is what the reads SHOW: once two reads see the target carried, the nodes carried with it by the same delta were
 * seen moving through a part of the screen below the status band (interact/motion-ledger.ts, which owns it and tells
 * the plan, `SeenRead.region`: two at least, cut at what held still — chrome), and that region is the target's one
 * scroll view — its axis the motion's, nothing drawn over it, nothing nested — judged as any other (room, 60 %, the keyboard
 * line) for a stroke that carries content back the other way from how it was first seen moving
 * (interact/motion-ledger.ts#overRegion, which the round passes as `StrokeAsk.screenBox`); one moving it that way keeps
 * the screen box, the stroke that made the region.
 * Before a read sees the target move — the scroll's first stroke — the screen box; but a SIDEWAYS stroke for a
 * target a read listed goes over the target's own row (`rowOf`: any horizontal scroller holding the target spans its
 * row), and so does one the region does not take (`screenBox`). Only where the tree tells no scroll view: Android
 * and WDA list ancestry and plan as above, untouched. Cost: no device call; one walk of the listed nodes a read under
 * idb. And the stop: a target in the band short of where a stroke over the
 * region touches down, or carried past the region toward a node that held still (under a header idb lists it
 * beneath), is no stop (interact/motion-ledger.ts#heldBack, asked by the round) — the strokes go on over the
 * region, turned toward it at the far edge. Residuals (docs/adr/0010-pixel-assert-keyboard-first.md, residual 6): the
 * first stroke; a target not in the tree (no anchor); rows idb lists past the clip widen the region over what clips
 * them; a region narrower than the list (few rows listed) gives shorter strokes.
 *
 * THE FEELER, a kind of stroke (`StrokeKind`, `FEELER`): the round asks for a kind with every stroke (`StrokeAsk.kind`),
 * and the plan makes a feeler from the same touch-down as the full stroke, its travel capped and its time given
 * (`PlannedStroke.durationMs`, which the driver sends instead of the adapter's own), so a sheet the tree does not list
 * springs back (docs/adr/0018-a-later-stacked-screen-layer-covers-the-screen-beneath.md, "idb's presented layer",
 * Decision 3, with the measurement). When to ask for one is the round's (scroll-rounds.ts#CallEvidence, `unfelt`);
 * how long and how slow a feeler is, the plan's. A PACED stroke (`PACED`) the same way: a full stroke on idb's flat
 * list, given the time its travel takes at 349 pt/s (ADR 0018, "idb's presented layer", Decision 4; D20).
 *
 * Pure: no adapter, no clock, no I/O.
 */

/** A scroll view a stroke may go over, as one value (they move together): its rect, the rects drawn over it at the read that chose it — the stroke box's cut (`strokeRoom`) — and its axes. A later read that still holds a scroll view of that rect gives its own; one that does not (the list moved — measured on Account Detail, 0,825 → 0,401) keeps these, so a remembered scroll view is not stroked as if nothing were over it. */
interface ScrollView {
  rect: Rect;
  over: readonly Rect[];
  /** Its axis and its nested scroll views' (ui-tree/scroll-clips.ts#Clips.axesOf), at the read that chose it — kept and refreshed as `over` is: a later read that lost the rect keeps these. Undefined when no read held it. */
  axes: ScrollAxes | undefined;
  /** Its axis is not the tree's (`untoldView`): idb's region, the axis the strokes' motion showed, or a target's row. */
  untold?: true;
}

declare const opaque: unique symbol;

/** What the plan remembers between reads — opaque: only this module reads it (the fields are `Memory`'s). */
export interface StrokeMemory {
  readonly [opaque]: 'stroke-plan';
}

interface Memory {
  /**
   * The target's scroll views (`Clips.scrollViewsOf`, or on a tree that tells none the region its motion showed,
   * `SeenRead.region`), nearest first, each with what is drawn over it, at the last read that found the target —
   * refreshed by every plan with that round's read (`planStroke`: the latest cut, not the oldest, is the one a read
   * that has lost a rect falls back to); undefined until a read finds the target. Kept across reads that do not find
   * it.
   */
  readonly target: readonly ScrollView[] | undefined;
  /**
   * The scroll view the caller named (`scroll_until`'s `within`, D78; interact/within.ts#resolveWithin), with what is
   * drawn over it and its axes — the candidate in place of the screen's main scroll view until a read finds the target
   * (`candidatesOf`), refreshed by every plan with that round's read, as `target` is; kept by a read that lost its rect.
   * Undefined when none was named.
   */
  readonly named: ScrollView | undefined;
  /**
   * The target's row on a tree that tells no scroll view of it (idb's), at the last read that found it (`seeRead`): the
   * box of a sideways stroke no scroll view (nor the region its motion showed) has room for — any horizontal scroller
   * holding the target spans its row (`rowOf`). Undefined until such a read; kept across reads that do not find the
   * target, as `target` is.
   */
  readonly row: TargetRow | undefined;
  /** The candidates the last plan judged its stroke's scroll view from, for the stroke of a round whose tree did not read — judged again with that round's gesture box, cut by the rects they carry. */
  readonly last: readonly ScrollView[];
  /** The keyboard the last read that READ stroked above (scroll-read.ts#ReadJudgement.strokeKeyboard: its line, scroll-read.ts#strokeLine, with its remedy), for the stroke of a round whose tree did not read and for `noRoom`'s keyboard. */
  readonly keyboard: KeyboardUp | undefined;
  /** The scroll view the last stroke SENT went over, a probe's included — undefined when it went over the gesture box whole — for `touchedOn`. */
  readonly strokedOver: Rect | undefined;
  /**
   * The scroll view the last plan chose (undefined: the gesture box whole, no gesture box, or a refused stroke), which
   * `strokeSent` makes `strokedOver`.
   */
  readonly chosen: Rect | undefined;
  /**
   * Where the last plan's stroke touches down (undefined: no gesture box, or a refused stroke), which `strokeSent`
   * adds to `touchDowns`.
   */
  readonly chosenAt: Point | undefined;
  /** Where every stroke SENT this call touched down, in order, a probe's included — for `strokedBeside` (D76). */
  readonly touchDowns: readonly Point[];
  /** The candidates along the stroke (or of unknown axis) the last plan judged WITHOUT room before its fallback took one across it (`StrokeRoom.roomless`) — for `strokedAcross`'s `noRoom`; empty when it took none across. */
  readonly roomless: readonly Rect[];
  /**
   * The nodes of the last read that READ that take a click, each with its takers (`clickablesOf`), for the stroke over
   * the gesture box whole or inside a scroll view of untold axis (`pressLane`) of a round whose tree did not read; empty before any read. The read's own
   * nodes: only the one a refusal names is quoted.
   */
  readonly clickable: readonly Clickable[];
  /** The node the last stroke SENT lay on inside a scroll view of untold axis, no lane clear of it (`UntoldPress`); undefined for any other stroke. */
  readonly strokedPress: UntoldPress | undefined;
  /** The same of the last plan's stroke, which `strokeSent` makes `strokedPress`. */
  readonly chosenPress: UntoldPress | undefined;
  /** The carry model's measure (`carried`): the most a stroke of this scroll over the scroll view `strokedOver` (undefined: the gesture box whole) carried its target per point of finger travel; undefined until one did (UNMEASURED_CARRY stands in, `carryOver`). */
  readonly carry: { readonly strokedOver: Rect | undefined; readonly perPoint: number } | undefined;
}

/** A target's row: the horizontal strip of the screen it lies in, from its top `y`, `height` tall (`Memory.row`). */
interface TargetRow {
  readonly y: number;
  readonly height: number;
}

/**
 * A scroll view the tree does not tell, as a stroke box: nothing listed over it, nothing nested in it, its axis
 * `axis`. Shaped as a `ScrollView` because that is what `strokeRoom` judges — idb's region and a target's row alike.
 */
const untoldView = (rect: Rect, axis: ScrollAxis): ScrollView => ({ rect: { ...rect }, over: [], axes: { axis, nested: [] }, untold: true });

const open = (m: StrokeMemory): Memory => m as unknown as Memory;
const close = (m: Memory): StrokeMemory => m as unknown as StrokeMemory;

export function startStrokes(): StrokeMemory {
  return close({ target: undefined, named: undefined, row: undefined, last: [], keyboard: undefined, strokedOver: undefined, chosen: undefined, chosenAt: undefined, touchDowns: [], roomless: [], clickable: [], strokedPress: undefined, chosenPress: undefined, carry: undefined });
}

/**
 * The memory with the scroll view of rect `rect` NAMED (`scroll_until`'s `within`, D78, resolved on `facts`' tree by
 * interact/within.ts#resolveWithin): until a read finds the target the strokes go over it — then over the scroll views
 * nested in it, as over the main scroll view's (`candidatesOf`) — never over the screen's main scroll view. Once a read
 * has found the target its own scroll views are the candidates, and the named one counts no more.
 */
export function nameScrollView(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene'>, rect: Rect): StrokeMemory {
  return close({ ...open(memory), named: scrollViewOn(facts, { ...rect }) });
}

/** One read that read, as the plan keeps it (`seeRead`): its facts, the keyboard its strokes stay above (scroll-read.ts#ReadJudgement.strokeKeyboard), the target's node when it judged one, and the region the target's motion showed, read only on a tree that tells no scroll view of it (`ScrollRegion`). */
export interface SeenRead {
  readonly facts: Pick<TreeFacts, 'scene'>;
  readonly keyboard: KeyboardUp | undefined;
  readonly target: UiNode | undefined;
  readonly region?: ScrollRegion;
}

/** The region the target's motion showed on a tree that tells no scroll view of it — where on the screen its carried content was seen moving, and the axis it moved on (interact/motion-ledger.ts#regionOf, motion-shown.ts#MotionShown): its one scroll view, as far as the strokes know. */
export interface ScrollRegion {
  readonly rect: Rect;
  readonly axis: ScrollAxis;
}

/**
 * What a read that read leaves for the strokes after it: its keyboard, and — when it found the target — every
 * scroll view of the target (ui-tree/scroll-clips.ts#Clips.scrollViewsOf, each dialect's own) with what this read
 * draws over each. Their room is judged by each plan, for the stroke as drawn — `toward`, which a fling past the
 * target or a dropped target turns against the caller's direction — and with that round's cover (judged for the
 * caller's direction alone, a strip whose lower half a bar covers has no room going down, and the turned content-up
 * stroke would go over the screen box, touching down off the strip that has room going up). None with room is the
 * screen box: the last read's scroll view is not kept — it is stale, and may be another list — nor is the screen's
 * main scroll view taken: one with room that is not one of the target's ancestors is a list that cannot hold the
 * target.
 *
 * On a tree that tells no scroll view of the target (idb's), its one scroll view is the region its motion showed
 * (`region`, the round's motion ledger's: interact/motion-ledger.ts#regionOf): none until two reads saw the target
 * carried — the screen box.
 */
export function seeRead(memory: StrokeMemory, { facts, keyboard, target, region }: SeenRead): StrokeMemory {
  const m = open(memory);
  // A read that found no target keeps the target's scroll views of the last read that did.
  if (target === undefined) return close({ ...m, keyboard });
  const views = facts.scene.clips.scrollViewsOf(target);
  if (views.told) return close({ ...m, keyboard, target: views.views.map((v) => scrollViewOn(facts, { ...v.rect })) });
  // Nothing is listed over it (idb lists no draw order over a scroll view), and nothing nested in it.
  const row = { y: target.rect.y, height: target.rect.height };
  return close({ ...m, keyboard, row, target: region === undefined ? [] : [untoldView(region.rect, region.axis)] });
}

/** What a round asks of the plan for its stroke toward the target. */
export interface StrokeAsk {
  /** Where the content lies for this stroke — the round's course (course.ts#nextStroke). */
  readonly toward: Direction;
  /** Its reach, 1 until the first turn, halved by each (swipe.ts#shortenStroke). */
  readonly reach: number;
  /** This round's gesture box (scroll-rounds.ts#RoundSeen.screen's `oriented`); undefined when it has none — no stroke (`StrokePlan`'s `noBox`). */
  readonly gesture: Rect | undefined;
  /** This round's read, when its tree read: the facts, and the judged target's node — the presented question is asked on its behalf, or, undefined, on behalf of none. */
  readonly read: { readonly facts: Pick<TreeFacts, 'tree' | 'scene' | 'mainScroller'>; readonly target: UiNode | undefined } | undefined;
  /** What the target still needs of this stroke, when the round knows (course.ts#stillNeeds) — the carry model's to apply (`carried`). */
  readonly still?: StillNeeds;
  /**
   * Over the gesture box whole, whatever the scroll views: on a tree that tells none, a stroke moving the content the
   * way the motion was first seen moving it — the stroke that made the region keeps the screen box
   * (interact/motion-ledger.ts#overRegion, false). Absent: the scroll views as judged.
   */
  readonly screenBox?: true;
  /** The kind of stroke the round asks for (`StrokeKind`). */
  readonly kind: StrokeKind;
  /**
   * The gesture box less the system and gesture bands (ui-tree/geometry.ts#clearForStrokes): where `pressLane` may
   * move a stroke's line. Absent: the gesture box whole.
   */
  readonly usable?: Rect;
  /**
   * The gesture band's top line on the gesture box (ui-tree/geometry.ts#gestureLine: iOS's home indicator zone), when
   * it cuts the box: no stroke touches down at or below it (`aboveGestureLine`).
   */
  readonly gestureTop?: number;
  /**
   * This round's read found the whole tree as it was before the last stroke, and no stroke of the call has changed it:
   * a stroke that lay on one node inside a scroll view of untold axis is then not repeated (`ClickableUnder.unmoved`).
   */
  readonly unmoved?: boolean;
}

/**
 * The line a stroke is drawn above: the higher of the keyboard's top and the gesture band's top line
 * (`StrokeAsk.gestureTop`), either when only one is told; undefined with neither. The keyboard's rule
 * (`strokeRoom`, `rowOf`, swipe.ts#swipeVectorAbove), so a box, its room, the target's row and the touch-down are
 * judged above the line.
 */
const coverLine = (keyboardTop: number | undefined, gestureTop: number | undefined): number | undefined =>
  keyboardTop === undefined ? gestureTop : gestureTop === undefined ? keyboardTop : Math.min(keyboardTop, gestureTop);

/**
 * A plan's touch-down, where it has one: the stroke it sends, or the one it holds back for a presented surface.
 */
const touchDownOf = (plan: StrokePlan | ProbePlan): Point | undefined => (plan.of === 'send' ? plan.stroke.points.from : plan.of === 'hold' ? plan.presented.touchDown : undefined);

/**
 * The plan `plan(undefined)` — drawn above the keyboard alone — unless its touch-down lies at or below the gesture
 * band's top line `gestureTop` (iOS's home indicator zone, where a finger's drag that starts goes home or switches apps): then
 * `plan(gestureTop)`, drawn above that line as above a keyboard (`coverLine`) — the same scroll view above it, or, when
 * it has no room there, a refusal: `zone` for a target's scroll view, `noRoom` for a named one, the probe's `room`;
 * with neither, another scroll view or the screen box. Only then: the zone covers nothing of
 * the app, so a stroke touching down clear of it — the screen box's 0.8 at y 712 on the 402x874 — is drawn as it was;
 * a cover line on every stroke would shorten them all (712 → 684) for no drag the system takes.
 */
function aboveGestureLine<Plan extends StrokePlan | ProbePlan>(gestureTop: number | undefined, plan: (line: number | undefined) => Plan): Plan {
  const plain = plan(undefined);
  const at = touchDownOf(plain);
  return gestureTop === undefined || at === undefined || at.y < gestureTop ? plain : plan(gestureTop);
}

/**
 * The kinds of stroke a round may ask for. A `full` stroke: the plan's reach over its box (a probe's travel capped by
 * the probe), at the adapter's own speed.
 * A `paced` stroke: a full stroke on a tree whose source lists only the top layer (idb's flat list,
 * ui-tree/dialect.ts#TreeDialect.topLayerOnly), sent over its travel at `PACED`'s speed — the idb counterpart of Android's
 * `dragSpeed`, set on the stroke and not on the adapter, which WDA's trees share (`PACED`).
 * A `feeler`: the same touch-down, its travel capped and sent slowly (`FEELER`), so a swipe-dismissable sheet the tree
 * does not list springs back where a list still moves — when the round asks for one is scroll-rounds.ts#CallEvidence's
 * `unfelt`. Measured on the lab's large sheet (sheet-background, iPhone 17
 * simulator, iOS 27.0, 2026-10-22; three tries of two strokes each from (201,175), finger moving down): it springs
 * back from 120–350 pt in 600–900 ms and from 120–300 pt in 300 ms, and is DISMISSED by 400 pt in 900 ms, by 200 pt
 * in 150 ms and by the full stroke, 524 pt in 300 ms. So a feeler is 160 pt in 600 ms — under half the distance that
 * held and a fifth of the speed that dismissed (ADR 0018, "idb's presented layer", its 2026-10-22 feeler).
 */
export type StrokeKind = 'full' | 'paced' | 'feeler';

/** A feeler's cap on its finger travel (pt) and the time it is sent over (ms) — `StrokeKind`'s measurement. */
export const FEELER = { maxTravel: 160, durationMs: 600 } as const;

/**
 * A paced stroke's speed (pt/s) and the least time it is sent over (ms) — `StrokeKind`'s `paced`: its time is
 * `max(minDurationMs, ceil(travel / ptPerS × 1000))`, 524 pt → 1502 ms. Measured on the lab's 45-row form-picker sheet
 * (a SwiftUI List, rows 52 pt; iPhone 17 simulator, iOS 27.0, 2026-10-31; one stroke from (201,699), finger moving up,
 * screenshots 0.4 s and 2.4 s after it, three runs each): the full stroke, 524 pt in 300 ms, carried the list ~20 rows
 * (~1 040 pt, still moving at 0.4 s) — past every row the read before it listed, so idb's flat tree kept no anchor and
 * screen-identity.ts#screenChangedUnder called it a changed screen: D0's `scroll_until` for country GB failed so in all 5
 * repeats under idb (under WDA it passed in 2 strokes). 524 pt in 1.5 s carried it ~11 rows (~570 pt, the stroke and a
 * little) and kept two rows of the read before; the feeler, 160 pt in 600 ms, ~3 rows. So 524 pt / 1.5 s ≈ 349 pt/s,
 * and a shorter stroke is never sent quicker than the 300 ms the adapter's own default gave it
 * (adapters/types.ts#SWIPE_DEFAULT_MS).
 * Unmeasured: strokes between 300 ms and 1.5 s (a quicker pace may keep the overlap too); idb on a UIKit table or a
 * sheet-long list; whether a 1.5 s stroke can register as a tap or a selection on a row. A feeler keeps its own time
 * (`FEELER`): its 160 pt / 600 ms is slower still, and its question is a sheet's dismissal (ADR 0018), not a fling.
 */
export const PACED = { ptPerS: 349, minDurationMs: SWIPE_DEFAULT_MS } as const;

/** The time a paced stroke of `travel` pt is sent over (`PACED`). */
const pacedMs = (travel: number): number => Math.max(PACED.minDurationMs, Math.ceil((travel / PACED.ptPerS) * 1000));

/**
 * A stroke as planned, the driver's to send as `points` over `durationMs` — the two fields production reads. The others
 * are the plan's ACCOUNT of those points, read by no production code and in no reply: what tests pin of a decision
 * (tests/helpers/rounds.ts#decided) and what a reader of a step sees when debugging it. Toward `toward` (where the
 * content lies), its reach scaled by `reach`, over `box` — the scroll view met with the gesture box, above the keyboard
 * and what is drawn over the scroll view, or the gesture box whole, either narrowed to `pressLane`'s lane — kept clear of a cover whose top edge is
 * `coverTop`, its finger travel capped at `maxTravel` (a probe's, a feeler's). Always with its `box` and `points`: a
 * round with no gesture box plans none (`StrokePlan`'s `noBox`).
 */
export interface PlannedStroke {
  toward: Direction;
  reach: number;
  coverTop?: number;
  box: Rect;
  maxTravel?: number;
  points: Stroke;
  /** The kind asked for (`StrokeKind`). */
  kind: StrokeKind;
  /** The time the driver sends `points` over, a feeler's (`FEELER`) or a paced stroke's (`PACED`) — the one field besides `points` production reads; absent, the adapter's own. */
  durationMs?: number;
}

/**
 * Where a stroke would touch down (`touchDown`, the driver's own point) on the surface of a presented screen, with
 * that surface as a sentence quotes it — its reach and the marked layer it is the element of
 * (ui-tree/presentation.ts#PresentedPress).
 */
export interface PresentedTouchDown extends PresentedPress {
  readonly touchDown: Point;
}

/**
 * The plan's ANSWER to the one question every send site asks of a stroke — may it be sent? — given once
 * (`planStroke`), so no site checks a field of its own:
 * - `send`: the `stroke`, to be sent as planned — its `box` and `points` always with it.
 * - `noBox`: the round had no gesture box (`StrokeAsk.gesture`, absent when swipe.ts#screenBox threw), so there is no
 *   box to draw a stroke in and no points to send: the round hands the driver the step that throws why
 *   (scroll-rounds.ts#RoundStep's `noBox`), a send site that can stop instead stops. Not a refusal: the plan judged
 *   nothing of the stroke — the device gave it nowhere to draw one — and no stop of the round's says it.
 * - `hold`: its touch-down lies on a surface of a presented screen (`presented`, `Scene.presentedAt`, asked only when
 *   this round read): the round holds for a confirming read and stops `presented`, or quotes it at a bound — the stroke
 *   is not sent.
 * - `refuse`: the stroke is NOT to be sent, and the round stops saying why (`refused`, `StrokeRefusal`).
 * Only a stroke to be sent carries points (`StrokeToSend`): a held or refused one, or none to draw, has none. With
 * every answer, the `memory` to keep whatever becomes of the stroke — held for a confirming read, held back at a bound,
 * refused, or sent (then through `strokeSent`).
 */
export type StrokePlan =
  | StrokeToSend
  | ({ readonly memory: StrokeMemory } & (
      | { readonly of: 'noBox' }
      | { readonly of: 'hold'; readonly presented: PresentedTouchDown }
      | { readonly of: 'refuse'; readonly refused: StrokeRefusal }
    ));

/**
 * The answer `send`, the same from `planStroke` (`StrokePlan`) and `planProbe` (`ProbePlan`): the `stroke` to send as
 * planned, and the `memory` that `strokeSent` turns into the last stroke's once it is sent.
 */
export interface StrokeToSend {
  readonly of: 'send';
  readonly stroke: PlannedStroke;
  readonly memory: StrokeMemory;
}

/**
 * Why the plan refuses a stroke (`StrokePlan`'s `refuse`), with the facts the round's stop says:
 * - `noRoom` (D80): the scroll view the caller named (`within`) — and every one nested in it — leaves no room for this
 *   stroke, before a read has found the target (`NamedNoRoom`): scroll-rounds.ts stops `within`, this its refusal,
 *   since the fallback, the gesture box whole, may touch down on another scroll view than the one named. Never with
 *   none named, the target found, a stroke over the screen box (`StrokeAsk.screenBox`), or no gesture box.
 * - `across`: no candidate along the stroke (or of unknown axis) had room, and the one the fallback would have taken
 *   scrolls only ACROSS it (`acrossOnly`, its axis told; `AcrossOnly`) — the stroke is not drawn, and the round stops
 *   before sending it (scroll-rounds.ts, its `across` stop). A drag across a scroll view moves nothing of it and lifts
 *   off on what it touched down on: on the lab's dialog-carousel-cut each vertical stroke inside the carousel pressed
 *   the card C, with C read
 *   (docs/bugs/2026-12-03-lab-android-scroll-until-vertical-stroke-across-a-carousel-presses-its-card.md)
 *   and with no target read at all (ADR 0010's D89 amendment, path 1). So before a read has found the target as after
 *   (`AcrossOnly.unfound` says which); never over a scroll view whose axis the strokes' motion showed, not the tree
 *   (`ScrollView.untold`: idb's region).
 * - `clickable`: the stroke goes over the gesture box whole, and every line across the box that keeps it off a node
 *   taking a click that it would press — both its ends in the node, its touch-down on nothing inside that takes the
 *   drag first — is too thin or none, or the box is landscape, where no lane is searched (`pressLane`,
 *   `ClickableUnder`): on Android such a stroke presses that node (the lab's card-tall, ADR 0010's D89 amendment,
 *   path 2). Asked after the presented hold: a touch-down on a presented screen is held first, as before. Or
 *   (`unmoved`, ADR 0010's D91 amendment) the stroke goes inside a scroll view whose axis the tree does not tell, on
 *   one such node with no lane clear of it, and the last one did so and moved nothing (`StrokeAsk.unmoved`).
 * - `zone` (A201): a read has found the target, and the stroke drawn without iOS's gesture band's line touched down in
 *   the home indicator zone inside one of the target's scroll views, which has no room above the line (`InZone`):
 *   another box would move other content. Asked first, before `across`.
 * `noRoom` and `across` exclude each other (`noRoom` only before a read has found the target, with the named scroll
 * view's room, which `across` needs); either wins over a presented touch-down — no stroke would be sent either way.
 */
export type StrokeRefusal =
  | ({ readonly of: 'noRoom' } & NamedNoRoom)
  | ({ readonly of: 'across' } & AcrossOnly)
  | ({ readonly of: 'clickable' } & ClickableUnder)
  | ({ readonly of: 'zone' } & InZone);

/**
 * The target's scroll view a stroke would have touched down in iOS's home indicator zone in (`StrokeRefusal`'s
 * `zone`, A201): `rect`, the scroll view the plan drew in without the gesture band's line, its touch-down at or below
 * `line`, the line's y, where none of it had room left for a stroke `toward`. Refused rather than drawn over another
 * box: another of the target's scroll views, or the screen box, moves other content than the target's.
 */
export interface InZone {
  readonly rect: Rect;
  readonly toward: Direction;
  readonly line: number;
}

/**
 * The node a stroke over the gesture box whole would press (`StrokeRefusal`'s `clickable`): `node`, the smallest of
 * those taking a click that it would press (`pressLane`), and the stroke's `toward`. `unsearched`: the box's size,
 * when it is not taller than wide, so no lane clear of the node was looked for, not none found. The box's shape, not
 * how the device is held: a portrait screen whose tree reads sideways (ui-tree/geometry.ts#windowTurnsScreen's known
 * costs) or a square one gives it too. `unmoved`: the last stroke sent, which lay on `node` inside a scroll view of
 * untold axis and moved nothing; `toward` is then that stroke's.
 */
export interface ClickableUnder {
  readonly node: QuotedNode;
  readonly toward: Direction;
  readonly unsearched?: { readonly width: number; readonly height: number };
  readonly unmoved?: UntoldPress;
}

/**
 * A stroke inside a scroll view whose axis the tree does not tell (`StrokeRoom.untold`) that touched down and lifted off
 * on one `node` that takes a click, no lane clear of it: `view`, the scroll view's rect (the nested one's, where the
 * stroke touched down in one: `laneOf`), and the stroke's `toward`. It
 * is drawn all the same, once: a list along it takes the drag, and the click is not fired.
 */
export interface UntoldPress {
  readonly node: QuotedNode;
  readonly view: Rect;
  readonly toward: Direction;
}

/**
 * The scroll view a stroke would have gone across (`StrokeRefusal`'s `across`): its `rect`, the `axis` its tree tells
 * (the other one than the stroke's), the stroke's `toward`, and `roomless`, the candidates along the stroke (or of
 * unknown axis) judged without room first (`StrokeRoom.roomless`) — for the sentence's `along` (`acrossUnstroked`).
 * `unfound`: no read had found the target, so the candidates were the screen's main scroll view (or the one named) and
 * those nested in it, not the target's own.
 */
export interface AcrossOnly {
  readonly rect: Rect;
  readonly axis: ScrollAxis;
  readonly toward: Direction;
  readonly roomless: readonly Rect[];
  readonly unfound?: true;
}

/**
 * Which side of a box `roomAlong` measured: a vertical stroke's `height`, a sideways stroke's `width` — or, for a
 * sideways stroke where a line cutting or touching the box leaves less than TOUCH_SLOP of it above
 * (`sidewaysHeight`), the box's `height above the line`, never without that line.
 */
export type RoomSide = RoomMeasure['side'];

/**
 * A box's room for a stroke, measured once (`roomAlong`): the `side` measured, its length there (`room`), and the
 * `floor` that length must reach to hold a stroke, which follows from the side — MIN_STROKE_BOX along the stroke (a
 * vertical stroke's `height`, a sideways stroke's `width`), TOUCH_SLOP for a sideways stroke's line (`height above
 * the line`); no other pairing is one. `line`: the line the box was measured above — the keyboard's top, or what is
 * drawn over the box — set only when it cuts the side measured: a vertical stroke's height, or a sideways stroke's
 * line (left under TOUCH_SLOP), so always with the height above the line.
 */
export type RoomMeasure<Line extends { readonly lineY: number } = { readonly lineY: number }> = RoomMeasureAs<'line', Line>;

/**
 * `RoomMeasure`'s pairings, written once, with its line under the name `Key` — `line` in the measure, `keyboard` in
 * the refusal that carries it whole (`NamedNoRoom`): optional along the stroke, always there with the height above
 * the line.
 */
type RoomMeasureAs<Key extends string, Line> = { readonly room: number } & (
  | ({ readonly side: 'height' | 'width'; readonly floor: typeof MIN_STROKE_BOX } & { readonly [K in Key]?: Line })
  | ({ readonly side: 'height above the line'; readonly floor: typeof TOUCH_SLOP } & { readonly [K in Key]: Line })
);

/**
 * What a named scroll view had of room when it had none — the facts the plan's refusal (`StrokeRefusal`'s `noRoom`) and
 * the stop's (interact/within.ts#WithinRefusal's `noRoom`, the same refusal handed on whole) share: its `rect`, the
 * stroke's `toward`, and its measure on the gesture box above the keyboard (`RoomMeasure`, from `roomAlong`; a `room`
 * of 0 when none of it lies there), whole — its `line` as `keyboard` (`Memory.keyboard`, its line and its remedy), set
 * when the keyboard is the measure's reason, so always with the height above it. `room` is under `floor`, or at least
 * that and cut under it by what is drawn over the scroll view (the cut `overlayTop`, the function, computes).
 */
export type NamedNoRoom = { readonly rect: Rect; readonly toward: Direction } & RoomMeasureAs<'keyboard', KeyboardUp>;

/**
 * The stroke a round draws next, decided without drawing it — so the bound can ask where the stroke it holds back
 * would have touched down. Over the target's scroll views once a read has placed it in them, else the screen's
 * largest (`candidatesOf`): the stroke touches down on what scrolls, and its length is that scroll view's 60 %,
 * never the screen's — a 1417-px list is not stroked 1332 px. A round whose tree did not read keeps the last plan's
 * candidates and the keyboard line of the last read that DID read rather than stroke through the keyboard it last
 * saw. The scroll view and the box, decided once, for this stroke's `toward` (`strokeRoom`; judged for the stroke
 * drawn over it, not for the caller's direction): the first candidate with room, met with the gesture box above the
 * stroke's cover — the keyboard's, or what is drawn over the scroll view (the floating tab bar) — or the gesture box
 * whole when none has room under the keyboard alone: a stroke toward the target is still worth drawing over the
 * screen. Judged EVERY round, with that round's gesture box and cover, not once at the read that found the target: a
 * strip the IME left no room in at that read is stroked once the IME is gone, the target's nearest scroll view.
 *
 * The answer (`StrokePlan`), once. A refusal first, before any points are made (`StrokeRefusal`): the stroke across a
 * scroll view told across it once a read has found the target, or, before that, none of the named scroll view's room.
 * Then, with no gesture box, none to draw (`noBox`). Then where the stroke would touch down, asked of the scene at the points as planned
 * (ui-tree/standing.ts#Scene.presentedAt): on behalf of `read.target`, a surface of a screen presented over the
 * target's own; with no target, the cover of a layer the tree marks as presented, off that layer's own scroll views —
 * one there holds the stroke. Only the touch-down is asked: it is where the gesture is recognised. Not asked when this
 * round did not read; else the stroke is sent. A plan whose touch-down lies in iOS's home indicator zone is drawn again
 * above the zone's top line, as above a keyboard (`aboveGestureLine`).
 */
export function planStroke(memory: StrokeMemory, ask: StrokeAsk): StrokePlan {
  return aboveGestureLine(ask.gestureTop, (line) => planAbove(memory, ask, line));
}

/** `planStroke`'s plan drawn above the keyboard and, when set, the gesture band's line `gestureTop` (`aboveGestureLine`). */
function planAbove(memory: StrokeMemory, { toward, reach: turnsReach, gesture, read, still, screenBox, kind, usable, gestureTop: askedTop, unmoved }: StrokeAsk, gestureTop: number | undefined): StrokePlan {
  const m = open(memory);
  const candidates = candidatesOf(m, read?.facts, toward);
  const kept = coverLine(m.keyboard?.lineY, gestureTop);
  // On a tree that tells no scroll view, only a stroke carrying content back over where it was seen moving goes over
  // that region; one moving it the way it was first seen moving keeps the screen box (`screenBox`).
  // A sideways stroke there with no room among them (none before its motion is seen) goes over the target's own row.
  const over = [...(screenBox === true ? [] : candidates), ...rowOf(m.row, gesture, toward, kept)];
  const room = strokeRoom(gesture, over, toward, kept, 'any axis');
  // The latest cut read for the target's scroll views is the one a later read that has lost a rect falls back to — not
  // the oldest.
  const planned: Memory = {
    ...m,
    last: candidates,
    ...(read !== undefined && { clickable: clickablesOf(read.facts.tree) }),
    ...(m.target !== undefined && read !== undefined && { target: candidates }),
    ...(m.target === undefined && m.named !== undefined && read !== undefined && { named: candidates[0] }),
  };
  // A refused stroke, or one with no box to be drawn in, chose no scroll view and touches down nowhere.
  const unchosen = (): StrokeMemory => close({ ...planned, chosen: undefined, chosenAt: undefined, chosenPress: undefined, roomless: [] });
  const refuse = (refused: StrokeRefusal): StrokePlan => ({ of: 'refuse', refused, memory: unchosen() });
  // The fallback across a scroll view TOLD across the stroke is no stroke, the target read or not: none drawn, neither
  // inside it nor over the gesture box whole. Told by the tree only: an axis the strokes' motion showed (idb's region,
  // `ScrollView.untold`) keeps the fallback, and so does a scroll view of its very rect inside it that is not told
  // across (`innerAlong`: a ViewPager's page, a vertical RecyclerView, takes the drag).
  // A201: the target's scroll view the plan drew in without the gesture band's line (its touch-down in the zone,
  // `aboveGestureLine`) has no room above the line — refused, not drawn over another box, which moves other content.
  if (gestureTop !== undefined && m.target !== undefined) {
    const plain = strokeRoom(gesture, [...(screenBox === true ? [] : candidates), ...rowOf(m.row, gesture, toward, m.keyboard?.lineY)], toward, m.keyboard?.lineY, 'any axis');
    const lost = plain !== undefined && plain.scrollView !== room?.scrollView && candidates.some((c) => c.rect === plain.scrollView);
    if (lost) return refuse({ of: 'zone', rect: { ...plain.scrollView }, toward, line: gestureTop });
  }
  if (room?.roomless !== undefined && room.untold !== true && !innerAlong(read?.facts, room.scrollView, toward)) {
    return refuse({ of: 'across', rect: { ...room.scrollView }, axis: OTHER_AXIS[axisOf(toward)], toward, roomless: room.roomless, ...(m.target === undefined && { unfound: true as const }) });
  }
  // D80: no room in the named scroll view nor any nested in it — the gesture box whole is no stroke of the one named.
  if (room === undefined && gesture !== undefined && screenBox !== true && m.target === undefined && m.named !== undefined) {
    return refuse({ of: 'noRoom', ...roomOfNamed(m.named.rect, gestureTop === undefined ? gesture : { ...gesture, height: gestureTop - gesture.y }, toward, m.keyboard) });
  }
  const box = room?.box ?? gesture;
  // No gesture box (and so no room, which is judged on it): nothing to draw a stroke in.
  if (box === undefined) return { of: 'noBox', memory: unchosen() };
  const coverTop = room === undefined ? kept : room.coverTop;
  const reach = carryReach(carryOver(m.carry, room?.scrollView), still, strokeLength(fullStroke(box, toward, coverTop)), turnsReach);
  const feeler = kind === 'feeler' ? FEELER : undefined;
  const drawn = (over: Rect): Stroke => scrollStroke({ toward, reach, ...(coverTop !== undefined && { coverTop }), box: over, ...(feeler !== undefined && { maxTravel: feeler.maxTravel }) });
  // Over the gesture box whole, or inside a scroll view whose axis the tree does not tell, the stroke's line keeps off a
  // node taking a click that it would press; a scroll view told along the stroke takes the drag.
  const lane = laneOf(room, { box, screen: gesture ?? box, usable: usable ?? box, drawn, toward, clickable: planned.clickable, coverTop, gestureTop: askedTop });
  const points = lane.points;
  const remembered = close({ ...planned, chosen: room === undefined ? undefined : { ...room.scrollView }, chosenAt: { ...points.from }, chosenPress: untoldPress(lane, toward), roomless: room?.roomless ?? [] });
  const press = read?.facts.scene.presentedAt(points.from, read.target);
  if (press !== undefined) return { of: 'hold', presented: { ...press, touchDown: points.from }, memory: remembered };
  // Inside a scroll view with no lane the first such stroke is sent (`UntoldPress`), and one that moved nothing is not
  // repeated.
  const again = room !== undefined && unmoved === true ? m.strokedPress : undefined;
  if (lane.pressed !== undefined && (room === undefined || again !== undefined)) {
    const unsearched = lane.unsearched && gesture !== undefined && { width: gesture.width, height: gesture.height };
    return refuse({ of: 'clickable', node: again?.node ?? quoted(lane.pressed), toward: again?.toward ?? toward, ...(unsearched && { unsearched }), ...(again && { unmoved: again }) });
  }
  const stroke: PlannedStroke = {
    toward,
    reach,
    ...(coverTop !== undefined && { coverTop }),
    box: { ...lane.box },
    points,
    kind,
    ...(feeler !== undefined && { maxTravel: feeler.maxTravel, durationMs: feeler.durationMs }),
    ...(kind === 'paced' && { durationMs: pacedMs(strokeLength(points)) }),
  };
  return { of: 'send', stroke, memory: remembered };
}

/** The stroke drawn in `lane` as `UntoldPress`, when it goes inside a scroll view of untold axis and no lane kept it off a node; undefined for any other. */
const untoldPress = ({ pressed, view }: ViewLane, toward: Direction): UntoldPress | undefined =>
  view === undefined || pressed === undefined ? undefined : { node: quoted(pressed), view: { ...view }, toward };

/**
 * This read's tree lists a scroll view of exactly `rect` that is not told to scroll across a stroke `toward` — one the
 * tree tells along it, or whose axis it cannot tell: a ViewPager (told horizontal) over a RecyclerView of its rect,
 * stroked `down`. Clips.axesOf leaves a nested scroll view of the outer one's rect out of `nested`, so the plan's
 * candidates hold the pager alone and judge it across; the drag lands on the list, which takes it. False on an unread
 * round (`facts` undefined): the round holds for a read before it stops on a refusal.
 */
function innerAlong(facts: Pick<TreeFacts, 'scene'> | undefined, rect: Rect, toward: Direction): boolean {
  if (facts === undefined) return false;
  const across = OTHER_AXIS[axisOf(toward)];
  return facts.scene.clips.scrollViewsOn(rect, () => false).some(({ node, axis }) => sameRect(node.rect, rect) && axis !== across);
}

/**
 * The target's row as a stroke box (`Memory.row`): the gesture box cut to the row — none where the row misses the
 * gesture box — for a SIDEWAYS stroke only; none for a vertical one, before any read found the target, or with no
 * gesture box. On idb's flat list, which tells no scroll view, a horizontal scroller holding the target spans its row,
 * so a sideways stroke over the row touches down on it, where one over the screen box's centre line touches down
 * wherever the screen's middle is. Only where the stroke lands: nothing is drawn over it, nothing nested (the tree
 * tells neither), its axis the stroke's own, and every claim is still judged from the reads.
 *
 * Above the cover line `keyboardTop` (the plan's kept line: `Memory.keyboard`'s, or the gesture band's when that is
 * higher, `coverLine`), as every stroke, by the sideways
 * rule (`sidewaysHeight`): a row at or below it is none — the screen box above the keyboard strokes — one it cuts or
 * touches is cut at it, and what the cut leaves under TOUCH_SLOP is none either. A row no keyboard cuts is kept however
 * thin: the target's centre line lies inside the scroller holding it.
 */
function rowOf(row: TargetRow | undefined, gesture: Rect | undefined, toward: Direction, keyboardTop: number | undefined): ScrollView[] {
  if (row === undefined || gesture === undefined || axisOf(toward) !== 'horizontal') return [];
  // On the gesture box first, then above the keyboard line.
  const top = Math.max(row.y, gesture.y);
  const height = sidewaysHeight(top, Math.min(row.y + row.height, gesture.y + gesture.height), keyboardTop);
  if (height === 0) return [];
  return [untoldView({ x: gesture.x, y: top, width: gesture.width, height }, 'horizontal')];
}

/**
 * The height of the strip from `top` to `bottom` a SIDEWAYS stroke's line may run in above the keyboard line
 * `keyboardTop`: the strip whole where no keyboard line cuts or touches it — however thin, the line runs through its
 * middle — else cut at the line, and 0 when the cut leaves under TOUCH_SLOP (too thin to hold the stroke's line) or
 * nothing at all (a strip wholly below the line). A stroke on the keys may swipe-type a word into the focused field, and
 * swipe.ts#swipeVectorAbove's keyboard top must lie inside the box it is handed: a sideways stroke over a box the line
 * leaves nothing of touches down on the keys. One rule for every sideways stroke box: the target's row (`rowOf`) and
 * the measure of a box's room (`roomAlong`).
 */
function sidewaysHeight(top: number, bottom: number, keyboardTop: number | undefined): number {
  const cut = keyboardTop !== undefined && keyboardTop <= bottom;
  const height = (cut ? keyboardTop : bottom) - top;
  return cut && height < TOUCH_SLOP ? 0 : Math.max(0, height);
}

/**
 * THE MEASURE of room, worked out here and nowhere else: `met`'s room for a stroke `toward` above the line `line`
 * (its `lineY`), and the floor it is held to (`RoomMeasure`). A vertical stroke's is the height above the line where
 * the line cuts the box (at or below its bottom it does not), MIN_STROKE_BOX its floor. A sideways stroke's is the
 * width, MIN_STROKE_BOX its floor, while its line has room (`sidewaysHeight`: TOUCH_SLOP of the box above a line that
 * cuts or touches it); else the height above the line, TOUCH_SLOP its floor. No `met` — none of the box on the gesture
 * box — is 0 of the side along the stroke, the line no reason, and so is a box of no height that no line cuts (a
 * sideways stroke's width, 0 of it: there is no line to measure above). `roomIn` judges room by it, `roomOfNamed`
 * hands on its lack, and interact/scroll-text.ts#noRoomText words it. (`clearLane` does not measure a box's room: it
 * picks, inside a box that has it, the longest stretch between nested scroll views.)
 */
export function roomAlong<Line extends { readonly lineY: number }>(met: Rect | undefined, toward: Direction, line: Line | undefined): RoomMeasure<Line> {
  const vertical = axisOf(toward) === 'vertical';
  if (met === undefined) return { side: vertical ? 'height' : 'width', room: 0, floor: MIN_STROKE_BOX };
  const bottom = met.y + met.height;
  if (vertical) {
    if (line === undefined || line.lineY >= bottom) return { side: 'height', room: met.height, floor: MIN_STROKE_BOX };
    return { side: 'height', room: Math.max(0, line.lineY - met.y), floor: MIN_STROKE_BOX, line };
  }
  if (sidewaysHeight(met.y, bottom, line?.lineY) > 0) return { side: 'width', room: met.width, floor: MIN_STROKE_BOX };
  // No room for the stroke's line: a box of no height that no line cuts — none of the box, as no `met` is (no caller
  // hands one: adapters/types.ts#rectIntersection meets boxes only with area, and `clearLane` cuts a sideways stroke's
  // box along it alone) — or one a line cuts or touches under TOUCH_SLOP from its top (the height above it, with the
  // line).
  if (line === undefined || line.lineY > bottom) return { side: 'width', room: 0, floor: MIN_STROKE_BOX };
  return { side: 'height above the line', room: Math.max(0, line.lineY - met.y), floor: TOUCH_SLOP, line };
}

/**
 * The `noRoom` refusal's facts (`StrokeRefusal`) of the named scroll view `rect`: its measure (`roomAlong`) on
 * `gesture` for a stroke `toward`, above `keyboard`'s line — the measure's line said as the keyboard.
 */
function roomOfNamed(rect: Rect, gesture: Rect, toward: Direction, keyboard: KeyboardUp | undefined): NamedNoRoom {
  const measure = roomAlong(rectIntersection(gesture, rect), toward, keyboard);
  if (measure.side === 'height above the line') {
    return { rect: { ...rect }, toward, side: measure.side, room: measure.room, floor: measure.floor, keyboard: measure.line };
  }
  return { rect: { ...rect }, toward, side: measure.side, room: measure.room, floor: measure.floor, ...(measure.line !== undefined && { keyboard: measure.line }) };
}

/**
 * The memory once the stroke its last plan made (`planStroke` or `planProbe`) is SENT: the scroll view that plan chose
 * is the one the last stroke went over (`touchedOn`), undefined when it went over the gesture box whole, and its
 * touch-down joins the call's (`Memory.touchDowns`). A plan held — for a presented screen's confirming read — or
 * refused is never sent, and the stroke before it stays the last one sent.
 */
export function strokeSent(memory: StrokeMemory): StrokeMemory {
  const m = open(memory);
  return close({ ...m, strokedOver: m.chosen === undefined ? undefined : { ...m.chosen }, strokedPress: m.chosenPress, touchDowns: m.chosenAt === undefined ? m.touchDowns : [...m.touchDowns, m.chosenAt] });
}

/** What a round asks of the plan for the `fully: true` flush check's probe. */
export interface ProbeAsk {
  /** The way that reveals the flush edge. */
  readonly toward: Direction;
  readonly reach: number;
  /** The cap on its finger travel (course.ts#PROBE_MAX_TRAVEL_FRACTION). */
  readonly maxTravel: number;
  readonly gesture: Rect | undefined;
  /** This round's facts: what is drawn over each scroll view, and the nodes that take a click. */
  readonly facts: Pick<TreeFacts, 'tree' | 'scene'>;
  /** The scroll views the probe may go over, from the one the target is flush with outward. */
  readonly scrollViews: readonly Rect[];
  /** The top edge of the keyboard the probe keeps clear of, when one is up. */
  readonly keyboardTop: number | undefined;
  /** The gesture band's top line on the gesture box, when it cuts it (`StrokeAsk.gestureTop`): no probe touches down at or below it (`aboveGestureLine`). */
  readonly gestureTop?: number;
  /** The gesture box less the system and gesture bands (`StrokeAsk.usable`). */
  readonly usable?: Rect;
}

/**
 * The plan's answer for the flush check's probe (`planProbe`), once: `send` its `stroke` — always drawn over a
 * scroll view's box, so always with points — and keep `memory`, the memory with the scroll view it chose, for
 * `strokeSent` once it is sent; or `refuse` it, `why` in the flush check's own words (interact/flush-check.ts#Flush's
 * `why`): `axis`, every one of its scroll views scrolls only across it (`probeAcrossOnly`), or `room`, none has room
 * for it. A probe never holds: no presented touch-down is asked of it.
 */
export type ProbePlan = StrokeToSend | { readonly of: 'refuse'; readonly why: 'axis' | 'room' };

/**
 * The flush check's probe (flush-check.ts): over the first of `scrollViews` with room for a stroke
 * toward `toward` above the keyboard and what is drawn over it — never the screen box, nor one that scrolls only across
 * it (`ProbePlan`). Refused first when every one of them scrolls only across it (`axis`), whatever the keyboard, then
 * when none has room (`room`: a stop reported unchecked, not probed; over the screen it would touch down off the scroll
 * view and move nothing whatever is cut).
 */
export function planProbe(memory: StrokeMemory, ask: ProbeAsk): ProbePlan {
  return aboveGestureLine(ask.gestureTop, (line) => probeAbove(memory, ask, line));
}

/** `planProbe`'s plan drawn above the keyboard and, when set, the gesture band's line `gestureTop` (`aboveGestureLine`). */
function probeAbove(memory: StrokeMemory, { toward, reach, maxTravel, gesture, facts, scrollViews, keyboardTop, usable, gestureTop: askedTop }: ProbeAsk, gestureTop: number | undefined): ProbePlan {
  if (probeAcrossOnly({ toward, facts, scrollViews })) return { of: 'refuse', why: 'axis' };
  const room = strokeRoom(
    gesture,
    scrollViews.map((rect) => scrollViewOn(facts, rect)),
    toward,
    coverLine(keyboardTop, gestureTop),
    'none',
  );
  if (room === undefined) return { of: 'refuse', why: 'room' };
  const { coverTop } = room;
  const drawn = (over: Rect): Stroke => scrollStroke({ toward, reach, ...(coverTop !== undefined && { coverTop }), box: over, maxTravel });
  // Kept off a node it would press as `planStroke`'s stroke is; with no lane it is drawn as it was, once.
  const clickable = room.untold === true ? clickablesOf(facts.tree) : [];
  const lane = laneOf(room, { box: room.box, screen: gesture ?? room.box, usable: usable ?? room.box, drawn, toward, clickable, coverTop, gestureTop: askedTop });
  const { box, points } = lane;
  return {
    of: 'send',
    stroke: { toward, reach, ...(coverTop !== undefined && { coverTop }), box: { ...box }, maxTravel, points, kind: 'full' },
    memory: close({ ...open(memory), chosen: { ...room.scrollView }, chosenAt: { ...points.from }, chosenPress: untoldPress(lane, toward) }),
  };
}

/**
 * Every one of the probe's scroll views scrolls only ACROSS a stroke toward `toward`, as `facts`' tree tells
 * (`acrossOnly`): no probe along the flush edge can move any of them, so none is sent — `planProbe` refuses it, `axis`,
 * before it asks of their room — and the flush check (interact/flush-check.ts) reports the stop unchecked for that
 * reason (`flush.why: 'axis'`), not for want of room. False when there are none. Android only in practice: the probe's
 * scroll views are the CLIPPING chain (ui-tree/scroll-clips.ts#Clips.cutChain: where uiautomator cut the match, which
 * the probe asks — not `Clips.scrollViewsOf`, the scroll views a stroke moves it in), empty on every WDA tree, and of
 * Android's scrollers only a class that fixes the axis says it (`HorizontalScrollView`, a Compose `horizontalScroll`; a
 * lazy row's axis is unknown).
 */
function probeAcrossOnly({ toward, facts, scrollViews }: Pick<ProbeAsk, 'toward' | 'facts' | 'scrollViews'>): boolean {
  return scrollViews.length > 0 && scrollViews.every((rect) => acrossOnly({ rect, over: [], axes: facts.scene.clips.axesOf(rect) }, toward));
}

/** Where a stroke touched down on a node drawn over the scroll view it was drawn in (`touchedOn`): the point, the node, the scroll view. */
export interface TouchedOn {
  at: Point;
  /** What the sentence quotes of the node, not the node (its subtree is no fact of the failure). */
  on: QuotedNode;
  container: Rect;
}

/**
 * The node drawn over its scroll view that the last stroke touched down on, when the strokes ended exhausted (the
 * floating tab bar's note, below): the last of what is drawn over it — the one drawn on top — that contains `drawn`'s
 * touch-down (the stroke as the driver handed it back), in the tree that read unchanged (`facts.scene`'s
 * `order.drawnOverAt`, which leaves out a wrapper holding the scroll view whole). A gesture belongs to the view the
 * finger first touches (swipe.ts#swipeVectorAbove), so such a node took the strokes — MAY have: the tree does not
 * say whether a node takes touches (ui-tree/draw-order.ts), so the sentence names it first and keeps the other causes
 * after it — and "content exhausted" alone would send the reader the wrong way: the measured fast fail said so of a
 * list with 34 more rows. The stroke box is cut above what is drawn over a scroll view's lower half or over a
 * content-down touch-down (`strokeRoom`), so what is left to name is what the cut does not model — a floating header
 * a content-up stroke touches down on, a node beside a sideways stroke's centre, a node over nearly all of the box
 * that a cut would leave no room above. Undefined when the stroke went over the gesture box whole (no scroll view to
 * be drawn over: the screen box), when this tree holds no scroll view of the remembered rect (the list moved; the
 * stroke was still cut by the overlays kept with it, `ScrollView`; or idb's, whose region its motion showed is no node
 * of the tree, `ScrollRegion`), or when it touched down on nothing drawn over its
 * scroll view. One scan of the tree, at the stop only.
 * docs/bugs/2026-10-09-android-scroll-stroke-touches-down-on-floating-tab-bar.md
 */
export function touchedOn(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene'>, drawn: Stroke | undefined): TouchedOn | undefined {
  const { strokedOver: container } = open(memory);
  if (container === undefined || drawn === undefined) return undefined;
  const on = facts.scene.order.drawnOverAt(container, drawn.from);
  if (on === undefined) return undefined;
  return { at: { ...drawn.from }, on: quoted(on), container };
}

/**
 * The scroll view a sent stroke went across (`strokedAcross`): its rect and the axis its tree tells; and `along`, the
 * largest scroll view anywhere in the tree told to scroll the stroke's way, when there is one — `noRoom` when it was
 * among the candidates the plan judged without room (`Memory.roomless`: under MIN_STROKE_BOX, off the gesture box, or
 * cut to nothing), else it was never a candidate (a sibling of the page; one outside the target's scroll views).
 */
export interface StrokedAcross {
  readonly rect: Rect;
  readonly axis: ScrollAxis;
  /** `targetRead` (D78): a read had found the target, so the candidates were its own scroll views and a `within` naming `view` would be ignored — absent while none had. */
  readonly along?: { readonly view: QuotedNode; readonly noRoom?: true; readonly targetRead?: true };
}

/**
 * The scroll view the last stroke SENT went over (`strokedOver`) when THIS read's tree tells its axis and it is the
 * other one than `toward`'s — the stroke went across it, which `strokeRoom` does only when no candidate along the
 * stroke (or of unknown axis) had room, and `planStroke` draws only before a read has found the target
 * (`acrossUnstroked` says the one not drawn after) — with the largest scroll view of the WHOLE tree told to scroll that
 * way, when there is one (ui-tree/scroll-clips.ts#Clips.toldOn: a chips row beside the page is no candidate, and "the
 * tree shows none" would be false of it) — of those meeting `screen`, the usable screen less its system bands, and none
 * of the keyboard's own. For the exhausted stop's sentence (scroll-text.ts#boundText): what the strokes did is said,
 * not only "content exhausted" — batch-11's carousel the dump marked as nothing that scrolls would read so. Undefined
 * when the stroke went over the gesture box whole, over a scroll view of unknown axis or along it, or when this tree
 * holds no scroll view of that rect (idb's region is none). One walk of the tree, at the stop only.
 */
export function strokedAcross(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene' | 'reading'>, toward: Direction, screen: Rect): StrokedAcross | undefined {
  const { strokedOver, roomless, target } = open(memory);
  if (strokedOver === undefined) return undefined;
  const { clips } = facts.scene;
  const way = axisOf(toward);
  const axis = clips.axesOf(strokedOver)?.axis;
  if (axis === undefined || axis === way) return undefined;
  const along = alongOf(facts, way, screen, roomless, target !== undefined);
  return { rect: strokedOver, axis, ...(along !== undefined && { along }) };
}

/**
 * The scroll view a stroke would have gone across, which the plan did not draw (`StrokeRefusal`'s `across`), as
 * `strokedAcross` says a sent one: its rect and axis, with the largest scroll view of the whole tree told along the
 * stroke (`along`, the same walk, `noRoom` when it was among the candidates judged without room, `targetRead` unless
 * the refusal came before a read found the target, `AcrossOnly.unfound`). For the round's `across` stop
 * (scroll-text.ts#acrossStopText).
 */
export function acrossUnstroked({ rect, axis, toward, roomless, unfound }: AcrossOnly, facts: Pick<TreeFacts, 'scene' | 'reading'>, screen: Rect): StrokedAcross {
  const along = alongOf(facts, axisOf(toward), screen, roomless, unfound !== true);
  return { rect: { ...rect }, axis, ...(along !== undefined && { along }) };
}

/** `StrokedAcross.along`: the largest scroll view of the whole tree told to scroll on `way` (`toldLargestFirst`), `noRoom` when it is one of `roomless`, `targetRead` when a read had found the target. */
function alongOf(facts: Pick<TreeFacts, 'scene' | 'reading'>, way: ScrollAxis, screen: Rect, roomless: readonly Rect[], targetRead: boolean): StrokedAcross['along'] {
  const [view] = toldLargestFirst(facts, way, screen);
  if (view === undefined) return undefined;
  const judged = roomless.some((r) => sameRect(r, view.rect));
  return { view: quoted(view), ...(judged && { noRoom: true as const }), ...(targetRead && { targetRead: true as const }) };
}

/**
 * The scroll views the strokes did not try (`strokedBeside`): `strokedOver`, the one the last stroke sent went over
 * (undefined: the gesture box whole), and `others`, every other scroll view the tree tells scrolls the stroke's way,
 * largest first. Over the gesture box whole, `at`, the last touch-down, and `landed`, the smallest scroll view told
 * along the stroke that holds it, when one does (on WDA under a typed layer, drawn over or listed alone, or over a read
 * whose every scroll view is hidden, lists no content (scroll-clips.ts#Clips.mainScrollViews) or lies under a presented
 * screen, and on Android where nothing clips, the strokes before the target is read go over the screen: where the
 * finger landed is what the reader can check).
 */
export interface StrokedBeside {
  /** The stroke's axis, along which every one of `others` is told to scroll. */
  readonly axis: ScrollAxis;
  readonly strokedOver?: Rect;
  readonly at?: Point;
  readonly landed?: Rect;
  readonly others: readonly QuotedNode[];
}

/** Every scroll view of the tree told to scroll on `way` (ui-tree/scroll-clips.ts#Clips.toldOn: meeting `screen`, none of the keyboard's own), largest first. */
const toldLargestFirst = (facts: Pick<TreeFacts, 'scene' | 'reading'>, way: ScrollAxis, screen: Rect): UiNode[] =>
  [...facts.scene.clips.toldOn(way, screen, facts.reading.ofKeyboard)].sort((a, b) => rectArea(b.rect) - rectArea(a.rect));

/**
 * Before any read found the target (`Memory.target` unset), every scroll view of the WHOLE tree told to scroll along
 * the stroke (ui-tree/scroll-clips.ts#Clips.toldOn: text inputs and the keyboard's own left out, those off the usable
 * `screen` too) that the strokes did not go over — none holding a touch-down of ANY stroke sent this call
 * (`Memory.touchDowns`: an earlier stroke inside a nested list and the last over the page holding it leave out both;
 * the scroll view each stroke went over holds its touch-down, so it is left out with it) — largest first. Before the
 * target is read the plan's candidates hold no sibling of the main scroller (`candidatesOf`), so the stop's
 * sentence names them (scroll-text.ts#boundText) and the remedy is the caller's — `within` naming the one that holds the
 * target (D78, `nameScrollView`); why, and why the plan does not try them in turn: ADR 0010's D76 amendment. Undefined once the target was found (its own scroll views are the
 * candidates), when the last stroke went ACROSS the scroll view it was drawn over (`strokedAcross` says that), and
 * when the tree tells no other — idb's flat list never does. One walk of the tree, at the stop only.
 */
export function strokedBeside(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene' | 'reading'>, toward: Direction, screen: Rect): StrokedBeside | undefined {
  const { target, strokedOver, touchDowns } = open(memory);
  if (target !== undefined) return undefined;
  const way = axisOf(toward);
  const axis = strokedOver === undefined ? undefined : facts.scene.clips.axesOf(strokedOver)?.axis;
  if (axis !== undefined && axis !== way) return undefined;
  const told = toldLargestFirst(facts, way, screen);
  const others = told.filter((n) => !touchDowns.some((p) => containsPoint(n.rect, p)));
  if (others.length === 0) return undefined;
  if (strokedOver !== undefined) return { axis: way, strokedOver, others: others.map(quoted) };
  const at = touchDowns.at(-1);
  const landed = at === undefined ? undefined : told.filter((n) => containsPoint(n.rect, at)).at(-1);
  return { axis: way, ...(at !== undefined && { at: { ...at } }), ...(landed !== undefined && { landed: { ...landed.rect } }), others: others.map(quoted) };
}

/**
 * What THIS read's tree lists of the content of the scroll view the last stroke sent went over (`strokedOver`), toward the
 * edge `toward` reveals (ui-tree/scroll-clips.ts#Clips.contentToward: for content that lies up, its top): `ends` when
 * nothing of it lies that way, so no stroke toward `toward` over it can move anything in — the content is exhausted
 * that way by what the tree lists, not by strokes that changed nothing (scroll-rounds.ts#UNMOVED_STROKES_EXHAUST,
 * which cannot tell a list at its end from strokes not taken); never on a tree that does not list content past its
 * scroll view's frame (Android's: `contentToward`). Undefined when the stroke went over the gesture box whole (no
 * scroll view: a screen with none, or idb's flat list before a read saw the target move), or when this tree holds no
 * scroll view of that rect — idb's always: it lists no scroll view, and the region its motion showed (`ScrollRegion`)
 * is no node of it, so a blank read never forms there (`Clips.contentToward` answers no tree without ancestry). Asked by
 * the round of the read after a stroke; one walk of that scroll view's subtree.
 * docs/bugs/2026-10-17-lab-ios-scroll-until-never-turns-toward-a-target-past-the-far-edge-when-no-stroke-moved-the-list.md
 */
export function strokedContent(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene'>, toward: Direction): ListedContent | undefined {
  const { strokedOver } = open(memory);
  return strokedOver === undefined ? undefined : facts.scene.clips.contentToward(strokedOver, EDGE_TOWARD[toward]);
}

/**
 * THE CARRY MODEL (lab note LV5; docs/adr/0021-scroll-until-turns-once-at-a-proven-end.md): how far a stroke carries
 * its target, measured in this scroll, so a stroke reaches no further than the target still needs. Measured under WDA:
 * one stroke over the lab app's 180-pt `lower` (a 108-pt drag, `201 524 → 416`, its 60 %) moved it about 259 pt —
 * momentum carries a UIScrollView on after the finger lifts, roughly in proportion to the lift speed
 * (adapters/ios.ts#swipe: a 344-pt stroke carried the SwiftUI form 729–970 pt; both ≈ 2.1–2.8 × the drag at the fixed
 * 300 ms) — while F is whole in `lower` only over a 116-pt window of its offsets (884–1000). Four full strokes landed
 * 906, 929 — or 1052, past the window, after which the turn came with the sixth and last swipe and the scroll failed at
 * maxSwipes with F 18 % drawn (one run in three). The strokes' own reach is not the fault (60 % of the scroll view, as
 * anywhere); the fling is, and its size varies by run (226–263 pt).
 *
 * `carried` keeps the sample: what the read right after a stroke of the course found the target moved, the way the
 * content went, per point of the finger's ACTUAL travel (the stroke as drawn — `shortenStroke`'s floors, a box the
 * plan cut: the unit stays a point of travel). It is kept FOR THE SCROLL VIEW the stroke went over (`strokedOver`, the
 * gesture box whole as one too): a fling is that scroll view's, so a carry measured over one is never applied to a
 * stroke over another — `strokeRoom` falling back to an outer scroll view, or the target found in another list — and
 * a sample over another scroll view replaces it (`carryOver`). A sample is the round's to offer only of the same
 * node at the same size (interact/motion-ledger.ts#Moved.carry), on a tree that lists it where it lies; here it is dropped when it
 * moved the wrong way, when the stroke was no stroke (under twice TOUCH_SLOP: a tap), or when it lies past
 * CARRY_CEILING × the travel — no fling carries that far: content inserted above, a nested scroll carried by an outer
 * one, a match the tree renamed in place. The LARGEST sample is kept, not the last: a read taken mid-fling understates
 * one, and a stroke shorter than needed costs one more stroke where one longer than needed costs a turn. Residual:
 * the round's identity (role, id, label) cannot tell duplicate matches with the same label apart — a judged match that
 * switches to its twin between reads offers the gap between them as a sample; CARRY_CEILING bounds what such a sample
 * can do (it is dropped past 4 × the travel, and one under it cuts strokes no shorter than a real fling of that size).
 *
 * `carryReach` applies it: when a stroke at the reach the turns left would carry the target further than its window
 * lets it travel whole (`StillNeeds.slack`) — only then can one stroke skip the window, the case the model is for:
 * any window one stroke can skip, not only a short scroll view's (on a long WDA list the final approach is cut too: a
 * carry of ≈ 2.4 × a 420-pt stroke, ~1000 pt, is more than a ~650-pt slack) —
 * the travel is cut to what the target needs to reach the window's middle under the carry's spread (from the
 * sample to UNMEASURED_CARRY's margin, `carryReach`), as a reach of the full stroke over this box; never
 * above the turns' reach, never under `shortenStroke`'s floors. Proportional because the drag keeps its 300 ms whatever
 * its length: a shorter drag is a slower one, and its fling shrinks with it (the linear model; unmeasured under 108 pt
 * — a residual). On the measured case: three full strokes leave F ~150 pt short of the window's middle, and the fourth
 * travels ~58 pt, landing it in the window whatever the spread of the runs. Before any
 * stroke over that scroll view was measured the carry is taken as what the needs bring (`StillNeeds.unmeasured`: an
 * Android drag's, course.ts#CUT_EDGE_CARRY, for a target whose centre is unknown), else as UNMEASURED_CARRY, the
 * fallback — so a FIRST stroke that would skip the window is cut too (the carousel's card,
 * docs/bugs/2026-10-18-lab-ios-wda-carousel-stop-claimed-while-the-fling-carries-the-card-past-its-centre.md).
 * docs/bugs/2026-10-17-lab-ios-wda-scroll-until-overshoots-a-row-of-a-short-scroll-view-and-spends-its-budget.md
 */
export function carried(memory: StrokeMemory, { moved, drawn }: { moved: number; drawn: Stroke }): StrokeMemory {
  const travel = strokeLength(drawn);
  if (moved <= 0 || travel < 2 * TOUCH_SLOP || moved > CARRY_CEILING * travel) return memory;
  const m = open(memory);
  const kept = carryOver(m.carry, m.strokedOver) ?? 0;
  return close({ ...m, carry: { strokedOver: m.strokedOver === undefined ? undefined : { ...m.strokedOver }, perPoint: Math.max(kept, moved / travel) } });
}

/** The carry measured over the scroll view `strokedOver` (undefined: the gesture box whole), or undefined: none measured, or measured over another (`carried`). Found by the exact rect, as the plan remembers its scroll views. */
function carryOver(carry: Memory['carry'], strokedOver: Rect | undefined): number | undefined {
  if (carry === undefined) return undefined;
  const same = carry.strokedOver === undefined || strokedOver === undefined ? carry.strokedOver === strokedOver : sameRect(carry.strokedOver, strokedOver);
  return same ? carry.perPoint : undefined;
}

/**
 * The most a stroke's fling is taken to carry its target, per point of finger travel: 4. Measured 2.1–2.8 (`lower`:
 * 226–263 pt for 108; the SwiftUI form: 729–970 for 344) — the ceiling leaves room for a faster fling than those, and a
 * sample past it is not a stroke's (`carried`).
 */
export const CARRY_CEILING = 4;

/**
 * What a stroke is taken to carry its target, per point of finger travel, before a stroke of this scroll was measured
 * to (`carryReach`): 2.8, the most a first WDA fling was measured to carry (a cut stroke carrying a fling's tail with
 * it was measured to 3.22, `carryReach`). Measured, at the fixed 300 ms: `lower` 226–263 pt
 * for a 108-pt drag (2.1–2.4); the SwiftUI form 729–970 for 344 (2.1–2.8); sheet-long-list ≈ 1040 for 487 (2.1); and
 * `carousel-in-list`'s carousel (24,138 354x85), C as wide as it and whole at one offset only, its centre inside over
 * offsets 177–531, 447, 454, 495, 532 pt for the 212-pt stroke `307 181 → 95 181` (2.1–2.5) — one run in four past
 * that window, by a point, the next tap refused (lab note,
 * docs/bugs/2026-10-18-lab-ios-wda-carousel-stop-claimed-while-the-fling-carries-the-card-past-its-centre.md). The
 * first stroke there is cut to ≈ 126 pt (C's 354 still needed over 2.8 a point), which carries it 266–318 pt at the
 * measured spread: C's centre inside, 75–90 % of it drawn, in one stroke. The most, not a mean: a stroke shorter than
 * needed costs one more stroke, one longer than needed a turn (`carried`'s rule). Used only where the model is (a tree
 * that lists the target where it lies, the target short of its window, a full stroke able to skip that window), never
 * cutting a drag under UNMEASURED_MIN_DRAG; once a sample was measured it stays the spread's top (`carryReach`: a
 * sample read mid-fling is the least a stroke carries, this the most), the sample the spread's bottom. The carry is
 * kept per scroll view (`carryOver`), so this stands in for the first stroke over EACH scroll view no sample was
 * measured over — the scroll's first stroke, and the first after the plan moves to another scroll view.
 */
export const UNMEASURED_CARRY = 2.8;

/**
 * The shortest drag UNMEASURED_CARRY may cut a first stroke to: 108 pt, the shortest drag any fling was measured at
 * (`lower`'s full stroke). Below it the fling is not proportional to the drag: measured live
 * (docs/adr/0021-scroll-until-turns-once-at-a-proven-end.md; `scroll-bounded` S, `fully: true`, the window 116 pt and
 * S 56 pt past it) a first stroke cut to 41 pt carried `lower` 36 pt — 0.9 a
 * point, not 2.1–2.5 — and the 0.9 then measured cut the next stroke too long, past the window and back: 4 swipes
 * where the full first stroke took 2. A first stroke cut no shorter than this keeps to the measured range; the
 * carousel's, 126 pt, is above it.
 */
export const UNMEASURED_MIN_DRAG = 108;

/**
 * The reach of the full stroke (`full` points of travel) that carries the target what it still needs (the carry model,
 * `carried`), never above `reach`; `reach` itself while nothing is needed or one stroke cannot skip the window. Until a
 * stroke was measured: the needs' own `unmeasured` carry and floor, else UNMEASURED_CARRY and UNMEASURED_MIN_DRAG.
 *
 * Measured, the stroke is planned for the window's middle under the carry's SPREAD, not over the sample alone (A200): a
 * sample is read right after its stroke, while the fling still runs, so it is taken as the least the stroke carries;
 * the spread's top is the needs' `unmeasured` carry, else UNMEASURED_CARRY, or the sample when larger — a heuristic
 * margin, not a bound: cut strokes were measured carrying up to 3.22. The travel brings the target to the window's
 * middle at the spread's middle (a heuristic fitted to `lower` and sheet-long-list), but never short of the window's
 * near edge at the sample: where the window is narrower than the spread, landing short at the sample costs a stroke at
 * the 48-pt floor that can swing past the window and back until the budget is spent (a `fully` row taller than `lower`
 * holds it to a window ~10–40 pt across), where landing at the near edge stops. In such a window the spread's top
 * may carry the target past the far edge, and a stroke back brings it in.
 * Measured on the lab's 56-row table (L, row 30, whole over the offsets 1172–1920;
 * docs/adr/0021-scroll-until-turns-once-at-a-proven-end.md, its A200 amendment): the full first stroke sampled
 * 1.67–1.90 a point at the read after it, and the cut second stroke then carried L 2.38–3.22 a point of its own travel
 * to rest — the first fling's tail with it — so a stroke planned over the sample alone rested L at 1796–1947, past its
 * window in 5 of 26 calls. How low the sample reads depends on when WDA's read lands in the fling: an earlier read
 * gives a lower sample, and the plan lands further past (a residual).
 */
function carryReach(measured: number | undefined, still: StillNeeds | undefined, full: number, reach: number): number {
  if (still === undefined || full <= 0) return reach;
  const most = still.unmeasured?.carry ?? UNMEASURED_CARRY;
  const top = Math.max(measured ?? most, most);
  if (top * full * reach <= still.slack) return reach;
  if (measured === undefined) {
    // Unmeasured, never under the shortest drag that carry was measured at (UNMEASURED_CARRY's floor, or the needs' own).
    return Math.min(reach, Math.max(still.needs / most / full, (still.unmeasured?.minDrag ?? UNMEASURED_MIN_DRAG) / full));
  }
  const travel = Math.max(still.needs / ((measured + top) / 2), (still.needs - still.slack / 2) / measured);
  return Math.min(reach, travel / full);
}

/** The scroll view of rect `rect` as this read gives it: what it draws over it (none when it holds no such scroll view) and its axes. */
const scrollViewOn = (facts: Pick<TreeFacts, 'scene'>, rect: Rect): ScrollView => ({ rect, over: overIn(facts, rect) ?? [], axes: facts.scene.clips.axesOf(rect) });

/** The rects drawn over `rect` in this read, when it holds that scroll view (`TreeFacts.scene`'s draw order). */
const overIn = (facts: Pick<TreeFacts, 'scene'>, rect: Rect): Rect[] | undefined => facts.scene.order.drawnOver(rect)?.map((n) => ({ ...n.rect }));

/**
 * The scroll views a round's stroke toward the target may go over, nearest first (`planStroke` judges their room): with
 * no read this round (`facts` undefined), the last plan's; once a read found the target, its scroll views — each cut by
 * what this read draws over it, or by what it carried, when this read has lost its rect — none when it was found in
 * none (the screen box); else the scroll view the caller named (`Memory.named`, D78) or, none named, the screen's main
 * scroll view for a stroke `toward` (`TreeFacts.mainScroller`), then the scroll views nested in it — those the tree
 * tells scroll along `toward` first, then the rest, each largest first (its `ScrollAxes.nested`, text inputs left out:
 * ui-tree/scroll-clips.ts#Clips.axesOf) — or none.
 * Told along before unknown: a chips row (a HorizontalScrollView) above a larger feed of unknown axis (a RecyclerView,
 * most likely vertical) is the one a sideways stroke is for.
 *
 * Why the nested ones (D59b): with the main scroll view alone the candidate before a read finds the target, a
 * sideways stroke for a card of a carousel nested in a vertical page — C not laid out at launch, so no read finds it —
 * went over the page, which scrolls across it (`strokeRoom`'s fallback), on its centre row: batch-11 measured every
 * stroke at (864,1110)→(216,1110), 496 px below the carousel's band (y 380–614), the carousel never moved, while a raw
 * stroke inside the band moved it. The page stays FIRST, so `strokeRoom`'s axis rule takes a nested one only when the
 * page scrolls across the stroke: every stroke along the page, a page of unknown axis and the all-across fallback
 * stroke the page; the lab's carousel is stroked inside, (824,497)→(256,497). Residuals (ADR 0010, the D59b amendment):
 * a nested scroll view of unknown axis that is really vertical is stroked sideways; of two carousels the larger is
 * stroked, which may not hold the target.
 */
function candidatesOf(m: Memory, facts: Pick<TreeFacts, 'scene' | 'mainScroller'> | undefined, toward: Direction): readonly ScrollView[] {
  if (facts === undefined) return m.last;
  // A view this read's tree tells is told from then on; an untold one (`untoldView`) keeps its axis and stays untold.
  const refreshed = ({ rect, over, axes, untold }: ScrollView): ScrollView => {
    const told = facts.scene.clips.axesOf(rect);
    return { rect, over: overIn(facts, rect) ?? over, axes: told ?? axes, ...(told === undefined && untold === true && { untold }) };
  };
  if (m.target !== undefined) return m.target.map(refreshed);
  // The named scroll view (`within`, D78) in place of the main scroll view — this read's cut, or the one it was named
  // with when this read lost its rect — and the scroll views nested in it after it, as the main scroll view's.
  const way = axisOf(toward);
  const main = m.named === undefined ? facts.mainScroller(way) : undefined;
  let first: ScrollView;
  if (m.named !== undefined) first = refreshed(m.named);
  else if (main !== undefined) first = scrollViewOn(facts, main);
  else return [];
  const nested = [...(first.axes?.nested ?? [])]
    .sort((a, b) => Number(b.axis === way) - Number(a.axis === way) || rectArea(b.rect) - rectArea(a.rect))
    .map(({ rect }) => scrollViewOn(facts, rect));
  return [first, ...nested];
}

/**
 * The stroke for a planned step: over `box` — the box the plan DECIDED (`strokeRoom`: the scroll view met with the
 * screen, above a keyboard, or the screen whole) — toward `toward` (where the content lies), clear of a cover whose
 * top edge is `coverTop` (swipe.ts#swipeVectorAbove: a keyboard's, or a node's drawn over the scroll view,
 * `strokeRoom`, or iOS's gesture band's line, `aboveGestureLine` — the same rule for each, everything below the top
 * covered), its reach scaled by `reach`
 * (swipe.ts#shortenStroke, along the box's side along the stroke). Why a scroll view (measured, the triage of the
 * note below): Settings' list is [0,737][1080,2154]; the screen box's content-up stroke touches down at y 444, in the
 * header above the list, and a probe drawn there moves nothing — which the flush check would take for "nothing beyond
 * the edge"; over the list it touches down at 1021 and its length is the list's, not the screen's. `maxTravel`, when
 * set, caps the finger's travel (the probe's), never below `shortenStroke`'s floors.
 * docs/bugs/2026-10-09-android-scroll-until-fully-trusts-bounds-clipped-to-scroll-container.md
 *
 * It judges nothing: the box is decided, so a probe the plan believed had room is drawn where it was judged — never
 * off its scroll view under the IME. Computed once a plan: the points the touch-down was asked at are the points sent.
 */
function scrollStroke(step: { toward: Direction; reach: number; coverTop?: number; box: Rect; maxTravel?: number }): Stroke {
  const { toward, reach, coverTop, box, maxTravel } = step;
  const side = axisOf(toward) === 'vertical' ? box.height : box.width;
  const stroke = shortenStroke(fullStroke(box, toward, coverTop), reach, side);
  const travel = strokeLength(stroke);
  return maxTravel === undefined || travel <= maxTravel ? stroke : shortenStroke(stroke, maxTravel / travel, side);
}

/**
 * `scrollStroke`'s stroke at full reach: over `box` toward `toward` (where the content lies), clear of a cover whose
 * top edge is `coverTop`. Its touch-down is `scrollStroke`'s whatever the reach or travel cap — `shortenStroke` keeps
 * `from` — so `overlayTop` asks it where the finger would land.
 */
function fullStroke(box: Rect, toward: Direction, coverTop?: number): Stroke {
  return coverTop === undefined ? swipeVector(box, toward, 'content') : swipeVectorAbove(box, coverTop, toward, 'content');
}

/**
 * The smallest side, along the stroke, of a box a scroll stroke may be drawn in: swipe.ts#swipeVector strokes over
 * SWIPE_REACH_FRACTION of the side either way of the centre (60 % of it), so under this the full stroke is shorter
 * than twice TOUCH_SLOP — and `shortenStroke` never lengthens, so its floor would not hold: the "stroke" is a tap (a
 * carousel cut by the list's bottom to a 30-px strip gave a probe (540,1972)→(540,1954), 18 px, a tap on the card,
 * and "moved nothing" was then reported as checked). A literal, so a measure's floor is one of two
 * (`RoomMeasure`): `Math.ceil((2 * TOUCH_SLOP) / (2 * SWIPE_REACH_FRACTION))`, as tests/interact/stroke-plan.test.ts
 * holds it.
 */
export const MIN_STROKE_BOX = 80;

/**
 * `met` — a scroll view already met with the gesture box — when its room for a stroke `toward` above the line
 * `coverTop` reaches its floor (`roomAlong`): the one judgement of room. A sideways stroke's length is the width, and
 * its line needs room above the cover too (TOUCH_SLOP of the box above a line that cuts it): a carousel wholly below
 * the keyboard line has none — judged on its width alone, it would hand swipe.ts#swipeVectorAbove a keyboard top above
 * the box, and the stroke would run on the keys.
 */
function roomIn(met: Rect, toward: Direction, coverTop?: number): Rect | undefined {
  const { room, floor } = roomAlong(met, toward, coverTop === undefined ? undefined : { lineY: coverTop });
  return room >= floor ? met : undefined;
}

/**
 * The least of a box (its part above the keyboard) a cut for a node over the stroke's TOUCH-DOWN may leave,
 * `overlayTop`: a third. The floating bar it is for is a strip over the box's bottom — the measured case leaves 290 of
 * 670 (43 %); a node that covers the line from higher than a third of the box down past its 0.8 touch-down covers
 * most of it, and is a wrapper the tree cannot say is transparent (ui-tree/draw-order.ts's `structural` row: a
 * structural node with children counts as drawn over a list) or a sheet over the content — a cut for it would turn an
 * 838-px stroke into a 70-px one (a wrapper `0,940 1080x1280` over the list `0,825 1080x1395`), a dozen strokes for
 * one against the 15 s budget, where the uncut stroke may well scroll.
 */
export const TOUCH_DOWN_CUT_FLOOR = 1 / 3;

/**
 * What `strokeRoom` decides: the candidate scroll view (`scrollView`, as the tree gives it), the box the stroke is
 * drawn in, and the top edge of what covers that box's lower part, when something does. `roomless`: when the fallback
 * took a candidate that scrolls only across the stroke, the candidates along it (or of unknown axis) it had judged
 * first and found no room in — what the across clause says "had no room for a swipe" of (D59b). `untold`: the tree
 * does not tell the candidate's axis (none read, or `ScrollView.untold`), so `planStroke` refuses no stroke `across` it
 * and keeps one inside it off a node it would press (`laneOf`). `over`, the rects drawn over the candidate, and
 * `nested`, the scroll views nested in it: what `laneOf` keeps a moved line off, or inside.
 */
interface StrokeRoom {
  scrollView: Rect;
  box: Rect;
  coverTop?: number;
  roomless?: readonly Rect[];
  untold?: true;
  over: readonly Rect[];
  nested: readonly NestedScrollView[];
}

/**
 * THE STROKE BOX's one owner: the first of `candidates` — scroll views, nearest first — that leaves room for a stroke
 * toward `toward` over the gesture `box` (swipe.ts#screenBox's, the box the driver draws in), above a keyboard whose
 * top edge is `coverTop` (`roomIn`: the scroll view ∩ the screen ∩ above the keyboard, its room at least its floor,
 * `roomAlong`): `scrollView`, the candidate as the tree gives it, `box`, what the stroke is drawn in, and `coverTop`,
 * the top edge of what covers that box's lower part — the keyboard's, or a node's drawn over the scroll view
 * (`overlayTop`), the higher of the two — for the stroke to keep clear of (`scrollStroke`); absent when nothing does.
 * Undefined is NO ROOM: a probe is then not sent (flush-check.ts reports `flush.why: 'room'`), and a stroke toward
 * the target goes over the screen whole. One judgement of room, the keyboard in it. No gesture `box` at all
 * (screenBox threw): no room.
 *
 * THE AXIS (the module doc's): a candidate that scrolls only ACROSS the stroke (`acrossOnly`) is judged only when no
 * other has room, and then only for a stroke toward the target (`otherwise: 'any axis'` — the probe's is `'none'`: no
 * room); a room so taken carries `roomless` (the ones along it judged first), and `planStroke` refuses the stroke
 * (`StrokeRefusal`'s `across`), unless only the strokes' motion showed that axis (`ScrollView.untold`: drawn, off a
 * node it would press, `laneOf`) or a scroll view of its rect may take it (`innerAlong`). An unknown axis is never across. In the candidate
 * taken the stroke is drawn in its clear lane (`clearLane`), off the nested scroll views that scroll only across it,
 * before the cut for what is drawn over it.
 *
 * Each candidate's `over` are the rects drawn over it (ui-tree/draw-order.ts#drawnOver, or as a remembered scroll
 * view carries them, `ScrollView`) — the floating tab bar of the note below: the list `0,825 1080x1395` ran under the
 * bar's host `66,1840 948x248`, the content-down stroke over it touched down at 0.8 of the list, y 1942, on the bar,
 * and the list never moved. Cut above the host it touches down at 1638 (measured: ≤ ~1800 scrolls the list). One
 * judgement for every stroke: the strokes toward the target and the `fully: true` probe both come here.
 * docs/bugs/2026-10-09-android-scroll-stroke-touches-down-on-floating-tab-bar.md
 */
function strokeRoom(box: Rect | undefined, candidates: readonly ScrollView[], toward: Direction, coverTop: number | undefined, otherwise: 'any axis' | 'none'): StrokeRoom | undefined {
  if (box === undefined) return undefined;
  const along = candidates.filter((c) => !acrossOnly(c, toward));
  const room = roomAmong(box, along, toward, coverTop);
  if (room !== undefined || otherwise !== 'any axis' || along.length === candidates.length) return room;
  const across = roomAmong(box, candidates, toward, coverTop);
  return across === undefined ? undefined : { ...across, roomless: along.map(({ rect }) => rect) };
}

/**
 * `strokeRoom`'s judgement over `candidates`, nearest first: the first with room, in its clear lane (`clearLane`),
 * above the keyboard and what is drawn over it. A lane the cut for what is drawn over it leaves without room is the
 * fallback's as much as no lane at all: the candidate is then judged whole (`met`) — never dropped for a lane, which
 * would hand the stroke to an outer scroll view or the screen box (a bar over the stretch above a carousel filling the
 * page below: the lane 180–280 cut at the bar's 240 to 60).
 */
function roomAmong(box: Rect, candidates: readonly ScrollView[], toward: Direction, coverTop: number | undefined): StrokeRoom | undefined {
  for (const { rect: scrollView, over, axes, untold } of candidates) {
    const met = rectIntersection(box, scrollView);
    if (met === undefined) continue;
    const lane = clearLane(met, axes, toward, coverTop);
    const room = roomOver(lane, over, toward, coverTop) ?? (lane === met ? undefined : roomOver(met, over, toward, coverTop));
    if (room !== undefined) return { scrollView, ...room, over, nested: axes?.nested ?? [], ...((untold === true || axes?.axis === undefined) && { untold: true as const }) };
  }
  return undefined;
}

/** The room in `box` — a candidate's part, or its lane — above the keyboard and what is drawn over it (`overlayTop`, `roomIn`): the box the stroke is drawn in and the cover's top edge, or undefined. */
function roomOver(box: Rect, over: readonly Rect[], toward: Direction, coverTop: number | undefined): Pick<StrokeRoom, 'box' | 'coverTop'> | undefined {
  const drawn = overlayTop(box, over, toward, coverTop);
  const top = drawn === undefined ? coverTop : Math.min(drawn, coverTop ?? drawn);
  const room = roomIn(box, toward, top);
  return room === undefined ? undefined : { box: room, ...(top !== undefined && { coverTop: top }) };
}

/** The scroll view scrolls on the other axis than the stroke's ALONE, as its tree says (`ScrollView.axes`): a stroke along it would move nothing of it. Unknown is not across. */
const acrossOnly = ({ axes }: ScrollView, toward: Direction): boolean => axes?.axis !== undefined && axes.axis !== axisOf(toward);

/**
 * The part of `met` — a candidate scroll view met with the gesture box — the stroke is drawn in so that its path,
 * touch-down to lift-off, keeps off every scroll view NESTED in the candidate that scrolls only on the other axis (a
 * card carousel in a vertical list, for a `down` stroke; a vertical list in a pager, for a `right` one): `met` itself
 * when the stroke as drawn over it (`fullStroke`, above a keyboard whose top edge is `coverTop`) crosses none, else the
 * longest stretch of it along the stroke, on the stroke's line (a vertical stroke's x, a sideways stroke's y), clear of
 * every such scroll view on that line and above the keyboard — when that stretch has room (MIN_STROKE_BOX). The stroke
 * over the stretch keeps the line (its centre across is `met`'s, the box is cut along the stroke only), so its whole
 * path lies in the stretch — and is the STRETCH's 60 %, shorter than `met`'s: a carousel `24,700 354x85` in the page
 * `0,180 402x694` gives 596 → 284 (312 pt of travel) for the page's 735 → 319 (416), more rounds for one scroll — the
 * price of a touch-down the page takes whole rather than one the carousel may keep. When no stretch has room, `met`:
 * the stroke is drawn over it whole, its touch-down perhaps on the nested scroll view — the fallback, stated (the round
 * still strokes the target's scroll view; what a cross-axis scroll view hands its outer one of such a drag is
 * unmeasured).
 *
 * Why: a gesture belongs to the view the finger first touches (swipe.ts#swipeVectorAbove), and a horizontal carousel
 * touched down on by a vertical drag hands the outer list only part of it, if any — on iOS ~51 pt a stroke inferred,
 * unmeasured (the note below, its residual; the module doc says what the Android capture showed). A nested scroll
 * view of unknown axis (`Clips.axesOf`: a Compose lazy row, a RecyclerView, a WDA scroll view whose content fits its
 * frame) is not kept off, nor one on the stroke's own axis (a bounded list inside a page: the plan's candidates already
 * hold the target's own).
 * docs/bugs/2026-10-16-lab-ios-wda-scroll-until-strokes-beside-the-targets-scroll-view.md
 */
function clearLane(met: Rect, axes: ScrollAxes | undefined, toward: Direction, coverTop: number | undefined): Rect {
  const vertical = axisOf(toward) === 'vertical';
  const across = vertical ? 'horizontal' : 'vertical';
  const path = fullStroke(met, toward, coverTop);
  // The line the stroke runs on, and the stretch of it the stroke may use: `met` along the stroke, above the keyboard.
  const line = vertical ? path.from.x : path.from.y;
  const start = vertical ? met.y : met.x;
  const end = vertical ? Math.min(met.y + met.height, coverTop ?? Number.POSITIVE_INFINITY) : met.x + met.width;
  const on = (axes?.nested ?? [])
    .filter((n) => n.axis === across)
    .flatMap((n) => rectIntersection(n.rect, met) ?? [])
    .filter((r) => (vertical ? r.x <= line && line < r.x + r.width : r.y <= line && line < r.y + r.height))
    .map((r) => (vertical ? { from: r.y, to: r.y + r.height } : { from: r.x, to: r.x + r.width }));
  const [lo, hi] = vertical ? [Math.min(path.from.y, path.to.y), Math.max(path.from.y, path.to.y)] : [Math.min(path.from.x, path.to.x), Math.max(path.from.x, path.to.x)];
  if (!on.some((r) => r.from <= hi && lo < r.to)) return met;
  // The stretches of [start, end) between them, the longest first among those with room.
  let best: { from: number; to: number } | undefined;
  let at = start;
  for (const to of [...on.map((r) => r.from).sort((a, b) => a - b), end]) {
    const stop = Math.min(to, end);
    if (stop - at > (best === undefined ? 0 : best.to - best.from)) best = { from: at, to: stop };
    at = Math.max(at, ...on.filter((r) => r.from <= to).map((r) => r.to));
  }
  if (best === undefined || best.to - best.from < MIN_STROKE_BOX) return met;
  return vertical ? { ...met, y: best.from, height: best.to - best.from } : { ...met, x: best.from, width: best.to - best.from };
}

/**
 * A node that takes a click (`takesClick`) and `takers`, the rects of its descendants that take a drag touching down on
 * them (`takesDrag`): `pressLane` counts the node pressed by a stroke only when its touch-down lies on none of them.
 * `scrollers`: those of them that take no click themselves, the only ones a lane is searched across.
 */
export interface Clickable {
  readonly node: UiNode;
  readonly takers: readonly Rect[];
  readonly scrollers: readonly Rect[];
}

/**
 * `n` takes a click: Android's `clickable` (types.ts#UiNode.clickable) or a control role
 * (ui-tree/selectors.ts#isInteractive), which is how an iOS source says it — with area, neither `disabled` nor `hidden`
 * (no click reaches those).
 */
const takesClick = (n: UiNode): boolean => rectArea(n.rect) > 0 && n.disabled !== true && n.hidden !== true && (n.clickable === true || isInteractive(n));

/**
 * `n` takes a drag that touches down on it, before a node holding it can take a click: it takes a click itself
 * (`takesClick`), or it scrolls (ui-tree/scroll-containers.ts#scrolls: a scroll view, a web view, a node its source cut
 * its content to) — not `hidden` (WDA's isVisible=0); one of no area needs no test, `containsPoint`
 * holds no point in it.
 */
const takesDrag = (n: UiNode): boolean => takesClick(n) || (n.hidden !== true && scrolls(n));

/** The nodes of `tree` that take a click (`pressLane`, `takesClick`), in tree order, each with its takers. */
function clickablesOf(tree: UiNode): Clickable[] {
  return [...everyNode(tree)].filter(takesClick).map((node) => {
    const takers = [...everyNode(node)].filter((d) => d !== node && takesDrag(d));
    return { node, takers: takers.map((d) => d.rect), scrollers: takers.filter((d) => !takesClick(d)).map((d) => d.rect) };
  });
}

/**
 * The least width, across the stroke, of the lane `pressLane` moves a stroke into: its line then lies TOUCH_SLOP clear
 * of what bounds the lane on either side. But a sideways lane under a node that the gesture band's line ends, which
 * bounds nothing: there more than TOUCH_SLOP holds the line (`pressLane`).
 */
export const MIN_PRESS_LANE = 2 * TOUCH_SLOP;

/**
 * What `pressLane` is asked: the box the stroke is drawn in — the gesture box, or a scroll view's part of it — the
 * gesture box (`screen`), its part clear of the system bands (`StrokeAsk.usable`), the plan's drawing, the direction,
 * the nodes that take a click, what a moved line must not touch down on (`laneOf`), the part of `box` the lanes are
 * searched in when not all of it (`within`), the top line of what
 * covers the box's lower part, and the gesture band's top line (`StrokeAsk.gestureTop`), an edge of the lanes rather
 * than a bound.
 */
interface LaneAsk {
  readonly box: Rect;
  readonly screen: Rect;
  readonly usable: Rect;
  readonly drawn: (over: Rect) => Stroke;
  readonly toward: Direction;
  readonly clickable: readonly Clickable[];
  readonly avoid: readonly Rect[];
  readonly within?: Rect;
  readonly coverTop: number | undefined;
  readonly gestureTop: number | undefined;
}

/**
 * Where `pressLane` draws a stroke: its `box` and `points` — and `pressed`, the node it would press, when no lane keeps
 * it off one; `unsearched` with it when the box is not portrait, so no lane was looked for.
 */
interface PressLane {
  readonly box: Rect;
  readonly points: Stroke;
  readonly pressed?: UiNode;
  readonly unsearched?: true;
}

/** `laneOf`'s answer: `pressLane`'s, with the scroll view of untold axis the stroke goes inside (`view`), when it does. */
interface ViewLane extends PressLane {
  readonly view?: Rect;
}

/**
 * Where a stroke over the plan's `room` is drawn (`planStroke`'s and `planProbe`'s): kept off a node it would press
 * (`pressLane`) over the gesture box whole (no room) and inside a scroll view whose axis the tree does not tell, the
 * line then off what is drawn over it and off the scroll views nested in it told across the stroke; as drawn over the
 * room's box inside one told. Where the stroke as drawn touches down in a scroll view nested in it, the drag is that
 * one's: told along the stroke it takes it, so the stroke stands; of untold axis, the lane is searched inside it only,
 * as a line beside it would stroke another list.
 */
function laneOf(room: StrokeRoom | undefined, ask: Omit<LaneAsk, 'avoid'>): ViewLane {
  if (room === undefined) return pressLane({ ...ask, avoid: [] });
  const stands = { box: ask.box, points: ask.drawn(ask.box) };
  if (room.untold !== true) return stands;
  const way = axisOf(ask.toward);
  const on = room.nested.filter((n) => containsPoint(n.rect, stands.points.from));
  if (on.some((n) => n.axis === way)) return stands;
  const inner = on.filter((n) => n.axis === undefined).sort((a, b) => rectArea(a.rect) - rectArea(b.rect))[0]?.rect;
  const avoid = [...room.over, ...room.nested.filter((n) => n.axis === OTHER_AXIS[way]).map((n) => n.rect)];
  return { ...pressLane({ ...ask, avoid, ...(inner && { within: inner }) }), view: inner ?? room.scrollView };
}

/** Both ends of `stroke`, its touch-down and its lift-off, lie in `rect`. */
const holdsStroke = (rect: Rect, stroke: Stroke): boolean => containsPoint(rect, stroke.from) && containsPoint(rect, stroke.to);

/** `stroke` presses `c`: both its ends lie in `c`'s node, and its touch-down on none of `c`'s takers. */
const presses = (c: Clickable, stroke: Stroke): boolean => holdsStroke(c.node.rect, stroke) && !c.takers.some((r) => containsPoint(r, stroke.from));

/** A stretch of one axis, `to` exclusive. */
interface Span {
  readonly from: number;
  readonly to: number;
}

/** `span` less every one of `holes`: the stretches left, in order. */
function spanLess(span: Span, holes: readonly Span[]): Span[] {
  const left: Span[] = [];
  let at = span.from;
  for (const h of [...holes].sort((a, b) => a.from - b.from)) {
    if (h.from > at) left.push({ from: at, to: Math.min(h.from, span.to) });
    at = Math.max(at, h.to);
  }
  left.push({ from: at, to: span.to });
  return left.filter((l) => l.to > l.from);
}

/**
 * The stroke over `box` — the gesture box whole, no scroll view taken, or the part of a scroll view whose axis the tree
 * does not tell (`StrokeRoom.untold`, ADR 0010's D91 amendment: a LazyRow's card was pressed by each stroke `down`) —
 * its line kept off every node that takes a click
 * (`clickable`, `clickablesOf`) and would be pressed by it (`presses`): both its ends lie in the node, and its
 * touch-down on no descendant of it that takes the drag first (`Clickable.takers`) — the screen box's counterpart of
 * `clearLane`. `drawn` makes the stroke over a box as the plan draws it (its reach, cover and travel cap). Where the
 * stroke drawn over `box` presses none, it stands. Else it is drawn in a lane across the stroke (a vertical stroke's
 * x, a sideways stroke's y), searched inside `usable` and, sideways, above the keyboard line `coverTop`, clear of every
 * such node whose span along the stroke holds both its ends, less the spans across of its scrollers that hold the
 * touch-down along it, the stroke's ends along it unchanged — so no such node is pressed there. Its scrollers, not
 * its takers that take a click: a lane across one of those would touch down on a control (views-password-reveal's
 * Show toggle inside its field, y 1177, would win over the gap between two fields, y 819). A lane is at least
 * MIN_PRESS_LANE wide; its line lies TOUCH_SLOP in from the side a node, a band or the keyboard bounds, or at its
 * middle when both sides are bounded, never nearer the screen's edge than it must. The gesture band's line
 * (`gestureTop`) ends a sideways lane as the screen's edge does, not as a bound: a lane under a node and over the band
 * keeps its line TOUCH_SLOP under the node, and so is a lane when more than TOUCH_SLOP of it lies above the band's line,
 * however much under MIN_PRESS_LANE (a full-width Button ending at 793–815 on the 402x874, band 840: its line at
 * 817–839; ADR 0010's A223 amendment). Of several lanes the one whose line
 * lies farthest from the screen's edges is taken, on a tie the right one (iOS's back swipe starts at the left edge)
 * or, sideways, the upper one. With no lane, `pressed`: the smallest node pressed as first drawn, and the plan refuses
 * the stroke (`StrokeRefusal`'s `clickable`; inside a scroll view, only once one moved nothing, `UntoldPress`). A line
 * moved inside a scroll view touches down on none of `avoid`, but for what the stroke as first drawn touched down on.
 * On a `screen` not taller than wide no lane is searched: the navigation band is
 * read in portrait only (ui-tree/geometry.ts#aboveNavigationBand, a square box not portrait), so `usable` keeps them
 * there, and a lane could lie on the navigation bar at the side (2220x1080's three buttons at x 2112) or the gesture
 * handle (y 1024).
 *
 * Why: measured on the lab's card-tall (averi_lab, API 33; ADR 0010's D89 amendment), the screen box's stroke
 * `540 1776 → 444` ran inside the card T (`127,222 825x1776`, a Compose clickable) and pressed it each time — a Compose
 * clickable fires on lift-off inside its bounds when no scroll container consumed the drag; on `open` the stroke
 * touched down on A and lifted off on nothing, and pressed nothing. So both ends, not the touch-down alone: a stroke
 * with one end off every such node stands as it was. And not a node whose descendant under the touch-down takes the
 * drag: one that takes a click itself (then it is the node asked), or one that scrolls — a web view, a scroll view the
 * plan did not take — whose drag it is, so the click of the node holding it never fires (a fragment root marked
 * clickable over a WebView, a clickable card wrapping one); such a stroke stands, and reaches that content as before.
 * Content a tree marks neither way (a custom gesture scroller) inside a node pressed is not reached by it. Over a
 * scroll view told along the stroke nothing moves: it consumes the drag. On iOS a control's role stands for its
 * click (`clickablesOf`); there too card-tall's T, a Button, was pressed by that stroke, under idb and WDA (ADR 0010's
 * "Measured: iOS"). Clear of the bands: a sideways stroke on the status bar, on the gesture handle or on iOS's home
 * indicator is a system gesture (the handle's and the indicator's go home or switch apps; iOS tells the indicator's
 * zone as `gestureBand`, adapters/types.ts#DeviceScreen, ADR 0010's A201 amendment). The line off the screen's
 * edge: card-tall's lane on the Pixel_3a, 952–1080, has its middle, 1016, in the 82-px right-gesture inset the
 * emulator reports (ADR 0010's D90 amendment); TOUCH_SLOP in from T, 976, it lies outside.
 */
function pressLane({ box, screen: whole, usable, drawn, toward, clickable, avoid, within, coverTop, gestureTop }: LaneAsk): PressLane {
  const points = drawn(box);
  const holding = clickable.filter((c) => presses(c, points)).map((c) => c.node);
  if (holding.length === 0) return { box, points };
  const pressed = holding.reduce((a, b) => (rectArea(b.rect) < rectArea(a.rect) ? b : a));
  if (whole.height <= whole.width) return { box, points, pressed, unsearched: true };
  const vertical = axisOf(toward) === 'vertical';
  const along = (r: Rect): Span => (vertical ? { from: r.y, to: r.y + r.height } : { from: r.x, to: r.x + r.width });
  const across = (r: Rect): Span => (vertical ? { from: r.x, to: r.x + r.width } : { from: r.y, to: r.y + r.height });
  const ends = vertical ? [points.from.y, points.to.y] : [points.from.x, points.to.x];
  const spans = (r: Rect, e: number) => along(r).from <= e && e < along(r).to;
  const blocked = clickable
    .filter((c) => ends.every((e) => spans(c.node.rect, e)))
    .flatMap((c) => spanLess(across(c.node.rect), c.scrollers.filter((r) => spans(r, ends[0])).map(across)))
    .concat(avoid.filter((r) => spans(r, ends[0]) && !containsPoint(r, points.from)).map(across))
    .sort((a, b) => a.from - b.from);
  const screen = across((within && rectIntersection(box, within)) ?? box);
  const start = Math.max(screen.from, across(usable).from);
  const end = Math.min(screen.to, across(usable).to, vertical ? Number.POSITIVE_INFINITY : (coverTop ?? Number.POSITIVE_INFINITY));
  // Each stretch of [start, end) between them at least MIN_PRESS_LANE wide, with its line. `to` is exclusive: a line
  // after a node lies TOUCH_SLOP past its end, 25 px from its last pixel; one before it TOUCH_SLOP short of its first.
  const lanes: { from: number; to: number; line: number }[] = [];
  let at = start;
  for (const b of [...blocked, { from: end, to: end }]) {
    const stop = Math.min(b.from, end);
    // The gesture band's line ends a sideways lane as the screen's edge does (A201): a lane it ends keeps its line
    // TOUCH_SLOP under the node above, where it lay before the band was told — so it needs only room for that line
    // above the band's (A223), not MIN_PRESS_LANE: the band is no node the line must keep TOUCH_SLOP from.
    const endedByBand = !vertical && stop === gestureTop;
    if (endedByBand ? stop - at > TOUCH_SLOP : stop - at >= MIN_PRESS_LANE) {
      const boundBefore = at > screen.from;
      const boundAfter = stop < screen.to && !endedByBand;
      const line = boundBefore && boundAfter ? Math.round((at + stop) / 2) : boundBefore ? at + TOUCH_SLOP : stop - TOUCH_SLOP;
      lanes.push({ from: at, to: stop, line });
    }
    at = Math.max(at, b.to);
  }
  if (lanes.length === 0) return { box, points, pressed };
  const margin = (line: number) => Math.min(line - screen.from, screen.to - line);
  const { from, to, line } = lanes.reduce((a, b) => (margin(b.line) > margin(a.line) || (margin(b.line) === margin(a.line) && vertical) ? b : a));
  // The box centred on the line: `drawn` strokes along a box's middle.
  const half = Math.min(line - from, to - line);
  const lane = vertical ? { ...box, x: line - half, width: 2 * half } : { ...box, y: line - half, height: 2 * half };
  return { box: lane, points: drawn(lane) };
}

/**
 * The top edge of the highest of `over` — nodes drawn over a scroll view — that the scroll view's stroke box `box`
 * must be cut above for a stroke toward `toward` (the floating tab bar: `strokeRoom`), or undefined. `box` is judged as
 * the stroke is drawn: above a keyboard whose top edge is `coverTop`, when one is up (the list `0,825 1080x1395`
 * under a keyboard at 1300 with a bar `0,1150 1080x150` sitting on it: the bar's top is above the LIST's centre,
 * 1522, so the cut stayed 1300 and the touch-down, 1206, landed on the bar; above the keyboard the box is 825–1300
 * and the bar lies in its lower half). Only a CONTENT-DOWN stroke is cut: it touches down at 0.8 of the box, in its
 * lower half, and the touch-down is all that matters (a gesture belongs to the view the finger first touches,
 * swipe.ts#swipeVectorAbove); a content-up stroke touches down at 0.2 and only lifts off down there, so a cut would
 * only take a third of its reach (1104 → 1942 would become 1104 → 1638 under the measured bar, more strokes against
 * the 15 s budget) for nothing. A sideways stroke is not cut either: its touch-down lies off the centre line on the
 * box's middle row, which this rule does not model (a carousel under a bar: unmeasured).
 *
 * The node cut for is one that the STROKE'S LINE crosses (its rect spans x = the box's centre, where `swipeVector`
 * draws a vertical stroke — a FAB in the corner takes no touch-down, and cutting for it would only shorten the stroke)
 * and whose TOP lies in the box's LOWER HALF, below its centre and above its bottom (the keyboard's top, when one is
 * up), where the touch-down is. Everything below that top is then treated as covered, the keyboard's rule
 * (`swipeVectorAbove`): its width and height are not read — the measured bar's host is 948 of 1080 wide and stops 132
 * px above the screen's bottom, so "spans the box" or "reaches its bottom" would both have missed it. The lower half
 * and no higher: a cut there leaves at least half the box, so the stroke keeps a list's length, never a sliver's —
 * the rule below cuts higher only for a node the finger would land on, and never below a third of the box.
 *
 * And then a node over the TOUCH-DOWN, wherever its top lies: the stroke's would-be touch-down under the cut so far
 * (`fullStroke`, `scrollStroke`'s own) inside a node of `over` is cut above the highest such node, and the touch-down
 * placed again, until it lies on none: a short list `0,1550 1080x670` under the measured bar's host `66,1840 948x248` —
 * the host's top above the list's centre, 1885 — touched down at 2086, on the host, and is cut to 1840, touching down
 * at 1782. All or nothing: when a cut would leave less than TOUCH_DOWN_CUT_FLOOR of the box (part above the keyboard)
 * or MIN_STROKE_BOX, none of this rule's cuts is made and the lower-half rule's stands — a partial cut would only
 * shorten a stroke that still lands on a node. Such a node covers most of the box: a transparent wrapper, where the
 * uncut stroke scrolls, or a sheet over the content, where the target the stroke is for lies under it anyway; the
 * stroke is drawn uncut, and a fast fail names the node (`touchedOn` names a node over the stroked scroll view — a cut
 * to no room would hand the stroke to an outer scroll view or the screen box and lose that sentence). The lower-half
 * rule stays first, so every cut it makes stands; this one only cuts higher, and only when the finger would land on a
 * node. The loop ends: the touch-down lies above the cut so far (`swipeVectorAbove`'s clearance), so each cut is a
 * node's top strictly higher than the last.
 *
 * Not cut, stated: a node drawn over the box's UPPER half (a floating header) clear of the touch-down, where a
 * content-up stroke touches down at 0.2 of the box — the cut models a cover from below only, as the keyboard's does;
 * that fast fail names the node (`touchedOn`), but a `fully: true` probe toward a top edge that touched down on one
 * and moved nothing is still reported checked (a residual: the probe's stop is not the fast fail).
 */
function overlayTop(box: Rect, over: readonly Rect[], toward: Direction, coverTop?: number): number | undefined {
  if (toward !== 'down') return undefined;
  const cx = Math.round(box.x + box.width / 2);
  const bottom = Math.min(box.y + box.height, coverTop ?? Number.POSITIVE_INFINITY);
  const tops = over.filter((r) => r.x <= cx && cx < r.x + r.width && r.y > (box.y + bottom) / 2 && r.y < bottom).map((r) => r.y);
  const lowerHalf = tops.length === 0 ? undefined : Math.min(...tops);
  // Then the touch-down as it would be drawn under that cut: a node over it is cut above — all of them, or none.
  const floor = Math.max(MIN_STROKE_BOX, (bottom - box.y) * TOUCH_DOWN_CUT_FLOOR);
  let drawn = lowerHalf;
  for (;;) {
    const at = fullStroke(box, toward, drawn ?? coverTop).from;
    const under = over.filter((r) => containsPoint(r, at)).map((r) => r.y);
    if (under.length === 0) return drawn;
    const cut = Math.min(...under);
    if (cut - box.y < floor) return lowerHalf;
    drawn = cut;
  }
}
