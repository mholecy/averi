import type { DeviceScreen } from './types.js';

/** A failed read is dropped, not kept: a memoized rejection would lose the screen size for the life of the server. */
export class ViewportMemo {
  #pending: Promise<DeviceScreen> | undefined;

  constructor(private readonly read: () => Promise<DeviceScreen>) {}

  get(opts?: { fresh?: boolean }): Promise<DeviceScreen> {
    if (this.#pending !== undefined && opts?.fresh !== true) return this.#pending;
    const attempt = this.read();
    this.#pending = attempt;
    attempt.catch(() => {
      if (this.#pending === attempt) this.#pending = undefined;
    });
    return attempt;
  }
}
