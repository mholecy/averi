import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discoveryOver } from '../../src/adapters/discovery.js';
import { AdapterRegistry } from '../../src/mcp/registry.js';
import { createAveriServer } from '../../src/mcp/tools.js';
import type { Platform } from '../../src/adapters/types.js';
import { FakeAdapter, node, screen } from '../helpers/fake.js';

/** Longer than any pause between two reads, so a call still polling shows itself. */
const QUIET_MS = 700;

const CONFIG = `
app:
  android: { package: a.b }
  ios: { bundleId: a.b }
states:
  late:
    detect: { element: { id: late } }
    reach: [cheap, wipe]
flows:
  cheap: { steps: [ { wait: { element: { id: late }, timeout: 20s } } ] }
  wipe: { steps: [ { launch: { clearState: true } } ] }
  wait_then_wipe:
    steps: [ { wait: { element: { id: late }, timeout: 20s } }, { launch: { clearState: true } }, { tap: { id: go } } ]
  optional_then_wipe:
    steps: [ { optional: [ { tap: { id: late, timeout: 20s } } ] }, { launch: { clearState: true } } ]
  wipe_then_tap:
    steps: [ { launch: { clearState: true } }, { tap: { id: go } } ]
  fill_then_tap:
    steps: [ { fill: { id: field, value: new, clear: true } }, { tap: { id: go } } ]
  swipes_then_wipe: { steps: [ { swipe: { direction: up, times: 3 } }, { launch: { clearState: true } } ] }
  pin: { steps: [ { type_pin: { value: "123456" } } ] }
`;

type Method = 'uiTree' | 'tap' | 'launch' | 'swipe' | 'typeText' | 'clearText' | 'screenshot';
const METHODS: readonly Method[] = ['uiTree', 'tap', 'launch', 'swipe', 'typeText', 'clearText', 'screenshot'];

class LoggedDevice {
  readonly events: Method[] = [];
  readonly fake = new FakeAdapter(
    {
      home: screen(
        node({ role: 'button', identifier: 'go', label: 'Go', rect: { x: 0, y: 400, width: 400, height: 100 } }),
        node({ role: 'textfield', identifier: 'field', value: 'old', rect: { x: 0, y: 600, width: 400, height: 100 } }),
        node({ role: 'text', identifier: 'below', label: 'Below', rect: { x: 0, y: 9000, width: 400, height: 100 } }),
      ),
    },
    'home',
  );
  /** Runs while the command is under way, before the device has done it. */
  during: Partial<Record<Method, () => void | Promise<void>>> = {};

  constructor() {
    for (const method of METHODS) {
      const real = (this.fake[method] as (...args: unknown[]) => Promise<unknown>).bind(this.fake);
      (this.fake as unknown as Record<string, unknown>)[method] = async (...args: unknown[]) => {
        this.events.push(method);
        await this.during[method]?.();
        return real(...args);
      };
    }
  }

  get actions(): Method[] {
    return this.events.filter((e) => e !== 'uiTree' && e !== 'screenshot');
  }
}

let dir: string;
const closers: (() => Promise<void>)[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'averi-cancel-'));
  await writeFile(join(dir, 'averi.yaml'), CONFIG);
});
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await rm(dir, { recursive: true, force: true });
});

async function connected() {
  const devices: Record<Platform, LoggedDevice> = { android: new LoggedDevice(), ios: new LoggedDevice() };
  devices.ios.fake.platform = 'ios';
  const registry = new AdapterRegistry({
    factory: (platform) => devices[platform].fake,
    discovery: discoveryOver(async (platform) => [{ id: platform, platform, name: platform, osVersion: '1', state: 'booted' }]),
  });
  const server = createAveriServer({ registry, version: '0' });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'cancel-test', version: '0' });
  await client.connect(clientSide);
  closers.push(async () => {
    await client.close();
    await server.close();
  });
  const call = (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
    client.callTool({ name, arguments: { platform: 'android', configPath: join(dir, 'averi.yaml'), ...args } }, undefined, { signal });
  const cancelling = (name: string, args: Record<string, unknown> = {}) => {
    const controller = new AbortController();
    const ended = call(name, args, controller.signal).then(
      (result) => `answered: ${JSON.stringify(result)}`,
      () => 'cancelled',
    );
    return { ended, cancel: () => controller.abort('user stop') };
  };
  return { android: devices.android, ios: devices.ios, call, cancelling };
}

const afterFirst = (device: LoggedDevice, method: Method): Promise<void> => vi.waitFor(() => expect(device.events).toContain(method), { timeout: 5_000 });

async function expectSilent(...devices: LoggedDevice[]): Promise<void> {
  await delay(QUIET_MS);
  const seen = devices.map((d) => d.events.length);
  await delay(QUIET_MS);
  expect(devices.map((d) => d.events.length)).toEqual(seen);
}

describe('a call the client cancelled stops driving the device', () => {
  it.each([
    ['run_flow', { flow: 'wait_then_wipe' }],
    ['run_flow', { flow: 'optional_then_wipe' }],
    ['ensure_state', { state: 'late' }],
    ['assert', { asserts: [{ element: { id: 'late' }, timeout: '20s' }] }],
    ['tap', { selector: 'id:late' }],
  ])('%s %j ends while it waits, and acts no more', async (tool, args) => {
    const { android, cancelling } = await connected();
    const run = cancelling(tool, args);
    await afterFirst(android, 'uiTree');
    run.cancel();
    expect(await run.ended).toBe('cancelled');
    await expectSilent(android);
    expect(android.actions).toEqual([]);
  });

  it('scroll_until sends no stroke after the one under way', async () => {
    const { android, cancelling } = await connected();
    const run = cancelling('scroll_until', { selector: 'id:below' });
    android.during.swipe = run.cancel;
    expect(await run.ended).toBe('cancelled');
    await expectSilent(android);
    expect(android.actions).toEqual(['swipe']);
  });

  it('a flow sends no swipe and no wipe after the swipe under way, though nothing waits between them', async () => {
    const { android, cancelling } = await connected();
    const run = cancelling('run_flow', { flow: 'swipes_then_wipe' });
    android.during.swipe = async () => {
      run.cancel();
      await delay(20);
    };
    expect(await run.ended).toBe('cancelled');
    await expectSilent(android);
    expect(android.actions).toEqual(['swipe']);
  });

  it('verify stops both legs', async () => {
    const { android, ios, cancelling } = await connected();
    const run = cancelling('verify', { platform: undefined, flow: 'wait_then_wipe' });
    await Promise.all([afterFirst(android, 'uiTree'), afterFirst(ios, 'uiTree')]);
    run.cancel();
    expect(await run.ended).toBe('cancelled');
    await expectSilent(android, ios);
    expect([...android.actions, ...ios.actions]).toEqual([]);
  });

  it('type_pin stops between two digits', async () => {
    const { android, cancelling } = await connected();
    const run = cancelling('run_flow', { flow: 'pin' });
    android.during.typeText = run.cancel;
    expect(await run.ended).toBe('cancelled');
    await expectSilent(android);
    expect(android.fake.typed).toEqual(['1']);
  });
});

describe('a unit under way when the call is cancelled is finished', () => {
  it('a launch that wipes: the wipe is counted, the next step does not run', async () => {
    const { android, call, cancelling } = await connected();
    const run = cancelling('run_flow', { flow: 'wipe_then_tap' });
    android.during.launch = async () => {
      run.cancel();
      await delay(50);
    };
    expect(await run.ended).toBe('cancelled');
    await expectSilent(android);
    expect(android.actions).toEqual(['launch']);
    android.during = {};
    expect(JSON.stringify(await call('launch_app', { appId: 'a.b', clearState: true }))).toContain('(2 this session)');
  });

  it('a launch that wipes and then fails: the wipe is counted', async () => {
    const { android, call, cancelling } = await connected();
    const { launch } = android.fake;
    android.fake.launch = async (appId, opts) => {
      await launch(appId, opts);
      throw new Error('am start was refused');
    };
    const run = cancelling('launch_app', { appId: 'a.b', clearState: true });
    android.during.launch = run.cancel;
    expect(await run.ended).toBe('cancelled');
    await expectSilent(android);
    android.during = {};
    const next = JSON.stringify(await call('launch_app', { appId: 'a.b', clearState: true }));
    expect(next).toContain('am start was refused');
    expect(next).toContain('(2 this session)');
  });

  it('a wipe that was never sent is not counted', async () => {
    const { android, call, cancelling } = await connected();
    const run = cancelling('run_flow', { flow: 'wait_then_wipe' });
    await afterFirst(android, 'uiTree');
    run.cancel();
    await expectSilent(android);
    expect(JSON.stringify(await call('launch_app', { appId: 'a.b', clearState: true }))).toContain('(1 this session)');
  });

  it.each(['tap', 'clearText'] as const)('a fill cancelled in its %s still types the value, and the next step does not run', async (method) => {
    const { android, cancelling } = await connected();
    const run = cancelling('run_flow', { flow: 'fill_then_tap' });
    android.during[method] = run.cancel;
    expect(await run.ended).toBe('cancelled');
    await expectSilent(android);
    expect(android.fake.live().children[1]?.value).toBe('new');
    expect(android.fake.taps).toEqual(['field']);
  });
});

it('a cancelled call does not stop another that overlaps it on the same device', async () => {
  const { android, call, cancelling } = await connected();
  const cancelled = cancelling('run_flow', { flow: 'wait_then_wipe' });
  const other = call('run_flow', { flow: 'fill_then_tap' });
  await afterFirst(android, 'uiTree');
  cancelled.cancel();
  expect(JSON.stringify(await other)).toContain('flow fill_then_tap: done');
  expect(android.fake.taps).toEqual(['field', 'go']);
  expect(android.fake.launches).toEqual([]);
});
