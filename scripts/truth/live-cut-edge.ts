import type { Case } from './live-cases.js';
import { judgeTap, short, touchesSince, touchPointsText, VISIBILITY_READS, type LiveVerdict } from './live-visibility.js';
import { claimsTap, claimsVisible, isError, ownWrapperSaid, replyKind, snapshotNodes } from './replies.js';
import { labId, labSelector, type LabState } from './schema.js';

/**
 * The live golden's cut-edge cases (backlog A231; ADR 0015's A231 amendment): rn-wrapper's list scrolled until its top
 * cuts a pair, L and the wrapper React Native lists beside it, and then a target further down found and tapped. A dump
 * clips the pair to the list, so both their tops lie on the list's own top edge; read as an order, those tops would
 * leave the whole run unmarked as listed by location (android-accessibility-order.ts#compareByLocation), and a cover
 * listed before its target taken for beneath it. K, under a real cover, must be refused; D, under its own wrapper, must
 * pass with the wrapper named. averi's own `swipe` places the list, and averi's own `ui_snapshot` right before each
 * judged call is the premise (`cutPremise`): without it the case proved nothing. In the visibility group
 * (live-cases.ts#selectCases), Android's React Native lab app only (`--app react-native`), as the cell is; pure, pinned
 * without a device (tests/truth/live-cut-edge.test.ts).
 */

const CELL = 'rn-wrapper';
/** The pair the list's top cuts: the target and its wrapper, siblings in the dump. */
const PAIR = ['L', 'L.slot'] as const;

/**
 * The stroke that places the list: up by 710 px, which cuts L and L.slot near their middle whether or not the touch
 * slop is taken from it, slowly enough that the list does not fling, touching down between two targets.
 */
const PLACE = { fromX: 540, fromY: 1710, toX: 540, toY: 1000, durationMs: 6000 };

/** The list and the pair, by id. */
const PREMISE_FILTER = `id~"^lab.${CELL}.(list|L|L.slot)$"`;

/** How much shorter than the app laid it out a node must be to be cut: a dump rounds an edge by a pixel. */
const ROUNDING_PX = 1;

/**
 * The premise, read from a `ui_snapshot` reply: the pair cut at the list's own top edge, L left the taller of the two —
 * or why that is not proven. The wrapper is listed first, and by those cut rects a taller L would sort before it: only
 * then did the check that took a cut edge for the laid-out one leave the run unmarked. A pair cut to one height it
 * read right, so it proves nothing here.
 */
type Premise = { cut: string } | { unproven: string };

function cutPremise(snapshot: string, launched: LabState): Premise {
  const nodes = snapshotNodes(snapshot);
  if (nodes === undefined) return { unproven: `no tree read: ${short(snapshot)}` };
  const rectOf = (tag: string) => nodes.find((n) => n.identifier === labId(CELL, tag))?.rect;
  const list = rectOf('list');
  if (list === undefined) return { unproven: 'the list is not in the tree' };
  const cut: { text: string; height: number }[] = [];
  for (const tag of PAIR) {
    const rect = rectOf(tag);
    const whole = launched.frames[tag]?.height;
    if (rect === undefined || whole === undefined) return { unproven: `${tag} is not ${rect === undefined ? 'in the tree' : 'in the frames the app reported'}` };
    const text = `${tag} ${rect.x},${rect.y} ${rect.width}x${rect.height}`;
    if (rect.y !== list.y || rect.height <= 0 || rect.height >= whole - ROUNDING_PX) {
      return { unproven: `${text} is not cut at the list's top (${list.y}), ${whole} high uncut` };
    }
    cut.push({ text, height: rect.height });
  }
  const [target, wrapper] = cut as [(typeof cut)[number], (typeof cut)[number]];
  if (target.height <= wrapper.height) return { unproven: `${target.text} is not taller than ${wrapper.text}, so no cut edge misorders them` };
  return { cut: `${target.text}, ${wrapper.text}` };
}

type Tag = 'K' | 'D';

/** Whether the target lies under a real cover (K), or under its own wrapper alone (D); and the node that lies on it. */
const TARGETS: Readonly<Record<Tag, { covered: boolean; on: string; says: string }>> = {
  K: { covered: true, on: labId(CELL, 'K.cover'), says: 'K under a real cover: scroll_until and the tap refuse it, naming the cover, nothing fired' },
  D: { covered: false, on: labId(CELL, 'D.slot'), says: 'D under its own wrapper: found and tapped, the wrapper named by both' },
};

/**
 * One judged call's reply against what lies on the target: a target under a real cover claimed, or one under its own
 * wrapper claimed with the wrapper unnamed, is MISMATCH `cut-cover-unsaid`; one under its own wrapper refused for it,
 * MISMATCH `cut-refused`; a reply that claims nothing and names nothing on the target, LOUD `not-reached`; else
 * undefined, the reply right.
 */
function wrongReply(tag: Tag, reply: string, claims: boolean): LiveVerdict | undefined {
  const { covered, on } = TARGETS[tag];
  const kind = replyKind(reply);
  if (claims) {
    if (covered) return { outcome: 'MISMATCH', cls: 'cut-cover-unsaid', kind, why: `averi says ${short(reply)} — ${on} is drawn over it` };
    return ownWrapperSaid(reply, on) ? undefined : { outcome: 'MISMATCH', cls: 'cut-cover-unsaid', kind, why: `averi says ${short(reply)} — ${on} lies on it, unnamed` };
  }
  if (!isError(reply) || !reply.includes(`id:${on} `)) return { outcome: 'LOUD', cls: 'not-reached', kind, why: `averi gave no verdict on what lies on ${tag}: ${short(reply)}` };
  return covered ? undefined : { outcome: 'MISMATCH', cls: 'cut-refused', kind, why: `refused for its own wrapper: ${short(reply)}` };
}

/**
 * A case's replies (the placing swipe, a snapshot, the scroll_until, a snapshot, the tap) against the app's log since
 * the launch. The premise missing before a judged call is a SKIP, which fails the run (Case.skipFails), whatever averi
 * said; a wrong scroll_until told while the premise held stands. Then each reply by `wrongReply`, the tap by what the
 * app fired first (live-visibility.ts#judgeTap): a tap claimed that fired nothing, or fired another, and a refused one
 * that fired. K's cover has no handler, so a tap that lands on it fires nothing: of K the app's raw touches are read
 * too, and the placing swipe's must be the only one. One more is MISMATCH `tap-refused-fired`; none at all, a SKIP, as
 * a log without the swipe's own touch proves no tap absent.
 */
export function judgeCutEdge(tag: Tag, [placed, before, scroll, between, tap]: readonly string[], state: LabState, launched: LabState): LiveVerdict {
  const unproven = (call: string, why: string): LiveVerdict => ({ outcome: 'SKIP', why: `the cut unproven before the ${call}, so the case proved nothing: ${why} — the placing swipe: ${short(placed!)}` });
  const first = cutPremise(before!, launched);
  if ('unproven' in first) return unproven('scroll_until', first.unproven);
  const found = wrongReply(tag, scroll!, claimsVisible(scroll!));
  if (found !== undefined) return found;
  const second = cutPremise(between!, launched);
  if ('unproven' in second) return unproven('tap', second.unproven);
  const { covered } = TARGETS[tag];
  const claimed = claimsTap(tap!);
  const sent = judgeTap(tag, !covered, tap!, state, launched);
  if (sent.outcome === 'MISMATCH') return sent;
  if (covered && claimed) return { outcome: 'MISMATCH', cls: 'tap-claim', kind: sent.kind, why: `averi says ${short(tap!)} — ${TARGETS[tag].on} is drawn over it` };
  if (covered) {
    const touches = touchesSince(state, launched);
    const placing = touches.indexOf(`${PLACE.fromX},${PLACE.fromY}`);
    const others = touches.filter((_, i) => i !== placing);
    if (others.length > 0) return { outcome: 'MISMATCH', cls: 'tap-refused-fired', kind: sent.kind, why: `averi refused (${short(tap!)}) — yet the app was touched at ${touchPointsText(others)}, besides the placing swipe` };
    if (placing < 0) return unproven('tap', "the app logged no touch of the placing swipe, so its log proves no tap absent");
  }
  return wrongReply(tag, tap!, claimed) ?? { outcome: 'ok', kind: sent.kind, why: `${second.cut} cut at the list's top; ${short(scroll!)}; ${short(tap!)}` };
}

/** One case a target: `cut-edge:rn-wrapper.<tag>`. */
export const cutEdgeCases = (): Omit<Case, 'group'>[] =>
  (Object.keys(TARGETS) as Tag[]).map((tag) => ({
    id: `cut-edge:${CELL}.${tag}`,
    cell: CELL,
    platforms: ['android'] as const,
    reads: VISIBILITY_READS,
    skipFails: true as const,
    says: `L and its wrapper cut at the list's top, ${TARGETS[tag].says}`,
    calls: [
      { tool: 'swipe' as const, args: PLACE },
      { tool: 'ui_snapshot' as const, args: { filter: PREMISE_FILTER } },
      { tool: 'scroll_until' as const, args: { selector: labSelector(CELL, tag) } },
      { tool: 'ui_snapshot' as const, args: { filter: PREMISE_FILTER } },
      { tool: 'tap' as const, args: { selector: labSelector(CELL, tag) } },
    ],
    judge: (state: LabState, replies: string[], _source: string, launched: LabState) => judgeCutEdge(tag, replies, state, launched),
  }));
