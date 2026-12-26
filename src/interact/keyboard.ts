import { tapPoint } from '../ui-tree/selectors.js';
import { usableScreen } from '../ui-tree/usable-screen.js';
import { inTreeModel } from './keyboard-in-tree.js';
import {
  confirmHidden,
  KeyboardGuardError,
  lookAgain,
  seenLook,
  withNote,
  type ClearedLook,
  type DismissOptions,
  type DismissResult,
  type GuardOptions,
  type KeyboardAdapter,
  type KeyboardModel,
  type ResolvedClear,
  type StillCovering,
} from './keyboard-model.js';
import { windowModel } from './keyboard-window.js';
import { describeTarget, resolveSettled, type Target } from './resolve.js';
import { judgeTap, type Aim } from './tap-judgement.js';

export { KeyboardGuardError, type DismissOptions, type DismissResult, type GuardOptions, type KeyboardDismissal, type ResolvedClear, type TapSaid } from './keyboard-model.js';
export { AfterKeyboardDismissal, KeyboardStateDisagreement } from './keyboard-window.js';
export { AfterDismissalTap, KeyboardWithoutDismissal } from './keyboard-in-tree.js';

function keyboardModel(adapter: KeyboardAdapter): KeyboardModel {
  return adapter.keyboard === undefined ? inTreeModel(adapter) : windowModel(adapter);
}

export async function resolveClearOfKeyboard(adapter: KeyboardAdapter, target: Target, opts: GuardOptions): Promise<ResolvedClear> {
  const first = seenLook(adapter, await resolveSettled(adapter, target, opts));
  const { reading } = first.look;
  // Before the keyboard is asked, so a target below the fold costs no `back`; judged again after a dismissal, which
  // moves the layout.
  const asks = { eyes: opts.eyes };
  const judge = await judgeTap(adapter, target, first, await usableScreen(adapter, first.look), asks);
  const { screen } = judge;
  const at = tapPoint(first.node);
  const opening = await reading.over(at, first.node);
  // Fail open: an unreadable keyboard state must never be the reason a tap did not happen.
  if (opening.kind === 'clear' || opening.kind === 'unknown') return clearOf(first, await judge.aim());

  const model = keyboardModel(adapter);
  const what = describeTarget(target);
  const ready = await model.guard({ target, opts, point: at, screen, verdict: opening, what, covered: `the soft keyboard covered ${what}` });
  if ('cleared' in ready) {
    return clearOf(ready.cleared, await (await judgeTap(adapter, target, ready.cleared, screen, asks)).aim());
  }
  let { hiding } = ready;
  for (;;) {
    const current = hiding;
    await current.perform();
    const seen = await confirmHidden<ClearedLook, StillCovering>(current.looks, async () => {
      const look = await lookAgain(adapter, target, opts, current.failed);
      return look.verdict.kind === 'covered'
        ? { stillUp: { frame: look.verdict.frame, point: look.point, resolved: look.resolved } }
        : { gone: withNote(look.resolved, current.hidden(look.verdict)) };
    });
    if ('gone' in seen) {
      return clearOf(seen.gone, await (await judgeTap(adapter, target, seen.gone, screen, { ...asks, sent: current.sent })).aim());
    }
    const next = await current.stillCovering(seen.stillUp, seen.looks);
    if (next instanceof KeyboardGuardError) throw next;
    hiding = next;
  }
}

function clearOf(r: ClearedLook, { point, moved, liesOn, landsOn }: Aim): ResolvedClear {
  return {
    node: r.node,
    note: liesOn === undefined || r.note === undefined ? (liesOn ?? r.note) : `${r.note}; ${liesOn}`,
    ...(r.keyboardHidden !== undefined && { keyboardHidden: r.keyboardHidden }),
    point,
    ...(moved !== undefined && { moved }),
    ...(liesOn !== undefined && { liesOn }),
    ...(landsOn !== undefined && { landsOn }),
    tree: r.look.tree,
  };
}

/**
 * Call only after the fill has returned: the typing needs the keyboard, and the fill's warning must survive a throw
 * here.
 */
export function dismissKeyboard(adapter: KeyboardAdapter, opts: DismissOptions): Promise<DismissResult> {
  return keyboardModel(adapter).dismiss(opts);
}
