import { AsyncLocalStorage } from 'node:async_hooks';

type Unit = 'command' | 'wider';

interface Call {
  readonly signal: AbortSignal;
  readonly unit?: Unit;
}

/** One store per MCP call, so an overlapping call is untouched. docs/adr/0052 */
const current = new AsyncLocalStorage<Call>();

export class CallCancelledError extends Error {
  constructor() {
    super('the call was cancelled: nothing more was sent to the device');
    this.name = 'CallCancelledError';
  }
}

export const cancelledBy = <T>(signal: AbortSignal, fn: () => T): T => current.run({ signal }, fn);

/** True inside a unit too, which finishes all the same. */
export const callCancelled = (): boolean => current.getStore()?.signal.aborted === true;

/** For a command that waited before it did anything. Inside a wider unit it goes on: that unit has begun. */
export function throwIfCancelled(): void {
  if (callCancelled() && current.getStore()?.unit !== 'wider') throw new CallCancelledError();
}

/** The signal that may cut a wait short: none inside a unit. */
export function waitSignal(): AbortSignal | undefined {
  const call = current.getStore();
  return call?.unit === undefined ? call?.signal : undefined;
}

const runAs = <T>(unit: Unit, fn: () => T): T => {
  const call = current.getStore();
  return call === undefined || call.unit === 'wider' ? fn() : current.run({ ...call, unit }, fn);
};

export const uncut = <T>(fn: () => T): T => runAs('command', fn);

/** Refused once the call is cancelled; begun, it runs to its end. A unit within a unit is always begun. */
async function begun<T>(unit: Unit, fn: () => Promise<T>): Promise<T> {
  if (waitSignal()?.aborted === true) throw new CallCancelledError();
  return runAs(unit, fn);
}

export const asCommand = <T>(fn: () => Promise<T>): Promise<T> => begun('command', fn);

/** Several commands that must not be left half done. */
export const asUnit = <T>(fn: () => Promise<T>): Promise<T> => begun('wider', fn);
