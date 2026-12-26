import type { DeviceAdapter, UiNode } from '../adapters/types.js';
import { monotonicNow } from '../util/clock.js';
import type { FirstSample, HandedLook, HandedRead } from './read-tree.js';

/**
 * Not a cache under `uiTree`: a settle would compare one snapshot with itself and agree.
 * docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md
 */
export class ReadHandOff implements FirstSample {
  private epoch = 0;
  private depth = 0;
  private kept: (HandedRead & { epoch: number }) | undefined;
  private captured: LastCapture | undefined;
  private readonly watched = new WeakSet<object>();

  /**
   * A method `ADAPTER_SURFACE` does not know counts as an action: that costs a hand-off, never hands on a stale read.
   */
  watch<A extends DeviceAdapter>(adapter: A): A {
    if (this.watched.has(adapter)) return adapter;
    const proxy = new Proxy(adapter, {
      get: (target, key) => {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        const fn = value as (...args: unknown[]) => unknown;
        if (key === 'uiTree') return (...args: unknown[]) => this.read(() => fn.apply(target, args) as Promise<UiNode>);
        const kind = ADAPTER_SURFACE[key as keyof DeviceAdapter];
        if (kind === 'frame') return (...args: unknown[]) => this.capture(() => fn.apply(target, args) as Promise<unknown>);
        if (kind === 'reads') return fn.bind(target);
        return async (...args: unknown[]) => {
          this.bump();
          try {
            return await fn.apply(target, args);
          } finally {
            this.bump();
          }
        };
      },
    });
    this.watched.add(proxy);
    return proxy;
  }

  static watching(adapter: DeviceAdapter, shared?: ReadHandOff): { handOff: ReadHandOff; adapter: DeviceAdapter } {
    const handOff = shared ?? new ReadHandOff();
    return { handOff, adapter: handOff.watch(adapter) };
  }

  async producing<T>(fn: () => Promise<T>): Promise<T> {
    this.depth++;
    try {
      return await fn();
    } finally {
      this.depth--;
    }
  }

  take(): HandedRead | undefined {
    const handed = this.eligible();
    this.kept = undefined;
    return handed;
  }

  /** Leaves the slot as it was. Never for a settle, which must not meet one snapshot twice. */
  readonly forVerdict: FirstSample = { take: () => this.eligible() };

  readonly sharedLook: HandedLook = { first: this.forVerdict, afterHandedMiss: 'read' };

  /** A new object for each capture, so a holder tells its own from a later one. */
  get lastCapture(): LastCapture | undefined {
    return this.captured;
  }

  private eligible(): HandedRead | undefined {
    const kept = this.kept;
    if (kept === undefined || kept.epoch !== this.epoch) return undefined;
    if (monotonicNow() - kept.endedAt > HANDOFF_MAX_AGE_MS) return undefined;
    return { tree: kept.tree, startedAt: kept.startedAt, endedAt: kept.endedAt };
  }

  private bump(): void {
    this.epoch++;
    this.kept = undefined;
    this.captured = undefined;
  }

  private async capture<T>(fn: () => Promise<T>): Promise<T> {
    const { epoch } = this;
    this.captured = undefined;
    const shot = await fn();
    if (epoch === this.epoch) this.captured = { endedAt: monotonicNow() };
    return shot;
  }

  private async read(fn: () => Promise<UiNode>): Promise<UiNode> {
    const epoch = this.epoch;
    const producing = this.depth > 0;
    this.captured = undefined;
    const startedAt = monotonicNow();
    try {
      const tree = await fn();
      // The epoch at the read's START, so an action begun or ended during the read makes it ineligible.
      this.kept = producing ? { tree, startedAt, endedAt: monotonicNow(), epoch } : undefined;
      return tree;
    } catch (e) {
      this.kept = undefined;
      throw e;
    }
  }
}

export interface LastCapture {
  readonly endedAt: number;
}

export const HANDOFF_MAX_AGE_MS = 1_000;

/**
 * `acts`: may change what the device shows, so it drops the kept read. An action classed otherwise hands on a stale
 * tree.
 */
export const ADAPTER_SURFACE: Record<keyof DeviceAdapter, 'tree' | 'frame' | 'reads' | 'acts' | 'fact'> = {
  platform: 'fact',
  install: 'acts',
  launch: 'acts',
  terminate: 'acts',
  openDeepLink: 'acts',
  screenshot: 'frame',
  capture: 'frame',
  uiTree: 'tree',
  viewport: 'reads',
  tap: 'acts',
  longPress: 'acts',
  swipe: 'acts',
  typeText: 'acts',
  clearText: 'acts',
  pressKey: 'acts',
  keyboard: 'reads',
  keyboardAdvice: 'fact',
  dragSpeed: 'fact',
  treeReadSettles: 'fact',
  settleCadenceMs: 'fact',
  snapshotEndsRead: 'reads',
  lastPress: 'reads',
  typingDelivery: 'fact',
  typeable: 'fact',
  fallback: 'fact',
  noteDroppedTail: 'reads',
  focusedWindow: 'reads',
  sideGestureInsets: 'reads',
  logs: 'reads',
  isAppRunning: 'reads',
  dispose: 'acts',
};
