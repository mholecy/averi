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

/** As simctl answered on iOS 27.0, with exit 3, for an app that is installed but not running and for one not installed. */
export const nothingToTerminate = (udid: string, bundleId: string): ExecError =>
  execErrorLikeExec(
    `xcrun simctl terminate ${udid} ${bundleId}`,
    3,
    'An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=3):\n' +
      `Simulator device failed to terminate ${bundleId}.\n` +
      'found nothing to terminate\n' +
      'Underlying error (domain=NSPOSIXErrorDomain, code=3):\n' +
      `\tThe request to terminate "${bundleId}" failed. found nothing to terminate\n` +
      '\tfound nothing to terminate\n',
  );

export const typingExecError = (
  cmd: string,
  args: readonly string[],
  typed: readonly number[] | undefined,
  code: number | null,
  stderr: string,
): ExecError => execErrorLikeExec(shownCommand(cmd, args, typed), code, stderr);
