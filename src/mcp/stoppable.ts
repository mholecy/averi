import type { DeviceAdapter } from '../adapters/types.js';
import { ADAPTER_SURFACE } from '../ui-tree/read-handoff.js';
import { asCommand, uncut } from '../util/cancellation.js';

/**
 * Each command is a unit: refused once the call is cancelled, never cut. A `reads` member may be synchronous, so it is
 * not refused, only kept whole. docs/adr/0052
 */
export function stoppable<A extends DeviceAdapter>(adapter: A): A {
  return new Proxy(adapter, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      const run = (args: unknown[]): unknown => value.apply(target, args);
      return ADAPTER_SURFACE[key as keyof DeviceAdapter] === 'reads'
        ? (...args: unknown[]) => uncut(() => run(args))
        : (...args: unknown[]) => asCommand(async () => run(args));
    },
  });
}
