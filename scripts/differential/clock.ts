/**
 * Only timers set from src/util/sleep.ts are virtual; every other one stays real, the MCP SDK's request timeout among
 * them.
 */

const realSetTimeout = globalThis.setTimeout;
/** Bound before driveBothClocks patches `performance.now`. */
const realElapsed = performance.now.bind(performance);
const START = Date.UTC(2026, 0, 1);

let elapsed = 0;
let sleeps = 0;

export function driveBothClocks(virtual: () => number, epoch: number): () => void {
  const [realDateNow, realPerformanceNow] = [Date.now, performance.now];
  Date.now = () => epoch + virtual();
  performance.now = () => virtual();
  return () => {
    Date.now = realDateNow;
    performance.now = realPerformanceNow;
  };
}

/** If the sleep owner moves, this pattern must follow: every wait would run in real time. */
export const SLEEP_OWNER = /[/\\]src[/\\]util[/\\]sleep\.[jt]s:/;

function fakeSetTimeout(this: unknown, fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) {
  const stack = new Error().stack ?? '';
  // Frame 0 is the message, 1 this function, 2 the caller.
  const caller = stack.split('\n')[2] ?? '';
  if (!SLEEP_OWNER.test(caller)) return realSetTimeout(fn, ms, ...args);
  sleeps++;
  elapsed += Math.max(0, ms ?? 0);
  return realSetTimeout(fn, 0, ...args);
}

let installed = false;

export function installVirtualClock(): void {
  if (installed) return;
  installed = true;
  globalThis.setTimeout = fakeSetTimeout as unknown as typeof setTimeout;
  driveBothClocks(() => elapsed, START);
}

export function resetClock(): void {
  elapsed = 0;
}

export function virtualSleeps(): number {
  return sleeps;
}

export const elapsedNow = (): number => realElapsed();
