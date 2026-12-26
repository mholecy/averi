import { describe, expect, it } from 'vitest';
import type { DeviceAdapter, UiNode } from '../../src/adapters/types.js';
import { stoppable } from '../../src/mcp/stoppable.js';
import { ADAPTER_SURFACE } from '../../src/ui-tree/read-handoff.js';
import { CallCancelledError, cancelledBy } from '../../src/util/cancellation.js';
import { sleep } from '../../src/util/sleep.js';
import { FakeAdapter, node, screen } from '../helpers/fake.js';

const members = Object.keys(ADAPTER_SURFACE) as (keyof DeviceAdapter)[];
const commands = members.filter((m) => ['tree', 'frame', 'acts'].includes(ADAPTER_SURFACE[m]));

describe('stoppable', () => {
  it.each(commands)('%s is refused, as a rejection, once the call is cancelled', async (member) => {
    let sent = false;
    const adapter = stoppable({ [member]: async () => (sent = true) } as unknown as DeviceAdapter);
    const send = adapter[member] as () => Promise<unknown>;
    await expect(cancelledBy(AbortSignal.abort(), () => send())).rejects.toBeInstanceOf(CallCancelledError);
    expect(sent).toBe(false);
  });

  it('a command under way keeps its own pauses', async () => {
    const controller = new AbortController();
    const fake = new FakeAdapter({ home: screen() }, 'home');
    fake.typeText = async (text) => {
      controller.abort();
      await sleep(1);
      fake.typed.push(text);
    };
    await cancelledBy(controller.signal, () => stoppable(fake).typeText('value'));
    expect(fake.typed).toEqual(['value']);
  });

  it('a read whose answer the adapter memoizes is not failed by the call that asked first', async () => {
    const fake = new FakeAdapter({ home: screen() }, 'home');
    fake.viewport = async () => {
      await sleep(1);
      return { width: 1, height: 2 };
    };
    await expect(cancelledBy(AbortSignal.abort(), () => stoppable(fake).viewport())).resolves.toEqual({ width: 1, height: 2 });
  });

  it('a synchronous member stays synchronous, a getter is asked each time, private fields are reached', () => {
    class Real {
      #seen = new WeakSet<UiNode>();
      #asked = 0;
      mark = (tree: UiNode): void => void this.#seen.add(tree);
      snapshotEndsRead(tree: UiNode): boolean {
        return this.#seen.has(tree);
      }
      get keyboardAdvice(): string {
        return `asked ${++this.#asked}`;
      }
    }
    const real = new Real();
    const tree = node({});
    real.mark(tree);
    const adapter = stoppable(real as unknown as DeviceAdapter);
    expect(adapter.snapshotEndsRead?.(tree)).toBe(true);
    expect([adapter.keyboardAdvice, adapter.keyboardAdvice]).toEqual(['asked 1', 'asked 2']);
    expect(adapter.capture).toBeUndefined();
  });
});
