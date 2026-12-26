import { AsyncLocalStorage } from 'node:async_hooks';

interface Call {
  readonly signal: AbortSignal;
  readonly inUnit: boolean;
}

/** One store per MCP call, so an overlapping call is untouched. docs/adr/0052 */
const current = new AsyncLocalStorage<Call>();

export class CallCancelledError extends Error {
  constructor() {
    super('the call was cancelled: nothing more was sent to the device');
    this.name = 'CallCancelledError';
  }
}

export const cancelledBy = <T>(signal: AbortSignal, fn: () => T): T => current.run({ signal, inUnit: false }, fn);

/** True inside a unit too, which finishes all the same. */
export const callCancelled = (): boolean => current.getStore()?.signal.aborted === true;

export function throwIfCancelled(): void {
  if (callCancelled()) throw new CallCancelledError();
}

/** The signal that may cut a wait short: none inside a unit. */
export function waitSignal(): AbortSignal | undefined {
  const call = current.getStore();
  return call === undefined || call.inUnit ? undefined : call.signal;
}

export function uncut<T>(fn: () => T): T {
  const call = current.getStore();
  return call === undefined || call.inUnit ? fn() : current.run({ ...call, inUnit: true }, fn);
}

/** Refused once the call is cancelled; begun, it runs to its end. A unit within a unit is always begun. */
export async function asUnit<T>(fn: () => Promise<T>): Promise<T> {
  if (waitSignal()?.aborted === true) throw new CallCancelledError();
  return uncut(fn);
}
