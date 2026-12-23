/**
 * The text replies of the tap, type_text, swipe, launch_app and open_deep_link tools, and ui_snapshot's note, as pure
 * functions.
 *
 * They stay out of the handlers because they are pure: tool-text.test.ts pins
 * every wording variant without building a server, a registry or a fake
 * device to provoke each one.
 *
 * The type_text reply WITH a selector (a fill) is not here: it is
 * interact/fill-text.ts#fillReply, beside the flow's fill line it must agree
 * with — the flow engine may not import this layer.
 */

import { everyNode, type AppHolder, type DeviceScreen, type Platform, type SideGestureInsets, type Stroke, type UiNode, inwardFromSideInset } from '../adapters/types.js';
import { bareReadingOf, isBareTree, nodeCount, treeShape } from '../ui-tree/bare-tree.js';
import { charactersText } from '../util/count.js';
import { dialectOf } from '../ui-tree/dialect.js';
import { gestureTopOn, rectText } from '../ui-tree/geometry.js';
import { placeholderReadingOf } from '../ui-tree/masked-value.js';
import { appHolderText, heldReadAdvice, holdsTheApp } from '../interact/app-holder-text.js';
import { readAdviceLine } from '../ui-tree/miss.js';
import type { Direction } from '../interact/swipe.js';
import { launchedLine, WIPE_LABEL, type Launched } from '../flow/launch.js';
import { ASSERT_TIMEOUT_MS } from '../verify/assert.js';
import { formatSeconds } from '../util/duration.js';
import { DISABLED_TAP, type TapMarks } from '../interact/tap.js';

/**
 * A reply's warning on its own line below: `\n⚠ <note>`, or nothing when there is none. The one spelling of that
 * line's shape for the tap, swipe, launch and deep-link replies (the flow's `⚠ …` trace lines carry the same words).
 */
const warnLine = (note: string | undefined): string => (note !== undefined ? `\n⚠ ${note}` : '');

/**
 * A failed tree read's advice on its own line beneath the `⚠` note that quotes the read (ui-tree/miss.ts#readAdviceLine),
 * or nothing.
 */
const adviceLine = (advice: string | undefined): string => (advice !== undefined ? `\n${readAdviceLine(advice)}` : '');

/**
 * `Tapped <selector>`, then — when the tap went elsewhere than the centre
 * (interact/tap-judgement.ts#TapJudge.aim) — where and why, then the
 * resolution note in parentheses when there was one, and the control inside
 * the target that the tap landed on (tap-judgement.ts#Aim.landsOn) — with how
 * to tap the target itself, when it takes a tap. And on its own line
 * below (warnLine), `⚠ <DISABLED_TAP>` when the tapped node is marked disabled
 * (adapters/types.ts#UiNode.disabled, D66): the tap was sent all the same.
 * Unmarked, the reply is one line. `tapped` is what interact/tap.ts#tapElement
 * returned, passed whole.
 */
export function tapText(selector: string, { note, moved, landsOn, disabled }: TapMarks): string {
  const said = [note, landsOn?.said, landsOn?.targetTakesTap && 'to press the target itself, tap x/y clear of that'].filter(Boolean).join('; ');
  return `Tapped ${selector}${moved ? ` ${moved}` : ''}${said ? ` (${said})` : ''}` + warnLine(disabled === true ? DISABLED_TAP : undefined);
}

/**
 * `Typed N characters` — type_text without a selector: the focused field
 * is typed into and nothing is read back, so there is no fill to render.
 */
export const typedText = (length: number): string => `Typed ${charactersText(length)}`;

/**
 * `Swiped[ <direction>] (x,y) → (x,y)` — the stroke actually sent, for a
 * direction and for raw coordinates alike — and on its own line below,
 * `⚠ <note>` when the direction's screen box was not witnessed as the screen
 * (interact/swipe.ts#ScreenBox's note), or when raw coordinates start in
 * iOS's home-indicator zone (`gestureZoneNote`) or move inward from one of
 * Android's side gesture insets (`sideGestureNote`).
 */
export const swipeText = (swipe: Stroke & { direction?: Direction; note?: string }): string =>
  `Swiped ${swipe.direction !== undefined ? `${swipe.direction} ` : ''}` +
  `(${swipe.from.x},${swipe.from.y}) → (${swipe.to.x},${swipe.to.y})` +
  warnLine(swipe.note);

/**
 * A raw swipe's note when its start lies in iOS's home-indicator zone (ui-tree/geometry.ts#gestureTopOn): the swipe is
 * sent as asked, but iOS may take it as going home or switching apps. No tree is read for it and the size is the
 * upright screen's, so the screen is taken as held sideways only by an x past the upright width with both ends at
 * heights the sideways screen has; any other stroke is judged upright, and gets none in the sideways zone. Undefined elsewhere, and with no band told.
 */
export function gestureZoneNote({ from, to }: Stroke, screen: DeviceScreen): string | undefined {
  const turned = screen.height > screen.width && Math.max(from.x, to.x) > screen.width && Math.max(from.y, to.y) < screen.width;
  const top = gestureTopOn(screen, turned ? { width: screen.height, height: screen.width } : screen);
  if (top === undefined || from.y < top) return undefined;
  return `the start (${from.x},${from.y}) lies in iOS's home-indicator zone (y ≥ ${top}), where iOS may take the drag as a system gesture`;
}

/**
 * A raw swipe's note when it starts in one of Android's side gesture insets and moves inward, mainly sideways
 * (adapters/types.ts#inwardFromSideInset): the back gesture's shape, which Android took as back for averi's own
 * `input swipe` on API 33 (ADR 0010's A227 and A228 amendments). `insets` are the fresh read
 * adapters/android.ts#AndroidAdapter.sideGestureInsets gives — none on a turned display or with 3-button navigation.
 * The swipe is sent as asked. Undefined for any other stroke.
 */
export function sideGestureNote(stroke: Stroke, insets: SideGestureInsets): string | undefined {
  const side = inwardFromSideInset(stroke, insets);
  if (side === undefined) return undefined;
  const where = side === 'left' ? `left side gesture inset (x < ${insets.left})` : `right side gesture inset (x ≥ ${insets.right})`;
  return `the start (${stroke.from.x},${stroke.from.y}) lies in Android's ${where} and the drag moves inward, which Android takes as the back gesture`;
}

/**
 * `Launched <appId>[/<Activity>] on <platform>[ (state cleared)]` — after
 * `Launched`, the launch's own line (flow/launch.ts#launchedLine, shared with
 * the flow's `launch` trace line: the activity whichever one the launch
 * actually used, so a fallback to averi.yaml's is visible).
 *
 * And on their own lines below, as swipeText lays out its note: `⚠ <note>`
 * when the launch said one (Launched.note — what holds the app,
 * adapters/types.ts#AppHolder, in interact/app-holder-text.ts's words),
 * then `↳ read error: <…>` when that note quotes a failed tree read with later
 * lines (Launched.readAdvice, A203), then `⚠ clearState: <…>` when it wiped
 * (with the session's count) — the flow's `⚠ launch`, `↳ read error` and
 * `⚠ clearState` trace lines, in the same words and order.
 * The `clearState:` label is kept because the flow line reads exactly so;
 * the note's `launch:` is not, the reply's first line already saying it.
 */
export const launchText = (platform: Platform, launched: Launched): string =>
  `Launched ${launchedLine(launched, platform)}` +
  warnLine(launched.note) +
  adviceLine(launched.readAdvice) +
  (launched.wiped !== undefined ? `\n${WIPE_LABEL}: ${launched.wiped}` : '');

/**
 * `Opened <url> on <platform>`, and what the wait did not confirm on its own line as `⚠ <text>` (D49a: iOS's foreground
 * wait after a link to the project's own scheme, adapters/ios-foreground.ts — it leads with what to do), as launchText
 * lays out a launch's, with its `↳ read error` line beneath when the wait was stopped by a failed tree read whose
 * error has later lines (A203). When something holds the link instead (D54's system alert, D55's chooser), that is the
 * headline. The words, and which answers name a holder, are interact/app-holder-text.ts's; here is only where they go.
 */
export const deepLinkText = (platform: Platform, url: string, answer: AppHolder): string => {
  const said = appHolderText({ link: url }, answer);
  const headline = holdsTheApp(answer) ? said : undefined;
  return headline ?? `Opened ${url} on ${platform}` + warnLine(said) + adviceLine(heldReadAdvice(answer));
};

/**
 * A filter's selector together with what it matched, so the two cannot disagree (a selector and a separate count would
 * be a clump).
 */
type SnapshotMatch = { readonly selector: string; readonly matched: readonly Omit<UiNode, 'children'>[] };

/**
 * ui_snapshot's SECOND text block, after the JSON — or nothing. The array
 * itself never changes (existing parsers read the first block);
 * this says what a bare `[]` could not (docs/bugs/2026-10-06-
 * ui-snapshot-empty-right-after-launch.md: `role:button` → `[]` two seconds
 * after launch_app returned, on a PIN screen with ten buttons; the same
 * day's addendum: the idb tree stayed a 0×0 Application for 4+ minutes on
 * the RENDERED PIN screen, so no retry promise is made; idb's stuck shape
 * does not reach this note — the idb source throws it as a read error,
 * adapters/ios-tree-source.ts IdbEmptyTreeError — and the note covers the
 * bare trees that remain):
 *
 * - filter given, nothing matched, the tree has content: the plain fact —
 *   `0 matches for <filter> in a tree of N nodes (roles: …)`. No ⚠: "absent"
 *   is a legitimate answer, and the roles show what IS there.
 * - the tree is BARE (ui-tree/bare-tree.ts owns the question), with or
 *   without a filter: ⚠, the two readings (still loading; or the tree
 *   source stuck on a rendered screen), the one check that tells them apart
 *   (screenshot), the one thing not to do (read the element as absent), and
 *   `assert` as the poller (its default budget quoted from verify/assert.ts's
 *   ASSERT_TIMEOUT_MS, not restated); what the tree holds is the `contents`
 *   of its bare-tree.ts#bareReadingOf. A bare tree whose root is marked
 *   presented with no spinner (its `cure` there `closeLayer`) is neither of the two: the
 *   screen is rendered and no wait changes the read, so ⚠, what it holds
 *   (bare-tree.ts#PRESENTED_ALONE_CONTENTS), close the layer or compare
 *   with screenshot, and the one thing not to do — no `assert`. The
 *   unfiltered case gets it too: a root with no children reads as "nothing
 *   on screen" just as a `[]` does, and the rule is the tree's, not the
 *   filter's.
 * - filter matched, or an unfiltered tree with content: nothing of the above.
 *
 * Beneath it, a line per field of `withNoBullet` (ADR 0043, the A189 amendment): a printed node whose secure reading
 * had no bullet (ui-tree/masked-value.ts#maskedTree collects them), named by its role, id and rect, never its text —
 * secure, printed as so many bullets, and that an empty field reads its hint so (a classic Android EditText's, A144;
 * idb's placeholder), so the length may be the hint's; on an idb tree, once after them, that WebDriverAgent names the placeholder. Then a
 * line per listed field whose placeholder is its source's mask character alone, which reads the same empty or typed into
 * (ui-tree/masked-value.ts#placeholderReadingOf, the A192 amendment). Nothing at all: undefined.
 */
export const snapshotNote = (
  tree: UiNode,
  { match, withNoBullet = [] }: { readonly match?: SnapshotMatch; readonly withNoBullet?: readonly UiNode[] } = {},
): string | undefined => {
  const viaIdb = withNoBullet.length > 0 && dialectOf(tree).topLayerOnly === 'idb';
  const listed = match?.matched ?? [...everyNode(tree)];
  const eitherWay = listed.filter((n) => placeholderReadingOf(n, n.value) === 'mask');
  const lines = [treeNote(tree, match), ...withNoBullet.map(secureLine), viaIdb ? IDB_NAMES_NONE : undefined, ...eitherWay.map(eitherLine)].filter((l): l is string => l !== undefined);
  return lines.length === 0 ? undefined : lines.join('\n');
};

/**
 * A printed field whose secure reading had no bullet, as `snapshotNote` says it: no character of it, its length only.
 */
function secureLine(n: UiNode): string {
  const count = (n.value ?? '').length;
  return (
    `${fieldWords(n)}: secure but read with no bullet, so printed as ${count} bullet${count === 1 ? '' : 's'} — an empty field reads its hint this way ` +
    `(a classic Android EditText; idb its placeholder), so ${count} may be the hint's length rather than a typed one`
  );
}

/** Beneath an idb tree's `secureLine`s: which source would tell. */
const IDB_NAMES_NONE = 'idb names no placeholder; app.ios.treeSource: wda names it apart';

/** A secure field whose placeholder is its source's mask, as `snapshotNote` says it: empty or typed into, one reading. */
function eitherLine(n: Omit<UiNode, 'children'>): string {
  const count = (n.value ?? '').length;
  const [bullets, characters] = count === 1 ? ['bullet', 'character'] : ['bullets', 'characters'];
  return `${fieldWords(n)}: its placeholder is ${count} ${bullets}, so it reads the same empty or holding ${count} typed ${characters} — the tree cannot tell which`;
}

/** A field in `snapshotNote`'s lines: its role, id and rect, never its text. */
const fieldWords = (n: Omit<UiNode, 'children'>): string => `${n.role}${n.identifier === null ? '' : ` id:${n.identifier}`} (${rectText(n.rect)})`;

/** `snapshotNote`'s first part: the bare tree's ⚠, or the miss's count, or undefined. */
function treeNote(tree: UiNode, match?: SnapshotMatch): string | undefined {
  if (match !== undefined && match.matched.length > 0) return undefined;
  if (isBareTree(tree)) {
    const lead = `⚠ ${match === undefined ? 'The' : `0 matches for ${match.selector}, and the`} tree is bare: ${nodeCount([...everyNode(tree)])}`;
    const { cure, contents } = bareReadingOf(tree);
    if (cure === 'closeLayer') {
      return (
        `${lead}, ${contents}. ` +
        'The screen is rendered and no wait changes this read: close the layer, or compare with screenshot — do not read the element as absent.'
      );
    }
    return (
      `${lead}, ${contents}. ` +
      'The accessibility tree is empty or unrendered: the screen may still be loading, or — measured on iOS idb 2026-10-06 — ' +
      'the tree stays empty for minutes on a rendered screen. Compare with screenshot: if the screen is rendered, the tree source is stuck, ' +
      `not the app — do not read the element as absent. assert polls (${formatSeconds(ASSERT_TIMEOUT_MS)} by default; set "timeout" in the spec).`
    );
  }
  if (match === undefined) return undefined;
  return `0 matches for ${match.selector} in a tree of ${treeShape(tree)}`;
}
