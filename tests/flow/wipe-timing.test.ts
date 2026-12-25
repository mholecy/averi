import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
import { useVirtualTime } from '../helpers/virtual-time.js';
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine, type RunRequest } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { FakeAdapter, node, screen } from '../helpers/fake.js';
import { WIPE_TIMING } from './wipe-timing.expected.js';

// No read or pause saved brings a wipe nearer (docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-
// verdict.md, amendment A247). A state that arrives by itself is saved from the wipe by the last read before it, so for
// every way to a wipe the table holds when each read starts and when the wipe comes, as measured on 75c8fe91, before
// reads were shared. A shorter list or an earlier time is a needless wipe on some device.

beforeEach(() => useVirtualTime());
afterEach(() => {
  vi.useRealTimers();
});

/** Each way to a wipe: the request, and the config that leads there. `home` never shows; `s` shows after the first read. */
const SHAPES: Record<string, { request: RunRequest; reach?: string; flows: string; unread?: number }> = {
  'asserts, then the wipe rung': { request: { state: 'home' }, flows: 'look: { steps: [ { assert: [ *go, *other, *go ] } ] }' },
  'waits, then the wipe rung': { request: { state: 'home' }, flows: 'look: { steps: [ { wait: *go }, { wait: *other } ] }' },
  'a required state already active, then a wait': { request: { state: 'home' }, flows: 'look: { requires: go, steps: [ { wait: *other } ] }' },
  'a required state its final wait reaches, then an assert': {
    request: { state: 'home' },
    flows: 'look: { requires: s_late, steps: [ { assert: [ *go ] } ] }',
  },
  'a wait and four absent optional taps': {
    request: { state: 'home' },
    flows: 'look: { steps: [ { wait: *go }, { optional: [ { tap: { id: a } }, { tap: { id: b } }, { tap: { id: c } }, { tap: { id: d } } ] } ] }',
  },
  'a rung that fails': { request: { state: 'home' }, flows: 'look: { steps: [ { wait: { element: { id: never }, timeout: 1s } } ] }' },
  'a wait and a tap': { request: { state: 'home' }, flows: 'look: { steps: [ { wait: *go }, { tap: { id: go } } ] }' },
  'a wait and a fill': { request: { state: 'home' }, flows: 'look: { steps: [ { wait: *go }, { fill: { id: field, value: x } } ] }' },
  'a fill, then a tap': { request: { state: 'home' }, flows: 'look: { steps: [ { fill: { id: field, value: x } }, { tap: { id: go } } ] }' },
  'a scroll, then a tap': { request: { state: 'home' }, flows: 'look: { steps: [ { scroll_until: { element: { id: go } } }, { tap: { id: go } } ] }' },
  'the second look at a screen no read could see': { request: { state: 'home' }, flows: 'look: { steps: [ { wait: *go } ] }', reach: 'wipe', unread: 2 },
  "the request's flow, whose required state wipes": {
    request: { state: 's', flow: 'f' },
    reach: 'wipe',
    flows: 'look: { steps: [ { assert: [ *go, *other, *go ] } ] }\n  f: { requires: home, steps: [ { wait: *go } ] }',
  },
  'a branch arm that wipes, later in the flow': {
    request: { flow: 'f' },
    flows: 'look: { steps: [ { wait: *go } ] }\n  f: { steps: [ { wait: *go }, { wait: *other }, { branch: [ { when: *home, do: [] }, { when: *go, do: [ *wipe ] } ] } ] }',
  },
  'a required state, then a branch arm that wipes': {
    request: { state: 'go', flow: 'f' },
    flows: 'look: { steps: [ { wait: *go } ] }\n  f: { requires: go, steps: [ { branch: [ { when: *home, do: [] }, { when: *go, do: [ *wipe ] } ] } ] }',
  },
  'an optional tap, then the wipe beside it': {
    request: { flow: 'f' },
    flows: 'look: { steps: [ { wait: *go } ] }\n  f: { steps: [ { wait: *go }, { optional: [ { tap: { id: a } }, *wipe ] } ] }',
  },
};

const configOf = ({ reach = 'look, wipe', flows }: (typeof SHAPES)[string]) =>
  parseConfig(`
app:
  android: { package: com.example.app }
states:
  home: { detect: &home { element: { id: home } }, reach: [${reach}] }
  go: { detect: &go { element: { id: go } }, reach: [look] }
  other: { detect: &other { element: { id: other } }, reach: [look] }
  s: { detect: { element: { id: s } }, reach: [look] }
  s_late: { detect: { element: { id: s_late } }, reach: [glance] }
flows:
  wipe: { steps: [ &wipe { launch: { clearState: true } } ] }
  glance: { steps: [ { assert: [ *go ] } ] }
  ${flows}
`);

/** Run `shape` on reads of `readMs`: when each read started and when the wipe came, in ms from the start; and how many of them were asked in a hurry. */
async function timing(shape: (typeof SHAPES)[string], readMs: number, treeReadSettles: boolean): Promise<{ times: string; hurried: number }> {
  const part = (id: string, y: number) => node({ role: 'button', identifier: id, label: id, rect: { x: 0, y, width: 200, height: 40 } });
  const t0 = performance.now();
  const starts: number[] = [];
  let typed = '';
  const fake = Object.assign(new FakeAdapter({ start: screen() }, 'start'), treeReadSettles ? { treeReadSettles: true as const } : {});
  let hurried = 0;
  fake.uiTree = async (opts) => {
    if (wipeAt === undefined && opts?.unhurried !== true) hurried++;
    starts.push(performance.now() - t0);
    vi.advanceTimersByTime(readMs);
    if (starts.length <= (shape.unread ?? 0)) throw new Error('null root node');
    const shown = [...(starts.length > 1 ? [part('s', 300)] : []), ...(starts.length > 3 ? [part('s_late', 400)] : [])];
    const field = node({ role: 'textfield', identifier: 'field', value: typed, rect: { x: 0, y: 500, width: 200, height: 40 } });
    return screen(part('go', 100), part('other', 200), field, ...shown);
  };
  const wiped = new Error('wiped');
  let wipeAt: number | undefined;
  fake.tap = async () => {};
  fake.typeText = async (text) => {
    typed += text;
  };
  fake.launch = async () => {
    wipeAt ??= performance.now() - t0;
    throw wiped;
  };
  await FlowEngine.run(configOf(shape), fake, { env: {}, session: new EngineSession(), ensureTimeoutMs: 3000 }, shape.request).catch(() => undefined);
  if (wipeAt === undefined) throw new Error('the shape never came to its wipe');
  return { times: `${starts.filter((s) => s < wipeAt!).join(' ')} | ${wipeAt}`, hurried };
}

describe('the reads before a wipe', () => {
  it('with no wipe among the rungs or after them, no read is asked unhurried', async () => {
    const fake = new FakeAdapter({ start: screen(node({ role: 'button', identifier: 'go', label: 'go', rect: { x: 0, y: 100, width: 200, height: 40 } })) }, 'start');
    const read = vi.spyOn(fake, 'uiTree');
    const shape = { request: { state: 'home' }, reach: 'look', flows: 'look: { steps: [ { wait: *go }, { tap: { id: go } } ] }' };
    await FlowEngine.run(configOf(shape), fake, { env: {}, session: new EngineSession(), ensureTimeoutMs: 1000 }, shape.request).catch(() => undefined);
    expect(read.mock.calls.length).toBeGreaterThan(4);
    expect(read.mock.calls.filter(([opts]) => opts?.unhurried === true)).toEqual([]);
  });

  for (const [name, shape] of Object.entries(SHAPES)) {
    it(`${name}: as many, as far apart`, async () => {
      for (const readMs of [50, 500, 2300]) {
        for (const settles of [false, true]) {
          const at = `reads of ${readMs} ms${settles ? ' that settle' : ''}`;
          const { times, hurried } = await timing(shape, readMs, settles);
          expect(`${at}: ${times}`).toBe(`${at}: ${WIPE_TIMING[name]?.[readMs]}`);
          // On Android each is then a dump of its own (ADR 0033, amendment A255): the reader would answer sooner.
          expect(hurried).toBe(0);
        }
      }
    });
  }
});
