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
async function presses(act: Act, o: { by?: Parameters<typeof timedAndroid>[0]; load: number; during?: readonly Shown[] }): Promise<{ hit: string[]; at: number[] }> {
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
    expect(at[1]).toBeGreaterThanOrEqual(4_000);
    expect(at[1]).toBeLessThanOrEqual((await presses(tapGo2, { load: 1e6, by: 'dump' })).at[1]! + 500);
  });
  const tapGo2: Act = async (a) => (await tapGo(a), await tapGo(a));

  it('nor where the screen changed but the target is still in the place pressed', async () => {
    const during = [button('go', 300), button('other', 900), button('busy', 1200)];
    for (const load of DELAYS) expect((await presses(tapGo2, { load, during })).hit).toEqual(['first', 'second']);
  });

  it('nor where a banner has moved the very button pressed', async () => {
    const during = [button('busy', 0), button('go', 500), button('other', 1100)];
    for (const load of DELAYS) expect((await presses(tapGo2, { load, during })).hit).toEqual(['first', 'second']);
  });

  it('with 2 s of time, where the answer came in 1 to 1.6 s, goes to the new screen\'s as by dumps', async () => {
    const act: Act = async (a) => (await tapGo(a), await tapElement(a, 'id:go', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs: 2_000 }));
    for (const load of [1_000, 1_200, 1_400, 1_600]) for (const by of ['reader', 'dump'] as const) expect((await presses(act, { load, by })).hit).toEqual(['first', 'second']);
  });

  it('with less time than that, reads once more when the time is up', async () => {
    // One read within the time, and a pair that agrees within it.
    for (const timeoutMs of [1_000, 2_000]) {
      const act: Act = async (a) => (await tapGo(a), await tapElement(a, 'id:go', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs }));
      expect((await presses(act, { load: 1e6 })).at[1]).toBeGreaterThanOrEqual(4_000);
      // The answer came while it waited and moved the target: one read more agrees with its new place.
      expect((await presses(act, { load: 3_000 })).hit).toEqual(['first', 'second']);
    }
  });

  it('is held by the tree that gives the target, a late read by the reader after a dump too', async () => {
    for (const timeoutMs of [1_000, 1_500, 5_000]) {
      const act: Act = async (a) => (await a.tap(200, 350), await tapElement(a, 'id:go', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs }));
      expect((await presses(act, { load: 1e6, by: 'dump, then reader' })).at[1]).toBeGreaterThanOrEqual(4_000);
      expect((await presses(act, { load: 3_500, by: 'dump, then reader' })).hit).toEqual(['first', 'second']);
    }
  });

  it('nor where the button pressed moved and changed its label', async () => {
    const during = [button('busy', 0), button('go', 500, 'Sending'), button('other', 1100)];
    for (const load of [...DELAYS, 3_900]) expect((await presses(tapGo2, { load, during })).hit).toEqual(['first', 'second']);
  });

  it('takes one more read of a target the answer moved as the time ran out', async () => {
    for (const timeoutMs of [4_600, 5_000]) {
      const act: Act = async (a) => (await tapGo(a), await tapElement(a, 'id:go', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs }));
      for (let load = 3_500; load < 4_000; load += 50) expect((await presses(act, { load })).hit).toEqual(['first', 'second']);
    }
  });

  it('that cannot be sent says two reads agreed, not that none came', async () => {
    const failing = (adapter: DeviceAdapter, from: number): DeviceAdapter =>
      Object.assign(Object.create(adapter) as DeviceAdapter, {
        uiTree: async (...o: Parameters<DeviceAdapter['uiTree']>) => {
          if (performance.now() >= from) throw new Error('adb: device offline');
          return adapter.uiTree(...o);
        },
      });
    const { adapter } = timedAndroid('reader', () => ({ shown: [button('go', 300)], event: -Infinity }));
    await tapGo(adapter);
    const from = performance.now();
    const second = tapElement(failing(adapter, from + 3_900), 'id:go', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs: 2_600 });
    await expect(second).rejects.toThrow('to hold still (found on the last read, but the read after the wait for the last press to be answered failed)');
  });

  it('that moves on and on says it did not stay, not that no two reads agreed', async () => {
    let first = Infinity;
    const { adapter } = timedAndroid('reader', (now) => ({ shown: [button('go', now < first + 3_000 ? 300 : 300 + Math.floor((now - first) / 100) * 20)], event: -Infinity }), (_c, now) => void (first = Math.min(first, now)));
    await tapGo(adapter);
    await expect(tapGo(adapter)).rejects.toThrow('did not stay where it was until the last press had its time to be answered');
  });
});

describe('a press elsewhere', () => {
  const other: Act = async (a) => (await tapGo(a), await tapElement(a, 'id:other', { eyes: NO_EYES, ambiguous: 'refuse' }));

  it('waits as long on a screen that shows nothing of the press', async () => {
    expect((await presses(other, { load: 1e6 })).at[1]).toBeGreaterThanOrEqual(4_000);
  });

  it('goes out as fast as the reads once the screen has changed', async () => {
    const { at } = await presses(other, { load: 100 });
    expect(at[1]).toBeLessThan(3_000);
  });

  it('or once the app was started anew since; a warm launch leaves the request under way', async () => {
    const launched = (clearState: boolean): Act => async (a) => (await tapGo(a), await a.launch('a.b', { clearState }), await tapElement(a, 'id:other', { eyes: NO_EYES, ambiguous: 'refuse' }));
    expect((await presses(launched(true), { load: 1e6 })).at[1]).toBeLessThan(3_000);
    expect((await presses(launched(false), { load: 1e6 })).at[1]).toBeGreaterThanOrEqual(4_000);
  });

  it('waits as long where the change is averi\'s own: a swipe is no answer to the press', async () => {
    const at: number[] = [];
    let y = 0;
    const { adapter } = timedAndroid(
      'reader',
      () => ({ shown: [button('go', 300 + y), button('other', 900 + y)], event: -Infinity }),
      (c, now) => void (c.includes('input swipe') ? (y = 200) : c.includes('input tap') && at.push(now)),
    );
    await tapGo(adapter);
    await adapter.swipe({ x: 500, y: 900 }, { x: 500, y: 1100 }, 100);
    await tapElement(adapter, 'id:other', { eyes: NO_EYES, ambiguous: 'refuse' });
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(4_000);
  });

  it('enter is a press too: it submits a form', async () => {
    let asked = 0;
    const { adapter } = timedAndroid('reader', () => ({ shown: [button('go', 300)], event: -Infinity }), (c, now) => void (c.includes('tap') && (asked = now)));
    await adapter.uiTree();
    const from = performance.now();
    await adapter.pressKey('enter');
    await tapGo(adapter);
    expect(asked - from).toBeGreaterThanOrEqual(4_000);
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
    expect(at[3]).toBeLessThan(3 * 3_000);
  });

  it('waits after each digit where none shows', async () => {
    const at = await pin(false);
    for (const i of [1, 2, 3]) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(4_000);
  });
});

describe('the first look after an action', () => {
  /** A step that passes on the screen as it was: does it, when the answer comes `load` ms after the action? */
  async function passes(by: 'reader' | 'dump', load: number, steps: string): Promise<boolean> {
    let first = Infinity;
    const { adapter } = timedAndroid(
      by,
      (now) => (now >= first + load ? { shown: [button('go', 300), button('other', 900, 'changed'), button('err', 1200)], event: first + load } : { shown: [button('go', 300), button('other', 900)], event: -Infinity }),
      (command, now) => void (/input|am start|monkey/.test(command) && first === Infinity && (first = now)),
    );
    const config = parseConfig(`
app:
  android: { package: a.b }
states:
  fine: { detect: { element: { id: err }, absent: true }, reach: [two] }
flows:
  two: { steps: [ ${steps} ] }
`);
    await adapter.uiTree();
    return FlowEngine.run(config, adapter, { env: {}, session: new EngineSession() }, { flow: 'two' }).then(() => true, () => false);
  }
  const looks = { 'an absence waited for': '{ wait: { state: fine, timeout: 1000 } }', 'the old text asserted': '{ assert: [ { element: { id: other }, text: other, timeout: 1000 } ] }' };
  const actions = { 'a tap': '{ tap: { id: go } }', 'a swipe': '{ swipe: { direction: down } }', 'a launch': '{ launch: {} }', 'typing': '{ type: { value: x } }' };
  for (const [action, act] of Object.entries(actions)) {
    for (const [look, step] of Object.entries(looks)) {
      it(`${look} after ${action}: what a dump saw in time, the reader sees`, async () => {
        const dumps = [];
        for (const load of [300, 700, 1_000, 1_100, 1_300, 1_500, 1_650]) {
          dumps.push(await passes('dump', load, `${act}, ${step}`));
          expect(await passes('reader', load, `${act}, ${step}`)).toBe(false);
        }
        expect(dumps).not.toContain(true);
        expect(await passes('reader', 1e6, `${act}, ${step}`)).toBe(true); // the step itself passes
      });
    }
  }
});
