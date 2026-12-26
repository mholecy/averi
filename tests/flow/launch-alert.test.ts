import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { FlowEngine } from '../../src/flow/engine.js';
import { parseConfig } from '../../src/flow/config.js';
import { EngineSession } from '../../src/flow/launch.js';
import { resetSleeps } from '../helpers/sleep-recorder.js';
import { lab, LAB, LAUNCH_ALERT_NOTE as ALERT_NOTE, SPRINGBOARD, WDA_ALERT } from '../helpers/ios-lab.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

beforeEach(() => {
  resetSleeps();
  useVirtualTime();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a flow's launch behind iOS's system alert (D56)", () => {
  it("a flow's launch: the `⚠ launch` line carries the alert note, and the flow goes on", async () => {
    const cfg = parseConfig('app:\n  ios: { bundleId: dev.averi.lab }\nflows:\n  open:\n    steps:\n      - launch: {}\n');
    const trace = await FlowEngine.run(cfg, lab([SPRINGBOARD], { tree: WDA_ALERT }).adapter, { env: {}, session: new EngineSession() }, { flow: 'open' });
    const at = trace.findIndex((t) => t.action === 'launch');
    expect(trace.slice(at, at + 2)).toEqual([
      { action: 'launch', detail: LAB },
      { action: '⚠ launch', detail: ALERT_NOTE },
    ]);
    expect(trace.at(-1)).toEqual({ action: 'flow open', detail: 'done' });
  });
});
