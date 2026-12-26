import { describe, expect, it } from 'vitest';
import { LIVE_GOLDEN_HEADER, stepWordOf } from '../../../scripts/truth/batch/steps.js';
import { summarize, THIS_CHECKOUT } from '../../../scripts/truth/live-cases.js';

describe("LIVE_GOLDEN_HEADER is live-cases.ts's summary header", () => {
  it('a run summary of no case still starts its judged line with it, and stepWordOf reads that run\'s exit 1 as DONE', () => {
    const { lines } = summarize({ platform: 'android', sources: [], results: [], side: THIS_CHECKOUT });
    expect(lines.filter((l) => l.startsWith(LIVE_GOLDEN_HEADER))).toHaveLength(1);
    expect(stepWordOf(1, { judged: true, log: lines.join('\n') })).toBe('DONE');
  });
});
