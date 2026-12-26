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
 * A gesture belongs to the view the finger first touches: hence the rules on where a stroke touches down
 * (docs/adr/0010).
 */

/**
 * A later read that lost this rect (the list moved) keeps `over` and `axes`, or its stroke would ignore what is drawn
 * over it.
 */
interface ScrollView {
  rect: Rect;
  over: readonly Rect[];
  axes: ScrollAxes | undefined;
  /** The axis is not the tree's word: idb's region, or a target's row. */
  untold?: true;
}

declare const opaque: unique symbol;

export interface StrokeMemory {
  readonly [opaque]: 'stroke-plan';
}

interface Memory {
  readonly target: readonly ScrollView[] | undefined;
  readonly named: ScrollView | undefined;
  readonly row: TargetRow | undefined;
  /** For the stroke of a round whose tree did not read. */
  readonly last: readonly ScrollView[];
  readonly keyboard: KeyboardUp | undefined;
  /** Undefined: none sent, or the last one went over the gesture box whole. */
  readonly strokedOver: Rect | undefined;
  readonly chosen: Rect | undefined;
  readonly chosenAt: Point | undefined;
  readonly touchDowns: readonly Point[];
  /** The candidates along the stroke judged without room before the fallback took one across it. */
  readonly roomless: readonly Rect[];
  readonly clickable: readonly Clickable[];
  readonly strokedPress: UntoldPress | undefined;
  readonly chosenPress: UntoldPress | undefined;
  /** `perPoint`: how far the target moved per point of finger travel. */
  readonly carry: { readonly strokedOver: Rect | undefined; readonly perPoint: number } | undefined;
}

interface TargetRow {
  readonly y: number;
  readonly height: number;
}

const untoldView = (rect: Rect, axis: ScrollAxis): ScrollView => ({ rect: { ...rect }, over: [], axes: { axis, nested: [] }, untold: true });

const open = (m: StrokeMemory): Memory => m as unknown as Memory;
const close = (m: Memory): StrokeMemory => m as unknown as StrokeMemory;

export function startStrokes(): StrokeMemory {
  return close({ target: undefined, named: undefined, row: undefined, last: [], keyboard: undefined, strokedOver: undefined, chosen: undefined, chosenAt: undefined, touchDowns: [], roomless: [], clickable: [], strokedPress: undefined, chosenPress: undefined, carry: undefined });
}

export function nameScrollView(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene'>, rect: Rect): StrokeMemory {
  return close({ ...open(memory), named: scrollViewOn(facts, { ...rect }) });
}

export interface SeenRead {
  readonly facts: Pick<TreeFacts, 'scene'>;
  readonly keyboard: KeyboardUp | undefined;
  readonly target: UiNode | undefined;
  readonly region?: ScrollRegion;
}

export interface ScrollRegion {
  readonly rect: Rect;
  readonly axis: ScrollAxis;
}

/** Room is judged by each plan, not here: a stroke turned round, or a keyboard gone, changes it. */
export function seeRead(memory: StrokeMemory, { facts, keyboard, target, region }: SeenRead): StrokeMemory {
  const m = open(memory);
  if (target === undefined) return close({ ...m, keyboard });
  const views = facts.scene.clips.scrollViewsOf(target);
  if (views.told) return close({ ...m, keyboard, target: views.views.map((v) => scrollViewOn(facts, { ...v.rect })) });
  const row = { y: target.rect.y, height: target.rect.height };
  return close({ ...m, keyboard, row, target: region === undefined ? [] : [untoldView(region.rect, region.axis)] });
}

export interface StrokeAsk {
  readonly toward: Direction;
  readonly reach: number;
  readonly gesture: Rect | undefined;
  readonly read: { readonly facts: Pick<TreeFacts, 'tree' | 'scene' | 'mainScroller'>; readonly target: UiNode | undefined } | undefined;
  readonly still?: StillNeeds;
  /** idb only: a stroke moving content the way that made the motion region keeps the gesture box. */
  readonly screenBox?: true;
  readonly kind: StrokeKind;
  /** The gesture box less the system and gesture bands. */
  readonly usable?: Rect;
  /** The top y of iOS's home indicator zone: no stroke touches down at or below it. */
  readonly gestureTop?: number;
  /** The tree is as it was before the last stroke, and no stroke of the call has changed it. */
  readonly unmoved?: boolean;
}

const coverLine = (keyboardTop: number | undefined, gestureTop: number | undefined): number | undefined =>
  keyboardTop === undefined ? gestureTop : gestureTop === undefined ? keyboardTop : Math.min(keyboardTop, gestureTop);

const touchDownOf = (plan: StrokePlan | ProbePlan): Point | undefined => (plan.of === 'send' ? plan.stroke.points.from : plan.of === 'hold' ? plan.presented.touchDown : undefined);

/**
 * Drawn above the zone only when the touch-down lies in it: the zone covers nothing of the app, so the line on every
 * stroke would only shorten them.
 */
function aboveGestureLine<Plan extends StrokePlan | ProbePlan>(gestureTop: number | undefined, plan: (line: number | undefined) => Plan): Plan {
  const plain = plan(undefined);
  const at = touchDownOf(plain);
  return gestureTop === undefined || at === undefined || at.y < gestureTop ? plain : plan(gestureTop);
}

export type StrokeKind = 'full' | 'paced' | 'feeler';

/**
 * Points and ms. A swipe-dismissable sheet springs back from this stroke, where the full one dismisses it (ADR 0018).
 */
export const FEELER = { maxTravel: 160, durationMs: 600 } as const;

/**
 * Unpaced, a full stroke flings idb's flat list past every row the read before listed, which reads as a changed screen
 * (ADR 0018).
 */
export const PACED = { ptPerS: 349, minDurationMs: SWIPE_DEFAULT_MS } as const;

const pacedMs = (travel: number): number => Math.max(PACED.minDurationMs, Math.ceil((travel / PACED.ptPerS) * 1000));

export interface PlannedStroke {
  toward: Direction;
  reach: number;
  coverTop?: number;
  box: Rect;
  maxTravel?: number;
  points: Stroke;
  kind: StrokeKind;
  durationMs?: number;
}

export interface PresentedTouchDown extends PresentedPress {
  readonly touchDown: Point;
}

export type StrokePlan =
  | StrokeToSend
  | ({ readonly memory: StrokeMemory } & (
      | { readonly of: 'noBox' }
      | { readonly of: 'hold'; readonly presented: PresentedTouchDown }
      | { readonly of: 'refuse'; readonly refused: StrokeRefusal }
    ));

export interface StrokeToSend {
  readonly of: 'send';
  readonly stroke: PlannedStroke;
  readonly memory: StrokeMemory;
}

export type StrokeRefusal =
  | ({ readonly of: 'noRoom' } & NamedNoRoom)
  | ({ readonly of: 'across' } & AcrossOnly)
  | ({ readonly of: 'clickable' } & ClickableUnder)
  | ({ readonly of: 'zone' } & InZone);

export interface InZone {
  readonly rect: Rect;
  readonly toward: Direction;
  readonly line: number;
}

/** `unsearched`: the box is not taller than wide, so no lane was looked for, not that none was found. */
export interface ClickableUnder {
  readonly node: QuotedNode;
  readonly toward: Direction;
  readonly unsearched?: { readonly width: number; readonly height: number };
  readonly unmoved?: UntoldPress;
}

export interface UntoldPress {
  readonly node: QuotedNode;
  readonly view: Rect;
  readonly toward: Direction;
}

export interface AcrossOnly {
  readonly rect: Rect;
  readonly axis: ScrollAxis;
  readonly toward: Direction;
  readonly roomless: readonly Rect[];
  readonly unfound?: true;
}

export type RoomSide = RoomMeasure['side'];

export type RoomMeasure<Line extends { readonly lineY: number } = { readonly lineY: number }> = RoomMeasureAs<'line', Line>;

type RoomMeasureAs<Key extends string, Line> = { readonly room: number } & (
  | ({ readonly side: 'height' | 'width'; readonly floor: typeof MIN_STROKE_BOX } & { readonly [K in Key]?: Line })
  | ({ readonly side: 'height above the line'; readonly floor: typeof TOUCH_SLOP } & { readonly [K in Key]: Line })
);

export type NamedNoRoom = { readonly rect: Rect; readonly toward: Direction } & RoomMeasureAs<'keyboard', KeyboardUp>;

export function planStroke(memory: StrokeMemory, ask: StrokeAsk): StrokePlan {
  return aboveGestureLine(ask.gestureTop, (line) => planAbove(memory, ask, line));
}

function planAbove(memory: StrokeMemory, { toward, reach: turnsReach, gesture, read, still, screenBox, kind, usable, gestureTop: askedTop, unmoved }: StrokeAsk, gestureTop: number | undefined): StrokePlan {
  const m = open(memory);
  const candidates = candidatesOf(m, read?.facts, toward);
  const kept = coverLine(m.keyboard?.lineY, gestureTop);
  const over = [...(screenBox === true ? [] : candidates), ...rowOf(m.row, gesture, toward, kept)];
  const room = strokeRoom(gesture, over, toward, kept, 'any axis');
  const planned: Memory = {
    ...m,
    last: candidates,
    ...(read !== undefined && { clickable: clickablesOf(read.facts.tree) }),
    ...(m.target !== undefined && read !== undefined && { target: candidates }),
    ...(m.target === undefined && m.named !== undefined && read !== undefined && { named: candidates[0] }),
  };
  const unchosen = (): StrokeMemory => close({ ...planned, chosen: undefined, chosenAt: undefined, chosenPress: undefined, roomless: [] });
  const refuse = (refused: StrokeRefusal): StrokePlan => ({ of: 'refuse', refused, memory: unchosen() });
  // Refused, not drawn over another box: that would move content that does not hold the target.
  if (gestureTop !== undefined && m.target !== undefined) {
    const plain = strokeRoom(gesture, [...(screenBox === true ? [] : candidates), ...rowOf(m.row, gesture, toward, m.keyboard?.lineY)], toward, m.keyboard?.lineY, 'any axis');
    const lost = plain !== undefined && plain.scrollView !== room?.scrollView && candidates.some((c) => c.rect === plain.scrollView);
    if (lost) return refuse({ of: 'zone', rect: { ...plain.scrollView }, toward, line: gestureTop });
  }
  if (room?.roomless !== undefined && room.untold !== true && innerAlong(read?.facts, room.scrollView, toward) === undefined) {
    return refuse({ of: 'across', rect: { ...room.scrollView }, axis: OTHER_AXIS[axisOf(toward)], toward, roomless: room.roomless, ...(m.target === undefined && { unfound: true as const }) });
  }
  // The gesture box whole may touch down on another scroll view than the one named.
  if (room === undefined && gesture !== undefined && screenBox !== true && m.target === undefined && m.named !== undefined) {
    return refuse({ of: 'noRoom', ...roomOfNamed(m.named.rect, gestureTop === undefined ? gesture : { ...gesture, height: gestureTop - gesture.y }, toward, m.keyboard) });
  }
  const box = room?.box ?? gesture;
  if (box === undefined) return { of: 'noBox', memory: unchosen() };
  const coverTop = room === undefined ? kept : room.coverTop;
  const reach = carryReach(carryOver(m.carry, room?.scrollView), still, strokeLength(fullStroke(box, toward, coverTop)), turnsReach);
  const feeler = kind === 'feeler' ? FEELER : undefined;
  const drawn = (over: Rect): Stroke => scrollStroke({ toward, reach, ...(coverTop !== undefined && { coverTop }), box: over, ...(feeler !== undefined && { maxTravel: feeler.maxTravel }) });
  const lane = laneOf(room, { box, screen: gesture ?? box, usable: usable ?? box, drawn, toward, clickable: planned.clickable, coverTop, gestureTop: askedTop });
  const points = lane.points;
  const remembered = close({ ...planned, chosen: room === undefined ? undefined : { ...room.scrollView }, chosenAt: { ...points.from }, chosenPress: untoldPress(lane, toward), roomless: room?.roomless ?? [] });
  const press = read?.facts.scene.presentedAt(points.from, read.target);
  if (press !== undefined) return { of: 'hold', presented: { ...press, touchDown: points.from }, memory: remembered };
  // The first such stroke is sent: a list along it takes the drag, and no click fires. One that moved nothing is not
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

const untoldPress = ({ pressed, view }: ViewLane, toward: Direction): UntoldPress | undefined =>
  view === undefined || pressed === undefined ? undefined : { node: quoted(pressed), view: { ...view }, toward };

/**
 * Clips.axesOf answers for the outer of two scroll views of one rect: a ViewPager, told horizontal, over the vertical
 * list that takes the drag.
 */
function innerAlong(facts: Pick<TreeFacts, 'scene'> | undefined, rect: Rect, toward: Direction): Pick<ScrollAxes, 'axis'> | undefined {
  const across = OTHER_AXIS[axisOf(toward)];
  return facts?.scene.clips.scrollViewsOn(rect, () => false).find(({ node, axis }) => sameRect(node.rect, rect) && axis !== across);
}

export function axesAlong(facts: Pick<TreeFacts, 'scene'>, rect: Rect, toward: Direction): ScrollAxes | undefined {
  const axes = facts.scene.clips.axesOf(rect);
  const inner = axes?.axis === OTHER_AXIS[axisOf(toward)] ? innerAlong(facts, rect, toward) : undefined;
  return axes === undefined || inner === undefined ? axes : { ...axes, axis: inner.axis };
}

/**
 * idb lists no scroll view, but a horizontal scroller holding the target spans its row, so a sideways stroke there
 * lands on it.
 */
function rowOf(row: TargetRow | undefined, gesture: Rect | undefined, toward: Direction, keyboardTop: number | undefined): ScrollView[] {
  if (row === undefined || gesture === undefined || axisOf(toward) !== 'horizontal') return [];
  const top = Math.max(row.y, gesture.y);
  const height = sidewaysHeight(top, Math.min(row.y + row.height, gesture.y + gesture.height), keyboardTop);
  if (height === 0) return [];
  return [untoldView({ x: gesture.x, y: top, width: gesture.width, height }, 'horizontal')];
}

/**
 * A stroke on the keys may swipe-type into the focused field: a strip the keyboard line cuts needs TOUCH_SLOP above it,
 * an uncut one may be however thin.
 */
function sidewaysHeight(top: number, bottom: number, keyboardTop: number | undefined): number {
  const cut = keyboardTop !== undefined && keyboardTop <= bottom;
  const height = (cut ? keyboardTop : bottom) - top;
  return cut && height < TOUCH_SLOP ? 0 : Math.max(0, height);
}

export function roomAlong<Line extends { readonly lineY: number }>(met: Rect | undefined, toward: Direction, line: Line | undefined): RoomMeasure<Line> {
  const vertical = axisOf(toward) === 'vertical';
  if (met === undefined) return { side: vertical ? 'height' : 'width', room: 0, floor: MIN_STROKE_BOX };
  const bottom = met.y + met.height;
  if (vertical) {
    if (line === undefined || line.lineY >= bottom) return { side: 'height', room: met.height, floor: MIN_STROKE_BOX };
    return { side: 'height', room: Math.max(0, line.lineY - met.y), floor: MIN_STROKE_BOX, line };
  }
  if (sidewaysHeight(met.y, bottom, line?.lineY) > 0) return { side: 'width', room: met.width, floor: MIN_STROKE_BOX };
  if (line === undefined || line.lineY > bottom) return { side: 'width', room: 0, floor: MIN_STROKE_BOX };
  return { side: 'height above the line', room: Math.max(0, line.lineY - met.y), floor: TOUCH_SLOP, line };
}

function roomOfNamed(rect: Rect, gesture: Rect, toward: Direction, keyboard: KeyboardUp | undefined): NamedNoRoom {
  const measure = roomAlong(rectIntersection(gesture, rect), toward, keyboard);
  if (measure.side === 'height above the line') {
    return { rect: { ...rect }, toward, side: measure.side, room: measure.room, floor: measure.floor, keyboard: measure.line };
  }
  return { rect: { ...rect }, toward, side: measure.side, room: measure.room, floor: measure.floor, ...(measure.line !== undefined && { keyboard: measure.line }) };
}

/** Only for a plan whose stroke was sent: after a held or refused one the stroke before it stays the last. */
export function strokeSent(memory: StrokeMemory): StrokeMemory {
  const m = open(memory);
  return close({ ...m, strokedOver: m.chosen === undefined ? undefined : { ...m.chosen }, strokedPress: m.chosenPress, touchDowns: m.chosenAt === undefined ? m.touchDowns : [...m.touchDowns, m.chosenAt] });
}

export interface ProbeAsk {
  readonly toward: Direction;
  readonly reach: number;
  readonly maxTravel: number;
  readonly gesture: Rect | undefined;
  readonly facts: Pick<TreeFacts, 'tree' | 'scene'>;
  readonly scrollViews: readonly Rect[];
  readonly keyboardTop: number | undefined;
  readonly gestureTop?: number;
  readonly usable?: Rect;
}

export type ProbePlan = StrokeToSend | { readonly of: 'refuse'; readonly why: 'axis' | 'room' };

/** Never over the gesture box whole: a probe off the scroll view moves nothing, which would read as nothing cut. */
export function planProbe(memory: StrokeMemory, ask: ProbeAsk): ProbePlan {
  return aboveGestureLine(ask.gestureTop, (line) => probeAbove(memory, ask, line));
}

function probeAbove(memory: StrokeMemory, { toward, reach, maxTravel, gesture, facts, scrollViews, keyboardTop, usable, gestureTop: askedTop }: ProbeAsk, gestureTop: number | undefined): ProbePlan {
  const candidates = scrollViews.map((rect): ScrollView => ({ ...scrollViewOn(facts, rect), axes: axesAlong(facts, rect, toward) }));
  if (candidates.length > 0 && candidates.every((c) => acrossOnly(c, toward))) return { of: 'refuse', why: 'axis' };
  const room = strokeRoom(gesture, candidates, toward, coverLine(keyboardTop, gestureTop), 'none');
  if (room === undefined) return { of: 'refuse', why: 'room' };
  const { coverTop } = room;
  const drawn = (over: Rect): Stroke => scrollStroke({ toward, reach, ...(coverTop !== undefined && { coverTop }), box: over, maxTravel });
  const clickable = room.untold === true ? clickablesOf(facts.tree) : [];
  const lane = laneOf(room, { box: room.box, screen: gesture ?? room.box, usable: usable ?? room.box, drawn, toward, clickable, coverTop, gestureTop: askedTop });
  const { box, points } = lane;
  return {
    of: 'send',
    stroke: { toward, reach, ...(coverTop !== undefined && { coverTop }), box: { ...box }, maxTravel, points, kind: 'full' },
    memory: close({ ...open(memory), chosen: { ...room.scrollView }, chosenAt: { ...points.from }, chosenPress: untoldPress(lane, toward) }),
  };
}

export interface TouchedOn {
  at: Point;
  on: QuotedNode;
  container: Rect;
}

export function touchedOn(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene'>, drawn: Stroke | undefined): TouchedOn | undefined {
  const { strokedOver: container } = open(memory);
  if (container === undefined || drawn === undefined) return undefined;
  const on = facts.scene.order.drawnOverAt(container, drawn.from);
  if (on === undefined) return undefined;
  return { at: { ...drawn.from }, on: quoted(on), container };
}

export interface StrokedAcross {
  readonly rect: Rect;
  readonly axis: ScrollAxis;
  /** `targetRead`: the target's own scroll views were the candidates, so a `within` naming `view` would be ignored. */
  readonly along?: { readonly view: QuotedNode; readonly noRoom?: true; readonly targetRead?: true };
}

export function strokedAcross(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene' | 'reading'>, toward: Direction, screen: Rect): StrokedAcross | undefined {
  const { strokedOver, roomless, target } = open(memory);
  if (strokedOver === undefined) return undefined;
  const way = axisOf(toward);
  const axis = axesAlong(facts, strokedOver, toward)?.axis;
  if (axis === undefined || axis === way) return undefined;
  const along = alongOf(facts, way, screen, roomless, target !== undefined);
  return { rect: strokedOver, axis, ...(along !== undefined && { along }) };
}

export function acrossUnstroked({ rect, axis, toward, roomless, unfound }: AcrossOnly, facts: Pick<TreeFacts, 'scene' | 'reading'>, screen: Rect): StrokedAcross {
  const along = alongOf(facts, axisOf(toward), screen, roomless, unfound !== true);
  return { rect: { ...rect }, axis, ...(along !== undefined && { along }) };
}

function alongOf(facts: Pick<TreeFacts, 'scene' | 'reading'>, way: ScrollAxis, screen: Rect, roomless: readonly Rect[], targetRead: boolean): StrokedAcross['along'] {
  const [view] = toldLargestFirst(facts, way, screen);
  if (view === undefined) return undefined;
  const judged = roomless.some((r) => sameRect(r, view.rect));
  return { view: quoted(view), ...(judged && { noRoom: true as const }), ...(targetRead && { targetRead: true as const }) };
}

export interface StrokedBeside {
  readonly axis: ScrollAxis;
  readonly strokedOver?: Rect;
  readonly at?: Point;
  readonly landed?: Rect;
  readonly others: readonly QuotedNode[];
}

const toldLargestFirst = (facts: Pick<TreeFacts, 'scene' | 'reading'>, way: ScrollAxis, screen: Rect): UiNode[] =>
  [...facts.scene.clips.toldOn(way, screen, facts.reading.ofKeyboard)].sort((a, b) => rectArea(b.rect) - rectArea(a.rect));

export function strokedBeside(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene' | 'reading'>, toward: Direction, screen: Rect): StrokedBeside | undefined {
  const { target, strokedOver, touchDowns } = open(memory);
  if (target !== undefined) return undefined;
  const way = axisOf(toward);
  const axis = strokedOver === undefined ? undefined : axesAlong(facts, strokedOver, toward)?.axis;
  if (axis !== undefined && axis !== way) return undefined;
  const told = toldLargestFirst(facts, way, screen);
  const others = told.filter((n) => !touchDowns.some((p) => containsPoint(n.rect, p)));
  if (others.length === 0) return undefined;
  if (strokedOver !== undefined) return { axis: way, strokedOver, others: others.map(quoted) };
  const at = touchDowns.at(-1);
  const landed = at === undefined ? undefined : told.filter((n) => containsPoint(n.rect, at)).at(-1);
  return { axis: way, ...(at !== undefined && { at: { ...at } }), ...(landed !== undefined && { landed: { ...landed.rect } }), others: others.map(quoted) };
}

export function strokedContent(memory: StrokeMemory, facts: Pick<TreeFacts, 'scene'>, toward: Direction): ListedContent | undefined {
  const { strokedOver } = open(memory);
  return strokedOver === undefined ? undefined : facts.scene.clips.contentToward(strokedOver, EDGE_TOWARD[toward]);
}

/**
 * The largest sample is kept: a read mid-fling understates one, and a stroke too short costs one more stroke where one
 * too long costs a turn (docs/adr/0021).
 */
export function carried(memory: StrokeMemory, { moved, drawn }: { moved: number; drawn: Stroke }): StrokeMemory {
  const travel = strokeLength(drawn);
  if (moved <= 0 || travel < 2 * TOUCH_SLOP || moved > CARRY_CEILING * travel) return memory;
  const m = open(memory);
  const kept = carryOver(m.carry, m.strokedOver) ?? 0;
  return close({ ...m, carry: { strokedOver: m.strokedOver === undefined ? undefined : { ...m.strokedOver }, perPoint: Math.max(kept, moved / travel) } });
}

/** Per scroll view: a fling is that scroll view's own. */
function carryOver(carry: Memory['carry'], strokedOver: Rect | undefined): number | undefined {
  if (carry === undefined) return undefined;
  const same = carry.strokedOver === undefined || strokedOver === undefined ? carry.strokedOver === strokedOver : sameRect(carry.strokedOver, strokedOver);
  return same ? carry.perPoint : undefined;
}

/**
 * Flings were measured to carry 2.1 to 2.8 per point of travel; a sample past this is no fling (content inserted, a
 * match renamed in place).
 */
export const CARRY_CEILING = 4;

/** Per point of finger travel: the most a first WDA fling was measured to carry, at 300 ms (docs/adr/0021). */
export const UNMEASURED_CARRY = 2.8;

/**
 * Points: the shortest drag a fling was measured at. Below it the carry is not proportional to the drag
 * (docs/adr/0021).
 */
export const UNMEASURED_MIN_DRAG = 108;

/**
 * A sample is read mid-fling, so it is taken as the least a stroke carries, the unmeasured carry as the most. The
 * travel never falls short of the window's near edge at the sample: strokes at the floor length swing past a narrow
 * window until the budget is spent (docs/adr/0021).
 */
function carryReach(measured: number | undefined, still: StillNeeds | undefined, full: number, reach: number): number {
  if (still === undefined || full <= 0) return reach;
  const most = still.unmeasured?.carry ?? UNMEASURED_CARRY;
  const top = Math.max(measured ?? most, most);
  if (top * full * reach <= still.slack) return reach;
  if (measured === undefined) {
    return Math.min(reach, Math.max(still.needs / most / full, (still.unmeasured?.minDrag ?? UNMEASURED_MIN_DRAG) / full));
  }
  const travel = Math.max(still.needs / ((measured + top) / 2), (still.needs - still.slack / 2) / measured);
  return Math.min(reach, travel / full);
}

const scrollViewOn = (facts: Pick<TreeFacts, 'scene'>, rect: Rect): ScrollView => ({ rect, over: overIn(facts, rect) ?? [], axes: facts.scene.clips.axesOf(rect) });

const overIn = (facts: Pick<TreeFacts, 'scene'>, rect: Rect): Rect[] | undefined => facts.scene.order.drawnOver(rect)?.map((n) => ({ ...n.rect }));

/**
 * Nested scroll views told along the stroke come before those of unknown axis: a chips row above a larger feed is the
 * one a sideways stroke is for.
 */
function candidatesOf(m: Memory, facts: Pick<TreeFacts, 'scene' | 'mainScroller'> | undefined, toward: Direction): readonly ScrollView[] {
  if (facts === undefined) return m.last;
  const refreshed = ({ rect, over, axes, untold }: ScrollView): ScrollView => {
    const told = facts.scene.clips.axesOf(rect);
    return { rect, over: overIn(facts, rect) ?? over, axes: told ?? axes, ...(told === undefined && untold === true && { untold }) };
  };
  if (m.target !== undefined) return m.target.map(refreshed);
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

function scrollStroke(step: { toward: Direction; reach: number; coverTop?: number; box: Rect; maxTravel?: number }): Stroke {
  const { toward, reach, coverTop, box, maxTravel } = step;
  const side = axisOf(toward) === 'vertical' ? box.height : box.width;
  const stroke = shortenStroke(fullStroke(box, toward, coverTop), reach, side);
  const travel = strokeLength(stroke);
  return maxTravel === undefined || travel <= maxTravel ? stroke : shortenStroke(stroke, maxTravel / travel, side);
}

function fullStroke(box: Rect, toward: Direction, coverTop?: number): Stroke {
  return coverTop === undefined ? swipeVector(box, toward, 'content') : swipeVectorAbove(box, coverTop, toward, 'content');
}

/**
 * Under this the full stroke, 60 % of the side, is shorter than twice TOUCH_SLOP: a tap. A literal, so that
 * `RoomMeasure` can type its floor.
 */
export const MIN_STROKE_BOX = 80;

function roomIn(met: Rect, toward: Direction, coverTop?: number): Rect | undefined {
  const { room, floor } = roomAlong(met, toward, coverTop === undefined ? undefined : { lineY: coverTop });
  return room >= floor ? met : undefined;
}

/**
 * A node that would leave less is likely a transparent wrapper or a sheet: a cut for it would leave a sliver of a
 * stroke where the uncut one may scroll.
 */
export const TOUCH_DOWN_CUT_FLOOR = 1 / 3;

interface StrokeRoom {
  scrollView: Rect;
  box: Rect;
  coverTop?: number;
  roomless?: readonly Rect[];
  untold?: true;
  over: readonly Rect[];
  nested: readonly NestedScrollView[];
}

function strokeRoom(box: Rect | undefined, candidates: readonly ScrollView[], toward: Direction, coverTop: number | undefined, otherwise: 'any axis' | 'none'): StrokeRoom | undefined {
  if (box === undefined) return undefined;
  const along = candidates.filter((c) => !acrossOnly(c, toward));
  const room = roomAmong(box, along, toward, coverTop);
  if (room !== undefined || otherwise !== 'any axis' || along.length === candidates.length) return room;
  const across = roomAmong(box, candidates, toward, coverTop);
  return across === undefined ? undefined : { ...across, roomless: along.map(({ rect }) => rect) };
}

/**
 * A lane left without room by what is drawn over it falls back to the whole candidate, never to an outer scroll view.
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

function roomOver(box: Rect, over: readonly Rect[], toward: Direction, coverTop: number | undefined): Pick<StrokeRoom, 'box' | 'coverTop'> | undefined {
  const drawn = overlayTop(box, over, toward, coverTop);
  const top = drawn === undefined ? coverTop : Math.min(drawn, coverTop ?? drawn);
  const room = roomIn(box, toward, top);
  return room === undefined ? undefined : { box: room, ...(top !== undefined && { coverTop: top }) };
}

const acrossOnly = ({ axes }: ScrollView, toward: Direction): boolean => axes?.axis !== undefined && axes.axis !== axisOf(toward);

/**
 * A carousel touched down on by a vertical drag hands the list around it little of the drag, if any.
 * docs/bugs/2026-10-16-lab-ios-wda-scroll-until-strokes-beside-the-targets-scroll-view.md
 */
function clearLane(met: Rect, axes: ScrollAxes | undefined, toward: Direction, coverTop: number | undefined): Rect {
  const vertical = axisOf(toward) === 'vertical';
  const across = vertical ? 'horizontal' : 'vertical';
  const path = fullStroke(met, toward, coverTop);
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

/** `takers`: the descendants that take a drag touching down on them; `scrollers`: those of them that take no click. */
export interface Clickable {
  readonly node: UiNode;
  readonly takers: readonly Rect[];
  readonly scrollers: readonly Rect[];
}

/** iOS sources tell no `clickable`: a control's role stands for it. */
const takesClick = (n: UiNode): boolean => rectArea(n.rect) > 0 && n.disabled !== true && n.hidden !== true && (n.clickable === true || isInteractive(n));

const takesDrag = (n: UiNode): boolean => takesClick(n) || (n.hidden !== true && scrolls(n));

function clickablesOf(tree: UiNode): Clickable[] {
  return [...everyNode(tree)].filter(takesClick).map((node) => {
    const takers = [...everyNode(node)].filter((d) => d !== node && takesDrag(d));
    return { node, takers: takers.map((d) => d.rect), scrollers: takers.filter((d) => !takesClick(d)).map((d) => d.rect) };
  });
}

export const MIN_PRESS_LANE = 2 * TOUCH_SLOP;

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

interface PressLane {
  readonly box: Rect;
  readonly points: Stroke;
  readonly pressed?: UiNode;
  readonly unsearched?: true;
}

interface ViewLane extends PressLane {
  readonly view?: Rect;
}

/**
 * The drag belongs to the nested scroll view it touches down in: a line moved beside that one would stroke another
 * list.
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

const holdsStroke = (rect: Rect, stroke: Stroke): boolean => containsPoint(rect, stroke.from) && containsPoint(rect, stroke.to);

const presses = (c: Clickable, stroke: Stroke): boolean => holdsStroke(c.node.rect, stroke) && !c.takers.some((r) => containsPoint(r, stroke.from));

interface Span {
  readonly from: number;
  readonly to: number;
}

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
 * Both ends count, not the touch-down alone: a Compose clickable fires on a lift-off inside it when no scroll container
 * took the drag. No lane is searched on a box not taller than wide: the navigation band is read in portrait only. A tie
 * goes to the right lane: iOS's back swipe starts at the left edge (docs/adr/0010).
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
  const lanes: { from: number; to: number; line: number }[] = [];
  let at = start;
  for (const b of [...blocked, { from: end, to: end }]) {
    const stop = Math.min(b.from, end);
    // The gesture band is no node to keep TOUCH_SLOP from: the lane needs room only for its own line above it.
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
  const half = Math.min(line - from, to - line);
  const lane = vertical ? { ...box, x: line - half, width: 2 * half } : { ...box, y: line - half, height: 2 * half };
  return { box: lane, points: drawn(lane) };
}

/**
 * Only a content-down stroke is cut: a content-up one touches down high and only lifts off there. The cuts for a node
 * under the touch-down are all or none: a partial one shortens a stroke that still lands on a node.
 * docs/bugs/2026-10-09-android-scroll-stroke-touches-down-on-floating-tab-bar.md
 */
function overlayTop(box: Rect, over: readonly Rect[], toward: Direction, coverTop?: number): number | undefined {
  if (toward !== 'down') return undefined;
  const cx = Math.round(box.x + box.width / 2);
  const bottom = Math.min(box.y + box.height, coverTop ?? Number.POSITIVE_INFINITY);
  const tops = over.filter((r) => r.x <= cx && cx < r.x + r.width && r.y > (box.y + bottom) / 2 && r.y < bottom).map((r) => r.y);
  const lowerHalf = tops.length === 0 ? undefined : Math.min(...tops);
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
