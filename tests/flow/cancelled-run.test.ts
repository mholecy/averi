import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine, type FlowError, type RunRequest } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { cancelledBy } from '../../src/util/cancellation.js';
import { FakeAdapter, node, screen } from '../helpers/fake.js';

const CONFIG = parseConfig(`
app: { android: { package: a.b } }
states:
  late: { detect: { element: { id: late } }, reach: [press, press_last] }
  recovering: { detect: { element: { id: late } }, reach: [press, press_last, absent] }
  last: { detect: { element: { id: late } }, reach: [press] }
flows:
  press: { steps: [ { tap: { id: go } } ] }
  press_last: { steps: [ { tap: { id: go } } ] }
  absent: { steps: [ { tap: { id: absent, timeout: 10ms } } ] }
  skipping: { steps: [ { optional: [ { tap: { id: go } } ] } ] }
`);

/** The command under way when the call is cancelled fails with a device's own error, not a cancellation. */
async function runCancelledInAFailingTap(request: RunRequest, failing = 1): Promise<{ error: FlowError; taps: number }> {
  const go = node({ role: 'button', identifier: 'go', label: 'Go', rect: { x: 0, y: 400, width: 400, height: 100 } });
  const fake = new FakeAdapter({ home: screen(go) }, 'home');
  const controller = new AbortController();
  let taps = 0;
  fake.tap = async () => {
    if (++taps < failing) return;
    controller.abort();
    throw new Error('adb: device offline');
  };
  const run = cancelledBy(controller.signal, () =>
    FlowEngine.run(CONFIG, fake, { pollMs: 5, reachRecheckMs: 5, env: {}, session: new EngineSession() }, request),
  );
  return { error: await run.then(() => Promise.reject(new Error('the run passed')), (e: FlowError) => e), taps };
}

describe('a cancelled run treats no failure as an ordinary one', () => {
  it('optional: does not skip it', async () => {
    const { error } = await runCancelledInAFailingTap({ flow: 'skipping' });
    expect(error.trace.filter((t) => t.action === 'optional')).toEqual([]);
  });

  it.each(['late', 'last'])('ensure_state %s: no escalation, salvage or recovery', async (state) => {
    const { error, taps } = await runCancelledInAFailingTap({ state });
    expect(taps).toBe(1);
    expect(error.message).toContain('adb: device offline');
    expect(error.trace.filter((t) => /reach|salvage|recovery/.test(t.action))).toEqual([]);
  });

  it('a recovery pass ends with the rung it was cancelled in', async () => {
    const { error, taps } = await runCancelledInAFailingTap({ state: 'recovering' }, 3);
    expect(taps).toBe(3);
    expect(error.message).toContain('adb: device offline');
    expect(error.trace.filter((t) => t.action.startsWith('⚠ recovery'))).toEqual([]);
  });
});
