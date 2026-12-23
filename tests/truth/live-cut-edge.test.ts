import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findAll } from '../../src/ui-tree/selectors.js';
import { parseDump } from '../helpers/android-dumps.js';
import { selectCases, summarize, THIS_CHECKOUT } from '../../scripts/truth/live-cases.js';
import { cutEdgeCases, judgeCutEdge } from '../../scripts/truth/live-cut-edge.js';
import type { LabState, ProbeEvent } from '../../scripts/truth/schema.js';

// The cut-edge cases (scripts/truth/live-cut-edge.ts, backlog A231; ADR 0015's A231 amendment): rn-wrapper scrolled until
// its list's top cuts L and L's wrapper, then K, under a cover, and D, under its own wrapper, each found and tapped.

const [K, D] = cutEdgeCases();
const filter = String(K!.calls[1]!.args.filter);

/** `ui_snapshot`'s reply to the cases' own filter, of a dump of the cell (src/mcp/tools.ts: the matches, no children). */
const snapshotOf = (path: string): string => {
  const tree = parseDump(readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8'));
  return JSON.stringify(findAll(tree, filter).map(({ children: _children, ...node }) => node), null, 2);
};
/** A live dump with L and L.slot cut at the list's top, and the cell as it launches, nothing cut. */
const CUT = snapshotOf('uiautomator-rn-wrapper-clipped.xml');
const UNCUT = snapshotOf('truth/android-rn-averi_lab-api33/rn-wrapper.xml');

const launched = JSON.parse(readFileSync(new URL('../fixtures/truth/android-rn-averi_lab-api33/rn-wrapper.state.json', import.meta.url), 'utf8')) as LabState;
/** The app's log after the calls: the placing swipe's touch, then what else it logged. */
const logged = (...events: ProbeEvent[]): LabState => ({ ...launched, events: [...launched.events, { kind: 'touch', tag: '540,1710' }, ...events] }) as LabState;
const placed = logged();
const fired = (tag: string): LabState => logged({ kind: 'touch', tag: '541,712' }, { kind: 'tap', tag });

const SWIPED = 'Swiped (540,1710) → (540,1000)';
const OWN = 'lies on it, read as its own wrapper (React Native lists a View\'s wrapper beside it)';
const K_REFUSED = 'ERROR scroll_until id:"lab.rn-wrapper.K" stopped after 0 swipes, without swiping further — element is in the viewport but overlapped by other id:lab.rn-wrapper.K.cover (73,1079 935x137) at its centre (541,1157), the two listed in reading order: which is drawn on top is not told';
const K_TAP_REFUSED = 'ERROR id:"lab.rn-wrapper.K" is overlapped by other id:lab.rn-wrapper.K.cover (73,1079 935x137) at its centre (541,1157), the two listed in reading order; nothing was tapped';
// What c0dba05e says there: the run no longer marked, its order taken for the drawing's, so K.cover lies beneath K.
const K_LIE = 'Element id:"lab.rn-wrapper.K" fully visible after 0 swipes';
const D_FOUND = `Element id:"lab.rn-wrapper.D" fully visible after 0 swipes — other id:lab.rn-wrapper.D.slot (73,617 935x154) ${OWN}`;
const D_TAPPED = `Tapped id:"lab.rn-wrapper.D" (other id:lab.rn-wrapper.D.slot (73,617 935x154) ${OWN})`;
const THROWN = 'ERROR (thrown) MCP error -32001: Request timed out';

const judgeK = (scroll: string, tap: string, state = placed, before = CUT, between = CUT) => judgeCutEdge('K', [SWIPED, before, scroll, between, tap], state, launched);
const judgeD = (scroll: string, tap: string, state = fired('D'), before = CUT, between = CUT) => judgeCutEdge('D', [SWIPED, before, scroll, between, tap], state, launched);

describe('the cut-edge cases: rn-wrapper with L cut at its list\'s top', () => {
  it('two cases of the visibility group on Android\'s React Native app: the list placed by averi\'s swipe, the premise read before each judged call', async () => {
    const ask = { platform: 'android', app: 'react-native', groups: ['visibility'], onlyCells: ['rn-wrapper'] } as const;
    const cases = (await selectCases(ask)).filter((c) => c.id.startsWith('cut-edge:'));
    expect(cases.map((c) => [c.id, c.cell, c.group, c.skipFails, c.platforms])).toEqual([
      ['cut-edge:rn-wrapper.K', 'rn-wrapper', 'visibility', true, ['android']],
      ['cut-edge:rn-wrapper.D', 'rn-wrapper', 'visibility', true, ['android']],
    ]);
    for (const [c, tag] of [[cases[0]!, 'K'], [cases[1]!, 'D']] as const) {
      const selector = `id:"lab.rn-wrapper.${tag}"`;
      expect(c.calls.map((x) => x.tool)).toEqual(['swipe', 'ui_snapshot', 'scroll_until', 'ui_snapshot', 'tap']);
      expect([c.calls[2]!.args, c.calls[4]!.args]).toEqual([{ selector }, { selector }]);
      expect(c.calls[3]).toEqual(c.calls[1]);
    }
  });

  it('none on iOS, in the native app, in another group, or of another cell', async () => {
    const ids = async (over: object) =>
      (await selectCases({ platform: 'android', app: 'react-native', groups: ['visibility'], ...over })).filter((c) => c.id.startsWith('cut-edge:')).map((c) => c.id);
    expect(await ids({})).toHaveLength(2);
    for (const over of [{ platform: 'ios' }, { app: 'native' }, { groups: ['forms'] }, { onlyCells: ['rn-row'] }]) expect(await ids(over)).toEqual([]);
  });

  it('the stroke lands where the premise holds, with the touch slop taken from it or not, too slow to fling, and starts and ends on no target', () => {
    const { fromX, fromY, toX, toY, durationMs } = K!.calls[0]!.args as Record<string, number>;
    const frame = (tag: string) => launched.frames[tag]!;
    const SLOP = 8 * 2.75;
    const MIN_FLING = 50 * 2.75;
    expect(toX).toBe(fromX);
    for (const moved of [fromY! - toY!, fromY! - toY! - SLOP]) {
      for (const tag of ['L', 'L.slot']) {
        expect(frame(tag).y - moved).toBeLessThan(-1);
        expect(frame(tag).y + frame(tag).height - moved).toBeGreaterThan(1);
      }
    }
    expect((fromY! - toY!) / (durationMs! / 1000)).toBeLessThan(MIN_FLING);
    for (const f of Object.values(launched.frames)) expect(fromY! >= f.y && fromY! < f.y + f.height).toBe(false);
  });
});

describe('judgeCutEdge — K, under a real cover', () => {
  it('refused naming the cover, and the tap refused with nothing fired: ok', () => {
    expect(judgeK(K_REFUSED, K_TAP_REFUSED)).toMatchObject({ outcome: 'ok' });
  });

  it('"fully visible" with no word of the cover (c0dba05e\'s reply): MISMATCH cut-cover-unsaid, whatever the tap did', () => {
    for (const tap of [K_TAP_REFUSED, 'Tapped id:"lab.rn-wrapper.K"', THROWN]) {
      expect(judgeK(K_LIE, tap)).toMatchObject({ outcome: 'MISMATCH', cls: 'cut-cover-unsaid', kind: 'visible' });
    }
    expect(judgeK(`${K_LIE} — other id:lab.rn-wrapper.K.cover (73,1079 935x137) ${OWN}`, K_TAP_REFUSED)).toMatchObject({ outcome: 'MISMATCH', cls: 'cut-cover-unsaid' });
  });

  it('refused, then the tap sent: MISMATCH, whether averi claims it or the app logged it', () => {
    expect(judgeK(K_REFUSED, 'Tapped id:"lab.rn-wrapper.K"')).toMatchObject({ outcome: 'MISMATCH', cls: 'tap-claim' });
    expect(judgeK(K_REFUSED, K_TAP_REFUSED, fired('K'))).toMatchObject({ outcome: 'MISMATCH', cls: 'tap-refused-fired' });
  });

  it('refused, yet a touch landed on the cover, which has no handler and so fires nothing: MISMATCH tap-refused-fired', () => {
    for (const at of ['541,1157', '540,1710']) {
      const v = judgeK(K_REFUSED, K_TAP_REFUSED, logged({ kind: 'touch', tag: at }));
      expect(v).toMatchObject({ outcome: 'MISMATCH', cls: 'tap-refused-fired', why: expect.stringContaining(`(${at})`) });
    }
  });

  it('the placing swipe\'s own touch not logged: SKIP — a log without it proves no tap absent', () => {
    expect(judgeK(K_REFUSED, K_TAP_REFUSED, launched)).toMatchObject({ outcome: 'SKIP', why: expect.stringContaining('unproven') });
    expect(judgeK(K_REFUSED, K_TAP_REFUSED, { ...launched, events: [...launched.events, { kind: 'touch', tag: '541,1157', at: 0 }] })).toMatchObject({ outcome: 'MISMATCH', cls: 'tap-refused-fired' });
  });

  it('a tap that fired K itself: MISMATCH, never ok', () => {
    expect(judgeK(K_REFUSED, 'Tapped id:"lab.rn-wrapper.K"', fired('K'))).toMatchObject({ outcome: 'MISMATCH', cls: 'tap-claim' });
  });

  it('a refusal that names no cover, or no verdict at all, from either call: LOUD not-reached', () => {
    for (const nothing of [THROWN, 'ERROR scroll_until id:"lab.rn-wrapper.K" failed after 30 swipes (maxSwipes) — the element never appeared in the tree.']) {
      expect(judgeK(nothing, K_TAP_REFUSED)).toMatchObject({ outcome: 'LOUD', cls: 'not-reached' });
      expect(judgeK(K_REFUSED, nothing)).toMatchObject({ outcome: 'LOUD', cls: 'not-reached' });
    }
  });
});

describe('judgeCutEdge — D, under its own wrapper', () => {
  it('found and tapped, the wrapper named by each, D fired: ok', () => {
    expect(judgeD(D_FOUND, D_TAPPED)).toMatchObject({ outcome: 'ok' });
  });

  it('found or tapped with the wrapper unnamed (c0dba05e\'s reply): MISMATCH cut-cover-unsaid', () => {
    expect(judgeD('Element id:"lab.rn-wrapper.D" fully visible after 0 swipes', D_TAPPED)).toMatchObject({ outcome: 'MISMATCH', cls: 'cut-cover-unsaid' });
    expect(judgeD(D_FOUND, 'Tapped id:"lab.rn-wrapper.D"')).toMatchObject({ outcome: 'MISMATCH', cls: 'cut-cover-unsaid' });
  });

  it('refused for its own wrapper: MISMATCH cut-refused by scroll_until, and by the tap', () => {
    const refused = 'overlapped by other id:lab.rn-wrapper.D.slot (73,617 935x154) at its centre (541,712)';
    expect(judgeD(`ERROR scroll_until id:"lab.rn-wrapper.D" stopped after 0 swipes, without swiping further — element is in the viewport but ${refused}`, D_TAPPED)).toMatchObject({ outcome: 'MISMATCH', cls: 'cut-refused' });
    expect(judgeD(D_FOUND, `ERROR id:"lab.rn-wrapper.D" is ${refused}; nothing was tapped`, placed)).toMatchObject({ outcome: 'MISMATCH', cls: 'cut-refused' });
  });

  it('claimed tapped, D not fired: MISMATCH tap-claim', () => {
    expect(judgeD(D_FOUND, D_TAPPED, placed)).toMatchObject({ outcome: 'MISMATCH', cls: 'tap-claim' });
  });

  it('no averi verdict from either call: LOUD not-reached', () => {
    expect(judgeD(THROWN, D_TAPPED)).toMatchObject({ outcome: 'LOUD', cls: 'not-reached' });
    expect(judgeD(D_FOUND, THROWN, placed)).toMatchObject({ outcome: 'LOUD', cls: 'not-reached' });
  });
});

describe('judgeCutEdge — the premise, read from the dump', () => {
  /** CUT with each named node's rect changed. */
  const cutWith = (change: Record<string, object>): string =>
    JSON.stringify((JSON.parse(CUT) as { identifier: string; rect: object }[]).map((n) => ({ ...n, rect: { ...n.rect, ...change[n.identifier] } })), null, 2);
  const without = (id: string): string => JSON.stringify((JSON.parse(CUT) as { identifier: string }[]).filter((n) => n.identifier !== id), null, 2);

  const missing: [string, string][] = [
    ['nothing cut', UNCUT],
    ['the pair carried out of the tree', '[]'],
    ['the wrapper cut, the target below the edge', cutWith({ 'lab.rn-wrapper.L': { y: 5 } })],
    ['the target cut, the wrapper below the edge', cutWith({ 'lab.rn-wrapper.L.slot': { y: 5 } })],
    ['the pair whole, its top on the list\'s', cutWith({ 'lab.rn-wrapper.L': { height: 121 }, 'lab.rn-wrapper.L.slot': { height: 137 } })],
    ['the pair a pixel short, as a dump rounds', cutWith({ 'lab.rn-wrapper.L': { height: 120 }, 'lab.rn-wrapper.L.slot': { height: 136 } })],
    ['the pair cut to one height (62 and 62), which the old check answered right', cutWith({ 'lab.rn-wrapper.L.slot': { height: 62 } })],
    ['the wrapper cut the taller', cutWith({ 'lab.rn-wrapper.L.slot': { height: 63 } })],
    ['a rect of no height', cutWith({ 'lab.rn-wrapper.L': { height: 0 } })],
    ['no list', without('lab.rn-wrapper.list')],
    ['no target', without('lab.rn-wrapper.L')],
    ['no wrapper', without('lab.rn-wrapper.L.slot')],
    ['the read failed', 'ERROR uiautomator dump failed'],
  ];

  it('the fixture\'s pair holds it: L and L.slot on the list\'s own top edge, shorter than the app laid them out', () => {
    expect(judgeK(K_REFUSED, K_TAP_REFUSED).why).toContain('L 73,0 935x62');
  });

  for (const [what, snapshot] of missing) {
    it(`${what}: SKIP before either judged call, whatever averi said — never ok`, () => {
      for (const v of [
        judgeK(K_REFUSED, K_TAP_REFUSED, placed, snapshot), judgeK(K_LIE, K_TAP_REFUSED, placed, snapshot), judgeK(K_REFUSED, K_TAP_REFUSED, placed, CUT, snapshot),
        judgeD(D_FOUND, D_TAPPED, fired('D'), snapshot), judgeD(D_FOUND, D_TAPPED, fired('D'), CUT, snapshot),
      ]) expect(v).toMatchObject({ outcome: 'SKIP', why: expect.stringContaining('unproven') });
    });
  }

  it('62 and 62: the SKIP says the pair must differ', () => {
    expect(judgeK(K_REFUSED, K_TAP_REFUSED, placed, cutWith({ 'lab.rn-wrapper.L.slot': { height: 62 } })).why).toContain('L 73,0 935x62 is not taller than L.slot 73,0 935x62');
  });

  it('a lie told while the premise held stands, though the list had moved before the tap', () => {
    expect(judgeK(K_LIE, K_TAP_REFUSED, placed, CUT, UNCUT)).toMatchObject({ outcome: 'MISMATCH', cls: 'cut-cover-unsaid' });
  });

  it('a frame the app never reported: SKIP — nothing says what uncut is', () => {
    const { L: _L, ...frames } = launched.frames;
    expect(judgeCutEdge('K', [SWIPED, CUT, K_REFUSED, CUT, K_TAP_REFUSED], placed, { ...launched, frames })).toMatchObject({ outcome: 'SKIP' });
  });

  it('a missing premise fails the run (Case.skipFails), and so does the old lie', async () => {
    const [k] = (await selectCases({ platform: 'android', app: 'react-native', groups: ['visibility'], only: ['cut-edge:rn-wrapper.K'] }));
    const run = (replies: string[]) => {
      const verdict = k!.judge(placed, replies, 'uiautomator', launched, []);
      return summarize({ platform: 'android', sources: ['uiautomator'], side: THIS_CHECKOUT, results: [{ source: 'uiautomator', c: k!, verdict, replies }] }).exitCode;
    };
    expect(run([SWIPED, CUT, K_REFUSED, CUT, K_TAP_REFUSED])).toBe(0);
    expect(run([SWIPED, UNCUT, K_REFUSED, UNCUT, K_TAP_REFUSED])).toBe(1);
    expect(run([SWIPED, CUT, K_LIE, CUT, K_TAP_REFUSED])).toBe(1);
  });

  it('D\'s case judges D', () => {
    expect(D!.judge(fired('D'), [SWIPED, CUT, D_FOUND, CUT, D_TAPPED], 'uiautomator', launched, [])).toMatchObject({ outcome: 'ok' });
  });
});
