import { everyNode, SCREEN_SIZED_FRACTION, STRUCTURAL_ROLES, type Rect, type UiNode } from '../adapters/types.js';
import { rectArea, screenOf } from './geometry.js';
import { presentedAloneOf } from './presentation.js';
import { showsProgress } from './screen-identity.js';
import { countOf } from '../util/count.js';

/**
 * Whether the tree holds nothing a user could read or act on. Neither a labelled wrapper (the iOS Application) nor an
 * image with only an id (a splash logo) counts. For about 2 s after a launch idb reads SpringBoard: its status bar is
 * skipped, and a lone button beside it is the launch icon.
 * docs/bugs/2026-10-08-ios-launch-transition-tree-reads-as-rendered.md
 */
export function isBareTree(tree: UiNode): boolean {
  const nodes = [...everyNode(tree)];
  const screen = sizedScreen(tree);
  const wrapperBySize = (n: UiNode) => screen === undefined || rectArea(n.rect) >= rectArea(screen) * SCREEN_SIZED_FRACTION;
  const statusLine = screen === undefined ? undefined : statusBarBottom(nodes, screen);
  const content: UiNode[] = [];
  let acted = 0;
  for (const n of nodes) {
    if (statusLine !== undefined && screen !== undefined && within(n.rect, screen, statusLine)) continue;
    if (actedOn(n, wrapperBySize)) acted++;
    const counts =
      DECORATION_ROLES.has(n.role) ? Boolean(n.label)
      : STRUCTURAL_ROLES.has(n.role) ? (Boolean(n.label) || Boolean(n.value)) && !wrapperBySize(n)
      : true;
    // The launch icon is only ever alone, so a second content node settles it.
    if (counts && content.push(n) > 1) return false;
  }
  if (acted >= ACTED_ON_SCREEN && !showsProgress(tree)) return false;
  return content.length === 0 || (statusLine !== undefined && content[0].role === 'button');
}

/** A leaf only: a clickable view holding others is as often a loading overlay. docs/adr/0018 */
const actedOn = (n: UiNode, wrapperBySize: (n: UiNode) => boolean): boolean =>
  n.clickable === true &&
  n.children.length === 0 &&
  n.identifier !== null &&
  n.frameworkId !== true &&
  rectArea(n.rect) > 0 &&
  !wrapperBySize(n);

/** One alone may be a close button over a splash. */
const ACTED_ON_SCREEN = 2;

const sizedScreen = (tree: UiNode): Rect | undefined => {
  const screen = screenOf(tree);
  return rectArea(screen) > 0 ? screen : undefined;
};

const within = (r: Rect, screen: Rect, bottom: number): boolean => rectArea(r) > 0 && r.y >= screen.y && r.y + r.height <= bottom;

/** A clock alone may be a timer or a title, so a status item must stand beside it. */
const statusBarBottom = (nodes: readonly UiNode[], screen: Rect): number | undefined => {
  const cap = screen.y + screen.height * CLOCK_BAND_FRACTION;
  for (const clock of nodes) {
    if (clock.role !== 'text' || !CLOCK.test(clock.label ?? '') || !within(clock.rect, screen, cap)) continue;
    const line = Math.min(cap, clock.rect.y + clock.rect.height + screen.height * CLOCK_SLACK_FRACTION);
    const item = nodes.some((n) => n !== clock && STRUCTURAL_ROLES.has(n.role) && (Boolean(n.label) || Boolean(n.value)) && within(n.rect, screen, line));
    if (item) return line;
  }
  return undefined;
};

/**
 * The whole label must be a time, so "Departs 10:30" and "$4.99" are none. Measured only as 18:29; the forms of other
 * locales are inferred.
 */
const CLOCK = /^(?:[\p{L}\p{M}]{1,3}\s?)?\p{Nd}{1,2}[:.]\p{Nd}{2}(?:\s?[\p{L}\p{M}]{1,8}\.?){0,2}$/u;

export const DECORATION_ROLES: ReadonlySet<string> = new Set(['image', 'progress']);
/**
 * A fraction, as iOS rects are points and Android's pixels. The clock of an iPhone 17 ends at 5 % of the screen's
 * height; a Dynamic Island's inset is 7.1 %.
 */
export const CLOCK_BAND_FRACTION = 0.08;
/** Room for a status item taller than the clock. */
export const CLOCK_SLACK_FRACTION = 0.01;

const rolesPresent = (nodes: readonly UiNode[]): string => {
  const counts = new Map<string, number>();
  for (const n of nodes) counts.set(n.role, (counts.get(n.role) ?? 0) + 1);
  return [...counts]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([role, n]) => `${role} ×${n}`)
    .join(', ');
};

export const nodeCount = (nodes: readonly UiNode[]): string => countOf(nodes.length, 'node');

export const BARE_TREE_CONTENTS = "nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon)";

export const PRESENTED_ALONE_CONTENTS = 'only a presented layer, listed alone and listing nothing of its own (the screen beneath it is not in this read)';

/**
 * A spinner in the layer means it may still fill, so the advice stays to wait. Asked without the area check of
 * `showsProgress`.
 */
const listsPresentedAlone = (tree: UiNode): boolean => presentedAloneOf(tree) !== undefined && ![...everyNode(tree)].some((n) => n.role === 'progress');

export const treeShape = (tree: UiNode): string => {
  const nodes = [...everyNode(tree)];
  return `${nodeCount(nodes)} (roles: ${rolesPresent(nodes)})`;
};

/** `closeLayer`: a rendered screen that no wait changes. */
export type BareCure = 'closeLayer' | 'awaitRender';

export type BareReading = { readonly shape: string; readonly cure: BareCure; readonly contents: string };

/** True only of a tree `isBareTree` called bare. */
export const bareReadingOf = (tree: UiNode): BareReading => {
  const presentedAlone = listsPresentedAlone(tree);
  return { shape: treeShape(tree), cure: presentedAlone ? 'closeLayer' : 'awaitRender', contents: presentedAlone ? PRESENTED_ALONE_CONTENTS : BARE_TREE_CONTENTS };
};
