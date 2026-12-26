import { everyNode, INPUT_ROLE, sameRect, STRUCTURAL_ROLES, type DeviceAdapter, type UiNode } from '../adapters/types.js';
import { readTreeOrThrow } from '../ui-tree/read-tree.js';
import { sameScreen, screenIdentity, type ScreenIdentity } from '../ui-tree/screen-identity.js';
import type { FieldRead } from './fill-facts.js';
import { resolveNow, type ResolveOptions, type Target } from './resolve.js';

export type TwinGuard =
  | { phase: 'before-typing' }
  | { phase: 'typing'; screen: ScreenIdentity }
  | { phase: 'typing-unread'; resolvedOn: ScreenIdentity | undefined };

export function sameField(tree: UiNode, chosen: UiNode): UiNode | undefined {
  const twins = [...everyNode(tree)].filter(
    (n) => n.role === chosen.role && n.identifier === chosen.identifier && sameRect(n.rect, chosen.rect),
  );
  return twins.length === 1 ? twins[0] : undefined;
}

/**
 * A heading may repeat the field's text, and is the selector's only match once that text changes. A field may read as
 * an input only once focused, and Android tells `other` from `container` by its children alone.
 */
const canBeField = (n: UiNode, chosen: UiNode): boolean =>
  n.role === chosen.role || n.role === INPUT_ROLE || (STRUCTURAL_ROLES.has(n.role) && STRUCTURAL_ROLES.has(chosen.role));

export function findAgain(tree: UiNode, bySelector: UiNode | undefined, chosen: UiNode, guard: TwinGuard): FieldRead {
  if (bySelector !== undefined) return { node: bySelector };
  const twinOr = (): FieldRead => {
    const twin = sameField(tree, chosen);
    return twin === undefined ? { lost: 'unmatched' } : { node: twin };
  };
  switch (guard.phase) {
    case 'before-typing':
      return twinOr();
    case 'typing':
      // Forms may share one id across fields, so a next screen's field at the same rect would be a twin too.
      return sameScreen(screenIdentity(tree), guard.screen) ? twinOr() : { lost: 'screen-changed' };
    case 'typing-unread':
      return { lost: guard.resolvedOn !== undefined && !sameScreen(screenIdentity(tree), guard.resolvedOn) ? 'screen-changed' : 'unmatched' };
  }
}

export interface FieldRefetch {
  read(): Promise<FieldRead>;
  /** Only the first call counts: a retype keeps the guard. */
  typingStarts(): void;
  lastTree(): UiNode | undefined;
}

export interface RefetchOf {
  adapter: Pick<DeviceAdapter, 'uiTree'>;
  target: Target;
  resolve: ResolveOptions;
  chosen: UiNode;
  /** Only words why a field was lost: it never lets the twin be asked. */
  resolvedOn?: ScreenIdentity;
  unreadable: (e: Error) => Error;
}

export function fieldRefetch({ adapter, target, resolve, chosen: atFocus, resolvedOn, unreadable }: RefetchOf): FieldRefetch {
  // After the focus tap a label may hold the field's text, so a refusal quotes none.
  const policy: ResolveOptions = { ...resolve, naming: 'every-label', canBe: (match) => canBeField(match, chosen) };
  let last: UiNode | undefined;
  let guard: TwinGuard = { phase: 'before-typing' };
  // Keyboard avoidance moves a field on focus, so the identity follows the reads until typing starts.
  let chosen = atFocus;
  return {
    read: async () => {
      const tree = await readTreeOrThrow(adapter, unreadable);
      last = tree;
      const found = findAgain(tree, resolveNow(tree, target, policy)?.node, chosen, guard);
      if (guard.phase === 'before-typing' && found.node !== undefined) chosen = found.node;
      return found;
    },
    typingStarts: () => {
      if (guard.phase !== 'before-typing') return;
      guard = last === undefined ? { phase: 'typing-unread', resolvedOn } : { phase: 'typing', screen: screenIdentity(last) };
    },
    lastTree: () => last,
  };
}
