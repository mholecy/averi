import { ExecError } from '../../src/adapters/exec.js';
import { shownCommand } from '../../src/adapters/failure-text.js';

/**
 * `exec()` substitutes node's `err.message` when the child wrote nothing to stderr, so a real ExecError never has a
 * blank `stderr`: a fixture built by the constructor with one is a shape production cannot emit.
 */
export const execErrorLikeExec = (
  cmd: string,
  code: number | null,
  stderr: string,
  opts: {
    timedOut?: boolean;
    stdout?: string;
    signal?: NodeJS.Signals;
  } = {},
): ExecError =>
  new ExecError({ command: cmd, exitCode: code, stderr: stderr || `Command failed: ${cmd}\n`, timedOut: opts.timedOut, stdout: Buffer.from(opts.stdout ?? ''), signal: opts.signal });

export const typingExecError = (
  cmd: string,
  args: readonly string[],
  typed: readonly number[] | undefined,
  code: number | null,
  stderr: string,
): ExecError => execErrorLikeExec(shownCommand(cmd, args, typed), code, stderr);
