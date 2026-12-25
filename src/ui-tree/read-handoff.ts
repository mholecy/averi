import type { DeviceAdapter, UiNode } from '../adapters/types.js';
import { monotonicNow } from '../util/clock.js';
import type { FirstSample, HandedLook, HandedRead } from './read-tree.js';

/**
 * The hand-off of the last tree read to the next poll that may use it
 * (docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md, performance backlog D3).
 *
 * On Android one `uiautomator dump` costs 2.2–2.5 s, and a flow would read the tree again where nothing has happened
 * since the last read: the ladder's re-detect after a rung that ended in a `wait:` (D0's cold ensure read `yes` at 8.5
 * s and the re-detect read the same screen again at 10.7 s), a `requires:` state checked right after it was ensured, a
 * `wait:` after a `wait:`, an assert after an assert, the first sample of a tap after a `wait:`. This object keeps
 * that last read and gives it to the next poll as its FIRST round — never as anything else. `pollTree` (read-tree.ts)
 * owns what a handed round may decide: only a value ends the poll on it; a miss, an undecided round or a predicate's
 * throw is discarded and the next round reads fresh, without the deadline being checked. So a handed read is a
 * positive verdict or a first sample whose fresh second read must agree (resolveSettled), never a stability proof,
 * never an absence.
 *
 * Deliberately NOT a transparent cache. A cache under `uiTree` would also answer the second read of a settle, and two
 * reads of one snapshot agree by construction: the settle proof would pass on an element still moving. Here the
 * consumer asks for the hand-off by name (`PollOptions.first`, `SettleOptions.first`), once a poll, and every other
 * read is a device read.
 *
 * What makes a read eligible, all three:
 * - It was taken inside `producing` — the steps whose reads are a look at a screen nothing has touched since: a
 *   `wait:`, an assert, the ladder's detect and its final wait, an optional tap's presence probe, a `branch:`'s arm
 *   poll. A read anywhere else (a tap's settle, a fill's read-back, a scroll's rounds) is handed to nobody, and it
 *   drops what was kept: the kept read is the LAST read or nothing. One exception, for a settle alone: the step that
 *   took the read offers it once it has succeeded (`offerToSettle`: a flow's fill and scroll_until).
 * - No action since it STARTED: `watch` wraps the adapter, and every method `ADAPTER_SURFACE` calls neither a read nor
 *   a capture (`frame`) bumps an epoch before and after it runs. A read that started before an action and ended after
 *   it carries the older epoch and is never handed on.
 * - At most `HANDOFF_MAX_AGE_MS` since it ENDED, when taken — elapsed time on util/clock.ts#monotonicNow, the clock
 *   `pollTree` times the handed read's span on, so a wall clock set back makes no stale read look fresh.
 * Three takes:
 * - `forSettle`: a settle's first sample, handed on once. It empties the slot whatever it returns, so a second poll —
 *   the keyboard guard's re-look inside the same tap — reads fresh. The only take an offered read answers.
 * - `take`: a verdict's, once, emptying the slot the same way: in a flow with a wipe still ahead, the read for the
 *   ladder's re-detect and for an element assert, which then share none (flow/engine.ts#FlowEngine.handed says why).
 * - `forVerdict`, for a poll that only a `yes` on the read may end: it leaves the slot as it was, so several verdicts,
 *   and the settle after them, may rest on one read (see there).
 *
 * A frame is handed on beside it, by verify/frame-handoff.ts#FrameHandOff, which asks `lastCapture` here whether
 * anything has read or touched the screen since.
 *
 * Scope: one per engine run (flow/engine.ts) and one per Verifier — the `verify` tool's leg shares one between its
 * engine run and its asserts (run/verify.ts), the engine's in-flow asserts share the engine's. Never module-level,
 * never across tool calls: the agent acts between two calls, and nothing here would see it.
 */
export class ReadHandOff implements FirstSample {
  private epoch = 0;
  private depth = 0;
  /** The last read. `serves`: any take, a settle's alone, or none — nobody has offered it. */
  private kept: (HandedRead & { epoch: number; serves: 'any' | 'settle' | 'none' }) | undefined;
  private captured: LastCapture | undefined;
  /** The proxies this hand-off made, so `watch` of one of them returns it as is. */
  private readonly watched = new WeakSet<object>();

  /**
   * `adapter`, with every read reported to this hand-off and every action invalidating it. A Proxy, so an absent
   * optional member (`focusedWindow`, `keyboard`) stays absent and a fake's later reassignment of a method is seen.
   * Methods are bound to the adapter itself, so an adapter's private state is untouched by the wrapping. A method
   * the surface does not know (a test fake's helper) counts as an action: an unknown call costs a hand-off, never
   * a stale one.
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

  /**
   * The pair a consumer holds — a hand-off and the adapter as it watches it — from the caller's hand-off when it
   * shares one, else a new one. The one spelling for the flow engine and the Verifier, so neither can keep the
   * hand-off and forget to watch the adapter it acts through.
   */
  static watching(adapter: DeviceAdapter, shared?: ReadHandOff): { handOff: ReadHandOff; adapter: DeviceAdapter } {
    const handOff = shared ?? new ReadHandOff();
    return { handOff, adapter: handOff.watch(adapter) };
  }

  /** Run `fn` with its successful reads kept for the next take, a verdict's included (nesting is fine). */
  async producing<T>(fn: () => Promise<T>): Promise<T> {
    this.depth++;
    try {
      return await fn();
    } finally {
      this.depth--;
    }
  }

  /**
   * Offer the last read to the next settle, and to nothing else (ADR 0030, amendment A249): for a step that acts and
   * has succeeded on that read. The app may change by itself right after — revert the value a fill proved, run on
   * after a scroll — so no verdict may rest on it; a settle's fresh second read has to agree with it. A read an action
   * followed is gone already, and a producer's keeps serving any take.
   */
  offerToSettle(): void {
    if (this.kept?.serves === 'none') this.kept.serves = 'settle';
  }

  /** A verdict's take: the kept read, when it is still eligible — and the slot emptied either way, so handed on once. */
  take(): HandedRead | undefined {
    return this.emptied(this.eligible('verdict'));
  }

  /** A settle's take, once like `take`: a read offered to a settle (`offerToSettle`) answers it too. */
  readonly forSettle: FirstSample = { take: () => this.emptied(this.eligible('settle')) };

  private emptied(handed: HandedRead | undefined): HandedRead | undefined {
    this.kept = undefined;
    return handed;
  }

  /**
   * The take of a poll that asks for a verdict (ADR 0030, amendments A84 and A247): the kept read under `take`'s
   * checks, the slot left as it was. For a poll only a `yes` may end on the handed read: the optional tap's presence
   * probe (flow/engine.ts#FlowEngine.probedTap), the ladder's detect and a `wait:` (engine.ts#FlowEngine.handed), the
   * element assert (verify/assert.ts#Verifier.assert). Such a pass reads and sends nothing, so the read is still the
   * last read for the next verdict, or for the settle whose `forSettle` empties the slot. Any read or action in between
   * empties or replaces it, and the age runs from the read's end whoever took it: no pass extends it. Never for a
   * settle, which must not meet one snapshot twice. With a wipe still ahead in a flow only the optional probe takes so:
   * the re-detect and the element assert use `take`, the entry detect and a `wait:` take nothing.
   */
  readonly forVerdict: FirstSample = { take: () => this.eligible('verdict') };

  /**
   * How a verdict shares the kept read, for the flow engine and the Verifier alike: it leaves the read for the next
   * (`forVerdict`), and a miss on it is followed by the fresh read at once.
   */
  readonly sharedLook: HandedLook = { first: this.forVerdict, afterHandedMiss: 'read' };

  /**
   * The last capture, while no tree read, action or other capture has begun since: what a settled frame is handed on by
   * (verify/frame-handoff.ts). A new object for each capture, so a holder tells its own from a later one.
   */
  get lastCapture(): LastCapture | undefined {
    return this.captured;
  }

  /**
   * The kept read when it may serve `taker`, no action began or ended since it started and it ended at most
   * HANDOFF_MAX_AGE_MS ago.
   */
  private eligible(taker: 'verdict' | 'settle'): HandedRead | undefined {
    const kept = this.kept;
    if (kept === undefined || kept.epoch !== this.epoch) return undefined;
    if (kept.serves !== 'any' && kept.serves !== taker) return undefined;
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
      // The epoch is the one at the read's START: every take refuses it if any action began or ended since.
      this.kept = { tree, startedAt, endedAt: monotonicNow(), epoch, serves: producing ? 'any' : 'none' };
      return tree;
    } catch (e) {
      this.kept = undefined;
      throw e;
    }
  }
}

/** A capture as the hand-off saw it: when it ended, on util/clock.ts#monotonicNow. */
export interface LastCapture {
  readonly endedAt: number;
}

/**
 * How long after a read ENDED it may still be handed on: 1 s. The bound is on staleness the hand-off adds over the
 * fresh read it replaces. Within one run the consumer follows its producer within milliseconds (a log line, a step
 * dispatch), so the bound only bites when something slow and silent ran between them; a second is under half an
 * Android dump, the read it saves. A `uiautomator dump` snapshots after its ~1 s idle wait inside a ~2.3 s call, so a
 * handed Android tree shows the screen ≤ ~2.3 s before it is taken; the fresh read would have shown it ~1 s after.
 */
export const HANDOFF_MAX_AGE_MS = 1_000;

/**
 * Every member of DeviceAdapter, classified — an EXHAUSTIVE record, so a member added to the interface fails to
 * compile here until someone says whether it reads or acts:
 * - `tree`: `uiTree`, the read that is kept.
 * - `frame`: a capture. The kept read stands across it, and it is the last capture (`ReadHandOff.lastCapture`).
 * - `reads`: asks the device without changing what it shows — the screen size, the window manager's word,
 *   the keyboard oracle, the process table, the log. The kept read stands across them.
 * - `acts`: may change what the device shows (or tears the adapter down). Each call invalidates the kept read.
 * - `fact`: a value of the adapter, never called — no device call, so the kept read stands across it. Most are
 *   constants. A few change once, at the adapter's first tree read, and are read as they stand when used: under iOS
 *   `treeSource: auto` (A41a) `typeable`, `settleCadenceMs` and `fallback` follow the source that read
 *   chose. Reading one asks the device nothing either way, which is all this record classifies.
 * `noteDroppedTail` is classed `reads`: it asks nothing of the device and changes nothing it shows (it tells the
 * adapter how to type from then on), so the kept read stands across it.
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
