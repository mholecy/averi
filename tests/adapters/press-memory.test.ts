import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PressMemory } from '../../src/adapters/press-memory.js';
import { node } from '../helpers/fake.js';
import { timedAndroid } from '../helpers/timed-android.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

beforeEach(useVirtualTime);
afterEach(() => void vi.useRealTimers());

describe('PressMemory', () => {
  const tree = node({});
  const at = { x: 1, y: 2 };
  const pressed = async (memory: PressMemory) => (await memory.pressing(at, async () => vi.advanceTimersByTime(100)), memory.last);

  it('holds where and when the press ended, and the tree read just before it', async () => {
    const memory = new PressMemory();
    memory.read(tree);
    vi.advanceTimersByTime(3_000);
    const from = performance.now();
    expect(await pressed(memory)).toEqual({ at, on: tree, endedAt: from + 100 });
  });

  it('a tree older than that, or read before another action, is not what the press was made on', async () => {
    const old = new PressMemory();
    old.read(tree);
    vi.advanceTimersByTime(3_001);
    expect((await pressed(old))!.on).toBeUndefined();
    const acted = new PressMemory();
    acted.read(tree);
    acted.acted();
    expect((await pressed(acted))!.on).toBeUndefined();
  });

  it('nor is a tree one to tell an answer by once averi acted after the press; where it fell stays known', async () => {
    const memory = new PressMemory();
    memory.read(tree);
    await pressed(memory);
    memory.acted();
    expect(memory.last).toMatchObject({ at });
    expect(memory.last!.on).toBeUndefined();
  });

  it('a press whose command failed may have gone out: it is remembered, until it is forgotten', async () => {
    const memory = new PressMemory();
    await expect(memory.pressing(undefined, () => Promise.reject(new Error('adb')))).rejects.toThrow('adb');
    expect(memory.last).toEqual({ endedAt: performance.now() });
    memory.forget();
    expect(memory.last).toBeUndefined();
  });
});

describe("the Android adapter's last press", () => {
  const press = async (between?: (adapter: ReturnType<typeof timedAndroid>['adapter']) => Promise<void>) => {
    const { adapter } = timedAndroid('reader', () => ({ shown: [], event: -Infinity }));
    const tree = await adapter.uiTree();
    await between?.(adapter);
    await adapter.tap(5, 6);
    return { tree, last: adapter.lastPress() };
  };

  it('was made on the tree read before it, unless averi did something else in between', async () => {
    const { tree, last } = await press();
    expect(last).toMatchObject({ at: { x: 5, y: 6 } });
    expect(last!.on).toBe(tree);
    expect((await press((adapter) => adapter.swipe({ x: 1, y: 1 }, { x: 1, y: 900 }, 100))).last!.on).toBeUndefined();
  });

  it('is forgotten with the app\'s process or data, and by nothing less: a warm launch or a link leaves its request under way', async () => {
    const after = async (act: (adapter: ReturnType<typeof timedAndroid>['adapter']) => Promise<unknown>) => {
      const { adapter } = timedAndroid('reader', () => ({ shown: [], event: -Infinity }));
      await adapter.tap(5, 6);
      await act(adapter);
      return adapter.lastPress();
    };
    expect(await after((a) => a.terminate('a.b'))).toBeUndefined();
    expect(await after((a) => a.install('/x.apk'))).toBeUndefined();
    expect(await after((a) => a.launch('a.b', { clearState: true }))).toBeUndefined();
    expect(await after((a) => a.launch('a.b'))).toBeDefined();
    expect(await after((a) => a.openDeepLink('x://y'))).toBeDefined();
  });
});
