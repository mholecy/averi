import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import {
  compareRectParity,
  evaluateRectAssert,
  formatRectParity,
  rectAnchorsCompared,
  rectParityVerdict,
  validateRectContract,
} from '../../src/verify/rect-parity.js';
import { parseLayoutContract, problemsThrownBy, type LayoutContract } from '../../src/verify/layout-contract.js';
import { windowWidth } from '../../src/verify/scale.js';
import type { DeviceScreen, Platform, Rect, UiNode } from '../../src/adapters/types.js';
import { thrownBy } from '../helpers/thrown-by.js';

const screenOf = (tree: UiNode): DeviceScreen | undefined =>
  tree.rect.width > 0 && tree.rect.height > 0 ? { width: tree.rect.width, height: tree.rect.height } : undefined;

const compare = (
  c: LayoutContract,
  trees: Partial<Record<Platform, UiNode>>,
  screens: Partial<Record<Platform, DeviceScreen>> = {},
) =>
  compareRectParity(
    c,
    Object.fromEntries(
      Object.entries(trees).map(([p, tree]) => [
        p,
        { tree, window: windowWidth(tree, screens[p as Platform] ?? screenOf(tree)) },
      ]),
    ),
  );

const assertRect = (
  rect: Rect,
  expected: Parameters<typeof evaluateRectAssert>[1],
  tree: UiNode,
  screen: DeviceScreen | undefined = screenOf(tree),
) => evaluateRectAssert(rect, expected, windowWidth(tree, screen));

const assertRectUnwitnessed = (rect: Rect, expected: Parameters<typeof evaluateRectAssert>[1], tree: UiNode) =>
  evaluateRectAssert(rect, expected, windowWidth(tree));

const S = 1080 / 393;
const px = (v: number): number => Math.round(v * S);

const n = (partial: Partial<UiNode>): UiNode => ({
  role: 'other',
  label: null,
  identifier: null,
  value: null,
  rect: { x: 0, y: 0, width: 0, height: 0 },
  children: [],
  ...partial,
});

const root = (width: number, height: number, children: UiNode[], x = 0): UiNode =>
  n({ role: 'container', rect: { x, y: 0, width, height }, children });

const leaf = (id: string, x: number, y: number, w: number, h: number): UiNode =>
  n({ identifier: id, rect: { x, y, width: w, height: h } });

const contract = (): LayoutContract => ({
  screen: 'test.screen',
  tolerance_pct: 2.0,
  figma_frame_width: 393,
  anchors: [
    { id: 'header', x: 24, y: 100, w: 345, h: 60 },
    { id: 'card', x: 24, y: 180, w: 345, h: 129 },
  ],
});

const androidTree = (): UiNode =>
  root(1080, 2400, [
    leaf('header', px(24), px(100), px(345), px(60)),
    leaf('card', px(24), px(180), px(345), px(129)),
  ]);

const iosTree = (): UiNode =>
  root(393, 852, [leaf('header', 24, 100, 345, 60), leaf('card', 24, 180, 345, 129)]);

const findAnchorRect = (tree: UiNode, id: string): UiNode => {
  const hit = tree.children.find((c) => c.identifier === id);
  if (!hit) throw new Error(`fixture has no ${id}`);
  return hit;
};

describe('compareRectParity — normalization and width inference', () => {
  it('matched geometry across different screen widths passes (all deltas in % of width)', () => {
    const r = compare(contract(), { android: androidTree(), ios: iosTree() });
    expect(r.findings).toEqual([]);
    expect(r.missing).toEqual([]);
    expect(r.pass).toBe(true);
    expect(r.tolerancePct).toBe(2.0);
  });

  it('screen width comes from the widest rect in the WHOLE tree, not from id-bearing nodes', () => {
    const r = compare(contract(), { android: androidTree(), ios: iosTree() });
    expect(r.widths).toEqual([
      { platform: 'android', width: 1080 },
      { platform: 'ios', width: 393 },
    ]);
    expect(windowWidth(androidTree(), { width: 1080, height: 2400 })).toEqual({ width: 1080 });
  });

  it('names an iOS device wider than the Figma frame by >5% as WIDTH BIAS, once, above the table', () => {
    const r = compare(
      { screen: 't', figma_frame_width: 375, anchors: [{ id: 'header', x: 24 }] },
      { ios: root(402, 874, [leaf('header', 24, 100, 354, 60)]) },
    );
    const out = formatRectParity(r);
    expect(out).toContain('ios 402 pt vs figma frame 375 pt (+7.2%)');
    expect(out).toContain('WIDTH-BIASED, not drift');
  });

  it('prints NO width-bias note when figma_frame_width was inferred from anchor w — that is not a frame', () => {
    const r = compare(
      { screen: 't', anchors: [{ id: 'header', x: 24, w: 327 }] },
      { android: androidTree(), ios: root(402, 874, [leaf('header', 24, 100, 354, 60)]) },
    );
    expect(r.frameWidthDeclared).toBe(false);
    expect(formatRectParity(r)).not.toContain('WIDTH-BIASED');
    expect(formatRectParity(r)).toContain('inferred from the widest anchor');
  });

  it('with android in the run, the width-bias note says android cannot be judged the same way', () => {
    const r = compare(
      { screen: 't', figma_frame_width: 375, anchors: [{ id: 'header', x: 24 }] },
      { android: androidTree(), ios: root(402, 874, [leaf('header', 24, 100, 354, 60)]) },
    );
    expect(formatRectParity(r)).toContain('android cannot be judged this way');
  });

  it('prints no width-bias note when the device matches the frame', () => {
    const out = formatRectParity(compare(contract(), { android: androidTree(), ios: iosTree() }));
    expect(out).not.toContain('WIDTH-BIASED');
  });

  it('fails the table closed on a filtered tree (widest rect starts inset) — a CONTENT width reaches no verdict', () => {
    const filtered = root(1000, 2400, [leaf('header', px(24), px(100), px(345), px(60))], 40);
    const message = thrownBy(() =>
      compare({ screen: 't', figma_frame_width: 393, anchors: [{ id: 'header', x: 24 }] }, { android: filtered }),
    );
    expect(message).toMatch(/^rect parity: android: screen width 1040 is a CONTENT width/);
    expect(message).toContain('app.ios.treeSource: wda');
    expect(message).toMatch(/; failing closed\.$/);
  });

  it('fails the whole table when ONE platform\'s width is refused, rather than a verdict over the other', () => {
    const filtered = root(1000, 2400, [leaf('header', px(24), px(100), px(345), px(60))], 40);
    expect(() =>
      compare(contract(), { android: filtered, ios: iosTree() }),
    ).toThrow(/^rect parity: android: screen width 1040 is a CONTENT width/);
  });

  it('prints what the device screen witnessed above the table: a window narrower than the screen', () => {
    const r = compare(contract(), { android: androidTree(), ios: iosTree() }, {
      ios: { width: 786, height: 1704 },
    });
    expect(r.widths).toEqual([
      { platform: 'android', width: 1080 },
      { platform: 'ios', width: 393, note: expect.stringMatching(/^window 393 wide on a 786x1704 DEVICE screen/) },
    ]);
    expect(formatRectParity(r)).toMatch(/\n {2}! ios: window 393 wide on a 786x1704 DEVICE screen/);
    expect(r.pass).toBe(true);
  });

  it('refuses a window WIDER than the device screen — a node that is not the window was counted as it', () => {
    const pixelScale = root(1179, 2556, [leaf('header', 72, 300, 1035, 180), leaf('card', 72, 540, 1035, 387)]);
    expect(() =>
      compare(contract(), { ios: pixelScale }, { ios: { width: 393, height: 852 } }),
    ).toThrow(/^rect parity: ios: the tree's window is 1179 wide but the 393x852 device screen is 393 on the short side/);
  });

  it('falls back to the widest anchor w when figma_frame_width is not declared', () => {
    const c = contract();
    delete c.figma_frame_width;
    const r = compare(c, { android: androidTree(), ios: iosTree() });
    expect(r.frameWidth).toBe(345);
  });

  it('single-platform + no normalizable frame width throws instead of a vacuous pass', () => {
    const c: LayoutContract = { screen: 't', anchors: [{ id: 'header', x: 24 }] };
    expect(() => compare(c, { android: androidTree() })).toThrow(/figma_frame_width/);
  });

  it('two-platform + no frame width still compares android-vs-ios (no throw)', () => {
    const c: LayoutContract = { screen: 't', anchors: [{ id: 'pill', x: 24 }] };
    const android = root(1080, 2400, [leaf('pill', px(24), 300, px(345), px(60))]);
    const ios = root(393, 852, [leaf('pill', 44, 110, 345, 60)]);
    const r = compare(c, { android, ios });
    expect(r.frameWidth).toBe(0);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ anchor: 'pill', field: 'x', comparison: 'android-vs-ios' });
  });
});

describe('compareRectParity — finding semantics', () => {
  it('a 46-vs-24pt margin FAILS at 2% tolerance (the card-run bug)', () => {
    const android = androidTree();
    findAnchorRect(android, 'card').rect.x = px(46);
    const r = compare(contract(), { android, ios: iosTree() });
    expect(r.pass).toBe(false);
    const x = r.findings.filter((f) => f.anchor === 'card' && f.field === 'x');
    expect(x.map((f) => f.comparison).sort()).toEqual(['android-vs-contract', 'android-vs-ios']);
    for (const f of x) expect(f.delta).toBeCloseTo(5.6, 1);
    expect(x[0].android).toBe(px(46));
    expect(x[0].contract).toBe(24);
  });

  it('a 1.81-vs-1.60 aspect ratio FAILS at 2% tolerance even without contract h', () => {
    const c: LayoutContract = { screen: 't', figma_frame_width: 393, anchors: [{ id: 'card', x: 24, w: 345 }] };
    const android = root(1080, 2400, [leaf('card', px(24), 300, px(345), 524)]);
    const ios = root(393, 852, [leaf('card', 24, 110, 345, 216)]);
    const r = compare(c, { android, ios });
    const aspect = r.findings.find((f) => f.field === 'aspect');
    expect(aspect).toBeDefined();
    expect(aspect).toMatchObject({ anchor: 'card', comparison: 'android-vs-ios' });
    expect(aspect?.delta).toBeCloseTo(11.7, 1);
    expect(formatRectParity(r)).toContain('<-- ASPECT');
  });

  it('aspect: false silences the shape row for an anchor whose height the platforms derive differently', () => {
    // Android's accessibility touch-target floor inflates the header's box to 48 dp; iOS keeps 44 pt.
    const anchors = [{ id: 'section', x: 24, w: 345, aspect: false }];
    const c: LayoutContract = { screen: 't', figma_frame_width: 393, anchors };
    const android = root(1080, 2400, [leaf('section', px(24), 300, px(345), 132)]);
    const ios = root(402, 852, [leaf('section', 24, 110, 354, 44)]);
    const r = compare(c, { android, ios });
    expect(r.findings.filter((f) => f.field === 'aspect')).toEqual([]);
    const aspectRow = r.entries.find((e) => e.kind === 'field' && e.field === 'aspect');
    expect(aspectRow).toMatchObject({ android: 948 / 132, ios: 354 / 44, aspectOptOut: true });
    expect(aspectRow?.kind === 'field' && aspectRow.dAi).toBeUndefined();
    const out = formatRectParity(r);
    expect(out).toContain('7.182');
    expect(out).toContain('8.045');
    expect(out).toContain('opt-out');
    expect(out).not.toContain('<-- ASPECT');
  });

  it('THE NEGATIVE HALF: omitting h alone does NOT silence it — the 1.81-vs-1.60 bug still fails', () => {
    const c: LayoutContract = { screen: 't', figma_frame_width: 393, anchors: [{ id: 'card', x: 24, w: 345 }] };
    const android = root(1080, 2400, [leaf('card', px(24), 300, px(345), 524)]);
    const ios = root(393, 852, [leaf('card', 24, 110, 345, 216)]);
    const r = compare(c, { android, ios });
    expect(r.findings.find((f) => f.field === 'aspect')?.delta).toBeCloseTo(11.7, 1);
  });

  it('aspect: true is not an opt-out — only an explicit false is', () => {
    const c: LayoutContract = {
      screen: 't',
      figma_frame_width: 393,
      anchors: [{ id: 'card', x: 24, w: 345, aspect: true }],
    };
    const android = root(1080, 2400, [leaf('card', px(24), 300, px(345), 524)]);
    const ios = root(393, 852, [leaf('card', 24, 110, 345, 216)]);
    expect(compare(c, { android, ios }).findings.some((f) => f.field === 'aspect')).toBe(true);
  });

  it('tolerance_aspect_pct is a SEPARATE threshold and defaults to tolerance_pct', () => {
    const anchors = [{ id: 'card', x: 24, w: 345 }];
    const android = root(1080, 2400, [leaf('card', px(24), 300, px(345), 524)]);
    const ios = root(393, 852, [leaf('card', 24, 110, 345, 216)]);
    const dflt: LayoutContract = { screen: 't', figma_frame_width: 393, anchors };
    expect(compare(dflt, { android, ios }).findings.some((f) => f.field === 'aspect')).toBe(true);
    const loose: LayoutContract = { ...dflt, tolerance_aspect_pct: 15 };
    const r = compare(loose, { android, ios });
    expect(r.findings.some((f) => f.field === 'aspect')).toBe(false);
    expect(r.tolerancePct).toBe(2.0);
  });

  it('PRINTS the threshold it ENFORCED — a differing aspect tolerance appears everywhere', () => {
    const c: LayoutContract = {
      screen: 't',
      figma_frame_width: 393,
      tolerance_aspect_pct: 15,
      anchors: [{ id: 'card', x: 24, w: 345 }],
    };
    const android = root(1080, 2400, [leaf('card', px(24), 300, px(345), 524)]);
    const ios = root(393, 852, [leaf('card', 24, 110, 345, 216)]);
    const r = compare(c, { android, ios });
    expect(r.aspectTolerancePct).toBe(15);
    expect(formatRectParity(r)).toContain('aspect: 15.00% ratio spread');
    const only: LayoutContract = {
      screen: 't',
      figma_frame_width: 393,
      tolerance_aspect_pct: 5,
      anchors: [{ id: 'section', x: 24, w: 345 }],
    };
    const a2 = root(1080, 2400, [leaf('section', px(24), 300, 948, 132)]);
    const i2 = root(402, 852, [leaf('section', 24, 110, 354, 44)]);
    const aspectOnly = compare(only, { android: a2, ios: i2 });
    expect(aspectOnly.findings.map((f) => f.field)).toEqual(['aspect']);
    expect(rectParityVerdict(aspectOnly)).toContain('OVER 5.00% ratio spread');
    expect(rectParityVerdict(aspectOnly)).not.toContain('2.00%');
    expect(formatRectParity(aspectOnly)).toContain('OVER 5.00% ratio spread');
  });

  it('names BOTH thresholds when findings were judged at each', () => {
    const c: LayoutContract = {
      screen: 't',
      figma_frame_width: 393,
      tolerance_aspect_pct: 5,
      anchors: [{ id: 'card', x: 24, w: 345 }],
    };
    const android = root(1080, 2400, [leaf('card', px(46), 300, px(345), 524)]);
    const ios = root(393, 852, [leaf('card', 24, 110, 345, 216)]);
    const v = rectParityVerdict(compare(c, { android, ios }));
    expect(v).toContain('2.00% of width / 5.00% ratio spread');
  });

  it('stays on ONE number while the two tolerances agree — existing reports are unchanged', () => {
    const c = contract();
    const r = compare(c, { android: androidTree(), ios: iosTree() });
    expect(r.aspectTolerancePct).toBe(r.tolerancePct);
    expect(formatRectParity(r)).not.toContain('ratio spread');
    expect(rectParityVerdict(r)).toContain('WITHIN TOLERANCE (2.00%)');
  });

  it('does NOT announce an aspect tolerance that judged nothing', () => {
    const c: LayoutContract = {
      screen: 't',
      figma_frame_width: 393,
      tolerance_aspect_pct: 15,
      anchors: [{ id: 'section', x: 24, w: 345, aspect: false }],
    };
    const android = root(1080, 2400, [leaf('section', px(24), 300, 948, 132)]);
    const ios = root(402, 852, [leaf('section', 24, 110, 354, 44)]);
    const r = compare(c, { android, ios });
    expect(r.pass).toBe(true);
    expect(formatRectParity(r)).not.toContain('15.00%');
    expect(rectParityVerdict(r)).toBe('rect parity: WITHIN TOLERANCE (2.00%) on all 1 anchor(s).');
  });

  it('qualifies the width number once a second threshold is in play', () => {
    const c: LayoutContract = {
      screen: 't',
      figma_frame_width: 393,
      tolerance_aspect_pct: 15,
      anchors: [{ id: 'card', x: 24, w: 345 }],
    };
    const android = root(1080, 2400, [leaf('card', px(46), 300, px(345), 524)]);
    const ios = root(393, 852, [leaf('card', 24, 110, 345, 524 / (1080 / 393))]);
    const v = rectParityVerdict(compare(c, { android, ios }));
    expect(v).toContain('OVER 2.00% of width');
    expect(v).not.toContain('ratio spread');
  });

  it('rejects a tolerance_aspect_pct that is not a positive number, naming the field', () => {
    const c: LayoutContract = {
      screen: 't',
      figma_frame_width: 393,
      tolerance_aspect_pct: 0,
      anchors: [{ id: 'card', x: 24, w: 345 }],
    };
    const android = root(1080, 2400, [leaf('card', px(24), 300, px(345), 524)]);
    const ios = root(393, 852, [leaf('card', 24, 110, 345, 216)]);
    expect(() => compare(c, { android, ios })).toThrow(/tolerance_aspect_pct/);
  });

  it('absolute y is NEVER a finding source — both anchors shifted 10% stay a pass', () => {
    const android = androidTree();
    for (const id of ['header', 'card']) findAnchorRect(android, id).rect.y += 108;
    const r = compare(contract(), { android, ios: iosTree() });
    expect(r.pass).toBe(true);
    expect(r.findings).toEqual([]);
    const yRow = r.entries.find((e) => e.kind === 'field' && e.anchor === 'header' && e.field === 'y');
    expect(yRow?.kind === 'field' && yRow.dAc).toBeCloseTo(10.0, 1);
  });

  it('vertical position IS judged via gap-to-previous — one anchor shifted 5% is a gap finding', () => {
    const android = androidTree();
    findAnchorRect(android, 'card').rect.y += 54;
    const r = compare(contract(), { android, ios: iosTree() });
    expect(r.pass).toBe(false);
    expect(r.findings.some((f) => f.field === 'y')).toBe(false);
    const gaps = r.findings.filter((f) => f.field === 'gap');
    expect(gaps.map((f) => f.comparison).sort()).toEqual(['android-vs-contract', 'android-vs-ios']);
    for (const f of gaps) {
      expect(f.anchor).toBe('header -> card');
      expect(f.delta).toBeCloseTo(5.0, 1);
    }
  });

  it('omitted contract fields are compared platform-to-platform only', () => {
    const c: LayoutContract = { screen: 't', figma_frame_width: 393, anchors: [{ id: 'pill' }] };
    const android = root(1080, 2400, [leaf('pill', px(24), 300, px(345), px(60))]);
    const ios = root(393, 852, [leaf('pill', 44, 110, 345, 60)]);
    const r = compare(c, { android, ios });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ anchor: 'pill', field: 'x', comparison: 'android-vs-ios' });
    expect(r.findings[0].contract).toBeUndefined();
    expect(r.findings.some((f) => f.comparison.includes('contract'))).toBe(false);
  });

  it('skips the aspect comparison when either ratio is degenerate (zero width or height)', () => {
    const c: LayoutContract = { screen: 't', figma_frame_width: 393, anchors: [{ id: 'divider' }] };
    const android = root(1080, 2400, [leaf('divider', px(24), 300, 0, px(60))]);
    const ios = root(393, 852, [leaf('divider', 24, 110, 345, 60)]);
    const r = compare(c, { android, ios });
    expect(r.entries.some((e) => e.kind === 'field' && e.field === 'aspect')).toBe(false);
    expect(r.findings.every((f) => Number.isFinite(f.delta))).toBe(true);
  });

  it('respects contract tolerance_pct: default 2.0 when unset, the contract\'s value when set', () => {
    const c = contract();
    delete c.tolerance_pct;
    const android = androidTree();
    findAnchorRect(android, 'card').rect.x = px(46);
    const strict = compare(c, { android, ios: iosTree() });
    expect(strict.tolerancePct).toBe(2.0);
    expect(strict.pass).toBe(false);
    const loose = compare({ ...c, tolerance_pct: 10 }, { android, ios: iosTree() });
    expect(loose.tolerancePct).toBe(10);
    expect(loose.pass).toBe(true);
  });

  it('the aspect threshold falls back to the contract\'s tolerance_pct, and to the default when the contract names neither', () => {
    const c = contract();
    c.tolerance_pct = 50;
    delete c.tolerance_aspect_pct;
    const r = compare(c, { android: androidTree(), ios: iosTree() });
    expect(r.tolerancePct).toBe(50);
    expect(r.aspectTolerancePct).toBe(50);
    delete c.tolerance_pct;
    expect(compare(c, { android: androidTree(), ios: iosTree() }).aspectTolerancePct).toBe(2.0);
  });
});

describe('compareRectParity — missing anchors and duplicates', () => {
  const threeAnchorContract = (): LayoutContract => ({
    screen: 't',
    figma_frame_width: 393,
    anchors: [
      { id: 'a', x: 24, y: 100, w: 345, h: 60 },
      { id: 'b', x: 24, y: 180, w: 345, h: 60 },
      { id: 'c', x: 24, y: 560, w: 345, h: 60 },
    ],
  });

  it('a MISSING anchor fails the run separately and RESETS the gap chain', () => {
    const android = root(1080, 2400, [
      leaf('a', px(24), px(100), px(345), px(60)),
      leaf('b', px(24), px(180), px(345), px(60)),
      leaf('c', px(24), px(560) + 54, px(345), px(60)),
    ]);
    const ios = root(393, 852, [leaf('a', 24, 100, 345, 60), leaf('c', 24, 560, 345, 60)]);
    const r = compare(threeAnchorContract(), { android, ios });
    expect(r.missing).toEqual([{ id: 'b', absentOn: ['ios'] }]);
    expect(r.pass).toBe(false);
    expect(r.findings).toEqual([]);
    expect(r.entries.filter((e) => e.kind === 'field' && e.field === 'gap')).toEqual([]);
    const out = formatRectParity(r);
    expect(out).toContain('MISSING on ios');
    expect(out).toContain('MISSING ANCHORS — these are not parity findings yet');
    expect(out).toContain('that IS a finding: the element needs its id on\n  both platforms');
  });

  it('first occurrence of a duplicated id wins', () => {
    const c: LayoutContract = { screen: 't', figma_frame_width: 393, anchors: [{ id: 'card', x: 24, w: 345 }] };
    const android = root(1080, 2400, [
      leaf('card', px(24), 300, px(345), px(60)),
      leaf('card', 500, 900, 100, 100),
    ]);
    const ios = root(393, 852, [leaf('card', 24, 110, 345, 60)]);
    expect(compare(c, { android, ios }).pass).toBe(true);
  });
});

describe('compareRectParity — single-platform mode', () => {
  it('compares platform-vs-contract only; anchors with no contract fields are skipped with a note', () => {
    const c = contract();
    c.anchors.push({ id: 'footer' });
    const android = androidTree();
    android.children.push(leaf('footer', 0, 2200, 1080, 100));
    const r = compare(c, { android });
    expect(r.platforms).toEqual(['android']);
    expect(r.pass).toBe(true);
    expect(r.skipped).toEqual(['footer']);
    expect(r.entries.some((e) => e.kind === 'skipped' && e.anchor === 'footer')).toBe(true);
    expect(r.entries.some((e) => e.kind === 'field' && e.field === 'aspect')).toBe(false);
    const out = formatRectParity(r);
    expect(out).toContain('a-vs-c');
    expect(out).not.toContain('i-vs-c');
    expect(out).toContain('skipped — no contract fields');
    expect(rectParityVerdict(r)).toBe('rect parity: WITHIN TOLERANCE (2.00%) on 2 anchor(s) (1 not compared).');
  });

  it('an anchor whose only contract field is y is not compared: y is shown, never judged', () => {
    const c: LayoutContract = { screen: 't', figma_frame_width: 393, anchors: [{ id: 'title', y: 60 }] };
    const android = root(1080, 2400, [leaf('title', px(24), px(400), px(345), 120), leaf('card', px(24), px(500), px(345), 524)]);
    const alone = compare(c, { android });
    expect(alone.pass).toBe(true);
    expect(rectParityVerdict(alone)).toBe('rect parity: NOTHING COMPARED on any of 1 anchor(s).');

    const withCard = compare({ ...c, anchors: [...c.anchors, { id: 'card', x: 24 }] }, { android });
    expect(rectParityVerdict(withCard)).toBe('rect parity: WITHIN TOLERANCE (2.00%) on 1 anchor(s) (1 not compared).');
  });

  it('an anchor over its tolerance was compared, a missing one was not', () => {
    const c: LayoutContract = { screen: 't', figma_frame_width: 393, anchors: [{ id: 'card', x: 124 }, { id: 'gone', x: 24 }] };
    const r = compare(c, { android: root(1080, 2400, [leaf('card', px(24), px(500), px(345), 524)]) });
    expect([r.findings.length, r.missing.length]).toEqual([1, 1]);
    expect(rectAnchorsCompared(r)).toBe(1);
  });

  it('an anchor whose y gives a gap to judge is compared', () => {
    const c: LayoutContract = { screen: 't', figma_frame_width: 393, anchors: [{ id: 'title', y: 60, h: 40 }, { id: 'card', y: 110 }] };
    const android = root(1080, 2400, [leaf('title', px(24), px(60), px(345), px(40)), leaf('card', px(24), px(110), px(345), 524)]);
    expect(rectParityVerdict(compare(c, { android }))).toBe('rect parity: WITHIN TOLERANCE (2.00%) on all 2 anchor(s).');
  });

  it('single-platform findings never claim a cross-platform comparison', () => {
    const android = androidTree();
    findAnchorRect(android, 'card').rect.x = px(46);
    const r = compare(contract(), { android });
    expect(r.pass).toBe(false);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ anchor: 'card', field: 'x', comparison: 'android-vs-contract' });
  });
});

describe('formatRectParity / rectParityVerdict', () => {
  it('renders the fixed-width table with gap^ and aspect rows and a pass verdict', () => {
    const r = compare(contract(), { android: androidTree(), ios: iosTree() });
    const out = formatRectParity(r);
    expect(out).toContain('screen: test.screen   tolerance: 2.00% of screen width');
    expect(out).toContain('widths: android 1080   ios 393   figma frame 393');
    expect(out).toMatch(/anchor\s+field\s+figma\s+android\s+ios\s+a-vs-c\s+i-vs-c\s+a-vs-i/);
    expect(out).toContain('gap^');
    expect(out).toContain('aspect');
    expect(out).toContain('rect parity: WITHIN TOLERANCE (2.00%) on all 2 anchor(s).');
    expect(rectParityVerdict(r)).toBe('rect parity: WITHIN TOLERANCE (2.00%) on all 2 anchor(s).');
  });

  it('renders findings with their numbers and the dispatch-then-re-measure close', () => {
    const android = androidTree();
    findAnchorRect(android, 'card').rect.x = px(46);
    const r = compare(contract(), { android, ios: iosTree() });
    const out = formatRectParity(r);
    expect(out).toContain('2 DELTA(S) OVER 2.00% — each is a code-fix finding carrying its numbers:');
    expect(out).toMatch(/card x: android-vs-contract \+5\.5\d% of width \(android 126\.0, ios 24\.0, contract 24\)/);
    expect(out).toContain('Dispatch these to the implementers verbatim, then RE-MEASURE');
    expect(rectParityVerdict(r)).toBe('rect parity: 2 DELTA(S) OVER 2.00%');
  });

  it('counts missing anchors in the verdict', () => {
    const ios = iosTree();
    ios.children.pop();
    const r = compare(contract(), { android: androidTree(), ios });
    expect(rectParityVerdict(r)).toBe('rect parity: 1 MISSING anchor(s)');
  });
});

describe('parseLayoutContract', () => {
  it('accepts the documented format and carries per-anchor fields geometry never reads (bg, sample) plus unknown ones (_note)', () => {
    const parsed = parseLayoutContract(
      JSON.stringify({
        _comment: 'x',
        screen: 's',
        figma_frame_width: 393,
        tolerance_pct: 2.0,
        anchors: [{ id: 'a', x: 24, w: 345, bg: '#fff', bg_dark: '#000', sample: [1, 2], _note: 'n' }],
      }),
    );
    expect(parsed.anchors[0]).toMatchObject({ id: 'a', x: 24, w: 345 });
  });

  it('rejects a contract without anchors, an anchor without id, and invalid JSON — naming the source', () => {
    expect(() => parseLayoutContract('{"screen":"s","anchors":[]}', 'c.json')).toThrow(/c\.json/);
    expect(() => parseLayoutContract('{"anchors":[{"x":1}]}')).toThrow(/id/);
    expect(() => parseLayoutContract('not json', 'c.json')).toThrow(/c\.json: not valid JSON/);
  });

  it('refuses an anchor id given twice, naming each repeat and the anchor it repeats (A103)', () => {
    const twice = JSON.stringify({
      screen: 's',
      anchors: [{ id: 'card', x: 24 }, { id: 'title' }, { id: 'card', bg: '#FFFFFF' }, { id: 'title' }, { id: 'card' }],
    });
    expect(() => parseLayoutContract(twice, 'c.json')).toThrow(
      'c.json: anchors.2.id: duplicate anchor id "card" (anchors.0 has it); ' +
        'anchors.3.id: duplicate anchor id "title" (anchors.1 has it); ' +
        'anchors.4.id: duplicate anchor id "card" (anchors.0 has it)',
    );
    expect(parseLayoutContract(JSON.stringify({ anchors: [{ id: 'card' }, { id: 'Card' }] })).anchors).toHaveLength(2);
  });
});

describe('evaluateRectAssert (the `rect` assert primitive)', () => {
  it('passes on matching geometry and reports every delta as a number', () => {
    const tree = androidTree();
    const { pass, detail } = assertRect(
      findAnchorRect(tree, 'card').rect,
      { x: 24, y: 180, w: 345, h: 129, frameWidth: 393 },
      tree,
    );
    expect(pass).toBe(true);
    expect(detail).toMatch(/x 66\.0 vs contract 24 → Δ[+-]0\.0\d%/);
    expect(detail).toContain('screen width 1080');
  });

  it('fails on an over-tolerance w/h and marks the offending field OVER', () => {
    const tree = androidTree();
    const { pass, detail } = assertRect(
      findAnchorRect(tree, 'card').rect,
      { h: 100, frameWidth: 393 },
      tree,
    );
    expect(pass).toBe(false);
    expect(detail).toMatch(/h .* OVER/);
  });

  it('y is measured and reported but never fails', () => {
    const tree = androidTree();
    const { pass, detail } = assertRect(
      findAnchorRect(tree, 'card').rect,
      { x: 24, y: 1, frameWidth: 393 },
      tree,
    );
    expect(pass).toBe(true);
    expect(detail).toContain('(measured only, never fails)');
  });

  it('fails closed on an unreliable (filtered) screen width, in the png scale\'s own words', () => {
    const tree = root(1000, 2400, [leaf('card', 100, 200, 800, 100)], 40);
    const { pass, detail } = assertRect(
      findAnchorRect(tree, 'card').rect,
      { x: 100 * (393 / 1040), frameWidth: 393 },
      tree,
    );
    expect(pass).toBe(false);
    expect(detail).toMatch(/^screen width 1040 is a CONTENT width.*; failing closed, geometry unchecked$/);
    expect(detail).not.toContain('Δ');
  });

  it('names an unwitnessed width in the detail — the device screen could not be read', () => {
    const tree = androidTree();
    const { pass, detail } = assertRectUnwitnessed(findAnchorRect(tree, 'card').rect, { x: 24, frameWidth: 393 }, tree);
    expect(pass).toBe(true);
    expect(detail).toMatch(/screen width 1080 \(window width from the UI tree alone — no usable device screen size/);
  });

  it('fails closed when the screen width cannot be inferred (all-zero rects, the idb 0x0 root)', () => {
    const tree = n({ children: [leaf('card', 0, 0, 0, 0)] });
    const { pass, detail } = assertRect(
      findAnchorRect(tree, 'card').rect,
      { x: 24, frameWidth: 393 },
      tree,
    );
    expect(pass).toBe(false);
    expect(detail).toContain('screen width could not be inferred');
    expect(detail).toMatch(/frames\); failing closed, geometry unchecked$/);
    expect(detail).not.toContain('NaN');
  });
});

describe('rect parity on the iOS filter-sheet shape', () => {
  it('normalizes by the window (402), not by the scrims\' extent (804)', async () => {
    const tree = parseWdaSourceValue(
      JSON.parse(await readFile(new URL('../fixtures/wda-source-filter-sheet.json', import.meta.url), 'utf8')),
    );
    expect(windowWidth(tree, { width: 402, height: 874 })).toEqual({ width: 402 });

    const { pass, detail } = assertRect(
      { x: 208, y: 791, width: 176, height: 44 },
      { x: 208, w: 176, frameWidth: 402 },
      tree,
    );
    expect(pass).toBe(true);
    expect(detail).toContain('screen width 402');
    expect(detail).not.toContain('UNRELIABLE');
  });
});

describe('validateRectContract — the read-time diagnosis, without a tree', () => {
  it('a valid contract has no problems, with and without a tolerance_aspect_pct', () => {
    expect(validateRectContract(contract())).toEqual([]);
    expect(validateRectContract({ ...contract(), tolerance_aspect_pct: 15 })).toEqual([]);
  });

  it.each([['15'], [0], [-1], [null], [true]])('tolerance_aspect_pct: %j is not a positive number', (tol) => {
    expect(validateRectContract({ ...contract(), tolerance_aspect_pct: tol })).toEqual([
      `rect parity: tolerance_aspect_pct must be a positive number, got ${JSON.stringify(tol)}`,
    ]);
  });

  it('one owner — tolerance_aspect_pct: the validation message === the read-time message', () => {
    const c: LayoutContract = { ...contract(), tolerance_aspect_pct: '15' };
    const readTime = thrownBy(() => compare(c, { android: androidTree(), ios: iosTree() }));
    expect(validateRectContract(c)).toEqual([readTime]);
  });

  it('the aspect threshold the comparator reports falls back to the contract\'s tolerance_pct', () => {
    const trees = { android: androidTree(), ios: iosTree() };
    expect(compare({ ...contract(), tolerance_pct: 5 }, trees).aspectTolerancePct).toBe(5);
    expect(compare({ ...contract(), tolerance_pct: 5, tolerance_aspect_pct: 15 }, trees).aspectTolerancePct).toBe(15);
  });

  it('does NOT report the single-platform "no frame width" refusal — that one depends on the run', () => {
    const c: LayoutContract = { screen: 't', anchors: [{ id: 'card' }] };
    expect(validateRectContract(c)).toEqual([]);
    expect(() => compare(c, { android: androidTree() })).toThrow(/figma_frame_width/);
  });
});

describe('problemsThrownBy — contract problems are collected, bugs propagate', () => {
  const problem = (message: string) => (): void => {
    throw new Error(message);
  };

  it('collects every throw that opens with the prefix, in order, and skips checks that pass', () => {
    expect(
      problemsThrownBy('rect parity: ', [
        problem('rect parity: first'),
        () => {},
        problem('rect parity: second'),
      ]),
    ).toEqual(['rect parity: first', 'rect parity: second']);
    expect(problemsThrownBy('rect parity: ', [])).toEqual([]);
  });

  it('rethrows a TypeError from inside a check — the very error, not a "problem"', () => {
    const bug = new TypeError("Cannot read properties of undefined (reading 'id')");
    expect(() =>
      problemsThrownBy('rect parity: ', [
        problem('rect parity: first'),
        () => {
          throw bug;
        },
      ]),
    ).toThrow(bug);
  });

  it('rethrows an error worded for ANOTHER dimension: the prefix is the validator\'s own', () => {
    expect(() => problemsThrownBy('rect parity: ', [problem('color parity: tolerance_de must be…')])).toThrow(
      'color parity: tolerance_de must be…',
    );
  });
});

describe('a window that starts inset: x is measured from its left edge', () => {
  const ANDROID = { width: 1080, height: 2400, windowsBesideSystemBars: true };
  const inset = (): UiNode =>
    n({ role: 'container', rect: { x: 110, y: 0, width: 2290, height: 1080 }, children: [leaf('card', 110 + 100, 200, 1000, 100)] });

  it('the rect assert: no x delta from the inset itself', () => {
    const got = assertRect({ x: 210, y: 200, width: 1000, height: 100 }, { x: 100, w: 1000, frameWidth: 2290 }, inset(), ANDROID);
    expect(got.pass).toBe(true);
    expect(got.detail).toMatch(/^x 100\.0 vs contract 100 → Δ\+0\.00%/);
  });

  it('the table: the anchor\'s x is window-relative, and it is within tolerance', () => {
    const r = compare({ screen: 't', figma_frame_width: 2290, anchors: [{ id: 'card', x: 100, w: 1000 }] }, { android: inset() }, {
      android: ANDROID,
    });
    expect(r.widths).toEqual([{ platform: 'android', width: 2290, note: undefined }]);
    expect(r.pass).toBe(true);
    expect(r.entries).toContainEqual(expect.objectContaining({ kind: 'field', anchor: 'card', field: 'x', android: 100 }));
  });
});
