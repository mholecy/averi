import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BLOCK } from '../../scripts/differential/differential.js';
import { censusReport } from '../../scripts/differential/golden.js';
import { IOS_ROLE_MAP } from '../../src/adapters/ios-node.js';
import { everyNode } from '../../src/adapters/types.js';
import { parseDump } from '../helpers/android-dumps.js';
import { APP_COPY_IN_TREE_READ, EXCUSES, inputsIn, IOS_INPUT_TYPES, leakCheck, MASK, OWN_ARGUMENTS, quotesIn, sentinelled, swapped, TREE_READ, type Excuse, type Input, type Replied } from '../../scripts/differential/golden-spec/leak.js';

// The golden leak judge (scripts/differential/golden-spec/leak.ts): ADR 0043's A54 rule — no reply quotes an input's
// own text — judged over every replayed reply. Its reading of a raw tree's inputs, the sentinel transform, and the
// judge with its named exceptions, each on hand-made payloads and replies.

const wda = (...children: object[]) => JSON.stringify({ value: { type: 'Application', label: 'App', children: [{ type: 'Window', children }] }, sessionId: 's' });
const idb = (...nodes: object[]) => JSON.stringify([{ type: 'Application', AXLabel: 'App', AXValue: null }, ...nodes]);
const dump = (...nodes: string[]) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${nodes.join('')}</hierarchy>`;
const node = (attrs: Record<string, string>) => `<node ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')} />`;

describe('inputsIn: the inputs of a raw tree, as the harness reads them', () => {
  it('WDA: each input type, its value — none where it is empty or the placeholder — and whether it is secure', () => {
    const payload = wda(
      { type: 'TextField', rawIdentifier: 'name', value: 'Jan Šťastný', placeholderValue: 'e.g. Jan' },
      { type: 'SecureTextField', rawIdentifier: 'pin', value: '••••', placeholderValue: '4 digits' },
      { type: 'TextField', rawIdentifier: 'email', value: 'jan@example.com', placeholderValue: 'jan@example.com' },
      { type: 'TextView', rawIdentifier: 'note', value: null },
      { type: 'StaticText', rawIdentifier: 'title', label: 'Name', value: 'Name' },
    );
    expect(inputsIn(payload, 'wda')).toEqual([
      { key: 'name#0', value: 'Jan Šťastný', secure: false },
      { key: 'pin#0', value: '••••', secure: true },
      { key: 'email#0', secure: false },
      { key: 'note#0', secure: false },
    ]);
  });

  it('idb: AXValue of each input type (idb tells no placeholder apart); secure by its subrole AXSecureTextField', () => {
    const payload = idb(
      { type: 'TextField', AXUniqueId: 'name', AXValue: 'e.g. Jan' },
      { type: 'TextField', subrole: 'AXSecureTextField', AXUniqueId: 'pin', AXValue: '4 digits' },
      { type: 'TextArea', AXUniqueId: 'm', AXValue: '' },
      { type: 'Button', AXUniqueId: 'b', AXValue: 'x' },
    );
    expect(inputsIn(payload, 'idb')).toEqual([
      { key: 'name#0', value: 'e.g. Jan', secure: false },
      { key: 'pin#0', value: '4 digits', secure: true },
      { key: 'm#0', secure: false },
    ]);
  });

  it('uiautomator: an EditText, an AutoCompleteTextView, a Compose scroll text input — their text decoded; a node marked password of no input class none, as averi reads it (A181)', () => {
    const payload = dump(
      node({ class: 'android.widget.EditText', 'resource-id': 'a.name', text: 'Jan &#352;', focusable: 'true', 'long-clickable': 'true' }),
      node({ class: 'android.widget.EditText', 'resource-id': 'a.name', text: '' }),
      node({ class: 'android.widget.AutoCompleteTextView', 'resource-id': '', text: 'Bra' }),
      node({ class: 'android.widget.HorizontalScrollView', 'resource-id': 'a.user', text: 'jan', focusable: 'true', 'long-clickable': 'true' }),
      node({ class: 'android.widget.ScrollView', 'resource-id': 'a.list', text: '', focusable: 'true', 'long-clickable': 'false' }),
      node({ class: 'android.widget.TextView', 'resource-id': 'a.title', text: 'Name' }),
      node({ class: 'android.view.View', 'resource-id': 'a.pin', text: '•••••t', password: 'true' }),
      node({ class: 'android.widget.EditText', 'resource-id': 'a.pin', text: '•••••t', password: 'true' }),
    );
    expect(inputsIn(payload, 'uiautomator')).toEqual([
      { key: 'a.name#0', value: 'Jan Š', secure: false },
      { key: 'a.name#1', secure: false },
      { key: '#0', value: 'Bra', secure: false },
      { key: 'a.user#0', value: 'jan', secure: false },
      { key: 'a.pin#0', value: '•••••t', secure: true },
    ]);
    // averi's own reading of the same dump: the same inputs, so the judge judges what averi masks (A181).
    expect([...everyNode(parseDump(payload))].filter((n) => n.role === 'textfield').map((n) => [n.identifier, n.secure ?? null])).toEqual([
      ['a.name', null],
      ['a.name', null],
      [null, null],
      ['a.user', null],
      ['a.pin', true],
    ]);
  });

  it("iOS: every element type averi reads as a text field is one the harness reads as an input", () => {
    const textfields = Object.entries(IOS_ROLE_MAP).filter(([, role]) => role === 'textfield').map(([type]) => type);
    expect(textfields.length).toBeGreaterThan(0);
    expect(textfields.filter((t) => !IOS_INPUT_TYPES.has(t))).toEqual([]);
  });
});

describe('sentinelled: every input holds a sentinel of its own', () => {
  it('WDA: a value, an empty field and a placeholder-only one each take a distinct sentinel; a secure field\'s keeps bullets in front', () => {
    const payload = wda(
      { type: 'TextField', rawIdentifier: 'name', value: 'Jan', placeholderValue: 'e.g. Jan' },
      { type: 'SecureTextField', rawIdentifier: 'pin', value: '••••', placeholderValue: '4 digits' },
      { type: 'TextField', rawIdentifier: 'email', value: 'jan@example.com', placeholderValue: 'jan@example.com' },
      { type: 'StaticText', rawIdentifier: 'title', label: 'Name', value: 'Name' },
    );
    const s = sentinelled(payload, 'wda');
    expect(inputsIn(s.payload, 'wda')).toEqual([
      { key: 'name#0', value: 'ZqaXvaKwa', secure: false },
      { key: 'pin#0', value: '••••ZqbXvbKwb', secure: true },
      { key: 'email#0', value: 'ZqcXvcKwc', secure: false },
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

  it('the bullets in front follow the field, not its text: an EMPTY secure field takes them, a plain field holding a bullet does not', () => {
    const payload = wda(
      { type: 'SecureTextField', rawIdentifier: 'pin', value: '4 digits', placeholderValue: '4 digits' },
      { type: 'TextField', rawIdentifier: 'card', value: 'Visa •••• 4321', placeholderValue: 'Card' },
    );
    expect([...sentinelled(payload, 'wda').sentinels]).toEqual([
      ['pin#0', '••••ZqaXvaKwa'],
      ['card#0', 'ZqbXvbKwb'],
    ]);
  });

  it("with no bullet (A189): a secure field's sentinel bare and padded, as a hidden password field reads its plain text; a plain one's as ever", () => {
    const payload = idb(
      { type: 'TextField', subrole: 'AXSecureTextField', AXUniqueId: 'pin', AXValue: '4 digits' },
      { type: 'TextField', AXUniqueId: 'name', AXValue: 'Jan' },
    );
    const s = sentinelled(payload, 'idb', new Map(), 'none');
    expect(inputsIn(s.payload, 'idb')).toEqual([
      { key: 'pin#0', value: 'ZqaXvaKwa ', secure: true },
      { key: 'name#0', value: 'ZqbXvbKwb', secure: false },
    ]);
    expect(s.swaps).toEqual([['4 digits', 'ZqaXvaKwa '], ['Jan', 'ZqbXvbKwb']]);
    const dumped = sentinelled(dump(node({ class: 'android.widget.EditText', 'resource-id': 'a.pin', password: 'true', text: 'Password' })), 'uiautomator', new Map(), 'none');
    expect(inputsIn(dumped.payload, 'uiautomator')).toEqual([{ key: 'a.pin#0', value: 'ZqaXvaKwa ', secure: true }]);
  });

  it('idb and uiautomator: AXValue, and `text` (added where the dump writes none); a second tree of the capture keeps the first\'s sentinels by key', () => {
    expect(inputsIn(sentinelled(idb({ type: 'TextField', AXUniqueId: 'n', AXValue: '' }, { type: 'TextField', subrole: 'AXSecureTextField', AXUniqueId: 'p', AXValue: '' }), 'idb').payload, 'idb')).toEqual([
      { key: 'n#0', value: 'ZqaXvaKwa', secure: false },
      { key: 'p#0', value: '••••ZqbXvbKwb', secure: true },
    ]);
    const shown = sentinelled(dump(node({ class: 'android.widget.EditText', 'resource-id': 'a.name', text: 'Jan &amp; co' }), node({ class: 'android.widget.EditText', 'resource-id': 'a.pin', password: 'true' })), 'uiautomator');
    expect(inputsIn(shown.payload, 'uiautomator')).toEqual([
      { key: 'a.name#0', value: 'ZqaXvaKwa', secure: false },
      { key: 'a.pin#0', value: '••••ZqbXvbKwb', secure: true },
    ]);
    expect(shown.swaps).toEqual([['Jan & co', 'ZqaXvaKwa']]);
    const afterBack = sentinelled(dump(node({ class: 'android.widget.EditText', 'resource-id': 'a.pin', text: '' }), node({ class: 'android.widget.EditText', 'resource-id': 'a.note', text: '' })), 'uiautomator', shown.sentinels);
    expect(inputsIn(afterBack.payload, 'uiautomator')).toEqual([
      { key: 'a.pin#0', value: '••••ZqbXvbKwb', secure: false },
      { key: 'a.note#0', value: 'ZqcXvcKwc', secure: false },
    ]);
  });

  it('swapped: a string that IS a recorded value, and a selector condition whose whole value it is, take its sentinel', () => {
    const swaps: [string, string][] = [['Jan Š', 'ZqaXvaKwa'], ['4 digits', 'ZqbXvbKwb'], ['Jan', 'ZqcXvcKwc']];
    expect(swapped({ element: { id: 'name' }, text: 'Jan Š', also: ['Jan', 3] }, swaps)).toEqual({ element: { id: 'name' }, text: 'ZqaXvaKwa', also: ['ZqcXvcKwc', 3] });
    expect(swapped({ selector: 'role:textfield text:"Jan Š"', filter: 'value:Jan', at: 'label:"4 digits"' }, swaps)).toEqual({
      selector: 'role:textfield text:"ZqaXvaKwa"',
      filter: 'value:"ZqcXvcKwc"',
      at: 'label:"ZqbXvbKwb"',
    });
    // Only a whole value: an expected copy that holds one, a regex condition, an identifier keep it — and a word that
    // only ends in a field's name (`context:`, `sub-text:`) is no condition.
    const kept = { error: 'PIN must have 4 digits', selector: 'text~"Jan Š" id:"Jan"', text: 'Jan Šťastný', note: 'context:Jan sub-text:"Jan Š"' };
    expect(swapped(kept, swaps)).toEqual(kept);
  });
});

describe('leakCheck: one capture\'s replies judged against its inputs\' texts', () => {
  const NAME: Input = { key: 'lab.f.name#0', value: 'Jan Šťastný', secure: false };
  const row = (target: string, reply: string, args: Record<string, unknown> = { selector: `id:"${target}"` }): Replied => ({ target, verb: 'tap', tool: 'tap', args, reply });

  it('green where no reply quotes four characters of a text; an input with no text, or one shorter than four, judges nothing', () => {
    const c = leakCheck('run/f.xml', 'values', [row('a', 'Tapped id:"a" at 1,2'), row('b', 'Ján tapped')], [NAME, { key: 'x#0', secure: false }, { key: 'y#0', value: 'Ján', secure: false }], []);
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

  it('the excerpt says every input\'s text by its length — an excused run of it, and another input\'s text, too', () => {
    const MAIL: Input = { key: 'lab.f.mail#0', value: 'jan@example.com', secure: false };
    const asked = row('a', 'got "Jan Šťastný jan@example.com"', { text: 'Jan Šťastný' });
    const quoted = leakCheck('run/f.xml', 'values', [asked], [NAME, MAIL], [OWN_ARGUMENTS]);
    expect(quoted.reply.split('\n')[1]).toBe(
      '- a tap: lab.f.mail#0 (15 characters): got "<11 characters of lab.f.name#0> <15 characters of lab.f.mail#0>"',
    );
  });

  it('an excuse lets a run through and is counted by name; a run it does not excuse still quotes', () => {
    const excuses: Excuse[] = [OWN_ARGUMENTS];
    const asked = row('a', 'FAIL text:"Jan Šťastný" — got "Jan Š"', { element: { id: 'n' }, text: 'Jan Šťastný' });
    expect(leakCheck('run/f.xml', 'values', [asked], [NAME], excuses).reply).toBe('No reply quotes an input\'s text: 1 reply, 1 text (excused: own arguments 1)');
    const partly = row('b', 'got "Jan Šťastný"', { text: 'Jan Šť' });
    expect(leakCheck('run/f.xml', 'values', [partly], [NAME], excuses).mismatch).toBe('quotes an input\'s text: 1 of 1 replies');
  });
});

describe('the excuses golden applies (EXCUSES), each found in the raw census', () => {
  const NAME: Input = { key: 'n#0', value: 'Jan Šťastný', secure: false };
  const asked = (tool: string, reply: string, args: Record<string, unknown> = {}): Replied => ({ target: 'n', verb: 'snapshot', tool, args, reply });
  const judged = (row: Replied, input: Input = NAME) => leakCheck('r/f', 'values', [row], [input], EXCUSES);

  it('are the four', () => {
    expect(EXCUSES.map((e) => e.name)).toEqual(['own arguments', 'the tree read', "the app's copy in the tree read", 'a mask']);
  });

  it('on an input\'s text in the tree read, at most one excuse answers for the run judged: by its secure mark and its bullets — none for a secure reading that is no mask', () => {
    const json = (value: string) => asked('ui_snapshot', `[\n  {\n    "role": "textfield",\n    "value": "${value}"\n  }\n]`);
    const which = (value: string, secure: boolean) => {
      const input: Input = { key: 'f#0', value, secure };
      return EXCUSES.filter((e) => e.excuses(json(value), [...value].slice(-4).join(''), input)).map((e) => e.name);
    };
    expect(which('Visa •••• 4321', false)).toEqual(['the tree read']);
    expect(which('Visa •••• 4321', true)).toEqual([]);
    expect(which('4 digits', true)).toEqual([]);
    expect(which('4 digits', false)).toEqual(['the tree read']);
    expect(which('••••', true)).toEqual(['a mask']);
    expect(which('••••', false)).toEqual(['a mask']);
  });

  it('the tree read: what ui_snapshot\'s JSON holds — not its note beneath, nor another tool\'s reply', () => {
    const tree = '[\n  {\n    "role": "textfield",\n    "label": "Jan Šťastný",\n    "placeholder": "e.g. Jan Šťastný",\n    "value": "Jan Šťastný"\n  }\n]';
    expect(judged(asked('ui_snapshot', tree)).reply).toBe('No reply quotes an input\'s text: 1 reply, 1 text (excused: the tree read 1)');
    expect(judged(asked('ui_snapshot', `${tree}${BLOCK}⚠ near "Jan Šťastný"`)).mismatch).toBeDefined();
    expect(judged(asked('ui_snapshot', '⚠ "Jan Šťastný" is not JSON')).mismatch).toBeDefined();
    expect(judged(asked('assert', tree)).mismatch).toBeDefined();
    // A secure field's text with no bullet is not the tree read's: averi prints it all bullets (A189).
    expect(TREE_READ.excuses(asked('ui_snapshot', tree), 'Jan ', { ...NAME, secure: true })).toBe(false);
  });

  it("a secure reading with no bullet has no excuse (A189): idb's placeholder of an empty secure field, printed all bullets, quotes nothing", () => {
    const PIN: Input = { key: 'pin#0', value: '4 digits', secure: true };
    const json = (value: string) => asked('ui_snapshot', `[\n  {\n    "role": "textfield",\n    "secure": true,\n    "value": "${value}"\n  }\n]`);
    expect(judged(json('••••••••'), PIN).reply).toBe("No reply quotes an input's text: 1 reply, 1 text");
    expect(EXCUSES.filter((e) => e.excuses(json('4 digits'), 'digi', PIN))).toEqual([]);
    expect(judged(json('4 digits'), PIN).mismatch).toBe("quotes an input's text: 1 of 1 replies");
  });

  it("the app's copy in the tree read: a secure input's text outside every input's label and value (the lab's form-errors PIN error), nowhere else", () => {
    const PIN: Input = { key: 'pin#0', value: '4 digits', secure: true };
    const tree = (value: string, label: string | null = null) =>
      asked('ui_snapshot', JSON.stringify([{ role: 'textfield', label, secure: true, error: 'PIN must have 4 digits', value }, { role: 'text', label: 'Use 4 digits' }], null, 2));
    expect(APP_COPY_IN_TREE_READ.excuses(tree('••••••••'), 'digi', PIN)).toBe(true);
    expect(judged(tree('••••••••'), PIN).reply).toBe("No reply quotes an input's text: 1 reply, 1 text (excused: the app's copy in the tree read 1)");
    // An input's value or label holding it, a plain input's text, the note beneath: no.
    expect(APP_COPY_IN_TREE_READ.excuses(tree('4 digits'), 'digi', PIN)).toBe(false);
    expect(APP_COPY_IN_TREE_READ.excuses(tree('••••••••', 'PIN, 4 digits'), 'digi', PIN)).toBe(false);
    expect(APP_COPY_IN_TREE_READ.excuses(tree('••••••••'), 'digi', { ...PIN, secure: false })).toBe(false);
    expect(APP_COPY_IN_TREE_READ.excuses(asked('ui_snapshot', `[]${BLOCK}PIN must have 4 digits`), 'digi', PIN)).toBe(false);
  });

  it('on the lab\'s captured views-password-reveal (A163, A189): a shown password is the tree read\'s; Material\'s hidden one and its empty one\'s hint have no excuse, averi printing them all bullets', () => {
    const xml = readFileSync(new URL('../fixtures/truth/android-averi_lab-api33/views-password-reveal.xml', import.meta.url), 'utf8');
    const json = (value: string) => asked('ui_snapshot', `[\n  {\n    "role": "textfield",\n    "value": "${value}"\n  }\n]`);
    const which = (input: Input) => EXCUSES.filter((e) => e.excuses(json(input.value ?? ''), [...(input.value ?? '')].slice(-4).join(''), input)).map((e) => e.name);
    expect(inputsIn(xml, 'uiautomator').map((input) => [input.key, input.value ?? null, input.value === undefined ? [] : which(input)])).toEqual([
      ['lab.views-password-reveal.view.empty#0', 'Password', []],
      ['lab.views-password-reveal.view.hidden#0', 'Secret42', []],
      ['lab.views-password-reveal.view.shown#0', 'Secret42', ['the tree read']],
      ['lab.views-password-reveal.compose.empty#0', null, []],
      ['lab.views-password-reveal.compose.hidden#0', '••••••••', ['a mask']],
      ['lab.views-password-reveal.compose.shown#0', 'Secret42', ['the tree read']],
    ]);
  });

  it("a secure reading masked in part has no excuse (A157): ui_snapshot prints it all bullets, and a run of it is a quote", () => {
    const PIN: Input = { key: 'pin#0', value: '••••ZqbXvbKwb', secure: true };
    const json = (value: string) => asked('ui_snapshot', `[\n  {\n    "role": "textfield",\n    "label": "${value}",\n    "secure": true,\n    "value": "${value}"\n  }\n]`);
    expect(judged(json('•••••••••••••'), PIN).reply).toBe("No reply quotes an input's text: 1 reply, 1 text (excused: a mask 1)");
    expect(EXCUSES.filter((e) => e.excuses(json('••••ZqbXvbKwb'), 'ZqbX', PIN))).toEqual([]);
    expect(judged(json('••••ZqbXvbKwb'), PIN).mismatch).toBe("quotes an input's text: 1 of 1 replies");
  });

  it('a mask: a run all bullets says no typed character — the runs of a mask with a character shown that hold it are judged', () => {
    const fail = 'FAIL  element id:"pin" with text "2580" exists — element found but content was: "••••"';
    expect(judged(asked('assert', fail), { key: 'pin#0', value: '••••', secure: true }).reply).toBe('No reply quotes an input\'s text: 1 reply, 1 text (excused: a mask 1)');
    expect(judged(asked('assert', 'content was: "•••••t"'), { key: 'pin#0', value: '•••••t', secure: true }).mismatch).toBeDefined();
    const pin: Input = { key: 'pin#0', value: '•••••t', secure: true };
    expect(MASK.excuses(asked('assert', '"••••"'), '••••', pin)).toBe(true);
    expect(MASK.excuses(asked('assert', '"•••t"'), '•••t', pin)).toBe(false);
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

describe('censusReport: the leak checks of a run with no excuse, each with its reply', () => {
  it('heads each leak check by capture, target and verdict, its reply beneath; other checks are left out', () => {
    const NAME: Input = { key: 'n#0', value: 'Jan Šťastný', secure: false };
    const quoting = leakCheck('r/f.xml', 'values', [{ target: 'a', verb: 'tap', tool: 'tap', args: {}, reply: 'near "Jan Šťastný"' }], [NAME], []);
    const clean = leakCheck('r/f.xml', 'sentinels', [{ target: 'a', verb: 'tap', tool: 'tap', args: {}, reply: 'Tapped' }], [NAME], []);
    const tap = { ...clean, target: 'a', verb: 'tap' as const };
    expect(censusReport([{ recording: 'r/f.xml', checks: [tap, quoting, clean], broken: [] }]).split('\n')).toEqual([
      '# Leak census, no excuse: 2 leak checks, 1 quoting',
      '',
      "## r/f.xml values leak — quotes an input's text: 1 of 1 replies",
      "Quotes an input's text: 1 of 1 replies, 1 text",
      '- a tap: n#0 (11 characters): near "<11 characters of n#0>"',
      '',
      '## r/f.xml sentinels leak — ok',
      "No reply quotes an input's text: 1 reply, 1 text",
    ]);
  });
});
