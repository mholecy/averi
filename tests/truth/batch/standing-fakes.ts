import type { ChooserPremise } from '../../../scripts/truth/chooser-premise.js';
import { D68_SPREAD, UNAIMABLE_LEGS } from '../../../scripts/truth/live-carousel.js';
import { summarize, THIS_CHECKOUT, type Case, type Result as LiveResult } from '../../../scripts/truth/live-cases.js';
import type { Source } from '../../../scripts/truth/live-forms.js';
import type { LiveVerdict } from '../../../scripts/truth/live-visibility.js';

// Imports live-cases.ts, so the run-level tests of the lab group stay off it: every mutant would pay for that load
// (docs/adr/0038).

export const liveResult = (id: string, source: Source, verdict: LiveVerdict = { outcome: 'ok', why: 'fine' }, group: Case['group'] = 'forms'): LiveResult => ({
  source,
  c: { id, group, cell: 'form-basic', says: 'says', calls: [], judge: () => verdict },
  verdict,
  replies: [],
});

export const hedgedLegs = (source: Source): LiveResult[] =>
  UNAIMABLE_LEGS.map((id) => liveResult(id, source, { outcome: 'ok', why: 'hedged', accepted: { id: D68_SPREAD.id, residual: D68_SPREAD.residual } }, 'carousel'));

export const liveSummary = (platform: 'android' | 'ios', results: readonly LiveResult[], o: { rejudgedFrom?: string; premise?: ChooserPremise } = {}) =>
  summarize({ platform, sources: [...new Set(results.map((r) => r.source))], results, side: THIS_CHECKOUT, ...o });
