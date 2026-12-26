import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { createIosTreeSource, IdbEmptyTreeError, IdbNoFrontmostError, IdbTreeSource, parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { rebootSimulatorAdvice } from '../../src/adapters/simulator-reboot.js';
import { IDB_TYPEABLE } from '../../src/adapters/ios-typing.js';
import { refusalOf } from '../../src/adapters/typeable.js';
import { recordedSpinner } from '../helpers/live-records.js';
import { fakeFetch, fakeSpawn, tempDerivedData, WDA_STATUS } from '../helpers/fake-wda.js';
import { IOS_ROLE_MAP, type RawIosElement } from '../../src/adapters/ios-node.js';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { ExecError, type ExecFn, type ExecResult } from '../../src/adapters/exec.js';
import { PersistentReadError } from '../../src/adapters/types.js';
import type { IdbHelper } from '../../src/adapters/idb-helper.js';
import type { UiNode } from '../../src/adapters/types.js';
import { fillField } from '../../src/interact/fill.js';
import { fillReply } from '../../src/interact/fill-text.js';
import { FakeAdapter } from '../helpers/fake.js';
import { NO_EYES } from '../helpers/eyes.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

const asIdb = (r: RawIosElement) => ({
  type: r.type, AXLabel: r.label, AXUniqueId: r.identifier, AXValue: r.value, frame: r.rect,
});
const asWda = (r: RawIosElement) => ({
  type: r.type, rawIdentifier: r.identifier, label: r.label, value: r.value, rect: r.rect,
  isVisible: '1', isEnabled: '1', children: [],
});
// JSON.stringify drops undefined fields, as idb omits them.
const viaIdb = (r: RawIosElement): UiNode => parseIdbDescribeAll(JSON.stringify([asIdb(r)])).children[0];
// A WDA root must carry a string type, so the case goes under one.
const viaWda = (r: RawIosElement): UiNode => parseWdaSourceValue({ type: 'Window', children: [asWda(r)] }).children[0];

const CASES: { name: string; raw: RawIosElement; expected: Omit<UiNode, 'children'>; wda?: Partial<UiNode> }[] = [
  {
    name: 'every field set, fractional frame → rounded integer points',
    raw: {
      type: 'Button', label: 'Log in', identifier: 'login_button', value: 'v',
      rect: { x: 20.5, y: 699.6, width: 350.4, height: 48 },
    },
    expected: { role: 'button', label: 'Log in', identifier: 'login_button', value: 'v', rect: { x: 21, y: 700, width: 350, height: 48 } },
  },
  {
    name: 'empty strings are null',
    raw: { type: 'StaticText', label: '', identifier: '', value: '', rect: { x: 0, y: 0, width: 1, height: 1 } },
    expected: { role: 'text', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 1, height: 1 } },
  },
  {
    name: 'nulls are null',
    raw: { type: 'TextField', label: null, identifier: null, value: null, rect: { x: 1, y: 2, width: 3, height: 4 } },
    expected: { role: 'textfield', label: null, identifier: null, value: null, rect: { x: 1, y: 2, width: 3, height: 4 } },
    wda: { secure: false },
  },
  {
    // Measured on WDA; the idb row is constructed (idb types that field TextField).
    name: 'a SearchField is an input, its typed text its value (WDA measured, idb constructed)',
    raw: { type: 'SearchField', label: 'Search', identifier: 'search', value: 'milk', rect: { x: 16, y: 120, width: 370, height: 36 } },
    expected: { role: 'textfield', label: 'Search', identifier: 'search', value: 'milk', rect: { x: 16, y: 120, width: 370, height: 36 } },
  },
  {
    name: 'absent fields are null and a missing rect is the zero rect',
    raw: { type: 'Image' },
    expected: { role: 'image', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 0, height: 0 } },
  },
  {
    name: 'an unknown type is `other`, with its fields kept',
    raw: { type: 'SomeFutureType', label: 'x', identifier: 'y', rect: { x: 0, y: 0, width: 2, height: 2 } },
    expected: { role: 'other', label: 'x', identifier: 'y', value: null, rect: { x: 0, y: 0, width: 2, height: 2 } },
  },
  {
    name: 'no type at all is `other`',
    raw: { label: 'untyped' },
    expected: { role: 'other', label: 'untyped', identifier: null, value: null, rect: { x: 0, y: 0, width: 0, height: 0 } },
  },
  {
    name: 'a type that is a prototype key of the role map is `other`, not a function',
    raw: { type: 'constructor', label: 'ctor' },
    expected: { role: 'other', label: 'ctor', identifier: null, value: null, rect: { x: 0, y: 0, width: 0, height: 0 } },
  },
  {
    name: 'negative and .5 coordinates round like the rest (half up, towards +∞)',
    raw: { type: 'Other', rect: { x: -2.4, y: 1.5, width: 2.5, height: -1.6 } },
    expected: { role: 'container', label: null, identifier: null, value: null, rect: { x: -2, y: 2, width: 3, height: -2 } },
  },
];

describe('iOS node normalization — one owner, pinned through BOTH tree sources', () => {
  for (const { name, raw, expected, wda } of CASES) {
    it(`idb: ${name}`, () => {
      expect(viaIdb(raw)).toEqual({ ...expected, children: [] });
    });
    it(`wda: ${name}`, () => {
      expect(viaWda(raw)).toEqual({ ...expected, ...wda, sourceVisible: true, children: [] });
    });
  }

  it("wda: its visibility, and whether it is an accessibility element, are kept as said, and absent where not said", () => {
    const said = (isVisible?: string, isAccessible?: string) => parseWdaSourceValue({ type: 'Window', children: [{ type: 'Other', isVisible, isAccessible }] }).children[0];
    expect(said('0').sourceVisible).toBe(false);
    expect(said('1').sourceVisible).toBe(true);
    expect('sourceVisible' in said()).toBe(false);
    expect(said('0', '1')).toMatchObject({ sourceVisible: false, sourceAccessible: true });
    expect(said('1', '0')).toMatchObject({ sourceVisible: true, sourceAccessible: false });
    expect('sourceAccessible' in said('1')).toBe(false);
  });

  it('every type in the shared role map lands on the same role through both sources', () => {
    for (const [type, role] of Object.entries(IOS_ROLE_MAP)) {
      expect(viaIdb({ type }).role, type).toBe(role);
      expect(viaWda({ type }).role, type).toBe(role);
    }
  });

  it('each node gets its own rect object — nodes are mutated downstream and must not share one', () => {
    const tree = parseIdbDescribeAll(JSON.stringify([{ type: 'Button' }, { type: 'Button' }]));
    expect(tree.children[0].rect).not.toBe(tree.children[1].rect);
    const nested = parseWdaSourceValue({ type: 'Other', children: [{ type: 'Other' }] });
    expect(nested.rect).not.toBe(nested.children[0].rect);
  });
});

const IDB_DESCRIBE_ALL = JSON.stringify([
  {
    type: 'Button', AXLabel: 'Log in', AXUniqueId: 'login_button', AXValue: '',
    frame: { x: 20.5, y: 700, width: 350, height: 48 },
  },
  {
    type: 'TextField', AXLabel: 'Username', AXUniqueId: 'username_field', AXValue: 'alice',
    frame: { x: 20, y: 400, width: 350, height: 44 },
  },
  { type: 'StaticText', AXLabel: 'Welcome back', AXUniqueId: null, AXValue: null },
]);

describe('parseIdbDescribeAll — the flat list and what only it needs', () => {
  const tree = parseIdbDescribeAll(IDB_DESCRIBE_ALL);

  it('wraps the flat element list under a synthetic 0x0 container root', () => {
    expect(tree).toMatchObject({
      role: 'container', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 0, height: 0 },
    });
    expect(tree.children).toHaveLength(3);
    expect(tree.children.every((c) => c.children.length === 0)).toBe(true);
    expect(tree.flatList).toBe(true);
    expect(tree.children.every((c) => c.flatList === undefined)).toBe(true);
  });

  it('normalizes roles, identifiers, values and rounds frames', () => {
    expect(tree.children[0]).toMatchObject({
      role: 'button', label: 'Log in', identifier: 'login_button', value: null,
      rect: { x: 21, y: 700, width: 350, height: 48 },
    });
    expect(tree.children[1]).toMatchObject({ role: 'textfield', value: 'alice' });
    expect(tree.children[2]).toMatchObject({
      role: 'text', identifier: null, rect: { x: 0, y: 0, width: 0, height: 0 },
    });
  });

  it('pairs a same-identifier text BELOW a textfield as its error; the title above is not an error', () => {
    // Measured: a field's title and its validation message share the field's accessibilityIdentifier.
    const withError = parseIdbDescribeAll(
      JSON.stringify([
        {
          type: 'StaticText', AXLabel: 'Amount', AXUniqueId: 'payment.form.amount_input', AXValue: null,
          frame: { x: 20, y: 380, width: 100, height: 18 },
        },
        {
          type: 'TextField', AXLabel: 'Amount', AXUniqueId: 'payment.form.amount_input', AXValue: '',
          frame: { x: 20, y: 400, width: 350, height: 44 },
        },
        {
          type: 'StaticText', AXLabel: 'Value is too small', AXUniqueId: 'payment.form.amount_input', AXValue: null,
          frame: { x: 20, y: 448, width: 200, height: 16 },
        },
        {
          type: 'TextField', AXLabel: 'Note', AXUniqueId: 'note_input', AXValue: null,
          frame: { x: 20, y: 500, width: 350, height: 44 },
        },
      ]),
    );
    const amount = withError.children.find((n) => n.role === 'textfield' && n.identifier === 'payment.form.amount_input');
    expect(amount?.error).toBe('Value is too small');
    const note = withError.children.find((n) => n.identifier === 'note_input');
    expect(note?.error).toBeUndefined();
  });

  it('leaves error unset when no same-identifier text sits below the field', () => {
    expect(tree.children[1].error).toBeUndefined();
  });

  it('a pristine form whose fields and titles all share one component id reports no error (tests/fixtures/idb-swift-form-number-pad.json)', async () => {
    // Every field and title share one identifier, so the text below a field is the next field's title.
    const pad = JSON.parse(await readFile(new URL('../fixtures/idb-swift-form-number-pad.json', import.meta.url), 'utf8')) as { elements: unknown[] };
    const fields = parseIdbDescribeAll(JSON.stringify(pad.elements)).children.filter(
      (n) => n.role === 'textfield' && n.identifier === 'TextFieldWithComponentStyle',
    );
    expect(fields.length).toBe(11);
    expect(fields.map((f) => f.error)).toEqual(fields.map(() => undefined));
  });

  it('a payload that is not an array is a loud error, not an empty screen', () => {
    expect(() => parseIdbDescribeAll('{"elements":[]}')).toThrow(/did not return an array/);
  });
});

// idb hands an empty UIKit field's placeholder out as its AXValue.
describe('parseIdbDescribeAll — batch-4\'s real form-format dump: an empty field\'s mask or placeholder is its value', () => {
  /** Whole: a copy trimmed to the fields averi reads would hide what the parser sees. */
  const raw = async () => JSON.stringify((JSON.parse(await readFile(new URL('../fixtures/idb-lab-form-format-empty.json', import.meta.url), 'utf8')) as { elements: unknown[] }).elements);
  const field = (tree: UiNode, id: string) => tree.children.find((n) => n.identifier === `lab.form-format.${id}`);

  it('the record: the date field\'s AXValue the mask, no AXLabel, subrole null, traits TextEntry and Scrollable', async () => {
    const date = (JSON.parse(await raw()) as Record<string, unknown>[]).find((e) => e.AXUniqueId === 'lab.form-format.date');
    expect(date).toMatchObject({ type: 'TextField', AXLabel: null, AXValue: '__.__.____', subrole: null, traits: ['TextEntry', 'Scrollable', 'TextOperationsAvailable'] });
  });

  it('13 elements, flat; each empty field a textfield whose value is what the field shows empty, never a label', async () => {
    const tree = parseIdbDescribeAll(await raw());
    expect(tree.children).toHaveLength(13);
    expect(tree.flatList).toBe(true);
    const fields = ['iban', 'amount', 'ibanShown', 'date', 'phone'].map((id) => {
      const n = field(tree, id);
      return [id, n?.role, n?.label, n?.value, n?.secure];
    });
    expect(fields).toEqual([
      ['iban', 'textfield', null, 'SK00 0000 0000 …', false],
      ['amount', 'textfield', null, '0,00', false],
      ['ibanShown', 'textfield', null, 'SK00 0000 0000 …', false],
      ['date', 'textfield', null, '__.__.____', false],
      ['phone', 'textfield', null, '+421', false],
    ]);
    expect(field(tree, 'date')?.rect).toEqual({ x: 20, y: 382, width: 362, height: 34 });
  });

  it('the parsed mask is a mask template (D51): a fill of `31122026` over it lands, reformatted', async () => {
    const elements = JSON.parse(await raw()) as Record<string, unknown>[];
    let shown = '__.__.____';
    const tree = () => parseIdbDescribeAll(JSON.stringify(elements.map((e) => (e.AXUniqueId === 'lab.form-format.date' ? { ...e, AXValue: shown } : e))));
    const fake = new FakeAdapter({ form: tree() }, 'form');
    fake.platform = 'ios';
    fake.uiTree = async () => tree();
    fake.typeText = async (text) => {
      fake.typed.push(text);
      for (const digit of text) shown = shown.replace('_', digit);
    };
    const result = await fillField(fake, 'id:lab.form-format.date', '31122026', { ambiguous: 'first', timeoutMs: 200, pollMs: 2, eyes: NO_EYES });
    expect(shown).toBe('31.12.2026');
    expect(result).toMatchObject({ readBack: { kind: 'landed' }, reformatted: { added: 2, respaced: 0 } });
    expect(fake.typed).toEqual(['31122026']);
    expect(fillReply(result, 'id:lab.form-format.date')).toContain('the field shows them reformatted: 2 separators added');
  });
});

/**
 * idb spells a spinner two ways: with the UpdatesFrequently trait (SwiftUI), or valued 1 with the trait Scrollable at
 * spinner size (UIKit, React Native).
 */
describe('parseIdbDescribeAll — idb\'s two spellings of a spinner (D50)', () => {
  const one = (el: Record<string, unknown>): UiNode => parseIdbDescribeAll(JSON.stringify([el])).children[0];
  const truthElements = async (file: string): Promise<Record<string, unknown>[]> =>
    JSON.parse(await readFile(new URL(`../fixtures/truth/${file}`, import.meta.url), 'utf8')) as Record<string, unknown>[];
  const heldSpinner = async (id: string): Promise<Record<string, unknown>> =>
    (await truthElements('ios-iphone17-ios27/held-spinners.idb.json')).find((e) => e.AXUniqueId === id)!;
  const uikit = (): Promise<Record<string, unknown>> => heldSpinner('lab.held-spinners.uikit');

  it.each([false, true])("the recorded spinner (Held.swift's ProgressView, through idb; nested capture: %s) reads `progress`, its value kept", (nested) => {
    expect(one(recordedSpinner(nested))).toMatchObject({ role: 'progress', label: null, value: '1', rect: { x: 191, y: 427, width: 20, height: 20 } });
  });

  it('with the trait, no value test and no label test: valued 0, unvalued, labelled or not, it is progress', () => {
    const spinner = recordedSpinner();
    expect(one({ ...spinner, AXValue: '0' }).role).toBe('progress');
    expect(one({ ...spinner, AXValue: null }).role).toBe('progress');
    expect(one({ ...spinner, AXLabel: '' }).role).toBe('progress');
    expect(one({ ...spinner, traits: ['UpdatesFrequently'] }).role).toBe('progress');
    expect(one({ ...spinner, AXLabel: 'Loading' })).toMatchObject({ role: 'progress', label: 'Loading' });
  });

  it('the lab\'s held-spinners: the unlabelled and the labelled SwiftUI ProgressView (the trait) and UIKit\'s spinner (no trait) — each `progress`', async () => {
    expect(one(await heldSpinner('lab.held-spinners.swiftui'))).toMatchObject({ role: 'progress', label: null, value: '1' });
    expect(one(await heldSpinner('lab.held-spinners.labelled'))).toMatchObject({ role: 'progress', label: 'Loading', value: '1' });
    expect(await uikit()).toMatchObject({ AXValue: '1', traits: ['Scrollable'], frame: { width: 20, height: 20 } });
    expect(one(await uikit())).toMatchObject({ role: 'progress', label: 'In progress', value: '1' });
  });

  it('the lab\'s rn-spinner: React Native\'s <ActivityIndicator>, listed without its testID — `progress`', async () => {
    const [, spinner] = await truthElements('ios-rn-iphone17-ios27/rn-spinner.idb.json');
    expect(spinner).toMatchObject({ type: 'GenericElement', AXUniqueId: null, AXValue: '1', traits: ['Scrollable'] });
    expect(one(spinner!)).toMatchObject({ role: 'progress', label: 'In progress' });
  });

  it('without the trait, each part narrows it: unvalued, valued 0, past 40 pt either way, no area, another trait beside `Scrollable`, no traits — `other`', async () => {
    const spinner = await uikit();
    const at = (width: number, height: number) => ({ ...spinner, frame: { x: 191, y: 413, width, height } });
    expect(one({ ...spinner, AXValue: null }).role).toBe('other');
    expect(one({ ...spinner, AXValue: '0' }).role).toBe('other');
    expect(one(at(41, 41)).role).toBe('other');
    expect(one(at(41, 20)).role).toBe('other');
    expect(one(at(20, 41)).role).toBe('other');
    expect(one(at(0, 0)).role).toBe('other');
    expect(one(at(0, 20)).role).toBe('other');
    expect(one(at(20, 0)).role).toBe('other');
    expect(one({ ...spinner, traits: ['NotEnabled', 'Scrollable'] }).role).toBe('other');
    expect(one({ ...spinner, traits: [] }).role).toBe('other');
    expect(one({ ...spinner, traits: null }).role).toBe('other');
    expect(one(at(40, 40)).role).toBe('progress');
  });

  it("a GenericElement with neither spelling stays `other` — the keyboard's spacer (form-keyboard.idb.json)", async () => {
    const spacer = (await truthElements('ios-iphone17-ios27/form-keyboard.idb.json')).find((e) => e.type === 'GenericElement');
    expect(spacer).toMatchObject({ traits: ['Scrollable', 'Spacer'] });
    expect(one(spacer!).role).toBe('other');
    expect(one({ ...spacer!, traits: null }).role).toBe('other');
  });

  it('another type with either spelling keeps its own role — a StaticText clock is text, an Other a container', async () => {
    const frame = { x: 20, y: 100, width: 80, height: 20 };
    expect(one({ type: 'StaticText', AXLabel: null, AXValue: '00:12', traits: ['StaticText', 'UpdatesFrequently'], frame }).role).toBe('text');
    expect(one({ type: 'Other', AXLabel: null, AXValue: '1', traits: ['UpdatesFrequently'], frame }).role).toBe('container');
    expect(one({ ...(await uikit()), type: 'StaticText' }).role).toBe('text');
  });
});

function fakeExec(responses: Record<string, string>) {
  const calls: { full: string; timeoutMs?: number }[] = [];
  const fn: ExecFn = async (cmd, args, opts): Promise<ExecResult> => {
    const full = [cmd, ...args].join(' ');
    calls.push({ full, timeoutMs: opts?.timeoutMs });
    for (const [prefix, out] of Object.entries(responses)) {
      if (full.startsWith(prefix)) return { stdout: Buffer.from(out), stderr: '' };
    }
    return { stdout: Buffer.alloc(0), stderr: '' };
  };
  return { fn, calls };
}

describe('IdbTreeSource — the idb adapter at the seam', () => {
  it('read runs describe-all for the bound UDID (never the `booted` alias) under a 15 s budget, after the Xcode probe', async () => {
    const { fn, calls } = fakeExec({ 'idb ui describe-all': IDB_DESCRIBE_ALL });
    const tree = await new IdbTreeSource({ udid: 'AAAA-1111', exec: fn }).read();
    expect(calls[0]?.full).toBe('xcrun --find simctl');
    expect(calls.at(-1)).toEqual({ full: 'idb ui describe-all --json --udid AAAA-1111', timeoutMs: 15_000 });
    expect(tree.children[0]).toMatchObject({ role: 'button', identifier: 'login_button' });
  });

  it('every read is a fresh graph — a node mutated after one read is not seen by the next', async () => {
    const { fn } = fakeExec({ 'idb ui describe-all': IDB_DESCRIBE_ALL });
    const source = new IdbTreeSource({ udid: 'AAAA-1111', exec: fn });
    const first = await source.read();
    first.children[0].label = 'mutated';
    expect((await source.read()).children[0].label).toBe('Log in');
  });

  it('dispose has nothing to release: resolves, runs nothing, and a read still works afterwards', async () => {
    const { fn, calls } = fakeExec({ 'idb ui describe-all': IDB_DESCRIBE_ALL });
    const source = new IdbTreeSource({ udid: 'AAAA-1111', exec: fn });
    await source.dispose();
    await source.dispose();
    expect(calls).toEqual([]);
    expect((await source.read()).children).toHaveLength(3);
  });
});

describe('IdbTreeSource — types what idb types: IDB_TYPEABLE, and a text only WebDriverAgent types refused (typeWide)', () => {
  it('typeable is IDB_TYPEABLE', () => {
    expect(new IdbTreeSource({ udid: 'AAAA-1111', exec: fakeExec({}).fn }).typeable).toBe(IDB_TYPEABLE);
  });

  it('typeWide refuses in idb\'s words (ADR 0037), with no note — nothing sent to the device', async () => {
    const { fn, calls } = fakeExec({});
    await expect(new IdbTreeSource({ udid: 'AAAA-1111', exec: fn }).typeWide('Šťastný')).rejects.toThrow(
      new Error(refusalOf('Šťastný', IDB_TYPEABLE)),
    );
    expect(calls).toEqual([]);
  });
});

// For 1 to 2 s after a launch idb still lists the previous app's tree.
describe('IdbTreeSource.applicationLabel — which app a read is of', () => {
  const F = { x: 0, y: 0, width: 402, height: 874 };
  const BUTTON = { type: 'Button', AXLabel: 'Cancel', frame: { x: 16, y: 90, width: 60, height: 30 } };
  const label = (payload: unknown[]) => {
    const exec = fakeExec({ 'idb ui describe-all': JSON.stringify(payload) });
    return { answer: new IdbTreeSource({ udid: 'AAAA-1111', exec: exec.fn }).applicationLabel(), calls: exec.calls };
  };

  it("the Application element's AXLabel, in one describe-all — the same read as read()", async () => {
    const { answer, calls } = label([{ type: 'Application', AXLabel: 'Contacts', frame: F }, BUTTON]);
    expect(await answer).toEqual({ kind: 'label', label: 'Contacts' });
    expect(calls.filter((c) => c.full.startsWith('idb'))).toEqual([{ full: 'idb ui describe-all --json --udid AAAA-1111', timeoutMs: 15_000 }]);
  });

  it("SpringBoard's label is a single space, returned as read — not trimmed to nothing", async () => {
    expect(await label([{ type: 'Application', AXLabel: ' ', frame: F }, BUTTON]).answer).toEqual({ kind: 'label', label: ' ' });
  });

  it("SpringBoard's answer carries the alert shape of the same read (ios-system-alert.ts#alertShapeInIdb); no other label does", async () => {
    const title = { type: 'StaticText', AXLabel: 'Open in “AveriLab”?', frame: { x: 71, y: 409, width: 260, height: 20 } };
    const { answer, calls } = label([{ type: 'Application', AXLabel: ' ', frame: F }, title, BUTTON]);
    expect(await answer).toEqual({
      kind: 'label',
      label: ' ',
      candidate: { title: 'Open in “AveriLab”?', buttons: [{ label: 'Cancel', centre: { x: 46, y: 105 } }] },
    });
    expect(calls.filter((c) => c.full.startsWith('idb'))).toHaveLength(1);
    expect(await label([{ type: 'Application', AXLabel: 'Contacts', frame: F }, title, BUTTON]).answer).toStrictEqual({ kind: 'label', label: 'Contacts' });
  });

  it('found by type, not by place', async () => {
    expect(await label([BUTTON, { type: 'Application', AXLabel: 'Contacts', frame: F }]).answer).toEqual({ kind: 'label', label: 'Contacts' });
  });

  it("an Application with no label, or an empty one, is unlabelled, and so is a list with no Application — the read cannot say", async () => {
    expect(await label([{ type: 'Application', frame: F }, BUTTON]).answer).toEqual({ kind: 'unlabelled' });
    expect(await label([{ type: 'Application', AXLabel: null, frame: F }, BUTTON]).answer).toEqual({ kind: 'unlabelled' });
    expect(await label([{ type: 'Application', AXLabel: '', frame: F }, BUTTON]).answer).toEqual({ kind: 'unlabelled' });
    expect(await label([BUTTON]).answer).toEqual({ kind: 'unlabelled' });
  });

  it("an empty payload throws IdbEmptyTreeError, as read() does — idb's launch transient is no tree, not a tree of the wrong app", async () => {
    const zero = { x: 0, y: 0, width: 0, height: 0 };
    await expect(label([{ type: 'Application', AXLabel: 'Contacts', frame: zero }]).answer).rejects.toBeInstanceOf(IdbEmptyTreeError);
  });
});

// A lone full-frame Application is idb's normal launch transient, so it stays a tree.
describe('IdbTreeSource — an empty tree is a read error, not a screen on which nothing matches', () => {
  const ZERO = { x: 0, y: 0, width: 0, height: 0 };
  const read = (payload: unknown[]) =>
    new IdbTreeSource({ udid: 'AAAA-1111', exec: fakeExec({ 'idb ui describe-all': JSON.stringify(payload) }).fn }).read();

  it('`[]` throws IdbEmptyTreeError naming the empty list', async () => {
    const error = await read([]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IdbEmptyTreeError);
    expect((error as Error).message).toMatch(/^idb returned an empty accessibility tree \(an empty list\)/);
  });

  it('the measured payload — a LABELLED Application at {{0, 0}, {0, 0}} — throws, and the message names the cause, the check, the trigger and the ways out', async () => {
    const error = await read([{ type: 'Application', AXLabel: 'dbosbanking', AXFrame: '{{0, 0}, {0, 0}}', frame: ZERO }]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IdbEmptyTreeError);
    expect((error as Error).message).toBe(
      'idb returned an empty accessibility tree (only a 0×0 Application)\n' +
        'The app may still be rendered: idb can stay stuck like this for minutes on a rendered screen. ' +
        'Compare with screenshot; if the screen is rendered, the tree source is stuck, not the app. ' +
        'The measured trigger is an earlier WebDriverAgent session on this simulator (e.g. treeSource: wda; ' +
        'likely any XCTest-based driver): every app launched after it starts with an empty idb tree. ' +
        'averi re-enables accessibility automation before each launch, but only a NEW app process picks it up: ' +
        'terminate the app and launch it again through averi (terminate_app, then launch_app) — a launch_app on the ' +
        'running app keeps the same stuck process; if that does not clear it, ' +
        'reboot the simulator (`xcrun simctl shutdown AAAA-1111 && xcrun simctl boot AAAA-1111`); ' +
        'app.ios.treeSource: wda in averi.yaml reads the tree through WebDriverAgent instead',
    );
  });

  it('the source\'s error is the unretried form: no re-read clause, no "read again" advice', async () => {
    const error = (await read([{ type: 'Application', frame: ZERO }]).catch((e: unknown) => e)) as IdbEmptyTreeError;
    expect(error.reread).toBeUndefined();
    expect(error.message).not.toMatch(/retried|read again|one more read|launch_app returned/);
  });

  it('with `reread`, the first line is verbatim and the advice opens with the re-read, then the unretried advice whole', () => {
    const plain = new IdbEmptyTreeError('AAAA-1111', ['Application']).message;
    const retried = new IdbEmptyTreeError('AAAA-1111', ['Application'], { reread: 1_000 }).message;
    const [head, ...advice] = plain.split('\n');
    expect(retried).toBe(
      `${head}\n` +
        'The read was retried once after 1 s and was still empty; a healthy idb had a tree with area ' +
        'by +1 s on 10 of 10 measured launches, so the rest of this applies (a first render slower than that on ' +
        'a loaded host is unmeasured: if launch_app returned under about two seconds ago, one more read settles it). ' +
        advice.join('\n'),
    );
  });

  it('the reboot advice names the bound simulator, through the one owner, and never says stderr, <udid> or booted', async () => {
    const error = await new IdbTreeSource({ udid: 'BBBB-2222', exec: fakeExec({ 'idb ui describe-all': '[]' }).fn })
      .read()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IdbEmptyTreeError);
    const message = (error as Error).message;
    expect(message).toContain(`if that does not clear it, ${rebootSimulatorAdvice('BBBB-2222')}; `);
    expect(message).toContain('`xcrun simctl shutdown BBBB-2222 && xcrun simctl boot BBBB-2222`');
    expect(message).not.toMatch(/stderr/i);
    expect(message).not.toContain('<udid>');
    expect(message).not.toMatch(/\bbooted\b/);
  });

  it('several elements, every one zero-area (or degenerate), still throws — area, not count, is the signature; and only an Application is called one', async () => {
    const lone = await read([{ type: 'Other', frame: ZERO }]).catch((e: unknown) => e);
    expect((lone as Error).message).toMatch(/^idb returned an empty accessibility tree \(1 element, none with any area\)\n/);
    await expect(
      read([
        { type: 'Application', frame: ZERO },
        { type: 'StaticText', AXLabel: 'ghost', frame: { x: 10, y: 10, width: 0, height: 20 } },
        { type: 'Button', AXLabel: 'flat', frame: { x: 10, y: 10, width: 20, height: -1 } },
      ]),
    ).rejects.toThrow(/^idb returned an empty accessibility tree \(3 elements, none with any area\)\n/);
  });

  it('a lone FULL-FRAME Application passes — idb\'s normal launch transient is a tree, not an error', async () => {
    const tree = await read([{ type: 'Application', AXLabel: 'MyPort', frame: { x: 0, y: 0, width: 402, height: 874 } }]);
    expect(tree.children).toEqual([expect.objectContaining({ label: 'MyPort', rect: { x: 0, y: 0, width: 402, height: 874 } })]);
  });

  it('a 1×1 element is enough area to be a tree — the threshold is "any", not "screen-sized"', async () => {
    const tree = await read([{ type: 'Application', frame: ZERO }, { type: 'Other', frame: { x: 0, y: 0, width: 1, height: 1 } }]);
    expect(tree.children).toHaveLength(2);
  });

  it('a normal tree passes, its zero-area elements included', async () => {
    const tree = await read(JSON.parse(IDB_DESCRIBE_ALL) as unknown[]);
    expect(tree.children).toHaveLength(3);
    expect(tree.children[2]).toMatchObject({ role: 'text', rect: ZERO });
  });

  it('the parser itself stays pure: parseIdbDescribeAll still parses the stuck payload — only a READ refuses it', () => {
    expect(parseIdbDescribeAll(JSON.stringify([{ type: 'Application', frame: ZERO }])).children).toHaveLength(1);
  });
});

// An accessibility query too soon after a boot wedges the simulator's AX service until a reboot.
describe('IdbTreeSource — "named no frontmost application" is a named error that says only a reboot cures it', () => {
  const NO_FRONTMOST = "The simulator's accessibility service named no frontmost application";
  const failing = (stderr: string): ExecFn => async (cmd, args) => {
    if (cmd === 'idb') throw new ExecError({ command: ['idb', ...args].join(' '), exitCode: 1, stderr });
    return { stdout: Buffer.alloc(0), stderr: '' };
  };
  const source = (udid: string, stderr = NO_FRONTMOST) => new IdbTreeSource({ udid, exec: failing(stderr) });

  it('read() throws IdbNoFrontmostError — a PersistentReadError, so no poll retries it — with the cause, the measurement and the cure', async () => {
    const error = await source('AAAA-1111').read().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IdbNoFrontmostError);
    expect(error).toBeInstanceOf(PersistentReadError);
    expect((error as Error).message).toBe(
      "idb cannot read the UI tree: the simulator's accessibility service named no frontmost application — " +
        'it stays so until the simulator reboots, and averi does not retry the read\n' +
        'Measured 2026-10-31 on a lab simulator (9 reboots): an accessibility query made too soon after a boot ' +
        '(idb_companion started as the boot completed) leaves the accessibility service like this for every read after it; ' +
        're-fronting the app (launch_app on the running app), terminate_app then launch_app, a new idb_companion and ' +
        '30 s more of waiting each cured it 0 of 5 times. To cure it, ' +
        'reboot the simulator (`xcrun simctl shutdown AAAA-1111 && xcrun simctl boot AAAA-1111`), ' +
        'wait until the boot completes (`xcrun simctl bootstatus AAAA-1111 -b`) and start idb_companion a few seconds ' +
        'after that (3 s measured: 0 of 3 wedged); or set app.ios.treeSource: wda in averi.yaml to read the tree ' +
        'through WebDriverAgent instead',
    );
  });

  it('the reboot names the bound simulator through the one owner', async () => {
    const error = (await source('BBBB-2222').read().catch((e: unknown) => e)) as Error;
    expect(error.message).toContain(`To cure it, ${rebootSimulatorAdvice('BBBB-2222')}, `);
  });

  it('applicationLabel() throws it too — the same read', async () => {
    await expect(source('AAAA-1111').applicationLabel()).rejects.toBeInstanceOf(IdbNoFrontmostError);
  });

  it('the original idb failure rides on it as its cause', async () => {
    const error = (await source('AAAA-1111').read().catch((e: unknown) => e)) as Error;
    expect(error.cause).toBeInstanceOf(ExecError);
  });

  it('a timed-out describe-all is no IdbNoFrontmostError, even with the words in its stderr: a read that timed out', async () => {
    const timedOut: ExecFn = async (cmd, args) => {
      if (cmd === 'idb') throw new ExecError({ command: ['idb', ...args].join(' '), exitCode: null, stderr: NO_FRONTMOST, timedOut: true });
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    const error = (await new IdbTreeSource({ udid: 'AAAA-1111', exec: timedOut }).read().catch((e: unknown) => e)) as Error;
    expect(error).not.toBeInstanceOf(IdbNoFrontmostError);
    expect(error.message).toBe('idb timed out\nCommand timed out: idb ui describe-all --json --udid AAAA-1111');
    expect(error.cause).toBeInstanceOf(ExecError);
  });

  it('through the idb helper: an answer of code 1 with the words is IdbNoFrontmostError too', async () => {
    const helper = {
      run: async () => ({ kind: 'answer' as const, code: 1, stdout: Buffer.alloc(0), stderr: NO_FRONTMOST + '\n' }),
    } as unknown as IdbHelper;
    const cliCalls: string[] = [];
    const exec: ExecFn = async (cmd, args) => {
      if (cmd === 'idb') cliCalls.push(args.join(' '));
      return { stdout: Buffer.alloc(0), stderr: '' };
    };
    const error = await new IdbTreeSource({ udid: 'AAAA-1111', exec, helper }).read().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IdbNoFrontmostError);
    expect(cliCalls).toEqual([]);
  });

  it('any other idb failure says what failed first — its exit and stderr — the argv beneath, the ExecError its cause', async () => {
    const error = (await source('AAAA-1111', 'Target not found\nsecond line').read().catch((e: unknown) => e)) as Error;
    expect(error).not.toBeInstanceOf(PersistentReadError);
    expect(error.message).toBe('idb exited 1: Target not found\nCommand failed (exit 1): idb ui describe-all --json --udid AAAA-1111\nsecond line');
    expect(error.cause).toBeInstanceOf(ExecError);
  });

  it('a companion in trouble keeps its cause and remedy first (A229)', async () => {
    const stderr = "Failed to connect to companion at address TCPAddress(host='h', port=1): [Errno 61] Connect call failed ('::1', 1, 0, 0)";
    const error = (await source('AAAA-1111', stderr).read().catch((e: unknown) => e)) as Error;
    expect(error.message.split('\n')[0]).toBe(
      "idb's registry names a companion for this simulator that is gone. Run this, then repeat the step: `idb disconnect AAAA-1111`",
    );
  });

  it('applicationLabel() says it so too — the same read', async () => {
    const error = (await source('AAAA-1111', 'Target not found').applicationLabel().catch((e: unknown) => e)) as Error;
    expect(error.message.split('\n')[0]).toBe('idb exited 1: Target not found');
  });
});

describe('createIosTreeSource — which backend a kind gets, pinned by what the source DOES', () => {
  // Both fakes go to both kinds, so a kind wired to the wrong backend drives the wrong fake.
  async function fakes(describeAll: string) {
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fetcher = fakeFetch((url) => {
      if (url.endsWith('/status')) return spawner.spawns.length === 0 ? 'refused' : { status: 200, body: WDA_STATUS };
      return { status: 200, body: { value: { type: 'Application', label: 'FromWDA', children: [] }, sessionId: null } };
    });
    const exec = fakeExec({ 'idb ui describe-all': describeAll });
    return {
      spawner, fetcher, exec,
      deps: { exec: exec.fn, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 },
    };
  }

  it("'idb': a read is one describe-all carrying `--udid <the given id>`; no WebDriverAgent is spawned or asked", async () => {
    const { spawner, fetcher, exec, deps } = await fakes(IDB_DESCRIBE_ALL);
    const tree = await createIosTreeSource('idb', 'AAAA-1111', deps).read();
    expect(exec.calls.at(-1)?.full).toBe('idb ui describe-all --json --udid AAAA-1111');
    expect(tree.children[0]).toMatchObject({ identifier: 'login_button' });
    expect(spawner.spawns).toEqual([]);
    expect(fetcher.urls).toEqual([]);
  });

  it("'wda': a read brings a WebDriverAgent up for the given id and parses /source; idb is never asked for a tree", async () => {
    const { spawner, fetcher, exec, deps } = await fakes(IDB_DESCRIBE_ALL);
    const tree = await createIosTreeSource('wda', 'BBBB-2222', deps).read();
    expect(spawner.spawns).toHaveLength(1);
    expect(spawner.spawns[0].args).toContain('id=BBBB-2222');
    expect(fetcher.urls.at(-1)).toMatch(/\/source\?format=json&/);
    expect(tree).toMatchObject({ role: 'container', label: 'FromWDA' });
    expect(exec.calls.filter((c) => c.full.startsWith('idb'))).toEqual([]);
  });

  it("'auto' (A41a), WDA comes up: the first read brings it up and every read is WDA's; idb is never asked for a tree", async () => {
    const { spawner, exec, deps } = await fakes(IDB_DESCRIBE_ALL);
    const source = createIosTreeSource('auto', 'BBBB-2222', deps);
    expect(await source.read()).toMatchObject({ role: 'container', label: 'FromWDA' });
    expect(await source.read()).toMatchObject({ label: 'FromWDA' });
    expect(spawner.spawns).toHaveLength(1);
    expect(exec.calls.filter((c) => c.full.startsWith('idb'))).toEqual([]);
    expect(source.kind).toBe('wda');
    expect(source.fallback).toBeUndefined();
  });

  it("'auto' (A41a), WDA cannot come up (a WebDriverAgent not ours holds the port): every read is idb's, with the note", async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { dd } = await tempDerivedData(true);
    const spawner = fakeSpawn();
    const fetcher = fakeFetch(() => ({ status: 200, body: WDA_STATUS }));
    const exec = fakeExec({ 'idb ui describe-all': IDB_DESCRIBE_ALL });
    const source = createIosTreeSource('auto', 'AAAA-1111', { exec: exec.fn, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
    expect((await source.read()).children[0]).toMatchObject({ identifier: 'login_button' });
    await source.read();
    expect(spawner.spawns).toEqual([]);
    expect(fetcher.urls.filter((u) => u.endsWith('/status'))).toHaveLength(1);
    expect(exec.calls.filter((c) => c.full === 'idb ui describe-all --json --udid AAAA-1111')).toHaveLength(2);
    expect(source.kind).toBe('idb');
    expect(source.fallback?.note).toMatch(/^read through idb: WebDriverAgent did not come up/);
    expect(errors.mock.calls.flat().join('\n')).toMatch(/treeSource auto — WebDriverAgent did not come up, so this simulator's tree is read through idb: A WebDriverAgent answers \/status on port/);
    errors.mockRestore();
  });

  it("'wda': applicationLabel of a WebDriverAgent not up yet is declined — none started, no idb call", async () => {
    const { spawner, fetcher, exec, deps } = await fakes(IDB_DESCRIBE_ALL);
    expect(await createIosTreeSource('wda', 'BBBB-2222', deps).applicationLabel()).toEqual({ kind: 'declined' });
    expect(spawner.spawns).toEqual([]);
    expect(fetcher.urls).toEqual([]);
    expect(exec.calls.filter((c) => c.full.startsWith('idb'))).toEqual([]);
  });
});

// Synthetic: a real capture with one element flipped.
describe('idb `enabled` → `disabled: true` (D66)', () => {
  const labCaptureText = (name: string) => readFile(new URL(`../fixtures/truth/ios-iphone17-ios27/${name}`, import.meta.url), 'utf8');
  const marked = (tree: UiNode) => tree.children.filter((n) => n.disabled !== undefined).map((n) => n.identifier);

  it('a real capture, every element `enabled: true`: no node is marked', async () => {
    const raw = await labCaptureText('form-basic.idb.json');
    expect(raw.match(/"enabled":true/g)).toHaveLength(13);
    expect(marked(parseIdbDescribeAll(raw))).toEqual([]);
  });

  it('a trimmed capture without the key: unknown, no node is marked (fail open)', async () => {
    const raw = await readFile(new URL('../fixtures/idb-swift-form-continue.json', import.meta.url), 'utf8');
    expect(raw).not.toContain('"enabled"');
    expect(marked(parseIdbDescribeAll(raw))).toEqual([]);
  });

  it('SYNTHETIC — form-basic with its submit flipped to `enabled: false`: that node alone is marked', async () => {
    const elements = JSON.parse(await labCaptureText('form-basic.idb.json')) as Record<string, unknown>[];
    const flipped = elements.map((el) => (el.AXUniqueId === 'lab.form-basic.submit' ? { ...el, enabled: false } : el));
    expect(marked(parseIdbDescribeAll(JSON.stringify(flipped)))).toEqual(['lab.form-basic.submit']);
  });

  it.each([['null', null], ['0', 0], ['"false"', 'false']])('SYNTHETIC — `enabled: %s` is no `false`: unmarked', async (_name, value) => {
    const elements = JSON.parse(await labCaptureText('form-basic.idb.json')) as Record<string, unknown>[];
    expect(marked(parseIdbDescribeAll(JSON.stringify(elements.map((el) => ({ ...el, enabled: value })))))).toEqual([]);
  });
});
