import { spawn, type ChildProcess } from 'node:child_process';
import { writeSync } from 'node:fs';
import { messageOf } from './words.js';

export interface StartOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** The child holds its own copy: the caller closes this fd after the start. */
  logFd?: number;
}

export interface Ended {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: string;
}

export interface Started {
  pid: number | undefined;
  /** Settles when its leader has ended, or never started. Never rejects. */
  exited: Promise<Ended>;
  /** Stays pending while a grandchild still holds the pipes. */
  closed: Promise<void>;
  out(): string;
  err(): string;
  release(): void;
}

export type KillResult = 'sent' | 'gone' | { notSent: string };

export interface Handlers {
  signal(name: NodeJS.Signals): void;
  fatal(error: unknown): void;
}

export interface ProcessSeam {
  /**
   * In a process group of its own: the terminal's Ctrl-C reaches the runner alone, so a restore survives a second one,
   * and a group can be ended with its grandchildren.
   */
  start(cmd: string, args: readonly string[], options: StartOptions): Started;
  /** The whole group `pid` leads; signal 0 only asks whether it exists. Never throws. */
  killGroup(pid: number, signal: NodeJS.Signals | 0): KillResult;
  /**
   * The listeners replace the signals' default exits. Errors on stdout and stderr are dropped: an EPIPE there (the
   * reader gone) is not fatal.
   */
  install(handlers: Handlers): void;
  exit(code: number): void;
  setExitCode(code: number): void;
  stderr(text: string): void;
}

export const ABORT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;


function notStarted(error: unknown): Started {
  const exited = Promise.resolve({ code: null, signal: null, error: messageOf(error) });
  return { pid: undefined, exited, closed: Promise.resolve(), out: () => '', err: () => '', release: () => {} };
}

function startedOf(child: ChildProcess): Started {
  let [out, err] = ['', ''];
  child.stdout?.setEncoding('utf8').on('data', (d: string) => (out += d));
  child.stderr?.setEncoding('utf8').on('data', (d: string) => (err += d));
  const exited = new Promise<Ended>((resolve) => {
    child.once('error', (e) => resolve({ code: null, signal: null, error: e.message }));
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const closed = new Promise<void>((resolve) => {
    child.once('error', () => resolve());
    child.once('close', () => resolve());
  });
  const release = () => {
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  return { pid: child.pid, exited, closed, out: () => out, err: () => err, release };
}

export const nodeProcess: ProcessSeam = {
  start(cmd, args, { cwd, env, logFd }) {
    try {
      const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', logFd ?? 'pipe', logFd ?? 'pipe'] });
      return startedOf(child);
    } catch (e) {
      return notStarted(e);
    }
  },
  killGroup(pid, signal) {
    try {
      process.kill(-pid, signal);
      return 'sent';
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return code === 'ESRCH' ? 'gone' : { notSent: code ?? messageOf(e) };
    }
  },
  install(handlers) {
    for (const name of ABORT_SIGNALS) process.on(name, () => handlers.signal(name));
    process.on('uncaughtException', (e) => handlers.fatal(e));
    process.on('unhandledRejection', (e) => handlers.fatal(e));
    for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
  },
  exit(code) {
    process.exit(code);
  },
  setExitCode(code) {
    process.exitCode = code;
  },
  stderr(text) {
    try {
      writeSync(2, text);
    } catch {
      // stderr is gone too
    }
  },
};
