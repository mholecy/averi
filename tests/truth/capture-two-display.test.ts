import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '../../scripts/truth/capture-two-display.js';

// scripts/truth/capture-two-display.ts#waitFor on fake time: its 15 s deadline is elapsed time, so a wall clock set
// under the capture (vi.setSystemTime moves the wall clock alone) neither ends the wait unread nor stretches it.

afterEach(() => {
  vi.useRealTimers();
});

const HOUR_MS = 3_600_000;

describe('capture-two-display waitFor: a 15 s deadline on the elapsed clock', () => {
  it('the wall clock stepped an hour forward after the first read: the wait goes on and takes the third read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    let reads = 0;
    const read = async () => {
      reads++;
      if (reads === 1) vi.setSystemTime(Date.now() + HOUR_MS);
      return reads === 3 ? 'display 2' : undefined;
    };
    const waited = waitFor('the overlay display', read);
    const settled = waited.then((v) => ({ v }), (e: unknown) => ({ e }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await settled).toEqual({ v: 'display 2' });
    expect(reads).toBe(3);
  });

  it('the wall clock stepped an hour back after the first read: the wait still ends at 15 s, not an hour later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    let reads = 0;
    const read = async () => {
      reads++;
      if (reads === 1) vi.setSystemTime(Date.now() - HOUR_MS);
      return undefined;
    };
    let outcome: string | undefined;
    void waitFor('one display again', read).catch((e: unknown) => void (outcome = (e as Error).message));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(outcome).toBe('timed out (15000 ms) waiting for one display again');
  });
});
