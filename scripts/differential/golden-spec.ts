import type { Platform, SourceKind } from './corpus.js';
import type { AbsentTarget, CellTruth, TargetTruth } from '../truth/schema.js';
import { elementOf, listedIn, nodeFramesIn } from '../truth/truth.js';
import { askedUnlistedBy, contractOf, unlistedBy } from '../truth/target-contract.js';
import { barRows } from './golden-spec/bars.js';
import { openRows } from './golden-spec/base.js';
import { absentRows, edgeRows } from './golden-spec/edges.js';
import { dismissRows, ownPartsRows } from './golden-spec/false-covers.js';
import { formRows, type FormExpectation } from './golden-spec/forms.js';
import { coveredRows } from './golden-spec/covered.js';
import { presentedOverRows } from './golden-spec/presented.js';
import { textRows } from './golden-spec/text.js';
import type { Expectation } from './golden-spec/judges.js';

/** docs/adr/0020. Outcomes are judged as classes (tapped, refused, the remedy named), never as wording. */

export * from './golden-spec/judges.js';
export { pairingOf, type FormExpectation, type PairingRule } from './golden-spec/forms.js';
export { dismissalOf, dismissRows, ownPartsRows } from './golden-spec/false-covers.js';
export * from './golden-spec/rows.js';
export * from './golden-spec/leak.js';

export function expectations(platform: Platform, t: TargetTruth, cell: CellTruth | undefined, source: SourceKind, tree?: string): Expectation[] {
  if (cell === undefined && t.declared === 'open' && t.geometry !== undefined && t.geometry !== 'whole') return [];
  const c = contractOf(platform, t, cell);
  if (t.declared === 'presented-over') return c.tap === undefined ? [] : presentedOverRows(platform, t, c.tap, source, unlistedIn(tree, source)(t.id));
  if (t.declared === 'covered') return c.tap === undefined ? [] : coveredRows(platform, t, c.tap);
  const nodes = tree === undefined ? [] : nodeFramesIn(tree, source, elementOf(t));
  const text = (rows: Expectation[]) => (t.text === undefined || rows.length === 0 ? rows : [...rows, ...textRows(platform, t, c.geometry, cell, source)]);
  const g = c.geometry;
  // A text or label target is drawn on its own control: its colour is not asked.
  if (g === undefined || g === 'whole') return c.tap === undefined ? [] : t.text !== undefined ? text(ownPartsRows(platform, t, c, nodes)) : t.label !== undefined ? ownPartsRows(platform, t, c, nodes) : openRows(platform, t, c, nodes, { absent: askedUnlistedBy(t, source), nodeAbsent: unlistedBy(t, source) });
  return cell === undefined ? [] : text([...edgeRows(platform, t, cell, source, c, tree), ...barRows(platform, t, cell, source, c)]);
}

export function absentExpectations(platform: Platform, a: AbsentTarget, cell: CellTruth, source: SourceKind, tree?: string): Expectation[] {
  return absentRows(platform, a, cell, source, tree);
}

export function formExpectations(platform: Platform, truth: CellTruth, source: SourceKind, tree?: string): FormExpectation[] {
  const dismiss = dismissRows(platform, truth, source);
  return [...formRows(platform, truth, unlistedIn(tree, source)).filter((e) => !(e.verb === 'tap' && dismiss.replaces.has(e.target))), ...dismiss.rows];
}

export const unlistedIn =
  (tree: string | undefined, source: SourceKind) =>
  (id: string): string | undefined =>
    tree === undefined || listedIn(tree, source, id) ? undefined : `the replayed ${source} tree lists no node ${id}`;
