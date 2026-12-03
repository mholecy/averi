import { everyNode, type UiNode } from '../../src/adapters/types.js';

/**
 * Reading the lab's own captures node by node: where the committed truth captures lie, the nodes of a parsed tree the
 * lab app identifies (`lab.` ids, fixtures/apps/cells.json), and what the tree says of each.
 */

/** The lab's committed captures, one directory per device (tests/fixtures/truth). */
export const TRUTH = new URL('../fixtures/truth/', import.meta.url);

/** Every node of `tree` the lab app identifies, in the tree's order. */
export const labNodes = (tree: UiNode): UiNode[] => [...everyNode(tree)].filter((n) => n.identifier?.startsWith('lab.') === true);

/** What `tree` says of each lab node: its id, role, label, and `true` when marked disabled, else 'enabled'. */
export const said = (tree: UiNode) => labNodes(tree).map((n) => [n.identifier, n.role, n.label, n.disabled ?? 'enabled']);
