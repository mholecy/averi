import type { DeviceAdapter } from '../adapters/types.js';

/**
 * `adapter`, its tree reads asked `unhurried` (adapters/types.ts#DeviceAdapter.uiTree) while `wipeAhead` says so: the
 * state that would save an app from a wipe may arrive while a flow reads, so no faster read brings the wipe nearer
 * (docs/adr/0033-a-held-rendered-no-ends-the-second-look-before-a-cheap-rung.md, amendment A255). A Proxy, as
 * ui-tree/read-handoff.ts#ReadHandOff.watch is and for its reasons: an absent member stays absent, and a method runs on
 * the adapter itself.
 */
export function unhurriedBefore<A extends DeviceAdapter>(adapter: A, wipeAhead: () => boolean): A {
  return new Proxy(adapter, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      if (key !== 'uiTree') return (value as (...args: unknown[]) => unknown).bind(target);
      return (opts?: Parameters<DeviceAdapter['uiTree']>[0]) => target.uiTree(wipeAhead() ? { ...opts, unhurried: true } : opts);
    },
  });
}
