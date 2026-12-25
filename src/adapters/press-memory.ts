import { monotonicNow } from '../util/clock.js';
import type { LastPress, Point, UiNode } from './types.js';

/** How old the last tree read may be for a press to count as made on it: a tap's own settle, and what its guard asks after it. */
const PRESSED_ON_MS = 3_000;

/**
 * One adapter's last press (types.ts#DeviceAdapter.lastPress): every way averi presses ends in the adapter's own tap, long
 * press or enter key, so it is remembered there and nowhere above.
 */
export class PressMemory {
  private lastRead: { tree: UiNode; endedAt: number } | undefined;
  private press: LastPress | undefined;

  get last(): LastPress | undefined {
    return this.press;
  }

  /** A tree was read. */
  read(tree: UiNode): void {
    this.lastRead = { tree, endedAt: monotonicNow() };
  }

  /**
   * The device was acted on: a tree read before is no longer what the next press is made on, nor one to tell by that the
   * last press was answered, for the change may be this action's (a swipe that scrolled).
   */
  acted(): void {
    this.lastRead = undefined;
    if (this.press !== undefined) this.press = { ...this.press, on: undefined };
  }

  /** `run` presses, at `at` or a key. Remembered however it ends: a command that failed may have pressed. */
  async pressing<T>(at: Point | undefined, run: () => Promise<T>): Promise<T> {
    const { lastRead } = this;
    const on = lastRead !== undefined && monotonicNow() - lastRead.endedAt <= PRESSED_ON_MS ? lastRead.tree : undefined;
    try {
      return await run();
    } finally {
      this.press = { endedAt: monotonicNow(), ...(at !== undefined && { at }), ...(on !== undefined && { on }) };
    }
  }

  /** The app's process or its data is gone: nothing of the press can still come. */
  forget(): void {
    this.press = undefined;
  }
}
