import { closeSync, openSync } from 'node:fs';
import { ExecError, type ExecFn } from './exec.js';
import { rebootSimulatorAdvice } from './simulator-reboot.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { formatSeconds } from '../util/duration.js';
import { errorHeadline } from '../util/error-message.js';

/**
 * WebDriverAgent's runner on one port: the claim on the port, the spawn of `xcodebuild test-without-building`, the wait
 * until it answers, a look at the port, the drain and the stop (ADR 0046, its A90, A154 and A173 amendments). Internal
 * to wda.ts#WdaServer, which keeps the build, the routes, the session and the one-restart policy.
 *
 * Its state is one value (RunnerState), moved by one private `move`; the claim on the port is read from it, never
 * stored. Every listener of a spawn writes that spawn's own record (Spawn) and moves the state only while the state
 * still holds that spawn, so an old spawn's late event moves nothing.
 */

const WDA_BUNDLE_ID = 'com.facebook.WebDriverAgentRunner';
/** One /status look's budget: the claim's, the ready poll's and wda.ts#WdaServer.source's probes. */
export const STATUS_PROBE_TIMEOUT_MS = 1_000;
/**
 * A drain's phases (WdaRunner.drain) must ADD UP to less than mcp/lifecycle.ts's
 * SHUTDOWN_BUDGET_MS (1 500), since shutdown() awaits one, or the budget cuts
 * off the one step that frees the port: wait ≤ 600, plus one straggling probe
 * that may START just before the deadline (≤ 150), + lsof ≤ 300 + the kills +
 * the wait for the killed listener's socket to close ≤ 300 (DRAIN_FREED_MS:
 * each look's budget is cut to what is left of it) ≈ 1 350 < 1 500. The first
 * three measured 694–833 ms against real sockets; a 1 000 + 2 000 sizing
 * measured 1 030–1 134 ms, over budget. Every other drain (the restart's, a
 * failed start's, a quit xcodebuild's) is bounded the same way.
 */
const DRAIN_GONE_MS = 600;
const DRAIN_POLL_MS = 100;
const DRAIN_PROBE_MS = 150;
const DRAIN_LSOF_MS = 300;
/**
 * A SIGKILL is asynchronous: the socket closes with the process's teardown. How long a drain waits for it after the
 * kill.
 */
const DRAIN_FREED_MS = 300;
/** The looks after the kill come this often, so a socket that closes late in DRAIN_FREED_MS is still seen closed. */
const DRAIN_FREED_POLL_MS = 25;

export const FIRST_BUILD_NOTE =
  'Note: the first WDA build per Xcode version takes minutes (cached in DerivedData afterwards).';

/**
 * Structural subset of global fetch — injectable for tests. The runner's looks are GETs passing `signal` alone; the
 * rest is for wda.ts#WdaServer, which shares the type for its routes' POSTs.
 */
export type FetchFn = (
  url: string,
  init?: { signal?: AbortSignal; method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Structural subset of node's ChildProcess — injectable for tests. */
export interface WdaChild {
  pid?: number | undefined;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'exit', listener: () => void): unknown;
  once(event: 'error', listener: (err: Error) => void): unknown;
  unref(): void;
}

export type SpawnFn = (
  cmd: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; detached: boolean; stdio: ['ignore', number, number] },
) => WdaChild;

/**
 * Whether a request that threw was REFUSED: nothing listens, so no connection was made and nothing was sent. undici
 * wraps the socket error (`TypeError: fetch failed` with cause.code); the message fallback covers fetch
 * implementations and fakes that do not.
 */
export function refusedConnection(err: unknown): boolean {
  const code = (err as { cause?: { code?: string } } | null | undefined)?.cause?.code ?? (err instanceof Error ? err.message : '');
  return /ECONNREFUSED/.test(code);
}

/**
 * One look at the port's /status (WdaRunner.look): `refused` — nothing listens; `wda` — a WebDriverAgent answered;
 * `stranger` — something else answered (`what`: its bundle id or HTTP status); `held` — a listener that did not answer
 * in time, or whose answer was cut short (the connection went, or the budget ran out mid-body).
 */
export type PortLook = { kind: 'refused' } | { kind: 'wda' } | { kind: 'held' } | { kind: 'stranger'; what: string };

/**
 * What the runner holds on its port, and so whether a drain may kill what listens there: `spawned` — a start of ours
 * spawned xcodebuild onto it while it refused connections (claimFree), so a listener there is ours or its remains;
 * `stayed` — our last drain ended with the port still held (the runner did not go after its SIGKILL, or lsof could not
 * list it), which a refusal then names as ours; `none` — nothing of ours, or a stranger answers there now. Read from
 * the state (WdaRunner.claim), never stored.
 */
export type PortClaim = 'none' | 'spawned' | 'stayed';

/**
 * One spawn of xcodebuild and how it ended: `killed` by us (SIGTERM to it and its group), `quit` on its own, or an
 * `error` event (ENOENT and friends: it never started). Only its own listeners and the kill write it.
 */
export interface Spawn {
  readonly child: WdaChild;
  readonly ended: undefined | 'killed' | 'quit' | { readonly error: Error };
}

type SpawnRecord = { -readonly [K in keyof Spawn]: Spawn[K] };

/**
 * The runner's one state:
 * - `none`: nothing of ours; the port unclaimed.
 * - `spawned`: our xcodebuild runs; its WebDriverAgent has not answered /status yet.
 * - `up`: it answered, under start number `gen` (upGeneration).
 * - `exited`: our xcodebuild was killed while the port was ours — by stop, by a new spawn, or by the process 'exit'
 *   hook — or (defensively) an 'error' event came while it was up: a drain is owed.
 * - `draining`: a drain in flight (`from`: the spawn it drains for, when it began at that spawn's end).
 * - `drained`: a drain ended with the port refused, or unkilled because a stranger answered there.
 * - `stayed`: a drain ended with the port still held after its SIGKILL.
 *
 * A stranger answering on the port while our xcodebuild runs kills it and moves to `none` (disown), as does an answer
 * that does not carry our start's session: no state holds an xcodebuild of ours beside another's server.
 */
export type RunnerState =
  | { readonly kind: 'none' }
  | { readonly kind: 'spawned'; readonly spawn: Spawn }
  | { readonly kind: 'up'; readonly spawn: Spawn; readonly gen: number }
  | { readonly kind: 'exited' }
  | { readonly kind: 'draining'; readonly drain: Promise<void>; readonly from: Spawn | undefined }
  | { readonly kind: 'drained' }
  | { readonly kind: 'stayed' };

export interface WdaRunnerOptions {
  udid: string;
  port: number;
  /** xcodebuild's output lands here; every failure names it. */
  logPath: string;
  exec: ExecFn;
  fetchFn: FetchFn;
  spawnFn: SpawnFn;
  /** A drain's last resort, SIGKILL to what listens on the port — production is process.kill. */
  killProcess: (pid: number, signal: NodeJS.Signals) => void;
  readyTimeoutMs: number;
  pollIntervalMs: number;
}

/** The spawn a state holds alive: spawned or up. */
function heldSpawn(state: RunnerState): Spawn | undefined {
  return state.kind === 'spawned' || state.kind === 'up' ? state.spawn : undefined;
}

export class WdaRunner {
  private current: RunnerState = { kind: 'none' };
  /** Counts the starts that came up: upGeneration's number. */
  private starts = 0;
  private exitHook: (() => void) | undefined;

  constructor(private readonly opts: WdaRunnerOptions) {}

  get state(): RunnerState {
    return this.current;
  }

  /** PortClaim, read from the state. */
  claim(): PortClaim {
    switch (this.current.kind) {
      case 'spawned':
      case 'up':
      case 'exited':
        return 'spawned';
      case 'stayed':
        return 'stayed';
      default:
        return 'none';
    }
  }

  /**
   * Which start of ours is up now, without asking it — or undefined when none is: a start reached /status and its
   * xcodebuild has neither ended nor been stopped since, nor been killed by a disown (a stranger's look, an answer
   * without our session). A runner that died inside the simulator while xcodebuild lives on still reads as up: the
   * next source() restarts it.
   */
  upGeneration(): number | undefined {
    const s = this.current;
    return s.kind === 'up' ? s.gen : undefined;
  }

  /**
   * GET /status once under `timeoutMs`, classified (PortLook). Only a REFUSED connection is `refused`: a timeout, a
   * reset or an unclassifiable error is a listener still there (`held`), and so is a 200 whose body was cut short
   * (undici's TypeError "terminated", the signal's AbortError or TimeoutError) — our runner's answer, perhaps. A
   * complete body that is not JSON (a SyntaxError: a dev server's page) is a `stranger`, as is any answer that is not
   * a 2xx naming WDA's bundle id. A stranger answering disowns the port here, whoever looked: it is a stranger's now,
   * no drain may kill it, and our xcodebuild on it is killed (disown).
   */
  async look(timeoutMs: number): Promise<PortLook> {
    const look = await this.classify(timeoutMs);
    if (look.kind === 'stranger') this.disown();
    return look;
  }

  private async classify(timeoutMs: number): Promise<PortLook> {
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.opts.fetchFn(`http://127.0.0.1:${this.opts.port}/status`, { signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      return { kind: refusedConnection(err) ? 'refused' : 'held' };
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch (err) {
      if (res.ok && !(err instanceof SyntaxError)) return { kind: 'held' };
      body = undefined;
    }
    const bundle = (body as { value?: { build?: { productBundleIdentifier?: unknown } } } | undefined)
      ?.value?.build?.productBundleIdentifier;
    if (res.ok && bundle === WDA_BUNDLE_ID) return { kind: 'wda' };
    return { kind: 'stranger', what: res.ok ? `productBundleIdentifier=${JSON.stringify(bundle ?? null)}` : `HTTP ${res.status}` };
  }

  /**
   * Resolves only when the port REFUSES the connection: the one port a start spawns onto, so a `spawned` claim means a
   * port that was free. One look:
   * - It never drains: /status names no process, so our leftover and another averi process's WDA on the same
   *   per-process port look alike here. When our own xcodebuild quit, its exit drained its port.
   * - A WebDriverAgent answers: not ours (notOursError). Something else answers: a stranger (strangerError), and the
   *   look disowned the port.
   * - A listener holds it without answering in time: refused — as ours when our last drain left it held (the claim
   *   `stayed`), else as a stranger: another averi process's WDA busy on its main queue, one left behind, or another
   *   server. A spawn onto it could not bind, and the failure's drain would then kill that listener.
   */
  async claimFree(): Promise<void> {
    const { port, udid, logPath } = this.opts;
    const look = await this.look(STATUS_PROBE_TIMEOUT_MS);
    switch (look.kind) {
      case 'refused':
        return;
      case 'stranger':
        throw this.strangerError(look.what);
      case 'wda':
      case 'held':
        if (this.claim() === 'stayed') {
          throw new Error(
            `Port ${port} is still held by this session's WebDriverAgent (udid ${udid}): averi stopped it and ` +
              `sent SIGKILL to what listens on the port, but the port did not free (the runner did not go, or lsof could ` +
              `not list it), so nothing was started onto it. Recover: \`pkill -f WebDriverAgentRunner\` or ` +
              `${rebootSimulatorAdvice(udid)}; xcodebuild log: ${logPath}`,
          );
        }
        if (look.kind === 'wda') throw this.notOursError();
        throw new Error(
          `Port ${port} is held by a listener that does not answer /status (udid ${udid}): a WebDriverAgent ` +
            `still busy (another averi session's, or one left behind) or another server. averi starts WebDriverAgent ` +
            `only on a free port. Recover: close the other averi session, or \`pkill -f WebDriverAgentRunner\`, or ` +
            `free the port.`,
        );
    }
  }

  /**
   * claimFree, then `checkpoint` (it throws when the start was stopped), then the spawn — nothing async between the
   * last two. Any spawn of ours still held is released first (killed; its port owed a drain):
   * one xcodebuild per runner, never one left running beside a new one.
   */
  async spawnOntoFreePort(xctestrun: string, developerEnv: Record<string, string> | undefined, checkpoint: () => void): Promise<Spawn> {
    await this.claimFree();
    checkpoint();
    return this.spawn(xctestrun, developerEnv);
  }

  private spawn(xctestrun: string, developerEnv: Record<string, string> | undefined): Spawn {
    // Killed and moved before anything here can throw (the log's open, the spawn): a failed spawn never leaves the
    // state holding a killed xcodebuild as up.
    this.release();
    const { port, udid, logPath } = this.opts;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...developerEnv,
      // xcodebuild forwards TEST_RUNNER_* to the test runner (measured 2026-08-12).
      TEST_RUNNER_USE_PORT: String(port),
    };
    // exec.ts is execFile-with-kill-timeout — wrong for a long-running server,
    // hence raw spawn. detached: xcodebuild leads its own process group, which
    // the kill signals as a whole — that reaches xcodebuild and any helper it
    // keeps in its group, NOT the WebDriverAgentRunner in the simulator (a
    // launchd_sim child, its own group; measured 2026-09-18): the runner ends
    // through xcodebuild's test-session teardown, and the drain verifies that.
    const fd = openSync(logPath, 'w');
    let child: WdaChild;
    try {
      child = this.opts.spawnFn(
        'xcodebuild',
        ['test-without-building', '-xctestrun', xctestrun, '-destination', `id=${udid}`],
        { env, detached: true, stdio: ['ignore', fd, fd] },
      );
    } finally {
      closeSync(fd); // the child holds its own dup
    }
    const spawn: SpawnRecord = { child, ended: undefined };
    this.move({ kind: 'spawned', spawn });
    child.once('exit', () => this.quit(spawn));
    // ENOENT and friends arrive as an 'error' EVENT, not a spawn throw — with
    // no listener that is an uncaught exception that takes the MCP server
    // down, and 'exit' never fires for a failed spawn.
    child.once('error', (err) => this.failed(spawn, err));
    // unref keeps the MCP server free to exit. Two hooks cover the child:
    // mcp/lifecycle.ts disposes the registry on stdin EOF or SIGTERM/SIGINT/SIGHUP
    // (one shutdown; Node runs no 'exit' hook for a signal) and its process.exit then fires THIS
    // 'exit' hook as the backstop for anything dispose did not reach. Only a
    // SIGKILL runs neither; the claim's refusal is what the next session
    // meets then (docs/bugs/2026-09-18-wda-orphan-after-server-restart.md).
    child.unref();
    if (!this.exitHook) {
      this.exitHook = () => this.release();
      process.once('exit', this.exitHook);
    }
    return spawn;
  }

  /** The spawn's own 'exit'. Killed by us, or no longer the state's: it moves nothing (stop's callers drain; a stranger's look drains nothing). */
  private quit(spawn: SpawnRecord): void {
    if (spawn.ended === undefined) spawn.ended = 'quit';
    const s = this.current;
    if (heldSpawn(s) !== spawn) return;
    // xcodebuild quit on its own; its runner may stay on the port, answering or wedged. Drain now, while the port is
    // almost surely ours: /status names no process, so a later read could not tell our leftover from another averi
    // process's WebDriverAgent (claimFree never drains). The drain begins in this tick, so a start or read meanwhile
    // waits for it (whenDrained). Nothing awaits this drain, so a rejection would be unhandled and end the MCP server:
    // swallow it.
    void this.drain().catch(() => undefined);
  }

  /**
   * The spawn's own 'error': it never started, so nothing of ours bound the port. The `up` arm is defensive and
   * unreached: an 'error' on a live child follows only our own kill, whose caller has moved the state already.
   */
  private failed(spawn: SpawnRecord, error: Error): void {
    if (spawn.ended === undefined) spawn.ended = { error };
    const s = this.current;
    if (heldSpawn(s) !== spawn) return;
    this.move(s.kind === 'up' ? { kind: 'exited' } : { kind: 'none' });
  }

  /**
   * Polls /status until a WebDriverAgent answers (→ up, under a new start number), or fails: `checkpoint` throws (the
   * start was stopped), the spawn ended, or was killed while it waited (a stop, or a stranger's look elsewhere:
   * disown), a stranger answers, or the ready timeout. NO failure may leak the spawn: while the state still holds it,
   * it is killed and its port drained now, while the port is almost surely ours, not at a shutdown much later, when
   * another process's WDA may have bound it — a stranger's port is not drained. A spawn whose exit began the drain
   * waits for that drain; one stopped, replaced or killed at a stranger's look drains nothing here (stop's callers
   * drain).
   */
  async awaitReady(spawn: Spawn, checkpoint: () => void): Promise<void> {
    const { port, logPath, readyTimeoutMs, pollIntervalMs } = this.opts;
    try {
      const deadline = monotonicNow() + readyTimeoutMs;
      while (monotonicNow() < deadline) {
        checkpoint();
        const ended = spawn.ended;
        if (ended === 'killed') {
          throw new Error(
            `WDA's start on port ${port} was given up before it answered /status: its xcodebuild was killed (a server ` +
              `that is not WebDriverAgent answered on the port, or the start was stopped or ` +
              `replaced) — xcodebuild log: ${logPath}`,
          );
        }
        if (ended === 'quit' || typeof ended === 'object') {
          throw new Error(
            typeof ended === 'object'
              ? `xcodebuild test-without-building failed to start: ${ended.error.message} — ` +
                `xcodebuild log: ${logPath}`
              : `xcodebuild test-without-building exited before WDA answered /status — ` +
                `xcodebuild log: ${logPath}. ${FIRST_BUILD_NOTE}`,
          );
        }
        const look = await this.look(STATUS_PROBE_TIMEOUT_MS);
        if (look.kind === 'wda' && this.ready(spawn)) return;
        // A WebDriverAgent that answers for a spawn no longer the state's is not up: after the sleep, the checkpoint or
        // the killed spawn says why.
        if (look.kind === 'stranger') throw this.strangerError(look.what); // the look killed it: never drained
        await sleep(pollIntervalMs);
      }
      throw new Error(
        `WDA did not answer /status on port ${port} within ${formatSeconds(readyTimeoutMs)} ` +
          `— xcodebuild log: ${logPath}. First install on a fresh simulator is slow. ${FIRST_BUILD_NOTE}`,
      );
    } catch (err) {
      const s = this.current;
      if (heldSpawn(s) === spawn) {
        await this.drain();
      } else if (s.kind === 'draining' && s.from === spawn) {
        await s.drain;
      }
      throw err;
    }
  }

  /**
   * The spawn up under a new start number, while the state still holds it; whether it did. A spawn no longer held
   * (stopped, replaced or disowned during its ready look) takes no number.
   */
  private ready(spawn: Spawn): boolean {
    if (heldSpawn(this.current) !== spawn) return false;
    this.move({ kind: 'up', spawn, gen: ++this.starts });
    return true;
  }

  /**
   * Sync: SIGTERM xcodebuild and its group (only while it is alive) and unhook the process 'exit' backstop, without
   * waiting; a drain stays owed (`exited`) when the port was ours. A new start may follow.
   */
  stop(): void {
    if (this.exitHook) {
      process.removeListener('exit', this.exitHook);
      this.exitHook = undefined;
    }
    this.release();
  }

  /** Kills the spawn the state holds: its port is owed a drain (`exited`). */
  private release(): void {
    const held = heldSpawn(this.current);
    if (!held) return;
    this.kill(held);
    this.move({ kind: 'exited' });
  }

  /**
   * WAIT until the port is genuinely free, and if xcodebuild's own teardown did not take the runner with it within the
   * budget, SIGKILL whatever still LISTENS on our port. Needed because the group kill reaches only xcodebuild: the
   * WebDriverAgentRunner is a child of launchd_sim inside the simulator, in its own process group (measured
   * 2026-09-18), so "signal sent" and "port free" are two different facts, and the next start cares only about the
   * second. wda.ts#WdaServer.shutdown, source()'s one restart, a failed start (awaitReady) and our xcodebuild's own
   * exit drain; one drain at a time: a second call joins the one in flight. After the kill it looks every
   * DRAIN_FREED_POLL_MS, up to DRAIN_FREED_MS, for the port to refuse; a port still held then ends it `stayed`.
   *
   * "Free" means the connection is REFUSED. Whatever is not PROVABLY refused is a listener still there: a probe that
   * times out or resets is a listener that is wedged, not gone — the state a shutdown mid-/source most often meets —
   * so it keeps waiting and then escalates; read as quiet, the wait would return in 1 ms and leave the runner up.
   *
   * Killing by port rests on the claim: this drains solely a port claimed `spawned` (a spawn still held is killed
   * first), which a start spawns onto only while it refuses connections (claimFree); a stranger answering since
   * disowns it (look), and a start that failed drains at once (awaitReady), as does an xcodebuild that quits on its
   * own, and something that is not WebDriverAgent answering ends the drain unkilled. /status names no process, though,
   * so a WebDriverAgent answering is killed as ours: the listener is ours or its remains, except in two windows,
   * accepted: another process's WDA binds the port between our refused check and our runner's bind (our start then
   * times out and its drain kills it), or our runner dies while up and another process's WDA binds the port before
   * this drain. The per-UDID port is NOT the reason: wda.ts#wdaPortFor allocates per PROCESS, so the same port can
   * mean another simulator in another process.
   */
  drain(): Promise<void> {
    const s = this.current;
    if (s.kind === 'draining') return s.drain;
    if (s.kind !== 'spawned' && s.kind !== 'up' && s.kind !== 'exited') return Promise.resolve();
    const from = s.kind === 'exited' ? undefined : s.spawn;
    if (from) this.kill(from);
    let settle!: { resolve: () => void; reject: (err: unknown) => void };
    const drain = new Promise<void>((resolve, reject) => { settle = { resolve, reject }; });
    this.move({ kind: 'draining', drain, from });
    const ends = (next: RunnerState): void => {
      const now = this.current;
      if (now.kind === 'draining' && now.drain === drain) this.move(next);
    };
    void this.drainLoop().then(
      (outcome) => { ends({ kind: outcome }); settle.resolve(); },
      (err: unknown) => { ends({ kind: 'drained' }); settle.reject(err); },
    );
    return drain;
  }

  /** The drain in flight, or a resolved promise: what a start waits on before its claim. It never starts one. */
  whenDrained(): Promise<void> {
    const s = this.current;
    return s.kind === 'draining' ? s.drain : Promise.resolve();
  }

  private async drainLoop(): Promise<'drained' | 'stayed'> {
    // Done when the port refuses — or when something that is not WebDriverAgent answers there: not our runner, so
    // never killed (the look disowned it). A WebDriverAgent answering, or a listener that does not, is waited out and
    // killed.
    const done = async (budgetMs: number): Promise<boolean> => {
      const look = await this.look(budgetMs);
      return look.kind === 'refused' || look.kind === 'stranger';
    };
    const deadline = monotonicNow() + DRAIN_GONE_MS;
    while (monotonicNow() < deadline) {
      if (await done(DRAIN_PROBE_MS)) return 'drained';
      if (monotonicNow() + DRAIN_POLL_MS >= deadline) break; // no sleep we would not use
      await sleep(DRAIN_POLL_MS);
    }
    await this.killListener();
    const freedBy = monotonicNow() + DRAIN_FREED_MS;
    for (;;) {
      // The elapsed clock leaves the time left in fractions of a millisecond; a probe's budget is whole ones
      // (AbortSignal.timeout refuses any other, and the look would read that refusal as a listener held).
      if (await done(Math.max(1, Math.min(DRAIN_PROBE_MS, Math.ceil(freedBy - monotonicNow()))))) return 'drained';
      const left = freedBy - monotonicNow();
      if (left <= 0) break;
      await sleep(Math.min(DRAIN_FREED_POLL_MS, left));
    }
    return 'stayed';
  }

  /**
   * What answers on our port is not our runner: a server that is not WebDriverAgent (look), or an answer that does not
   * carry the session our start opened (wda.ts#WdaServer.ownAnswer, ADR 0046's A191 amendment). It is another's now,
   * and no drain may kill it. An xcodebuild of ours on it (spawned or up) is killed here (ADR 0046's A173 amendment):
   * nothing reads as up from then on, so no route is sent there (a request already sent is not called back: ADR 0046's
   * A179 amendment), and the next start's claim refuses the port. Not drained: what listens there is another's; the
   * killed xcodebuild's late exit finds a state that no longer holds it and drains nothing.
   */
  disown(): void {
    const s = this.current;
    switch (s.kind) {
      case 'spawned':
      case 'up':
        this.kill(s.spawn);
        this.move({ kind: 'none' });
        return;
      case 'exited':
      case 'stayed':
        this.move({ kind: 'none' });
        return;
      default:
      // none and drained claim nothing; a drain in flight ends unkilled (drained).
    }
  }

  /**
   * Last resort: SIGKILL every process that LISTENS on our port. `-sTCP:LISTEN`
   * is load-bearing — a bare `lsof -t -i tcp:<port>` also lists the CLIENT end,
   * which after the drain's probes is this very process: the first cut SIGKILLed
   * averi itself, before the runner (measured with the real lsof). `-n -P`
   * skip host/port name lookups, the usual reason lsof takes seconds. Our own
   * pid is filtered as a second belt.
   */
  private async killListener(): Promise<void> {
    const { port } = this.opts;
    let pids: number[];
    try {
      // `-i` must be immediately followed by its address: with other flags in
      // between, `tcp:<port>` becomes a FILE name and lsof exits 1 (measured).
      const { stdout } = await this.opts.exec('lsof', ['-t', '-n', '-P', '-sTCP:LISTEN', '-i', `tcp:${port}`], {
        timeoutMs: DRAIN_LSOF_MS,
      });
      pids = stdout
        .toString('utf8')
        .split('\n')
        .map((l) => Number(l.trim()))
        .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
    } catch (e) {
      // lsof exits 1 when nothing listens — nothing to kill. Anything else
      // (no lsof, a timeout) means we could NOT clear the port: say so, since
      // the next session will meet the refusal and needs to know why.
      if (!(e instanceof ExecError && e.exitCode === 1 && !e.timedOut)) {
        console.error(`averi: could not list the listener on port ${port} (${errorHeadline(e)}) — a WebDriverAgent may be left behind; \`pkill -f WebDriverAgentRunner\` before the next iOS call`);
      }
      return;
    }
    for (const pid of pids) {
      try {
        this.opts.killProcess(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }

  /** SIGTERM to xcodebuild and its group, only while it is alive; the spawn is then `killed`. */
  private kill(spawn: Spawn): void {
    if (spawn.ended !== undefined) return;
    (spawn as SpawnRecord).ended = 'killed';
    // Both kills only while the child is known alive: once it is reaped its
    // PID is free for reuse, and -pid would then signal a stranger's group.
    try {
      spawn.child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    // detached made xcodebuild a group leader — this reaches its group
    // (xcodebuild itself; helpers it keeps there), not the runner in the
    // simulator — see spawn and drain.
    if (spawn.child.pid !== undefined) {
      try {
        process.kill(-spawn.child.pid, 'SIGTERM');
      } catch {
        /* group already gone */
      }
    }
  }

  /** Every state change goes through here. */
  private move(next: RunnerState): void {
    this.current = next;
  }

  /**
   * A genuine WDA answering, and not OURS: a start of ours that is up never gets to ask (wda.ts#WdaServer.ensureRunning
   * returns at once). /status carries no UDID, so the bundle-id check in the look can never be an IDENTITY check:
   * every real WDA passes it, including one serving a different simulator. Adopting it could deliver another device's
   * tree.
   */
  private notOursError(): Error {
    const { port, udid } = this.opts;
    return new Error(
      `A WebDriverAgent answers /status on port ${port}, but this session did not start it ` +
        `(udid ${udid}). /status carries no UDID, so it cannot be verified as serving THIS ` +
        `simulator — adopting it could silently deliver another device's UI tree. Likely a stale ` +
        `WDA from a previous session: a server that was still busy when the host closed it took a SIGTERM; averi ` +
        `then stops its WebDriverAgent and waits for the port to go quiet, but a SIGKILL, or the same signal sent ` +
        `twice during that wait (a force-quit), or a server older than 0.8.1, still leaves it. ` +
        `Recover: \`pkill -f WebDriverAgentRunner\` or ${rebootSimulatorAdvice(udid)}.`,
    );
  }

  /**
   * Something that is not WebDriverAgent answers /status on our port (`what`: the look's): fail loudly rather than
   * talk to it.
   */
  private strangerError(what: string): Error {
    const { port, udid } = this.opts;
    return new Error(
      `Port ${port} answers /status but is not WebDriverAgent (${what}). ` +
        `WDA ports are allocated per UDID starting at 8100 (${port} for ${udid}); ` +
        'free the port.',
    );
  }
}
