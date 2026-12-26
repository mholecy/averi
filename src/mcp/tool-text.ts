import { everyNode, type AppHolder, type DeviceScreen, type Platform, type SideGestureInsets, type Stroke, type Termination, type UiNode, inwardFromSideInset } from '../adapters/types.js';
import { bareReadingOf, isBareTree, nodeCount, treeShape } from '../ui-tree/bare-tree.js';
import { charactersText, countOf } from '../util/count.js';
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

const warnLine = (note: string | undefined): string => (note !== undefined ? `\n⚠ ${note}` : '');

const adviceLine = (advice: string | undefined): string => (advice !== undefined ? `\n${readAdviceLine(advice)}` : '');

export function tapText(selector: string, { note, moved, landsOn, disabled }: TapMarks): string {
  const said = [note, landsOn?.said, landsOn?.targetTakesTap && 'to press the target itself, tap x/y clear of that'].filter(Boolean).join('; ');
  return `Tapped ${selector}${moved ? ` ${moved}` : ''}${said ? ` (${said})` : ''}` + warnLine(disabled === true ? DISABLED_TAP : undefined);
}

export const typedText = (length: number): string => `Typed ${charactersText(length)}`;

export const swipeText = (swipe: Stroke & { direction?: Direction; note?: string }): string =>
  `Swiped ${swipe.direction !== undefined ? `${swipe.direction} ` : ''}` +
  `(${swipe.from.x},${swipe.from.y}) → (${swipe.to.x},${swipe.to.y})` +
  warnLine(swipe.note);

/** No tree is read, so the screen counts as held sideways only when the stroke cannot lie on the upright one. */
export function gestureZoneNote({ from, to }: Stroke, screen: DeviceScreen): string | undefined {
  const turned = screen.height > screen.width && Math.max(from.x, to.x) > screen.width && Math.max(from.y, to.y) < screen.width;
  const top = gestureTopOn(screen, turned ? { width: screen.height, height: screen.width } : screen);
  if (top === undefined || from.y < top) return undefined;
  return `the start (${from.x},${from.y}) lies in iOS's home-indicator zone (y ≥ ${top}), where iOS may take the drag as a system gesture`;
}

/** Android took `input swipe` strokes of this shape as the back gesture (API 33). docs/adr/0010 */
export function sideGestureNote(stroke: Stroke, insets: SideGestureInsets): string | undefined {
  const side = inwardFromSideInset(stroke, insets);
  if (side === undefined) return undefined;
  const where = side === 'left' ? `left side gesture inset (x < ${insets.left})` : `right side gesture inset (x ≥ ${insets.right})`;
  return `the start (${stroke.from.x},${stroke.from.y}) lies in Android's ${where} and the drag moves inward, which Android takes as the back gesture`;
}

export const launchText = (platform: Platform, launched: Launched): string =>
  `Launched ${launchedLine(launched, platform)}` +
  warnLine(launched.note) +
  adviceLine(launched.readAdvice) +
  (launched.wiped !== undefined ? `\n${WIPE_LABEL}: ${launched.wiped}` : '');

export const terminateText = (platform: Platform, appId: string, answer: Termination): string =>
  answer === 'sent'
    ? `Terminated ${appId} on ${platform}`
    : `Nothing to terminate on ${platform}: ${appId} was not running, or is not installed (simctl does not tell which)`;

export const deepLinkText = (platform: Platform, url: string, answer: AppHolder): string => {
  const said = appHolderText({ link: url }, answer);
  const headline = holdsTheApp(answer) ? said : undefined;
  return headline ?? `Opened ${url} on ${platform}` + warnLine(said) + adviceLine(heldReadAdvice(answer));
};

type SnapshotMatch = { readonly selector: string; readonly matched: readonly Omit<UiNode, 'children'>[] };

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

function secureLine(n: UiNode): string {
  const count = (n.value ?? '').length;
  return (
    `${fieldWords(n)}: secure but read with no bullet, so printed as ${count} bullet${count === 1 ? '' : 's'} — an empty field reads its hint this way ` +
    `(a classic Android EditText; idb its placeholder), so ${count} may be the hint's length rather than a typed one`
  );
}

const IDB_NAMES_NONE = 'idb names no placeholder; app.ios.treeSource: wda names it apart';

function eitherLine(n: Omit<UiNode, 'children'>): string {
  const count = (n.value ?? '').length;
  return `${fieldWords(n)}: its placeholder is ${countOf(count, 'bullet')}, so it reads the same empty or holding ${countOf(count, 'typed character')} — the tree cannot tell which`;
}

const fieldWords = (n: Omit<UiNode, 'children'>): string => `${n.role}${n.identifier === null ? '' : ` id:${n.identifier}`} (${rectText(n.rect)})`;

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
