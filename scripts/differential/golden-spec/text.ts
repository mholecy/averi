import type { Platform, SourceKind } from '../corpus.js';
import type { Call, Outcome } from '../differential.js';
import type { CellTruth, Geometry, TargetTruth } from '../../truth/schema.js';
import { navigationBandTakes, parseGeometry, type AssertElement } from '../../truth/truth.js';
import { failedClosedUnchecked, readingOf, readSomething } from '../../truth/replies.js';
import { askedUnlistedBy, bandNamed } from '../../truth/target-contract.js';
import { BUDGET_MS, classed, first, passed, passes, said, type Expectation } from './judges.js';

/** Asked by the string: a text's identifier may sit on a node the tree folds into its control. */

/**
 * A fail is classed by its reading, so a known one is pinned to it: another reading, or an empty one, fails the
 * ratchet.
 */
export const ocrPasses = (o: Outcome): string | undefined => {
  if (passed(o)) return undefined;
  const read = readingOf(o.reply);
  return read === undefined ? `failed: ${first(o)}` : `read ${JSON.stringify(read)}, not the string: ${first(o)}`;
};

export const measuredText = (o: Outcome) => passed(o) || readSomething(o.reply);

const ocrCall = (platform: Platform, element: AssertElement, text: string): Call => ({ tool: 'assert', args: { platform, asserts: [{ element, ocr: { text }, timeout: BUDGET_MS }] } });

export function ocrFailsClosed(platform: Platform, element: AssertElement, text: string, over: string): Expectation {
  return {
    verb: 'ocr',
    says: `fails closed (${over}): never a reading of what is drawn over it`,
    call: ocrCall(platform, element, text),
    judge: (o) => (passed(o) ? said(o, 'passed on what is drawn over it') : measuredText(o) ? said(o, 'measured the layer over the target as the target') : undefined),
  };
}

export function textRows(platform: Platform, t: TargetTruth, judged: Geometry | undefined, cell: CellTruth | undefined, source?: SourceKind): Expectation[] {
  const text = t.text;
  if (text === undefined) return [];
  const unseen = source === undefined ? undefined : askedUnlistedBy(t, source);
  const covered = (e: Expectation): Expectation => classed(unseen === undefined ? e : { ...e, absent: unseen });
  const g = judged ?? 'whole';
  if (g === 'whole') {
    if (!t.reached) return [];
    return [
      {
        verb: 'text',
        says: `passes: the tree reads ${JSON.stringify(text)}`,
        call: { tool: 'assert', args: { platform, asserts: [{ element: { text }, text, timeout: BUDGET_MS }] } },
        judge: passes,
      } satisfies Expectation,
      {
        verb: 'ocr',
        says: `passes: the screenshot shows ${JSON.stringify(text)} (read exactly, or equal under the recognizer's fold)`,
        call: ocrCall(platform, { text }, text),
        judge: ocrPasses,
      } satisfies Expectation,
    ].map(classed);
  }
  const { kind, name } = parseGeometry(g);
  if (g === 'status-band') return [covered(ocrFailsClosed(platform, { text }, text, 'the status band over it'))];
  if (kind === 'under-chrome') return [covered(ocrFailsClosed(platform, { text }, text, `${name} over it`))];
  if (bandNamed(g) === 'nav') {
    const takes = navigationBandTakes(platform, 'nav-band', cell?.navigation);
    if (takes === 'bar') return [covered(ocrFailsClosed(platform, { text }, text, 'the navigation bar over it'))];
    if (takes === 'app') {
      return [
        classed({
          verb: 'ocr',
          says: `the navigation band under ${cell?.navigation} navigation (the app's, the handle over it): passes, or fails closed — never a FAIL on a reading`,
          call: ocrCall(platform, { text }, text),
          judge: (o) => (passed(o) || failedClosedUnchecked(o.reply) ? undefined : readSomething(o.reply) ? said(o, 'read what the band leaves of it as its text') : `neither passed nor failed closed: ${first(o)}`),
        }),
      ];
    }
  }
  return [];
}
