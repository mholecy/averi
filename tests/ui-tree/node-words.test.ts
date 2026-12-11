import { describe, expect, it } from 'vitest';
import type { Rect, UiNode } from '../../src/adapters/types.js';
import { coverName, coverText, labelWords, layerLabelWords, listedText, nodeText, outsideScrollViewText, quoted, subjectWords } from '../../src/ui-tree/node-words.js';
import { node } from '../helpers/fake.js';

/** ui-tree/node-words.ts: how a sentence names a node, and the A54 rule in every form of it. */

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });

describe('the forms of a node\'s name (nodeText, coverText, outsideScrollViewText, coverName)', () => {
  const button = { role: 'button', label: 'Continue to summary', identifier: 'continue', rect: rect(24, 780, 354, 44) };

  it('nodeText: the role, the label quoted — else the id — and the rect', () => {
    expect(nodeText(button)).toBe('button "Continue to summary" (24,780 354x44)');
    expect(nodeText({ ...button, label: null })).toBe('button id:continue (24,780 354x44)');
    expect(nodeText({ ...button, label: '' })).toBe('button id:continue (24,780 354x44)');
    expect(nodeText({ ...button, label: null, identifier: null })).toBe('button (24,780 354x44)');
  });

  it('coverText: the node alone when it presses its own rect; with where it reaches when that is not its rect', () => {
    const alert = { role: 'container', label: 'Exit confirmation', identifier: null, rect: rect(41, 365, 320, 172) };
    expect(coverText(alert)).toBe('container "Exit confirmation" (41,365 320x172)');
    expect(coverText(alert, rect(41, 365, 320, 172))).toBe('container "Exit confirmation" (41,365 320x172)');
    expect(coverText(alert, rect(0, 0, 402, 874))).toBe('container "Exit confirmation" (41,365 320x172, reaching 0,0 402x874)');
  });

  it('outsideScrollViewText: outside by default, or past one edge', () => {
    const form = { role: 'scrollable', label: null, identifier: 'form', rect: rect(0, 0, 402, 780) };
    expect(outsideScrollViewText(form)).toBe('outside its scroll view scrollable id:form (0,0 402x780)');
    expect(outsideScrollViewText(form, 'below')).toBe('below its scroll view scrollable id:form (0,0 402x780)');
  });

  it('coverName: the role and the label quoted, no rect; the role alone without a label, never the id; an empty label quoted', () => {
    const cover = (label: string | null): UiNode => node({ role: 'button', label, identifier: 'id_cover', rect: rect(24, 780, 354, 44) });
    expect(coverName(cover('Sign in'))).toBe('button "Sign in"');
    expect(coverName(cover(null))).toBe('button');
    expect(coverName(cover(''))).toBe('button ""');
  });

  it('quoted keeps the role, label, id and a copy of the rect — never the subtree, nor the value', () => {
    const full = node({ ...button, value: 'v', children: [node({})] });
    const q = quoted(full);
    expect(q).toEqual(button);
    expect(q.rect).not.toBe(full.rect);
  });
});

describe('an input labelled by its own text: said by its length in every form, never quoted (ADR 0043, A54)', () => {
  const OWN = 'hunter2!';
  const input = node({ role: 'textfield', label: OWN, value: OWN, identifier: 'pw', rect: rect(0, 40, 100, 10) });

  it.each([
    ['labelWords', labelWords(input), '<its text, 8 characters>'],
    ['nodeText', nodeText(input), 'textfield <its text, 8 characters> (0,40 100x10)'],
    ['coverText reaching past its rect', coverText(input, rect(0, 0, 100, 60)), 'textfield <its text, 8 characters> (0,40 100x10, reaching 0,0 100x60)'],
    ['outsideScrollViewText', outsideScrollViewText(input), 'outside its scroll view textfield <its text, 8 characters> (0,40 100x10)'],
    ['coverName', coverName(input), 'textfield <its text, 8 characters> at 0,40 100x10'],
    ['listedText', listedText(input, input.label), '<its text, 8 characters> at 0,40 100x10'],
  ])('%s', (_, said, expected) => {
    expect(said).toBe(expected);
  });

  it('a quoted copy keeps the rule by its flag, not the value: the same words, past its read', () => {
    const q = quoted(input);
    expect(q).toEqual({ role: 'textfield', label: OWN, identifier: 'pw', rect: rect(0, 40, 100, 10), ownText: true });
    expect(nodeText(q)).toBe(nodeText(input));
    expect(coverName(q)).toBe(coverName(input));
  });

  it('padded alike: the label and the value equal once trimmed', () => {
    expect(nodeText({ ...input, label: ` ${OWN} ` })).toBe('textfield <its text, 8 characters> (0,40 100x10)');
  });

  it('not the rule: a label the app built around the text, a value no label shows, a non-input whose label is its value, an empty field', () => {
    expect(nodeText({ ...input, label: `Password ${OWN}` })).toBe(`textfield "Password ${OWN}" (0,40 100x10)`);
    expect(nodeText({ ...input, label: 'Password' })).toBe('textfield "Password" (0,40 100x10)');
    expect(nodeText({ ...input, role: 'text' })).toBe(`text "${OWN}" (0,40 100x10)`);
    expect(nodeText({ ...input, label: '', value: '' })).toBe('textfield id:pw (0,40 100x10)');
    expect(quoted({ ...input, role: 'text' })).not.toHaveProperty('ownText');
  });

  it('listedText under `every-label`: every label by its length and rect, `null` for none', () => {
    expect(listedText({ ...input, label: 'Card 4111 1111' }, 'Card 4111 1111', 'every-label')).toBe('<14 characters> at 0,40 100x10');
    expect(listedText({ ...input, label: null }, null, 'every-label')).toBe('null at 0,40 100x10');
  });
});

describe("an assert's own subject (`subject`): quoted, but a not-known-plain input's partly masked reading by its length (ADR 0043, A103)", () => {
  const field = (over: Partial<UiNode>): UiNode =>
    node({ role: 'textfield', label: 'Password', value: '•••••t', identifier: 'pw', rect: rect(0, 40, 100, 10), ...over });

  it.each([
    ['a secure input', field({ secure: true })],
    ['an input whose source names no masking', field({})],
    ['a quoted copy of an input, which keeps no `secure`', quoted(field({ secure: false }))],
  ])('a partly masked reading of %s: by its length, untrimmed, and the rect in a list', (_, n) => {
    expect(subjectWords(n, ' •••••t')).toBe('<7 characters>');
    expect(listedText(n, '•••••t', 'subject')).toBe('<6 characters> at 0,40 100x10');
  });

  it.each([
    ['an input said plain', field({ secure: false }), '•••••t'],
    ['a whole mask, which holds no typed character', field({ secure: true }), '••••••'],
    ['a non-input', field({ role: 'cell' }), 'Visa •••• 4321'],
    ["an input's own plain text (no own-text rule: the assert quotes its subject)", field({ label: 'hunter2', value: 'hunter2' }), 'hunter2'],
  ])('quoted: %s', (_, n, text) => {
    expect(subjectWords(n, text)).toBe(JSON.stringify(text));
    expect(listedText(n, text, 'subject')).toBe(JSON.stringify(text));
  });

  it('`null` for no text, a secure input holding a value too', () => {
    expect(subjectWords(field({}), null)).toBe('null');
    expect(subjectWords(field({ value: 'Secret42', secure: true }), null)).toBe('null');
  });
  it("a secure input's reading with no bullet (A189): by its length, its label repeating it too; its placeholder, or a quoted copy's text, quoted", () => {
    const hidden = field({ label: 'Secret42', value: 'Secret42', secure: true });
    expect(subjectWords(hidden, 'Secret42')).toBe('<8 characters>');
    expect(listedText(hidden, 'Secret42', 'subject')).toBe('<8 characters> at 0,40 100x10');
    expect(subjectWords(field({ value: 'Secret42', secure: true }), 'Password')).toBe('"Password"');
    expect(subjectWords(field({ value: 'Password', placeholder: 'Password', secure: true }), 'Password')).toBe('"Password"');
    expect(subjectWords(field({ value: 'Secret42' }), 'Secret42')).toBe('"Secret42"');
    // A padded password: its label, trimmed when read, is its reading too.
    expect(subjectWords(field({ label: 'hunter2', value: 'hunter2 ', secure: true }), 'hunter2')).toBe('<7 characters>');
  });
});

describe('the edges of the own-text rule (ui-tree/node-words.ts#textWords), one at a time', () => {
  const input = node({ role: 'textfield', label: 'hunter2!', value: 'hunter2!', identifier: 'pw', rect: rect(0, 40, 100, 10) });

  it('no text: `null`, even for an input that holds a value — and a quoted copy of an input with no label claims no own text', () => {
    expect(listedText(input, null)).toBe('null');
    expect(quoted({ ...input, label: null })).not.toHaveProperty('ownText');
  });

  it('an empty input labelled by its empty text: quoted, never `<its text, 0 characters>`', () => {
    const empty = { ...input, label: '', value: '' };
    expect(labelWords(empty)).toBe('""');
    expect(listedText(empty, '')).toBe('""');
    expect(labelWords({ ...input, label: '  ', value: '  ' })).toBe('"  "');
  });

  it("a quoted copy's flag is for its own label alone: another text beside it is quoted", () => {
    const q = quoted(input);
    expect(listedText(q, 'hunter2!')).toBe('<its text, 8 characters> at 0,40 100x10');
    expect(listedText(q, 'Sign in')).toBe('"Sign in"');
  });

  it('a quoted copy whose label is blank, the flag set: quoted, never `<its text, 0 characters>`', () => {
    expect(labelWords({ role: 'textfield', label: '  ', identifier: null, rect: rect(0, 0, 1, 1), ownText: true })).toBe('"  "');
  });

  it('an input with no value: its label quoted; one whose value is padded: its own text, the value trimmed', () => {
    expect(labelWords({ ...input, value: undefined })).toBe('"hunter2!"');
    expect(labelWords({ ...input, value: '  hunter2!  ' })).toBe('<its text, 8 characters>');
  });

  it('under `every-label`, a label is counted trimmed', () => {
    expect(listedText(input, '  1234  ', 'every-label')).toBe('<4 characters> at 0,40 100x10');
  });

  it("a presented layer's label is always quoted (layerLabelWords)", () => {
    expect(layerLabelWords('Delete?')).toBe('"Delete?"');
    expect(layerLabelWords('')).toBe('""');
  });
});
