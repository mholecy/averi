import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import {
  causeFirstText,
  commandFailureText,
  lastResortText,
  shownCommand,
  withoutHostPaths,
  type CommandFailure,
  type HostPaths,
} from './failure-text.js';

export interface ExecResult {
  stdout: Buffer;
  stderr: string;
}

export interface ExecOptions {
  timeoutMs?: number;
  stdin?: string;
  env?: Record<string, string>;
  /**
   * The indexes into `args` that are typed text, shown as `<typed text>` in a failure. Nothing is masked by its shape:
   * every typing call must declare its own (ADR 0043).
   */
  typed?: readonly number[];
}

export type ExecFn = (cmd: string, args: string[], opts?: ExecOptions) => Promise<ExecResult>;

export function execOptions(timeoutMs?: number, typed?: readonly number[]): ExecOptions {
  return { ...(timeoutMs ? { timeoutMs } : {}), ...(typed ? { typed } : {}) };
}

/**
 * `homedir()` throws when $HOME is unset and the uid has no passwd entry; a throw from ExecError's constructor would
 * leave exec's promise unsettled.
 */
export function hostHome(): string {
  try {
    return homedir();
  } catch {
    return '';
  }
}

/** Both as given and resolved: macOS's `/var/folders` is `/private/var/folders`. */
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

export const hostPaths = (): HostPaths => ({ home: hostHome(), tmp: hostTmp() });

export const hostPathsOut = (text: string): string => withoutHostPaths(text, hostPaths());

function failureMessage(failure: CommandFailure): string {
  try {
    return commandFailureText(failure, hostPaths());
  } catch {
    return lastResortText(failure);
  }
}

export interface ExecFailure
  extends Pick<ExecError, 'command' | 'exitCode' | 'stderr'>,
    Partial<Pick<ExecError, 'timedOut' | 'stdout' | 'signal'>> {
  note?: string;
  headline?: string;
  /**
   * Given to a new error, never appended to a thrown one's `message`: V8 writes the `stack` header once, at
   * construction.
   */
  cause?: unknown;
}

/**
 * The fields keep every byte, for detectors and logs; `message` is scrubbed for an agent. Pass a quoted `stderr`
 * through hostPathsOut (ADR 0043).
 */
export class ExecError extends Error {
  readonly command: string;
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** xcodebuild-style tools print their diagnostics here, not on stderr. */
  readonly stdout: Buffer;
  readonly signal: NodeJS.Signals | null;
  readonly headline: string | undefined;

  constructor({ command, exitCode, stderr, timedOut = false, stdout = Buffer.alloc(0), signal = null, note, headline, cause }: ExecFailure) {
    super(failureMessage({ command, exitCode, stderr, timedOut, signal, note, headline }), cause === undefined ? undefined : { cause });
    this.name = 'ExecError';
    this.command = command;
    this.exitCode = exitCode;
    this.stderr = stderr;
    this.timedOut = timedOut;
    this.stdout = stdout;
    this.signal = signal;
    this.headline = headline;
  }

  /**
   * A signal without `timedOut` may be a kill from outside or a crash, and its name does not tell which: never keep it
   * as the command's answer.
   */
  get didNotAnswer(): boolean {
    return this.timedOut || this.signal !== null;
  }

  causeFirst(): string {
    if (this.headline !== undefined) return this.message;
    return causeFirstText(this, this.message);
  }

  withNote(note: string): ExecError {
    return reworded(this, { note });
  }

  withHeadline(headline: string): ExecError {
    return reworded(this, { headline });
  }
}

function reworded(failure: ExecError, words: Pick<ExecFailure, 'note' | 'headline'>): ExecError {
  const { command, exitCode, stderr, timedOut, stdout, signal, headline } = failure;
  return new ExecError({ command, exitCode, stderr, timedOut, stdout, signal, headline, ...words, cause: failure });
}

export const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 64 * 1024 * 1024;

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
          // For a silent child node's message is `Command failed: <argv>`, with the typed text in it.
          const nodeLineShown = err.message.split([cmd, ...args].join(' ')).join(command);
          // `killed` is node's own kill on the timeout; a signal from outside leaves it false.
          const timedOut = err.killed === true;
          const exitCode = typeof err.code === 'number' ? err.code : null;
          reject(new ExecError({ command, exitCode, stderr: stderrText || nodeLineShown, timedOut, stdout, signal: err.signal ?? null }));
        } else {
          resolve({ stdout, stderr: stderrText });
        }
      },
    );
    if (opts.stdin !== undefined) {
      // A child that exits without reading stdin fails the write with EPIPE, and an unheard 'error' would take the
      // server down.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(opts.stdin);
    }
  });
