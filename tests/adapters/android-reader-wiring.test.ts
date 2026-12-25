import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidAdapter } from '../../src/adapters/android.js';
import { AndroidReader } from '../../src/adapters/android-reader.js';
import { ExecError, type ExecFn } from '../../src/adapters/exec.js';
import type { DeviceAdapter } from '../../src/adapters/types.js';
import { ADAPTER_SURFACE } from '../../src/ui-tree/read-handoff.js';
import { drawnOverStrip, UIAUTOMATOR_XML } from '../helpers/android-dumps.js';
import { FakeReaderChild } from '../helpers/reader-child.js';

/** The Android adapter with its reader (ADR 0050): what goes to the reader, and what the reader is told of. */

const DUMP = 'exec-out uiautomator dump /dev/tty';
const CHOOSER_FOCUS = '  mCurrentFocus=Window{9e8d u0 android/com.android.internal.app.ResolverActivity}\n';

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] }));
afterEach(() => void vi.useRealTimers());

function setup(o: { read?: (id: string) => string; answers?: (command: string) => string | undefined } = {}) {
  const events: string[] = [];
  /** The commands under way that the reader counts as an action. */
  let acting = 0;
  const actions: string[] = [];
  const exec: ExecFn = async (_cmd, args) => {
    const command = args.slice(2).join(' ');
    events.push(command);
    if (acting > 0) actions.push(command);
    await new Promise((r) => setTimeout(r, 100));
    const out = o.answers?.(command) ?? (command.includes('getprop') ? '33\n1\nthere\n' : command === DUMP ? `${UIAUTOMATOR_XML}UI hierchary dumped to: /dev/tty` : command.includes('wm size') ? 'Physical size: 1080x2280' : command === 'get-state' ? 'device' : '');
    return { stdout: Buffer.from(out), stderr: '' };
  };
  const child = new FakeReaderChild({ release: 'ok bytes=0\n\n' }, { hello: false });
  const answer = o.read ?? (() => `ok connect=0 connection=1 quiet=0 walk=1 during=0 events=0 bytes=${Buffer.byteLength(UIAUTOMATOR_XML)}\n${UIAUTOMATOR_XML}\n`);
  const write = child.stdin.write;
  child.stdin.write = (line: string) => {
    events.push(line.trim());
    const [id, op] = line.trim().split(' ');
    if (op === 'read') child.say(`averi ${id} ${answer(id)}`);
    else write(line);
  };
  const reader = new AndroidReader({ serial: 'S', exec, spawn: () => (queueMicrotask(() => child.say('averi hello ok pid=41 sdk=33 bytes=0\n\n')), child), log: () => undefined });
  const counted = reader.acting.bind(reader);
  reader.acting = async (run) => {
    acting++;
    try {
      return await counted(run);
    } finally {
      acting--;
    }
  };
  const adapter = new AndroidAdapter({ serial: 'S', exec, drawnOverStrip, reader });
  /** `work` on the virtual clock. */
  const done = async <T>(work: Promise<T>): Promise<T> => {
    const settled = work.then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.advanceTimersByTimeAsync(30_000);
    const how = await settled;
    if ('error' in how) throw how.error;
    return how.value;
  };
  return { adapter, child, events, actions, done };
}

const P = { x: 1, y: 2 };
const STROKE = { from: P, to: { x: 1, y: 900 } };
/** Each member that calls the device, called; `undefined` for one that never does. */
const CALLS: Record<keyof DeviceAdapter, ((a: AndroidAdapter) => Promise<unknown>) | undefined> = {
  platform: undefined,
  install: (a) => a.install('/x.apk'),
  launch: (a) => a.launch('com.x', { clearState: true }),
  terminate: (a) => a.terminate('com.x'),
  openDeepLink: (a) => a.openDeepLink('x://y'),
  screenshot: (a) => a.screenshot().catch(() => undefined),
  capture: (a) => a.capture().catch(() => undefined),
  uiTree: (a) => a.uiTree(),
  viewport: (a) => a.viewport({ fresh: true }),
  tap: (a) => a.tap(1, 2),
  longPress: (a) => a.longPress(1, 2),
  swipe: (a) => a.swipe(STROKE.from, STROKE.to),
  typeText: (a) => a.typeText('ab'),
  clearText: (a) => a.clearText(2),
  pressKey: (a) => a.pressKey('back'),
  keyboard: async (a) => [await a.keyboard.state(), await a.keyboard.witness(), await a.keyboard.panels?.({ x: 0, y: 0, width: 1, height: 1 })],
  keyboardAdvice: undefined,
  dragSpeed: undefined,
  treeReadSettles: undefined,
  settleCadenceMs: undefined,
  snapshotEndsRead: undefined,
  lastPress: undefined,
  typingDelivery: undefined,
  typeable: undefined,
  fallback: undefined,
  noteDroppedTail: undefined,
  focusedWindow: (a) => a.focusedWindow(),
  sideGestureInsets: (a) => a.sideGestureInsets({ from: { x: 1, y: 900 }, to: { x: 700, y: 900 } }),
  logs: (a) => a.logs(5),
  isAppRunning: (a) => a.isAppRunning('com.x'),
  dispose: (a) => a.dispose(),
};

describe('what counts as averi’s action', () => {
  for (const member of Object.keys(CALLS) as (keyof DeviceAdapter)[]) {
    const kind = ADAPTER_SURFACE[member];
    const call = CALLS[member];
    if (call === undefined || member === 'dispose') continue;
    it(`${member}: ${kind === 'acts' ? 'its commands are, and the next read counts from the end of the last' : 'none of its commands is'}`, async () => {
      const { adapter, events, actions, done } = setup();
      await done(adapter.uiTree());
      await done(call(adapter));
      if (kind !== 'acts') {
        expect(actions).toEqual([]);
        return;
      }
      const wrote = events.filter((e) => /^shell (pm|am|monkey|input)|^install/.test(e));
      expect(wrote.length).toBeGreaterThan(0);
      expect(actions).toEqual(wrote);
      await done(call(adapter).then(() => adapter.uiTree()));
      // At most what the member does after its last command: a focus read, the commit's settle.
      const since = Number(events.filter((e) => / read /.test(e)).at(-1)?.split(' ')[3]);
      expect(since).toBeGreaterThanOrEqual(0);
      expect(since).toBeLessThan(200);
    });
  }

  it('a command nobody marked is an action: a mark forgotten costs 2 s, never a stale read', async () => {
    const { adapter, actions, done } = setup();
    await done((adapter as unknown as { shell(argv: string[]): Promise<unknown> }).shell(['new', 'command']));
    expect(actions).toEqual(['shell new command']);
  });
});

describe('the tree', () => {
  const reads = (events: string[]) => events.filter((e) => / read | release$/.test(e) || e === DUMP);

  it('is the dump’s until the reader is up, then the reader’s, parsed alike', async () => {
    const { adapter, events, done } = setup();
    const dumped = await done(adapter.uiTree());
    expect(await done(adapter.uiTree())).toEqual(dumped);
    expect(reads(events)).toEqual([DUMP, 'r1 read 1000 -1 10000']);
  });

  it('unhurried is the dump’s, UiAutomation let go before it', async () => {
    const { adapter, events, done } = setup();
    await done(adapter.uiTree());
    await done(adapter.uiTree({ unhurried: true }));
    expect(reads(events)).toEqual([DUMP, 'r1 release', DUMP]);
  });

  it('with no window yet is told as the dump’s is, and `settle` looks once more', async () => {
    const { adapter, events, done } = setup({ read: () => 'error kind=null-root bytes=1\nx\n' });
    await done(adapter.uiTree());
    await expect(done(adapter.uiTree({ settle: true }))).rejects.toThrow('device S is still settling: uiautomator has no window to dump yet (cold launch or animation; retried once after 1 s)');
    expect(reads(events).slice(1)).toEqual(['r1 read 1000 -1 10000', 'r2 read 1000 -1 10000']);
  });

  it('of a screen that never goes quiet is told as the dump’s is', async () => {
    const { adapter, done } = setup({ read: () => 'error kind=not-quiet bytes=1\nx\n' });
    await done(adapter.uiTree());
    await expect(done(adapter.uiTree())).rejects.toThrow('uiautomator dump returned no XML: ERROR: could not get idle state.');
  });

  it('where the reader fails and the dump after it too, the diagnosis is the dump’s', async () => {
    let dumps = 0;
    const { adapter, done } = setup({ read: () => 'error kind=failed bytes=1\nx\n', answers: (c) => (c === DUMP && dumps++ > 0 ? 'Killed' : undefined) });
    await done(adapter.uiTree());
    await expect(done(adapter.uiTree())).rejects.toThrow('uiautomator dump returned no XML: Killed');
  });

  it('of the chooser is the reader’s too, within the chooser’s own wait', async () => {
    const { adapter, events, done } = setup({ answers: (c) => (c.includes('mCurrentFocus') ? CHOOSER_FOCUS : undefined) });
    await done(adapter.uiTree());
    expect(await done(adapter.openDeepLink('x://y'))).toMatchObject({ holder: 'chooser' });
    expect(reads(events).at(-1)).toMatch(/^r1 read 1000 0 3600$/);
  });

  it('says which trees the reader gave', async () => {
    const { adapter, done } = setup();
    const [dumped, read] = [await done(adapter.uiTree()), await done(adapter.uiTree())];
    expect([dumped, read].map((t) => adapter.snapshotEndsRead(t))).toEqual([false, true]);
  });

  it('by a dump another process keeps out is dumped once more, 1.2 s later, however the refusal comes', async () => {
    const refusal = 'java.lang.IllegalStateException: UiAutomationService android.accessibilityservice.IAccessibilityServiceClient$Stub$Proxy@1 already registered!';
    const said = async () => ({ stdout: Buffer.from(refusal), stderr: '' });
    const thrown = async () => Promise.reject(new ExecError({ command: 'adb', exitCode: 1, stderr: refusal }));
    for (const refused of [said, thrown]) {
      for (const lasting of [false, true]) {
        const at: number[] = [];
        const exec: ExecFn = async (_cmd, args) => {
          const command = args.slice(2).join(' ');
          if (command !== DUMP) return { stdout: Buffer.from(command === 'get-state' ? 'device' : '32'), stderr: '' };
          at.push(performance.now());
          return at.length === 1 || lasting ? refused() : { stdout: Buffer.from(UIAUTOMATOR_XML), stderr: '' };
        };
        // The first read, a dump whatever the reader is.
        const adapter = new AndroidAdapter({ serial: 'S', exec, drawnOverStrip, reader: new AndroidReader({ serial: 'S', exec }) });
        const read = adapter.uiTree().then(() => 'read', () => 'failed');
        await vi.advanceTimersByTimeAsync(5_000);
        expect(await read).toBe(lasting ? 'failed' : 'read');
        expect(at.map((t) => t - at[0]!)).toEqual([0, 1_200]);
      }
    }
  });

  it('dispose ends the reader, and an adapter without one has nothing to end', async () => {
    const { adapter, child, done } = setup();
    const closed = vi.fn();
    child.on('close', closed);
    await done(adapter.uiTree());
    await done(adapter.dispose());
    expect(closed).toHaveBeenCalledOnce();
    await new AndroidAdapter({ serial: 'S', exec: async () => ({ stdout: Buffer.alloc(0), stderr: '' }), drawnOverStrip }).dispose();
  });
});
