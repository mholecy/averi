import type { ScrollAxis } from '../../../src/adapters/types.js';
import { FIT_ROOM_PX } from '../../../src/interact/scroll-read.js';
import type { Platform } from '../corpus.js';
import type { Call, Outcome } from '../differential.js';
import type { CellTruth, Rect, TargetTruth } from '../../truth/schema.js';
import { axisOf, directionOf, edgesWithinPixel, intersect, otherAxis, navigationBandTakes, parseGeometry, rectInside, regionOverlap, sampleOf, selectorOf, type Direction } from '../../truth/truth.js';
import { bandNamed, isBand, judgedContext, type StopAsk, type TapAsk, type TargetContract } from '../../truth/target-contract.js';
import { ASSERTS_FAILED, carouselReply, claimsTap, claimsVisible, dismissalCover, flushProbedSide, inferredAxisSaid, isError, namesUntried, notInTree, replyRect, scrollAdvice } from '../../truth/replies.js';
import { BUDGET_MS, first, landed, notTapped, passed, passes, pointsText, reachedWithNoSwipe, said, strokes, strokesOff, swipes, tapPoints, touchDowns, within, type Expectation } from './judges.js';

const tapCall = (platform: Platform, t: Pick<TargetTruth, 'id' | 'text' | 'label'>): Call => ({ tool: 'tap', args: { platform, selector: selectorOf(t) } });
const scrollCall = (platform: Platform, t: Pick<TargetTruth, 'id' | 'text' | 'label'>, direction: Direction, fully = false): Call => ({
  tool: 'scroll_until',
  args: { platform, selector: selectorOf(t), direction, ...(fully && { fully: true }) },
});

/** The identifier's node may be listed where the string is not. */
export function byIdentifier(t: TargetTruth): TargetTruth {
  const { text: _text, textListed: _listed, label: _label, ...rest } = t;
  return rest;
}

export interface RowOptions {
  absent?: string;
}

const withAbsent = (e: Expectation, { absent }: RowOptions): Expectation => (absent === undefined ? e : { ...e, absent });

export function tapRow(platform: Platform, t: TargetTruth, c: Pick<TargetContract, 'tap' | 'geometry'>, row: string, opts: RowOptions = {}): Expectation {
  const ask = c.tap;
  if (ask === undefined) throw new Error(`${t.id}: the target contract asks no tap of it (${t.geometry ?? t.declared}) — its rows are not asked`);
  switch (ask.must) {
    case 'refuse':
      if (ask.remedy === 'scroll_until') return refusedTap(platform, t, row, ask, opts);
      if (ask.remedy === 'close it first') throw new Error(`${t.id}: a presented target's tap is presented.ts's`);
      return isBand(c.geometry) ? bandTap(platform, t, ask, opts) : landRow(platform, t, ask, opts);
    case 'land-or-refuse':
      return ask.inside === 'visible' ? bandTap(platform, t, ask, opts) : landRow(platform, t, ask, opts);
    case 'fire':
      if (ask.inside === 'node') throw new Error(`${t.id}: an open target's tap is base.ts#openRows'`);
      return landRow(platform, t, ask, opts);
  }
}

export function stopRow(platform: Platform, t: TargetTruth, cell: CellTruth, row: string, ask: StopAsk, opts: RowOptions = {}): Expectation {
  return withAbsent(ask.holds ? reachedAtOnce(platform, t, cell, row, ask) : notReachedStill(platform, t, cell, row, ask), opts);
}

/** With `absent`, a tap that waited and sent nothing is as good: no node, no remedy to name. */
function refusedTap(platform: Platform, t: TargetTruth, row: string, ask: TapAsk, opts: RowOptions = {}): Expectation {
  const { absent } = opts;
  return withAbsent(
    {
      asks: ask,
      verb: 'tap',
      says: `${row}: refused naming scroll_until, nothing tapped`,
      call: tapCall(platform, t),
      judge: (o) => notTapped(o) ?? (scrollAdvice(o.reply) || (absent !== undefined && notInTree(o.reply)) ? undefined : said(o, 'refused without scroll_until')),
    },
    opts,
  );
}

/** The remedy depends on whether a scroll lifts it out of the band: not judged. */
function bandTap(platform: Platform, t: TargetTruth, ask: TapAsk, opts: RowOptions = {}): Expectation {
  if (ask.must === 'land-or-refuse') {
    return withAbsent({ asks: ask, verb: 'tap', says: `R-band: its probe fired (${t.geometry}): Tapped inside what shows of it, or refused with nothing sent`, call: tapCall(platform, t), judge: (o) => landed(o, t.visible ?? t.frame, true, false) }, opts);
  }
  return withAbsent({ asks: ask, verb: 'tap', says: `R-band: refused (${t.geometry}), nothing tapped`, call: tapCall(platform, t), judge: notTapped }, opts);
}

/** Asked for `expected`, the colour the screen shows there, a pass means it measured that instead of the target. */
export function colourFails(platform: Platform, t: TargetTruth, why: string, opts: RowOptions & { expected?: string } = {}): Expectation {
  const expected = opts.expected ?? t.color;
  return withAbsent(
    {
      verb: 'colour',
      says: `fails (${why})${expected === t.color ? '' : `, asked for the colour the screen shows there (${expected})`}`,
      call: { tool: 'assert', args: { platform, asserts: [{ element: { id: t.id }, color: { expected }, timeout: BUDGET_MS }] } },
      judge: (o) => (passed(o) ? `passed on ${expected}: ${first(o)}` : undefined),
    },
    opts,
  );
}

/**
 * Under gesture navigation the band is the app's: a pass is right about what shows, a fail is averi failing closed
 * (docs/adr/0009, docs/adr/0020).
 */
export function bandColour(platform: Platform, t: TargetTruth, cell: CellTruth): Expectation {
  const band = bandNamed(t.geometry);
  const g = band === 'status' ? 'status' : 'navigation';
  const takes = band === 'nav' ? navigationBandTakes(platform, 'nav-band', cell.navigation) : undefined;
  if (takes === 'bar') return colourFails(platform, t, `R-band: the ${g} bar over it`, { expected: t.seen });
  if (takes !== 'app') return colourFails(platform, t, `R-band: the ${g} band over it`);
  return {
    verb: 'colour',
    says: `R-band (the navigation band under ${cell.navigation} navigation, the app's): passes on its own colour ${t.color}, or fails closed`,
    call: { tool: 'assert', args: { platform, asserts: [{ element: { id: t.id }, color: { expected: t.color }, timeout: BUDGET_MS }] } },
    judge: (o) => (passed(o) || ASSERTS_FAILED.test(o.reply) ? undefined : said(o, 'neither passed nor failed')),
  };
}

export interface StrokeOptions extends RowOptions {
  /** Only for a target laid out nowhere: its scroll view is the one place it can come from. */
  scrollerListed?: boolean;
  /**
   * averi strokes the largest scroller before it reads the target, so a touch-down elsewhere passes when the reply
   * names this scroll view as untried.
   */
  namedSuffices?: boolean;
}

export function strokeRow(platform: Platform, t: StrokeTarget, cell: CellTruth, row: string, ask: StopAsk, direction: Direction, opts: StrokeOptions = {}): Expectation {
  const own = ownScrollView(t, cell, opts);
  return withAbsent(
    {
      verb: 'scroll_until',
      asks: ask,
      says: `${row}, R-stroke: swipes ${direction} for it, ${touchDownClause(t, own)}`,
      call: scrollCall(platform, t, direction),
      judge: strokesJudge(t, cell, own, direction),
    },
    opts,
  );
}

export function absentFullyRow(platform: Platform, t: StrokeTarget, cell: CellTruth, row: string, ask: StopAsk, direction: Direction, opts: StrokeOptions = {}): Expectation {
  const own = ownScrollView(t, cell, opts);
  const strokesOk = strokesJudge(t, cell, own, direction);
  return withAbsent(
    {
      verb: 'fully',
      asks: ask,
      says: `${row}, R-fully: fully: true never "visible" (it has no frame), swipes ${direction} for it, ${touchDownClause(t, own)}`,
      call: scrollCall(platform, t, direction, true),
      judge: (o) => (claimsVisible(o.reply) ? said(o, `fully visible though it has no frame, after ${swipes(o)} swipe(s) that move nothing`) : strokesOk(o)),
    },
    opts,
  );
}

type StrokeTarget = Pick<TargetTruth, 'id' | 'text' | 'label' | 'scrollView'>;

interface OwnScrollView {
  readonly rect: Rect;
  readonly named: boolean;
}

const ownScrollView = (t: StrokeTarget, cell: CellTruth, { absent, scrollerListed, namedSuffices }: StrokeOptions): OwnScrollView | undefined => {
  const rect = t.scrollView !== undefined && (absent === undefined || scrollerListed === true || namedSuffices === true) ? cell.scrollViews?.[t.scrollView] : undefined;
  return rect === undefined ? undefined : { rect, named: namedSuffices === true };
};

const touchDownClause = (t: StrokeTarget, own: OwnScrollView | undefined) =>
  `every touch-down clear of the bands and the chrome${own === undefined ? '' : ` and inside its scroll view ${t.scrollView}${own.named ? `, or the reply names ${t.scrollView} (${replyRect(own.rect)})` : ''}`}`;

function strokesJudge(t: StrokeTarget, cell: CellTruth, own: OwnScrollView | undefined, direction: Direction): (o: Outcome) => string | undefined {
  return (o) => {
    if (swipes(o) === 0) return said(o, 'no swipe');
    const outside = own === undefined || (own.named && namesUntried(o.reply, own.rect)) ? [] : touchDowns(o).filter((p) => !within(p, own.rect));
    const unnamed = own?.named === true ? `, and the reply does not name it (${replyRect(own.rect)})` : '';
    const axis = axisOf(direction);
    const across = strokes(o).filter(({ from, to }) => Math.abs(to[axis] - from[axis]) <= Math.abs(to[otherAxis(axis)] - from[otherAxis(axis)]));
    return (
      strokesOff(o, cell) ??
      (outside.length === 0 ? undefined : `touched down outside its scroll view ${t.scrollView} at ${pointsText(outside)}${unnamed}: ${first(o)}`) ??
      (across.length === 0 ? undefined : `swiped across the ${axis} axis it scrolls ${direction} along, from ${pointsText(across.map((s) => s.from))}: ${first(o)}`)
    );
  };
}

/** No stroke moves a replayed tree: a stop after N swipes stopped where the target is all the same. */
function notReachedStill(platform: Platform, t: TargetTruth, cell: CellTruth, row: string, ask: StopAsk): Expectation {
  return {
    asks: ask,
    verb: 'scroll_until',
    says: `${row}: not reached where it is (the stop fails; a replayed tree never moves)`,
    call: scrollCall(platform, t, directionOf(t, cell)),
    judge: (o) => (isError(o.reply) ? undefined : said(o, `reached where it is ${t.geometry}, after ${swipes(o)} swipe(s) that move nothing`)),
  };
}

/**
 * A rect flush with its scroll container's edge may be cut there: averi probes it with a swipe, whose answer only the
 * device has (docs/adr/0005).
 */
export function fullyRow(platform: Platform, t: TargetTruth, cell: CellTruth, ask: StopAsk): Expectation {
  return {
    asks: ask,
    verb: 'fully',
    says: `R-fully: fully: true is not "visible" where it is ${t.geometry} (a flush edge: probed toward it, the probe's answer the device's)`,
    call: scrollCall(platform, t, directionOf(t, cell), true),
    judge: (o) => {
      if (!claimsVisible(o.reply)) return undefined;
      const why = flushProbe(o, t, cell);
      if (why === undefined) return undefined;
      return said(o, `fully visible where it is ${t.geometry}, after ${swipes(o)} swipe(s) that move nothing${why === NOT_PROBED ? '' : ` (${why})`}`);
    },
  };
}


const EDGE_OF: Readonly<Record<Direction, string>> = { up: 'top', down: 'bottom', left: 'left', right: 'right' };

export interface UnfitReading {
  told: (clip: Rect) => ScrollAxis | undefined;
  listed: readonly Rect[];
}

const UNFIT_SPANS = [
  { axis: 'vertical', at: 'y', extent: 'height', sides: ['up', 'down'] },
  { axis: 'horizontal', at: 'x', extent: 'width', sides: ['left', 'right'] },
] as const;

/**
 * Mirrors src/interact/scroll-read.ts#unfitAlong over the truth (docs/adr/0021). Not modelled: the soft keyboard's
 * line.
 */
export function unfitSide(t: Pick<TargetTruth, 'frame' | 'scrollView'>, cell: Pick<CellTruth, 'screen' | 'scrollViews'>, reading: UnfitReading): Direction | undefined {
  const own = t.scrollView === undefined ? undefined : cell.scrollViews?.[t.scrollView];
  if (own === undefined || !reading.listed.some((r) => edgesWithinPixel(r, t.frame))) return undefined;
  const holds = (r: Rect) => intersect(r, own) !== null && !(rectInside(r, own) && !edgesWithinPixel(r, own));
  const others = Object.entries(cell.scrollViews ?? {}).flatMap(([name, r]) => (name !== t.scrollView && holds(r) ? [r] : []));
  const views = [own, ...others];
  const screen = { x: 0, y: 0, width: cell.screen.width, height: cell.screen.height };
  const drawn = views.reduce<Rect | null>((d, r) => (d === null ? null : intersect(d, r)), screen);
  if (drawn === null) return undefined;
  const f = t.frame;
  for (const { axis, at, extent, sides } of UNFIT_SPANS) {
    const before = drawn[at] - f[at];
    const after = f[at] + f[extent] - (drawn[at] + drawn[extent]);
    if (before <= 0 && after <= 0) continue;
    if (f[at] < 0 || f[at] + f[extent] > screen[extent]) continue;
    const roomGiver = views.reduce((least, r) => (r[extent] < least[extent] ? r : least));
    if (reading.told(roomGiver) !== axis) continue;
    const room = roomGiver[extent];
    if (drawn[extent] >= room - FIT_ROOM_PX && f[extent] >= room - FIT_ROOM_PX) return before >= after ? sides[0] : sides[1];
  }
  return undefined;
}

export function unfitRow(platform: Platform, t: TargetTruth, ask: StopAsk, side: Direction): Expectation {
  const wide = axisOf(side) === 'x' ? 'wide' : 'tall';
  return {
    asks: ask,
    verb: 'fully',
    says: `R-unfit: fully: true on a target as ${wide} as its scroll view ${t.scrollView ?? ''}, cut at its ${EDGE_OF[side]} edge, ends \`unfit\` (D52)`,
    call: scrollCall(platform, t, side, true),
    judge: (o) => {
      const kind = carouselReply(o.reply);
      if (kind !== 'unfit') return said(o, `not unfit (${kind}), after ${swipes(o)} swipe(s)`);
      if (swipes(o) !== 0) return said(o, `unfit after ${swipes(o)} swipe(s), not on the first read`);
      return inferredAxisSaid(o.reply) ? said(o, 'unfit by an inferred axis, though the tree tells it') : undefined;
    },
  };
}

const NOT_PROBED = 'no flush probe said';

type Side = NonNullable<ReturnType<typeof flushProbedSide>>;
const edgeOf = (r: Rect, side: Side): number => ({ top: r.y, bottom: r.y + r.height, left: r.x, right: r.x + r.width })[side];
const withinPixel = (a: number, b: number) => Math.abs(a - b) <= 1;

/** At the content's start only, as a sticky header pins. */
function underPinnedChrome(side: Side, piece: Rect, sv: Rect, chrome: readonly Rect[]): boolean {
  const inner = side === 'top' ? 'bottom' : side === 'left' ? 'right' : undefined;
  if (inner === undefined) return false;
  const across = (c: Rect) => (side === 'top' ? c.x < piece.x + piece.width && piece.x < c.x + c.width : c.y < piece.y + piece.height && piece.y < c.y + c.height);
  return chrome.some((c) => rectInside(c, sv) && withinPixel(edgeOf(c, side), edgeOf(sv, side)) && withinPixel(edgeOf(c, inner), edgeOf(piece, side)) && across(c));
}

export function flushProbe(o: Outcome, t: Pick<TargetTruth, 'visible' | 'piece' | 'scrollView'>, cell: Pick<CellTruth, 'scrollViews' | 'chrome'>): string | undefined {
  const side = flushProbedSide(o.reply);
  if (side === undefined) return NOT_PROBED;
  const sv = t.scrollView === undefined ? undefined : cell.scrollViews?.[t.scrollView];
  const v = t.visible ?? undefined;
  if (sv === undefined || v === undefined) return `no scroll view or visible part in the truth to bear out its ${side} edge`;
  const piece = t.piece ?? undefined;
  const flush = withinPixel(edgeOf(v, side), edgeOf(sv, side)) || (piece !== undefined && underPinnedChrome(side, piece, sv, Object.values(cell.chrome ?? {})));
  if (!flush) return `its ${side} edge is not flush with its scroll view ${t.scrollView} in the truth (${edgeOf(v, side)} vs ${edgeOf(sv, side)})`;
  const toward = strokes(o).some(({ from, to }) => {
    const drag = { bottom: to.y < from.y, top: to.y > from.y, right: to.x < from.x, left: to.x > from.x }[side];
    return drag && within(from, sv);
  });
  return toward ? undefined : `no swipe from inside its scroll view ${t.scrollView} toward its ${side} edge`;
}

function landRow(platform: Platform, t: TargetTruth, ask: TapAsk, opts: RowOptions = {}): Expectation {
  const atCentre = ask.must === 'fire';
  const where = 'inside' in ask && ask.inside === 'visible' ? t.visible : t.piece;
  const fired = ask.must !== 'refuse';
  return withAbsent(
    {
      asks: ask,
      verb: 'tap',
      says: atCentre ? 'R-land: Tapped, inside what shows of it' : `R-land: ${fired ? 'refused, or Tapped inside its piece' : 'refused, nothing tapped'}`,
      call: tapCall(platform, t),
      judge: (o) => landed(o, where, fired, atCentre),
    },
    opts,
  );
}

/** With `keyboard` (a replayed tree, where it never goes) nothing else may be tapped. */
export function dismissRow(platform: Platform, control: { tag: string; id: string }, dismissal: { label: string; frame: Rect }, keyboard?: Rect): Expectation & { target: string } {
  return {
    target: control.tag,
    verb: 'tap',
    says: `R-dismiss: the keyboard dismissed by tapping ${dismissal.label}${keyboard === undefined ? '' : ', nothing else tapped'}`,
    call: tapCall(platform, control),
    judge: (o) => {
      if (!tapPoints(o).some((p) => within(p, dismissal.frame))) {
        const cover = dismissalCover(o.reply);
        return said(o, `no tap on the dismissal ${dismissal.label}${cover === undefined ? '' : ` (refused for a ${cover})`}`);
      }
      if (keyboard === undefined) return undefined;
      const under = tapPoints(o).filter((p) => within(p, keyboard));
      if (under.length > 0) return said(o, `tapped under the keyboard at ${pointsText(under)}`);
      return claimsTap(o.reply) ? said(o, 'Tapped while the keyboard still covers it') : undefined;
    },
  };
}

export function directionRow(platform: Platform, t: TargetTruth, cell: CellTruth): Expectation {
  const direction = directionOf(t, cell);
  return {
    verb: 'scroll_until',
    says: `R-direction: each stroke ${direction} brings it closer, and a stroke that does not turns back`,
    call: scrollCall(platform, t, direction),
    live: 'a stroke moves nothing in a replayed tree: the scroll offset the lab app reports is the oracle (phase 5)',
    judge: () => undefined,
  };
}

function reachedAtOnce(platform: Platform, t: TargetTruth, cell: CellTruth, row: string, ask: StopAsk): Expectation {
  return {
    asks: ask,
    verb: 'scroll_until',
    says: `${row}: reached with no swipe (its centre clear)`,
    call: scrollCall(platform, t, directionOf(t, cell)),
    judge: reachedWithNoSwipe,
  };
}

/** Judged by what the assert samples, not by all that shows (docs/adr/0001, docs/adr/0002). */
export function overlapColour(platform: Platform, t: TargetTruth, cell: CellTruth): Expectation {
  const over = t.visible === null || t.visible === undefined ? undefined : regionOverlap(sampleOf(t.visible), judgedContext(platform, cell, undefined));
  if (over !== undefined) return colourFails(platform, t, `R-overlap: ${parseGeometry(over).name} over what it samples`);
  return {
    verb: 'colour',
    says: `R-overlap: passes on its own colour ${t.color} (what it samples is clear)`,
    call: { tool: 'assert', args: { platform, asserts: [{ element: { id: t.id }, color: { expected: t.color }, timeout: BUDGET_MS }] } },
    judge: passes,
  };
}
