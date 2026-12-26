import { rectArea, sameRect, type Rect, type UiNode } from '../adapters/types.js';
import { dialectOf } from './dialect.js';
import type { DrawOrder } from './draw-order.js';
import { across, EDGES, flushEdges, rectWithin, type Edge } from './geometry.js';
import { type Clips } from './scroll-clips.js';

/**
 * Compose leaves out of a node's bounds what a later node covers, so a cut node ends flush with the node that cut it.
 * What a flush later node means depends on where the two lie (docs/adr/0013).
 */
export type LaterEdge =
  | { readonly kind: 'none'; readonly edge: Edge; readonly depth: number }
  | OverlaidEdge
  | { readonly kind: 'outsideScrollView'; readonly edge: Edge; readonly by: UiNode; readonly depth: number }
  | PinnedEdge
  | { readonly kind: 'sameScrollView' | 'aligned'; readonly edge: Edge; readonly by: UiNode; readonly depth: number };

/** A sticky header at its list's start: a row cut under it and a row at rest below it dump alike, only motion tells. */
export interface PinnedEdge {
  readonly kind: 'pinnedInScrollView';
  readonly edge: 'top' | 'left';
  readonly by: UiNode;
  readonly depth: number;
}

/**
 * The later node reaches past this one at both ends: an overlay, where a neighbour in a column shares an alignment
 * line.
 */
export interface OverlaidEdge {
  readonly kind: 'overlaid';
  readonly edge: 'top' | 'bottom';
  readonly by: UiNode;
  readonly depth: number;
}

/** A node outside the scroll view whose drawn surface may reach past its bounds, which the tree does not tell. */
export type FlushNeighbour = Pick<Extract<LaterEdge, { kind: 'outsideScrollView' }>, 'edge' | 'by'>;

export interface LaterEdges {
  at(edge: Edge): LaterEdge;
  overlaid(): OverlaidEdge | undefined;
  flushNeighbours(): readonly FlushNeighbour[];
  pinned(): readonly PinnedEdge[];
}

export interface LaterScene {
  readonly order: Pick<DrawOrder, 'coversOf'>;
  readonly clips: Pick<Clips, 'cutChain'>;
}

export function laterEdgesIn(tree: UiNode, scene: LaterScene): (node: UiNode) => LaterEdges {
  const { cutsAtLater } = dialectOf(tree);
  return (node) => (cutsAtLater && rectArea(node.rect) !== 0 ? classified(scene, node) : uncut(node));
}

function uncut(node: UiNode): LaterEdges {
  return { at: (edge) => ({ kind: 'none', edge, depth: across(node.rect, edge) }), overlaid: () => undefined, flushNeighbours: () => [], pinned: () => [] };
}

function classified(scene: LaterScene, node: UiNode): LaterEdges {
  const r = node.rect;
  let scrollers: readonly Rect[] | undefined;
  const ownScrollers = (): readonly Rect[] => (scrollers ??= scene.clips.cutChain(node));
  const kept = new Map<Edge, LaterEdge>();
  const classify = (edge: Edge): LaterEdge => {
    const depth = across(r, edge);
    const by = laterAcross(scene.order, node, edge);
    if (by === undefined) return { kind: 'none', edge, depth };
    const own = ownScrollers()[0];
    if (own !== undefined) {
      if (!scene.clips.cutChain(by).some((s) => sameRect(s, own))) return { kind: 'outsideScrollView', edge, by, depth };
      // At the far edges the list's next row, cut at the fold, looks the same.
      if ((edge === 'top' || edge === 'left') && pinnedAt(own, r, by.rect, edge)) return { kind: 'pinnedInScrollView', edge, by, depth };
      return { kind: 'sameScrollView', edge, by, depth };
    }
    const c = by.rect;
    if ((edge === 'top' || edge === 'bottom') && c.x < r.x && c.x + c.width > r.x + r.width) return { kind: 'overlaid', edge, by, depth };
    return { kind: 'aligned', edge, by, depth };
  };
  const at = (edge: Edge): LaterEdge => {
    const known = kept.get(edge);
    if (known !== undefined) return known;
    const edged = classify(edge);
    kept.set(edge, edged);
    return edged;
  };
  const overlaid = (): OverlaidEdge | undefined => {
    if (ownScrollers().length > 0) return undefined;
    for (const edge of ['top', 'bottom'] as const) {
      const edged = at(edge);
      if (edged.kind === 'overlaid') return edged;
    }
    return undefined;
  };
  return {
    at,
    overlaid,
    flushNeighbours: () => (ownScrollers().length === 0 ? [] : EDGES.map(at).flatMap((e) => (e.kind === 'outsideScrollView' ? [{ edge: e.edge, by: e.by }] : []))),
    pinned: () => (ownScrollers().length === 0 ? [] : EDGES.map(at).filter((e): e is PinnedEdge => e.kind === 'pinnedInScrollView')),
  };
}

function pinnedAt(scrollView: Rect, node: Rect, by: Rect, edge: 'top' | 'left'): boolean {
  const [inner, own] = edge === 'top' ? [by.y + by.height, node.y] : [by.x + by.width, node.x];
  return flushEdges(by, scrollView).includes(edge) && Math.abs(inner - own) <= 1;
}

/** The first in draw order is the outermost: a bar, not its button. */
function laterAcross(order: Pick<DrawOrder, 'coversOf'>, node: UiNode, edge: Edge): UiNode | undefined {
  const r = node.rect;
  const strip: Rect = {
    top: { x: r.x, y: r.y - 1, width: r.width, height: 1 },
    bottom: { x: r.x, y: r.y + r.height, width: r.width, height: 1 },
    left: { x: r.x - 1, y: r.y, width: 1, height: r.height },
    right: { x: r.x + r.width, y: r.y, width: 1, height: r.height },
  }[edge];
  return order.coversOf(node, strip).find((c) => rectWithin(strip, c.rect) && !rectWithin(r, c.rect));
}
