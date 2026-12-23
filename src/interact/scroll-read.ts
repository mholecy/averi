import { isTyped, type DeviceScreen, type Rect, type ScrollAxis, type UiNode } from '../adapters/types.js';
import { axisOfEdge, rectIntersection, rectWithin, screenOf, type Edge } from '../ui-tree/geometry.js';
import { toldFrame, type Clips } from '../ui-tree/scroll-clips.js';
import type { Cover } from '../ui-tree/cover.js';
import type { SurfaceFinding } from '../ui-tree/eyes.js';
import type { KeyboardCover } from '../ui-tree/keyboard-cover.js';
import { coverLine, type KeyboardLine } from '../ui-tree/keyboard-position.js';
import { lookAt, lookTold, type Look } from '../ui-tree/look.js';
import { sheetDetent, showsProgress, treeFingerprint, type SheetDetent } from '../ui-tree/screen-identity.js';
import type { SeenOrder } from '../ui-tree/seen-order.js';
import type { KeyboardRemedy } from '../ui-tree/soft-keyboard.js';
import { keyboardUp, type KeyboardUp } from './target-text.js';
import type { CarriedUnder } from './motion-ledger.js';
import { inferredAlong, type CallMotion } from './unfit-axis.js';
import { bandRect, farEdgeFrames, type Scene, type ScrollViewCut, type Standing, type StandingFacts, type SystemBar, type TouchPurpose } from '../ui-tree/standing.js';
import type { UsableScreen } from '../ui-tree/usable-screen.js';

/**
 * What ONE read of the screen means for `scroll_until`: `judgeRead(read,
 * screen, fully, corroborated?)` — a pure function of the read (its tree,
 * the matches the driver found in it and the synchronous facts of its
 * keyboard reading), the round's frame (the usable screen's judging part)
 * and the stop's `fully`. Its answer is the read's judgement, or that the
 * witness must be asked first:
 * - the tree's facts (`TreeFacts`), derived once;
 * - the keyboard cover that applies — a reading's (`offeredKeyboard`), the
 *   witness standing by it, or idb's band (`bandKeyboardOf`), which no
 *   witness stands by — and the reading's offered cover, applied or not;
 * - the best match judged (`judge`), box by box over the boxes that count
 *   (`judgeOver`), and judged again above the cover when one applies;
 * - the frames the far edge is judged in, and the frames the short-of test
 *   reads;
 * - the keyboard this read's strokes stay above, its line `strokeLine`'s.
 * What it means ACROSS reads — motion, settle, the probe, stuck, the bound
 * and the next stroke — is interact/scroll-rounds.ts#round's, which calls
 * this once per read that read and keeps nothing of it but what the next
 * steps read.
 *
 * THE WITNESS RULE, decided here: the round judges twice when a keyboard is
 * up — over the whole screen, and over the screen ABOVE the cover. When the
 * two say the same and the match stops the round cleanly either way, the
 * cover is MOOT: it changes nothing, and is neither asked about nor
 * reported. Otherwise a reading's cover is applied only once the witness
 * (the reading's `corroborated()`) stands by it, asked THIS read and never
 * remembered — a scroll can hide a keyboard (a list that dismisses it on
 * drag) and leave the window state stale-shown behind it — so the answer is
 * `{ ask: 'witness' }` until the round re-enters with `corroborated`, and
 * the covered judgement replaces the whole one only when the witness stood
 * by it. idb's band asks no witness: it is read off the very tree being
 * judged. At most one witness a read, asked before anything the round does
 * with the read — so before the deadline is consulted (the round's ORDER).
 * The probe's late witness, for a cover the moot rule left unasked, is the
 * round's (it needs the stop and the probe first); it reads `offered`.
 *
 * Pure: no adapter, no clock, no I/O. Cost: one `factsOf` (the scene, the
 * main scroller, the fingerprint, the progress check), one standing per
 * match per box that counts, and per match again above an applied cover.
 */

/** What a read followed: the scroll's start, a stroke, or a settle pause that sent nothing (a confirming read). */
export type Since = 'start' | 'stroke' | 'settle';

/**
 * A tree that read, as the round needs it: the TREE itself — the round
 * derives what it asks of it (`TreeFacts`) — the matches the driver found
 * in it, and the SYNCHRONOUS facts of the round's keyboard reading
 * (ui-tree/keyboard-cover.ts#readKeyboard), never the reading itself: its
 * two async questions reach the round only as answers to an `ask`, and a
 * reading is never held across rounds (the keyboard-cover.ts doc's rule) —
 * the driver builds one per round.
 *
 * The facts derived from the tree — the matches' clipping ancestors, the
 * screen's own scroll view, the tree's fingerprint and whether it showed
 * progress — are pure functions of the tree, so the read's judgement
 * derives them (`factsOf`): a driver cannot omit one and silently disable a
 * rule.
 */
export interface RoundRead {
  /**
   * This round's tree, as read (in-process data: the round stays pure).
   * Never mutated once handed in — by the driver, a test or the round:
   * its facts (`factsOf`) are derived from it on each call, so a tree
   * changed between an `ask` and the re-entry would be judged by two
   * different trees in one round.
   */
  tree: UiNode;
  /** The matches of the target to judge, in tree order (resolve.ts#matchesToJudge: the one the next tap acts on when the preference picks one, else every match) — nodes OF `tree`: their clipping ancestors are looked up by identity. */
  found: readonly UiNode[];
  /** The reading's `cover()`: everything a shown keyboard covers; undefined when hidden or unknown. */
  cover?: KeyboardCover;
  /** The reading's `ofKeyboard`: is this node the keyboard's own UI (judged against the whole screen, never under the band)? */
  ofKeyboard: (node: UiNode) => boolean;
  /** The reading's `remedy` — what the adapter can do about a covering keyboard — for a round under idb's band, applied or moot (its sentences, and `ReadJudgement.strokeKeyboard`), which no `cover` carries. */
  remedy: KeyboardRemedy;
  /**
   * The order a screenshot saw of controls `tree` lists in reading order (ui-tree/seen-order.ts) — the round's answer to
   * its `ask order` (scroll-rounds.ts#round), which the read's scene is told (`factsOf`); absent before it, and on every
   * read that asks none.
   */
  seen?: SeenOrder;
}

/**
 * What the round asks of a tree that read — derived by `factsOf` (`judgeRead`), never handed in: the read's LOOK
 * (ui-tree/look.ts#Look, with the round's synchronous reading facts, `RoundRead.ofKeyboard`) and the scroll's own facts
 * of the tree. Of the look:
 * - its `scene`, once a round: the judgement (`judge`, `Scene.standing`); a match's clipping ancestors, nearest first
 *   (`clips.cutChain`) — Android's scroll containers, to whose edges uiautomator cuts the match's bounds (most of the
 *   time: ui-tree/scroll-clips.ts#Clips.drawnIn judges a rect past them); empty when it has none (every node of an iOS
 *   tree) — for the `fully: true` stop's flush check (flush-check.ts); the scroll views a stroke can move a found
 *   target in (`clips.scrollViewsOf`, each dialect's own: the clipping ones, else every one that scrolls; untold on
 *   idb), whose rects interact/stroke-plan.ts#seeRead takes as the candidates of the box the strokes are drawn in; what
 *   is drawn OVER a scroll view (the floating tab bar) — `order.drawnOver`, what a stroke over it keeps clear of
 *   (stroke-plan.ts#strokeRoom cuts the box above them), and `order.drawnOverAt`, the one a stroke that still touched
 *   down on it names (stroke-plan.ts#touchedOn), asked of those rects and the one `mainScroller` gives, undefined when
 *   this tree has no container with that rect (one remembered from an earlier read: the list has moved since);
 * - its `keyboard` position: idb's keyboard band (`line`), the line the strokes stay above (`strokeLine`) and the round
 *   judges under (`bandKeyboardOf`), and which nodes are the keyboard's own (`owns`: the reading's `ofKeyboard`, idb's
 *   band's nodes), judged against the whole screen. The reading's line is the round's protocol's (`offeredKeyboard`), never
 *   the position's: the look holds no `cover` to ask.
 */
export interface TreeFacts extends Look<Pick<RoundRead, 'ofKeyboard'>> {
  /**
   * The screen's own scroll view (`mainScrollerOf`), for a stroke while the target's own container is not known (it
   * has not been read yet): the largest clipping container where some node clips (Android; none where nothing clips),
   * else the scroll view drawn largest on the screen, listing content, that no presented screen covers (WDA), else the
   * largest of bare rows that scrolls along `along`, the stroke's axis. Undefined when the tree has none, when a typed
   * layer (an alert) is presented over the screen or listed alone, and on idb's flat list.
   */
  mainScroller(along: ScrollAxis): Rect | undefined;
  /**
   * A cheap fingerprint of the WHOLE tree (ui-tree/screen-identity.ts
   * #treeFingerprint) — every node's role, label, identifier, value and
   * rect — for "the strokes changed nothing at all" when the target is not
   * in the tree (UNMOVED_STROKES_EXHAUST).
   */
  fingerprint: string;
  /**
   * The tree shows a progress indicator (ui-tree/screen-identity.ts#showsProgress:
   * a `progress` node with area — Android's ProgressBar, which a Compose
   * progress indicator also dumps as; through WDA an iOS ActivityIndicator,
   * D27; through idb its spinner spellings, D50) — the screen may be
   * loading, so an unchanged fingerprint does not say the content is
   * exhausted.
   */
  loading: boolean;
  /**
   * The tree's top sheet's grabber: its detent and how many grabbers the tree holds (ui-tree/screen-identity.ts#sheetDetent),
   * undefined when it holds none — compared between the scroll's first and last reads (scroll-rounds.ts#DetentMove).
   */
  detent: SheetDetent | undefined;
}

/**
 * `TreeFacts` of a read: its look (the scene's draw order and clip facts and
 * the keyboard position, each derived on first use), the main scroller (on first use too), the fingerprint, the
 * progress check and the sheet's detent. Derived ONCE per `judgeRead` — once per call of
 * scroll-rounds.ts#round that read — BEFORE the judgement, and handed to it
 * and along (`ReadJudgement.facts`, which the round keeps for the steps
 * after the judgement) — each fact from one derivation. A call that
 * re-enters after an `ask witness` (the ask most re-entries are for, which
 * needs only the judgement), an `ask unlocated` (a `fully: true` or bound
 * stop, once a scroll) or an `ask witness` before a probe derives them
 * again: the module holds no state between calls, so nothing is cached —
 * the fingerprint, the progress check and the main scroller are walked
 * on a round that then asks for the witness too, a pure walk of an
 * in-memory tree beside a device read.
 */
function factsOf({ tree, ofKeyboard, seen }: Pick<RoundRead, 'tree' | 'ofKeyboard' | 'seen'>): TreeFacts {
  // Told the order the eyes saw, on the read that asked them (`RoundRead.seen`): the same told look as the tap's (ui-tree/eyes.ts#judgedWithOrder).
  const look = seen === undefined ? lookAt(tree, { ofKeyboard }) : lookTold({ tree, reading: { ofKeyboard } }, seen);
  // The look's members through getters: derived on first use, as the look derives them (a spread would evaluate them).
  const main = new Map<ScrollAxis, Rect | undefined>();
  return {
    tree,
    reading: look.reading,
    get scene() {
      return look.scene;
    },
    get keyboard() {
      return look.keyboard;
    },
    mainScroller(along) {
      if (!main.has(along)) main.set(along, mainScrollerOf(tree, look.scene, ofKeyboard, along));
      return main.get(along);
    },
    fingerprint: treeFingerprint(tree),
    loading: showsProgress(tree),
    detent: sheetDetent(tree),
  };
}

/**
 * The screen's own scroll view for a stroke for no known target (`TreeFacts.mainScroller`), as its rect, by the kind
 * of the tree's answer (ui-tree/scroll-clips.ts#Clips.mainScrollViews, meeting the tree's screen, none of the
 * keyboard's own: `ofKeyboard`) —
 * - `clipping`: that one (Android's largest scroller) as it is;
 * - `drawn`: the first that no presented screen covers (draw-order.ts#DrawOrder.presentedOver: a sheet's surface over
 *   the list it was presented from — form-picker's country sheet over the form's own list, which WDA does not always
 *   mark hidden), so a sheet's own list is the one stroked; none when the topmost layer the source marks
 *   (presentation.ts#Presentation.topmost: an alert, an action sheet, a popover, a dialog), or the one it lists alone
 *   (presentation.ts#Presentation.alone: its root marked so), is a TYPED one, whose element takes every touch and is no
 *   list — the screen box then, and over a layer drawn over the screen the stroke guard's presented stop
 *   (stroke-plan.ts#planStroke's `hold`); none when none is left. The views that list content first, then those of bare
 *   rows that scroll along `along`: one across the stroke is no main scroller, so it never refuses it (A188);
 * - `none` and `untold` (idb's flat list, which lists no scroll view): undefined.
 * Derived when first asked along an axis (`factsOf`): the scene's draw order, which the judgement asks for anyway.
 */
export function mainScrollerOf(tree: UiNode, scene: Pick<Scene, 'clips' | 'order'>, ofKeyboard: (node: UiNode) => boolean, along: ScrollAxis): Rect | undefined {
  const answer = scene.clips.mainScrollViews(screenOf(tree), ofKeyboard);
  switch (answer.kind) {
    case 'clipping':
      return { ...answer.view.rect };
    case 'drawn': {
      const { topmost, alone } = scene.order.presentation;
      if ([topmost, alone].some((layer) => layer !== undefined && isTyped(layer.kind))) return undefined;
      const main = [...answer.views, ...answer.bare.filter((v) => v.axis === along).map((v) => v.node)].find((n) => scene.order.presentedOver(n) === undefined);
      return main === undefined ? undefined : { ...main.rect };
    }
    case 'none':
    case 'untold':
      return undefined;
  }
}

/**
 * A shown soft keyboard as the round may apply it — a reading's (`offeredKeyboard`), or idb's band (`bandKeyboardOf`): its frame,
 * the part of the screen it leaves — everything above its TOP edge, full
 * width — and what the adapter can do about it. Above the top edge, not
 * around the band: a docked keyboard (Android IME [0,1398][1080,2220], WDA
 * band from y 539/589 of 874) runs to the bottom, so the two are the same;
 * a band that does not costs content below it, which can only make the
 * scroll swipe more or fail naming the keyboard — never report as visible
 * what is under it. `above` undefined: the band starts at or above y 0 and
 * leaves nothing (a full-screen extract-mode IME, unmeasured).
 *
 * `topCover` is the HIGHEST covered rect (`KeyboardCover.top`), not always
 * the inset band: with a floating Gboard (measured on API 33) it is the panel,
 * [359,1269][1040,1912], 681 px wide and mid-screen. The
 * invariant: only its `.y` is meaningful as a cut — the rect need not be
 * full width nor reach the bottom; the rest of it is quoted in messages.
 * One part of the screen below that edge is the app's again: the panel
 * gap (`gap`, judged by `inGap`). The cost of the full-width cut that is
 * left, accepted (it never certifies a covered target): content BESIDE a
 * panel, in its rows, or partly in the gap and partly beside or under the
 * panel's rows, is never judged visible, so a target there that cannot be
 * scrolled above the panel fails `scroll_until` with the keyboard named,
 * though the tap guard — which tests the panel's rect itself — would tap
 * it; and a panel dragged near the top leaves a short stroke box (a
 * residual). docs/adr/0027-a-floating-keyboards-panel-gap-is-the-apps-screen.md
 */
export interface AppliedKeyboard {
  topCover: Rect;
  above: DeviceScreen | undefined;
  /** The strip between a floating keyboard's panels and its band, which none of it covers (`KeyboardCover.gap`): a reading's cover only, never idb's band. */
  gap?: Rect;
  remedy: KeyboardRemedy;
  /** Its top edge as a keyboard line (`line.y` is `topCover.y`): witnessed for a reading's cover, which the witness stood by; unwitnessed for idb's band (`bandKeyboardOf`), which no reading stands by — a centre under it stops nothing. */
  line: KeyboardLine;
}

/** The applied keyboard as a remedy names it (target-text.ts#KeyboardUp): its line's `y` and its `remedy`. */
export const keyboardUpOf = ({ line, remedy }: AppliedKeyboard): KeyboardUp => keyboardUp(line, remedy);

/**
 * One match as judged: the keyboard cover it was judged under (none for a
 * whole-screen judgement, a keyboard-side node or a clean stop in the panel
 * gap, `inGap`) and where it stands for the stop
 * (ui-tree/standing.ts#Scene.standing) — the kind `stops` and
 * `shortOf` read, and the facts the rest of the round and the sentences
 * read: how much of it is in the frame, the frame's edges it extends past,
 * what of the app is drawn over it inside that frame (the covers, the one
 * over its centre, how much of it shows) and its cut to a sliver.
 */
export interface Judged {
  node: UiNode;
  under?: AppliedKeyboard;
  standing: Standing;
}

type StopOf = Exclude<TouchPurpose['of'], 'tap'>;

export interface ReadJudgement {
  /** The tree's facts, derived once (`factsOf`). */
  readonly facts: TreeFacts;
  /** The match judged best (`judge`), under the applied cover when one applies; undefined when the read found none. */
  readonly best: Judged | undefined;
  /** The cover the read applied — the reading's once the witness stood by it, or idb's band — or none (moot, denied, or no keyboard). */
  readonly cover: AppliedKeyboard | undefined;
  /** The reading's cover, applied or not — for the probe's late witness (flush-check.ts#FlushVerdict's `witness`, which the round asks). Never idb's band. */
  readonly offered: AppliedKeyboard | undefined;
  /**
   * The frames the far edge is judged in (ui-tree/standing.ts#farEdgeFrames):
   * the screen above an applied cover, else every box that counts — each
   * below the status band, and above the navigation band for a `fully` stop
   * the band's region refused.
   */
  readonly frames: readonly Rect[];
  /** `frames` uncut at the navigation band — the frames short of the far edge is judged in. */
  readonly uncutFrames: readonly Rect[];
  /** The keyboard this read's strokes stay above: its line `strokeLine`'s, of the applied cover and idb's band; its remedy the applied cover's, else the read's (idb's band carries the read's, `bandKeyboardOf`). */
  readonly strokeKeyboard: KeyboardUp | undefined;
}

/**
 * What `read` means for the scroll, judged in `screen` (the round's frame)
 * for a stop of `fully`: the read's judgement, or `{ ask: 'witness' }` when
 * a reading's cover changes the judgement and `corroborated` (the witness's
 * answer, on the round's re-entry) is not given yet. The module doc has
 * the rule.
 */
export function judgeRead(read: RoundRead, screen: UsableScreen, fully: boolean, corroborated?: boolean): { ask: 'witness' } | ReadJudgement {
  const viewport = screen.box;
  const { found } = read;
  const stop: StopOf = fully ? 'fully' : 'stop';
  // The round judged twice when a keyboard is up: over the whole screen,
  // and over the screen ABOVE the cover (`offeredKeyboard`) — the covered judgement
  // stands only when the band changes the round and the witness stood by it.
  const offered = offeredKeyboard(read.cover, viewport);
  // The tree's facts, once a read (`factsOf`): what is drawn over what
  // (ui-tree/draw-order.ts) — the judgement's covers, and the stroke's —
  // each match's clipping ancestors, for the plain stop's sliver rule
  // (`stops`), and the rest the round's steps after the judgement read.
  const facts = factsOf(read);
  const whole = judgeOver(found, screen, facts, stop);
  // Where the keyboard lies on this read (the look's position, ui-tree/keyboard-position.ts): idb's band from the scene's
  // draw order, and which nodes are the keyboard's own — the read's `ofKeyboard`; the reading's line is the round's
  // protocol's (`offeredKeyboard`).
  const position = facts.keyboard;
  // idb's band (`bandKeyboardOf`), when no reading offers a cover — never both: idb's reading is always `unknown`.
  const band = offered !== undefined ? undefined : bandKeyboardOf(position.line(), viewport, read.remedy);
  const applied = offered ?? band;
  let cover: AppliedKeyboard | undefined;
  let best = whole;
  if (applied !== undefined) {
    // The keyboard's own UI is judged against the whole screen: the reading's (WDA's marks), and idb's band's own nodes.
    const covered = judge(found, screen, facts, stop, { cover: applied, owns: position.owns });
    // Moot: the read stops the round cleanly either way, on the same
    // judgement — the band changes nothing, and is neither asked about nor
    // reported. Otherwise the witness is asked THIS read (the module doc).
    const moot = endsClean(whole) && sameJudgement(whole, covered);
    if (!moot) {
      // idb's band asks no witness: no reading stands by it, nor could deny it (`bandKeyboardOf`).
      if (offered === undefined) {
        cover = applied;
        best = covered;
      } else {
        if (corroborated === undefined) return { ask: 'witness' };
        if (corroborated) {
          cover = offered;
          best = covered;
        }
      }
    }
  }
  // The frames this read was judged in — the screen above an applied
  // keyboard, else every box that counts — for where the target stands
  // against the far edge, cut by standing's own band cut
  // (ui-tree/standing.ts#farEdgeFrames), which reads the best standing's
  // band for the navigation cut.
  const { frames, uncutFrames } = farEdgeFrames(screen, best?.standing, cover?.above);
  // The keyboard this read's strokes stay above — its line the cover's and idb's band's,
  // whether or not the read applied the band (`strokeLine`).
  return { facts, best, cover, offered, frames, uncutFrames, strokeKeyboard: keyboardUp(strokeLine(cover, facts), cover?.remedy ?? read.remedy) };
}

/** The cover a reading offers, its line the cover's (ui-tree/keyboard-position.ts#coverLine), or none: not shown, or a band whose top lies at or below the screen's bottom (it covers nothing on it). */
function offeredKeyboard(shown: KeyboardCover | undefined, viewport: DeviceScreen): AppliedKeyboard | undefined {
  if (shown === undefined) return undefined;
  // The highest covered rect, not always the inset band: a floating
  // Gboard's panel mid-screen above its 132-px strip — so a target
  // behind it is judged under the cover and the stroke starts above it. Full
  // width above its top, as for any band that does not reach the sides.
  // docs/bugs/2026-10-05-android-floating-gboard-keyboard.md
  const topCover = shown.top;
  if (topCover.y >= viewport.height) return undefined;
  return { topCover, above: aboveTop(topCover.y, viewport), ...(shown.gap !== undefined && { gap: shown.gap }), remedy: shown.remedy, line: coverLine(shown) };
}

/**
 * idb's band as a keyboard the round applies (`AppliedKeyboard`): its line
 * (ui-tree/keyboard-position.ts#KeyboardPosition.line, no reading) as the band's rect —
 * the viewport's width from the line to its bottom, the shape idb's band
 * has (soft-keyboard.ts#flatListKeyboardBand) — with the reading's
 * `remedy`. Applied with no witness: it is read off the very tree being
 * judged. None when there is no band, or it lies at or below the
 * viewport's bottom.
 * docs/adr/0006-idb-keyboard-band-is-a-keyboard-line.md
 */
function bandKeyboardOf(line: KeyboardLine | undefined, viewport: DeviceScreen & { x: number; y: number }, remedy: KeyboardRemedy): AppliedKeyboard | undefined {
  if (line === undefined || line.y >= viewport.y + viewport.height) return undefined;
  const topCover = bandRect(line, viewport);
  return { topCover, above: aboveTop(line.y, viewport), remedy, line };
}

const aboveTop = (y: number, viewport: DeviceScreen): DeviceScreen | undefined => (y <= 0 ? undefined : { width: viewport.width, height: y });

/**
 * The top edge a stroke is kept above (stroke-plan.ts#strokeRoom's `coverTop`):
 * the keyboard line (the read's look's ui-tree/keyboard-position.ts#KeyboardPosition.line) of the applied
 * cover's line and idb's band (`TreeFacts.keyboard`) — the band
 * whether or not the round applied it (a moot band changes no judgement,
 * but a stroke on it touches a key: the Contacts form and the SWIFT form's
 * number pad were stroked from y 699).
 * docs/bugs/2026-10-09-ios-idb-scroll-stroke-starts-on-the-soft-keyboard.md
 * No guard on where the band lies in the gesture box: a top at or below
 * the box's bottom changes no stroke (stroke-plan.ts#strokeRoom and swipe.ts#swipeVectorAbove keep the whole box — pinned in
 * tests/interact/scroll.test.ts), and one at or above its top cannot occur:
 * the band starts below the top bar's line, a fifth of the screen down.
 */
export function strokeLine(cover: AppliedKeyboard | undefined, facts: Pick<TreeFacts, 'keyboard'>): KeyboardLine | undefined {
  return facts.keyboard.line(undefined, cover?.line);
}

/**
 * The MOST revealed match, not the first: an id can sit on a container and
 * its child, and reporting the clipped one of the two would invent a defect
 * (the driver hands in only the match the next tap acts on when the
 * preference picks one — resolve.ts#matchesToJudge — so this chooses only
 * among matches the tap could not tell apart either).
 * Most revealed by what SHOWS — in the frame and under nothing of the app —
 * which is what is in the frame when nothing is drawn over it; a match
 * that stops the round first (`better`). Each match's standing for the stop
 * is the scene's (ui-tree/standing.ts#Scene.standing), in the frame's box
 * with its system bands. Under a cover, a keyboard-side node (the round's
 * reading's `ofKeyboard`, one walk per round) is judged against the whole
 * screen; every other node against the part above the cover's top edge, or
 * in the cover's panel gap (`inGap`), and what is drawn over a node is
 * counted only there: a bar under the keyboard covers nothing the round can
 * see.
 */
function judge(
  found: readonly UiNode[],
  frame: UsableScreen,
  facts: Pick<TreeFacts, 'scene'>,
  stop: StopOf,
  cover?: { cover: AppliedKeyboard; owns: (node: UiNode) => boolean },
): Judged | undefined {
  const scored = found.map((node): Judged => {
    const under = cover === undefined || cover.owns(node) ? undefined : cover.cover;
    // A clean stop in the gap is judged under no cover: none of the keyboard lies over it, so no sentence names one.
    const gapped = under === undefined ? undefined : inGap(node, frame, facts, stop, under);
    if (gapped !== undefined) return { node, standing: gapped };
    const standing = facts.scene.standing(node, frame, { of: stop, ...(under !== undefined && { keyboardTop: under.line }) });
    return { node, ...(under !== undefined && { under }), standing };
  });
  return scored.sort((a, b) => better(a, b))[0];
}

/**
 * A match judged in the cover's panel gap (`AppliedKeyboard.gap`), when its rect lies WHOLLY inside it — no part beside
 * or under a panel, none on the band — and it stops cleanly there: reachable, all of it in the gap, no edge clipped.
 * Undefined otherwise, and the judgement above the cover's top edge stands, worded as it is: a gap judgement that does
 * not stop clean is dropped, never worded. A clean one is what the whole screen says too (the whole holds the gap), so
 * the witness rule finds the cover moot (`judgeRead`) and the reply is the no-keyboard one. The gap is no stroke box: a
 * stroke stays above the cover's top edge (`strokeLine`).
 * docs/adr/0027-a-floating-keyboards-panel-gap-is-the-apps-screen.md
 */
function inGap(node: UiNode, frame: UsableScreen, facts: Pick<TreeFacts, 'scene'>, stop: StopOf, { gap }: AppliedKeyboard): Standing | undefined {
  if (gap === undefined || !rectWithin(node.rect, gap)) return undefined;
  const box = rectIntersection(gap, frame.box);
  if (box === undefined) return undefined;
  const standing = facts.scene.standing(node, { ...frame, box, boxes: [box] }, { of: stop });
  return stops({ node, standing }) && standing.facts.visible === 1 && standing.facts.clipped.length === 0 ? standing : undefined;
}

/** The whole-screen judgement over every box that counts (`UsableScreen.boxes`): the best-revealed match in any — "either way up" when there are two. */
function judgeOver(found: readonly UiNode[], frame: UsableScreen, facts: Pick<TreeFacts, 'scene'>, stop: StopOf): Judged | undefined {
  return frame.boxes
    .map((box) => judge(found, { ...frame, box }, facts, stop))
    .reduce<Judged | undefined>((best, j) => (j !== undefined && (best === undefined || better(j, best) < 0) ? j : best), undefined);
}

/**
 * The order of two judgements, best first (a comparator): a match that
 * STOPS the round (`stops`) before one that does not — a match showing
 * more but with its centre covered must not hide one the next tap would hit
 * — then the one more of which shows (`shows` ranks only; ui-tree/standing.ts
 * #bandShows says what it counts under the status band).
 * docs/adr/0008-scroll-until-exposure-box-below-status-band.md
 */
function better(a: Judged, b: Judged): number {
  return Number(stops(b)) - Number(stops(a)) || b.standing.facts.shows - a.standing.facts.shows;
}

/**
 * A stop that claims "fully visible": nothing of the match clipped, nothing of the app listed over it — one predicate
 * for the round (the claim the eyes confirm, ui-tree/eyes.ts) and the reply (scroll-text.ts#describeScrollResult).
 */
export const fullyClaimed = ({ clipped, covered }: { readonly clipped: readonly unknown[]; readonly covered: boolean }): boolean => clipped.length === 0 && !covered;

/**
 * How much less than its scroll view's room a target may be along an axis and still count as filling it (`unfitAlong`),
 * and how much less than that room the drawn frame may be and still count as the scroll view's own: a pixel, a rounding
 * of the source's bounds — as scroll-clips.ts's MOTION_EDGE_SLACK reads an edge flush with a frame's; the same pixel is how
 * far a card must shift to count as moved by a stroke (motion-ledger.ts#cardMoved, D59). A target with more room than
 * that fits at a range of offsets, however narrow, and is stroked for; one with a little more (under about the shortest
 * stroke's carry, ~53 px) can still run to the bound (ADR 0021, residual 3).
 */
export const FIT_ROOM_PX = 1;

/**
 * One of the scroll views a target is drawn in, as `unfitAlong` asks of it (`drawnScrollViews`): the node, and the
 * axis the tree tells it scrolls on (scroll-clips.ts#Clips.axesOf), undefined where it cannot tell.
 */
export interface DrawnScrollView {
  readonly node: UiNode;
  readonly axis: ScrollAxis | undefined;
}

/**
 * The scroll views `unfitAlong` judges a node against: the makers of the frame it is drawn in
 * (scroll-clips.ts#Clips.drawnIn's `scrollers` — every ancestor that scrolls, nearest first), each with its axis
 * (`Clips.axesOf`, by its rect); none on a tree that tells none. The drawn frame's on purpose, not the scroll views a
 * stroke can move it in (`Clips.scrollViewsOf`): the room a too-large target is judged in is the frame it was judged
 * clipped by, whose makers include a list whose content fits — the chooser's `resolver_list` inside its clipping
 * `contentPanel` gives its rows their room. On the committed trees the two answers differ there and on
 * scroll-collapsing only (tests/ui-tree/scroll-clips-trees.test.ts).
 */
export function drawnScrollViews(clips: Pick<Clips, 'drawnIn' | 'axesOf'>, node: UiNode): DrawnScrollView[] {
  return (toldFrame(clips.drawnIn(node))?.scrollers ?? []).map((scroller) => ({ node: scroller, axis: clips.axesOf(scroller.rect)?.axis }));
}

/**
 * A `fully: true` target no swipe can show whole (`unfitAlong`): along `along`, its listed `size` is at least the room
 * its `scrollView` gives it — that scroll view's extent along `along` (`unfitRoom`), the smallest of its scroll views',
 * one that scrolls on that axis — less FIT_ROOM_PX. Fully shown at one exact scroll offset at most (as large), or at
 * none (larger), and no stroke lands on one offset: the shortest drag is 48 px on Android (course.ts#CUT_EDGE_MIN_DRAG),
 * more on WDA, and the reach halves at each turn (course.ts#nextStroke), so the course would only swing it to and fro
 * to the bound.
 */
export interface Unfit {
  readonly along: ScrollAxis;
  readonly size: number;
  readonly scrollView: UiNode;
  /** The tree told no axis for `scrollView`: `along` was inferred from this call's evidence (unfit-axis.ts#inferredAlong, D59) — the reply says so. Absent when told. */
  readonly inferred?: true;
}


/** The coordinate and the extent of a rect along an axis. */
export const SPAN: Readonly<Record<ScrollAxis, { readonly at: 'x' | 'y'; readonly extent: 'width' | 'height' }>> = {
  vertical: { at: 'y', extent: 'height' },
  horizontal: { at: 'x', extent: 'width' },
};

/** The room an `Unfit`'s scroll view gives its target: its extent along the axis. */
export const unfitRoom = ({ along, scrollView }: Unfit): number => scrollView.rect[SPAN[along].extent];

/**
 * Whether a target standing so (its standing's facts, its listed `rect`, its scroll views nearest first,
 * `drawnScrollViews`) is too large for its scroll view to show whole (`Unfit`), or undefined — judged along each axis
 * it is clipped on, vertical first, and only where every fact is known:
 * - both its sides known on that axis — no side uiautomator cut at the screen (`unknownPast`), whose true size is larger
 *   than its rect by an unknown distance;
 * - a drawn frame (`drawn`: its scroll views told, never on idb's flat list) that IS the frame it was judged in on that
 *   axis (`screen`): not cut short by the soft keyboard's line or a system band, whose remedy is the keyboard sentence
 *   or another frame, not this one;
 * - the room-giving scroll view — the smallest of them along that axis, the nearest of equals — scrolls ON that axis
 *   as the tree tells it: the one exact offset is that scroll view's, and across it no swipe of it moves the target at
 *   all (the stuck and layout-defect sentences stay theirs); where the tree tells none (Android's LazyRow,
 *   RecyclerView, ViewPager2), as the call's own evidence shows it (`call`, unfit-axis.ts#inferredAlong: nearest, the
 *   call along it, cut at its own edge, a stroke over it that moved the target along it — D59), said `inferred`. A told
 *   axis is never overruled;
 * - the drawn frame is that scroll view's along the axis, within FIT_ROOM_PX: an outer scroll view's position that
 *   cuts it shorter (a page list scrolled so its carousel runs past its foot) leaves the target more room once the page
 *   moves, so it may yet fit.
 * A pure function of one read: it may hold before any swipe (WDA lists a row where it lies), or only once a stroke
 * brings both sides inside the screen (uiautomator). D52; ADR 0021's amendment "a target too large for its scroll view".
 */
export function unfitAlong(facts: Pick<StandingFacts, 'clipped' | 'unknownPast' | 'drawn' | 'screen'>, rect: Rect, views: readonly DrawnScrollView[], call: CallMotion): Unfit | undefined {
  const { drawn, screen, clipped, unknownPast = [] } = facts;
  if (drawn === undefined) return undefined;
  for (const along of ['vertical', 'horizontal'] as const) {
    const on = (edge: Edge): boolean => axisOfEdge(edge) === along;
    const { at, extent } = SPAN[along];
    const judgedInDrawn = screen[at] === drawn[at] && screen[extent] === drawn[extent];
    if (!clipped.some(on) || unknownPast.some(on) || !judgedInDrawn) continue;
    const roomGiver = views.reduce<DrawnScrollView | undefined>((least, v) => (least === undefined || v.node.rect[extent] < least.node.rect[extent] ? v : least), undefined);
    if (roomGiver === undefined) continue;
    const inferred =
      roomGiver.axis === undefined && inferredAlong({ ...call, along, roomGiver: roomGiver.node, nearest: views[0]?.node, clipped, unknownPast, drawn });
    if (roomGiver.axis !== along && !inferred) continue;
    const room = roomGiver.node.rect[extent];
    if (drawn[extent] >= room - FIT_ROOM_PX && rect[extent] >= room - FIT_ROOM_PX) return { along, size: rect[extent], scrollView: roomGiver.node, ...(inferred && { inferred: true as const }) };
  }
  return undefined;
}

/** THE stop condition: the judged match stands `reachable` for the stop (ui-tree/standing.ts#Scene.standing owns the rule). */
export function stops(j: Judged): boolean {
  return j.standing.kind === 'reachable';
}

/**
 * What cuts a `clipped` match (`shortOf`), decided once in this order: the soft keyboard's edge — judged under an
 * applied cover and clipped at the bottom, the frame's bottom being the cover's top (`keyboard`, the cover); its scroll
 * view's edge inside the screen (`scrollView`, the standing's ui-tree/standing.ts#ScrollViewCut); else the viewport's
 * edge. The stuck sentence words each (scroll-text.ts#failureText); the bound sentence does not tell them apart yet.
 */
export type ClipCause = { of: 'keyboard'; keyboard: AppliedKeyboard } | { of: 'scrollView'; cut: ScrollViewCut } | { of: 'viewport' };

/** What a match in the frame is short of a stop (`shortOf`): cut (`clipped`, with its `cause`), or something of the app drawn over it (`covered`). */
export type InFrameShort =
  | { of: 'clipped'; judged: Judged; cause: ClipCause }
  | { of: 'covered'; judged: Judged; cover: Cover }
  /** `band`: the band's rect when the region, not the centre, lies in it (a `fully` stop, ui-tree/standing.ts#Standing). */
  | { of: 'systemBar'; judged: Judged; bar: SystemBar; band?: Rect }
  /** `standing`: the match's, a `cut` — its cut and the minimum its sentence quotes, and its remedy the touch remedy words (touch-remedy.ts). */
  | { of: 'sliver'; judged: Judged; standing: Extract<Standing, { readonly kind: 'cut' }> }
  /** A `fully: true` stop the eyes refused (ui-tree/eyes.ts): a band of a surface the tree does not list over the match's edge — never `shortOf`'s, the round's (scroll-rounds.ts#round). */
  | {
      of: 'unlisted';
      judged: Judged;
      finding: SurfaceFinding;
      /** The round's keyboard reading's cover as offered — applied or not, the witness not asked (the band was moot: the match lies above it) — for the remedy's "if it is up". */
      offered?: KeyboardUp;
    }
  /** A stop on a tree that tells no scroll view (idb) held back by the region its content was seen moving through — in its band, or past it toward a node that held still (interact/motion-shown.ts#CarriedUnder) — never `shortOf`'s, the round's (scroll-rounds.ts#round). */
  | { of: 'carriedUnder'; judged: Judged; under: CarriedUnder };

/**
 * What a judged match in the frame is short of a stop (`stops`) — the one
 * rule the stuck and the bound sentences read, the standing's kind as
 * their sentences group it: a cut edge (`fully: true`), a centre off the
 * screen or one under idb's band (`underKeyboard` with something in the
 * frame: clipped at the keyboard's edge, the frame's bottom) is `clipped`,
 * with what cuts it (`ClipCause`);
 * a centre in a system band (the status bar's, the navigation bar's), or for `fully` any of it there past the slack, `systemBar`, never a clip or a layout defect; a sliver its scroll container cuts it to
 * `sliver`; anything of the app drawn over it `covered`, naming the cover
 * the standing names. Asked only of a match with something in the frame
 * that does not stop the round: a match that stops it is reported before
 * any stuck or bound test — a broken invariant, and throws.
 */
export function shortOf(j: Judged): Exclude<InFrameShort, { of: 'unlisted' | 'carriedUnder' }> {
  const s = j.standing;
  switch (s.kind) {
    case 'clipped':
    case 'offScreen':
    case 'underKeyboard':
      return { of: 'clipped', judged: j, cause: clipCause(j) };
    case 'systemBar':
      return { of: 'systemBar', judged: j, bar: s.bar, ...(s.band !== undefined && { band: s.band }) };
    case 'cut':
      return { of: 'sliver', judged: j, standing: s };
    case 'covered':
      return { of: 'covered', judged: j, cover: s.cover };
    case 'reachable':
      throw new Error('scroll round: no shortfall for a match standing reachable (a stop is reported first)');
  }
}

/** A `clipped` shortfall's cause (`ClipCause`): the keyboard first — its edge is the frame's bottom — then the scroll view's. */
function clipCause({ under, standing }: Judged): ClipCause {
  if (under !== undefined && standing.facts.clipped.includes('bottom')) return { of: 'keyboard', keyboard: under };
  if (standing.kind === 'clipped' && standing.byScrollView !== undefined) return { of: 'scrollView', cut: standing.byScrollView };
  return { of: 'viewport' };
}

/** Would this judgement end the round cleanly — a stop, no stroke, no failure? */
const endsClean = (j: Judged | undefined): boolean => j !== undefined && stops(j);

/**
 * The two judgements say the same thing about the same node. `clipped` is
 * not compared: the box above a band lies inside the viewport, so the same
 * node scoring the same fraction against both has no area between the
 * band's top and the screen's bottom, and its edges agree (comparing them
 * would be dead code).
 */
const sameJudgement = (a: Judged | undefined, b: Judged | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.node === b.node && a.standing.facts.visible === b.standing.facts.visible;

