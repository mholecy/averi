import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import {
  commandFailureText,
  lastResortText,
  shownCommand,
  withoutHostPaths,
  type CommandFailure,
  type HostPaths,
} from './failure-text.js';

/** stdout stays a Buffer — screenshots come through this path as binary PNG. */
export interface ExecResult {
  stdout: Buffer;
  stderr: string;
}

export interface ExecOptions {
  timeoutMs?: number;
  /** Written to the child's stdin, then stdin is closed. */
  stdin?: string;
  /** Merged over process.env for the child. */
  env?: Record<string, string>;
  /**
   * The indexes into `args` whose word is typed text (A17, ADR 0043's amendment): a failure shows `<typed text>` there,
   * in ExecError's `command`, its message and node's own `Command failed: <argv>` line. Every typing call site declares
   * its own; a fake ExecFn honours it by building its command with failure-text.ts#shownCommand.
   */
  typed?: readonly number[];
}

export type ExecFn = (cmd: string, args: string[], opts?: ExecOptions) => Promise<ExecResult>;

export function execOptions(timeoutMs?: number, typed?: readonly number[]): ExecOptions {
  return { ...(timeoutMs ? { timeoutMs } : {}), ...(typed ? { typed } : {}) };
}

/**
 * The host's home, or none: `os.homedir()` throws when $HOME is unset and the uid has no passwd entry (a container's), and
 * a throw from ExecError's constructor would leave exec's promise unsettled and take the process down.
 */
export function hostHome(): string {
  try {
    return homedir();
  } catch {
    return '';
  }
}

/** The host's temporary folder, as `os.tmpdir()` says it and, when it exists, as it resolves; each is left out when its read throws. */
function hostTmp(): string[] {
  const read = (from: () => string): string[] => {
    try {
      return [from()];
    } catch {
      return [];
    }
  };
  const given = read(tmpdir);
  return [...given, ...given.flatMap((folder) => read(() => realpathSync(folder)))];
}

/** The host's own folders (failure-text.ts#HostPaths), read where a failure is worded; never throws. */
export const hostPaths = (): HostPaths => ({ home: hostHome(), tmp: hostTmp() });

/** `text` with the host's paths out, for a reader that quotes `stderr` itself. */
export const hostPathsOut = (text: string): string => withoutHostPaths(text, hostPaths());

/** The words of a failure, or the last resort's if wording them throws: nothing may destroy the real error. */
function failureMessage(failure: CommandFailure): string {
  try {
    return commandFailureText(failure, hostPaths());
  } catch {
    return lastResortText(failure);
  }
}

/**
 * A failed host command. Its fields keep every byte, for detectors and logs (a detector reads `stderr`, `exitCode`,
 * `timedOut`, `signal`); its `message` is the words an agent reads, whichever layer quotes it (failure-text.ts, ADR 0043).
 * A reader that quotes `stderr` itself passes it through hostPathsOut.
 */
export class ExecError extends Error {
  /**
   * The signal that ended the command, or null when it exited (or never started). exec's own timeout kills with
   * SIGKILL and says so in `timedOut` as well; a signal without `timedOut` came from outside (a `kill -9`, the OS) or
   * from a crash: the command did not answer, and its stderr is kept.
   */
  readonly signal: NodeJS.Signals | null;

  constructor(
    /** The argv as shown (shownCommand): never a typed text, which the call declared (ExecOptions.typed). */
    readonly command: string,
    readonly exitCode: number | null,
    readonly stderr: string,
    readonly timedOut: boolean = false,
    /**
     * What the failed command printed to stdout. xcodebuild-style tools put
     * their diagnostics THERE (stderr carries little more than the "BUILD
     * FAILED" trailer) — callers that persist failure logs need both streams.
     */
    readonly stdout: Buffer = Buffer.alloc(0),
    /**
     * A line a reader of the failure adds to the message (android-start.ts's
     * monkey stdout tail), and the error it re-reads as `cause`. It is given
     * HERE, to a new error, never appended to a thrown one's `message`: V8
     * writes `stack`'s header once, at construction, so a message extended
     * afterwards is missing from every logged stack. `signal` sets the `signal` field.
     */
    options: { note?: string; cause?: unknown; signal?: NodeJS.Signals | null } = {},
  ) {
    const signal = options.signal ?? null;
    super(
      failureMessage({ command, exitCode, stderr, timedOut, signal, note: options.note }),
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'ExecError';
    this.signal = signal;
  }
}

/** A call's timeout when it names none — the idb helper's calls answer under the same budget. */
export const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 64 * 1024 * 1024; // screenshots can be several MB

export const exec: ExecFn = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      {
        encoding: 'buffer',
        timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        killSignal: 'SIGKILL',
        env: opts.env ? { ...process.env, ...opts.env } : undefined,
      },
      (err, stdout, stderr) => {
        const stderrText = stderr.toString('utf8');
        if (err) {
          const command = shownCommand(cmd, args, opts.typed);
          // node's message for a silent child is `Command failed: <argv>`, its own join of the argv: the shown one
          // stands there.
          const nodeLineShown = err.message.split([cmd, ...args].join(' ')).join(command);
          // `killed` is node's own kill, the timeout's: any other signal (from outside, a crash) is no timeout, and its
          // stderr is kept.
          const timedOut = err.killed === true;
          const exitCode = typeof err.code === 'number' ? err.code : null;
          reject(new ExecError(command, exitCode, stderrText || nodeLineShown, timedOut, stdout, { signal: err.signal ?? null }));
        } else {
          resolve({ stdout, stderr: stderrText });
        }
      },
    );
    if (opts.stdin !== undefined) {
      // A child that exits without reading its stdin fails the write with EPIPE, an 'error' on the stream that nothing
      // else hears and that would take the server down; the child's exit is the answer, through the callback above.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(opts.stdin);
    }
  });
