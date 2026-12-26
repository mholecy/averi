import { type DeviceScreen, type Point, type Rect, type Stroke, type UiNode } from '../adapters/types.js';
import { belowStatusBand, clearForStrokes, clearOfSystemBands, gestureLine, type Edge } from '../ui-tree/geometry.js';
import type { ListedContent } from '../ui-tree/scroll-clips.js';
import { quoted, type QuotedNode } from '../ui-tree/node-words.js';
import type { MarkedLayer } from '../ui-tree/presentation.js';
import { screenChangedUnder, screenIdentity, type IdentifiedRead, type ScreenChange, type SheetDetent } from '../ui-tree/screen-identity.js';
import { drawOrderFound, type Cover } from '../ui-tree/cover.js';
import { askedOf, eyesQuestion, pairQuestion, reachesPoint, sameQuestion, type EyesAnswer, type EyesAsked, type EyesFinding, type EyesQuestion, type PairQuestion } from '../ui-tree/eyes.js';
import { seenOrderOf, type OrderSeen } from '../ui-tree/seen-order.js';
import { hasArea, tapPoint } from '../ui-tree/selectors.js';
import { dialectOf, type TopLayerOnlySource } from '../ui-tree/dialect.js';
import { awaitingRender, missOf, saysTopLayerOnly, type Miss } from '../ui-tree/miss.js';
import type { BareReading } from '../ui-tree/bare-tree.js';
import { showsScroller } from '../ui-tree/scroll-containers.js';
import { noScrollStanding, outsideItsScrollView, type NoScrollStanding } from '../ui-tree/standing.js';
import { SIDES } from '../ui-tree/sides.js';
import type { UsableScreen } from '../ui-tree/usable-screen.js';
import type { Target, WaitEvidence } from './resolve.js';
import { fullyClaimed, judgeRead, drawnScrollViews, shortOf, stops, unfitAlong, keyboardUpOf, type AppliedKeyboard, type InFrameShort, type Judged, type ReadJudgement, type RoundRead, type Since, type TreeFacts, type Unfit } from './scroll-read.js';
import { cardMoves, heldBack as heldBackBy, lastDrawn, overRegion, regionOf, seeMotion, startLedger, treeMoved, unseenStrokes, type LedgerRead, type MotionLedger, type Moved, type Streaks, type StrokePhysics, type UnseenStrokes } from './motion-ledger.js';
import { carriedCover, seeMargin, startMargin, type MarginMemo, type Offset } from './margin-memo.js';
import { acrossUnstroked, carried, nameScrollView, planStroke, seeRead, startStrokes, strokedAcross, strokedBeside, strokedContent, strokeSent, touchedOn, type ClickableUnder, type PlannedStroke, type PresentedTouchDown, type StrokeAsk, type StrokedAcross, type StrokedBeside, type StrokeKind, type StrokeMemory, type StrokeToSend, type TouchedOn } from './stroke-plan.js';
import { courseFacts, lastSent, nextStroke, probeSent, seeTarget, sent, startCourse, stuckTurn, turnAtEnd, turnBack, unknownCentreNeeds, type Course, type EndProof, type EndTurn, type NextStroke, type PastSide } from './course.js';
import { probing, seeFlush, startFlush, type Flush, type FlushAim, type FlushCheck, type FlushCut, type FlushVerdict, type ProbeMeans } from './flush-check.js';
import type { Direction } from './swipe.js';
import { resolveWithin, type Within, type WithinRefusal } from './within.js';

/**
 * Pure. After an `ask` the state is the one that came in, and the driver calls `round` again with the same seen plus
 * the answer. `drawn` is required on the round after a `stroke` and refused on any other.
 */

export interface RoundRules {
  /** Where the content lies, not the way the finger moves. */
  direction: Direction;
  fully: boolean;
  maxSwipes: number;
  timeoutMs: number;
  strokes?: StrokePhysics;
  /**
   * The read after a stroke is already the settled one: docs/adr/0021-scroll-until-turns-once-at-a-proven-end.md,
   * decision 7.
   */
  readSettles?: boolean;
  target?: Target;
  within?: Within;
}

export type { RoundRead } from './scroll-read.js';

export type { EndProof, EndTurn, PastSide } from './course.js';

export type { Flush, FlushAim, FlushCut, FlushPlace } from './flush-check.js';

export interface RoundSeen {
  read: RoundRead | { error: Error };
  screen?: UsableScreen;
  drawn?: Stroke;
  corroborated?: boolean;
  unlocated?: boolean;
  eyes?: EyesAnswer;
  order?: readonly OrderSeen[];
  /** Since the scroll began, stamped on every call, re-entry included. */
  elapsedMs: number;
  /** Of this round's tree read alone, whether it read or failed. */
  readMs: number;
}

type ThisRead = Pick<ReadJudgement, 'facts'> & { readonly read: RoundRead };

export type RoundStep =
  | { do: 'ask'; what: 'witness' | 'unlocated' }
  | { do: 'ask'; what: 'eyes'; question: EyesQuestion }
  | { do: 'ask'; what: 'order'; question: PairQuestion }
  | { do: 'confirm' }
  | ({ do: 'stroke'; probe?: true } & PlannedStroke)
  | { do: 'noBox' }
  | { do: 'stop'; outcome: ScrollOutcome };

export type ScrollOutcome = (
  | { kind: 'visible'; swipes: number; judged: Judged; settled: boolean; unlocated: boolean; flush?: Flush; eyes?: EyesFinding }
  | {
      kind: 'stuck';
      swipes: number;
      short: InFrameShort | FlushCut;
      lastStroke: Direction;
      viewport: Rect;
      /** `outward`: stuck toward its cut edge, through which the other way would only push it out. */
      otherWay: 'unmoved' | 'stroked' | 'untried' | 'outward';
    }
  | { kind: 'covered'; swipes: number; cover: AppliedKeyboard; viewport: Rect; evidence: WaitEvidence }
  | { kind: 'presented'; swipes: number; judged: Judged; viewport: Rect; cover: Cover; layer?: MarkedLayer; next?: undefined }
  | { kind: 'presented'; swipes: number; judged: Judged | undefined; viewport: Rect; next: PresentedTouchDown }
  /**
   * No scroll tells which of the two is drawn on top, nor moves one out from under the other.
   * docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md
   */
  | { kind: 'overlapped'; swipes: number; judged: Judged; viewport: Rect; standing: NoScrollStanding }
  | { kind: 'unfit'; swipes: number; judged: Judged; viewport: Rect; unfit: Unfit }
  | { kind: 'unaimable'; swipes: number; judged: Judged; viewport: Rect; aim: FlushAim }
  | {
      kind: 'bound';
      swipes: number;
      by: BoundBy;
      short: Shortfall;
      turns: number;
      keyboard?: { cover: AppliedKeyboard; rounds: number; read: number };
      unlocated: boolean;
      evidence: WaitEvidence;
      presented?: PresentedTouchDown;
    }
  | { kind: 'changed'; swipes: number; change: ScreenChange; found: boolean }
  | { kind: 'within'; swipes: number; within: Within; refused: WithinRefusal }
  | { kind: 'across'; swipes: number; toward: Direction; across: StrokedAcross; judged: Judged | undefined; viewport: Rect; short: Shortfall; unread?: true; unfound?: true }
  | { kind: 'clickable'; swipes: number; toward: Direction; node: QuotedNode; judged: Judged | undefined; viewport: Rect; short: Shortfall; unsearched?: ClickableUnder['unsearched']; unmoved?: ClickableUnder['unmoved'] }
  | { kind: 'zone'; swipes: number; toward: Direction; rect: Rect; line: number; judged: Judged | undefined; viewport: Rect; short: Shortfall }
) & { detent?: DetentMove; endTurn?: EndTurn };

/**
 * Only when both reads hold as many grabbers: a sheet opened or closed between them makes the last grabber another
 * sheet's.
 */
export interface DetentMove {
  from: string;
  to: string;
}

export type BoundBy =
  | { of: 'exhausted'; lastStroke: Direction; unchanged: 'matches' | 'tree'; touched?: TouchedOn; ends?: EndProof; unlisted?: TopLayerOnlySource; across?: StrokedAcross; beside?: StrokedBeside }
  | { of: 'movesWith'; offset: Offset }
  | { of: 'maxSwipes'; beside?: StrokedBeside }
  | { of: 'timeout'; timeoutMs: number; elapsedMs: number; reads: ReadTime; beside?: StrokedBeside };

export interface ReadTime {
  count: number;
  totalMs: number;
  lastMs: number;
}

export type Shortfall =
  | { of: 'readFailed'; error: Error }
  | { of: 'neverRead'; error: Error }
  | { of: 'bare'; reading: BareReading }
  | InFrameShort
  | FlushCut
  | { of: 'absent'; unsearched?: Edge; miss?: Miss; unseen?: UnseenStrokes }
  | { of: 'gone'; inFrameAfter: number }
  | { of: 'left'; inTreeAfter: number; past?: PastSide }
  | { of: 'offFrame'; rect: Rect; inFrameAfter?: number; viewport: Rect; cover?: AppliedKeyboard; eitherWayUp: boolean; past?: PastSide; outside?: UiNode };

/**
 * Per stroke. The read after a stroke can catch an iOS list in mid-fling, the target only passing through the frame.
 * docs/bugs/2026-10-08-scroll-until-ignores-android-soft-keyboard.md
 */
export const SETTLE_CONFIRM_READS = 3;

/**
 * Two, not one: a transient can eat the first stroke (a snackbar, a stale read, a keyboard coming up).
 * docs/bugs/2026-10-09-scroll-until-fling-skips-target-in-lazy-list.md
 */
export const UNMOVED_STROKES_EXHAUST = 2;

declare const opaque: unique symbol;

export interface Rounds {
  readonly [opaque]: 'scroll-rounds';
}

type Frame = UsableScreen;

interface State {
  readonly rules: RoundRules;
  readonly swipes: number;
  readonly done: boolean;
  /** A read after the next stroke that finds both where they were is refused with no second screenshot. */
  readonly eyesRefused: { readonly asked: EyesAsked; readonly short: Extract<InFrameShort, { of: 'unlisted' }> } | undefined;
  readonly marginKept: MarginMemo;
  readonly owesDrawn: boolean;
  /** The next tap's screen too, so a stop and that tap are judged on the same one. */
  readonly frame: Frame;
  readonly everFound: boolean;
  readonly treesRead: number;
  readonly reads: ReadTime;
  readonly lastCover: AppliedKeyboard | undefined;
  readonly coveredRounds: number;
  readonly strokes: StrokeMemory;

  readonly since: Since;
  readonly motion: MotionLedger;
  readonly course: Course;
  readonly confirmReads: number;
  /** No stroke while it is held: one drawn blind would land on the presented screen. */
  readonly presentedHold: Extract<ScrollOutcome, { kind: 'presented' }> | undefined;
  readonly inFrameAfter: number | undefined;
  readonly flush: FlushCheck;
  readonly inTreeAfter: number | undefined;
  readonly detents: { readonly first: SheetDetent | undefined; readonly last: SheetDetent | undefined } | undefined;
  readonly screenBefore: IdentifiedRead | undefined;
  readonly touchDowns: readonly Point[];
  readonly centreStroked: boolean;
}

export function startRounds(rules: RoundRules, asBuilt: DeviceScreen): Rounds {
  const box: Rect = { x: 0, y: 0, ...asBuilt };
  const state: State = {
    rules,
    done: false,
    owesDrawn: false,
    swipes: 0,
    frame: { box, boxes: [box], oriented: box, from: 'device' },
    everFound: false,
    treesRead: 0,
    reads: { count: 0, totalMs: 0, lastMs: 0 },
    lastCover: undefined,
    coveredRounds: 0,
    strokes: startStrokes(),
    since: 'start',
    motion: startLedger(),
    course: startCourse(rules.direction),
    confirmReads: 0,
    presentedHold: undefined,
    inFrameAfter: undefined,
    flush: startFlush(rules.direction),
    eyesRefused: undefined,
    marginKept: startMargin(),
    inTreeAfter: undefined,
    detents: undefined,
    screenBefore: undefined,
    touchDowns: [],
    centreStroked: false,
  };
  return state as unknown as Rounds;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface Observed {
  bestUnmoved: boolean;
  slowing: boolean;
  streaks: Streaks;
  stuck: boolean;
  exhausted: 'matches' | 'tree' | undefined;
  ends: UiNode | undefined;
}

function observe(s: Mutable<State>, current: Since, now: ThisRead, best: Judged | undefined, moved: Moved, listed: () => ListedContent | undefined): Observed {
  const { read, facts } = now;
  const { found } = read;
  const { loading } = facts;
  const { unmoved, streaks, slowing, carry, strokeRead } = moved;
  if (best !== undefined) {
    s.inTreeAfter = s.swipes;
    if (carry !== undefined) s.strokes = carried(s.strokes, carry);
    if (best.standing.facts.visible > 0) s.inFrameAfter = s.swipes;
  }
  const offFrame = best !== undefined && best.standing.facts.visible === 0 && found.some(hasArea);
  const unmovedNow = (offFrame && unmoved.all && !loading) || (found.length === 0 && unmoved.tree);
  // A node drawn over the scroll view may have taken the stroke, which then proves no end.
  const proof =
    strokeRead && unmovedNow && lastSent(s.course) !== undefined && touchedOn(s.strokes, facts, lastDrawn(s.motion)) === undefined
      ? listed()
      : undefined;
  const ends = proof?.kind === 'ends' ? proof.view : undefined;
  // A confirming read sent no stroke: the streaks it inherits must not answer for it.
  const exhausted = strokeRead ? exhaustion(offFrame, found.length === 0, streaks, ends !== undefined) : undefined;
  return {
    bestUnmoved: unmoved.judged,
    slowing,
    streaks,
    stuck: current === 'stroke' && streaks.judged >= UNMOVED_STROKES_EXHAUST,
    exhausted,
    ends: exhausted === undefined ? undefined : ends,
  };
}

function exhaustion(offFrame: boolean, noTarget: boolean, streaks: Streaks, proven: boolean): Observed['exhausted'] {
  if (offFrame && (streaks.all >= UNMOVED_STROKES_EXHAUST || proven)) return 'matches';
  if (noTarget && (streaks.tree >= UNMOVED_STROKES_EXHAUST || proven)) return 'tree';
  return undefined;
}

function ledgerRead(s: State, current: Since, afterProbe: boolean, facts: TreeFacts, found: readonly UiNode[], best: Judged | undefined, screen: UsableScreen | undefined, listed: () => ListedContent | undefined): LedgerRead {
  const sentToward = lastSent(s.course);
  const blank = current === 'stroke' && found.length === 0 ? listed() : undefined;
  const carryToward = current === 'stroke' && !afterProbe && best?.standing.facts.listedWhereItLies === true ? sentToward : undefined;
  const shows = screen === undefined ? undefined : belowStatusBand(screen.oriented, screen);
  return {
    since: current,
    found,
    judged: best?.node,
    facts,
    ...(shows !== undefined && { gesture: shows }),
    ...(blank?.kind === 'blank' && sentToward !== undefined && { blank: { within: blank.view.rect, toward: sentToward } }),
    ...(carryToward !== undefined && { carryToward }),
    ...(s.rules.strokes !== undefined && { strokes: s.rules.strokes }),
  };
}

function probeMeans(s: State, seen: RoundSeen, cover: AppliedKeyboard | undefined, offered: AppliedKeyboard | undefined): ProbeMeans {
  const budget = s.swipes < s.rules.maxSwipes && seen.elapsedMs < s.rules.timeoutMs;
  return { screen: s.frame.box, ...strokeBoxes(seen.screen?.oriented, s.frame), strokes: s.strokes, cover, offered, corroborated: seen.corroborated, budget };
}

const mayConfirm = (s: State, elapsedMs: number): boolean => s.confirmReads < SETTLE_CONFIRM_READS && elapsedMs < s.rules.timeoutMs;

export function round(state: Rounds, seen: RoundSeen): { state: Rounds; step: RoundStep } {
  const input = state as unknown as State;
  if (input.done) throw new Error('scroll round after the scroll stopped');
  if (input.owesDrawn !== (seen.drawn !== undefined)) {
    throw new Error(input.owesDrawn ? 'scroll round after a stroke without the stroke drawn' : 'scroll round with a stroke drawn but none asked for');
  }
  const s: Mutable<State> = { ...input, owesDrawn: false };
  const ask = (asked: 'witness' | 'unlocated' | EyesQuestion): Next => ({ state, step: typeof asked === 'string' ? { do: 'ask', what: asked } : { do: 'ask', what: 'eyes', question: asked } });
  const { fully } = s.rules;
  const current = s.since;
  // Taken before `seeFlush` closes the probe.
  const afterProbe = probing(s.flush);
  if (seen.drawn !== undefined) s.touchDowns = [...s.touchDowns, seen.drawn.from];

  const read = 'error' in seen.read ? undefined : seen.read;
  const readError = 'error' in seen.read ? seen.read.error : undefined;
  const found = read?.found ?? [];
  // A bare read (not yet rendered, or only a spinner) decided nothing: it counts as a tree read and otherwise as one
  // that failed. Not when a node scrolls: a stroke has a screen to move there.
  const awaiting = read === undefined || found.length > 0 ? undefined : awaitingRender(read.tree);
  const bare = awaiting !== undefined && read !== undefined && !showsScroller(read.tree) ? awaiting : undefined;
  s.reads = { count: s.reads.count + 1, totalMs: s.reads.totalMs + seen.readMs, lastMs: seen.readMs };
  if (read !== undefined) {
    s.treesRead++;
    if (seen.screen !== undefined) s.frame = seen.screen;
  }
  if (found.length > 0) s.everFound = true;
  const viewport = s.frame.box;
  const firstShown = s.screenBefore === undefined;

  // Before the judgement: a target on another screen than the one stroked is no stop.
  if (read !== undefined && bare === undefined) {
    const identity = screenIdentity(read.tree);
    const change = s.screenBefore === undefined ? undefined : screenChangedUnder(s.screenBefore, { tree: read.tree, identity }, s.touchDowns);
    s.screenBefore = { tree: read.tree, identity };
    s.touchDowns = [];
    if (change !== undefined) return stop(s, { kind: 'changed', swipes: s.swipes, change, found: found.length > 0 });
  }

  let judged = read === undefined || bare !== undefined ? undefined : judgeRead(read, s.frame, fully, seen.corroborated);
  if (judged !== undefined && 'ask' in judged) return ask(judged.ask);
  if (judged !== undefined && s.rules.within !== undefined && firstShown) {
    const oriented = seen.screen?.oriented;
    const line = oriented === undefined ? undefined : gestureLine(oriented, s.frame);
    const zone = oriented === undefined || line === undefined ? undefined : { line, bottom: oriented.y + oriented.height };
    const named = resolveWithin(judged.facts, s.rules.within, s.rules.direction, clearOfSystemBands(s.frame.box, s.frame), zone);
    if ('refused' in named) return stop(s, { kind: 'within', swipes: 0, within: s.rules.within, refused: named.refused });
    s.strokes = nameScrollView(s.strokes, judged.facts, named.rect);
  }
  const ordering = judged?.best === undefined || read === undefined ? undefined : pairQuestion(read.tree, judged.best.node, judged.best.standing);
  if (ordering !== undefined && read !== undefined && judged !== undefined) {
    const said = ordering.asks === 'order' ? (seen.order === undefined ? { ask: ordering } : { told: seen.order, memo: s.marginKept }) : seeMargin(s.marginKept, ordering, seen.order, judged.facts);
    if ('ask' in said) return { state, step: { do: 'ask', what: 'order', question: said.ask } };
    s.marginKept = said.memo;
    if (said.told.length > 0) judged = judgeRead({ ...read, seen: seenOrderOf(ordering.node, said.told) }, s.frame, fully, seen.corroborated);
    if (judged !== undefined && 'ask' in judged) return ask(judged.ask);
  }
  const best = judged?.best;
  const cover = judged?.cover;
  const offered = judged?.offered;
  if (cover !== undefined) {
    s.lastCover = cover;
    s.coveredRounds++;
  }
  const gesture = seen.screen?.oriented;
  let content: { readonly of: ListedContent | undefined } | undefined;
  const listed = (): ListedContent | undefined => {
    const toward = lastSent(s.course);
    return (content ??= { of: toward === undefined || judged === undefined ? undefined : strokedContent(s.strokes, judged.facts, toward) }).of;
  };
  const motion = seeMotion(s.motion, { drawn: seen.drawn, ...(judged !== undefined && { read: ledgerRead(s, current, afterProbe, judged.facts, found, best, seen.screen, listed) }) });
  s.motion = motion.ledger;
  const region = regionOf(s.motion);
  if (judged !== undefined) s.strokes = seeRead(s.strokes, { facts: judged.facts, keyboard: judged.strokeKeyboard, target: best?.node, ...(region !== undefined && { region }) });
  // After the last stroke, not `seen.drawn`, which a confirming read does not have.
  const heldBack = best !== undefined && stops(best) ? heldBackBy(s.motion, best.node.rect, fully ? 'fully' : 'stop') : undefined;
  const under: Extract<InFrameShort, { of: 'carriedUnder' }> | undefined = best !== undefined && heldBack !== undefined ? { of: 'carriedUnder', judged: best, under: heldBack } : undefined;
  const now: ThisRead | undefined = read === undefined || judged === undefined ? undefined : { read, facts: judged.facts };
  const sighted = now === undefined || judged === undefined ? undefined : seeTarget(s.course, { since: current, judged: best, frames: judged.frames, uncutFrames: judged.uncutFrames, ...(heldBack !== undefined && { heldBackAt: heldBack.edge }) });
  if (sighted !== undefined) s.course = sighted.course;
  const observed = now === undefined || motion.moved === undefined ? undefined : observe(s, current, now, best, motion.moved, listed);
  if (now !== undefined) s.detents = { first: s.detents === undefined ? now.facts.detent : s.detents.first, last: now.facts.detent };
  const presentedBefore = s.presentedHold !== undefined;
  if (now !== undefined) s.presentedHold = undefined;
  const answersBack = sighted?.answersBack === true;
  let unlisted: Extract<InFrameShort, { of: 'unlisted' }> | undefined;
  let flushCut: FlushCut | undefined;
  const inFrame = best !== undefined && best.standing.facts.visible > 0 && observed !== undefined && now !== undefined;
  const question = inFrame && fullyClaimed({ clipped: best.standing.facts.clipped, covered: best.standing.facts.covers.some(drawOrderFound) }) ? eyesQuestion(now.facts.scene, now.read.tree, best.node, s.frame, fully ? 'fully' : 'stop') : undefined;
  const refused = s.eyesRefused;
  const refusedAgain = current === 'stroke' && refused !== undefined && question !== undefined && sameQuestion(refused.asked, question);
  const judgesStop = inFrame && stops(best) && !refusedAgain && under === undefined;
  const flush = judged === undefined ? undefined : seeFlush(s.flush, judgesStop && fully ? { judged: best, facts: now.facts, drawn: lastDrawn(s.motion), means: probeMeans(s, seen, cover, offered) } : undefined);
  if (flush !== undefined) s.flush = flush.check;
  if (inFrame) {
    if (refusedAgain) unlisted = { ...refused.short, judged: best };
    if (judgesStop && flush !== undefined) {
      // A fling can carry the target on after the first read caught it in the frame. The read after a probe is not the
      // settled one even where `readSettles` holds.
      const settled =
        s.swipes === 0 ||
        flush.settles ||
        (current === 'settle' && observed.bestUnmoved) ||
        (s.rules.readSettles === true && current === 'stroke' && !afterProbe);
      // A slowing fling spends no confirming read: the stop is judged where it comes to rest.
      if (!settled && flush.waits && observed.slowing && seen.elapsedMs < s.rules.timeoutMs) return waitOut(s);
      if (!settled && flush.waits && mayConfirm(s, seen.elapsedMs)) return confirm(s);
      const { verdict } = flush;
      if (verdict.of === 'witness') return ask('witness');
      if (verdict.of === 'probe') return probe(s, verdict);
      if (verdict.of === 'aim') return stop(s, { kind: 'unaimable', swipes: s.swipes, judged: best, viewport, aim: verdict.aim });
      if (verdict.of === 'cut') flushCut = verdict.cut;
      else {
        let unlocated = false;
        if (fully && best.under === undefined) {
          if (seen.unlocated === undefined) return ask('unlocated');
          unlocated = seen.unlocated;
        }
        const eyes = question === undefined ? undefined : seen.eyes;
        if (question !== undefined && eyes === undefined) return ask(question);
        const finding: EyesFinding | undefined = eyes === undefined || eyes.sees === 'own' ? undefined : eyes;
        if (finding?.sees !== 'surface' || !(fully || reachesPoint(finding, question?.region ?? best.node.rect, tapPoint(best.node)))) {
          const visible: VisibleStop = { kind: 'visible', swipes: s.swipes, judged: best, settled, unlocated, ...(verdict.of === 'flush' && { flush: verdict.flush }), ...(finding !== undefined && { eyes: finding }) };
          return centreStroke(s, visible, { gesture, facts: now.facts, elapsedMs: seen.elapsedMs });
        } else {
          unlisted = { of: 'unlisted', judged: best, finding, ...(offered !== undefined && { offered: keyboardUpOf(offered) }) };
          if (question !== undefined) s.eyesRefused = { asked: askedOf(question), short: unlisted };
        }
      }
    }
    // No swipe moves it out from under a presented screen, and one on that screen may dismiss it.
    // docs/adr/0018-a-later-stacked-screen-layer-covers-the-screen-beneath.md
    const remedy = best.standing.kind === 'reachable' ? undefined : best.standing.remedy;
    if (remedy?.of === 'presented' && remedy.cover !== undefined) return holdPresented(s, { kind: 'presented', swipes: s.swipes, judged: best, cover: remedy.cover, viewport, ...(remedy.layer !== undefined && { layer: remedy.layer }) }, current === 'settle' && presentedBefore, seen.elapsedMs);
    const standing = best.standing;
    if (noScrollStanding(standing)) return stop(s, { kind: 'overlapped', swipes: s.swipes, judged: best, viewport, standing });
    // Before the stuck turn, which would call it a layout defect.
    const clippedUnderFully = fully && best.standing.facts.clipped.length > 0;
    const unfit = clippedUnderFully ? unfitAlong(best.standing.facts, best.node.rect, drawnScrollViews(now.facts.scene.clips, best.node), { direction: s.rules.direction, moves: cardMoves(s.motion) }) : undefined;
    if (unfit !== undefined) return stop(s, { kind: 'unfit', swipes: s.swipes, judged: best, viewport, unfit });
    // One stroke back before a defect is declared: the shortfall may lie on a side no far-edge test sees. Not where
    // that stroke would only push it out through the edge that cuts it.
    const backUnmoved = answersBack && observed.bestUnmoved;
    const { sliver } = best.standing.facts;
    const outward = (on: Direction): boolean => (!fully && sliver !== undefined && SIDES[sliver.edge].reveals === on) || (unlisted !== undefined && SIDES[unlisted.finding.edge].reveals === on);
    const stuck = stuckTurn(s.course, { stuck: observed.stuck, backUnmoved, outward });
    if (stuck !== undefined) {
      const { on: stuckOn, otherWay } = stuck;
      const strokeBack = otherWay === 'untried' && s.swipes < s.rules.maxSwipes && seen.elapsedMs < s.rules.timeoutMs;
      if (!strokeBack) return stop(s, { kind: 'stuck', swipes: s.swipes, short: unlisted ?? flushCut ?? under ?? shortOf(best), lastStroke: stuckOn, viewport, otherWay });
      s.course = turnBack(s.course, stuckOn);
    }
  }
  // No stroke on a screen no read has shown: strokes drawn blind have dismissed a sheet. No confirming read is spent.
  const bareHeld = bare !== undefined && s.presentedHold === undefined;
  if ((callEvidence(s).of === 'unread' || bareHeld) && seen.elapsedMs < s.rules.timeoutMs) return waitOut(s);
  if (motion.moved?.rebounding === true && mayConfirm(s, seen.elapsedMs)) return confirm(s);
  const decidedNothing = read === undefined || bare !== undefined;
  if ((current === 'settle' || afterProbe) && decidedNothing && mayConfirm(s, seen.elapsedMs)) return confirm(s);
  // Stop on the last read that read: a stroke drawn blind would land on the presented screen.
  if (decidedNothing && s.presentedHold !== undefined) return stop(s, s.presentedHold);
  const missed = (): Miss | undefined =>
    s.everFound ? undefined : (
      missOf({ tree: read?.tree, readError, target: s.rules.target, scrolled: s.swipes > 0, strokes: true })
    );
  const evidence: WaitEvidence = { sighted: s.everFound, treesRead: s.treesRead, readError };
  if (cover !== undefined && cover.above === undefined) return stop(s, { kind: 'covered', swipes: s.swipes, cover, viewport, evidence: { ...evidence, miss: missed() } });
  let exhausted = observed?.exhausted;
  const ends = observed?.ends;
  const around = exhausted === 'matches' ? provenAround(ends, best, now?.facts) : undefined;
  const turned =
    around !== undefined && best !== undefined && observed !== undefined && s.swipes < s.rules.maxSwipes && seen.elapsedMs < s.rules.timeoutMs
      ? turnAtEnd(s.course, { target: best.node.rect, view: around.rect, proof: endProof(s, around, 'matches', observed.streaks), after: s.swipes })
      : undefined;
  if (turned !== undefined) {
    s.course = turned;
    exhausted = undefined;
  }
  // One read is enough: the pair's relation within one dump holds in mid-fling too.
  const movesWith = fully && exhausted === undefined && best !== undefined && now !== undefined ? carriedCover(s.marginKept, best, now.facts) : undefined;
  const next = nextStroke(s.course);
  const { toward, reach, still } = next;
  const learnt = callEvidence(s);
  const kind = strokeKind(learnt, toward);
  const plan = planStroke(s.strokes, {
    toward,
    reach,
    ...strokeBoxes(gesture, s.frame),
    read: now === undefined ? undefined : { facts: now.facts, target: best?.node },
    ...(still !== undefined && { still }),
    ...(!overRegion(s.motion, toward) && { screenBox: true }),
    kind,
    unmoved: (observed?.streaks.tree ?? 0) > 0 && !treeMoved(s.motion),
  });
  // Kept before any branch, so that a presented hold cannot leave it behind.
  s.strokes = plan.memory;
  if (exhausted !== undefined || movesWith !== undefined || s.swipes >= s.rules.maxSwipes || seen.elapsedMs >= s.rules.timeoutMs) {
    let unlocated = false;
    if (now !== undefined) {
      if (seen.unlocated === undefined) return ask('unlocated');
      unlocated = seen.unlocated;
    }
    const touched = exhausted === undefined || now === undefined ? undefined : touchedOn(s.strokes, now.facts, lastDrawn(s.motion));
    const course = courseFacts(s.course);
    const usable = clearForStrokes(s.frame.box, s.frame);
    const across = exhausted === undefined || now === undefined ? undefined : strokedAcross(s.strokes, now.facts, course.lastStroke, usable);
    const beside = now === undefined || s.swipes === 0 ? undefined : strokedBeside(s.strokes, now.facts, course.lastStroke, usable);
    const besideSaid = beside === undefined ? {} : { beside };
    const onPresented = best === undefined || plan.of !== 'hold' ? undefined : plan.presented;
    const miss = missed();
    const by: BoundBy =
      exhausted !== undefined
      ? {
          of: 'exhausted',
          lastStroke: course.lastStroke,
          unchanged: exhausted,
          ...(touched !== undefined && { touched }),
          ...(ends !== undefined && observed !== undefined && { ends: { way: course.lastStroke, ...endProof(s, ends, exhausted, observed.streaks) } }),
          ...(learnt.of === 'unfelt' && (miss === undefined || !saysTopLayerOnly(miss)) && { unlisted: learnt.source }),
          ...(across !== undefined && { across }),
          ...besideSaid,
        }
      : movesWith !== undefined
        ? { of: 'movesWith', offset: movesWith }
        : s.swipes >= s.rules.maxSwipes && bare === undefined
        ? { of: 'maxSwipes', ...besideSaid }
        : { of: 'timeout', timeoutMs: s.rules.timeoutMs, elapsedMs: seen.elapsedMs, reads: s.reads, ...besideSaid };
    return stop(s, {
      kind: 'bound',
      swipes: s.swipes,
      by,
      short: shortfall(s, { readError, bare, found, best, viewport, cover, miss, held: unlisted ?? flushCut ?? under }, by),
      turns: course.turns,
      ...(s.lastCover !== undefined && { keyboard: { cover: s.lastCover, rounds: s.coveredRounds, read: s.treesRead } }),
      unlocated,
      evidence: { ...evidence, miss },
      ...(onPresented !== undefined && { presented: onPresented }),
    });
  }
  switch (plan.of) {
    case 'refuse': {
      // A terminal stop rests on a read that read, so an unread round is confirmed first.
      if (read === undefined && mayConfirm(s, seen.elapsedMs)) return confirm(s);
      const { refused } = plan;
      if (refused.of === 'noRoom') {
        const { within } = s.rules;
        if (within === undefined) throw new Error('scroll round refused a named scroll view with no `within` named');
        return stop(s, { kind: 'within', swipes: s.swipes, within, refused });
      }
      const short = shortfall(s, { readError, bare, found, best, viewport, cover, miss: missed(), held: unlisted ?? flushCut ?? under }, undefined);
      const { toward } = refused;
      if (refused.of === 'zone') return stop(s, { kind: 'zone', swipes: s.swipes, toward, rect: refused.rect, line: refused.line, judged: best, viewport, short });
      if (refused.of === 'clickable') return stop(s, { kind: 'clickable', swipes: s.swipes, toward, node: refused.node, judged: best, viewport, short, ...(refused.unsearched && { unsearched: refused.unsearched }), ...(refused.unmoved && { unmoved: refused.unmoved }) });
      const unfound = refused.unfound === true && { unfound: true as const };
      if (now === undefined) return stop(s, { kind: 'across', swipes: s.swipes, toward, across: { rect: refused.rect, axis: refused.axis }, judged: best, viewport, short, unread: true, ...unfound });
      const across = acrossUnstroked(refused, now.facts, clearForStrokes(s.frame.box, s.frame));
      return stop(s, { kind: 'across', swipes: s.swipes, toward, across, judged: best, viewport, short, ...unfound });
    }
    case 'hold':
      // A stroke that touches down on a presented screen may dismiss it, and moves nothing toward the target.
      return holdPresented(s, { kind: 'presented', swipes: s.swipes, judged: best, viewport, next: plan.presented }, current === 'settle' && presentedBefore, seen.elapsedMs);
    case 'noBox':
      return { state: s as unknown as Rounds, step: { do: 'noBox' } };
    case 'send':
      return send(s, next, plan);
  }
}

function send(s: Mutable<State>, next: NextStroke, plan: StrokeToSend): Next {
  s.strokes = strokeSent(plan.memory);
  s.course = sent(s.course, next);
  s.confirmReads = 0;
  s.since = 'stroke';
  s.swipes++;
  s.owesDrawn = true;
  return { state: s as unknown as Rounds, step: { do: 'stroke', ...plan.stroke } };
}

type Next = { state: Rounds; step: RoundStep };

type VisibleStop = Extract<ScrollOutcome, { kind: 'visible' }>;

/**
 * uiautomator cuts bounds at the screen's edge, so the listed centre of such a match is not its true one. Once a
 * scroll: a card as wide as its carousel would be swung to and fro.
 */
function centreStroke(s: Mutable<State>, visible: VisibleStop, { gesture, facts, elapsedMs }: { gesture: Rect | undefined; facts: TreeFacts; elapsedMs: number }): Next {
  if (s.centreStroked || s.swipes >= s.rules.maxSwipes || elapsedMs >= s.rules.timeoutMs) return stop(s, visible);
  const { judged } = visible;
  const next = nextStroke(s.course);
  const still = unknownCentreNeeds(judged, next.toward);
  if (still === undefined || next.turn) return stop(s, visible);
  const plan = planStroke(s.strokes, {
    toward: next.toward,
    reach: next.reach,
    ...strokeBoxes(gesture, s.frame),
    read: { facts, target: judged.node },
    still,
    ...(!overRegion(s.motion, next.toward) && { screenBox: true }),
    kind: strokeKind(callEvidence(s), next.toward),
  });
  if (plan.of !== 'send') return stop(s, visible);
  s.centreStroked = true;
  return send(s, next, plan);
}

function strokeBoxes(gesture: Rect | undefined, frame: Frame): Pick<StrokeAsk, 'gesture' | 'usable' | 'gestureTop'> {
  if (gesture === undefined) return { gesture };
  const gestureTop = gestureLine(gesture, frame);
  return { gesture, usable: clearForStrokes(gesture, frame), ...(gestureTop !== undefined && { gestureTop }) };
}

function holdPresented(s: Mutable<State>, outcome: Extract<ScrollOutcome, { kind: 'presented' }>, confirming: boolean, elapsedMs: number): { state: Rounds; step: RoundStep } {
  if (confirming || !mayConfirm(s, elapsedMs)) return stop(s, outcome);
  s.presentedHold = outcome;
  return confirm(s);
}

/** Not a step of the course: a probe against the caller's direction is no turn and halves no reach. */
function probe(s: Mutable<State>, { toward, stroke, memory, check }: Extract<FlushVerdict, { of: 'probe' }>): { state: Rounds; step: RoundStep } {
  s.flush = check;
  s.strokes = strokeSent(memory);
  s.course = probeSent(s.course, toward);
  s.confirmReads = 0;
  s.since = 'stroke';
  s.swipes++;
  s.owesDrawn = true;
  return { state: s as unknown as Rounds, step: { do: 'stroke', ...stroke, probe: true } };
}

function confirm(s: Mutable<State>): { state: Rounds; step: RoundStep } {
  s.confirmReads++;
  return waitOut(s);
}

function waitOut(s: Mutable<State>): { state: Rounds; step: RoundStep } {
  s.since = 'settle';
  return { state: s as unknown as Rounds, step: { do: 'confirm' } };
}

function stop(s: Mutable<State>, outcome: ScrollOutcome): { state: Rounds; step: RoundStep } {
  s.done = true;
  const detent = detentMove(s);
  const { endTurn } = courseFacts(s.course);
  return { state: s as unknown as Rounds, step: { do: 'stop', outcome: { ...outcome, ...(detent !== undefined && { detent }), ...(endTurn !== undefined && { endTurn }) } } };
}

function provenAround(view: UiNode | undefined, best: Judged | undefined, facts: TreeFacts | undefined): UiNode | undefined {
  if (view === undefined || best === undefined || facts === undefined) return undefined;
  const views = facts.scene.clips.scrollViewsOf(best.node);
  return views.told && views.views.includes(view) ? view : undefined;
}

function endProof(s: State, view: UiNode, unchanged: 'matches' | 'tree', streaks: Streaks): Omit<EndProof, 'way'> {
  return { scrollView: quoted(view), unmoved: Math.min(unchanged === 'tree' ? streaks.tree : streaks.all, s.swipes) };
}

function detentMove({ detents }: State): DetentMove | undefined {
  if (detents === undefined) return undefined;
  const { first, last } = detents;
  if (first === undefined || last === undefined || first.grabbers !== last.grabbers || first.detent === last.detent) return undefined;
  return { from: first.detent, to: last.detent };
}

/**
 * `unfelt`: strokes may be landing on a layer the source does not list, such as a sheet over the screen
 * (docs/adr/0018-a-later-stacked-screen-layer-covers-the-screen-beneath.md).
 */
type CallEvidence = { of: 'unread' } | { of: 'unfelt'; source: TopLayerOnlySource } | { of: 'felt'; source?: TopLayerOnlySource };

function callEvidence(s: State): CallEvidence {
  const last = s.screenBefore?.tree;
  if (last === undefined) return { of: 'unread' };
  const source = dialectOf(last).topLayerOnly;
  if (source === undefined) return { of: 'felt' };
  return !s.everFound && !treeMoved(s.motion) ? { of: 'unfelt', source } : { of: 'felt', source };
}

/**
 * A finger dragged down dismisses a sheet, so `up` starts with a feeler. idb's full strokes are paced: an unpaced one
 * flings a SwiftUI list past rows no read has listed.
 */
function strokeKind(evidence: CallEvidence, toward: Direction): StrokeKind {
  if (toward === 'up' && evidence.of === 'unfelt') return 'feeler';
  return evidence.of !== 'unread' && evidence.source === 'idb' ? 'paced' : 'full';
}

interface BoundRound {
  readonly readError: Error | undefined;
  readonly bare: BareReading | undefined;
  readonly found: readonly UiNode[];
  readonly best: Judged | undefined;
  readonly viewport: Rect;
  readonly cover: AppliedKeyboard | undefined;
  readonly miss: Miss | undefined;
  readonly held: Extract<InFrameShort, { of: 'unlisted' | 'carriedUnder' }> | FlushCut | undefined;
}

function shortfall(s: State, { readError, bare, found, best, viewport, cover, miss, held }: BoundRound, by: BoundBy | undefined): Shortfall {
  if (readError !== undefined) return s.treesRead === 0 ? { of: 'neverRead', error: readError } : { of: 'readFailed', error: readError };
  if (bare !== undefined) return { of: 'bare', reading: bare };
  if (held !== undefined) return held;
  if (best !== undefined && best.standing.facts.visible > 0) return shortOf(best);
  const left = s.inFrameAfter;
  const { past, far } = courseFacts(s.course);
  if (found.length === 0) {
    if (left !== undefined) return { of: 'gone', inFrameAfter: left };
    if (s.inTreeAfter !== undefined) return { of: 'left', inTreeAfter: s.inTreeAfter, ...(past !== undefined && { past }) };
    // Never found means no turn was drawn, so the far side is unstroked.
    const ranToEnd = treeMoved(s.motion) && by?.of === 'exhausted' && by.unchanged === 'tree' && by.touched === undefined;
    const unseen = by?.of === 'exhausted' ? undefined : unseenStrokes(s.motion);
    return { of: 'absent', ...(ranToEnd && { unsearched: far }), ...(miss !== undefined && { miss }), ...(unseen !== undefined && { unseen }) };
  }
  return {
    of: 'offFrame',
    rect: (best?.node ?? found[0]).rect,
    ...(left !== undefined && { inFrameAfter: left }),
    viewport,
    ...(cover !== undefined && { cover }),
    eitherWayUp: s.frame.boxes.length > 1 && cover?.above === undefined,
    ...(past !== undefined && { past }),
    ...(best !== undefined && outsideItsScrollView(best.standing) && { outside: best.standing.scroller }),
  };
}
