import { vi } from 'vitest';

/**
 * `performance` starts at 0 and `Date` at the epoch's milliseconds, so code that mixes the clocks is out by decades and
 * fails. `setTimeout` stays real: the sleep recorder's yield would hang on a fake one.
 */
export function useVirtualTime(): void {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
}
