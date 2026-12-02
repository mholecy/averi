import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/flow/config.js';
import { loadCatalog } from '../../scripts/truth/catalog.js';
import { caseConfig, selectCases } from '../../scripts/truth/live-cases.js';
import { judgeKeypad, KEYPAD_CELLS, KEYPAD_PIN, keypadCases, keypadFlow, motionSaid } from '../../scripts/truth/live-keypad.js';
import type { LabState } from '../../scripts/truth/schema.js';

// The keypad cases (scripts/truth/live-keypad.ts, backlog A105a): a flow's `type_pin:` with `keypad:` on each keypad
// cell (fixtures/apps/cells/keypad.json), by id_pattern and by text_pattern, judged by the digits the app's model
// received (Keypad.kt, the state's `fields.pin`).

const state = (pin: string | undefined): LabState =>
  ({ cell: 'keypad-static', ready: true, screen: { x: 0, y: 0, width: 1080, height: 2220 }, scale: 1, frames: {}, events: [], ...(pin !== undefined && { fields: { pin: { value: pin, focused: false, error: null } } }) }) as LabState;
const DONE = 'flow pin_it: start\ntype_pin: 6 digits\nflow pin_it: done\nappAlive: true';
const FAILED = 'ERROR Timed out after 10000ms waiting for element id:"lab.keypad-shuffle.9"';

describe('the keypad cases: each keypad cell by id_pattern and by text_pattern, Android only, in the forms group', () => {
  it('eight cases, two a cell, each one run_flow of one type_pin step typing KEYPAD_PIN', async () => {
    const cases = (await selectCases({ platform: 'android', app: 'native', groups: ['forms'] })).filter((c) => c.id.startsWith('kp-'));
    expect(cases.map((c) => [c.id, c.cell])).toEqual([
      ['kp-static-id', 'keypad-static'],
      ['kp-static-text', 'keypad-static'],
      ['kp-shuffle-id', 'keypad-shuffle'],
      ['kp-shuffle-text', 'keypad-shuffle'],
      ['kp-shuffle-late-id', 'keypad-shuffle-late'],
      ['kp-shuffle-late-text', 'keypad-shuffle-late'],
      ['kp-slide-id', 'keypad-slide'],
      ['kp-slide-text', 'keypad-slide'],
    ]);
    for (const c of cases) {
      expect(c.calls).toEqual([{ tool: 'run_flow', args: { flow: 'pin_it' } }]);
      expect(c.platforms).toEqual(['android']);
    }
    const [byId, byText] = cases;
    expect(byId.flows).toEqual({ pin_it: { steps: [{ type_pin: { value: KEYPAD_PIN, keypad: { id_pattern: 'lab.keypad-static.{digit}' } } }] } });
    expect(byText.flows).toEqual({ pin_it: { steps: [{ type_pin: { value: KEYPAD_PIN, keypad: { text_pattern: '{digit}' } } }] } });
  });

  it('KEYPAD_CELLS is the catalog\'s keypad family, in its order: a cell added there gets its cases, none is left out', async () => {
    const catalog = await loadCatalog();
    expect([...KEYPAD_CELLS]).toEqual(catalog.cells.filter((c) => c.family === 'keypad').map((c) => c.id));
  });

  it('each case says its pad\'s motion from the cell\'s catalog `keypad` (keypad.json), no copy of its timings', async () => {
    const cases = (await selectCases({ platform: 'android', app: 'native', groups: ['forms'] })).filter((c) => c.id.startsWith('kp-') && c.id.endsWith('-id'));
    expect(cases.map((c) => c.says)).toEqual([
      "a flow's `type_pin:` of 6 digits on a pad that never moves, its keys by id_pattern: the pad received the PIN",
      "a flow's `type_pin:` of 6 digits on a pad whose digits are laid anew at once after each press, its keys by id_pattern: the pad received the PIN",
      "a flow's `type_pin:` of 6 digits on a pad whose digits are laid anew 1.5 s after each press, its keys by id_pattern: the pad received the PIN",
      "a flow's `type_pin:` of 6 digits on a pad that slides 600 ms to another offset after each press, its keys by id_pattern: the pad received the PIN",
    ]);
  });

  it('keypadCases says what its specOf reads, not a table of its own', () => {
    expect(keypadCases(() => ({ motion: 'shuffle', afterMs: 250 }))[0].says).toContain('laid anew 0.25 s after each press');
  });

  it('motionSaid: each motion, at once or late', () => {
    expect(motionSaid({ motion: 'none' })).toBe('a pad that never moves');
    expect(motionSaid({ motion: 'shuffle', afterMs: 250 })).toBe('a pad whose digits are laid anew 0.25 s after each press');
    expect(motionSaid({ motion: 'slide', afterMs: 2000, slideMs: 300 })).toBe('a pad that slides 300 ms to another offset 2 s after each press');
  });

  it('none on iOS: the keypad cells are built by the Android app alone', async () => {
    expect((await selectCases({ platform: 'ios', app: 'native', groups: ['forms'] })).filter((c) => c.id.startsWith('kp-'))).toEqual([]);
  });

  it('every case\'s averi.yaml is one averi itself accepts (src/flow/config.ts#parseConfig)', async () => {
    const cases = (await selectCases({ platform: 'android', app: 'native', groups: ['forms'] })).filter((c) => c.id.startsWith('kp-'));
    for (const c of cases) expect(() => parseConfig(JSON.stringify(caseConfig('uiautomator', c, 'native')))).not.toThrow();
  });

  it('KEYPAD_PIN: six digits, none twice — a key pressed in another\'s place shows in the model', () => {
    expect(KEYPAD_PIN).toMatch(/^\d{6}$/);
    expect(new Set(KEYPAD_PIN).size).toBe(6);
  });
});

describe('keypadFlow: the flow the cases and the perf scenario run', () => {
  it('by id_pattern or text_pattern, `twice` only when asked', () => {
    expect(keypadFlow('keypad-slide', 'id_pattern', '1234')).toEqual({ steps: [{ type_pin: { value: '1234', keypad: { id_pattern: 'lab.keypad-slide.{digit}' } } }] });
    expect(keypadFlow('keypad-slide', 'text_pattern', '1234', { twice: true })).toEqual({ steps: [{ type_pin: { value: '1234', keypad: { text_pattern: '{digit}' }, twice: true } }] });
  });

  it('parses as an averi flow, twice too', () => {
    const flows = { a: keypadFlow('keypad-static', 'id_pattern', KEYPAD_PIN), b: keypadFlow('keypad-static', 'text_pattern', KEYPAD_PIN, { twice: true }) };
    expect(() => parseConfig(JSON.stringify({ app: { android: { package: 'dev.averi.lab' } }, flows }))).not.toThrow();
  });
});

describe('judgeKeypad: the digits the app received against the PIN, the flow\'s reply held to them', () => {
  const judge = judgeKeypad(KEYPAD_PIN);

  it('the PIN received and the flow done: ok', () => {
    expect(judge(state(KEYPAD_PIN), [DONE], 'uiautomator', state(''))).toMatchObject({ outcome: 'ok' });
  });

  it('other digits received while the flow says done: MISMATCH keypad-claim, naming both', () => {
    expect(judge(state('482913'), [DONE], 'uiautomator', state(''))).toMatchObject({ outcome: 'MISMATCH', cls: 'keypad-claim', why: expect.stringContaining('"482913"') });
  });

  it('the PIN received but the flow failed: MISMATCH failed-holds', () => {
    expect(judge(state(KEYPAD_PIN), [FAILED], 'uiautomator', state(''))).toMatchObject({ outcome: 'MISMATCH', cls: 'failed-holds' });
  });

  it('the flow failed and the PIN not received: LOUD — loud-untouched with nothing received, loud-changed with some digits', () => {
    expect(judge(state(''), [FAILED], 'uiautomator', state(''))).toMatchObject({ outcome: 'LOUD', cls: 'loud-untouched' });
    expect(judge(state('48'), [FAILED], 'uiautomator', state(''))).toMatchObject({ outcome: 'LOUD', cls: 'loud-changed' });
  });

  it('a reply that is no error but never says the flow done claims nothing: the PIN received is MISMATCH failed-holds, other digits LOUD', () => {
    const cut = 'flow pin_it: start\ntype_pin: 6 digits';
    expect(judge(state(KEYPAD_PIN), [cut], 'uiautomator', state(''))).toMatchObject({ outcome: 'MISMATCH', cls: 'failed-holds', why: expect.stringContaining('averi did not say the flow done') });
    expect(judge(state('48'), [cut], 'uiautomator', state(''))).toMatchObject({ outcome: 'LOUD', cls: 'loud-changed' });
    expect(judge(state(KEYPAD_PIN), ['flow other: done'], 'uiautomator', state('')).outcome).not.toBe('ok');
  });

  it('a state with no keypad model (an old build, a stale catalog): never ok', () => {
    expect(judge(state(undefined), [DONE], 'uiautomator', state(undefined)).outcome).not.toBe('ok');
  });
});
