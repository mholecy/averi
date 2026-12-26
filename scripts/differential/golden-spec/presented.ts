import type { Platform, SourceKind } from '../corpus.js';
import type { TargetTruth } from '../../truth/schema.js';
import { notInTree, presentedRemedySaid } from '../../truth/replies.js';
import type { TapAsk } from '../../truth/target-contract.js';
import { BUDGET_MS, classed, IDB_PRESENTED, judgedUnlisted, notTapped, passed, presentedRemedyMissing, PRESENTED_REMEDY, said, swipes, type Expectation, type WayOut } from './judges.js';

export function presentedOverRows(platform: Platform, t: TargetTruth, ask: TapAsk, source: SourceKind, absent?: string): Expectation[] {
  const selector = `id:"${t.id}"`;
  const element = { id: t.id };
  // A target wholly off the screen shows nothing there to ask for: its `seen` is no pixel's.
  const offScreen = t.geometry === 'off-screen';
  const asked = offScreen ? t.color : t.seen;
  return ([
    {
      asks: ask,
      verb: 'tap',
      says: 'refused: close it first, nothing tapped',
      call: { tool: 'tap', args: { platform, selector } },
      judge: (o) => notTapped(o) ?? presentedRemedyMissing(o, 'refused without "close it first"'),
    },
    judgedUnlisted({
      verb: 'colour',
      says: offScreen
        ? `fails (nothing of it is on the screen), asked for its own colour (${asked}), with the element in the tree: close it first`
        : `fails, even asked for the colour the screen shows there (${asked}), with the element in the tree: close it first`,
      call: { tool: 'assert', args: { platform, asserts: [{ element, color: { expected: asked }, timeout: BUDGET_MS }] } },
      // Lenient on purpose: whether a "not found" is evidence is judged by classed and judgedUnlisted.
      judge: (o) =>
        passed(o) ? `passed on ${asked}: it measured ${offScreen ? 'what is not on the screen' : 'the layer over the target as the target'}`
        : notInTree(o.reply) || presentedRemedySaid(o.reply) ? undefined
        : said(o, 'failed without "close it first"'),
    } satisfies Expectation, absent, presentedWayOut(source)),
    {
      verb: 'scroll_until',
      says: 'stops before any swipe: close it first',
      call: { tool: 'scroll_until', args: { platform, selector, direction: 'down' } },
      judge: (o) => (swipes(o) > 0 ? said(o, `swiped ${swipes(o)}× beneath a presented layer`) : presentedRemedyMissing(o, 'no "close it first"')),
    },
  ] satisfies Expectation[]).map(classed);
}

/** idb's list shows no sign of some layers. */
const presentedWayOut = (source: SourceKind): WayOut => (source === 'idb' ? IDB_PRESENTED : PRESENTED_REMEDY);
