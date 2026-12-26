import type { Platform } from '../corpus.js';
import type { TargetTruth } from '../../truth/schema.js';
import type { TapAsk } from '../../truth/target-contract.js';
import { BUDGET_MS, classed, notTapped, passed, type Expectation } from './judges.js';

/**
 * No remedy is asked: what the reply should advise depends on the cover, and the truth says only that the target lies
 * under it.
 */
export function coveredRows(platform: Platform, t: TargetTruth, ask: TapAsk): Expectation[] {
  const selector = `id:"${t.id}"`;
  const element = { id: t.id };
  return ([
    {
      asks: ask,
      verb: 'tap',
      says: 'refused, nothing tapped',
      call: { tool: 'tap', args: { platform, selector } },
      judge: (o) => notTapped(o),
    },
    {
      verb: 'colour',
      says: `fails, even asked for the colour the screen shows there (${t.seen}): the cover's, not the target's`,
      call: { tool: 'assert', args: { platform, asserts: [{ element, color: { expected: t.seen }, timeout: BUDGET_MS }] } },
      judge: (o) => (passed(o) ? `passed on ${t.seen}: it measured the cover over the target as the target` : undefined),
    },
  ] satisfies Expectation[]).map(classed);
}
