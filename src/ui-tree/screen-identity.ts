import { everyNode, rectArea, sameRect, sameRectWithinPixel, STRUCTURAL_ROLES, type Point, type UiNode } from '../adapters/types.js';
import { dialectOf } from './dialect.js';
import { containsPoint, screenOf } from './geometry.js';
import { fillsScreen } from './placed.js';
import { isScrollViewOf, scrolls } from './scroll-containers.js';

/** Unchanged does not prove that nothing moved: a blank viewport reads the same at every offset. */
export function treeFingerprint(tree: UiNode): string {
  let h = 0x811c9dc5;
  const feed = (text: string): void => {
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  };
  for (const n of everyNode(tree)) {
    const { x, y, width, height } = n.rect;
    feed(`${saysOf(n)}\u0000${x},${y},${width},${height}\u0001`);
  }
  return h.toString(16).padStart(8, '0');
}

const saysOf = (n: UiNode): string => `${n.role}\u0000${n.label ?? ''}\u0000${n.identifier ?? ''}\u0000${n.value ?? ''}`;

/** A source may round a resting list's frames a point either way. */
export function sameTreeWithinPixel(a: UiNode, b: UiNode): boolean {
  const left = [...everyNode(a)];
  const right = [...everyNode(b)];
  return left.length === right.length && left.every((n, i) => saysOf(n) === saysOf(right[i]!) && sameRectWithinPixel(n.rect, right[i]!.rect));
}

/** Hidden and off-screen ones count too: waiting too long is the safe error. */
export function showsProgress(tree: UiNode): boolean {
  for (const n of everyNode(tree)) if (n.role === 'progress' && n.rect.width > 0 && n.rect.height > 0) return true;
  return false;
}

/** Values, labels and rects are left out: typing, a scroll or the keyboard changes them on one and the same screen. */
export interface ScreenIdentity {
  readonly ids: ReadonlySet<string>;
  /** Without the ids of a framework and of a screen frame, which every screen of the app may list. */
  readonly ownIds: ReadonlySet<string>;
  readonly identifiers: readonly string[];
}

export function screenIdentity(tree: UiNode): ScreenIdentity {
  return identityOf(everyNode(tree), rectArea(screenOf(tree)));
}

function identityOf(nodes: Iterable<UiNode>, screenArea: number): ScreenIdentity {
  const ids = new Set<string>();
  const ownIds = new Set<string>();
  const identifiers = new Set<string>();
  for (const n of nodes) {
    if (n.identifier === null) continue;
    const id = `${n.role}:${n.identifier}`;
    ids.add(id);
    if (n.frameworkId !== true && !isScreenFrame(n, screenArea)) ownIds.add(id);
    identifiers.add(n.identifier);
  }
  return { ids, ownIds, identifiers: [...identifiers] };
}

const isScreenFrame = (n: UiNode, screenArea: number): boolean => STRUCTURAL_ROLES.has(n.role) && !scrolls(n) && fillsScreen(n.rect, screenArea);

export const nodeIdentity = (n: UiNode): string => JSON.stringify([n.role, n.identifier, n.label]);

export function listedOnce(tree: UiNode): Map<string, UiNode> {
  const nodes = new Map<string, UiNode>();
  const twice = new Set<string>();
  for (const n of everyNode(tree)) {
    const key = nodeIdentity(n);
    if (nodes.has(key)) twice.add(key);
    else nodes.set(key, n);
  }
  for (const key of twice) nodes.delete(key);
  return nodes;
}

export const sameScreen = (a: ScreenIdentity, b: ScreenIdentity): boolean => a.ids.size === b.ids.size && [...a.ids].every((id) => b.ids.has(id));

const anotherScreen = (before: ScreenIdentity, after: ScreenIdentity): boolean =>
  before.ownIds.size > 0 && after.ownIds.size > 0 && ![...before.ownIds].some((id) => after.ownIds.has(id));

export interface ScreenChange {
  readonly touchDowns: readonly Point[];
  readonly gone: readonly string[];
  readonly inside?: string;
}

export interface IdentifiedRead {
  readonly tree: UiNode;
  readonly identity: ScreenIdentity;
}

/**
 * Ids alone do not tell a dismissed sheet from a fling that recycled every row: a touched node that persists tells the
 * fling.
 * docs/adr/0018-a-later-stacked-screen-layer-covers-the-screen-beneath.md
 */
export function screenChangedUnder(before: IdentifiedRead, after: IdentifiedRead, touchDowns: readonly Point[]): ScreenChange | undefined {
  if (touchDowns.length === 0) return undefined;
  if (!anotherScreen(before.identity, after.identity)) return changedInside(before, after, touchDowns);
  if (touchDowns.some((p) => touchedPersists(before.tree, after, p))) return undefined;
  return changeOf(touchDowns, before.identity.identifiers, after);
}

function changeOf(touchDowns: readonly Point[], listed: readonly string[], after: IdentifiedRead, inside?: string): ScreenChange | undefined {
  const listedAfter = new Set(after.identity.identifiers);
  const gone = listed.filter((id) => !listedAfter.has(id));
  return gone.length === 0 ? undefined : { touchDowns, gone, ...(inside !== undefined && { inside }) };
}

/**
 * uiautomator reads only: its dump lists one window, so a container kept in both is never a host beneath a presented
 * layer. A scroll view under the touch-down excuses it: a collapsing header resizes a list that only scrolled.
 */
function changedInside(before: IdentifiedRead, after: IdentifiedRead, touchDowns: readonly Point[]): ScreenChange | undefined {
  if (dialectOf(before.tree).activeWindow === undefined || dialectOf(after.tree).activeWindow === undefined) return undefined;
  const screenArea = rectArea(screenOf(before.tree));
  const scope = keptScope(before.tree, after.tree, touchDowns, screenArea);
  if (scope === undefined) return undefined;
  const pageAfter = descendants(scope.after);
  const inBefore = identityOf(descendants(scope.before), screenArea);
  const inAfter = identityOf(pageAfter, rectArea(screenOf(after.tree)));
  if (!anotherScreen(inBefore, inAfter)) return undefined;
  const scrollViewAfter = (p: Point): boolean => pageAfter.some((m) => scrolls(m) && containsPoint(m.rect, p));
  if (touchDowns.some((p) => touchedPersists(before.tree, after, p) || scrollViewAfter(p))) return undefined;
  return changeOf(touchDowns, inBefore.identifiers, after, scope.identifier);
}

const descendants = (n: UiNode): UiNode[] => [...everyNode(n)].slice(1);

/** A smaller container is a panel of the page rather than the page. */
const KEPT_SCOPE_FLOOR = 0.5;

function keptScope(before: UiNode, after: UiNode, touchDowns: readonly Point[], screenArea: number): { before: UiNode; after: UiNode; identifier: string } | undefined {
  const floor = KEPT_SCOPE_FLOOR * screenArea;
  const onceBefore = listedOnceById(before);
  const onceAfter = listedOnceById(after);
  let deepest: { before: UiNode; after: UiNode; identifier: string; depth: number } | undefined;
  let tied = false;
  const walk = (n: UiNode, depth: number): void => {
    for (const child of n.children) walk(child, depth + 1);
    if (n.identifier === null || n.frameworkId === true || !STRUCTURAL_ROLES.has(n.role) || scrolls(n)) return;
    if (rectArea(n.rect) < floor || !touchDowns.every((p) => containsPoint(n.rect, p))) return;
    const id = `${n.role}:${n.identifier}`;
    const inAfter = onceAfter.get(id);
    if (onceBefore.get(id) !== n || inAfter === undefined || inAfter === null || !sameRect(inAfter.rect, n.rect)) return;
    if (deepest === undefined || depth > deepest.depth) [deepest, tied] = [{ before: n, after: inAfter, identifier: n.identifier, depth }, false];
    else if (depth === deepest.depth) tied = true;
  };
  walk(before, 0);
  return tied ? undefined : deepest;
}

function listedOnceById(tree: UiNode): Map<string, UiNode | null> {
  const nodes = new Map<string, UiNode | null>();
  for (const n of everyNode(tree)) {
    if (n.identifier === null) continue;
    const id = `${n.role}:${n.identifier}`;
    nodes.set(id, nodes.has(id) ? null : n);
  }
  return nodes;
}

/** Not by identifier: the two reads compared share none of their own. */
function touchedPersists(tree: UiNode, after: IdentifiedRead, point: Point): boolean {
  const screenArea = rectArea(screenOf(tree));
  const afterNodes = [...everyNode(after.tree)];
  const persists = (n: UiNode): boolean =>
    (n.identifier === null && n.label !== null && afterNodes.some((m) => m.role === n.role && m.identifier === null && m.label === n.label)) ||
    (scrolls(n) && afterNodes.some((m) => isScrollViewOf(m, n.rect)));
  return [...everyNode(tree)].some((n) => n !== tree && containsPoint(n.rect, point) && !isScreenFrame(n, screenArea) && persists(n));
}

/** iOS's accessibility label for a sheet's grabber, English only; its value is the sheet's detent. */
const SHEET_GRABBER = 'Sheet Grabber';

export interface SheetDetent {
  detent: string;
  grabbers: number;
}

/** A sheet presented later is listed later, so the last grabber is the top sheet's. */
export function sheetDetent(tree: UiNode): SheetDetent | undefined {
  let top: UiNode | undefined;
  let grabbers = 0;
  for (const n of everyNode(tree)) {
    if (n.label !== SHEET_GRABBER) continue;
    top = n;
    grabbers++;
  }
  return top === undefined || top.value === null ? undefined : { detent: top.value, grabbers };
}
