import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import type { Trial } from '../../scripts/perf/a41.js';
import { replaySettles, type ReplayClock } from '../../scripts/perf/a41-settle.js';

// No-yield sleep, as tests/interact/settle-trace.test.ts (T5) mocks it: a sleep only moves the faked clock.
vi.mock('../../src/util/sleep.js', () => ({
  sleep: async (ms: number): Promise<void> => {
    vi.advanceTimersByTime(ms);
  },
}));

// a41-settle.ts#replaySettles is T5's replay as a module (A41b's WDA cadence is judged by it): held here to T5's own
// pins on the same d35 fixture, at the same cadences — the same settles and the same wrong one — so the module's
// replay is T5's, not a re-implementation of the settle. Only the clocks are faked (tests/helpers/virtual-time.ts);
// resolveSettled runs unmodified.

const FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/d35-b11-settle.json', import.meta.url), 'utf8')) as { trials: Trial[] };

/**
 * The replay's trace time on the faked elapsed clock, in whole milliseconds as a41-settle.ts#installReplayClock keeps
 * it: a set forward (a recorded read's length) advances the clock, so pollTree times the read; a set back (the next
 * trial's first read) only moves the trace's origin, as the elapsed clock never goes back.
 */
function viClock(): ReplayClock {
  let origin = 0; // trace time − performance.now()
  const now = (): number => performance.now() + origin;
  return {
    now,
    set: (ms) => {
      const ahead = Math.trunc(ms) - now();
      if (ahead > 0) vi.advanceTimersByTime(ahead);
      else origin += ahead;
    },
  };
}

async function replay(pollMs: number, trials: readonly Trial[] = FIXTURE.trials) {
  useVirtualTime();
  try {
    return await replaySettles(trials, { pollMs }, viClock());
  } finally {
    vi.useRealTimers();
  }
}

describe('replaySettles: a settle of a static id, and one with too little window after it, are counted apart', () => {
  it('a static id settles on its second read; a moving one late, censored when under 500 ms of reads follow', async () => {
    // Reads every 400 ms for 2.4 s; `s` never moves, `m` moves until read 3 and then holds.
    const reads: [number, number][] = [0, 1, 2, 3, 4, 5].map((i) => [i * 400 + 1, i * 400 + 31]);
    const t: Trial = { motion: 'M', cell: 'x', trial: 0, trigger: [0, 1], appMoved: null, reads, rects: { 'lab.x.s': '+.....', 'lab.x.m': '++++..' } };
    // s settles at read 1 (2000 ms of reads after: not censored); m at read 4 (400 ms after: censored).
    expect(await replay(300, [t])).toEqual({ pollMs: 300, settles: { M: 2 }, wrong: [], moving: 1, censored: 1, judged: 0, wrongJudged: 0 });
  });
  it('a wrong settle with under 500 ms of reads after it is wrong, but not judged', async () => {
    // m holds for reads 0–1 (settled at 1, 400 ms of reads after it: censored), then moves at read 3.
    const reads: [number, number][] = [[0, 30], [300, 330], [600, 630], [700, 730]];
    const t: Trial = { motion: 'M', cell: 'x', trial: 0, trigger: [0, 0], appMoved: null, reads, rects: { 'lab.x.m': '+..+' } };
    expect(await replay(300, [t])).toEqual({ pollMs: 300, settles: { M: 1 }, wrong: ['M#0 lab.x.m @1'], moving: 1, censored: 1, judged: 0, wrongJudged: 0 });
  });
});

describe('replaySettles on the d35 fixture: T5\'s pins', () => {
  it('at 300: 0 wrong settles in 160 (M1a 0, M1b 100, M2 60)', async () => {
    expect(await replay(300)).toEqual({ pollMs: 300, settles: { M1a: 0, M1b: 100, M2: 60 }, wrong: [], moving: 80, censored: 12, judged: 68, wrongJudged: 0 });
  });

  it('at 100: the carousel settles wrong once, in its late deceleration (M2#14, C)', async () => {
    expect(await replay(100)).toEqual({ pollMs: 100, settles: { M1a: 245, M1b: 100, M2: 60 }, wrong: ['M2#14 lab.carousel-in-list.C @20'], moving: 325, censored: 245, judged: 80, wrongJudged: 1 });
  });

  it('a trial whose window ends before any settle counts none, and a motion with no trial is not listed', async () => {
    const t: Trial = { motion: 'M9', cell: 'x', trial: 0, trigger: [0, 1], appMoved: null, reads: [[1, 2]], rects: { 'lab.x.A': '+' } };
    expect(await replay(300, [t])).toEqual({ pollMs: 300, settles: { M9: 0 }, wrong: [], moving: 0, censored: 0, judged: 0, wrongJudged: 0 });
  });
});
