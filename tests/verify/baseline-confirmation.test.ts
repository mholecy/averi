import { describe, expect, it, vi } from 'vitest';
import type { DeviceAdapter } from '../../src/adapters/types.js';
import { captureBaselineFrame, captureFrame } from '../../src/verify/capture.js';

/**
 * docs/bugs/2026-10-06-whole-screen-stability-aliases-a-blinking-caret.md
 * The sleep mock yields no macrotask, unlike tests/helpers/sleep-recorder.ts: a sweep is thousands of runs, and nothing
 * here reacts on a timer.
 */
const clock = vi.hoisted(() => ({ now: 0, jitter: (): number => 1 }));
vi.mock('../../src/util/sleep.js', () => ({
  sleep: async (ms: number) => {
    clock.now += ms * clock.jitter();
  },
}));

/** Park–Miller minimal standard generator. */
function seededJitter(spread: number, seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return 1 + spread * (2 * (state / 2147483647) - 1);
  };
}

const ON = Buffer.from('caret:on');
const OFF = Buffer.from('caret:off');

interface Blink {
  periodMs: number;
  /** Share of the period the caret is drawn, 0–1. */
  duty: number;
  phaseMs: number;
  captureMs: number;
}

function blinkingDevice(b: Blink): Pick<DeviceAdapter, 'screenshot' | 'uiTree' | 'viewport'> {
  clock.now = b.phaseMs;
  const on = (t: number): boolean => (((t % b.periodMs) + b.periodMs) % b.periodMs) / b.periodMs < b.duty;
  return {
    screenshot: async () => {
      const shot = on(clock.now) ? ON : OFF;
      clock.now += b.captureMs * clock.jitter();
      return shot;
    },
    uiTree: async () => {
      throw new Error('the png-only arm reads no tree');
    },
    viewport: async () => {
      throw new Error('the png-only arm reads no viewport');
    },
  };
}

const PERIODS_MS = Array.from({ length: 33 }, (_, i) => 400 + i * 50);
const CAPTURE_MS = [150, 400, 650, 800];
const PHASES = 20;
const isMeasuredBand = (periodMs: number, captureMs: number): boolean =>
  periodMs >= 900 && periodMs <= 1100 && (captureMs === 650 || captureMs === 150);

interface Rates {
  refused: number;
  refusedInBand: number;
}

async function sweep(duty: number, creates: (device: ReturnType<typeof blinkingDevice>) => Promise<boolean>): Promise<Rates> {
  let n = 0;
  let refused = 0;
  let inBand = 0;
  let refusedInBand = 0;
  for (const periodMs of PERIODS_MS) {
    for (const captureMs of CAPTURE_MS) {
      for (let k = 0; k < PHASES; k++) {
        const created = await creates(blinkingDevice({ periodMs, duty, phaseMs: (k / PHASES) * periodMs, captureMs }));
        n += 1;
        if (!created) refused += 1;
        if (isMeasuredBand(periodMs, captureMs)) {
          inBand += 1;
          if (!created) refusedInBand += 1;
        }
      }
    }
  }
  return { refused: refused / n, refusedInBand: refusedInBand / inBand };
}

const confirmedRule = async (device: ReturnType<typeof blinkingDevice>): Promise<boolean> => {
  const frame = await captureBaselineFrame(device);
  return frame.stability === 'settled' && frame.confirmed === true;
};

const pairRule = async (device: ReturnType<typeof blinkingDevice>): Promise<boolean> =>
  (await captureFrame(device)).stability === 'settled';

const pct = (r: number): string => `${(r * 100).toFixed(1)}%`;

describe('captureBaselineFrame — a periodic blink cannot alias the confirmation window (2026-10-06)', () => {
  it('the old two-capture rule fails the criterion: it creates from most caret screens, the measured band included', async () => {
    const rates = await sweep(0.5, pairRule);
    expect(pct(rates.refused)).toBe('14.3%');
    expect(pct(rates.refusedInBand)).toBe('24.0%');
    expect(rates.refused).toBeLessThan(0.99);
    expect(rates.refusedInBand).toBeLessThan(1);
  });

  it('the confirmation window refuses creation for ≥99% of the grid at 50% duty, and for every point of the measured band', async () => {
    const rates = await sweep(0.5, confirmedRule);
    expect(rates.refused).toBeGreaterThanOrEqual(0.99);
    expect(rates.refusedInBand).toBe(1);
    expect(pct(rates.refused)).toBe('99.8%');
  });

  /** Recorded, not a criterion: pinned so a schedule change that worsens them is seen. */
  it('at 30% and 70% duty: refusal rates recorded, not the criterion', async () => {
    const thirty = await sweep(0.3, confirmedRule);
    const seventy = await sweep(0.7, confirmedRule);
    expect(pct(thirty.refused)).toBe('86.9%');
    expect(pct(seventy.refused)).toBe('86.9%');
  });

  /** The exact figures are this seed's. */
  it('with ±25% jitter on every capture and every sleep: recorded, below the idealised figure', async () => {
    clock.jitter = seededJitter(0.25, 20261006);
    try {
      const rates = await sweep(0.5, confirmedRule);
      expect(rates.refused).toBeGreaterThanOrEqual(0.98);
      expect(rates.refusedInBand).toBeGreaterThanOrEqual(0.98);
      expect([pct(rates.refused), pct(rates.refusedInBand)]).toEqual(['98.1%', '99.5%']);
    } finally {
      clock.jitter = () => 1;
    }
  });

  it('a still screen is created, whatever the capture time — the window refuses change, not slowness', async () => {
    for (const captureMs of CAPTURE_MS) {
      const frame = await captureBaselineFrame(blinkingDevice({ periodMs: 1e9, duty: 1, phaseMs: 0, captureMs }));
      expect(frame).toMatchObject({ stability: 'settled', confirmed: true, captures: 6 });
    }
  });
});
