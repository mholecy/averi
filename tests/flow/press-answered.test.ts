import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceAdapter } from '../../src/adapters/types.js';
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { tapElement } from '../../src/interact/tap.js';
import { NO_EYES } from '../helpers/eyes.js';
import { resetSleeps } from '../helpers/sleep-recorder.js';
import { timedAndroid, type Shown } from '../helpers/timed-android.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
beforeEach(() => (useVirtualTime(), resetSleeps()));
afterEach(() => void vi.useRealTimers());

/**
 * A press must be seen to have done something before the next one goes out sooner than two dumps let it (ADR 0050).
 * `go` starts a request without a word; `load` ms later a new screen has a `go` of its own, elsewhere.
 */
const button = (id: string, y: number, text = id): Shown => ({ id, text, rect: { x: 0, y, width: 400, height: 100 } });
const DELAYS = [500, 1000, 1500, 2000, 2500, 3000, 3500];
type Act = (adapter: DeviceAdapter) => Promise<unknown>;

/** Which `go` each press hit, and when, counted from the first; `during` is what the first screen shows while the request runs. */
async function presses(act: Act, o: { by?: 'reader' | 'dump'; load: number; during?: readonly Shown[] }): Promise<{ hit: string[]; at: number[] }> {
  let first = Infinity;
  const hit: string[] = [];
  const at: number[] = [];
  const { adapter } = timedAndroid(
    o.by ?? 'reader',
    (now) => {
      if (now >= first + o.load) return { shown: [button('go', 1500, 'second'), button('other', 900)], event: first + o.load };
      return { shown: now >= first && o.during !== undefined ? o.during : [button('go', 300), button('other', 900)], event: o.during === undefined ? -Infinity : first === Infinity ? -Infinity : first };
    },
    (command, now) => {
      if (!/input (tap|swipe)/.test(command)) return;
      hit.push(now >= first + o.load ? 'second' : 'first');
      if (first === Infinity) first = now;
      at.push(now - first);
    },
  );
  await act(adapter);
  return { hit, at };
}

const flow = (steps: string): Act => (adapter) =>
  FlowEngine.run(parseConfig(`
app:
  android: { package: a.b }
flows:
  two: { steps: [ ${steps} ] }
`), adapter, { env: {}, session: new EngineSession() }, { flow: 'two' });
const tapGo: Act = (adapter) => tapElement(adapter, 'id:go', { eyes: NO_EYES, ambiguous: 'refuse' });

describe('a second press on the same target', () => {
  const ways: Record<string, Act> = {
    'two tap steps': flow('{ tap: { id: go } }, { tap: { id: go } }'),
    'an optional tap after a tap': flow('{ tap: { id: go } }, { optional: [ { tap: { id: go } } ] }'),
    'two calls of the tap tool': async (a) => (await tapGo(a), await tapGo(a)),
    'a tap at coordinates, then the tap tool': async (a) => (await a.tap(200, 350), await tapGo(a)),
    'a snapshot, a tap at coordinates, then the tap tool': async (a) => (await a.uiTree(), await a.tap(200, 350), await tapGo(a)),
    'a long press, then the tap tool': async (a) => (await a.longPress(200, 350), await tapGo(a)),
  };
  for (const [name, act] of Object.entries(ways)) {
    it.each(DELAYS)(`${name}: goes to the new screen's, %i ms late`, async (load) => {
      expect((await presses(act, { load })).hit).toEqual(['first', 'second']);
      expect((await presses(act, { load, by: 'dump' })).hit).toEqual(['first', 'second']);
    });
  }

  it('is never sent sooner than two dumps let it, on a screen that has not changed', async () => {
    const { hit, at } = await presses(tapGo2, { load: 1e6 });
    expect(hit).toEqual(['first', 'first']);
    expect(at[1]).toBeGreaterThanOrEqual(3_700);
    expect(at[1]).toBeLessThanOrEqual((await presses(tapGo2, { load: 1e6, by: 'dump' })).at[1]!);
  });
  const tapGo2: Act = async (a) => (await tapGo(a), await tapGo(a));

  it('nor where the screen changed but the target is still in the place pressed', async () => {
    const during = [button('go', 300), button('other', 900), button('busy', 1200)];
    for (const load of DELAYS) expect((await presses(tapGo2, { load, during })).hit).toEqual(['first', 'second']);
  });

  it('with less time than that, reads once more when the time is up', async () => {
    // One read within the time, and a pair that agrees within it.
    for (const timeoutMs of [1_000, 2_000]) {
      const act: Act = async (a) => (await tapGo(a), await tapElement(a, 'id:go', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs }));
      expect((await presses(act, { load: 1e6 })).at[1]).toBeGreaterThanOrEqual(3_700);
      await expect(presses(act, { load: 3_000 })).rejects.toThrow('hold still');
    }
  });
});

describe('a press elsewhere', () => {
  const other: Act = async (a) => (await tapGo(a), await tapElement(a, 'id:other', { eyes: NO_EYES, ambiguous: 'refuse' }));

  it('waits as long on a screen that shows nothing of the press', async () => {
    expect((await presses(other, { load: 1e6 })).at[1]).toBeGreaterThanOrEqual(3_700);
  });

  it('goes out as fast as the reads once the screen has changed', async () => {
    const { at } = await presses(other, { load: 100 });
    expect(at[1]).toBeLessThan(2_000);
  });

  it('or once an app was launched since', async () => {
    const launched: Act = async (a) => (await tapGo(a), await a.launch('a.b'), await tapElement(a, 'id:other', { eyes: NO_EYES, ambiguous: 'refuse' }));
    expect((await presses(launched, { load: 1e6 })).at[1]).toBeLessThan(2_000);
  });

  it('enter is a press too: it submits a form', async () => {
    let asked = 0;
    const { adapter } = timedAndroid('reader', () => ({ shown: [button('go', 300)], event: -Infinity }), (c, now) => void (c.includes('tap') && (asked = now)));
    await adapter.uiTree();
    const from = performance.now();
    await adapter.pressKey('enter');
    await tapGo(adapter);
    expect(asked - from).toBeGreaterThanOrEqual(3_700);
  });
});

describe('type_pin on a keypad', () => {
  /** The presses' times for `1122`, the dots shown as a text or not at all. */
  async function pin(dots: boolean): Promise<number[]> {
    const at: number[] = [];
    let last = -Infinity;
    const { adapter } = timedAndroid(
      'reader',
      () => ({ shown: [button('k1', 300), button('k2', 600), { id: 'dots', rect: { x: 0, y: 100, width: 400, height: 50 }, text: dots ? '•'.repeat(at.length) : '' }], event: dots ? last : -Infinity }),
      (command, now) => void (command.includes('input tap') && (at.push(now), (last = now))),
    );
    await flow("{ type_pin: { value: '1122', keypad: { id_pattern: 'k{digit}' } } }")(adapter);
    return at.map((t) => t - at[0]!);
  }

  it('is fast where each digit shows, a digit pressed twice included', async () => {
    const at = await pin(true);
    expect(at).toHaveLength(4);
    expect(at[3]).toBeLessThan(3 * 2_000);
  });

  it('waits after each digit where none shows', async () => {
    const at = await pin(false);
    for (const i of [1, 2, 3]) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(3_700);
  });
});
