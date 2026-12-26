import type { Platform, SourceKind } from '../corpus.js';
import type { CellTruth, TargetTruth } from '../../truth/schema.js';
import { classed, type Expectation } from './judges.js';
import { isOverlap, parseGeometry } from '../../truth/truth.js';
import { askedUnlistedBy, isBand, unlistedBy, type TargetContract } from '../../truth/target-contract.js';
import { bandColour, byIdentifier, colourFails, fullyRow, overlapColour, stopRow, tapRow } from './rows.js';

export function barRows(platform: Platform, t: TargetTruth, cell: CellTruth, source: SourceKind, c: TargetContract): Expectation[] {
  const g = c.geometry;
  if (g === undefined) return [];
  const absent = askedUnlistedBy(t, source);
  const { kind, name } = parseGeometry(g);
  const fully = c.fully === undefined ? [] : [fullyRow(platform, t, cell, c.fully)];
  if (isBand(g)) {
    return [tapRow(platform, t, c, 'R-band', { absent }), bandColour(platform, t, cell), stopRow(platform, t, cell, 'R-band', c.stop, { absent }), ...fully].map(classed);
  }
  if (kind === 'under-chrome') {
    const chrome = name;
    // Compose lists a node that a later clickable sibling covers by its uncovered part only, so the identifier's node
    // may read whole where the string is not listed.
    const byId = t.text !== undefined && unlistedBy(t, source) === undefined ? [{ ...stopRow(platform, byIdentifier(t), cell, `R-under-chrome (${chrome}), asked by its identifier`, c.stop), target: `${t.tag}.id` }] : [];
    return [tapRow(platform, t, c, 'R-under-chrome', { absent }), colourFails(platform, t, `R-under-chrome: ${chrome} over it`), stopRow(platform, t, cell, `R-under-chrome (${chrome})`, c.stop, { absent }), ...byId].map(classed);
  }
  if (isOverlap(g)) {
    return [tapRow(platform, t, c, 'R-overlap', { absent }), overlapColour(platform, t, cell), stopRow(platform, t, cell, `R-overlap (${g})`, c.stop, { absent }), ...fully].map(classed);
  }
  return [];
}
