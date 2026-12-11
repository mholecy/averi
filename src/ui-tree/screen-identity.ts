import { everyNode, rectArea, sameRect, sameRectWithinPixel, STRUCTURAL_ROLES, type Point, type UiNode } from '../adapters/types.js';
import { dialectOf } from './dialect.js';
import { containsPoint, screenOf } from './geometry.js';
import { fillsScreen } from './placed.js';
import { isScrollViewOf, scrolls } from './scroll-containers.js';

/**
 * What two reads of the screen say of each other — asked by an action between them, never by the read itself
 * (read-tree.ts reads and waits; this module compares what it read). Whether they are one screen (`ScreenIdentity`,
 * `sameScreen`, `anotherScreen`), which of their nodes are one node (`nodeIdentity`, `listedOnce`), and whether the
 * strokes between them changed it (`screenChangedUnder`, `ScreenChange`) — the one notion of which screen a read is;
 * whether anything at all moved (`treeFingerprint`, `sameTreeWithinPixel`), and the two facts a comparison of reads
 * weighs beside that: a spinner, which keeps a fingerprint unchanged (`showsProgress`), and a sheet's detent
 * (`sheetDetent`). Pure: trees in, facts out.
 */

/**
 * A fingerprint of the whole tree: every node, pre-order, by role, label,
 * identifier, value and rect, hashed (FNV-1a, 32-bit, as 8 hex digits) —
 * two reads of an unchanged screen give the same string, and any node that
 * moved, appeared, vanished or changed its text a different one (bar a
 * hash collision, one in 4·10⁹). For `scroll_until`'s "the same stroke
 * twice changed nothing at all" when the target is not in the tree
 * (interact/scroll-rounds.ts#UNMOVED_STROKES_EXHAUST). Cheap:
 * one walk, no copy — a round's tree is a few hundred nodes; kept as 8
 * characters, not the tree. Here because it is a question about a READ,
 * asked of two of them. An unchanged fingerprint says the content did not move only where the stroked scroll view
 * lists some of it where motion shows: a blank viewport dumps the same tree at every offset (scroll-clips.ts#Clips.contentToward's `blank`).
 */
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

/**
 * The same tree within a pixel: node for node in the order listed, each saying the same (`saysOf`, what
 * `treeFingerprint` hashes besides the rect) with its rect within a pixel (a unit of the source's frames) — what two
 * fingerprints that differ may still be, where a source rounds a resting list's frames a point either way
 * (interact/motion-ledger.ts#seeMotion, the tree's unmoved test on a platform that flings).
 */
export function sameTreeWithinPixel(a: UiNode, b: UiNode): boolean {
  const left = [...everyNode(a)];
  const right = [...everyNode(b)];
  return left.length === right.length && left.every((n, i) => saysOf(n) === saysOf(right[i]!) && sameRectWithinPixel(n.rect, right[i]!.rect));
}

/**
 * The tree shows a progress indicator: a `progress` node with area —
 * Android's ProgressBar (adapters/android-tree-dialect.ts's role map), which a Compose
 * CircularProgressIndicator / LinearProgressIndicator also dumps as (its
 * progress-range semantics give the node that class name); iOS's
 * ProgressIndicator; through WDA an ActivityIndicator — React Native's
 * <ActivityIndicator>; through idb SwiftUI's ProgressView, UIKit's
 * UIActivityIndicatorView and React Native's <ActivityIndicator>, each a
 * `GenericElement` (adapters/ios-tree-source.ts#idbSpinner). A spinner
 * keeps a fixed rect and no text, so `treeFingerprint` reads a loading
 * screen as unchanged. Asked so a list still loading its next page is not
 * called exhausted, and so a screen still loading never holds (ADR 0033).
 * Every progress node with area counts, hidden or off-screen too (D27's
 * stated residual: the safe direction, every wait that asks it bounded).
 * One walk.
 */
export function showsProgress(tree: UiNode): boolean {
  for (const n of everyNode(tree)) if (n.role === 'progress' && n.rect.width > 0 && n.rect.height > 0) return true;
  return false;
}

/**
 * THE SCREEN'S IDENTITY: the `role:identifier` pair of every node that carries an identifier — what of a read says WHICH
 * screen it is, as opposed to where its content lies. Values, labels and rects are left out: typing changes the one,
 * a scroll or the keyboard the others, while an identified node keeps its id wherever it is moved. Two questions are
 * asked of two reads' identities, by an action between them:
 * - `sameScreen` (a field read back after typing): every id of the one is the other's and back — a node appearing with
 *   an id of its own (an inline error label) changes it, so the identity fallback refuses rather than read a next
 *   screen's twin field;
 * - `anotherScreen` (whether a stroke replaced the screen, `screenChangedUnder` below): each read lists ids of its own
 *   and NONE of the one is the other's — not the content moved, which keeps the ids of what still shows (and on idb's
 *   SwiftUI lists, of what lies off the screen too), but the screen replaced: a sheet or a modal dismissed, the app
 *   gone to another screen. Its own: an id on a screen frame (`isScreenFrame`) is left out, and so is a framework's
 *   (`UiNode.frameworkId`: an `android:id/` resource-id, or AppCompat's sub-decor in the app's package) — uiautomator's
 *   decor `android:id/content`, which the parser strips to `container:content`, is on every Android read, and the
 *   decor's other ids where the window draws its bars (the framework ActionBar's, the system-bar backgrounds under
 *   three-button navigation or off edge to edge) with it, as AppCompat's `action_bar_container` and `action_bar` are on
 *   every screen of an AppCompat activity; none names a screen of the app (ADR 0018, the amendments "a framework id
 *   names no screen" and "AppCompat's decor id names no screen"). A dismiss region's or a dim's id is left out too, at
 *   the cost `isScreenFrame` states. Any other id the app's own package carries on every screen (a toolbar, a bottom
 *   navigation, a fragment container) is still its own, and keeps two screens one (residual 22) — whose page inside a
 *   kept container `screenChangedUnder` then compares alone (`ScreenChange`). A read with no id of
 *   its own — a system dialog, whose every id is the platform's — says nothing either way.
 * One walk, beside `screenOf`'s.
 */
export interface ScreenIdentity {
  /** Every `role:identifier` pair the read lists. */
  readonly ids: ReadonlySet<string>;
  /**
   * The pairs of `ids` on a node that is no screen frame (`isScreenFrame`) and whose id is not a framework's
   * (`UiNode.frameworkId`) — what `anotherScreen` compares.
   */
  readonly ownIds: ReadonlySet<string>;
  /** The bare identifiers, each once, in tree order — as a sentence quotes them (`id:"…"`). */
  readonly identifiers: readonly string[];
}

/** The identity of the screen `tree` shows (`ScreenIdentity`). */
export function screenIdentity(tree: UiNode): ScreenIdentity {
  return identityOf(everyNode(tree), rectArea(screenOf(tree)));
}

/** The identity (`ScreenIdentity`) of `nodes` of a read whose screen has area `screenArea` — the whole read's, or a kept container's descendants (`keptScope`). */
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

/**
 * A SCREEN FRAME: a structural node (STRUCTURAL_ROLES) the size of the screen of area `screenArea`
 * (placed.ts#fillsScreen) that does not scroll (scroll-containers.ts#scrolls) — idb's `Application`, a window,
 * uiautomator's decor `content` (where it reaches SCREEN_SIZED_FRACTION of the screen), a sheet's dismiss region or a
 * dim. A touch-down on one drags nothing a stroke could have scrolled (`touchedPersists`). Its id names no screen
 * (`anotherScreen`): the app's window and decor are listed on every screen, so they would keep any two reads one; a
 * dismiss region or a dim leaves with its layer, so leaving its id out costs only the case where the layer stays and
 * every other id it lists is replaced — a recycled sheet's rows read `changed` (`ScreenChange`, RECYCLED ROWS). The
 * decor's `content` short of SCREEN_SIZED_FRACTION (under an ActionBar, in a full-screen dialog) is no frame, but its
 * `android:id/` id is left out of a screen's own ids all the same (`screenIdentity`, `UiNode.frameworkId`), as is
 * AppCompat's sub-decor's where it is short of one (its bar, the bar's container); a touch-down on either is not excused
 * here.
 */
const isScreenFrame = (n: UiNode, screenArea: number): boolean => STRUCTURAL_ROLES.has(n.role) && !scrolls(n) && fillsScreen(n.rect, screenArea);

/**
 * THE SAME NODE ACROSS READS: a node's identity — its role, id and label; its rect is what moves. Two reads' nodes of
 * one identity are taken for one node. It cannot tell apart duplicates of one label (two rows labelled alike): a
 * caller that needs one node per identity drops those.
 */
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

/**
 * THE SCREEN CHANGED UNDER THE STROKE (iOS point 4 of docs/truth/live-ios-2026-10-18-visibility.md; ADR 0018's
 * amendment "idb's presented layer", residual 6): the first read that reads a screen (not a bare one,
 * interact/scroll-rounds.ts#round) after the strokes since the last one is ANOTHER SCREEN than that read — by
 * identity, none of its own ids is listed any more, a screen frame's or a
 * framework's aside (`anotherScreen`) — and no stroke among them touched down on a node of that read that the read after STILL LISTS
 * (`touchedPersists`: a labelled node by role and label, a scroll view by its rect; the root and a screen frame
 * aside). Then what the strokes moved was not content but the screen itself: a sheet or a modal they touched down on
 * dismissed, the app gone elsewhere — and a target found now is found on that other screen, not brought into view.
 * Measured under idb: beneath the lab's large sheet (sheet-background), whose tree lists the sheet's button alone and no sign of the sheet,
 * `scroll_until` for A stroked from (201,175) on the sheet's bare surface, the stroke DISMISSED it, and the next read
 * listed the host's A–D: "fully visible after 1 swipe". It stops there, saying so, and sends nothing more onto the
 * new screen. averi never claims a stop after its own stroke changed the presented layer; where the tree shows the
 * layer, no stroke is sent at all (the marks: an idb list holding UIKit's dismiss region,
 * adapters/ios-tree-source.ts#listsPresentedLayer).
 *
 * Why both conditions: ids alone are not enough — a fling through a list whose rows carry ids of their own (row_1 …
 * row_40) can carry every listed row off a list that lists only what shows (a Compose LazyColumn, a UIKit table, an RN
 * FlatList). What tells such a fling from a dismissal is what the stroke TOUCHED: a list keeps its frame through the
 * fling (uiautomator's `scrollable` list, WDA's scroll view, at the very same rect after), a section header it touched
 * keeps its label; a dismissed sheet's own row, list or labelled surface is not listed after at all. So the excuse is
 * persistence, not being named: "the touched node names itself" would excuse exactly the sheet whose rows carry ids
 * (sheet-long-list's rows given ids, stroked from (201,175) and dismissed — read visible). Never excused: the root, and
 * a screen frame (`isScreenFrame`: idb's `Application`, a window, a dim, uiautomator's decor `content`) — every screen
 * of the app has it, so it persists across any change; sheet-background's (201,175) lies on idb's
 * `Application 'AveriLab'` alone. Residuals, stated:
 * - a screen whose reads list no id at all (idb's UIKit table rows, NI1), or none but a screen frame's (an Android
 *   screen whose views carry no resource-id: the lab's carousels, held-no), or none but a framework's (a system
 *   dialog: the app chooser, a platform AlertDialog; an AppCompat screen whose views carry no id of the app's), is
 *   never told changed; nor, on Android, is a screen replaced by one that keeps another id of the app's own package —
 *   a toolbar, a bottom navigation, a fragment container a fragment swap keeps (ADR 0018, residual 22) — unless the
 *   page lies inside a KEPT CONTAINER that holds the strokes (below). Told, measured live: edge to edge, in a centred
 *   dialog, under the framework ActionBar and under AppCompat's, and a page swapped inside an app's kept chrome, under
 *   gesture and three-button navigation; off edge to edge, read from dumps;
 * - a LIST-TO-LIST swap inside a kept container is never told: the read after's page holds a scroll view under the
 *   touch-down, which excuses it as a list scrolled while its rect changed (below);
 * - RECYCLED ROWS give a loud stop: under idb, which lists no scroll view, a fling that replaces every identified row
 *   it lists — touching down on a row or a gap — reads `changed` (the stop where the scroll could have gone on: the
 *   failure the decision prefers to a claimed stop); a list that also lists a node the read after keeps under the
 *   touch-down (a labelled header, a scroll view) is a scroll. A full 300 ms stroke flings the lab's 45-row SwiftUI
 *   picker ~1 040 pt, past all 15 rows the read before listed (every D0 repeat stopped so), so idb's full strokes are
 *   paced (interact/stroke-plan.ts#PACED; ADR 0018, "idb's presented layer", Decision 4), 524 pt in 1.5 s carrying it
 *   ~570 pt and keeping two rows. That narrows the case, not closes it: a list whose rows are taller than a stroke's
 *   overlap, or one that flings further at that pace, still reads `changed`. A sheet's dismiss region or an app's own
 *   dim over the whole screen is a screen frame, and a screen frame's id never keeps two reads one screen (UIKit's
 *   `PopoverDismissRegion` under idb and WDA, the lab's `lab.dim-cover.overlay`): a stroke that replaces every
 *   identified row of a medium sheet reads `changed` too (ADR 0018, "a screen frame's id names no screen"). On Android,
 *   edge to edge and in no KEPT CONTAINER, a list whose header collapses on the drag — the list's top alone moves —
 *   and whose identified rows all recycle reads `changed` where it scrolled: a scroll view persists only at its very
 *   rect (`touchedPersists`), and that one grew. Measured live on the lab's views-edge-collapse, the loud stop in three
 *   runs of three (ADR 0018, beside residual 22). Kept so (backlog A145): excusing a scroll view grown on its leading
 *   edge alone would also excuse a sheet's list dismissed over a host list, and, measured 2026-12-03 over the corpus's
 *   70 Android dumps then (before A143's four), 154 of the 1202 pairs of distinct dumps holding a scroll view that read
 *   `changed` (a form's dumps against a carousel list's among them);
 * - a stroke whose touched node PERSISTS while the sheet goes — a row label the host repeats by role and label (a
 *   picker sheet over a list of the same items), a title, a scroll view at the very rect of one the host lists — keeps
 *   it unchanged, the stop claimed;
 * - a presented layer that shares an id with the screen beneath, or a keyboard's ids listed at both reads, keeps it
 *   unchanged.
 * Source-agnostic: on WDA and uiautomator trees a fling that keeps its scroll view's rect is excused (outside a kept
 * container, one whose list a collapsing header resizes is not: RECYCLED ROWS); a dismissal there is their marks' to
 * stop for first.
 *
 * A PAGE SWAPPED INSIDE A KEPT CONTAINER (ADR 0018, the amendment "a page swapped inside a kept container"): where the
 * whole screen's ids keep the two reads one screen — an app's toolbar, fragment container and bottom navigation kept
 * around a page it swaps — the same question is asked of the container the strokes touched down in (`keptScope`): its
 * descendants' own ids are another screen's (`anotherScreen`), and no touch-down lies on a node that persists
 * (`touchedPersists`), nor on a scroll view among the container's descendants in the read after. That last excuse is
 * the scoped comparison's own: a list whose rect changed with the stroke (a header above it collapsing) and whose rows
 * all recycled is a scroll, not a page replaced — at the cost that a page swapped for another list is never told. On
 * uiautomator trees alone (dialect.ts#TreeDialect.activeWindow): such a dump lists one window, so a container kept in
 * both reads is that window's, never a host listed beneath a presented layer. Then `inside` names the container and
 * `gone` the page's identifiers.
 */
export interface ScreenChange {
  /**
   * Where the strokes since the read before touched down, in order — none of them on a node that persists into the read
   * after (`touchedPersists`). A kept container (`inside`) holds them all and is listed in both reads, yet is no such
   * node: it is identified and does not scroll.
   */
  readonly touchDowns: readonly Point[];
  /**
   * The identifiers that read listed (`ScreenIdentity`) and the read after does not — a screen frame's, listed at both,
   * left out — each once, in tree order: what the sentence quotes, as selectors (`id:"…"`). Inside a kept container,
   * only its descendants' are asked, each against every identifier the whole read after lists, so one that moved out of
   * the container is not gone, and where every one did, no change is told.
   */
  readonly gone: readonly string[];
  /** The kept container's identifier, when the change was told inside one (`keptScope`); absent when the whole screen was replaced. */
  readonly inside?: string;
}

/** One read as `screenChangedUnder` compares it: its tree and the screen's identity (`ScreenIdentity`). */
export interface IdentifiedRead {
  readonly tree: UiNode;
  readonly identity: ScreenIdentity;
}

/**
 * The screen changed under the strokes (`ScreenChange`), told of the whole screen or of the page inside one kept
 * container. Undefined when `touchDowns` is empty: no stroke between the two reads. Otherwise, by which of the two the
 * reads' identities ask:
 * - THE WHOLE SCREEN, where the read after is another screen by identity (`anotherScreen`): changed when no touch-down
 *   lies on a node of the read before that persists in the read after (`touchedPersists`) and some identifier the read
 *   before listed is not listed after (`gone`). Undefined when a stroke dragged what is still there, or every
 *   identifier is still listed: under another role (a `button` read back as `text`), or on what has grown into a screen
 *   frame (a sheet a stroke on it expanded to the whole screen) — the screen grew or changed a role, it was not
 *   replaced.
 * - THE KEPT CONTAINER the touch-downs landed in, where an id of its own keeps the reads one screen, on uiautomator
 *   reads alone (`changedInside`): changed, with `inside` naming the container, when the page in it is another screen
 *   by its own ids, no touch-down lies on a node that persists or on a scroll view of the page after, and some
 *   identifier of the page before is listed nowhere in the read after. Undefined when either read is another source's,
 *   no one kept container holds the touch-downs (`keptScope`), the page keeps an id of its own, a touch-down lies on
 *   what persists or on that scroll view, or every identifier of the page is still listed somewhere.
 */
export function screenChangedUnder(before: IdentifiedRead, after: IdentifiedRead, touchDowns: readonly Point[]): ScreenChange | undefined {
  if (touchDowns.length === 0) return undefined;
  if (!anotherScreen(before.identity, after.identity)) return changedInside(before, after, touchDowns);
  if (touchDowns.some((p) => touchedPersists(before.tree, after, p))) return undefined;
  return changeOf(touchDowns, before.identity.identifiers, after);
}

/**
 * The change of a read before that listed `listed` (the whole read's identifiers, or a kept container's descendants'):
 * those of them the whole read after does not list are `gone`, and none gone is no change.
 */
function changeOf(touchDowns: readonly Point[], listed: readonly string[], after: IdentifiedRead, inside?: string): ScreenChange | undefined {
  const listedAfter = new Set(after.identity.identifiers);
  const gone = listed.filter((id) => !listedAfter.has(id));
  return gone.length === 0 ? undefined : { touchDowns, gone, ...(inside !== undefined && { inside }) };
}

/**
 * The page inside a kept container changed under the strokes (`ScreenChange`, A PAGE SWAPPED INSIDE A KEPT CONTAINER):
 * both reads are uiautomator's (dialect.ts#TreeDialect.activeWindow), the strokes touched down in one kept container
 * (`keptScope`), its descendants' own ids in the two reads are another screen's (`anotherScreen`), and no touch-down
 * lies on a node that persists (`touchedPersists`) or on a scroll view among the container's descendants in the read
 * after, and some identifier of its descendants before is listed nowhere in the read after (`changeOf`). Undefined
 * otherwise.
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
  const scrollViewAfter = (p: Point): boolean => pageAfter.some((m) => scrolls(m) && rectArea(m.rect) > 0 && containsPoint(m.rect, p));
  if (touchDowns.some((p) => touchedPersists(before.tree, after, p) || scrollViewAfter(p))) return undefined;
  return changeOf(touchDowns, inBefore.identifiers, after, scope.identifier);
}

/** Every node below `n`, pre-order, `n` itself left out. */
const descendants = (n: UiNode): UiNode[] => [...everyNode(n)].slice(1);

/**
 * The least area of a kept container (`keptScope`), as a fraction of the screen's: half. Measured live on one
 * container, the one the lab's kept chrome swaps a page in (fragment_container, 75.2 % of the screen); over the 47
 * scroll views of the Android dumps the only other identified container around one's centre is a carousel's row in a
 * list (9.3 %). A container under it is a panel of the page rather than the page.
 */
const KEPT_SCOPE_FLOOR = 0.5;

/**
 * THE KEPT CONTAINER the strokes touched down in: the deepest node of the read before that carries an identifier not a
 * framework's (`UiNode.frameworkId`), is structural (STRUCTURAL_ROLES) and does not scroll, holds every touch-down,
 * covers KEPT_SCOPE_FLOOR of the screen of area `screenArea` (the read before's) or more, and whose role and identifier
 * each read lists exactly once, at the same rect — with its node in the read after, and its identifier. Undefined when
 * no node is all that, or two at one depth are. No upper bound: a container the size of the screen is a screen frame,
 * whose descendants are the page.
 */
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
    if (deepest !== undefined && depth === deepest.depth) tied = true;
    else if (deepest === undefined || depth > deepest.depth) [deepest, tied] = [{ before: n, after: inAfter, identifier: n.identifier, depth }, false];
  };
  walk(before, 0);
  return deepest === undefined || tied ? undefined : deepest;
}

/** Each `role:identifier` pair `tree` lists (`ScreenIdentity.ids`), to its node — null where the tree lists it twice or more. */
function listedOnceById(tree: UiNode): Map<string, UiNode | null> {
  const nodes = new Map<string, UiNode | null>();
  for (const n of everyNode(tree)) {
    if (n.identifier === null) continue;
    const id = `${n.role}:${n.identifier}`;
    nodes.set(id, nodes.has(id) ? null : n);
  }
  return nodes;
}

/**
 * A touch-down at `point` lay on a node of `tree` (the read before) that PERSISTS in `after` — what the stroke dragged
 * is still there, so it scrolled rather than replaced the screen. The node: not the root, of some area, holding the
 * point, and no screen frame of the tree's screen (`isScreenFrame`: idb's `Application 'AveriLab'`, a window, a dim —
 * the frame every screen of the app has, persisting across any change). It persists when `after` lists:
 * - for a node with a label and no identifier, a node of the same role and label, unidentified too;
 * - for a node that SCROLLS (scroll-containers.ts#scrolls), a scroll view of the very same rect
 *   (scroll-containers.ts#isScrollViewOf) — a list keeps its frame through a fling that recycles every row.
 * Not by its identifier: this is asked only of two reads that share no id of their own (`anotherScreen`: a screen
 * frame's and a framework's aside), or whose pages inside a kept container share none (`changedInside`), and a frame
 * is never the node, so an identified node never persists; a shared node — `content` below an ActionBar, AppCompat's
 * bar, the kept container itself — is identified and does not scroll, so it is not excused. A sheet's own row, its
 * list, its labelled surface are gone once the stroke dismissed the sheet: no excuse.
 */
function touchedPersists(tree: UiNode, after: IdentifiedRead, point: Point): boolean {
  const screenArea = rectArea(screenOf(tree));
  const afterNodes = [...everyNode(after.tree)];
  const persists = (n: UiNode): boolean =>
    (n.identifier === null && n.label !== null && afterNodes.some((m) => m.role === n.role && m.identifier === null && m.label === n.label)) ||
    (scrolls(n) && afterNodes.some((m) => isScrollViewOf(m, n.rect)));
  return [...everyNode(tree)].some((n) => n !== tree && rectArea(n.rect) > 0 && containsPoint(n.rect, point) && !isScreenFrame(n, screenArea) && persists(n));
}

/** The accessibility label iOS gives a sheet's grabber — WDA's `label`, idb's `AXLabel` — whose value is the sheet's detent. */
const SHEET_GRABBER = 'Sheet Grabber';

/** The top sheet's grabber as `sheetDetent` reads it: the detent it reports and how many grabbers the tree holds. */
export interface SheetDetent {
  detent: string;
  grabbers: number;
}

/**
 * The top sheet's grabber in a tree: the detent it reports (`Half screen`, `Expanded`) and how many grabbers the tree
 * holds — one per sheet that shows one. The top sheet's is the LAST node labelled `Sheet Grabber` in tree order (a
 * sheet presented later is dumped later); undefined when the tree holds none (Android, a screen with no sheet) or when
 * that grabber exposes no value. Both iOS sources give it. `scroll_until` compares its first and last reads' to say a
 * sheet moved (interact/scroll-rounds.ts#DetentMove), and the count is what tells it the last grabber is the same
 * sheet's in both. The label is matched as the devices measured dump it (English); a label in another language is
 * not read. One walk.
 */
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
