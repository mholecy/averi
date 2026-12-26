import { closeSync, constants, openSync } from 'node:fs';
import { ExecError, type ExecFn } from './exec.js';
import { rebootSimulatorAdvice } from './simulator-reboot.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { formatSeconds } from '../util/duration.js';
import { errorHeadline } from '../util/error-message.js';

/**
 * Listeners write only their own spawn's record and move the state only while it still holds that spawn, so an old
 * spawn's late event changes nothing. ADR 0046.
 */

const WDA_BUNDLE_ID = 'com.facebook.WebDriverAgentRunner';
/** An address, not `localhost`: WebDriverAgent binds this one alone, and `localhost` may resolve to ::1. */
export const WDA_HOST = '127.0.0.1';
export const STATUS_PROBE_TIMEOUT_MS = 1_000;
/**
 * Shutdown awaits a drain, so its phases (600 + 150 + 300 + 300 ms) must stay under
 * mcp/lifecycle.ts#SHUTDOWN_BUDGET_MS.
 */
const DRAIN_GONE_MS = 600;
const DRAIN_POLL_MS = 100;
const DRAIN_PROBE_MS = 150;
const DRAIN_LSOF_MS = 300;
/** SIGKILL is asynchronous: the socket closes with the process's teardown. */
const DRAIN_FREED_MS = 300;
const DRAIN_FREED_POLL_MS = 25;

export const FIRST_BUILD_NOTE =
  'Note: the first WDA build per Xcode version takes minutes (cached in DerivedData afterwards).';

export type FetchFn = (
  url: string,
  init?: { signal?: AbortSignal; method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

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

/** Refused means nothing was sent. undici puts the code on `cause`; other fetch implementations only in the message. */
export function refusedConnection(err: unknown): boolean {
  const code = (err as { cause?: { code?: string } } | null | undefined)?.cause?.code ?? (err instanceof Error ? err.message : '');
  return /ECONNREFUSED/.test(code);
}

export type PortLook = { kind: 'refused' } | { kind: 'wda' } | { kind: 'held' } | { kind: 'stranger'; what: string };

/** Whether a drain may kill what listens on the port. `stayed`: ours, but it survived the last drain. */
export type PortClaim = 'none' | 'spawned' | 'stayed';

export interface Spawn {
  readonly child: WdaChild;
  readonly ended: undefined | 'killed' | 'quit' | { readonly error: Error };
}

type SpawnRecord = { -readonly [K in keyof Spawn]: Spawn[K] };

/**
 * `exited`: our xcodebuild was killed and a drain is still owed. `drained`: the port refused, or a stranger answered
 * there.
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
  logPath: string;
  exec: ExecFn;
  fetchFn: FetchFn;
  spawnFn: SpawnFn;
  killProcess: (pid: number, signal: NodeJS.Signals) => void;
  readyTimeoutMs: number;
  pollIntervalMs: number;
}

function heldSpawn(state: RunnerState): Spawn | undefined {
  return state.kind === 'spawned' || state.kind === 'up' ? state.spawn : undefined;
}

/** Emptied as 'w' does, but never through a link: the path is predictable, and without $TMPDIR in a world-writable /tmp. */
export const openLog = (path: string): number =>
  openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);

export class WdaRunner {
  private current: RunnerState = { kind: 'none' };
  private starts = 0;
  private exitHook: (() => void) | undefined;

  constructor(private readonly opts: WdaRunnerOptions) {}

  get state(): RunnerState {
    return this.current;
  }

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

  /** A runner that died inside the simulator while xcodebuild lives on still reads as up. */
  upGeneration(): number | undefined {
    const s = this.current;
    return s.kind === 'up' ? s.gen : undefined;
  }

  /**
   * Only a refused connection means free. A timeout, a reset or a body cut short is a listener still there, perhaps our
   * own busy runner.
   */
  async look(timeoutMs: number): Promise<PortLook> {
    const look = await this.classify(timeoutMs);
    if (look.kind === 'stranger') this.disown();
    return look;
  }

  private async classify(timeoutMs: number): Promise<PortLook> {
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.opts.fetchFn(`http://${WDA_HOST}:${this.opts.port}/status`, { signal: AbortSignal.timeout(timeoutMs) });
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
   * Never drains or adopts what it finds: /status names neither process nor simulator, so another averi's
   * WebDriverAgent looks like ours.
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

  /** Nothing async may come between `checkpoint` and the spawn, or a stopped start could still spawn. */
  async spawnOntoFreePort(xctestrun: string, developerEnv: Record<string, string> | undefined, checkpoint: () => void): Promise<Spawn> {
    await this.claimFree();
    checkpoint();
    return this.spawn(xctestrun, developerEnv);
  }

  private spawn(xctestrun: string, developerEnv: Record<string, string> | undefined): Spawn {
    // First: a throw below must not leave a killed xcodebuild recorded as up.
    this.release();
    const { port, udid, logPath } = this.opts;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...developerEnv,
      // xcodebuild forwards TEST_RUNNER_* to the test runner.
      TEST_RUNNER_USE_PORT: String(port),
      TEST_RUNNER_USE_IP: WDA_HOST,
      // WebDriverAgent always serves its MJPEG screen stream on every interface: 1 % is too small to read. docs/adr/0046
      TEST_RUNNER_MJPEG_SCALING_FACTOR: '1',
    };
    // Detached so the kill can signal xcodebuild's group. The runner in the simulator is launchd_sim's child and is not
    // in it.
    const fd = openLog(logPath);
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
    // ENOENT arrives as an event; with no listener it would take the server down, and no exit event follows.
    child.once('error', (err) => this.failed(spawn, err));
    // Backstop for what dispose did not reach. Node runs no exit hook on a signal or SIGKILL.
    child.unref();
    if (!this.exitHook) {
      this.exitHook = () => this.release();
      process.once('exit', this.exitHook);
    }
    return spawn;
  }

  private quit(spawn: SpawnRecord): void {
    if (spawn.ended === undefined) spawn.ended = 'quit';
    const s = this.current;
    if (heldSpawn(s) !== spawn) return;
    // Drain now, while the port is almost surely ours: later our leftover could not be told from another averi's
    // WebDriverAgent. Nothing awaits this, so swallow the rejection.
    void this.drain().catch(() => undefined);
  }

  private failed(spawn: SpawnRecord, error: Error): void {
    if (spawn.ended === undefined) spawn.ended = { error };
    const s = this.current;
    if (heldSpawn(s) !== spawn) return;
    this.move(s.kind === 'up' ? { kind: 'exited' } : { kind: 'none' });
  }

  /**
   * No failure may leak the spawn: drain at once, while the port is almost surely ours. A stranger's port is not
   * drained.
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
        if (look.kind === 'stranger') throw this.strangerError(look.what);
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

  private ready(spawn: Spawn): boolean {
    if (heldSpawn(this.current) !== spawn) return false;
    this.move({ kind: 'up', spawn, gen: ++this.starts });
    return true;
  }

  stop(): void {
    if (this.exitHook) {
      process.removeListener('exit', this.exitHook);
      this.exitHook = undefined;
    }
    this.release();
  }

  private release(): void {
    const held = heldSpawn(this.current);
    if (!held) return;
    this.kill(held);
    this.move({ kind: 'exited' });
  }

  /**
   * The runner is not in xcodebuild's process group, so a kill sent does not mean a port free. Whatever is not provably
   * refused is still there. A WebDriverAgent that answers is killed as ours: the start claimed the port only while it
   * refused. ADR 0046.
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

  whenDrained(): Promise<void> {
    const s = this.current;
    return s.kind === 'draining' ? s.drain : Promise.resolve();
  }

  private async drainLoop(): Promise<'drained' | 'stayed'> {
    // A stranger ends the drain unkilled: it is not our runner.
    const done = async (budgetMs: number): Promise<boolean> => {
      const look = await this.look(budgetMs);
      return look.kind === 'refused' || look.kind === 'stranger';
    };
    const deadline = monotonicNow() + DRAIN_GONE_MS;
    while (monotonicNow() < deadline) {
      if (await done(DRAIN_PROBE_MS)) return 'drained';
      if (monotonicNow() + DRAIN_POLL_MS >= deadline) break;
      await sleep(DRAIN_POLL_MS);
    }
    await this.killListener();
    const freedBy = monotonicNow() + DRAIN_FREED_MS;
    for (;;) {
      // AbortSignal.timeout rejects fractions, and the look would read that as a held port.
      if (await done(Math.max(1, Math.min(DRAIN_PROBE_MS, Math.ceil(freedBy - monotonicNow()))))) return 'drained';
      const left = freedBy - monotonicNow();
      if (left <= 0) break;
      await sleep(Math.min(DRAIN_FREED_POLL_MS, left));
    }
    return 'stayed';
  }

  /**
   * The port is another's now: our xcodebuild is killed, but nothing is drained, since a drain would kill the other's
   * listener.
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
      // a drain in flight ends unkilled by itself
    }
  }

  /**
   * -sTCP:LISTEN is load-bearing: without it lsof also lists the client end, which is this very process. -n -P skip
   * slow name lookups.
   */
  private async killListener(): Promise<void> {
    const { port } = this.opts;
    let pids: number[];
    try {
      // `-i` must be followed at once by its address, or lsof takes `tcp:<port>` for a file name.
      const { stdout } = await this.opts.exec('lsof', ['-t', '-n', '-P', '-sTCP:LISTEN', '-i', `tcp:${port}`], {
        timeoutMs: DRAIN_LSOF_MS,
      });
      pids = stdout
        .toString('utf8')
        .split('\n')
        .map((l) => Number(l.trim()))
        .filter((n) => Number.isInteger(n) && n > 0 && n !== process.pid);
    } catch (e) {
      // lsof exits 1 when nothing listens.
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

  private kill(spawn: Spawn): void {
    if (spawn.ended !== undefined) return;
    (spawn as SpawnRecord).ended = 'killed';
    // Only while alive: a reaped PID may be reused, and -pid would then signal a stranger's group.
    try {
      spawn.child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    if (spawn.child.pid !== undefined) {
      try {
        process.kill(-spawn.child.pid, 'SIGTERM');
      } catch {
        /* group already gone */
      }
    }
  }

  private move(next: RunnerState): void {
    this.current = next;
  }

  /** A real WebDriverAgent, but /status carries no UDID: adopting it could deliver another simulator's tree. */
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

  private strangerError(what: string): Error {
    const { port, udid } = this.opts;
    return new Error(
      `Port ${port} answers /status but is not WebDriverAgent (${what}). ` +
        `WDA ports are allocated per UDID starting at 8100 (${port} for ${udid}); ` +
        'free the port.',
    );
  }
}
