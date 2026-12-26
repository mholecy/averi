import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { constants } from 'node:fs';
import { access, open, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, basename } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { IDB_HELPER_SCRIPT } from './idb-helper-script.js';
import { shownCommand } from './failure-text.js';

/**
 * `died`: the helper took the request, or may have, so an input must not be repeated.
 * `unsent`: the helper never took it, so the caller may run even an input on the CLI.
 */
export type IdbHelperReply = { kind: 'answer'; code: number; stdout: Buffer; stderr: string } | { kind: 'died' } | { kind: 'unsent' };

export class IdbHelperTimeout extends Error {
  constructor(argv: readonly string[], typed?: readonly number[]) {
    super(`idb helper timed out: ${shownCommand('idb', argv, typed)}`);
    this.name = 'IdbHelperTimeout';
  }
}

export type IdbHelperSpawn = (cmd: string, args: readonly string[], opts: SpawnOptions) => ChildProcess;

export interface IdbHelperOptions {
  spawn?: IdbHelperSpawn;
  interpreter?: (env: NodeJS.ProcessEnv) => Promise<IdbInterpreter | undefined>;
  readyTimeoutMs?: number;
  drainMs?: number;
  log?: (line: string) => void;
}

export interface IdbInterpreter {
  python: string;
  idb: string;
}

export function idbHelperDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AVERI_IDB_HELPER === 'off';
}

/**
 * A start that never said `ready`, or a helper that died before any answer, counts: one that dies under every request
 * would otherwise restart forever.
 */
export const MAX_FAILURES_IN_A_ROW = 2;

/**
 * Each timeout costs the caller's whole budget, so a helper that keeps hanging is turned off; one alone may be a stuck
 * companion.
 */
export const TIMEOUTS_IN_A_ROW = 2;

const STDERR_TAIL = 2_000;

/** One shared exit hook: a hook per helper would pass node's 10-listener warning. */
const liveChildren = new Set<ChildProcess>();
let exitHookInstalled = false;

function killChild(child: ChildProcess): void {
  try {
    child.kill('SIGKILL');
  } catch {
  }
}

export function killIdbHelpersOnExit(): void {
  for (const child of liveChildren) killChild(child);
  liveChildren.clear();
}

export const READY_TIMEOUT_MS = 10_000;

/**
 * The kernel closes fd 3 with the process; one still open after this is held by something else, and the request then
 * counts as possibly delivered.
 */
export const DRAIN_MS = 1_000;

/**
 * Only a shebang that names a Python: under a guessed interpreter the import could load another fb-idb than the CLI
 * runs.
 */
export async function idbInterpreter(env: NodeJS.ProcessEnv): Promise<IdbInterpreter | undefined> {
  const idb = await onPath('idb', env.PATH);
  if (idb === undefined) return undefined;
  const head = await firstLine(idb);
  if (head === undefined || !head.startsWith('#!')) return undefined;
  const words = head.slice(2).trim().split(/\s+/);
  const isPython = (p: string) => /^python[0-9.]*$/.test(basename(p));
  if (words.length === 1 && isAbsolute(words[0]) && isPython(words[0])) return { python: words[0], idb };
  if (words.length === 2 && words[0] === '/usr/bin/env' && isPython(words[1])) {
    const python = await onPath(words[1], env.PATH);
    return python === undefined ? undefined : { python, idb };
  }
  return undefined;
}

/** The file test matters: access(X_OK) also passes for a directory of that name. */
async function onPath(name: string, path: string | undefined): Promise<string | undefined> {
  for (const dir of (path ?? '').split(delimiter)) {
    if (dir === '') continue;
    const candidate = join(dir, name);
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
    }
  }
  return undefined;
}

async function firstLine(file: string): Promise<string | undefined> {
  try {
    const fh = await open(file, 'r');
    try {
      const buf = Buffer.alloc(512);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead).toString('latin1').split('\n')[0];
    } finally {
      await fh.close();
    }
  } catch {
    return undefined;
  }
}

interface ChildRun {
  ready: boolean;
  answered: boolean;
  fd3Closed: { closed: boolean; promise: Promise<void> };
}

function within(done: Promise<void>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), ms);
    t.unref();
    void done.then(() => {
      clearTimeout(t);
      resolve(true);
    });
  });
}

interface Pending {
  id: number;
  taken: boolean;
  resolve: (r: IdbHelperReply) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * It must never be worse than the CLI: `run` answers undefined (use the CLI) whenever the helper is not ready and idle.
 * docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md
 */
export class IdbHelper {
  private readonly spawn: IdbHelperSpawn;
  private readonly interpreter: (env: NodeJS.ProcessEnv) => Promise<IdbInterpreter | undefined>;
  private readonly readyTimeoutMs: number;
  private readonly drainMs: number;
  private readonly log: (line: string) => void;
  private state: 'idle' | 'starting' | 'ready' | 'busy' | 'off' = 'idle';
  private child: ChildProcess | undefined;
  private killed: ChildProcess | undefined;
  private pending: Pending | undefined;
  private judging: Pending | undefined;
  private failures = 0;
  private timeoutsInARow = 0;
  private nextId = 1;
  private warmed = false;
  private stderrTail = '';

  constructor(opts: IdbHelperOptions = {}) {
    this.spawn = opts.spawn ?? nodeSpawn;
    this.interpreter = opts.interpreter ?? idbInterpreter;
    this.readyTimeoutMs = opts.readyTimeoutMs ?? READY_TIMEOUT_MS;
    this.drainMs = opts.drainMs ?? DRAIN_MS;
    this.log = opts.log ?? ((line) => void process.stderr.write(line + '\n'));
  }

  /** Once per helper: only a real call restarts one that died, so warming cannot use up MAX_FAILURES_IN_A_ROW. */
  warm(envOf: () => Promise<Record<string, string> | undefined>): void {
    if (this.warmed || idbHelperDisabled()) return;
    this.warmed = true;
    envOf().then(
      (env) => {
        if (this.state === 'idle') void this.start(env);
      },
      () => undefined,
    );
  }

  run(
    argv: readonly string[],
    opts: { env?: Record<string, string>; timeoutMs: number; typed?: readonly number[] },
  ): Promise<IdbHelperReply> | undefined {
    if (idbHelperDisabled()) return undefined;
    if (this.state === 'idle') {
      void this.start(opts.env);
      return undefined;
    }
    if (this.state !== 'ready' || this.child === undefined) return undefined;
    const child = this.child;
    // It has exited but its 'exit' event has not run yet.
    if (child.exitCode != null || child.signalCode != null || child.stdin?.writable !== true) return undefined;
    this.state = 'busy';
    const id = this.nextId++;
    return new Promise<IdbHelperReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = undefined;
        this.timeoutsInARow++;
        this.killed = child;
        this.kill(child);
        reject(new IdbHelperTimeout(argv, opts.typed));
      }, opts.timeoutMs);
      this.pending = { id, taken: false, resolve, reject, timer };
      // A successful write only says the line is in the pipe; a death after it is judged by its ack (judge).
      (child.stdin as Writable).write(JSON.stringify({ id, argv }) + '\n', (err) => {
        if (err == null || this.pending?.id !== id) return;
        clearTimeout(timer);
        this.pending = undefined;
        this.kill(child);
        resolve({ kind: 'unsent' });
      });
    });
  }

  dispose(): Promise<void> {
    const child = this.child;
    this.state = 'off';
    if (child !== undefined) this.kill(child);
    return Promise.resolve();
  }

  private async start(env: Record<string, string> | undefined): Promise<void> {
    this.state = 'starting';
    const childEnv = { ...process.env, ...env };
    let interpreter: IdbInterpreter | undefined;
    try {
      interpreter = await this.interpreter(childEnv);
    } catch {
      interpreter = undefined;
    }
    if (this.state !== 'starting') return;
    if (interpreter === undefined) {
      this.turnOff('the `idb` on PATH names no Python interpreter in its shebang');
      return;
    }
    let child: ChildProcess;
    try {
      // No -I: the import must see what the shebang'd CLI sees.
      child = this.spawn(interpreter.python, ['-c', IDB_HELPER_SCRIPT, interpreter.idb], {
        env: childEnv,
        stdio: ['pipe', 'ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      this.failed(`spawn failed: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    this.child = child;
    liveChildren.add(child);
    if (!exitHookInstalled) {
      exitHookInstalled = true;
      process.once('exit', killIdbHelpersOnExit);
    }
    let closeFd3!: () => void;
    const run: ChildRun = {
      ready: false,
      answered: false,
      fd3Closed: { closed: false, promise: new Promise<void>((r) => (closeFd3 = r)) },
    };
    const readyTimer = setTimeout(() => {
      if (!run.ready) this.kill(child);
    }, this.readyTimeoutMs);
    readyTimer.unref();
    child.unref();
    for (const s of [child.stdin, child.stderr, child.stdio[3]]) (s as unknown as { unref?: () => void } | null)?.unref?.();
    this.stderrTail = '';
    child.stderr?.on('data', (d: Buffer) => {
      if (this.child === child) this.stderrTail = (this.stderrTail + d.toString('utf8')).slice(-STDERR_TAIL);
    });
    // Without an 'error' listener a failed spawn (ENOENT) would take the server down.
    const onGone = () => {
      clearTimeout(readyTimer);
      this.gone(child, run);
    };
    child.once('error', onGone);
    child.once('exit', onGone);
    child.stdin?.on('error', () => undefined); // EPIPE on a dead helper: 'exit' handles it
    const lines = createInterface({ input: child.stdio[3] as Readable });
    lines.once('close', () => {
      run.fd3Closed.closed = true;
      closeFd3();
    });
    lines.on('line', (line) => {
      let msg: { ready?: number; got?: number; id?: number; code?: number; stdout?: string; stderr?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      // Before the child check below: node may run 'exit' (gone) before this child's last lines.
      if (msg.got !== undefined) {
        for (const q of [this.pending, this.judging]) if (q !== undefined && q.id === msg.got) q.taken = true;
        return;
      }
      if (this.child !== child) return;
      if (!run.ready && msg.ready !== undefined) {
        run.ready = true;
        clearTimeout(readyTimer);
        if (this.state === 'starting') this.state = 'ready';
        return;
      }
      const p = this.pending;
      if (p === undefined || msg.id !== p.id) return;
      clearTimeout(p.timer);
      this.pending = undefined;
      run.answered = true;
      this.failures = 0;
      this.timeoutsInARow = 0;
      if (this.state === 'busy') this.state = 'ready';
      p.resolve({ kind: 'answer', code: msg.code ?? 1, stdout: Buffer.from(msg.stdout ?? '', 'base64'), stderr: Buffer.from(msg.stderr ?? '', 'base64').toString('utf8') });
    });
  }

  private gone(child: ChildProcess, run: ChildRun): void {
    liveChildren.delete(child);
    if (this.child !== child) return;
    this.child = undefined;
    const p = this.pending;
    if (p !== undefined) {
      clearTimeout(p.timer);
      this.pending = undefined;
      this.judge(p, run.fd3Closed);
    }
    if (this.state === 'off') return;
    if (this.killed === child) {
      this.killed = undefined;
      if (this.timeoutsInARow >= TIMEOUTS_IN_A_ROW) this.turnOff(`${this.timeoutsInARow} requests in a row timed out`);
      else this.state = 'idle';
    } else if (!run.ready) this.failed('it exited before it said ready');
    else if (!run.answered) this.failed('it died before it answered a request');
    else this.state = 'idle';
  }

  /**
   * node may see the exit before fd 3's last lines, so the ack is looked for until fd 3 ends. Unknown is `died`:
   * reported, never repeated.
   */
  private judge(p: Pending, fd3Closed: ChildRun['fd3Closed']): void {
    if (p.taken) {
      p.resolve({ kind: 'died' });
      return;
    }
    this.judging = p;
    void (fd3Closed.closed ? Promise.resolve(true) : within(fd3Closed.promise, this.drainMs)).then((ended) => {
      if (this.judging === p) this.judging = undefined;
      p.resolve({ kind: p.taken || !ended ? 'died' : 'unsent' });
    });
  }

  private failed(why: string): void {
    this.failures++;
    if (this.failures >= MAX_FAILURES_IN_A_ROW) this.turnOff(`${this.failures} failures in a row, the last: ${why}`);
    else this.state = 'idle';
  }

  private turnOff(why: string): void {
    this.state = 'off';
    const tail = this.stderrTail.trim().split('\n').slice(-3).join(' | ');
    this.log(`averi: idb helper off for this process (${why}) — the idb CLI serves every call${tail ? `; its stderr: ${tail}` : ''}`);
  }

  private kill(child: ChildProcess): void {
    killChild(child);
  }
}
