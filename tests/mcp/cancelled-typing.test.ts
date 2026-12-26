import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { IosAdapter } from '../../src/adapters/ios.js';
import { WdaTreeSource } from '../../src/adapters/wda-tree-source.js';
import { stoppable } from '../../src/mcp/stoppable.js';
import { asUnit, CallCancelledError, cancelledBy } from '../../src/util/cancellation.js';
import { fillField } from '../../src/interact/fill.js';
import { WDA_TYPEABLE } from '../../src/adapters/ios-typing.js';
import { FAST, FakeAdapter, node, screen } from '../helpers/fake.js';
import { fakeExec, fakeFetch, fakeSpawn, opensSession, tempDerivedData, WDA_STATUS } from '../helpers/fake-wda.js';

const ONLY_WDA_TYPES = 'Žltý';

async function wdaStillStarting() {
  const { dd } = await tempDerivedData(true);
  const spawner = fakeSpawn();
  let up = false;
  const typed: unknown[] = [];
  const fetcher = fakeFetch((url, req) => {
    if (url.endsWith('/status')) return up && spawner.spawns.length > 0 ? { status: 200, body: WDA_STATUS } : 'refused';
    if (opensSession(url, req)) return { status: 200, body: { value: { sessionId: 'S1', capabilities: {} }, sessionId: 'S1' } };
    typed.push(url.replace(/.*\/session\/S1/, ''));
    return { status: 200, body: { value: null, sessionId: 'S1' } };
  });
  const { fn: exec } = fakeExec();
  const treeSource = new WdaTreeSource({ udid: 'AAAA-1111', exec, fetchFn: fetcher.fn, spawnFn: spawner.fn, derivedDataPath: dd, pollIntervalMs: 5 });
  const adapter = stoppable(new IosAdapter({ udid: 'AAAA-1111', exec, treeSource }));
  const cancelledMeanwhile = async (type: () => Promise<void>): Promise<void> => {
    const controller = new AbortController();
    const typing = cancelledBy(controller.signal, type);
    typing.catch(() => undefined);
    await vi.waitFor(() => expect(spawner.spawns).toHaveLength(1));
    controller.abort();
    await delay(20);
    up = true;
    return typing;
  };
  return { adapter, typed, cancelledMeanwhile, comeUp: () => void (up = true) };
}

describe('a call cancelled while WebDriverAgent starts for its typing', () => {
  it('sends no keys once it is up', async () => {
    const { adapter, typed, cancelledMeanwhile } = await wdaStillStarting();
    await expect(cancelledMeanwhile(() => adapter.typeText(ONLY_WDA_TYPES))).rejects.toBeInstanceOf(CallCancelledError);
    expect(typed).toEqual([]);
  });

  it('sends them inside a fill, whose field may be cleared by then', async () => {
    const { adapter, typed, cancelledMeanwhile } = await wdaStillStarting();
    await cancelledMeanwhile(() => asUnit(() => adapter.typeText(ONLY_WDA_TYPES)));
    expect(typed).toEqual(['/wda/keys']);
  });

  it('fillField: cancelled once its field is cleared, it still types the value', async () => {
    const { adapter, typed, comeUp } = await wdaStillStarting();
    comeUp();
    const form = screen(node({ role: 'textfield', identifier: 'name', value: 'old', rect: { x: 0, y: 600, width: 400, height: 100 } }));
    const device = new FakeAdapter({ form }, 'form');
    device.typeable = WDA_TYPEABLE;
    const controller = new AbortController();
    const { clearText, typeText } = device;
    device.clearText = async (count) => {
      await clearText.call(device, count);
      controller.abort();
    };
    device.typeText = async (text) => {
      await adapter.typeText(text);
      await typeText.call(device, text);
    };
    await cancelledBy(controller.signal, () => fillField(stoppable(device), 'id:name', ONLY_WDA_TYPES, { ...FAST, clear: true }));
    expect(typed).toEqual(['/wda/keys']);
    expect(device.live().children[0]?.value).toBe(ONLY_WDA_TYPES);
  });
});
