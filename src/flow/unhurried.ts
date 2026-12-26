import type { DeviceAdapter } from '../adapters/types.js';

/**
 * The state that would save an app from a wipe may arrive while a flow reads, so no faster read may bring the wipe
 * nearer: docs/adr/0033. Methods are bound to the adapter itself; an absent member stays absent.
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
