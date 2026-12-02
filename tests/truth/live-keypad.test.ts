import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/flow/config.js';
import { loadCatalog } from '../../scripts/truth/catalog.js';
import { caseConfig, selectCases } from '../../scripts/truth/live-cases.js';
import { judgeKeypad, KEYPAD_CELLS, KEYPAD_PIN, keypadFlow } from '../../scripts/truth/live-keypad.js';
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
    expect(cases.map((c) => [c.id, c.cell])).toEqual(
      KEYPAD_CELLS.flatMap((cell) => [
        [`kp-${cell.replace('keypad-', '')}-id`, cell],
        [`kp-${cell.replace('keypad-', '')}-text`, cell],
      ]),
    );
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

  it('a state with no keypad model (an old build, a stale catalog): never ok', () => {
    expect(judge(state(undefined), [DONE], 'uiautomator', state(undefined)).outcome).not.toBe('ok');
  });
});
