import type { DeviceAdapter, Point, UiNode } from '../adapters/types.js';
import { rectText } from '../ui-tree/geometry.js';
import { coverText, nodeText, outsideScrollViewText } from '../ui-tree/node-words.js';
import type { CentreControl } from '../ui-tree/draw-order.js';
import { takesTap } from '../ui-tree/reading-order.js';
import type { KeyboardLine } from '../ui-tree/keyboard-position.js';
import { judgedWithOrder, type OrderEyes } from '../ui-tree/eyes.js';
import { ownContent, ownContentText } from '../ui-tree/listed-beside.js';
import type { Look, LookReading } from '../ui-tree/look.js';
import type { KeyboardReading } from '../ui-tree/keyboard-cover.js';
import { coverClause } from '../ui-tree/cover.js';
import { presentedOr } from '../ui-tree/remedy-text.js';
import { outsideItsScrollView, type Scene, type ScrollableRemedy, type SystemBar, type TapStanding } from '../ui-tree/standing.js';
import { pinnedUnder, underSystemBar } from '../ui-tree/system-bar.js';
import { judgedScreen, usableScreen, type UsableScreen } from '../ui-tree/usable-screen.js';
import type { KeyboardRemedy } from '../ui-tree/soft-keyboard.js';
import { describeTarget, type RefusedOnPresentElement, type Target } from './resolve.js';
import type { SeenLook } from './keyboard-model.js';
import { cutSliverText, hideClause, hideKeyboardHow, keyboardUp, underKeyboardText, type KeyboardUp } from './target-text.js';
import { touchRemedyText } from './touch-remedy.js';

/**
 * THE tap judgement of a resolved node — the rule every tap on one shares,
 * one `judgeTap` per look: where the node stands for a tap is the scene's
 * (ui-tree/standing.ts#Scene.standing, `{ of: 'tap' }`), and what the tap
 * does about each kind of standing is ONE switch (`tapOutcome`): on the
 * screen, then cut, cover, keyboard.
 *
 * ON THE SCREEN — applied at once, by `judgeTap`, before the keyboard guard
 * acts (so a target below the fold costs no `back` and no dismissal tap),
 * and again of the node a guard that acted hands back. A point off the
 * screen or under a system bar is refused (OffScreenRefusal). Judged on the
 * tap POINT, not the rect: a node whose centre is on screen passes, however
 * much of it is clipped — by THIS rule: one cut to a sliver by its scroll
 * container is refused after the guard (`cut`, below). A node partly on
 * screen with its centre off is REFUSED, not tapped at the centre of its
 * visible part: the smallest change that makes the reply true. Moving the
 * point would change what the keyboard guard judged (it tests the centre),
 * and the visible part of such a node is a sliver at a screen edge — on iOS
 * the bottom one is the home indicator's gesture zone, the top the status
 * bar — where a tap is least likely to reach the element. Its remedy is
 * `scroll_until … fully: true`; a plain `scroll_until` stops only with the
 * centre on the screen too (the standing's one rule), so either agrees with
 * this rule.
 * Before refusing, the device's screen is read AGAIN (`usableScreen`'s
 * `fresh`, once, on this path only — the clear path costs nothing new): the
 * adapter memoizes the size for the session, and a fold, an unfold or a `wm
 * size` change would otherwise refuse taps for the server's life (the same
 * re-read verify/capture.ts makes before refusing a window as wider than the
 * screen). The refusal names the size read again when it differs from the
 * first. A point on the screen but inside a system band is refused in that
 * bar's own words (`underSystemBar`, and `systemBarRemedy`: scroll it out
 * only where it can be) — "off screen" would contradict a rect the reader
 * sees on it.
 *
 * OUTSIDE ITS SCROLL VIEW — a centre on the screen that its scroll view
 * draws nothing at (ui-tree/standing.ts, the drawn frame: WDA lists a scroll
 * view's content at its laid-out rect past the scroll view's frame) is
 * refused as at the screen's edge, naming the scroll view, with the same
 * remedies (OffScreenRefusal) — but AFTER the guard, by `TapJudge.aim`, with
 * no fresh read of the screen: a scroll view laid out above the keyboard
 * (React Native's keyboard-avoiding view, MyPort's login `ScrollView` ending
 * at the band's top) grows back once the guard hides it, and the target is
 * judged again on the look the guard hands back. Measured: the at-rest SWIFT
 * form's `payee_name_input` `24,801 354x52`, below its form's `0,0
 * 402x780`, was reported tapped at (201,827), 3 pt below CONTINUE on the
 * bare background.
 *
 * CLEAR OF THE APP'S CHROME AND THE KEYBOARD — `TapJudge.aim`, applied LAST,
 * to the look the guard hands back (or the first look, when the guard let
 * the tap through), so neither the on-screen rule's judgement nor the
 * guard's changes: both are of the centre, and the centre is what is tapped
 * unless something is drawn over it. A ClippedRefusal for a target its
 * scroll container cuts to a sliver (touch-remedy.ts#touchRemedyText); its centre, unless a
 * node of the tree is drawn over it there — then the centre of the largest
 * piece of it nothing is drawn over, when both its sides reach the minimum
 * (ui-tree/draw-order.ts#exposure, its rows and MIN_TAP_PIECE_FRACTION),
 * said in `moved`; else a CoveredRefusal naming the cover. In a run listed in
 * reading order that piece is clear, too, of what in the target takes a tap of
 * its own (draw-order.ts#Exposure.aimedOffControls). Judged in the
 * screen box that holds the centre, less the system bands, so a moved tap
 * never lands on the status bar or the navigation bar (the tree's root rect,
 * or the node's own, when there is no screen — fail open, as there).
 * The keyboard line comes in two parts (`tapStandings`, over the look's
 * ui-tree/keyboard-position.ts#KeyboardPosition, which merges them):
 * - the tree's own — idb's band — free, so the on-screen rule already asked
 *   with it; a centre under it is `underKeyboard`, refused with the
 *   keyboard's remedy (the reading's) —
 *   docs/adr/0006-idb-keyboard-band-is-a-keyboard-line.md
 * - a reading's (the top of a cover the input method stands by, or WDA's
 *   band) — the soft keyboard is no cover node (Android lists none, and a
 *   band is believed only with its input method's word), so it is asked for
 *   ONLY when the centre is covered and the target is not cut, and the
 *   standing asked again with the merged line: a piece under the keyboard is
 *   never aimed at. Its cost is the reading's, on that path only (on Android
 *   the touchable region and the witness, with the keyboard shown; nothing
 *   more with it hidden — the guard's reading of the look is reused).
 * A key of idb's band is the keyboard's own UI and under no band line; a
 * WDA key is exempt from the reading's questions, not from its line
 * (ui-tree/keyboard-position.ts's residual).
 * docs/adr/0007-idb-keyboard-key-row-tiling.md
 * Only nodes of the tree cover: a top bar the tree lists before the form —
 * WDA's, idb's (only its button and title) — is not inferred, so a row
 * scrolled up under it is tapped at its centre (the status bar is off the
 * screen, above). The other way round — BackButton and the title under
 * idb's flat list — is chrome before content (ui-tree/draw-order.ts's
 * `flatListChrome` row).
 * docs/adr/0004-flat-list-chrome-before-content.md
 *
 * `sent`, when the keyboard guard acted before this look — `back was
 * pressed …`, `id:"login_title" was tapped …` (`Hiding.sent`) — fronts every
 * refusal's headline: the target was not tapped, but something was.
 *
 * What it judges is found and settled by resolve.ts; the cut and side
 * phrases it shares with `scroll_until` and the picker are
 * target-text.ts's.
 */

// ─── The refusals ────────────────────────────────────────────────────────────

/** The base of the tap rules' refusals on a resolved node — each carries the marker (RefusedOnPresentElement). */
class PresentElementRefusal extends Error implements RefusedOnPresentElement {
  readonly refusedOnPresentElement = true;
}

/**
 * The target resolved and settled, but the point a tap on it would press —
 * its centre, `tapPoint` — lies outside the screen. Measured on
 * iOS 27 (idb, 402×874 pt): the tree lists a scroll view's content below the
 * fold with its real rects (y 885, y 1157), the tap went to (94,895), landed
 * nowhere, and the reply said "Tapped" — the next `type_text` typed into the
 * field that still had focus. The target itself is never tapped.
 * docs/bugs/2026-10-08-ios-tap-off-screen-reported-done.md
 *
 * A class of its own, like AmbiguityRefusal, because it is neither of the
 * wait's failures: the element WAS found (never ElementNotFoundError — an
 * `optional:` tap of it is not skipped: it fails the flow,
 * see PresentElementRefusal), and nothing is moving. The remedy is in the
 * message: scroll it in first. When the keyboard guard had already sent
 * something (a `back`, a dismissal tap), the HEADLINE says what — the one
 * line the step's ✗ quotes.
 */
export class OffScreenRefusal extends PresentElementRefusal {}

/**
 * The target resolved, settled, lies on screen and clear of the soft
 * keyboard, but the point a tap on it would press — its centre — lies under
 * a node drawn over it, and no piece of it large enough to aim at shows.
 * Measured on mp-native's SWIFT form, both iOS tree sources:
 * `priority_select` at `24,771 354x52`, its centre (201,797) on the pinned
 * CONTINUE bar `24,780 354x44`; "Tapped" pressed the (disabled) bar, and an
 * enabled one would have submitted the payment form. Nothing is tapped.
 * docs/bugs/2026-10-08-tap-and-scroll-until-ignore-pinned-app-chrome.md
 *
 * A class of its own, like OffScreenRefusal and for its reasons: the element
 * WAS found (an `optional:` tap of it fails the flow, never skipped — see
 * PresentElementRefusal), nothing is moving, and the remedy is in the message —
 * `scroll_until` it, which keeps scrolling until the centre is clear
 * (ui-tree/standing.ts#Scene.standing). When the keyboard guard
 * had already sent something, the HEADLINE says what.
 */
export class CoveredRefusal extends PresentElementRefusal {}

/**
 * The target resolved, settled, lies on screen, but it is CUT to a sliver by
 * its scroll container's edge: refused (ADR 0013). Measured on
 * mp-native's SWIFT form (Android): the "Payment details" toggle, 132 px
 * tall, read `66,1924 948x55` at the form's bottom edge (1978); the tap went to (540,1952), "Tapped" was reported, and
 * the section did not expand — nor for hand taps on the strip. Nothing is
 * tapped. The covered sliver's sibling (CoveredRefusal): what shows is cut
 * by a clip, not by a node drawn over it, and refused by the same minimum.
 * Or cut by a node drawn AFTER it (scroll-clips.ts#Cut.by: Compose leaves out of
 * a node's bounds what a later node covers): the lab's `note` after `back`,
 * dumped `55,2126 970x14` under Continue, was tapped at y 2133 and reached
 * only because that bar lets touches through — refused naming that node,
 * the remedy touch-remedy.ts#touchRemedyText's.
 * docs/adr/0013-refuse-a-tap-on-a-sliver-cut-by-its-scroll-container.md
 */
export class ClippedRefusal extends PresentElementRefusal {}

// ─── The judgement of a look ─────────────────────────────────────────────────

/** One resolved node on one read, with that read's look (ui-tree/look.ts#Look: its scene, its keyboard reading and position) — what the tap judges (`judgeTap`): a SeenLook's two fields, its look's reading only what the judgement asks (`TapReading`), so a table test builds one without the settle loop or an adapter. */
export interface TapLook extends Pick<SeenLook, 'node'> {
  readonly look: Look<TapReading>;
}

/** What the tap's judgement asks of a look's reading: what its keyboard position asks (the reading's line), and the remedy its refusals say. */
export type TapReading = LookReading & Pick<KeyboardReading, 'remedy'>;

/**
 * The tap's two standings of a node on one screen (ui-tree/standing.ts
 * #Scene.standing, `{ of: 'tap' }`):
 * - `first`, judged with the tree's own keyboard line (idb's band,
 *   `KeyboardPosition.line` with no reading) — free, no device asked;
 *   derived on first use;
 * - `full()`, judged with the reading's line merged in
 *   (`KeyboardPosition.readingLine`, asked once per position) — `first`
 *   itself when the merge changes no line (the same `y` and `witnessed`).
 * The one expression of "the tap's standing with the reading's line".
 */
export interface TapStandings {
  readonly first: TapStanding;
  full(): Promise<TapStanding>;
}

export function tapStandings(look: Pick<Look, 'scene' | 'keyboard'>, node: UiNode, screen: UsableScreen | undefined): TapStandings {
  const { scene, keyboard } = look;
  const own = keyboard.line(node);
  const judged = (line: KeyboardLine | undefined): TapStanding => scene.standing(node, screen, { of: 'tap', ...(line !== undefined && { keyboardTop: line }) });
  let first: TapStanding | undefined;
  const firstOf = (): TapStanding => (first ??= judged(own));
  return {
    get first() {
      return firstOf();
    },
    async full() {
      const line = keyboard.line(node, await keyboard.readingLine());
      return line?.y === own?.y && line?.witnessed === own?.witnessed ? firstOf() : judged(line);
    },
  };
}

/**
 * What the tap's judgement may ask besides the look, and what it is told: `sent` — what the keyboard guard sent before
 * this look (`Hiding.sent`), which fronts every refusal; `eyes` — the eyes' order question (ui-tree/eyes.ts#Eyes.order,
 * the composition root's verify/eyes.ts#eyesOn), asked by `TapJudge.aim` once, only of a centre covered by a control the
 * listing does not order (`pairQuestion`). Without it the listing's untold order stands.
 */
export interface TapAsks {
  readonly sent?: string;
  readonly eyes?: OrderEyes;
}

/** A look the on-screen rule let through: the screen it was judged on (the first look's, or the one read again), and the rest of the judgement. */
export interface TapJudge {
  readonly screen: UsableScreen | undefined;
  /** Where the tap goes (`Aim`), or a ClippedRefusal / CoveredRefusal; asks the reading's line only for a covered centre of a target not cut. */
  aim(): Promise<Aim>;
}

/** Where a tap on a resolved node goes: its centre, or — `moved`, the sentence saying why — the centre of an uncovered piece of it. */
export interface Aim {
  point: Point;
  /** `at (201,767) — its centre (201,780) is under button "Continue to summary" (24,780 354x44), drawn over it; tapped the uncovered part 354x26`. */
  moved?: string;
  /** What lies on the target that the eyes read as its own wrapper (ui-tree/listed-beside.ts#ownContentText): the tap goes on, and says so. */
  liesOn?: string;
  /** The control inside the target that its centre lies on: the tap goes to the centre all the same, and says so. */
  landsOn?: LandsOn;
}

/** What a tap says of the control its target's centre lies on (ui-tree/draw-order.ts#Exposure.centreControl). */
export interface LandsOn {
  readonly said: string;
  /** The target takes a tap itself, so a caller may have meant it and not the control: the reply says how to press it. */
  readonly targetTakesTap?: true;
}

/**
 * `LandsOn` of `node`. Where the tap went is said only of a control its source marks clickable (WDA and idb mark none),
 * with no other that may lie over it there (ui-tree/draw-order.ts#CentreControl.untold): such a control takes the tap
 * from the target too, measured on Android for a child and for a sibling drawn over it.
 * docs/adr/0015-flat-list-reading-order-break.md
 */
function landsOnText(node: UiNode, centre: Point, { node: control, untold }: CentreControl): LandsOn {
  const on = `its centre (${centre.x},${centre.y}) is on ${nodeText(control)} inside it`;
  const said = control.clickable === true && untold !== true ? `${on}: the tap went to that` : on;
  if (!takesTap(node) || node.disabled) return { said };
  return { said: said === on ? `${on}, and either may have taken the tap` : said, targetTakesTap: true };
}

/**
 * The flow trace's line for a tap that `Aim.moved`: `<what> tapped at
 * (201,767) — its centre …` — beside the clause it completes, so the clause
 * and its subject are worded in one place (the fill's
 * focus tap says it as `focus tap …`, interact/fill-text.ts#focusTapNote,
 * and the MCP reply as `Tapped <selector> …`, mcp/tool-text.ts#tapText).
 */
export const movedTapText = (what: string, moved: string): string => `${what} tapped ${moved}`;

/**
 * The standings the on-screen rule refuses: a centre off the screen, or under a system bar — not one on the screen but
 * outside what its scroll views draw (`offScreen` with a `scroller`), refused after the guard (`TapJudge.aim`): hiding
 * the keyboard may lay its scroll view out taller (the module's doc).
 */
type OffTheScreen = Extract<TapStanding, { kind: 'offScreen' | 'systemBar' }>;
const offTheScreen = (s: TapStanding): s is OffTheScreen => (s.kind === 'offScreen' || s.kind === 'systemBar') && !outsideItsScrollView(s);

/**
 * THE tap judgement of a look (the module's doc): the on-screen rule now —
 * an OffScreenRefusal, after one fresh read of the screen, for a point off
 * it or under a system bar — and the rest (`TapJudge.aim`) when the caller
 * asks, after the keyboard guard. `look.look` is the read that holds
 * `look.node`: the system-bar remedy looks the node up in its tree; the
 * keyboard's line is its position's, the refusals' remedy its reading's.
 */
export async function judgeTap(adapter: Pick<DeviceAdapter, 'viewport'>, target: Target, { node, look }: TapLook, screen: UsableScreen | undefined, { sent, eyes }: TapAsks = {}): Promise<TapJudge> {
  const { scene } = look;
  const what = describeTarget(target);
  const told: Told = { node, scene, remedy: look.reading.remedy, refusal: (finding: string): string => (sent === undefined ? `${what} is ${finding}; nothing was tapped` : `${what} was not tapped: after ${sent}, it is ${finding}`) };
  const judge = (on: UsableScreen | undefined, standings: TapStandings): TapJudge => ({
    screen: on,
    async aim() {
      const judged = async ({ first, full }: TapStandings): Promise<TapStanding> => (!offTheScreen(first) && first.kind !== 'cut' && first.facts.centreCover !== undefined ? full() : first);
      // Covered by a control the listing does not order: the eyes, once, then judged again on the order they saw (ADR 0024).
      // judgedWithOrder judges `look` itself first — the untold look, whose standings are already built — and then, only
      // if it asked the eyes, a told look of the same tree, whose standings are built here.
      const standing = await judgedWithOrder(look, node, eyes, (onLook) => judged(onLook === look ? standings : tapStandings(onLook, node, on)));
      // A cut by a node drawn after it: whether the soft keyboard is up, which its remedy names (touch-remedy.ts) — the reading's line, asked on that path only.
      const line = standing.kind === 'cut' && standing.cut.by !== undefined ? await look.keyboard.readingLine() : undefined;
      const aim = tapOutcome(standing, told, () => ({ judged: judgedScreen(on, look.tree) }), keyboardUp(line, look.reading.remedy));
      const own = ownContent(standing.facts.peersSeen ?? []).map(ownContentText);
      return own.length === 0 ? aim : { ...aim, liesOn: own.join('; ') };
    },
  });
  const first = tapStandings(look, node, screen);
  const firstStanding = first.first;
  if (!offTheScreen(firstStanding)) return judge(screen, first);
  const again = await usableScreen(adapter, look, { fresh: true });
  const second = tapStandings(look, node, again);
  const secondStanding = second.first;
  if (!offTheScreen(secondStanding)) return judge(again, second);
  // Refused on the screen read again; on the first look's when none could be read again.
  const [judged, refused] = again === undefined && screen !== undefined ? [screen, firstStanding] : [judgedScreen(again, look.tree), secondStanding];
  const reread =
    again !== undefined && screen !== undefined && (again.box.width !== screen.box.width || again.box.height !== screen.box.height)
      ? ` (read again before refusing; it was ${screen.box.width}x${screen.box.height})`
      : '';
  throw offScreenRefusal(refused, told, { judged, reread });
}

// ─── The outcome of a standing ───────────────────────────────────────────────

/** What every outcome of a tap is told of the look: the node and its scene, the keyboard's remedy, and the refusal's headline (with `sent`). */
interface Told {
  readonly node: UiNode;
  readonly scene: Scene;
  readonly remedy: KeyboardRemedy;
  readonly refusal: (finding: string) => string;
}

/** What only an off-screen refusal is told: the screen it was judged on, and — `reread` — the clause saying that screen was read again before refusing and differed. */
interface JudgedScreen {
  readonly judged: UsableScreen;
  readonly reread?: string;
}

/**
 * THE switch — what a tap does on each kind of standing (the module's doc):
 * the point it goes to (`Aim`), or the refusal it throws. One exhaustive
 * switch over `TapStanding`: a new kind fails to compile here. `judgeTap`
 * acts on the first row itself, before the guard; every other row is
 * `TapJudge.aim`'s, after it. `aim` reaches the first row only for a centre
 * outside its scroll view (any other off-screen standing was refused by
 * `judgeTap`, and `full()` changes only the keyboard line), whose refusal
 * does not read the screen: `refusedOn` is called there and its answer
 * unused. `keyboard`: the soft keyboard when it is up, asked by `aim` only
 * for a cut by a node drawn after it, whose remedy names it.
 */
function tapOutcome(standing: TapStanding, told: Told, refusedOn: () => JudgedScreen, keyboard?: KeyboardUp): Aim {
  const { centre } = standing.facts;
  switch (standing.kind) {
    case 'offScreen':
    case 'systemBar':
      throw offScreenRefusal(standing, told, refusedOn());
    case 'cut': {
      const cut = cutSliverText(standing.cut, told.node.rect, standing.minPiece, keyboard?.lineY);
      // The touch remedy, `scroll_until`'s words for the same target (touch-remedy.ts).
      throw new ClippedRefusal(told.refusal(`${cut} — ${touchRemedyText(standing, keyboard)}`));
    }
    case 'reachable': {
      if (standing.moved === undefined) {
        const { centreControl } = standing.facts;
        if (centreControl === undefined) return { point: standing.at };
        return { point: standing.at, landsOn: landsOnText(told.node, centre, centreControl) };
      }
      const { at: point, moved } = standing;
      const above = moved.aboveKeyboard ? ' above the soft keyboard' : '';
      return {
        point,
        moved: `at (${point.x},${point.y}) — its centre (${centre.x},${centre.y}) is ${coverClause(moved.cover, { of: 'touch' })}; tapped the uncovered part ${moved.piece.width}x${moved.piece.height}${above}`,
      };
    }
    case 'covered': {
      const above = standing.aboveKeyboard ? ' above the soft keyboard' : '';
      const minPiece = standing.facts.minPiece;
      // What shows less what a tap is never aimed at: the controls listed before it in reading order that overlap it, and the siblings on it that take a tap of their own.
      const named = (nodes: readonly UiNode[]): string => nodes.map((n) => coverText(n)).join(' and ');
      const before = standing.clearOf === undefined ? [] : [`${named(standing.clearOf)}, listed before it in reading order`];
      const controls = standing.offControls === undefined ? [] : [`${named(standing.offControls)}, which would take the tap`];
      const clear = [...before, ...controls].map((c) => ` clear of ${c}`).join(',');
      const shows =
        standing.largest === undefined
          ? `nothing of it shows${above}${clear}`
          : `only a ${standing.largest.width}x${standing.largest.height} part of it shows${above}${clear}, under the ${minPiece}x${minPiece} a tap may be moved to`;
      // The touch remedy, `scroll_until`'s words for the same target (touch-remedy.ts).
      throw new CoveredRefusal(told.refusal(`${coverClause(standing.cover, { of: 'touch', centre })}; ${shows} — ${touchRemedyText(standing)}`));
    }
    case 'underKeyboard':
      // Its presented remedy is unreachable while idb's band — the only line no guard acts on — is found only in a flat
      // list, which holds no presented screen (ui-tree/presentation.ts#presentedOver, the shape adapter's: the holder is the root);
      // the type still lets this kind carry it, and the agreement rows (tests/interact/remedy-agreement.test.ts) pin
      // its rendering.
      throw new CoveredRefusal(
        told.refusal(`${underKeyboardText(centre, standing.line.y)}, where a tap presses the keyboard — ${presentedOr(standing.remedy, 'touch', () => `scroll_until it first, or ${hideIt(told.remedy)}`)}`),
      );
    default: {
      const unhandled: never = standing;
      return unhandled;
    }
  }
}

/** The on-screen rule's refusal of a centre off the screen or under a system bar (the module's doc). */
function offScreenRefusal(standing: OffTheScreen, { node, refusal }: Told, { judged, reread = '' }: JudgedScreen): OffScreenRefusal {
  if (standing.kind === 'systemBar') {
    const { edge } = standing.bar;
    return new OffScreenRefusal(refusal(`${underSystemBar(standing.at, standing.bar)} (rect ${rectText(node.rect)}) — ${presentedOr(standing.remedy, 'touch', (bar) => systemBarRemedy(edge, bar))}`));
  }
  const { at, visible } = standing;
  if (outsideItsScrollView(standing)) {
    const drawn =
      visible > 0
        ? `only ${Math.round(visible * 100)}% of it (rect ${rectText(node.rect)}) is drawn, and a tap goes to its centre — ${presentedOr(standing.remedy, 'touch', () => 'scroll_until it with fully: true first')}`
        : `nothing of it is drawn (rect ${rectText(node.rect)}) — ${presentedOr(standing.remedy, 'touch', () => 'scroll_until it first')}`;
    return new OffScreenRefusal(refusal(`${outsideScrollViewText(standing.scroller)} at (${at.x},${at.y}): ${drawn}`));
  }
  const size = `${judged.box.width}x${judged.box.height}`;
  const where = `at (${at.x},${at.y}) on a ${size} screen${judged.boxes.length > 1 ? ' either way up' : ''}${reread}`;
  const part =
    visible > 0
      ? ` — only ${Math.round(visible * 100)}% of it (rect ${rectText(node.rect)}) is on screen, and a tap goes to its centre — ${presentedOr(standing.remedy, 'touch', () => 'scroll_until it with fully: true first')}`
      : ` (rect ${rectText(node.rect)}) — ${presentedOr(standing.remedy, 'touch', () => 'scroll_until it first')}`;
  return new OffScreenRefusal(refusal(`off screen ${where}${part}`));
}

/**
 * What to do about a target whose centre lies under a system bar (the bar
 * at `edge`), said as far as the tree knows it — the standing's remedy
 * (ui-tree/standing.ts#Remedy, which asks the tree's scroll ancestry,
 * scroll-clips.ts#Clips.inScroller), rendered, so a button pinned at the top,
 * which no scroll moves, is not told `scroll_until it first`. In a scroll
 * view (`scroll`), `scroll_until` moves it out from under the bar; in none
 * (`pinned`), it is pinned there — a layout that does not keep clear of the
 * bar — and no step reaches it; where the tree cannot say (`stuck`: idb's
 * flat list), both. The refusal stays a refusal either way — the safe
 * direction, and terminal in an `optional:` step (flow/engine.ts). Only
 * these three: beneath a presented screen
 * ui-tree/remedy-text.ts#presentedOr says that screen's remedy instead.
 */
function systemBarRemedy(edge: SystemBar['edge'], remedy: ScrollableRemedy): string {
  const pinned = `no scroll moves it out: ${pinnedUnder(edge)} — fix the layout, or tap something else`;
  if (remedy.of === 'scroll') return 'it lies in a scroll view — scroll_until it first, to move it out from under the bar';
  if (remedy.of === 'pinned') return `it lies in no scroll view, so ${pinned}`;
  return `if it lies in a scroll view, scroll_until it first, to move it out from under the bar; if not, ${pinned}`;
}

/**
 * How to hide a keyboard a tap refused a centre under: only a line no guard
 * acts on is refused (`underKeyboard`), idb's band, whose adapter has no
 * key that hides it (`KeyboardRemedy.dismissal` is `none`) — so the way is a
 * tap the author adds, worded as every remedy words it
 * (target-text.ts#hideKeyboardHow), and the adapter's `advice`.
 */
const hideIt = (remedy: KeyboardRemedy): string => hideClause(remedy, `hide the keyboard (${hideKeyboardHow(remedy)})`);
