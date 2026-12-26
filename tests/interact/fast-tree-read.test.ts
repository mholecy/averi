import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Point, UiNode } from '../../src/adapters/types.js';
import { fillField } from '../../src/interact/fill.js';
import { typeAndConfirm, type FieldIo, type TypingIntent } from '../../src/interact/fill-type.js';
import { resolveSettled } from '../../src/interact/resolve.js';
import { scrollUntilVisible } from '../../src/interact/scroll.js';
import { NO_EYES } from '../helpers/eyes.js';
import { FakeAdapter, node } from '../helpers/fake.js';
import { IPHONE, judged, list, sheet } from '../helpers/presented-trees.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { timedAndroid } from '../helpers/timed-android.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

const spend = (ms: number): void => void vi.advanceTimersByTime(ms);
const now = (): number => performance.now();
beforeEach(() => (useVirtualTime(), resetSleeps()));
afterEach(() => void vi.useRealTimers());

abstract class Timed extends FakeAdapter {
  readonly treeReadSettles = true;
  snapshotEndsRead = (): boolean => this.by === 'reader';
  acted = -Infinity;
  readonly snapshots: number[] = [];
  constructor(tree: UiNode, private readonly by: 'reader' | 'dump') {
    super({ s: tree }, 's');
  }
  protected abstract at(ms: number): UiNode;
  override async uiTree(): Promise<UiNode> {
    spend(this.by === 'dump' ? 1_700 : Math.max(20, this.acted + 2_000 - now()));
    this.snapshots.push(now());
    const tree = structuredClone(this.at(now()));
    if (this.by === 'dump') spend(400);
    return tree;
  }
}

describe('scrollUntilVisible — a list that loads its next page while it is stroked at its end', () => {
  const rowsOf = (rows: readonly string[]): UiNode =>
    node({
      role: 'container',
      rect: { x: 0, y: 0, width: 1000, height: 2000 },
      children: [node({ role: 'scrollable', clipsDescendants: true, rect: { x: 0, y: 0, width: 1000, height: 2000 }, children: rows.map((label, i) => node({ role: 'button', label, rect: { x: 0, y: 100 + i * 300, width: 1000, height: 200 } })) })],
    });
  class Paged extends Timed {
    first: number | undefined;
    constructor(by: 'reader' | 'dump', private readonly after: number) {
      super(rowsOf(['A', 'B']), by);
    }
    protected at(ms: number): UiNode {
      return rowsOf(this.first !== undefined && ms >= this.first + this.after ? ['A', 'B', 'C'] : ['A', 'B']);
    }
    override async swipe(from: Point, to: Point, durationMs?: number): Promise<void> {
      await super.swipe(from, to, durationMs);
      spend(300);
      this.acted = now();
      this.first ??= now();
    }
  }
  const scroll = (fake: Paged) => scrollUntilVisible(fake, 'text:"C"', { eyes: NO_EYES });

  it.each(['reader', 'dump'] as const)('by the %s: a page 3.9 s after the first stroke is waited for, not "content exhausted"', async (by) => {
    const fake = new Paged(by, 3_900);
    expect(await scroll(fake)).toMatchObject({ visible: 1 });
    expect(fake.swipes).toHaveLength(2);
  });

  it.each(['reader', 'dump'] as const)('by the %s: each stroke is read once, as it always was', async (by) => {
    const fake = new Paged(by, Infinity);
    await expect(scroll(fake)).rejects.toThrow(/after 2 swipes .*content exhausted/);
    expect(fake.snapshots).toHaveLength(1 + 2);
  });
});

describe('typeAndConfirm — keys that may arrive late', () => {
  async function starts(readMs: number, delivery: TypingIntent['delivery']): Promise<number[]> {
    const at: number[] = [];
    const field = node({ role: 'textfield', identifier: 'f', rect: { x: 0, y: 0, width: 100, height: 20 }, value: 'old' });
    const io: FieldIo = {
      type: async () => {},
      wipe: async () => {},
      read: async () => {
        at.push(now());
        spend(readMs);
        return { node: field, tree: field };
      },
      screen: () => undefined,
      reportDroppedTail: () => {},
    };
    await typeAndConfirm(io, { value: 'new', clear: false, isInput: true, resolvedValue: null, before: 'old', placeholder: undefined, held: 0, pollMs: 400, field, delivery });
    return at.map((t) => t - at[0]!);
  }

  it.each([20, 1_000, 2_300])('reads of %i ms start 3 s apart: five of them span what five dumps did', async (readMs) => {
    expect(await starts(readMs, 'may-arrive-late')).toEqual([0, 3_000, 6_000, 9_000, 12_000]);
  });

  it('a read longer than that is still followed by the poll\'s pause', async () => {
    expect((await starts(4_000, 'may-arrive-late'))[1]).toBe(4_400);
  });

  it('typing that has arrived when its call returns is polled at the caller\'s pace', async () => {
    expect(await starts(20, 'on-return')).toEqual([0, 420, 840, 1_260, 1_680]);
  });
});

describe('fillField — deletes that arrive late', () => {
  it.each(['reader', 'dump'] as const)('by the %s: deletes 3.5 s late are waited for before the clear gives up', async (by) => {
    const field = (value: string | null): UiNode => node({ role: 'container', rect: { x: 0, y: 0, width: 1000, height: 2000 }, children: [node({ role: 'textfield', identifier: 'f', rect: { x: 0, y: 100, width: 900, height: 100 }, value })] });
    class Late extends Timed {
      deletedAt = Infinity;
      text: string | undefined;
      override typingDelivery = 'may-arrive-late' as const;
      protected at(ms: number): UiNode {
        return field(this.text ?? (ms >= this.deletedAt + 3_500 ? null : 'old'));
      }
      override async clearText(): Promise<void> {
        this.deletedAt = Math.min(this.deletedAt, now());
        this.acted = now();
      }
      override async typeText(text: string): Promise<void> {
        this.text = (this.text ?? '') + text;
        this.acted = now();
      }
    }
    const fake = new Late(field('old'), by);
    expect(await fillField(fake, 'id:f', 'new', { eyes: NO_EYES, ambiguous: 'refuse', clear: true })).toMatchObject({ clear: { deletes: 3 } });
    expect(fake.text).toBe('new');
    expect(sleeps.map(Math.round)).toContain(by === 'dump' ? 900 : 1_000);
    expect(sleeps.map(Math.round)).not.toContain(3_000);
  });
});

describe('resolveSettled — two reads that agree', () => {
  const button = (y: number): UiNode => node({ role: 'container', rect: { x: 0, y: 0, width: 1000, height: 2000 }, children: [node({ role: 'button', identifier: 'b', rect: { x: 0, y, width: 100, height: 100 } })] });
  class Still extends Timed {
    protected at(): UiNode {
      return button(100);
    }
  }
  it('are the whole cadence apart when each answers at once — and so is the one read after the budget', async () => {
    for (const timeoutMs of [5_000, 10]) {
      const fake = new Still(node({}), 'reader');
      await resolveSettled(fake, 'id:b', { timeoutMs, ambiguous: 'refuse' });
      expect(fake.snapshots).toHaveLength(2);
      expect(fake.snapshots[1]! - fake.snapshots[0]!).toBeGreaterThanOrEqual(500);
    }
  });

  it('by dumps come one right after the other, and a change 3 s in is settled at 6 s, not timed out', async () => {
    for (const [changes, ends] of [[Infinity, 4_000], [3_000, 6_000]] as const) {
      const from = now();
      const { adapter } = timedAndroid('dump', (t) => ({ shown: [{ id: 'b', rect: { x: 0, y: t - from >= changes ? 800 : 100, width: 100, height: 100 } }], event: -Infinity }));
      const { node: found } = await resolveSettled(adapter, 'id:b', { timeoutMs: 5_000, ambiguous: 'refuse' });
      expect(found.rect.y).toBe(changes === Infinity ? 100 : 800);
      expect(now() - from).toBe(ends);
    }
  });
});

describe('scrollUntilVisible — a stop under a presented screen', () => {
  it.each(['reader', 'dump'] as const)('by the %s: the read that confirms it snapshots about 2 s after the one it confirms, for a screen on its way out', async (by) => {
    const [l, s] = [list(), sheet()];
    class Leaving extends Timed {
      protected at(ms: number): UiNode {
        return ms >= 2_900 - (by === 'dump' ? 0 : 1_200) + this.from ? judged(l.layer) : judged(l.layer, s.layer);
      }
      from = now();
      override async viewport() {
        return { ...IPHONE, px: undefined } as never;
      }
    }
    const fake = new Leaving(node({}), by);
    expect(await scrollUntilVisible(fake, 'id:row', { eyes: NO_EYES })).toMatchObject({ swipes: 0 });
    expect(fake.snapshots).toHaveLength(2);
  });
});

describe('resolveSettled — the control the last press fell on, by the reader', () => {
  const buttons = (...labels: string[]) =>
    node({ role: 'container', rect: { x: 0, y: 0, width: 1000, height: 2000 }, children: labels.map((label, i) => node({ role: 'button', label, rect: { x: 0, y: 100 + i * 200, width: 100, height: 100 } })) });
  const settledAfterPressOn = async (pressed: UiNode, shown: UiNode, target: string) => {
    class Pressed extends Timed {
      lastPress = () => ({ at: { x: 50, y: 150 }, on: pressed, endedAt: from });
      protected at(): UiNode {
        return shown;
      }
    }
    const from = now();
    await resolveSettled(new Pressed(node({}), 'reader'), target, { timeoutMs: 10_000, ambiguous: 'refuse' });
    return now() - from;
  };

  it('another control without an id is not it: no wait for the press to be answered', async () => {
    expect(await settledAfterPressOn(buttons('Next', 'Back'), buttons('Done', 'Back'), 'text:"Back"')).toBeLessThan(1_500);
  });

  it('the same one without an id, moved since: waited for', async () => {
    expect(await settledAfterPressOn(buttons('Next', 'Back'), buttons('Saving', 'Next'), 'text:"Next"')).toBeGreaterThanOrEqual(4_000);
  });
});
