import { everyNode, type UiNode } from '../../src/adapters/types.js';

export const TRUTH = new URL('../fixtures/truth/', import.meta.url);

export const labNodes = (tree: UiNode): UiNode[] => [...everyNode(tree)].filter((n) => n.identifier?.startsWith('lab.') === true);

export const said = (tree: UiNode) => labNodes(tree).map((n) => [n.identifier, n.role, n.label, n.disabled ?? 'enabled']);
