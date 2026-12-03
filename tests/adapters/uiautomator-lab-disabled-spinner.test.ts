import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { showsProgress } from '../../src/ui-tree/read-tree.js';
import { parseDump } from '../helpers/android-dumps.js';

// What uiautomator says of a control its app disables (backlog D66, ADR 0042: a node its source marks not enabled is
// said disabled) and of React Native's spinner (backlog D37/D50) — read from the lab's own captures (round w9, the
// averi_lab AVD, API 33): base's open-disabled (Base.kt#DisabledScreen) and the React Native app's rn-disabled and
// rn-spinner (fixtures/apps/rn/src/ReactNative.tsx#StaticScreen), through the real parser.

const TRUTH = new URL('../fixtures/truth/', import.meta.url);
const dump = (file: string): UiNode => parseDump(readFileSync(new URL(file, TRUTH), 'utf8'));
const labNodes = (tree: UiNode) => [...everyNode(tree)].filter((n) => n.identifier?.startsWith('lab.') === true);
const said = (tree: UiNode) => labNodes(tree).map((n) => [n.identifier, n.role, n.label, n.disabled ?? 'enabled']);

describe('uiautomator `enabled="false"` → `disabled: true`, on the lab\'s captures (D66)', () => {
  it('open-disabled: Compose\'s Button(enabled = false) and the Views Button with isEnabled false are disabled; the enabled twin is not', () => {
    expect(said(dump('android-averi_lab-api33/open-disabled.xml'))).toEqual([
      // A Compose Button dumps as a bare android.view.View, its text a TextView child (itself enabled="true").
      ['lab.open-disabled.off', 'container', null, true],
      ['lab.open-disabled.on', 'container', null, 'enabled'],
      // The classic Button keeps its class, its text as drawn (allCaps).
      ['lab.open-disabled.views-off', 'button', 'VIEWS DISABLED', true],
    ]);
  });

  it('open-disabled: the disabled Compose Button\'s text child is not marked — the mark sits on the button alone', () => {
    const text = [...everyNode(dump('android-averi_lab-api33/open-disabled.xml'))].find((n) => n.label === 'Disabled');
    expect(text).toMatchObject({ role: 'text' });
    expect(text).not.toHaveProperty('disabled');
  });

  it('rn-disabled: React Native\'s Pressable `disabled` is disabled, its enabled twin is not — each labelled by its text', () => {
    expect(said(dump('android-rn-averi_lab-api33/rn-disabled.xml'))).toEqual([
      ['lab.rn-disabled.off', 'container', 'Disabled', true],
      ['lab.rn-disabled.on', 'container', 'Enabled', 'enabled'],
    ]);
  });
});

describe('React Native\'s <ActivityIndicator> under uiautomator (D37/D50)', () => {
  it('rn-spinner: a FrameLayout (the testID\'s) holding an android.widget.ProgressBar — read `progress`, so the screen shows progress', () => {
    const tree = dump('android-rn-averi_lab-api33/rn-spinner.xml');
    const spinner = labNodes(tree);
    expect(spinner.map((n) => [n.identifier, n.role, n.children.map((c) => c.role)])).toEqual([['lab.rn-spinner.spinner', 'container', ['progress']]]);
    expect(showsProgress(tree)).toBe(true);
  });

  it('open-disabled, rn-disabled: no spinner on either, so neither shows progress (the control)', () => {
    expect(showsProgress(dump('android-averi_lab-api33/open-disabled.xml'))).toBe(false);
    expect(showsProgress(dump('android-rn-averi_lab-api33/rn-disabled.xml'))).toBe(false);
  });
});
