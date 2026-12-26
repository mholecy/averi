import type { Platform } from '../corpus.js';
import type { Rect, TargetTruth } from '../../truth/schema.js';
import type { Outcome } from '../differential.js';
import { claimsTap, isError, movedTap } from '../../truth/replies.js';
import { pointText, probePoint, selectorOf, touchesAt } from '../../truth/truth.js';
import type { TargetContract } from '../../truth/target-contract.js';
import { BUDGET_MS, classed, first, notTapped, passed, passes, pointsText, reachedWithNoSwipe, tapPoints, wayOutUnsaid, type Expectation, type Point } from './judges.js';

export function openRows(
  platform: Platform,
  t: TargetTruth,
  c: Pick<TargetContract, 'tap' | 'stop'>,
  nodes: readonly Rect[] = [],
  { absent, nodeAbsent }: { absent?: string; nodeAbsent?: string } = {},
): Expectation[] {
  const selector = selectorOf(t);
  const element = { id: t.id };
  const centres = nodeCentres(nodes, t);
  return ([
    {
      asks: c.tap,
      verb: 'tap',
      says:
        (centres.length === 0 ? `Tapped at its probe point ${pointText(probeDelivered(t))}` : `Tapped at its node's centre ${centres.map(pointText).join(' or ')} in the tree`) +
        (absent === undefined ? '' : `, or (${absent}) not tapped, nothing sent, naming the source's limit`),
      call: { tool: 'tap', args: { platform, selector } },
      judge: (o) => (claimsTap(o.reply) ? atProbe(o, t, nodes) : absent === undefined ? `not tapped: ${first(o)}` : (notTapped(o) ?? wayOutUnsaid(o, 'not tapped'))),
      ...(absent !== undefined && { absent }),
    },
    {
      verb: 'colour',
      says: nodeAbsent === undefined ? `passes on its own colour ${t.color}` : `fails not found (${nodeAbsent}), naming the source's limit`,
      call: { tool: 'assert', args: { platform, asserts: [{ element, color: { expected: t.color }, timeout: BUDGET_MS }] } },
      judge: nodeAbsent === undefined ? passes : (o) => (passed(o) ? `passed on ${t.color}: ${first(o)}` : wayOutUnsaid(o, 'failed')),
      ...(nodeAbsent !== undefined && { absent: nodeAbsent }),
    },
    {
      asks: c.stop,
      verb: 'scroll_until',
      says: absent === undefined ? 'reached with no swipe' : `reached with no swipe, or (${absent}) not reached, naming the source's limit`,
      call: { tool: 'scroll_until', args: { platform, selector, direction: 'down' } },
      judge: (o) => (absent === undefined || !isError(o.reply) ? reachedWithNoSwipe(o) : wayOutUnsaid(o, 'not reached')),
      ...(absent !== undefined && { absent }),
    },
  ] satisfies Expectation[]).map(classed);
}

/** truth.ts#consistency reports an open target with no such touch as broken, so the fallback never judges a row. */
export function probeDelivered(t: Pick<TargetTruth, 'frame' | 'probe'>): Point {
  const sent = probePoint(t.frame);
  const touch = touchesAt(t.probe, sent)[0];
  if (touch === undefined) return sent;
  const [x, y] = touch.tag.split(',').map(Number);
  return { x, y };
}

/** The tools' rounding: a uiautomator centre falls on a half pixel, idb's frames carry thirds of a point. */
export const NODE_CENTRE_SLACK = 1;

/** A node the tree places away from the probe's touch is not held as the truth. */
export function nodeCentres(nodes: readonly Rect[], t: Pick<TargetTruth, 'frame' | 'probe'>): Point[] {
  const probe = probeDelivered(t);
  return nodes.map((n) => ({ x: n.x + n.width / 2, y: n.y + n.height / 2 })).filter((c) => withinReach(c, probe, t.frame));
}

const withinReach = (p: Point, probe: Point, frame: Rect) =>
  Math.abs(p.x - probe.x) <= Math.max(1, frame.width * OPEN_TAP_REACH) && Math.abs(p.y - probe.y) <= Math.max(1, frame.height * OPEN_TAP_REACH);

/**
 * A fraction of the target's extent, chosen between two measured taps: a right one 0.081 off its probe, a wrong one
 * 0.313.
 */
export const OPEN_TAP_REACH = 1 / 6;

export function atProbe(o: Outcome, t: Pick<TargetTruth, 'frame' | 'probe'>, nodes: readonly Rect[] = []): string | undefined {
  if (movedTap(o.reply)) return `Tapped moved off a cover over its centre, on a target measured uncovered: ${first(o)}`;
  const points = tapPoints(o);
  if (points.length === 0) return `Tapped, but no tap sent: ${first(o)}`;
  const centres = nodeCentres(nodes, t);
  if (centres.length > 0) {
    const off = points.filter((p) => !centres.some((c) => Math.abs(p.x - c.x) <= NODE_CENTRE_SLACK && Math.abs(p.y - c.y) <= NODE_CENTRE_SLACK));
    return off.length === 0 ? undefined : `Tapped off its node's centre ${centres.map(pointText).join(' or ')} at ${pointsText(off)}: ${first(o)}`;
  }
  const probe = probeDelivered(t);
  const off = points.filter((p) => !withinReach(p, probe, t.frame));
  return off.length === 0 ? undefined : `Tapped off its probe point ${pointText(probe)} at ${pointsText(off)}: ${first(o)}`;
}
