/**
 * Virtual time for a differential run, so a `scroll_until` that strokes and
 * waits, a pixel assert that polls for 12 s, or a guard's settle runs in
 * milliseconds and the same on both sides: `Date.now` — and `performance.now`,
 * which the code's elapsed times are measured on (src/util/clock.ts) — read a
 * clock that only the code under test's own sleeps move.
 *
 * Which timers are the code's: averi has one sleep owner, `util/sleep.ts`
 * (its doc: "One owner so \"waits, not sleeps\" stays a design rule, not a
 * habit"), and every wait goes through it. The other `setTimeout`s in
 * src/ are no waits and stay real: the shutdown budget (mcp/lifecycle.ts) and
 * the idb helper's readiness and deadline timers (adapters/idb-helper.ts). A
 * timer set from that file (read off the stack — the frame right above this
 * function) is virtual: the clock moves by its length and it fires on the
 * next turn. Every other timer — the MCP SDK's request timeout, node's own —
 * stays real, so the transport between the harness and the server is
 * untouched. This is the one place the harness knows a path inside the code
 * it runs; if the sleep owner ever moves, every call's elapsed time reads 0
 * and the run says so (`virtualSleeps` stays 0 — run.ts reports it).
 */

const realSetTimeout = globalThis.setTimeout;
/** The host's monotonic clock as found, before driveBothClocks patches `performance.now`: elapsedNow reads it. */
const realElapsed = performance.now.bind(performance);
const START = Date.UTC(2026, 0, 1);

/** Virtual milliseconds since the run's clock last started (`resetClock`). */
let elapsed = 0;
let sleeps = 0;

/**
 * BOTH CLOCKS DRIVEN BY ONE VIRTUAL TIME, the one installer every replay harness patches them with (this file's
 * `installVirtualClock`, scripts/perf/a41-settle.ts#installReplayClock): `performance.now` — the elapsed clock the
 * code's deadlines and read spans are on (src/util/clock.ts) — reads `virtual()`, the virtual time since the clock's
 * start, and `Date.now` reads `epoch` plus it, so the two never disagree on an elapsed time. The epoch is the
 * harness's: a differential run's is a fixed date (START), a replay's 0, its `Date.now` the trace time itself. Returns
 * what puts both back.
 */
export function driveBothClocks(virtual: () => number, epoch: number): () => void {
  const [realDateNow, realPerformanceNow] = [Date.now, performance.now];
  Date.now = () => epoch + virtual();
  performance.now = () => virtual();
  return () => {
    Date.now = realDateNow;
    performance.now = realPerformanceNow;
  };
}

/**
 * A stack frame in averi's one sleep owner, src/util/sleep.ts — the one frame pattern every script that fakes or times
 * these timers matches, so if the owner moves, this is the one line to change.
 */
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

/** Swap in the virtual clock for the rest of the process. Idempotent. */
export function installVirtualClock(): void {
  if (installed) return;
  installed = true;
  globalThis.setTimeout = fakeSetTimeout as unknown as typeof setTimeout;
  driveBothClocks(() => elapsed, START);
}

/** Back to the same start, before each call, so an elapsed time in a reply is the call's own. */
export function resetClock(): void {
  elapsed = 0;
}

/** How many sleeps of the code under test ran on the virtual clock — a run with none says its clock was never used. */
export function virtualSleeps(): number {
  return sleeps;
}

/**
 * Real elapsed milliseconds, for the run's own timing (a shard's, a call's): the host's monotonic clock as it was before
 * the virtual clock was installed, so neither the virtual time nor a wall clock set under the run moves it. Only the
 * difference of two readings means anything (src/util/clock.ts#monotonicNow).
 */
export const elapsedNow = (): number => realElapsed();
