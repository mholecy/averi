import { everyNode, type UiNode } from '../../src/adapters/types.js';
import type { Cover, CoverOrder } from '../../src/ui-tree/cover.js';

export const coverNodes = (covers: readonly Cover[]): UiNode[] => covers.map((c) => c.node);

export const tagged = (covers: readonly Cover[]): { node: UiNode; order: CoverOrder['kind']; presented: boolean }[] =>
  covers.map(({ node, order, presented }) => ({ node, order: order.kind, presented }));

export const byId = (tree: UiNode, id: string): UiNode => [...everyNode(tree)].find((n) => n.identifier === id)!;
