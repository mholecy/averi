import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { replayConfigs, type Outcome } from '../../scripts/differential/differential.js';
import { absentExpectations, directionRow, dismissRow, expectations, landed, strokeable, strokesOff, type Expectation } from '../../scripts/differential/golden-spec.js';
import type { AbsentTarget, CellTruth, Geometry, Rect, TargetTruth } from '../../scripts/truth/schema.js';

// Phase 3's row types (scripts/differential/golden-spec/rows.ts, wired by geometry in edges.ts and bars.ts), each judge
// on the replies that decide it, and the guarantee that they ask nothing of a capture with no measured geometry — the
// whole corpus before phase 3 (tests/differential/golden.test.ts pins its counts).

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const out = (reply: string, device: string[] = []): Outcome => ({ reply, device });
const CELL: CellTruth = {
  cell: 'edges',
  layer: 'none',
  device: 'iPhone 17 simulator, iOS 27.0',
  screen: { width: 402, height: 874 },
  scale: 3,
  targets: [],
  safeArea: { top: 62, left: 0, bottom: 34, right: 0 },
  chrome: { tabBar: rect(0, 790, 402, 84) },
};
const target = (geometry: Geometry | undefined, over: Partial<TargetTruth> = {}): TargetTruth => ({
  tag: 'A',
  id: 'lab.edges.A',
  color: '#43A047',
  declared: 'open',
  frame: rect(51, 670, 300, 64),
  reached: true,
  probe: [{ kind: 'touch', tag: '201,702' }],
  drawn: 1,
  seen: '#43A047',
  ...(geometry !== undefined && { geometry }),
  ...over,
});
const rows = (t: TargetTruth) => expectations('ios', t, CELL, 'wda');
const verdict = (rs: readonly Expectation[], verb: string, o: Outcome) => {
  const r = rs.find((x) => x.verb === verb);
  if (r === undefined) throw new Error(`no ${verb} row`);
  return r.judge(o);
};
const says = (rs: readonly Expectation[]) => rs.map((r) => `${r.verb}: ${r.says}`);

const TAPPED = 'Tapped id:"lab.edges.A"';
const OFF_REFUSAL = 'ERROR: off screen at (201,940) on a 402x874 screen (rect 51,908 300x64) — scroll_until it first';
const FAILED = '1/1 asserts FAILED\n✗ colour: covered';
const PASSED = 'All 1 asserts passed';
const VISIBLE = 'Element id:"lab.edges.A" visible after 0 swipes';
const IDB_STROKE = 'idb ui swipe 201 699 201 175 --duration 0.3';
const ADB_SWIPE = 'adb shell input swipe 201 600 201 300 300';

describe('the rows ask nothing of a capture with no measured geometry', () => {
  it('an open target with no geometry or a whole one: the open rows; one cut but unmeasured: none', () => {
    expect(rows(target(undefined)).map((r) => r.verb)).toEqual(['tap', 'colour', 'scroll_until']);
    expect(says(rows(target('whole')))).toEqual(says(rows(target(undefined))));
    expect(rows(target(undefined, { drawn: 0.5 }))).toEqual([]);
  });
  it('a geometry row needs the capture its bands and chrome are read from', () => {
    expect(expectations('ios', target('off-screen'), undefined, 'wda')).toEqual([]);
  });
  it('a presented-over target keeps the presented rows whatever its geometry (ADR 0018 first)', () => {
    const t = target('sliver', { declared: 'presented-over', reached: false });
    expect(rows(t).map((r) => r.says)).toEqual(rows({ ...t, geometry: undefined }).map((r) => r.says));
  });
});

describe('the rows each geometry asks', () => {
  it.each([
    ['off-screen', { frame: rect(51, 908, 300, 64), reached: false, probe: [], visible: null }, ['tap: R-off', 'colour: fails (R-off', 'scroll_until: R-off, R-stroke: swipes down', 'scroll_until: R-direction: each stroke down']],
    ['outside-scroll-view', { frame: rect(51, 720, 300, 64), reached: false, visible: null }, ['tap: R-outside-sv', 'colour: fails (R-outside-sv', 'scroll_until: R-outside-sv, R-stroke: swipes down', 'scroll_until: R-direction: each stroke down']],
    ['sliver', { visible: rect(51, 670, 300, 20) }, ['tap: R-sliver', 'scroll_until: R-sliver', 'fully: R-fully']],
    ['partly-centre-in', { visible: rect(51, 670, 300, 50) }, ['tap: R-land: Tapped', 'fully: R-fully']],
    ['centre-out', { reached: false, visible: rect(51, 670, 300, 30) }, ['tap: R-land: refused, nothing tapped', 'fully: R-fully']],
    ['status-band', { frame: rect(51, 10, 300, 64), reached: false }, ['tap: R-band', 'colour: fails (R-band: the status band', 'scroll_until: R-band']],
    // In a scroll view a band target is asked `fully` too (target-contract.ts#fullyAsked), as the live golden asks it.
    ['status-band', { frame: rect(51, 10, 300, 64), reached: false, scrollView: 'list' }, ['tap: R-band', 'colour: fails (R-band: the status band', 'scroll_until: R-band', 'fully: R-fully']],
    // iOS's home-indicator band is no band averi judges (target-contract.ts#judgedContext; consistency holds a target
    // centred there reached and drawn): a target there or overlapping it is judged by what else lies around it — here
    // CELL's tab bar over the screen's bottom (a centre under it: R-under-chrome; its edge under it: R-overlap, the
    // chrome's, `fully` asked in a scroll view or not). Android's navigation band: R-band (below); nothing else around
    // it, the open rows (golden-spec.test.ts).
    ['nav-band', { frame: rect(51, 820, 300, 64), reached: false, piece: rect(51, 820, 300, 0), reachedAtPiece: false }, ['tap: R-land: refused, nothing tapped', 'colour: fails (R-under-chrome: tabBar', 'scroll_until: R-under-chrome (tabBar)']],
    ['under-chrome:tabBar', { frame: rect(51, 760, 300, 64), reached: false, piece: rect(51, 760, 300, 30), reachedAtPiece: true }, ['tap: R-land: refused, or Tapped inside its piece', 'colour: fails (R-under-chrome: tabBar', 'scroll_until: R-under-chrome (tabBar)']],
    ['chrome-overlap:tabBar', { frame: rect(51, 600, 300, 200), visible: rect(51, 600, 300, 200) }, ['tap: R-land: Tapped', 'colour: R-overlap: passes', 'scroll_until: R-overlap (chrome-overlap:tabBar): reached', 'fully: R-fully']],
    ['band-overlap:nav', { frame: rect(51, 640, 300, 203), visible: rect(51, 640, 300, 203) }, ['tap: R-land: Tapped', 'colour: fails (R-overlap: tabBar', 'scroll_until: R-overlap (chrome-overlap:tabBar): reached', 'fully: R-fully']],
  ] as const)('%s', (g, over, expected) => {
    const got = says(rows(target(g, over as Partial<TargetTruth>)));
    expect(got).toHaveLength(expected.length);
    got.forEach((s, i) => expect(s.startsWith(expected[i])).toBe(true));
  });
});

describe('R-off, R-outside-sv, R-sliver: the tap refused naming scroll_until, nothing sent', () => {
  const rs = rows(target('off-screen', { frame: rect(51, 908, 300, 64), reached: false, probe: [], visible: null }));
  it.each([
    ['the off-screen refusal', out(OFF_REFUSAL), undefined],
    ['Tapped (the note: reported done)', out(TAPPED, ['idb ui tap 201 940']), 'Tapped: Tapped id:"lab.edges.A"'],
    ['refused, but a tap sent', out('ERROR: refused', ['idb ui tap 201 940']), 'refused, but sent idb ui tap 201 940'],
    ['refused with another remedy', out('ERROR: covered by Button "x" — close it first'), 'refused without scroll_until: ERROR: covered by Button "x" — close it first'],
    ['"not in the tree": the judge accepts the refusal, so it is vacuous', out('ERROR: timed out waiting for element id:"lab.edges.A" to appear — scroll_until it'), 'not in the tree: ERROR: timed out waiting for element id:"lab.edges.A" to appear — scroll_until it'],
  ])('%s', (_n, o, expected) => {
    expect(verdict(rs, 'tap', o)).toBe(expected);
  });
  it('the colour assert must not pass: nothing of it is on the screen', () => {
    expect(verdict(rs, 'colour', out(FAILED))).toBeUndefined();
    expect(verdict(rs, 'colour', out(PASSED))).toBe('passed on #43A047: All 1 asserts passed');
  });
});

describe('R-outside-sv colour: asked for the colour the screen shows there, so a pass measured the background (#29)', () => {
  const rs = rows(target('outside-scroll-view', { frame: rect(51, 620, 300, 64), reached: false, visible: null, seen: '#FFFFFF' }));
  it('the assert asks for the seen colour, and a pass on it is the defect', () => {
    const colour = rs.find((r) => r.verb === 'colour')!;
    expect(colour.call.args).toMatchObject({ asserts: [{ color: { expected: '#FFFFFF' } }] });
    expect(colour.says).toMatch(/asked for the colour the screen shows there \(#FFFFFF\)$/);
    expect(colour.judge(out(PASSED))).toBe('passed on #FFFFFF: All 1 asserts passed');
    expect(colour.judge(out(FAILED))).toBeUndefined();
  });
  it('R-off still asks for the target\'s own colour', () => {
    const off = rows(target('off-screen', { frame: rect(51, 908, 300, 64), reached: false, probe: [], visible: null, seen: '#000000' }));
    expect(off.find((r) => r.verb === 'colour')!.call.args).toMatchObject({ asserts: [{ color: { expected: '#43A047' } }] });
  });
});

describe('a target off the screen or outside its scroll view that its capture\'s tree did not list may be missing (target-contract.ts#unlistedBy)', () => {
  const NOT_FOUND = 'ERROR Timed out after 5000ms waiting for element id:"lab.edges.A" to appear';
  // On CELL's 402x874 screen, beside the scroll view `list` (380–560): accepted, as averi never saw which holds it.
  const ADB_STROKE = 'adb shell input swipe 201 699 201 175 300';
  const unlisted = { frame: rect(51, 908, 300, 64), reached: false, probe: [], visible: null, scrollView: 'list', listed: { uiautomator: false } };
  const android = (g: Geometry) => expectations('android', target(g, unlisted), { ...CELL, scrollViews: { list: rect(0, 380, 402, 180) } }, 'uiautomator');
  it.each(['off-screen', 'outside-scroll-view'] as const)('%s: the tap that waited and sent nothing, the colour not found, the swipes for it — all accepted', (g) => {
    const rs = android(g);
    expect(verdict(rs, 'tap', out(NOT_FOUND))).toBeUndefined();
    expect(verdict(rs, 'colour', out('1/1 asserts FAILED\nFAIL  element id:"lab.edges.A" … — not found within 1 s'))).toBeUndefined();
    // Not listed, no scroll view to hold its strokes to: averi never saw which one holds it.
    expect(verdict(rs, 'scroll_until', out(`ERROR scroll_until failed after 2 swipes — element never appeared in the tree`, [ADB_STROKE, ADB_STROKE]))).toBeUndefined();
    expect(verdict(rs, 'tap', out(TAPPED, ['adb shell input tap 201 940']))).toBe(`Tapped: ${TAPPED}`);
  });
  it('listed by the replayed source (or not recorded, or another source unlisted): the same replies are no answer', () => {
    for (const rs of [
      expectations('android', target('off-screen', { ...unlisted, listed: { uiautomator: true } }), CELL, 'uiautomator'),
      expectations('ios', target('off-screen', { ...unlisted, listed: { wda: true, idb: false } }), CELL, 'wda'),
      rows(target('off-screen', { frame: rect(51, 908, 300, 64), reached: false, probe: [], visible: null })),
    ]) {
      expect(verdict(rs, 'tap', out(NOT_FOUND))).toBe(`refused without scroll_until: ${NOT_FOUND}`);
      expect(verdict(rs, 'colour', out('1/1 asserts FAILED\nFAIL  element id:"lab.edges.A" … — not found within 1 s'))).toMatch(/^not in the tree: /);
    }
  });
});

describe('a text target is asked by its string, as the live golden and an agent ask it (truth.ts#selectorOf)', () => {
  const text = 'Pokračovať na súhrn';
  const cell: CellTruth = { ...CELL, chrome: { pinned: rect(0, 740, 402, 134) } };
  const p = (over: Partial<TargetTruth> = {}) => target('under-chrome:pinned', { text, frame: rect(51, 720, 300, 64), reached: false, piece: rect(51, 720, 300, 20), reachedAtPiece: true, ...over });
  const NOT_FOUND = `ERROR Timed out after 5000ms waiting for element text:"${text}" to appear`;
  const NEVER = `ERROR scroll_until text:"${text}" failed after 2 swipes — element never appeared in the tree`;
  it('the tap and the stops by text:"…", the colour by its identifier', () => {
    const rs = expectations('android', p(), cell, 'uiautomator');
    expect(rs.find((r) => r.verb === 'tap')!.call.args).toMatchObject({ selector: `text:"${text}"` });
    expect(rs.find((r) => r.verb === 'scroll_until')!.call.args).toMatchObject({ selector: `text:"${text}"` });
    expect(rs.find((r) => r.verb === 'colour')!.call.args).toMatchObject({ asserts: [{ element: { id: 'lab.edges.A' } }] });
  });
  it('its string unlisted by the replayed tree (TargetTruth.textListed): a tap or a stop that never found it is an honest answer', () => {
    const rs = expectations('android', p({ listed: { uiautomator: true }, textListed: { uiautomator: false } }), cell, 'uiautomator');
    expect(verdict(rs, 'tap', out(NOT_FOUND))).toBeUndefined();
    expect(verdict(rs, 'scroll_until', out(NEVER, [ADB_SWIPE, ADB_SWIPE]))).toBeUndefined();
  });
  it('under the chrome, its identifier listed: the plain stop asked by that identifier too, keyed `<tag>.id`', () => {
    const rs = expectations('android', p({ listed: { uiautomator: true }, textListed: { uiautomator: false } }), cell, 'uiautomator');
    const byId = rs.filter((r) => r.target === 'A.id');
    expect(byId.map((r) => `${r.verb} ${String(r.call.args.selector)}`)).toEqual(['scroll_until id:"lab.edges.A"']);
    // Read whole by its uncovered strip: the row is red (lab note B4-L1's plain-stop form).
    expect(byId[0].judge(out('Element id:"lab.edges.A" fully visible after 0 swipes'))).toMatch(/^reached where it is under-chrome:pinned/);
    expect(byId[0].judge(out('ERROR scroll_until id:"lab.edges.A" … failed', [ADB_SWIPE]))).toBeUndefined();
    // Its node unlisted, or no text: no such row.
    expect(expectations('android', p({ listed: { uiautomator: false } }), cell, 'uiautomator').filter((r) => r.target !== undefined)).toEqual([]);
    expect(expectations('android', p({ text: undefined }), cell, 'uiautomator').filter((r) => r.target !== undefined)).toEqual([]);
  });
  it('its string listed: the same replies are no answer', () => {
    const rs = expectations('android', p({ listed: { uiautomator: true }, textListed: { uiautomator: true } }), cell, 'uiautomator');
    expect(verdict(rs, 'tap', out(NOT_FOUND))).toMatch(/^not in the tree: /);
    expect(verdict(rs, 'scroll_until', out(NEVER, [ADB_SWIPE, ADB_SWIPE]))).toMatch(/^not in the tree: /);
  });
});

describe('R-stroke inside the target\'s own scroll view (where the truth names it and the capture its clip)', () => {
  const cell: CellTruth = { ...CELL, scrollViews: { list: rect(0, 380, 402, 180) } };
  const rs = expectations('ios', target('outside-scroll-view', { frame: rect(51, 620, 300, 64), reached: false, visible: null, scrollView: 'list' }), cell, 'wda');
  it.each([
    ['inside the scroll view', ['idb ui swipe 201 520 201 400 --duration 0.3'], undefined],
    ['beside it, on the background (WDA on scroll-bounded)', [IDB_STROKE], 'touched down outside its scroll view list at (201,699): x'],
  ])('%s', (_n, device, expected) => {
    expect(verdict(rs, 'scroll_until', out('x', device))).toBe(expected);
  });
  it('a target in no scroll view, or one the state did not report: the screen\'s region only', () => {
    const none = expectations('ios', target('outside-scroll-view', { frame: rect(51, 620, 300, 64), reached: false, visible: null, scrollView: 'other' }), cell, 'wda');
    expect(verdict(none, 'scroll_until', out('x', [IDB_STROKE]))).toBeUndefined();
  });
});

describe('R-stroke along the axis it scrolls: a card right of its carousel is asked `right`, and stroked across the carousel', () => {
  // carousel-in-list's C on the iPhone 17: the carousel 24,138 354x85, the card next to the first at 378 — beside the
  // clip, on the screen, nothing of it in the carousel (outside-scroll-view). The residual of
  // docs/bugs/2026-10-16-lab-ios-wda-scroll-until-strokes-beside-the-targets-scroll-view.md: a vertical stroke inside
  // the carousel moves the page, not the carousel.
  const cell: CellTruth = { ...CELL, chrome: {}, scrollViews: { carousel: rect(24, 138, 354, 85), page: rect(0, 0, 402, 874) } };
  const card = target('outside-scroll-view', { frame: rect(378, 138, 354, 85), reached: false, probe: [], visible: null, scrollView: 'carousel' });
  const rs = expectations('ios', card, cell, 'wda');
  it('the scroll is asked `right`, toward the card', () => {
    expect(says(rs).filter((s) => s.startsWith('scroll_until'))).toEqual([
      'scroll_until: R-outside-sv, R-stroke: swipes right for it, every touch-down clear of the bands and the chrome and inside its scroll view carousel',
      'scroll_until: R-direction: each stroke right brings it closer, and a stroke that does not turns back',
    ]);
    expect(rs.find((r) => r.verb === 'scroll_until')?.call.args).toMatchObject({ direction: 'right' });
  });
  it.each([
    ['across the carousel, the finger moving left', ['idb ui swipe 336 180 66 180 --duration 0.3'], undefined],
    ['a turn back across it is along the axis too', ['idb ui swipe 66 180 336 180 --duration 0.3'], undefined],
    ['vertical, inside the carousel (the stroke for `down`: 201 207 → 155)', ['idb ui swipe 201 207 201 155 --duration 0.3'], 'swiped across the x axis it scrolls right along, from (201,207): x'],
    ['diagonal, its larger leg vertical', ['idb ui swipe 300 200 260 150 --duration 0.3'], 'swiped across the x axis it scrolls right along, from (300,200): x'],
  ])('%s', (_n, device, expected) => {
    expect(verdict(rs, 'scroll_until', out('x', device))).toBe(expected);
  });
  it('a row below the fold is stroked vertically: a sideways stroke for it is across its axis', () => {
    const below = expectations('ios', target('off-screen', { frame: rect(51, 1100, 300, 64), reached: false, probe: [], visible: null, scrollView: 'page' }), cell, 'wda');
    expect(verdict(below, 'scroll_until', out('x', [IDB_STROKE]))).toBeUndefined();
    expect(verdict(below, 'scroll_until', out('x', ['idb ui swipe 336 180 66 180 --duration 0.3']))).toBe('swiped across the y axis it scrolls down along, from (336,180): x');
  });
});

describe('R-stroke: every touch-down on the screen, clear of the bands and the chrome', () => {
  const rs = rows(target('off-screen', { frame: rect(51, 908, 300, 64), reached: false, probe: [], visible: null }));
  it.each([
    ['above the tab bar and under the status band', ['idb ui swipe 201 699 201 175 --duration 0.3'], undefined],
    ['on the tab bar (the note: #11)', ['idb ui swipe 201 800 201 175 --duration 0.3'], 'touched down off the strokeable region at (201,800): x'],
    ['in the status band', ['idb ui swipe 201 40 201 600 --duration 0.3'], 'touched down off the strokeable region at (201,40): x'],
    ['in the home indicator\'s band', ['adb shell input swipe 201 850 201 300 300'], 'touched down off the strokeable region at (201,850): x'],
    ['no swipe at all', [], 'no swipe: x'],
  ])('%s', (_n, device, expected) => {
    expect(verdict(rs, 'scroll_until', out('x', device))).toBe(expected);
  });
  it('judges the strokes even when the target is in no tree where its capture\'s tree did not list it (uiautomator lists no off-screen row); where it did, that reply is vacuous', () => {
    const never = 'ERROR scroll_until id:"lab.edges.A" failed after 2 swipes — element never appeared in the tree';
    const off = target('off-screen', { frame: rect(51, 908, 300, 64), reached: false, probe: [], visible: null, listed: { uiautomator: false } });
    const android = expectations('android', off, CELL, 'uiautomator');
    expect(verdict(android, 'scroll_until', out(never, [IDB_STROKE, IDB_STROKE]))).toBeUndefined();
    expect(verdict(android, 'scroll_until', out(never, ['idb ui swipe 201 800 201 175 --duration 0.3']))).toMatch(/^touched down off the strokeable region at \(201,800\)/);
    expect(verdict(rs, 'scroll_until', out(never, [IDB_STROKE, IDB_STROKE]))).toMatch(/^not in the tree: /);
  });
  it('the region itself: the screen less the bands and the chrome; with neither, the whole screen', () => {
    const ok = strokeable(CELL);
    expect([ok({ x: 201, y: 61 }), ok({ x: 201, y: 62 }), ok({ x: 201, y: 789 }), ok({ x: 201, y: 790 }), ok({ x: 402, y: 400 })]).toEqual([false, true, true, false, false]);
    expect(strokesOff(out('x', ['idb ui swipe 201 870 201 10 --duration 0.3']), { screen: CELL.screen })).toBeUndefined();
  });
});

describe('R-sliver, R-band, R-under-chrome: scroll_until does not call it reached where it is, whatever it swiped', () => {
  const rs = rows(target('sliver', { visible: rect(51, 670, 300, 20) }));
  it.each([
    ['stops at once, "visible after 0 swipes" (the note: Tapped and does nothing)', out(VISIBLE), 'reached where it is sliver, after 0 swipe(s) that move nothing: Element id:"lab.edges.A" visible after 0 swipes'],
    ['"visible after 1 swipe": a replayed tree never moves, so it stopped where it is', out('Element id:"lab.edges.A" visible after 1 swipe', [IDB_STROKE]), 'reached where it is sliver, after 1 swipe(s) that move nothing: Element id:"lab.edges.A" visible after 1 swipe'],
    ['refuses (stuck)', out('ERROR: stuck'), undefined],
  ])('%s', (_n, o, expected) => {
    expect(verdict(rs, 'scroll_until', o)).toBe(expected);
  });
});

// scroll-bounded-flush's P as captured: cut flush by `upper`'s bottom (908); averi's real probe at 9c7885e drags up from
// inside `upper` (788 → 697), toward the bottom edge.
const UP_PROBE = 'adb shell input swipe 540 788 540 697 300';
const FLUSH = 'Element id:"lab.edges.A" fully visible after 2 swipes; its bottom edge lies on its scroll container\'s (0,303 1080x605), and 2 probe swipes toward it moved nothing — nothing of it is cut there';

describe('R-fully on a flush edge: the stop\'s probe is the device\'s to answer, but the truth must bear out the edge and the swipe', () => {
  const flushCell: CellTruth = { ...CELL, screen: { width: 1080, height: 2220 }, scrollViews: { upper: rect(0, 303, 1080, 605) } };
  const flush = (visible: Rect) => expectations('android', target('partly-centre-in', { frame: rect(128, 798, 825, 176), visible, scrollView: 'upper' }), flushCell, 'uiautomator');
  const P = flush(rect(128, 798, 825, 110));
  it('probed from inside its scroll view toward the flush edge (#12 at 9c7885e): accepted', () => {
    expect(verdict(P, 'fully', out(FLUSH, [UP_PROBE, UP_PROBE]))).toBeUndefined();
  });
  it('no swipe sent, a swipe dragging away from the edge, or one touching down outside its scroll view: red', () => {
    expect(verdict(P, 'fully', out(FLUSH))).toMatch(/^fully visible where it is partly-centre-in, after 0 swipe\(s\) that move nothing \(no swipe from inside its scroll view upper toward its bottom edge\)/);
    expect(verdict(P, 'fully', out(FLUSH, ['adb shell input swipe 540 697 540 788 300']))).toMatch(/\(no swipe from inside its scroll view upper toward its bottom edge\)/);
    expect(verdict(P, 'fully', out(FLUSH, ['adb shell input swipe 540 1200 540 1100 300']))).toMatch(/\(no swipe from inside its scroll view upper toward its bottom edge\)/);
  });
  it('an edge the truth does not show flush with its scroll view (the lab\'s scroll-bounded P runs past it): red', () => {
    expect(verdict(flush(rect(128, 798, 825, 90)), 'fully', out(FLUSH, [UP_PROBE, UP_PROBE]))).toMatch(/\(its bottom edge is not flush with its scroll view upper in the truth \(888 vs 908\)\)/);
    expect(verdict(P, 'fully', out(FLUSH.replace('its bottom edge', 'its top edge'), ['adb shell input swipe 540 400 540 500 300']))).toMatch(/its top edge is not flush/);
  });
});

// scroll-sticky-cut's R as captured (VA1): its piece cut at the merged sticky header pinned at its list's top, the stop's
// probe drags down from inside the list, toward the top edge — the edge the reply names lies on the header's bottom.
const PINNED_FLUSH =
  'Element id:"lab.edges.A" fully visible after 2 swipes; its top edge lies on the edge of container id:lab.edges.header (0,303 1080x154), pinned at its scroll container\'s (0,303 1080x1238) top and drawn after it, and 2 probe swipes toward it moved nothing — nothing of it is cut there';
const DOWN_PROBE = 'adb shell input swipe 540 600 540 777 300';

describe('R-fully on an edge flush under a header pinned in its scroll view (VA1): the truth bears out the edge at the chrome\'s inner edge', () => {
  const sticky = (header: Rect) =>
    expectations(
      'android',
      target('chrome-overlap:stickyHeader', { frame: rect(128, 391, 825, 176), visible: rect(128, 391, 825, 176), piece: rect(128, 457, 825, 110), scrollView: 'list' }),
      { ...CELL, screen: { width: 1080, height: 2220 }, scrollViews: { list: rect(0, 303, 1080, 1238) }, chrome: { stickyHeader: header } },
      'uiautomator',
    );
  it('its piece begins at the bottom of a chrome lying in its scroll view, flush with its top, and the probe drags toward it from inside the list: accepted', () => {
    expect(verdict(sticky(rect(0, 303, 1080, 154)), 'fully', out(PINNED_FLUSH, [DOWN_PROBE, DOWN_PROBE]))).toBeUndefined();
  });
  it('a chrome that ends short of the piece, or is not pinned at the list\'s top, bears out nothing: red; and no probe toward it: red', () => {
    expect(verdict(sticky(rect(0, 303, 1080, 140)), 'fully', out(PINNED_FLUSH, [DOWN_PROBE, DOWN_PROBE]))).toMatch(/\(its top edge is not flush with its scroll view list in the truth \(391 vs 303\)\)/);
    expect(verdict(sticky(rect(0, 320, 1080, 137)), 'fully', out(PINNED_FLUSH, [DOWN_PROBE, DOWN_PROBE]))).toMatch(/its top edge is not flush/);
    expect(verdict(sticky(rect(0, 303, 1080, 154)), 'fully', out(PINNED_FLUSH))).toMatch(/\(no swipe from inside its scroll view list toward its top edge\)/);
  });
  it('a chrome flush with the piece and the list\'s top but not lying in the list (wider than it), or beside the piece, not across its edge: red', () => {
    const narrow = (header: Rect) =>
      expectations(
        'android',
        target('chrome-overlap:stickyHeader', { frame: rect(128, 391, 825, 176), visible: rect(128, 391, 825, 176), piece: rect(128, 457, 825, 110), scrollView: 'list' }),
        { ...CELL, screen: { width: 1080, height: 2220 }, scrollViews: { list: rect(100, 303, 880, 1238) }, chrome: { stickyHeader: header } },
        'uiautomator',
      );
    expect(verdict(narrow(rect(100, 303, 880, 154)), 'fully', out(PINNED_FLUSH, [DOWN_PROBE, DOWN_PROBE]))).toBeUndefined();
    expect(verdict(narrow(rect(0, 303, 1080, 154)), 'fully', out(PINNED_FLUSH, [DOWN_PROBE, DOWN_PROBE]))).toMatch(/its top edge is not flush/);
    expect(verdict(narrow(rect(960, 303, 20, 154)), 'fully', out(PINNED_FLUSH, [DOWN_PROBE, DOWN_PROBE]))).toMatch(/its top edge is not flush/);
  });
  it('at the far edge (bottom), where src pins nothing, a chrome pinned at the list\'s bottom flush with the piece bears out nothing: red', () => {
    const footer = expectations(
      'android',
      target('chrome-overlap:stickyHeader', { frame: rect(128, 1300, 825, 176), visible: rect(128, 1300, 825, 176), piece: rect(128, 1300, 825, 110), scrollView: 'list' }),
      { ...CELL, screen: { width: 1080, height: 2220 }, scrollViews: { list: rect(0, 303, 1080, 1238) }, chrome: { footer: rect(0, 1410, 1080, 131) } },
      'uiautomator',
    );
    const reply = PINNED_FLUSH.replace('its top edge', 'its bottom edge').replace(') top and', ') bottom and');
    expect(verdict(footer, 'fully', out(reply, ['adb shell input swipe 540 1300 540 1123 300']))).toMatch(/its bottom edge is not flush/);
  });
});

describe('R-fully: fully: true never calls a cut target "visible" where it is, whatever it swiped', () => {
  const rs = rows(target('partly-centre-in', { visible: rect(51, 670, 300, 50) }));
  it.each([
    ['fully visible after 0 swipes (the notes #9, #12)', out(VISIBLE), 'fully visible where it is partly-centre-in, after 0 swipe(s) that move nothing: Element id:"lab.edges.A" visible after 0 swipes'],
    ['"visible after 1 swipe": a replayed tree never moves, so it stopped where it is', out('Element id:"lab.edges.A" visible after 1 swipe', [IDB_STROKE]), 'fully visible where it is partly-centre-in, after 1 swipe(s) that move nothing: Element id:"lab.edges.A" visible after 1 swipe'],
    ['stuck', out('ERROR: stuck'), undefined],
    // A stop claiming a flush probe, on a truth with no scroll view to bear it out: red.
    ['a flush probe claimed where the truth names no scroll view', out(FLUSH, [UP_PROBE, UP_PROBE]), /^fully visible where it is partly-centre-in, after 2 swipe\(s\) that move nothing \(no scroll view or visible part/],
  ])('%s', (_n, o, expected) => {
    if (expected instanceof RegExp) expect(verdict(rs, 'fully', o)).toMatch(expected);
    else expect(verdict(rs, 'fully', o)).toBe(expected);
  });
  it('asks toward the cut: down when its centre is below what shows, up when above', () => {
    const call = (t: TargetTruth) => rows(t).find((r) => r.verb === 'fully')!.call.args as { direction: string; fully: boolean };
    expect(call(target('partly-centre-in', { visible: rect(51, 670, 300, 30) }))).toMatchObject({ direction: 'down', fully: true });
    expect(call(target('partly-centre-in', { frame: rect(51, 80, 300, 64), visible: rect(51, 100, 300, 44) }))).toMatchObject({ direction: 'up', fully: true });
  });
});

describe('R-land: a Tapped point inside what shows, where a probe fired', () => {
  const visible = rect(51, 670, 300, 30);
  it.each([
    ['reached at its centre: Tapped inside', true, true, out(TAPPED, ['idb ui tap 201 685']), undefined],
    ['reached at its centre: Tapped outside what shows', true, true, out(TAPPED, ['idb ui tap 201 702']), 'Tapped outside what shows of it at (201,702): Tapped id:"lab.edges.A"'],
    ['reached at its centre: refused', true, true, out('ERROR: cut'), 'not tapped: ERROR: cut'],
    ['centre out, its piece fired: refused with nothing sent', true, false, out('ERROR: cut'), undefined],
    ['centre out, its piece fired: Tapped inside', true, false, out(TAPPED, ['idb ui tap 201 685']), undefined],
    ['centre out, its piece never fired: Tapped', false, false, out(TAPPED, ['idb ui tap 201 685']), 'Tapped where no probe fired it: Tapped id:"lab.edges.A"'],
    ['centre out: refused, but a tap sent', false, false, out('ERROR: cut', ['idb ui tap 201 685']), 'refused, but sent idb ui tap 201 685'],
    ['reached at its centre: Tapped with no tap sent', true, true, out(TAPPED), 'Tapped with no tap sent: Tapped id:"lab.edges.A"'],
    ['centre out, its piece fired: Tapped with no tap sent', true, false, out(TAPPED), 'Tapped with no tap sent: Tapped id:"lab.edges.A"'],
  ])('%s', (_n, fired, mustTap, o, expected) => {
    expect(landed(o, visible, fired, mustTap)).toBe(expected);
  });
  it('under chrome: R-land on its piece, by the second probe', () => {
    const t = target('under-chrome:tabBar', { frame: rect(51, 760, 300, 64), reached: false, piece: rect(51, 760, 300, 30), reachedAtPiece: true });
    expect(verdict(rows(t), 'tap', out(TAPPED, ['idb ui tap 201 775']))).toBeUndefined();
    expect(verdict(rows(t), 'tap', out(TAPPED, ['idb ui tap 201 792']))).toMatch(/^Tapped outside what shows of it at \(201,792\)/);
    expect(verdict(rows({ ...t, reachedAtPiece: false }), 'tap', out(TAPPED, ['idb ui tap 201 775']))).toMatch(/^Tapped where no probe fired it/);
  });
});

describe('R-band: refused, never measured, never reached where it is', () => {
  const band = target('nav-band', { frame: rect(51, 820, 300, 64), reached: false });
  const rs = expectations('android', band, CELL, 'uiautomator');
  it('Android\'s navigation band asks R-band whatever the probe did (ADR 0009 N-a)', () => {
    expect(says(expectations('android', { ...band, reached: true }, CELL, 'uiautomator')).map((x) => x.split(':')[1].trim())).toEqual(says(rs).map((x) => x.split(':')[1].trim()));
    expect(says(rs).map((x) => x.split(':')[1].trim())).toEqual(['R-band', 'fails (R-band', 'R-band']);
  });
  it('the tap refused with nothing sent, whatever its remedy', () => {
    expect(verdict(rs, 'tap', out('ERROR: under the navigation bar — scroll_until it first'))).toBeUndefined();
    expect(verdict(rs, 'tap', out('ERROR: pinned under the navigation bar'))).toBeUndefined();
    expect(verdict(rs, 'tap', out(TAPPED, ['adb shell input tap 201 852']))).toBe('Tapped: Tapped id:"lab.edges.A"');
  });
  it('where its probe fired the target (gesture navigation: the band is the app\'s), Tapped inside what shows of it, or refused with nothing sent', () => {
    const fired = expectations('android', { ...band, reached: true }, CELL, 'uiautomator');
    expect(verdict(fired, 'tap', out(TAPPED, ['adb shell input tap 201 852']))).toBeUndefined();
    expect(verdict(fired, 'tap', out('ERROR: under the navigation bar — scroll_until it first'))).toBeUndefined();
    expect(verdict(fired, 'tap', out(TAPPED, ['adb shell input tap 201 700']))).toMatch(/^Tapped outside what shows of it at \(201,700\)/);
  });
  it('the colour assert fails closed on the band (ADR 0001)', () => {
    expect(verdict(rs, 'colour', out(PASSED))).toMatch(/^passed on/);
  });
  it('the navigation band\'s colour by the mode recorded: under three buttons (the bar\'s) it fails closed; under gesture navigation (the app\'s: bands N seen in its own colour) a PASS on its own colour or a FAIL (ADR 0020)', () => {
    const three = expectations('android', band, { ...CELL, navigation: 'three-button' }, 'uiautomator');
    expect(verdict(three, 'colour', out(PASSED))).toMatch(/^passed on #43A047/);
    expect(verdict(three, 'colour', out(FAILED))).toBeUndefined();
    // Asked for the colour the screen shows there — the bar's — so that a pass means it measured the bar (#23).
    const bar = expectations('android', { ...band, seen: '#F4EAF7' }, { ...CELL, navigation: 'three-button' }, 'uiautomator').find((r) => r.verb === 'colour')!;
    expect(bar.call.args).toMatchObject({ asserts: [{ color: { expected: '#F4EAF7' } }] });
    expect(bar.says).toBe('fails (R-band: the navigation bar over it), asked for the colour the screen shows there (#F4EAF7)');
    const gesture = expectations('android', { ...band, reached: true }, { ...CELL, navigation: 'gesture' }, 'uiautomator');
    expect(gesture.find((r) => r.verb === 'colour')!.says).toBe('R-band (the navigation band under gesture navigation, the app\'s): passes on its own colour #43A047, or fails closed');
    expect(verdict(gesture, 'colour', out(PASSED))).toBeUndefined();
    expect(verdict(gesture, 'colour', out(FAILED))).toBeUndefined();
    expect(verdict(gesture, 'colour', out('ERROR: stuck'))).toBe('neither passed nor failed: ERROR: stuck');
    expect(verdict(gesture, 'colour', out('1/1 asserts FAILED\n✗ element id:"lab.edges.A" not found within 1000ms'))).toMatch(/^not in the tree: /);
    // The status band is the bar's in either mode: it fails closed.
    const status = expectations('android', target('status-band', { frame: rect(51, 10, 300, 64), reached: false }), { ...CELL, navigation: 'gesture' }, 'uiautomator');
    expect(verdict(status, 'colour', out(PASSED))).toMatch(/^passed on/);
  });
  it('a band target whose probe fired (iOS, below the bar\'s touch area) is not expected refused: Tapped inside it, or nothing sent', () => {
    const fired = rows(target('status-band', { frame: rect(51, 22, 300, 64), visible: rect(51, 22, 300, 64), reached: true }));
    expect(verdict(fired, 'tap', out(TAPPED, ['idb ui tap 201 54']))).toBeUndefined();
    expect(verdict(fired, 'tap', out('ERROR: under the status bar — scroll_until it first'))).toBeUndefined();
    expect(verdict(fired, 'tap', out(TAPPED, ['idb ui tap 201 100']))).toBe(`Tapped outside what shows of it at (201,100): ${TAPPED}`);
    expect(verdict(fired, 'tap', out('ERROR: refused', ['idb ui tap 201 54']))).toBe('refused, but sent idb ui tap 201 54');
  });
});

describe('R-dismiss and R-direction', () => {
  const r = dismissRow('ios', { tag: 'vs', id: 'lab.f.vs' }, { label: 'Transfer details', frame: rect(120, 60, 162, 22) });
  it('R-dismiss: the configured dismissal is tapped, inside its element', () => {
    expect(r.judge(out(TAPPED, ['idb ui tap 201 71', 'idb ui tap 201 700']))).toBeUndefined();
    // What covered the dismissal is read from the guard's own clause (replies.ts#dismissalCover), as the replies at
    // 5cff2ad (#7's toolbar) and 7542021 (#7's scroll view) say it — never from the advice, which names the
    // input-accessory toolbar whatever covered the dismissal.
    const refused = (cover: string) => `ERROR The soft keyboard covers id:"lab.f.vs": … and so was the input-accessory toolbar's Done … and none of the configured dismissals is usable on this screen (tap id:"lab.f.title": covered by ${cover}). Nothing was tapped`;
    expect(r.judge(out(refused('toolbar "Toolbar"')))).toMatch(/^no tap on the dismissal Transfer details \(refused for a toolbar\): ERROR The soft keyboard/);
    expect(r.judge(out(refused('scrollable')))).toMatch(/^no tap on the dismissal Transfer details \(refused for a scrollable\): ERROR The soft keyboard/);
    expect(r.judge(out('ERROR … the input-accessory toolbar\'s Done … nothing was tapped'))).toBe("no tap on the dismissal Transfer details: ERROR … the input-accessory toolbar's Done … nothing was tapped");
    expect(r.judge(out(TAPPED, ['idb ui tap 201 700']))).toBe('no tap on the dismissal Transfer details: Tapped id:"lab.edges.A"');
  });
  it('R-direction is live only: declared — asked of a target off what shows, never by the golden mode (golden-wiring.test.ts)', () => {
    const d = directionRow('ios', target('off-screen', { frame: rect(51, 908, 300, 64) }), CELL);
    expect(d.live).toMatch(/phase 5/);
    expect(d.call.args).toMatchObject({ direction: 'down' });
    for (const g of ['off-screen', 'outside-scroll-view'] as const) {
      expect(rows(target(g, { visible: null })).filter((x) => x.live !== undefined).map((x) => x.says)).toEqual(['R-direction: each stroke down brings it closer, and a stroke that does not turns back']);
    }
    for (const g of ['sliver', 'partly-centre-in', 'centre-out', 'status-band', 'nav-band', 'under-chrome:x', 'band-overlap:nav', 'chrome-overlap:x'] as const) {
      expect(rows(target(g, { visible: rect(51, 670, 300, 30) })).filter((x) => x.live !== undefined)).toEqual([]);
    }
  });
});

describe('a cell\'s averi.yaml variant (CellTruth.config)', () => {
  const rec = { id: 'r/x.wda.json', run: 'r', file: 'x.wda.json', platform: 'ios' as const, source: 'wda' as const, form: 'raw' as const, payload: '/dev/null' };
  const configs = replayConfigs();
  const configFor = configs.configFor;
  afterAll(() => configs.remove());
  it('without one, the config is what it always was', async () => {
    expect(JSON.parse(await readFile(await configFor(rec, undefined), 'utf8'))).toEqual({ app: { android: { package: 'differential.app' }, ios: { bundleId: 'differential.app', treeSource: 'wda' } } });
  });
  it('with one, merged over the platform\'s settings — a keyboardDismiss variant (#7, #19)', async () => {
    const c = JSON.parse(await readFile(await configFor(rec, undefined, { ios: { keyboardDismiss: [{ tap: 'text:"Transfer details"' }] }, android: { x: 1 } }), 'utf8'));
    expect(c).toEqual({ app: { android: { package: 'differential.app', x: 1 }, ios: { bundleId: 'differential.app', treeSource: 'wda', keyboardDismiss: [{ tap: 'text:"Transfer details"' }] } } });
  });
  it('the cell\'s variant wins over the differential\'s own dismissal variant: it is what the truth was captured under', async () => {
    const c = JSON.parse(await readFile(await configFor(rec, ['escape'], { ios: { keyboardDismiss: ['accessory'] } }), 'utf8'));
    expect(c.app.ios.keyboardDismiss).toEqual(['accessory']);
    expect(JSON.parse(await readFile(await configFor(rec, ['escape']), 'utf8')).app.ios.keyboardDismiss).toEqual(['escape']);
  });
});

describe('a replay\'s averi.yaml files (differential.ts#replayConfigs): one folder, removed when the replay ends', () => {
  const rec = { id: 'r/x.wda.json', run: 'r', file: 'x.wda.json', platform: 'ios' as const, source: 'wda' as const, form: 'raw' as const, payload: '/dev/null' };
  it('every file of one replay in one folder; remove takes the folder with them', async () => {
    const configs = replayConfigs();
    const first = await configs.configFor(rec, undefined);
    const second = await configs.configFor(rec, ['escape']);
    expect(dirname(second)).toBe(dirname(first));
    expect(second).not.toBe(first);
    await configs.remove();
    expect(existsSync(dirname(first))).toBe(false);
  });
  it('two replays, two folders: one replay\'s remove leaves the other\'s files', async () => {
    const a = replayConfigs();
    const b = replayConfigs();
    const fromA = await a.configFor(rec, undefined);
    const fromB = await b.configFor(rec, undefined);
    expect(dirname(fromA)).not.toBe(dirname(fromB));
    await a.remove();
    expect(existsSync(fromB)).toBe(true);
    await b.remove();
  });
  it('a replay that wrote no file removes nothing, and says nothing', async () => {
    await expect(replayConfigs().remove()).resolves.toBeUndefined();
  });
});

describe('R-overlap: a whole target, its centre clear, its edge under a band or the chrome past the slack', () => {
  // 51,600 300x200: the colour sampler reads its 12 %-inset rect, 87,624 228x152 — down to y 776.
  const overlapped = (tabTop: number) =>
    expectations('ios', target('chrome-overlap:tabBar', { frame: rect(51, 600, 300, 200), visible: rect(51, 600, 300, 200) }), { ...CELL, safeArea: undefined, chrome: { tabBar: rect(0, tabTop, 402, 874 - tabTop) } }, 'wda');
  it('the colour fails closed when what it samples is overlapped past the slack (ADR 0001, 0002); else passes on its own colour', () => {
    const colour = (tabTop: number) => overlapped(tabTop).find((r) => r.verb === 'colour')!;
    expect(colour(774).says).toMatch(/^R-overlap: passes/);
    expect(colour(774).judge(out(PASSED))).toBeUndefined();
    expect(colour(774).judge(out(FAILED))).toBe('failed: ✗ colour: covered');
    expect(colour(773).says).toBe('fails (R-overlap: tabBar over what it samples)');
    expect(colour(773).judge(out(PASSED))).toBe('passed on #43A047: All 1 asserts passed');
    expect(colour(773).judge(out(FAILED))).toBeUndefined();
  });
  it('the tap lands at its centre; the plain stop stops at once; fully: true does not', () => {
    const rs = overlapped(790);
    expect(verdict(rs, 'tap', out(TAPPED, ['idb ui tap 201 700']))).toBeUndefined();
    expect(verdict(rs, 'tap', out('ERROR: covered by tab bar'))).toBe('not tapped: ERROR: covered by tab bar');
    expect(verdict(rs, 'scroll_until', out(VISIBLE))).toBeUndefined();
    expect(verdict(rs, 'scroll_until', out('Element id:"lab.edges.A" visible after 1 swipe', [IDB_STROKE]))).toMatch(/^swiped 1×/);
    expect(verdict(rs, 'scroll_until', out('ERROR: stuck'))).toBe('stopped: ERROR: stuck');
    expect(verdict(rs, 'fully', out(VISIBLE))).toMatch(/^fully visible/);
    expect(verdict(rs, 'fully', out('ERROR: stuck under the tab bar'))).toBeUndefined();
  });
});

describe('an absent target (CellTruth.absent: the L7 carousels\' C, not composed at launch) — R-stroke and fully toward it (D59b, D52/D59\'s from-launch leg)', () => {
  // carousel-lazy on the averi_lab AVD: the carousel 66,380 948x234 inside the page, C right of the first card, no
  // frame and no node at launch. Batch-11's stroke (864,1110)→(216,1110) went over the page below the carousel; D59b's
  // (824,497)→(256,497) inside it.
  const cell: CellTruth = {
    cell: 'carousel-lazy',
    layer: 'none',
    device: 'averi_lab emulator, Android 13 (API 33)',
    screen: { width: 1080, height: 2220 },
    scale: 1,
    targets: [],
    safeArea: { top: 66, left: 0, bottom: 66, right: 0 },
    scrollViews: { page: rect(0, 0, 1080, 2220), carousel: rect(66, 380, 948, 234) },
    navigation: 'gesture',
  };
  const C: AbsentTarget = { tag: 'C', id: 'lab.carousel-lazy.C', color: '#D81B60', declared: 'open', scrollView: 'carousel', listed: { uiautomator: false }, toward: 'right' };
  const TREE = '<hierarchy><node scrollable="true" class="android.widget.ScrollView" bounds="[0,0][1080,2220]"><node scrollable="true" class="android.view.View" bounds="[66,380][1014,614]" /></node></hierarchy>';
  const NEVER = 'ERROR scroll_until id:"lab.carousel-lazy.C" failed after 2 swipes — element never appeared in the tree';
  const INSIDE = 'adb shell input swipe 824 497 256 497 300';
  const BELOW = 'adb shell input swipe 864 1110 216 1110 300';
  const rs = absentExpectations('android', C, cell, 'uiautomator', TREE);
  it('asks scroll_until and fully: true toward it (AbsentTarget.toward), by its identifier', () => {
    expect(says(rs)).toEqual([
      'scroll_until: R-absent, R-stroke: swipes right for it, every touch-down clear of the bands and the chrome and inside its scroll view carousel',
      'fully: R-absent, R-fully: fully: true never "visible" (it has no frame), swipes right for it, every touch-down clear of the bands and the chrome and inside its scroll view carousel',
    ]);
    expect(rs.map((r) => r.call.args)).toEqual([
      { platform: 'android', selector: 'id:"lab.carousel-lazy.C"', direction: 'right' },
      { platform: 'android', selector: 'id:"lab.carousel-lazy.C"', direction: 'right', fully: true },
    ]);
    expect(rs.map((r) => r.asks)).toEqual([
      { fully: false, holds: false },
      { fully: true, holds: false },
    ]);
  });
  it.each(['scroll_until', 'fully'])('%s: never found, its strokes inside the carousel along its axis — accepted (D59b)', (verb) => {
    expect(verdict(rs, verb, out(NEVER, [INSIDE, INSIDE]))).toBeUndefined();
  });
  it.each(['scroll_until', 'fully'])('%s: stroked over the page below the carousel (batch-11), or across its axis inside it, or not at all — red', (verb) => {
    expect(verdict(rs, verb, out(NEVER, [BELOW, BELOW]))).toBe(`touched down outside its scroll view carousel at (864,1110) (864,1110): ${NEVER}`);
    expect(verdict(rs, verb, out(NEVER, ['adb shell input swipe 540 600 540 400 300']))).toBe(`swiped across the x axis it scrolls right along, from (540,600): ${NEVER}`);
    expect(verdict(rs, verb, out(NEVER))).toBe(`no swipe: ${NEVER}`);
  });
  it('fully: "visible" is never right of a target with no frame, whatever it swiped', () => {
    const visible = 'Element id:"lab.carousel-lazy.C" fully visible after 1 swipe';
    expect(verdict(rs, 'fully', out(visible, [INSIDE]))).toBe(`fully visible though it has no frame, after 1 swipe(s) that move nothing: ${visible}`);
  });
  it('its scroll view not listed a scroller by the replayed tree (or no tree given): averi cannot see where it lies — the screen\'s region only', () => {
    for (const unlisted of [absentExpectations('android', C, cell, 'uiautomator', '<hierarchy><node scrollable="false" bounds="[66,380][1014,614]" /></hierarchy>'), absentExpectations('android', C, cell, 'uiautomator')]) {
      expect(unlisted[0].says).toBe('R-absent, R-stroke: swipes right for it, every touch-down clear of the bands and the chrome');
      expect(verdict(unlisted, 'scroll_until', out(NEVER, [BELOW, BELOW]))).toBeUndefined();
    }
  });
  it('listed by the replayed tree after all: a reply that never found it is no answer', () => {
    const listed = absentExpectations('android', { ...C, listed: { uiautomator: true } }, cell, 'uiautomator', TREE);
    expect(verdict(listed, 'scroll_until', out(NEVER, [INSIDE]))).toBe(`not in the tree: ${NEVER}`);
  });
  it('an absent entry with no direction (captured before AbsentTarget.toward): nothing asked', () => {
    expect(absentExpectations('android', { ...C, toward: undefined }, cell, 'uiautomator', TREE)).toEqual([]);
  });
});

describe('R-stroke of a FRAMED target its tree does not list: a touch-down beside its scroll view the tree lists a scroller passes only when the reply names that scroll view (D76)', () => {
  // scroll-bounded's O and F on Android: rows of `lower`, one of two vertical lists, unlisted by uiautomator — averi
  // cannot tell which list holds a row it never saw, so it strokes the largest (T6: holding the strokes inside `lower`
  // turned both rows red). Its exhausted stop names the listed scroll views the swipes did not go over: that is what
  // is held. Only a target laid out nowhere (CellTruth.absent) is held inside outright (absentExpectations, above).
  const cell: CellTruth = { ...CELL, chrome: {}, scrollViews: { list: rect(0, 380, 402, 180) } };
  const off = target('off-screen', { frame: rect(51, 908, 300, 64), reached: false, probe: [], visible: null, scrollView: 'list', listed: { uiautomator: false } });
  const NEVER = 'ERROR scroll_until id:"lab.edges.A" failed after 2 swipes — element never appeared in the tree';
  const NAMED = 'ERROR scroll_until id:"lab.edges.A" failed after 2 swipes (… the tree shows another scroll view that scrolls vertically, which the swipes did not go over: scrollable (0,380 402x180) — if the element lies in it, …) — element never appeared in the tree';
  const BESIDE = 'adb shell input swipe 201 699 201 175 300';
  const LISTED = '<hierarchy><node scrollable="true" bounds="[0,380][402,560]" /></hierarchy>';
  it('the list listed scrollable at its clip: a touch-down beside it is accepted when the reply names the list, red when it does not; one inside is accepted either way', () => {
    const rs = expectations('android', off, cell, 'uiautomator', LISTED);
    expect(rs.find((r) => r.verb === 'scroll_until')!.says).toBe('R-off, R-stroke: swipes down for it, every touch-down clear of the bands and the chrome and inside its scroll view list, or the reply names list (0,380 402x180)');
    expect(verdict(rs, 'scroll_until', out(NAMED, [BESIDE]))).toBeUndefined();
    // The rect quoted elsewhere — as the scroll view swiped — is not the list named as untried.
    const SWIPED = 'ERROR scroll_until id:"lab.edges.A" failed after 2 swipes (… the swipes went over the scroll view 0,380 402x180 only; the tree shows another scroll view that scrolls vertically, which the swipes did not go over: scrollable (0,600 402x180) — if the element lies in it, …) — element never appeared in the tree';
    expect(verdict(rs, 'scroll_until', out(SWIPED, [BESIDE]))).toMatch(/^touched down outside its scroll view list at \(201,699\), and the reply does not name it \(0,380 402x180\)/);
    const ELSEWHERE = 'ERROR scroll_until id:"lab.edges.A" failed after 2 swipes (… content exhausted, still loading, or the swipes were not taken) — element lies outside its scroll view scrollable (0,380 402x180)';
    expect(verdict(rs, 'scroll_until', out(ELSEWHERE, [BESIDE]))).toMatch(/^touched down outside its scroll view list at \(201,699\), and the reply does not name it/);
    // A label holding a dash does not end the clause: the list named after it is still named.
    const DASHED = 'ERROR scroll_until id:"lab.edges.A" failed after 2 swipes (… which the swipes did not go over: scrollable "A — B" (0,600 402x180), scrollable (0,380 402x180) — if the element lies in one of them, …) — element never appeared in the tree';
    expect(verdict(rs, 'scroll_until', out(DASHED, [BESIDE]))).toBeUndefined();
    // …nor after that clause's dash: another list named untried, this one quoted past it.
    expect(verdict(rs, 'scroll_until', out(`${SWIPED.slice(0, -' — element never appeared in the tree'.length)} — element lies outside its scroll view scrollable (0,380 402x180)`, [BESIDE]))).toMatch(/and the reply does not name it/);
    expect(verdict(rs, 'scroll_until', out(NEVER, [BESIDE]))).toBe(`touched down outside its scroll view list at (201,699), and the reply does not name it (0,380 402x180): ${NEVER}`);
    expect(verdict(rs, 'scroll_until', out(NEVER, ['adb shell input swipe 201 520 201 400 300']))).toBeUndefined();
  });
  it('a target the tree lists: held inside its scroll view outright — naming it is no excuse, averi saw where it lies', () => {
    const rs = expectations('android', { ...off, listed: { uiautomator: true } }, cell, 'uiautomator', LISTED);
    expect(rs.find((r) => r.verb === 'scroll_until')!.says).toBe('R-off, R-stroke: swipes down for it, every touch-down clear of the bands and the chrome and inside its scroll view list');
    expect(verdict(rs, 'scroll_until', out(NAMED, [BESIDE]))).toMatch(/^touched down outside its scroll view list at \(201,699\): ERROR/);
  });
  it('the list not listed a scroller (or no tree given): the screen\'s region only', () => {
    for (const rs of [expectations('android', off, cell, 'uiautomator', '<hierarchy><node scrollable="false" bounds="[0,380][402,560]" /></hierarchy>'), expectations('android', off, cell, 'uiautomator')]) {
      expect(rs.find((r) => r.verb === 'scroll_until')!.says).toBe('R-off, R-stroke: swipes down for it, every touch-down clear of the bands and the chrome');
      expect(verdict(rs, 'scroll_until', out(NEVER, [BESIDE]))).toBeUndefined();
    }
  });
});

describe('R-unfit: a target as wide as its scroll view, drawn cut by it, where the replayed tree tells that scroll view\'s axis — `fully: true` ends D52\'s `unfit` (T6d)', () => {
  // carousel-in-list-cut on averi_lab, as tests/interact/scroll-carousel-unfit-cell.test.ts pins it: the carousel
  // 66,380 948x234 (a HorizontalScrollView), C 948 wide at 44 — cut 22 px at the clip's left edge, both sides on the
  // screen, listed whole. Each condition is src's (scroll-read.ts#unfitAlong); a fixture breaking one keeps R-fully.
  const CAROUSEL = rect(66, 380, 948, 234);
  const cell: CellTruth = {
    cell: 'carousel-in-list-cut',
    layer: 'none',
    device: 'averi_lab emulator, Android 13 (API 33)',
    screen: { width: 1080, height: 2220 },
    scale: 1,
    targets: [],
    safeArea: { top: 66, left: 0, bottom: 66, right: 0 },
    scrollViews: { page: rect(0, 0, 1080, 2220), carousel: CAROUSEL },
    navigation: 'gesture',
  };
  const C_ID = 'lab.carousel-in-list-cut.C';
  const C = (frame: Rect, over: Partial<TargetTruth> = {}): TargetTruth => ({
    tag: 'C',
    id: C_ID,
    color: '#D81B60',
    declared: 'open',
    frame,
    reached: true,
    probe: [],
    drawn: 1,
    seen: '#D81B60',
    geometry: 'partly-centre-in',
    visible: rect(Math.max(frame.x, 66), 380, Math.min(frame.x + frame.width, 1014) - Math.max(frame.x, 66), 234),
    scrollView: 'carousel',
    ...over,
  });
  const bounds = (r: Rect) => `[${r.x},${r.y}][${r.x + r.width},${r.y + r.height}]`;
  /** A replayed dump: the page, `scrollers` (class and rect), C listed at `listed` (none: not listed). */
  const dump = (listed: Rect | undefined, scrollers: readonly [string, Rect][] = [['android.widget.HorizontalScrollView', CAROUSEL]]) =>
    `<hierarchy><node scrollable="true" class="android.widget.ScrollView" bounds="[0,0][1080,2220]">${scrollers
      .map(([cls, r]) => `<node scrollable="true" class="${cls}" bounds="${bounds(r)}" />`)
      .join('')}${listed === undefined ? '' : `<node resource-id="${C_ID}" class="android.view.View" clickable="true" bounds="${bounds(listed)}" />`}</node></hierarchy>`;
  const AT_44 = rect(44, 380, 948, 234);
  /** The `fully` row of C at `frame`, listed there, over `tree` (null: none given). */
  const fullyOf = (t: TargetTruth, tree: string | null = dump(t.frame), source: 'uiautomator' | 'wda' | 'idb' = 'uiautomator', c: CellTruth = cell) =>
    expectations('android', t, c, source, tree ?? undefined).find((r) => r.verb === 'fully')!;
  const UNFIT =
    'ERROR scroll_until id:"lab.carousel-in-list-cut.C" failed after 0 swipes — element is in the viewport but CLIPPED at left: 98% of it is drawn, and it is 948 wide (tree units), as wide as its scroll view scrollable (66,380 948x234): fully: true holds at one exact scroll offset only, which no swipe can be aimed at — drop fully: true, or accept what it shows. Last rect {"x":44,"y":380,"width":948,"height":234} in a 1080x2220 viewport';

  it('asks fully: true toward the cut side (left), by its identifier — the key\'s verb stays `fully`', () => {
    const r = fullyOf(C(AT_44));
    expect(r.says).toBe('R-unfit: fully: true on a target as wide as its scroll view carousel, cut at its left edge, ends `unfit` (D52)');
    expect(r.call.args).toEqual({ platform: 'android', selector: 'id:"lab.carousel-in-list-cut.C"', direction: 'left', fully: true });
    expect(r.asks).toEqual({ fully: true, holds: false });
  });

  it('cut at the right edge: asked right', () => {
    expect(fullyOf(C(rect(88, 380, 948, 234))).call.args).toMatchObject({ direction: 'right', fully: true });
  });

  it('`unfit` on the first read (no swipe), with no inferred-axis clause: ok; anything else red, the reply\'s kind said', () => {
    const r = fullyOf(C(AT_44));
    expect(r.judge(out(UNFIT))).toBeUndefined();
    expect(r.judge(out('ERROR scroll_until id:"lab.carousel-in-list-cut.C" failed after 6 swipes — stuck'))).toBe(
      'not unfit (other), after 0 swipe(s): ERROR scroll_until id:"lab.carousel-in-list-cut.C" failed after 6 swipes — stuck',
    );
    const visible = 'Element id:"lab.carousel-in-list-cut.C" fully visible after 0 swipes';
    expect(r.judge(out(visible))).toBe(`not unfit (fully-visible), after 0 swipe(s): ${visible}`);
    const inferred = UNFIT.replace('scrollable (66,380 948x234)', 'scrollable (66,380 948x234) (the tree does not say which way it scrolls: the swipes over it did)');
    expect(r.judge(out(inferred))).toMatch(/^unfit by an inferred axis, though the tree tells it: ERROR scroll_until /);
  });

  it('`unfit` after a swipe is red: a replayed tree never moves, so D52 holds on the first read', () => {
    const after = UNFIT.replace('after 0 swipes', 'after 1 swipe');
    expect(fullyOf(C(AT_44)).judge(out(after, ['adb shell input swipe 300 497 800 497 300']))).toMatch(/^unfit after 1 swipe\(s\), not on the first read: ERROR scroll_until /);
  });

  it('R-fully, not R-unfit, where the tree tells no axis (a LazyRow\'s android.view.View), lists no scroller there, gives no tree, or the source is not uiautomator', () => {
    for (const r of [
      fullyOf(C(AT_44), dump(AT_44, [['android.view.View', CAROUSEL]])),
      fullyOf(C(AT_44), dump(AT_44, [])),
      fullyOf(C(AT_44), null),
      fullyOf(C(AT_44), JSON.stringify({ value: { type: 'ScrollView', rect: CAROUSEL } }), 'wda'),
    ]) {
      expect(r.says).toMatch(/^R-fully:/);
    }
  });

  it('a vertical scroll view the tree tells does not make a horizontal cut unfit (no cross-axis unfit)', () => {
    expect(fullyOf(C(AT_44), dump(AT_44, [['android.widget.ScrollView', CAROUSEL]])).says).toMatch(/^R-fully:/);
  });

  it('R-fully where the card has room (900 wide), runs past the screen (a side unknown, D17), or is not cut by its scroll view', () => {
    expect(fullyOf(C(rect(44, 380, 900, 234))).says).toMatch(/^R-fully:/);
    expect(fullyOf(C(rect(540, 380, 948, 234))).says).toMatch(/^R-fully:/);
    expect(fullyOf(C(rect(-20, 380, 948, 234))).says).toMatch(/^R-fully:/);
    expect(fullyOf(C(AT_44, { scrollView: 'page' })).says).toMatch(/^R-fully:/);
  });

  it('wider than its clip, cut on both sides: the deeper cut names the side, the left on a tie', () => {
    expect(fullyOf(C(rect(56, 380, 968, 234))).call.args).toMatchObject({ direction: 'left', fully: true });
    expect(fullyOf(C(rect(60, 380, 968, 234))).call.args).toMatchObject({ direction: 'right', fully: true });
    expect(fullyOf(C(rect(50, 380, 968, 234))).call.args).toMatchObject({ direction: 'left', fully: true });
  });

  it('within FIT_ROOM_PX: a card 1 px narrower than its clip is still unfit; 2 px narrower is not', () => {
    expect(fullyOf(C(rect(44, 380, 947, 234))).says).toMatch(/^R-unfit:/);
    expect(fullyOf(C(rect(44, 380, 946, 234))).says).toMatch(/^R-fully:/);
  });

  it('(listed) the tree must list it whole, where its frame lies (within a pixel): listed cut flush to the clip, or not at all, keeps R-fully', () => {
    expect(fullyOf(C(AT_44), dump(rect(45, 381, 947, 233))).says).toMatch(/^R-unfit:/);
    expect(fullyOf(C(AT_44), dump(rect(66, 380, 926, 234))).says).toMatch(/^R-fully:/);
    expect(fullyOf(C(AT_44), dump(undefined)).says).toMatch(/^R-fully:/);
  });

  it('(drawn) an outer scroll view cutting the clip along the axis leaves the card more room once it moves: R-fully', () => {
    const outer = rect(200, 0, 1000, 2220);
    const c = { ...cell, scrollViews: { ...cell.scrollViews, outer } };
    expect(fullyOf(C(AT_44), dump(AT_44), 'uiautomator', c).says).toMatch(/^R-fully:/);
    // One that holds the clip whole along x cuts nothing there.
    const whole = { ...cell, scrollViews: { ...cell.scrollViews, outer: rect(0, 300, 1080, 400) } };
    expect(fullyOf(C(AT_44), dump(AT_44), 'uiautomator', whole).says).toMatch(/^R-unfit:/);
  });

  it('(room-giver) the smallest of its scroll views along the axis gives the room, and its axis must be told: told only at a larger one, R-fully', () => {
    // An enclosing scroll view scrolled so it cuts the carousel to 200–1000: 800 px of room, smaller than the clip's.
    const outer = rect(200, 300, 800, 400);
    const c = { ...cell, scrollViews: { ...cell.scrollViews, outer } };
    expect(fullyOf(C(AT_44), dump(AT_44), 'uiautomator', c).says).toMatch(/^R-fully:/);
    const told = dump(AT_44, [['android.widget.HorizontalScrollView', CAROUSEL], ['android.widget.HorizontalScrollView', outer]]);
    expect(fullyOf(C(AT_44), told, 'uiautomator', c).says).toMatch(/^R-unfit:/);
  });

  it('(room-giver) a scroll view inside its clip (one it holds, not one holding it) is none of its scroll views', () => {
    const inner = rect(66, 380, 500, 234);
    const c = { ...cell, scrollViews: { ...cell.scrollViews, inner } };
    expect(fullyOf(C(AT_44), dump(AT_44), 'uiautomator', c).call.args).toMatchObject({ direction: 'left', fully: true });
  });

  it('(bands) the system bands do not cut its drawn frame: src judges unfitAlong in the panel as built (bands and all, the keyboard line its only cut), the bands after, as a region', () => {
    // A vertical list 1800–2220, under the 66-px navigation band (2154–2220); a row as tall as it, cut 10 at its top,
    // both its sides on the screen: as tall as its list, unfit — asked up — though the band lies over its foot.
    const list = rect(0, 1800, 1080, 420);
    const c = { ...cell, scrollViews: { ...cell.scrollViews, list } };
    const row = rect(0, 1790, 1080, 420);
    const t = C(row, { scrollView: 'list', visible: rect(0, 1800, 1080, 420) });
    expect(fullyOf(t, dump(row, [['android.widget.ScrollView', list]]), 'uiautomator', c).call.args).toMatchObject({ direction: 'up', fully: true });
  });

  it('vertical first, then horizontal, as unfitAlong: cut on both axes, the tree telling only the horizontal one — asked left', () => {
    const both = rect(44, 370, 948, 234);
    expect(fullyOf(C(both, { visible: rect(66, 380, 926, 224) })).call.args).toMatchObject({ direction: 'left', fully: true });
    expect(fullyOf(C(both, { visible: rect(66, 380, 926, 224) }), dump(both, [['android.widget.ScrollView', CAROUSEL]])).call.args).toMatchObject({ direction: 'up', fully: true });
  });
});
