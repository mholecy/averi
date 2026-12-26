import type { DeviceAdapter } from '../adapters/types.js';
import { withNoteLine } from '../util/note-line.js';

/** An adapter that fell back to idb says so on every reply that claims what it read. docs/adr/0046 */

export function claimed(adapters: readonly DeviceAdapter[], reply: string): string {
  return withNoteLine(reply, adapters.find((a) => a.fallback !== undefined)?.fallback?.note);
}

/** A failed run's error lists the taps and fills before the failure, which are claims too. */
export function claimedError(adapter: DeviceAdapter, e: unknown): unknown {
  const note = adapter.fallback?.note;
  if (note === undefined || !(e instanceof Error)) return e;
  return new Error(withNoteLine(e.message, note), { cause: e });
}
