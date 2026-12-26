import { getEventListeners } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { asUnit, callCancelled, CallCancelledError, cancelledBy, throwIfCancelled, uncut } from '../../src/util/cancellation.js';
import { sleep } from '../../src/util/sleep.js';

const LONG_MS = 60_000;

afterEach(() => {
  vi.useRealTimers();
});

describe('a sleep leaves nothing behind', () => {
  it('no listener on the signal once it ran out', async () => {
    const { signal } = new AbortController();
    await cancelledBy(signal, async () => {
      for (let i = 0; i < 3; i++) await sleep(1);
    });
    expect(getEventListeners(signal, 'abort')).toEqual([]);
  });

  it('no timer once the call was cancelled', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const slept = cancelledBy(controller.signal, () => sleep(LONG_MS));
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await expect(slept).rejects.toBeInstanceOf(CallCancelledError);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a sleep in a cancelled call', () => {
  it('wakes at once and rejects', async () => {
    const controller = new AbortController();
    const slept = cancelledBy(controller.signal, () => sleep(LONG_MS));
    controller.abort();
    await expect(slept).rejects.toBeInstanceOf(CallCancelledError);
  });

  it('rejects when the call was cancelled before it', async () => {
    await expect(cancelledBy(AbortSignal.abort(), () => sleep(LONG_MS))).rejects.toBeInstanceOf(CallCancelledError);
  });

  it('runs out inside a unit, and outside any call', async () => {
    await expect(cancelledBy(AbortSignal.abort(), () => uncut(() => sleep(1)))).resolves.toBeUndefined();
    await expect(sleep(1)).resolves.toBeUndefined();
  });
});

describe('asUnit', () => {
  it('begins nothing once the call is cancelled', async () => {
    let begun = false;
    const refused = cancelledBy(AbortSignal.abort(), () => asUnit(async () => (begun = true)));
    await expect(refused).rejects.toBeInstanceOf(CallCancelledError);
    expect(begun).toBe(false);
  });

  it('begun, runs to its end with the units inside it, and the call still knows it is cancelled', async () => {
    const controller = new AbortController();
    const seen: string[] = [];
    await cancelledBy(controller.signal, async () => {
      await asUnit(async () => {
        controller.abort();
        await sleep(1);
        await asUnit(async () => seen.push('inner'));
        seen.push(`cancelled: ${callCancelled()}`);
      });
      expect(throwIfCancelled).toThrow(CallCancelledError);
    });
    expect(seen).toEqual(['inner', 'cancelled: true']);
  });
});

it('two calls that overlap keep a signal each', async () => {
  const controller = new AbortController();
  const other = cancelledBy(new AbortController().signal, async () => {
    await delay(5);
    await sleep(1);
    return callCancelled();
  });
  const cancelled = cancelledBy(controller.signal, () => sleep(LONG_MS));
  controller.abort();
  await expect(cancelled).rejects.toBeInstanceOf(CallCancelledError);
  expect(await other).toBe(false);
});
