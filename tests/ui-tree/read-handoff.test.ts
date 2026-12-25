import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import type { DeviceAdapter } from '../../src/adapters/types.js';
import { ADAPTER_SURFACE, HANDOFF_MAX_AGE_MS, ReadHandOff } from '../../src/ui-tree/read-handoff.js';
import { FakeAdapter, node, screen } from '../helpers/fake.js';

// The hand-off of one tree read to the next poll (docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-
// positive-verdict.md): kept only from a producer, invalidated by any adapter call that is not a read, aged out, and
// given once.

const fake = () => new FakeAdapter({ home: screen(node({ identifier: 'title' })) }, 'home');

/** One argument list per acting method — enough for the fake to accept the call. */
const ACTS: { [K in keyof DeviceAdapter]?: (a: DeviceAdapter) => unknown } = {
  install: (a) => a.install('x.apk'),
  launch: (a) => a.launch('app'),
  terminate: (a) => a.terminate('app'),
  openDeepLink: (a) => a.openDeepLink('app://x'),
  tap: (a) => a.tap(5, 5),
  longPress: (a) => a.longPress(5, 5),
  swipe: (a) => a.swipe({ x: 0, y: 0 }, { x: 1, y: 1 }),
  typeText: (a) => a.typeText('x'),
  clearText: (a) => a.clearText(1),
  pressKey: (a) => a.pressKey('back'),
  dispose: (a) => a.dispose?.(),
};

afterEach(() => {
  vi.useRealTimers();
});

describe('ReadHandOff', () => {
  it('hands on a read taken while producing, once', async () => {
    const handOff = new ReadHandOff();
    const adapter = handOff.watch(fake());
    const tree = await handOff.producing(() => adapter.uiTree());
    expect(handOff.take()?.tree).toEqual(tree);
    expect(handOff.take()).toBeUndefined();
  });

  it('keeps nothing from a read outside a producer, and a later such read drops what a producer kept', async () => {
    const handOff = new ReadHandOff();
    const adapter = handOff.watch(fake());
    await adapter.uiTree();
    expect(handOff.take()).toBeUndefined();
    await handOff.producing(() => adapter.uiTree());
    await adapter.uiTree();
    expect(handOff.take()).toBeUndefined();
  });

  it('drops the kept read on a failed read', async () => {
    const handOff = new ReadHandOff();
    const f = fake();
    const adapter = handOff.watch(f);
    await handOff.producing(() => adapter.uiTree());
    f.uiTree = async () => {
      throw new Error('null root node');
    };
    await expect(handOff.producing(() => adapter.uiTree())).rejects.toThrow('null root node');
    expect(handOff.take()).toBeUndefined();
  });

  // Every method of DeviceAdapter the surface does not call a read is an action: after it, nothing read before it is
  // handed on. Listed from the surface itself, so a method classified `acts` is tested here once it has an argument
  // list in ACTS.
  const acting = (Object.keys(ADAPTER_SURFACE) as (keyof DeviceAdapter)[]).filter((k) => ADAPTER_SURFACE[k] === 'acts');
  it('classifies every acting method this test can call', () => {
    expect(acting.sort()).toEqual(Object.keys(ACTS).sort());
  });
  for (const method of acting) {
    it(`${method} invalidates the kept read`, async () => {
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      await handOff.producing(() => adapter.uiTree());
      await ACTS[method]!(adapter);
      expect(handOff.take()).toBeUndefined();
    });
  }

  it('the last capture: a new one each time, gone with the read or action after it, and none for one an action overlapped', async () => {
    const handOff = new ReadHandOff();
    const f = fake();
    const adapter = handOff.watch(f);
    expect(handOff.lastCapture).toBeUndefined();
    await adapter.screenshot();
    const first = handOff.lastCapture;
    expect(first).toBeDefined();
    await adapter.viewport();
    expect(handOff.lastCapture).toBe(first);
    await adapter.screenshot();
    expect(handOff.lastCapture).not.toBe(first);
    await adapter.uiTree();
    expect(handOff.lastCapture).toBeUndefined();
    await adapter.screenshot();
    await adapter.pressKey('back');
    expect(handOff.lastCapture).toBeUndefined();
    const real = f.screenshot.bind(f);
    f.screenshot = async () => {
      await adapter.pressKey('back');
      return real();
    };
    await adapter.screenshot();
    expect(handOff.lastCapture).toBeUndefined();
  });

  it('a read in flight across an action is not handed on', async () => {
    const handOff = new ReadHandOff();
    const f = fake();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = f.uiTree.bind(f);
    f.uiTree = async () => {
      await gate;
      return real();
    };
    const adapter = handOff.watch(f);
    const reading = handOff.producing(() => adapter.uiTree());
    await adapter.tap(5, 5).catch(() => {});
    release();
    await reading;
    expect(handOff.take()).toBeUndefined();
  });

  // An action invalidates on both edges: while it runs, nothing read before it is handed on; once it ends, nothing
  // read while it ran is.
  const gatedTap = (f: FakeAdapter) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = f.tap.bind(f);
    f.tap = async (x, y) => {
      await gate;
      return real(x, y);
    };
    return release;
  };

  it('nothing read before an action is handed on while the action runs', async () => {
    const handOff = new ReadHandOff();
    const f = fake();
    const release = gatedTap(f);
    const adapter = handOff.watch(f);
    await handOff.producing(() => adapter.uiTree());
    const tapping = adapter.tap(5, 5);
    expect(handOff.take()).toBeUndefined();
    release();
    await tapping;
  });

  it('nothing read while an action ran is handed on once it ends', async () => {
    const handOff = new ReadHandOff();
    const f = fake();
    const release = gatedTap(f);
    const adapter = handOff.watch(f);
    const tapping = adapter.tap(5, 5);
    await handOff.producing(() => adapter.uiTree());
    release();
    await tapping;
    expect(handOff.take()).toBeUndefined();
  });

  it('a method DeviceAdapter does not declare counts as an action', async () => {
    const handOff = new ReadHandOff();
    const f = Object.assign(fake(), { reboot: async () => {} });
    const adapter = handOff.watch(f);
    await handOff.producing(() => adapter.uiTree());
    await adapter.reboot();
    expect(handOff.take()).toBeUndefined();
  });

  it('read-only methods leave the kept read standing', async () => {
    const handOff = new ReadHandOff();
    const f = fake();
    f.focusedWindow = async () => ({ of: 'unknown' });
    f.attachKeyboard();
    const adapter = handOff.watch<DeviceAdapter>(f);
    await handOff.producing(() => adapter.uiTree());
    await adapter.screenshot();
    await adapter.viewport();
    await adapter.focusedWindow!();
    await adapter.keyboard!.state();
    await adapter.isAppRunning('app');
    await adapter.logs(0);
    expect(handOff.take()).toBeDefined();
  });

  it('ages out HANDOFF_MAX_AGE_MS after the read ended', async () => {
    useVirtualTime();
    const handOff = new ReadHandOff();
    const adapter = handOff.watch(fake());
    await handOff.producing(() => adapter.uiTree());
    vi.advanceTimersByTime(HANDOFF_MAX_AGE_MS);
    expect(handOff.take()).toBeDefined();
    await handOff.producing(() => adapter.uiTree());
    vi.advanceTimersByTime(HANDOFF_MAX_AGE_MS + 1);
    expect(handOff.take()).toBeUndefined();
  });

  // A115: the age is elapsed time, on the monotonic clock (util/clock.ts#monotonicNow) — a wall clock set back after
  // the read (NTP, a user, a VM resumed) makes a stale read look no fresher, and one set forward no staler.
  it('a wall clock set back an hour after the read does not make a stale read fresh; one set forward does not age a fresh one', async () => {
    useVirtualTime();
    const handOff = new ReadHandOff();
    const adapter = handOff.watch(fake());
    await handOff.producing(() => adapter.uiTree());
    vi.advanceTimersByTime(HANDOFF_MAX_AGE_MS + 1);
    vi.setSystemTime(Date.now() - 3_600_000);
    expect(handOff.forVerdict.take()).toBeUndefined();
    await handOff.producing(() => adapter.uiTree());
    vi.setSystemTime(Date.now() + 3_600_000);
    expect(handOff.take()).toBeDefined();
  });

  // A poll that asks for a verdict takes through `forVerdict`: the same read, under the same epoch and age checks, but
  // the slot stays full for the next verdict, or for the settle of the tap after it.
  describe('forVerdict — the take that leaves the read kept', () => {
    it('hands on the kept read and leaves it: the plain take still gets it, once', async () => {
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      const tree = await handOff.producing(() => adapter.uiTree());
      expect(handOff.forVerdict.take()?.tree).toBe(tree);
      expect(handOff.forVerdict.take()?.tree).toBe(tree);
      expect(handOff.take()?.tree).toBe(tree);
      expect(handOff.take()).toBeUndefined();
      expect(handOff.forVerdict.take()).toBeUndefined();
    });

    it('a read outside a producer after it drops the read', async () => {
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      await handOff.producing(() => adapter.uiTree());
      expect(handOff.forVerdict.take()).toBeDefined();
      await adapter.uiTree();
      expect(handOff.forVerdict.take()).toBeUndefined();
      expect(handOff.take()).toBeUndefined();
    });

    it('a producer\'s read after it replaces the read', async () => {
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      const first = await handOff.producing(() => adapter.uiTree());
      expect(handOff.forVerdict.take()?.tree).toBe(first);
      const second = await handOff.producing(() => adapter.uiTree());
      expect(second).not.toBe(first);
      expect(handOff.take()?.tree).toBe(second);
    });

    it('a failed read after it drops the read', async () => {
      const handOff = new ReadHandOff();
      const f = fake();
      const adapter = handOff.watch(f);
      await handOff.producing(() => adapter.uiTree());
      expect(handOff.forVerdict.take()).toBeDefined();
      f.uiTree = async () => {
        throw new Error('null root node');
      };
      await expect(handOff.producing(() => adapter.uiTree())).rejects.toThrow('null root node');
      expect(handOff.take()).toBeUndefined();
    });

    it('an action after it drops the read', async () => {
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      await handOff.producing(() => adapter.uiTree());
      expect(handOff.forVerdict.take()).toBeDefined();
      await adapter.tap(5, 5);
      expect(handOff.forVerdict.take()).toBeUndefined();
      expect(handOff.take()).toBeUndefined();
    });

    it('the age bound runs from when the read ended, not from the verdict take', async () => {
      useVirtualTime();
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      await handOff.producing(() => adapter.uiTree());
      vi.advanceTimersByTime(HANDOFF_MAX_AGE_MS);
      expect(handOff.forVerdict.take()).toBeDefined();
      vi.advanceTimersByTime(1);
      expect(handOff.take()).toBeUndefined();
    });

    it('refuses a read past its age as the plain take does', async () => {
      useVirtualTime();
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      await handOff.producing(() => adapter.uiTree());
      vi.advanceTimersByTime(HANDOFF_MAX_AGE_MS + 1);
      expect(handOff.forVerdict.take()).toBeUndefined();
    });
  });

  // A249: a step that acts (a fill, a scroll_until) offers its last read once it has succeeded, to a settle only.
  describe('offerToSettle — a read for a settle, never for a verdict', () => {
    const offered = async () => {
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      const tree = await adapter.uiTree();
      handOff.offerToSettle();
      return { handOff, adapter, tree };
    };

    it('hands the last read to a settle, once', async () => {
      const { handOff, tree } = await offered();
      expect(handOff.forSettle.take()?.tree).toBe(tree);
      expect(handOff.forSettle.take()).toBeUndefined();
    });

    it('refuses it to every verdict take', async () => {
      const { handOff } = await offered();
      expect(handOff.forVerdict.take()).toBeUndefined();
      expect(handOff.sharedLook.first?.take()).toBeUndefined();
      expect(handOff.take()).toBeUndefined();
    });

    it('a read nobody offered goes to no settle, nor does a read after the offered one', async () => {
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      await adapter.uiTree();
      expect(handOff.forSettle.take()).toBeUndefined();
      const later = await offered();
      await later.adapter.uiTree();
      expect(later.handOff.forSettle.take()).toBeUndefined();
    });

    it('an action after the read drops it, before the offer or after it', async () => {
      const { handOff, adapter } = await offered();
      await adapter.tap(5, 5);
      expect(handOff.forSettle.take()).toBeUndefined();
      await adapter.uiTree();
      await adapter.tap(5, 5);
      handOff.offerToSettle();
      expect(handOff.forSettle.take()).toBeUndefined();
    });

    it('ages out as any kept read', async () => {
      useVirtualTime();
      const { handOff } = await offered();
      vi.advanceTimersByTime(HANDOFF_MAX_AGE_MS + 1);
      expect(handOff.forSettle.take()).toBeUndefined();
    });

    it('leaves what a producer read good for a verdict', async () => {
      const handOff = new ReadHandOff();
      const adapter = handOff.watch(fake());
      const tree = await handOff.producing(() => adapter.uiTree());
      handOff.offerToSettle();
      expect(handOff.forVerdict.take()?.tree).toBe(tree);
      expect(handOff.forSettle.take()?.tree).toBe(tree);
    });
  });

  it('a second hand-off over the same adapter keeps nothing of the first one', async () => {
    const f = fake();
    const first = new ReadHandOff();
    await first.producing(() => first.watch(f).uiTree());
    const second = new ReadHandOff();
    expect(second.take()).toBeUndefined();
  });

  it('the settle cadence is a fact (ADR 0040): a watched adapter reads it, and the kept read stands', async () => {
    expect(ADAPTER_SURFACE.settleCadenceMs).toBe('fact');
    const handOff = new ReadHandOff();
    const f = fake();
    f.settleCadenceMs = 300;
    const adapter = handOff.watch<DeviceAdapter>(f);
    await handOff.producing(() => adapter.uiTree());
    expect(adapter.settleCadenceMs).toBe(300);
    expect(handOff.take()).toBeDefined();
  });

  it('watching its own proxy again returns it, and keeps absent optional members absent', () => {
    const handOff = new ReadHandOff();
    const f = fake();
    const adapter = handOff.watch(f);
    expect(handOff.watch(adapter)).toBe(adapter);
    expect(adapter.focusedWindow).toBeUndefined();
    expect(adapter.keyboard).toBeUndefined();
    expect(adapter.settleCadenceMs).toBeUndefined();
    expect(adapter.platform).toBe('android');
  });
});
