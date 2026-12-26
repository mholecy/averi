import type { Platform, SourceKind } from '../corpus.js';
import type { AbsentTarget, CellTruth, TargetTruth } from '../../truth/schema.js';
import { directionOf, elementOf, nodeFramesIn, scrollAxisToldIn, scrollerListedIn } from '../../truth/truth.js';
import { classed, type Expectation } from './judges.js';
import { ABSENT_STOPS, askedUnlistedBy, unlistedBy, type TargetContract } from '../../truth/target-contract.js';
import { absentFullyRow, colourFails, directionRow, fullyRow, stopRow, strokeRow, tapRow, unfitRow, unfitSide } from './rows.js';

export function edgeRows(platform: Platform, t: TargetTruth, cell: CellTruth, source: SourceKind, c: TargetContract, tree?: string): Expectation[] {
  const absent = askedUnlistedBy(t, source);
  const nodeAbsent = unlistedBy(t, source);
  const namedSuffices = absent !== undefined && ownScrollerListed(t, cell, source, tree);
  const stroke = (row: string) => strokeRow(platform, t, cell, row, c.stop, directionOf(t, cell), { absent, ...(namedSuffices && { namedSuffices }) });
  const unfit = c.fully === undefined ? undefined : toldUnfitSide(t, cell, source, tree);
  const fully = c.fully === undefined ? [] : [unfit === undefined ? fullyRow(platform, t, cell, c.fully) : unfitRow(platform, t, c.fully, unfit)];
  switch (c.geometry) {
    case 'off-screen':
      return [
        tapRow(platform, t, c, 'R-off', { absent }),
        colourFails(platform, t, 'R-off: nothing of it is on the screen', { absent: nodeAbsent }),
        stroke('R-off'),
        directionRow(platform, t, cell),
      ].map(classed);
    case 'outside-scroll-view':
      return [
        tapRow(platform, t, c, 'R-outside-sv', { absent }),
        colourFails(platform, t, 'R-outside-sv: fails closed, never measuring the background', { expected: t.seen, absent: nodeAbsent }),
        stroke('R-outside-sv'),
        directionRow(platform, t, cell),
      ].map(classed);
    case 'sliver':
      return [tapRow(platform, t, c, 'R-sliver'), stopRow(platform, t, cell, 'R-sliver', c.stop), ...fully].map(classed);
    case 'partly-centre-in':
    case 'centre-out':
      return [tapRow(platform, t, c, 'R-land'), ...fully].map(classed);
    default:
      return [];
  }
}

function toldUnfitSide(t: TargetTruth, cell: CellTruth, source: SourceKind, tree: string | undefined) {
  if (tree === undefined) return undefined;
  return unfitSide(t, cell, { told: (clip) => scrollAxisToldIn(tree, source, clip), listed: nodeFramesIn(tree, source, elementOf(t)) });
}

function ownScrollerListed(t: Pick<TargetTruth, 'scrollView'>, cell: CellTruth, source: SourceKind, tree: string | undefined): boolean {
  const clip = t.scrollView === undefined ? undefined : cell.scrollViews?.[t.scrollView];
  return tree !== undefined && clip !== undefined && scrollerListedIn(tree, source, clip);
}

export function absentRows(platform: Platform, a: AbsentTarget, cell: CellTruth, source: SourceKind, tree?: string): Expectation[] {
  if (a.toward === undefined) return [];
  const opts = { absent: askedUnlistedBy(a, source), scrollerListed: ownScrollerListed(a, cell, source, tree) };
  return [strokeRow(platform, a, cell, 'R-absent', ABSENT_STOPS.stop, a.toward, opts), absentFullyRow(platform, a, cell, 'R-absent', ABSENT_STOPS.fully, a.toward, opts)].map(classed);
}
