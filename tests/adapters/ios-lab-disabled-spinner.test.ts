import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { holdTracker } from '../../src/flow/hold-tracker.js';
import { showsProgress } from '../../src/ui-tree/read-tree.js';

// What idb and WDA say of a control its app disables (backlog D66, ADR 0042: a node its source marks not enabled is
// said disabled) and of a spinner (backlog D37/D50, ADR 0033's D50 amendments) — read from the lab's own captures
// (round w9, the lab simulator: iPhone 17, iOS 27.0): base's open-disabled (fixtures/apps/ios/AveriLab/Base.swift),
// held's held-spinners (fixtures/apps/ios/AveriLab/Held.swift) and the React Native app's rn-disabled and rn-spinner
// (fixtures/apps/rn/src/ReactNative.tsx#StaticScreen), through the real parsers. The uiautomator side of the same
// cells is tests/adapters/uiautomator-lab-disabled-spinner.test.ts.

const TRUTH = new URL('../fixtures/truth/', import.meta.url);
const raw = (file: string): string => readFileSync(new URL(file, TRUTH), 'utf8');
const idb = (file: string): UiNode => parseIdbDescribeAll(raw(`${file}.idb.json`));
const wda = (file: string): UiNode => parseWdaSource(raw(`${file}.wda.json`));
const NATIVE = 'ios-iphone17-ios27';
const RN = 'ios-rn-iphone17-ios27';
const labNodes = (tree: UiNode) => [...everyNode(tree)].filter((n) => n.identifier?.startsWith('lab.') === true);
const said = (tree: UiNode) => labNodes(tree).map((n) => [n.identifier, n.role, n.label, n.disabled ?? 'enabled']);

describe('idb `enabled: false` and WDA `isEnabled` "0" → `disabled: true`, on the lab\'s captures (D66)', () => {
  it('open-disabled: SwiftUI\'s .disabled(true) Button and the UIKit UIButton are disabled, the enabled twin is not — idb', () => {
    expect(said(idb(`${NATIVE}/open-disabled`))).toEqual([
      ['lab.open-disabled.off', 'button', 'Disabled', true],
      ['lab.open-disabled.on', 'button', 'Enabled', 'enabled'],
      ['lab.open-disabled.uikit-off', 'button', 'UIKit disabled', true],
    ]);
  });

  it('open-disabled: the same three through WDA', () => {
    expect(said(wda(`${NATIVE}/open-disabled`))).toEqual([
      ['lab.open-disabled.off', 'button', 'Disabled', true],
      ['lab.open-disabled.on', 'button', 'Enabled', 'enabled'],
      ['lab.open-disabled.uikit-off', 'button', 'UIKit disabled', true],
    ]);
  });

  it('rn-disabled: React Native\'s Pressable `disabled` is disabled, its enabled twin is not — idb (a GenericElement) and WDA (an Other)', () => {
    expect(said(idb(`${RN}/rn-disabled`))).toEqual([
      ['lab.rn-disabled.off', 'other', 'Disabled', true],
      ['lab.rn-disabled.on', 'other', 'Enabled', 'enabled'],
    ]);
    expect(said(wda(`${RN}/rn-disabled`))).toEqual([
      ['lab.rn-disabled.off', 'container', 'Disabled', true],
      ['lab.rn-disabled.on', 'container', 'Enabled', 'enabled'],
    ]);
  });
});

describe('the lab\'s spinners under idb and WDA (D37/D50): each reads `progress`, so its screen shows progress', () => {
  it('held-spinners through idb: the unlabelled SwiftUI ProgressView, the UIKit UIActivityIndicatorView (no trait) and the labelled ProgressView', () => {
    const tree = idb(`${NATIVE}/held-spinners`);
    expect(labNodes(tree).map((n) => [n.identifier, n.role, n.label, n.value])).toEqual([
      ['lab.held-spinners.swiftui', 'progress', null, '1'],
      ['lab.held-spinners.uikit', 'progress', 'In progress', '1'],
      ['lab.held-spinners.labelled', 'progress', 'Loading', '1'],
    ]);
    expect(showsProgress(tree)).toBe(true);
  });

  it('held-spinners through WDA: every spinner an ActivityIndicator — `progress`', () => {
    const spinners = labNodes(wda(`${NATIVE}/held-spinners`));
    expect(spinners.map((n) => [n.identifier, n.role])).toEqual([
      ['lab.held-spinners.swiftui', 'progress'],
      ['lab.held-spinners.uikit', 'progress'],
      ['lab.held-spinners.labelled', 'progress'],
    ]);
    expect(showsProgress(wda(`${NATIVE}/held-spinners`))).toBe(true);
  });

  it('rn-spinner through idb: the <ActivityIndicator>, listed without its testID, is `progress` — the screen\'s one element', () => {
    const tree = idb(`${RN}/rn-spinner`);
    expect(tree.children.map((n) => [n.role, n.label, n.identifier, n.value])).toEqual([
      ['other', 'AveriLabRN', null, null],
      ['progress', 'In progress', null, '1'],
    ]);
    expect(showsProgress(tree)).toBe(true);
  });

  it('rn-spinner through WDA: the testID\'s Other holding an ActivityIndicator — `progress`', () => {
    const tree = wda(`${RN}/rn-spinner`);
    expect(labNodes(tree).map((n) => [n.identifier, n.role, n.children.map((c) => [c.role, c.label])])).toEqual([
      ['lab.rn-spinner.spinner', 'container', [['progress', 'In progress']]],
    ]);
    expect(showsProgress(tree)).toBe(true);
  });

  it('open-disabled, rn-disabled: no spinner on either, so neither shows progress under either reader (the control)', () => {
    for (const read of [idb, wda]) {
      expect(showsProgress(read(`${NATIVE}/open-disabled`))).toBe(false);
      expect(showsProgress(read(`${RN}/rn-disabled`))).toBe(false);
    }
  });
});

describe('the hold (flow/hold-tracker.ts#holdTracker) on idb\'s UIKit-shaped spinners: a screen still loading never holds', () => {
  const neverHolds = (tree: UiNode) => {
    const t = holdTracker(2000);
    return [0, 1000, 2500, 5000].map((ms) => t.observe(structuredClone(tree), ms));
  };

  it('held-spinners with the UIKit spinner alone left (no `UpdatesFrequently` trait), and rn-spinner: no read holds', () => {
    const elements = JSON.parse(raw(`${NATIVE}/held-spinners.idb.json`)) as { type: string; AXUniqueId: string | null }[];
    const uikitAlone = elements.filter((el) => el.type === 'Application' || el.AXUniqueId === 'lab.held-spinners.uikit');
    expect(neverHolds(parseIdbDescribeAll(JSON.stringify(uikitAlone)))).toEqual([undefined, undefined, undefined, undefined]);
    expect(neverHolds(idb(`${RN}/rn-spinner`))).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('the control: open-disabled, no spinner, holds once its reads span the hold', () => {
    expect(neverHolds(idb(`${NATIVE}/open-disabled`))).toEqual([undefined, undefined, 2500, 5000]);
  });
});
