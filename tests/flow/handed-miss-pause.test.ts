import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine, type RunRequest } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { SETTLE_FLOOR_MS } from '../../src/ui-tree/read-tree.js';
import { Verifier } from '../../src/verify/assert.js';
import { FakeAdapter, node, screen } from '../helpers/fake.js';

// What follows a handed read that did not answer (docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-
// positive-verdict.md, amendment A247): a poll for a verdict reads at once; a settle, whose proof is two snapshots
// apart, keeps the pause; and so does every look with a wipe ahead (wipe-timing.test.ts holds those times).

beforeEach(() => {
  useVirtualTime();
  resetSleeps();
});
afterEach(() => {
  vi.useRealTimers();
});

const READ_MS = 100;
/** Longer than the poll's 500 ms cadence, so the pause after it is the floor or nothing. */
const SLOW_READ_MS = 600;
const part = (id: string, y: number) => node({ role: 'button', identifier: id, label: id, rect: { x: 0, y, width: 200, height: 40 } });

/** `go`, and from `lateAt` ms on `late` too; every read costs `readMs`. */
function device(lateAt: number, readMs = READ_MS) {
  const start = performance.now();
  const fake = new FakeAdapter({ start: screen(part('go', 100)) }, 'start');
  const real = fake.uiTree.bind(fake);
  fake.uiTree = async () => {
    vi.advanceTimersByTime(readMs);
    if (performance.now() - start >= lateAt && fake.live().children.length === 1) fake.live().children.push(part('late', 200));
    return real();
  };
  return fake;
}

const CFG = parseConfig(`
app:
  android: { package: com.example.app }
states:
  late:
    detect: { element: { id: late } }
    reach: [wait_never, wipe]
  late_last:
    detect: { element: { id: late } }
    reach: [wait_go]
flows:
  wait_go:
    steps: [ { wait: { element: { id: go } } } ]
  wait_never:
    steps: [ { wait: { element: { id: never }, timeout: 1ms } } ]
  wipe:
    steps: [ { launch: { clearState: true } } ]
  wait_late:
    steps: [ { wait: { element: { id: go } } }, { wait: { element: { id: late } } } ]
  optional_late:
    steps: [ { wait: { element: { id: go } } }, { optional: [ { tap: { id: absent, timeout: 1ms } } ] } ]
  tap_go:
    steps: [ { wait: { element: { id: go } } }, { tap: { id: go } } ]
`);
const run = (fake: FakeAdapter, request: RunRequest) => FlowEngine.run(CFG, fake, { env: {}, session: new EngineSession() }, request);

describe('after a handed read that did not answer', () => {
  it('a wait, an optional probe and a detect read at once', async () => {
    await run(device(150), { flow: 'wait_late' });
    expect(sleeps).toEqual([]);
    await run(device(1e6), { flow: 'optional_late' });
    expect(sleeps).toEqual([]);
    await run(device(250), { state: 'late_last' });
    expect(sleeps).toEqual([]);
  });

  it('an element assert reads at once', async () => {
    const results = await new Verifier(device(150)).assertAll([{ element: { id: 'go' } }, { element: { id: 'late' } }]);
    expect(results.map((r) => r.pass)).toEqual([true, true]);
    expect(sleeps).toEqual([]);
  });

  it('a tap\'s settle keeps the pause between its two snapshots', async () => {
    const fake = device(1e6);
    await run(fake, { flow: 'tap_go' });
    expect(fake.taps).toEqual(['go']);
    expect(sleeps).toEqual([500 - READ_MS]);
  });

  it('after a slow read a tap\'s settle keeps the 150 ms floor, and where the read itself settles (treeReadSettles) the whole cadence', async () => {
    await run(device(1e6, SLOW_READ_MS), { flow: 'tap_go' });
    expect(sleeps).toEqual([SETTLE_FLOOR_MS]);
    resetSleeps();
    const settles = Object.assign(device(1e6, SLOW_READ_MS), { treeReadSettles: true as const });
    await run(settles, { flow: 'tap_go' });
    expect(settles.taps).toEqual(['go']);
    expect(sleeps).toEqual([500]);
  });

  // Entry read to 100 ms, the rung's wait to 200 and failed; the state shows at 400. One look at 200–300 would hand the
  // ladder to its wipe; the look after the pause, at 600–700, finds it.
  it('the one look after a failed rung, a wipe behind it, keeps the pause: a state that shows meanwhile is not wiped', async () => {
    const fake = device(400);
    const trace = await run(fake, { state: 'late' });
    expect(fake.launches).toEqual([]);
    expect(trace.at(-1)).toEqual({ action: 'state late', detail: 'reached after wait_never' });
  });
});
