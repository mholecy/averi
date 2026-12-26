import { monotonicNow } from '../util/clock.js';
import type { LastPress, Point, UiNode } from './types.js';

const PRESSED_ON_MS = 3_000;

export class PressMemory {
  private lastRead: { tree: UiNode; endedAt: number } | undefined;
  private press: LastPress | undefined;

  get last(): LastPress | undefined {
    return this.press;
  }

  read(tree: UiNode): void {
    this.lastRead = { tree, endedAt: monotonicNow() };
  }

  /** The change may be this action's, so an earlier tree no longer tells whether the last press was answered. */
  acted(): void {
    this.lastRead = undefined;
    if (this.press !== undefined) this.press = { ...this.press, on: undefined };
  }

  /** Remembered however it ends: a command that failed may have pressed. */
  async pressing<T>(at: Point | undefined, run: () => Promise<T>): Promise<T> {
    const { lastRead } = this;
    const on = lastRead !== undefined && monotonicNow() - lastRead.endedAt <= PRESSED_ON_MS ? lastRead.tree : undefined;
    try {
      return await run();
    } finally {
      this.press = { endedAt: monotonicNow(), ...(at !== undefined && { at }), ...(on !== undefined && { on }) };
    }
  }

  forget(): void {
    this.press = undefined;
  }
}
