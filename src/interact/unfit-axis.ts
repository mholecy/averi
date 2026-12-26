import type { ScrollAxis, Stroke, UiNode } from '../adapters/types.js';
import { axisOfEdge, containsPoint, flushEdges } from '../ui-tree/geometry.js';
import type { StandingFacts } from '../ui-tree/standing.js';
import type { CardMove } from './motion-ledger.js';
import { axisOf, type Direction } from './swipe.js';

export interface CallMotion {
  readonly direction: Direction;
  readonly moves: readonly CardMove[];
}

export type AxisEvidence = Pick<StandingFacts, 'clipped' | 'unknownPast' | 'drawn'> &
  CallMotion & {
    readonly along: ScrollAxis;
    readonly roomGiver: UiNode;
    readonly nearest: UiNode | undefined;
  };

/**
 * For a scroll view whose axis the tree does not tell (a Compose LazyRow). Without a measured stroke, a row cut at an
 * untold column's side would read, under a sideways call, as too wide for a column that never scrolls sideways.
 * docs/adr/0021
 */
export function inferredAlong(e: AxisEvidence): boolean {
  const { along, roomGiver, drawn } = e;
  if (drawn === undefined) return false;
  const nearest = e.nearest === roomGiver;
  const directed = axisOf(e.direction) === along;
  const own = flushEdges(drawn, roomGiver.rect, along);
  const cutAtOwn = e.clipped.some((edge) => own.includes(edge)) && !(e.unknownPast ?? []).some((edge) => axisOfEdge(edge) === along);
  const over = (s: Stroke): boolean => containsPoint(roomGiver.rect, s.from) && containsPoint(roomGiver.rect, s.to);
  const measured = e.moves.some((m) => m.along === along && over(m.drawn));
  return nearest && directed && cutAtOwn && measured;
}
