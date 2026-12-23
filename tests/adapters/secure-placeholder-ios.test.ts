import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import { heldText } from '../../src/interact/fill-facts.js';
import { snapshotNote } from '../../src/mcp/tool-text.js';
import { maskedTree } from '../../src/ui-tree/masked-value.js';
import { findAll } from '../../src/ui-tree/selectors.js';
import { Verifier } from '../../src/verify/assert.js';
import { FakeAdapter } from '../helpers/fake.js';

/**
 * iOS secure fields as measured (backlog A192; docs/truth/live-records/ios-measure/a192, iOS 27.0): SwiftUI, UIKit and
 * React Native, each with a word, four bullets and nothing as its placeholder, empty and holding four typed characters.
 */
const CELLS = [
  { cell: 'secure-fields', tags: ['swiftui', 'uikit'] },
  { cell: 'rn-secure', tags: ['rn'] },
] as const;
const raw = (name: string) => readFileSync(new URL(`../../docs/truth/live-records/ios-measure/a192/${name}`, import.meta.url), 'utf8');
const PARSE = { idb: parseIdbDescribeAll, wda: parseWdaSource };
const tree = (source: 'idb' | 'wda', cell: string, state: 'empty' | 'typed-in') => PARSE[source](raw(`${cell}.${state}.${source}.json`));
const fieldIn = (t: UiNode, id: string): UiNode => {
  const found = [...everyNode(t)].find((n) => n.identifier === id && n.role === 'textfield');
  if (found === undefined) throw new Error(`no ${id}`);
  return found;
};
const FIELDS = CELLS.flatMap(({ cell, tags }) => tags.map((kit) => [cell, `lab.${cell}.${kit}`] as const));
/** The tree with `text` for the reading of the field `id`: a secret no recorded state shows, were a source ever to give one. */
const reading = (source: 'idb' | 'wda', cell: string, id: string, text: string): UiNode => {
  const swap = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(swap);
    if (typeof v !== 'object' || v === null) return v;
    const o = Object.fromEntries(Object.entries(v).map(([k, child]) => [k, swap(child)]));
    if (source === 'idb' && o.AXUniqueId === id) o.AXValue = text;
    if (source === 'wda' && o.rawIdentifier === id) o.value = text;
    return o;
  };
  return PARSE[source](JSON.stringify(swap(JSON.parse(raw(`${cell}.typed-in.${source}.json`)))));
};

describe.each(FIELDS)('an iOS secure field, %s %s', (cell, kit) => {
  it('WebDriverAgent, a word: empty reads its named placeholder, printed and found by it; typed reads bullets', () => {
    const empty = tree('wda', cell, 'empty');
    const word = fieldIn(maskedTree(empty).tree, `${kit}-word`);
    expect([word.value, word.placeholder, word.secure]).toEqual(['Password', 'Password', true]);
    expect(heldText(word.value, word.placeholder)).toBe('');
    expect(findAll(empty, `id:${kit}-word text:"Password"`)).toHaveLength(1);
    const typed = tree('wda', cell, 'typed-in');
    expect(fieldIn(maskedTree(typed).tree, `${kit}-word`)).toMatchObject({ value: '••••', placeholder: 'Password' });
    expect(findAll(typed, `id:${kit}-word text:"Password"`)).toEqual([]);
  });

  it('no placeholder: no value when empty, bullets when typed, in both sources', () => {
    for (const source of ['idb', 'wda'] as const) {
      expect(fieldIn(tree(source, cell, 'empty'), `${kit}-none`).value).toBeNull();
      expect(fieldIn(tree(source, cell, 'typed-in'), `${kit}-none`).value).toBe('••••');
    }
  });

  it('idb names no placeholder: the empty word field stays bullets, no placeholder claimed, and the note says who names it', () => {
    const { tree: printed, withNoBullet } = maskedTree(tree('idb', cell, 'empty'));
    const word = fieldIn(printed, `${kit}-word`);
    expect(word.value).toBe('••••••••');
    expect(word).not.toHaveProperty('placeholder');
    expect(snapshotNote(printed, { withNoBullet })).toContain('app.ios.treeSource: wda names');
  });

  it('a secret read with no bullet is printed and matched nowhere, in either source, one character long too', () => {
    for (const source of ['idb', 'wda'] as const) {
      for (const secret of ['7', '7391', 'hunter22']) {
        const read = reading(source, cell, `${kit}-word`, secret);
        const { tree: printed, withNoBullet } = maskedTree(read);
        expect(fieldIn(printed, `${kit}-word`).value).toBe('•'.repeat(secret.length));
        expect(JSON.stringify(printed)).not.toContain(`"${secret}"`);
        expect(snapshotNote(printed, { withNoBullet })).not.toContain(secret === '7' ? '"7"' : secret);
        expect(findAll(read, `value:"${secret}"`)).toEqual([]);
      }
    }
  });

  it("WebDriverAgent, a placeholder of four bullets: the same read empty or typed, and the snapshot's note says so", () => {
    for (const state of ['empty', 'typed-in'] as const) {
      const { tree: printed, withNoBullet } = maskedTree(tree('wda', cell, state));
      expect(fieldIn(printed, `${kit}-dots`)).toMatchObject({ value: '••••', placeholder: '••••' });
      const lines = (snapshotNote(printed, { withNoBullet }) ?? '').split('\n').filter((l) => l.includes(`id:${kit}-`));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/-dots \(.*\): its placeholder is 4 bullets, so it reads the same empty or holding 4 typed characters — the tree cannot tell which$/);
    }
  });

  it("an assert's content line says a reading is the field's placeholder, or may be", async () => {
    const said = async (state: 'empty' | 'typed-in', tag: string) => {
      const verifier = new Verifier(new FakeAdapter({ s: tree('wda', cell, state) }, 's'), { pollMs: 1, timeoutMs: 5 });
      return (await verifier.assert({ element: { id: `${kit}-${tag}` }, text: 'other' })).detail;
    };
    expect(await said('empty', 'word')).toBe('element found but content was: "Password" (its placeholder, shown while the field is empty)');
    expect(await said('typed-in', 'word')).toBe('element found but content was: "••••"');
    for (const state of ['empty', 'typed-in'] as const) {
      expect(await said(state, 'dots')).toBe('element found but content was: "••••" (its placeholder, or as many typed characters: the tree cannot tell)');
    }
  });
});

describe('a secure field under WebDriverAgent, which masks with • (types.ts#UiNode.maskChar)', () => {
  const rect = { x: 0, y: 40, width: 100, height: 10 };
  const wda = (value: string, placeholderValue: string) =>
    parseWdaSource(JSON.stringify({ value: { type: 'Window', rect, children: [{ type: 'SecureTextField', rawIdentifier: 'pw', value, placeholderValue, rect }] } }));
  const said = async (t: UiNode) => (await new Verifier(new FakeAdapter({ s: t }, 's'), { pollMs: 1, timeoutMs: 5 }).assert({ element: { id: 'pw' }, text: 'other' })).detail;

  it.each(['****', '····', '∙∙∙∙', '●●●●', 'PIN ••••'])('a placeholder %s, no run of • alone: the field is empty, printed and found by it, no ambiguity claimed', async (text) => {
    const t = wda(text, text);
    const { tree: printed } = maskedTree(t);
    expect(fieldIn(printed, 'pw').value).toBe(text);
    expect(findAll(t, `value:"${text}"`)).toHaveLength(1);
    expect(snapshotNote(printed) ?? '').not.toContain('cannot tell');
    expect(await said(t)).toBe(`element found but content was: ${JSON.stringify(text)} (its placeholder, shown while the field is empty)`);
  });

  it('a reading masked in part that is not the placeholder stays bullets, a placeholder of words and bullets named or not', () => {
    for (const placeholder of ['PIN ••••', '']) {
      const t = wda('PIN •••7', placeholder);
      expect(fieldIn(maskedTree(t).tree, 'pw').value).toBe('••••••••');
      expect(findAll(t, 'value:"PIN •••7"')).toEqual([]);
    }
  });
});
