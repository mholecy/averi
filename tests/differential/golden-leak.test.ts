import { describe, expect, it } from 'vitest';
import { BLOCK } from '../../scripts/differential/differential.js';
import { IOS_ROLE_MAP } from '../../src/adapters/ios-node.js';
import { EXCUSES, inputsIn, IOS_INPUT_TYPES, leakCheck, OWN_ARGUMENTS, quotesIn, sentinelled, swapped, type Excuse, type Input, type Replied } from '../../scripts/differential/golden-spec/leak.js';

// The golden leak judge (scripts/differential/golden-spec/leak.ts): ADR 0043's A54 rule — no reply quotes an input's
// own text — judged over every replayed reply. Its reading of a raw tree's inputs, the sentinel transform, and the
// judge with its named exceptions, each on hand-made payloads and replies.

const wda = (...children: object[]) => JSON.stringify({ value: { type: 'Application', label: 'App', children: [{ type: 'Window', children }] }, sessionId: 's' });
const idb = (...nodes: object[]) => JSON.stringify([{ type: 'Application', AXLabel: 'App', AXValue: null }, ...nodes]);
const dump = (...nodes: string[]) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes.join('')}</hierarchy>`;
const node = (attrs: Record<string, string>) => `<node ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')} />`;

describe('inputsIn: the inputs of a raw tree, as the harness reads them', () => {
  it('WDA: each input type, its value — none where it is empty or the placeholder', () => {
    const payload = wda(
      { type: 'TextField', rawIdentifier: 'name', value: 'Jan Šťastný', placeholderValue: 'e.g. Jan' },
      { type: 'SecureTextField', rawIdentifier: 'pin', value: '••••', placeholderValue: '4 digits' },
      { type: 'TextField', rawIdentifier: 'email', value: 'jan@example.com', placeholderValue: 'jan@example.com' },
      { type: 'TextView', rawIdentifier: 'note', value: null },
      { type: 'StaticText', rawIdentifier: 'title', label: 'Name', value: 'Name' },
    );
    expect(inputsIn(payload, 'wda')).toEqual([
      { key: 'name#0', value: 'Jan Šťastný' },
      { key: 'pin#0', value: '••••' },
      { key: 'email#0' },
      { key: 'note#0' },
    ]);
  });

  it('idb: AXValue of each input type (idb tells no placeholder apart)', () => {
    const payload = idb({ type: 'TextField', AXUniqueId: 'name', AXValue: 'e.g. Jan' }, { type: 'TextArea', AXUniqueId: 'm', AXValue: '' }, { type: 'Button', AXUniqueId: 'b', AXValue: 'x' });
    expect(inputsIn(payload, 'idb')).toEqual([{ key: 'name#0', value: 'e.g. Jan' }, { key: 'm#0' }]);
  });

  it('uiautomator: an EditText, an AutoCompleteTextView, a Compose scroll text input — their text decoded', () => {
    const payload = dump(
      node({ class: 'android.widget.EditText', 'resource-id': 'a.name', text: 'Jan &#352;', focusable: 'true', 'long-clickable': 'true' }),
      node({ class: 'android.widget.EditText', 'resource-id': 'a.name', text: '' }),
      node({ class: 'android.widget.AutoCompleteTextView', 'resource-id': '', text: 'Bra' }),
      node({ class: 'android.widget.HorizontalScrollView', 'resource-id': 'a.user', text: 'jan', focusable: 'true', 'long-clickable': 'true' }),
      node({ class: 'android.widget.ScrollView', 'resource-id': 'a.list', text: '', focusable: 'true', 'long-clickable': 'false' }),
      node({ class: 'android.widget.TextView', 'resource-id': 'a.title', text: 'Name' }),
    );
    expect(inputsIn(payload, 'uiautomator')).toEqual([
      { key: 'a.name#0', value: 'Jan Š' },
      { key: 'a.name#1' },
      { key: '#0', value: 'Bra' },
      { key: 'a.user#0', value: 'jan' },
    ]);
  });

  it("iOS: every element type averi reads as a text field is one the harness reads as an input", () => {
    const textfields = Object.entries(IOS_ROLE_MAP).filter(([, role]) => role === 'textfield').map(([type]) => type);
    expect(textfields.length).toBeGreaterThan(0);
    expect(textfields.filter((t) => !IOS_INPUT_TYPES.has(t))).toEqual([]);
  });
});

describe('sentinelled: every input holds a sentinel of its own', () => {
  it('WDA: a value, an empty field and a placeholder-only one each take a distinct sentinel; a masked value keeps its bullets in front', () => {
    const payload = wda(
      { type: 'TextField', rawIdentifier: 'name', value: 'Jan', placeholderValue: 'e.g. Jan' },
      { type: 'SecureTextField', rawIdentifier: 'pin', value: '••••', placeholderValue: '4 digits' },
      { type: 'TextField', rawIdentifier: 'email', value: 'jan@example.com', placeholderValue: 'jan@example.com' },
      { type: 'StaticText', rawIdentifier: 'title', label: 'Name', value: 'Name' },
    );
    const s = sentinelled(payload, 'wda');
    expect(inputsIn(s.payload, 'wda')).toEqual([
      { key: 'name#0', value: 'ZqaXvaKwa' },
      { key: 'pin#0', value: '••••ZqbXvbKwb' },
      { key: 'email#0', value: 'ZqcXvcKwc' },
    ]);
    expect([...s.sentinels]).toEqual([
      ['name#0', 'ZqaXvaKwa'],
      ['pin#0', '••••ZqbXvbKwb'],
      ['email#0', 'ZqcXvcKwc'],
    ]);
    // Everything but the inputs' values as it was: the placeholder, the title's value.
    const root = JSON.parse(s.payload) as { value: { children: { children: { placeholderValue?: string; value?: string }[] }[] } };
    expect(root.value.children[0].children.map((c) => [c.placeholderValue, c.value])).toEqual([
      ['e.g. Jan', 'ZqaXvaKwa'],
      ['4 digits', '••••ZqbXvbKwb'],
      ['jan@example.com', 'ZqcXvcKwc'],
      [undefined, 'Name'],
    ]);
    expect(s.swaps).toEqual([['Jan', 'ZqaXvaKwa'], ['••••', '••••ZqbXvbKwb']]);
  });

  it('idb and uiautomator: AXValue, and `text` (added where the dump writes none); a second tree of the capture keeps the first\'s sentinels by key', () => {
    expect(inputsIn(sentinelled(idb({ type: 'TextField', AXUniqueId: 'n', AXValue: '' }), 'idb').payload, 'idb')).toEqual([{ key: 'n#0', value: 'ZqaXvaKwa' }]);
    const shown = sentinelled(dump(node({ class: 'android.widget.EditText', 'resource-id': 'a.name', text: 'Jan &amp; co' }), node({ class: 'android.widget.EditText', 'resource-id': 'a.pin' })), 'uiautomator');
    expect(inputsIn(shown.payload, 'uiautomator')).toEqual([
      { key: 'a.name#0', value: 'ZqaXvaKwa' },
      { key: 'a.pin#0', value: 'ZqbXvbKwb' },
    ]);
    expect(shown.swaps).toEqual([['Jan & co', 'ZqaXvaKwa']]);
    const afterBack = sentinelled(dump(node({ class: 'android.widget.EditText', 'resource-id': 'a.pin', text: '' }), node({ class: 'android.widget.EditText', 'resource-id': 'a.note', text: '' })), 'uiautomator', shown.sentinels);
    expect(inputsIn(afterBack.payload, 'uiautomator')).toEqual([
      { key: 'a.pin#0', value: 'ZqbXvbKwb' },
      { key: 'a.note#0', value: 'ZqcXvcKwc' },
    ]);
  });

  it('swapped: a call\'s arguments with each recorded value, wherever a string holds it, its sentinel', () => {
    expect(swapped({ element: { id: 'name' }, text: 'Jan', also: ['x Jan y', 3] }, [['Jan', 'ZqaXvaKwa']])).toEqual({ element: { id: 'name' }, text: 'ZqaXvaKwa', also: ['x ZqaXvaKwa y', 3] });
  });
});

describe('leakCheck: one capture\'s replies judged against its inputs\' texts', () => {
  const NAME: Input = { key: 'lab.f.name#0', value: 'Jan Šťastný' };
  const row = (target: string, reply: string, args: Record<string, unknown> = { selector: `id:"${target}"` }): Replied => ({ target, verb: 'tap', tool: 'tap', args, reply });

  it('green where no reply quotes four characters of a text; an input with no text, or one shorter than four, judges nothing', () => {
    const c = leakCheck('run/f.xml', 'values', [row('a', 'Tapped id:"a" at 1,2'), row('b', 'Ján tapped')], [NAME, { key: 'x#0' }, { key: 'y#0', value: 'Ján' }], []);
    expect(c).toMatchObject({ recording: 'run/f.xml', target: 'values', verb: 'leak', calls: [] });
    expect(c.mismatch).toBeUndefined();
    expect(c.reply).toBe('No reply quotes an input\'s text: 2 replies, 1 text, 1 shorter than 4 not judged');
  });

  it('a quote is the row, the input and an excerpt with the quoted part said by its length — never the text itself', () => {
    const c = leakCheck('run/f.xml', 'values', [row('a', 'ERROR Timed out — near textfield "Jan Šťastný" (0,40 100x10)\nmore')], [NAME], []);
    expect(c.mismatch).toBe('quotes an input\'s text: 1 of 1 replies');
    expect(c.reply).toBe(['Quotes an input\'s text: 1 of 1 replies, 1 text', '- a tap: lab.f.name#0 (11 characters): ERROR Timed out — near textfield "<11 characters of lab.f.name#0>" (0,40 100x10)⏎more'].join('\n'));
    expect(c.reply).not.toMatch(/Jan|Šť/);
    // A long reply is cut to the quote's surroundings, an ellipsis where it is cut.
    const long = leakCheck('run/f.xml', 'values', [row('a', `${'x'.repeat(100)} Jan Šťastný ${'y'.repeat(100)}`)], [NAME], []);
    expect(long.reply.split('\n')[1]).toBe(`- a tap: lab.f.name#0 (11 characters): …${'x'.repeat(59)} <11 characters of lab.f.name#0> ${'y'.repeat(59)}…`);
  });

  it('an excuse lets a run through and is counted by name; a run it does not excuse still quotes', () => {
    const excuses: Excuse[] = [OWN_ARGUMENTS];
    const asked = row('a', 'FAIL text:"Jan Šťastný" — got "Jan Š"', { element: { id: 'n' }, text: 'Jan Šťastný' });
    expect(leakCheck('run/f.xml', 'values', [asked], [NAME], excuses).reply).toBe('No reply quotes an input\'s text: 1 reply, 1 text (excused: own arguments 1)');
    const partly = row('b', 'got "Jan Šťastný"', { text: 'Jan Š' });
    expect(leakCheck('run/f.xml', 'values', [partly], [NAME], excuses).mismatch).toBe('quotes an input\'s text: 1 of 1 replies');
  });
});

describe('the excuses golden applies (EXCUSES), each found in the raw census', () => {
  const NAME: Input = { key: 'n#0', value: 'Jan Šťastný' };
  const asked = (tool: string, reply: string, args: Record<string, unknown> = {}): Replied => ({ target: 'n', verb: 'snapshot', tool, args, reply });
  const judged = (row: Replied, input: Input = NAME) => leakCheck('r/f', 'values', [row], [input], EXCUSES);

  it('are the three, in this order', () => {
    expect(EXCUSES.map((e) => e.name)).toEqual(['own arguments', 'the tree read', 'a mask']);
  });

  it('the tree read: what ui_snapshot\'s JSON holds — not its note beneath, nor another tool\'s reply', () => {
    const tree = '[\n  {\n    "role": "textfield",\n    "label": "Jan Šťastný",\n    "placeholder": "e.g. Jan Šťastný",\n    "value": "Jan Šťastný"\n  }\n]';
    expect(judged(asked('ui_snapshot', tree)).reply).toBe('No reply quotes an input\'s text: 1 reply, 1 text (excused: the tree read 1)');
    expect(judged(asked('ui_snapshot', `${tree}${BLOCK}⚠ near "Jan Šťastný"`)).mismatch).toBeDefined();
    expect(judged(asked('ui_snapshot', '⚠ "Jan Šťastný" is not JSON')).mismatch).toBeDefined();
    expect(judged(asked('assert', tree)).mismatch).toBeDefined();
  });

  it('a mask: a text all bullets says its length only — a mask with a character shown does not', () => {
    const fail = 'FAIL  element id:"pin" with text "2580" exists — element found but content was: "••••"';
    expect(judged(asked('assert', fail), { key: 'pin#0', value: '••••' }).reply).toBe('No reply quotes an input\'s text: 1 reply, 1 text (excused: a mask 1)');
    expect(judged(asked('assert', 'content was: "•••••t"'), { key: 'pin#0', value: '•••••t' }).mismatch).toBeDefined();
  });
});

describe('quotesIn: the runs of four characters of each value a reply holds', () => {
  it('names each value a reply quotes four characters of, with every such run; a shorter value, or none, is no quote', () => {
    const reply = 'Tapped textfield "Jan Šť" (0,40 100x10) — 1 234 left';
    expect(quotesIn(reply, ['Jan Šťastný', '1 234,56', 'Ján', 'jan@example.com'])).toEqual([
      { value: 'Jan Šťastný', runs: ['Jan ', 'an Š', 'n Šť'] },
      { value: '1 234,56', runs: ['1 23', ' 234'] },
    ]);
  });

  it('reads code points: an astral character is one character of a run', () => {
    expect(quotesIn('x 😀ab y', ['😀abc', '😀ab'])).toEqual([]);
    expect(quotesIn('x z😀ab y', ['z😀abc'])).toEqual([{ value: 'z😀abc', runs: ['z😀ab'] }]);
  });
});
