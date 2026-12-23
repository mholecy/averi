import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { parseDump } from '../helpers/android-dumps.js';
import { allBullets, hasBullet, isMaskedReading, isMaskedValue, isPartlyMaskedReading, isSecureReadingWithNoBullet, maskedTree, placeholderReadingOf, printedText } from '../../src/ui-tree/masked-value.js';

describe('masked-value — one owner for the mask characters', () => {
  it('isMaskedValue: a non-empty reading of mask characters only, any of • ● ∙ · *', () => {
    for (const masked of ['••••', '●●', '∙∙∙', '···', '***', '•●∙·*']) expect(isMaskedValue(masked)).toBe(true);
    for (const plain of ['', 'abc', '•••a', 'a*b']) expect(isMaskedValue(plain)).toBe(false);
  });

  it('hasBullet: a • or ● anywhere — a partly masked reading — but never * or ·, which are ordinary text too', () => {
    expect(hasBullet('•••••t')).toBe(true);
    expect(hasBullet('a●b')).toBe(true);
    expect(hasBullet('pa*ss·word')).toBe(false);
    expect(hasBullet('∙x')).toBe(false);
    expect(hasBullet('')).toBe(false);
  });

  it('isPartlyMaskedReading: a bullet but not all mask, on an input not said plain (ADR 0043, A103 and A157)', () => {
    for (const n of [{ role: 'textfield', secure: true }, { role: 'textfield' }]) expect(isPartlyMaskedReading(n, '•••••t')).toBe(true);
    expect(isPartlyMaskedReading({ role: 'textfield', secure: false }, '•••••t')).toBe(false);
    expect(isPartlyMaskedReading({ role: 'text' }, 'Visa •••• 4321')).toBe(false);
    for (const text of ['••••', '••∙∙', 'pa*ss', '']) expect(isPartlyMaskedReading({ role: 'textfield', secure: true }, text)).toBe(false);
  });

  it('allBullets: every character that is no • or ● a •, one per UTF-16 unit, so the length is kept', () => {
    expect(allBullets('•••••t')).toBe('••••••');
    expect(allBullets('●a😀∙*')).toBe('●•••••');
    expect(allBullets('')).toBe('');
  });

  it("maskedTree: a copy with every nested input's reading masked in part all bullets, label and value; the read tree as it was", () => {
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    const pin: UiNode = { role: 'textfield', label: '•••t', identifier: 'pin', value: '•••t', rect, children: [], secure: true };
    const read: UiNode = { role: 'container', label: '•••t', identifier: null, value: null, rect, children: [{ role: 'container', label: null, identifier: null, value: null, rect, children: [pin] }] };
    const masked = maskedTree(read).tree;
    expect(masked.label).toBe('•••t');
    expect(masked.children[0].children[0]).toEqual({ ...pin, label: '••••', value: '••••' });
    expect(Object.keys(masked.children[0].children[0])).toEqual(Object.keys(pin));
    expect(pin.value).toBe('•••t');
  });

  it('maskedTree: a label masked in part is printed all bullets though it is not the value, a whole mask as read', () => {
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    const pin: UiNode = { role: 'textfield', label: '•ab', identifier: 'pin', value: '••••', rect, children: [] };
    expect(maskedTree(pin)).toEqual({ tree: { ...pin, label: '•••', value: '••••' }, withNoBullet: [] });
  });
});

describe('masked-value — a secure input read with no bullet (ADR 0043, the A189 amendment)', () => {
  const rect = { x: 0, y: 0, width: 10, height: 10 };
  const field = (value: string | null, more: Partial<UiNode> = {}): UiNode => ({ role: 'textfield', label: value, identifier: 'pw', value, rect, children: [], secure: true, ...more });

  it("a padded password (`text=\"hunter2 \"`): the label, trimmed when read, is the reading too — both printed bullets", () => {
    const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="hunter2 " resource-id="a:id/pw" class="android.widget.EditText" package="a" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="true" password="true" selected="false" bounds="[0,100][1080,220]" /></hierarchy>`;
    const [pw] = [...everyNode(parseDump(xml))].filter((n) => n.role === 'textfield');
    expect([pw.label, pw.value]).toEqual(['hunter2', 'hunter2 ']);
    expect(isSecureReadingWithNoBullet(pw, 'hunter2')).toBe(true);
    const { tree, withNoBullet } = maskedTree(pw);
    expect([tree.label, tree.value]).toEqual(['•••••••', '••••••••']);
    expect(withNoBullet).toEqual([tree]);
    // A label that is not the reading, trimmed or not, is the app's own words.
    expect(isSecureReadingWithNoBullet(field('hunter2 ', { label: 'Password' }), 'Password')).toBe(false);
  });

  it('isSecureReadingWithNoBullet: secure true, an input, its reading (the value, or a label repeating it), non-empty, no mask, not its own placeholder', () => {
    expect(isSecureReadingWithNoBullet(field('Secret42'), 'Secret42')).toBe(true);
    expect(isSecureReadingWithNoBullet(field('Password'), 'Password')).toBe(true);
    // `*` and `·` alone: a mask or typed text alike, printed as bullets of its length.
    for (const text of ['pa*ss', '***', '··']) expect(isSecureReadingWithNoBullet(field(text), text)).toBe(true);
    // Unknown is not secure here; said plain neither; no input neither.
    expect(isSecureReadingWithNoBullet(field('Secret42', { secure: undefined }), 'Secret42')).toBe(false);
    expect(isSecureReadingWithNoBullet(field('Secret42', { secure: false }), 'Secret42')).toBe(false);
    expect(isSecureReadingWithNoBullet(field('Secret42', { role: 'text' }), 'Secret42')).toBe(false);
    // A mask of bullets, a reading masked in part (isPartlyMaskedReading's), nothing.
    for (const text of ['••••', '●●', '•••t', '']) expect(isSecureReadingWithNoBullet(field(text), text)).toBe(false);
    // WDA's placeholderValue of an empty field: its own placeholder prints as read.
    expect(isSecureReadingWithNoBullet(field('Password', { placeholder: 'Password' }), 'Password')).toBe(false);
    // A label that is not the reading (iOS's accessibility label "PIN" over the field's text) is the app's own words.
    expect(isSecureReadingWithNoBullet(field('Secret42', { label: 'PIN' }), 'PIN')).toBe(false);
  });

  it('isMaskedReading: either test, the one a printing exit asks', () => {
    expect(isMaskedReading(field('Secret42'), 'Secret42')).toBe(true);
    expect(isMaskedReading({ role: 'textfield' }, '•••t')).toBe(true);
    expect(isMaskedReading(field('••••'), '••••')).toBe(false);
  });

  it('printedText: a masked reading all bullets, its length kept; any other text, and null, as read', () => {
    expect(printedText(field('Secret42'), 'Secret42')).toBe('••••••••');
    expect(printedText(field('•••t'), '•••t')).toBe('••••');
    expect(printedText(field('Secret42', { secure: false }), 'Secret42')).toBe('Secret42');
    expect(printedText(field(null), null)).toBe(null);
  });

  it('maskedTree: a hidden Material field and an empty one alike printed all bullets, label and value; the printed nodes collected', () => {
    const hidden = field('Secret42');
    const said = field('Secret42', { label: 'Password', identifier: 'ios' });
    const shown = field('Secret42', { secure: false, identifier: 'shown' });
    const read: UiNode = { role: 'container', label: null, identifier: null, value: null, rect, children: [hidden, said, shown] };
    const { tree: printed, withNoBullet: collected } = maskedTree(read);
    expect(printed.children.map((n) => [n.label, n.value])).toEqual([
      ['••••••••', '••••••••'],
      ['Password', '••••••••'],
      ['Secret42', 'Secret42'],
    ]);
    expect(collected).toEqual([printed.children[0], printed.children[1]]);
    expect(hidden.value).toBe('Secret42');
  });

  it("on the lab's captured views-password-reveal: Material's hidden text and empty hint printed all bullets, every other field as read", () => {
    const xml = readFileSync(new URL('../fixtures/truth/android-averi_lab-api33/views-password-reveal.xml', import.meta.url), 'utf8');
    const { tree, withNoBullet: collected } = maskedTree(parseDump(xml));
    const printed = [...everyNode(tree)].filter((n) => n.role === 'textfield');
    expect(printed.map((n) => [n.identifier?.replace('lab.views-password-reveal.', ''), n.label, n.value])).toEqual([
      ['view.empty', '••••••••', '••••••••'],
      ['view.hidden', '••••••••', '••••••••'],
      ['view.shown', 'Secret42', 'Secret42'],
      ['compose.empty', null, null],
      ['compose.hidden', '••••••••', '••••••••'],
      ['compose.shown', 'Secret42', 'Secret42'],
    ]);
    expect(collected.map((n) => n.identifier)).toEqual(['lab.views-password-reveal.view.empty', 'lab.views-password-reveal.view.hidden']);
  });
});

describe("placeholderReadingOf — a secure input's reading that is its named placeholder (ADR 0043, the A192 amendment)", () => {
  const rect = { x: 0, y: 0, width: 10, height: 10 };
  const field = (text: string, more: Partial<UiNode> = {}): UiNode => ({ role: 'textfield', label: null, identifier: 'pw', value: text, rect, children: [], secure: true, placeholder: text, ...more });

  it.each([
    ['a source that says its mask, a word: empty', field('Password', { maskChar: '•' }), 'Password', 'empty'],
    ['the mask character alone: empty, or as many typed characters', field('••••', { maskChar: '•' }), '••••', 'mask'],
    ['another mask character: empty', field('****', { maskChar: '•' }), '****', 'empty'],
    ['a source that says no mask, a word (a hidden Material field reads plain): empty, or that very text', field('Password'), 'Password', 'text'],
    ['a source that says no mask, a mask: nothing claimed', field('••••'), '••••', undefined],
    ['a source that says no mask, masked in part: nothing claimed', field('•••t'), '•••t', undefined],
    ['an input said plain', field('Password', { secure: false, maskChar: '•' }), 'Password', undefined],
    ['an input not said secure', field('Password', { secure: undefined, maskChar: '•' }), 'Password', undefined],
    ['no input', field('Password', { role: 'text', maskChar: '•' }), 'Password', undefined],
    ['a label that repeats the placeholder over a typed value', field('••••', { label: 'Password', placeholder: 'Password', maskChar: '•' }), 'Password', undefined],
    ['a reading that is not the placeholder', field('Secret42', { placeholder: 'Password', maskChar: '•' }), 'Secret42', undefined],
  ])('%s', (_case, n, text, says) => {
    expect(placeholderReadingOf(n, text)).toBe(says);
  });
});
