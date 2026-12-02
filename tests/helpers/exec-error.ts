import { ExecError } from '../../src/adapters/exec.js';
import { shownCommand } from '../../src/adapters/failure-text.js';

/**
 * Build an ExecError the way `exec.ts` builds one: when the child wrote
 * nothing to stderr, `exec()` substitutes node's `err.message`
 * ("Command failed: <cmd>\n"), so a real ExecError NEVER has a blank `stderr`.
 * A fixture built with `new ExecError({ command: cmd, exitCode: 1, stderr: '' })` is a shape production
 * cannot emit — a guard written against it passed its test and was dead on a
 * device. Use this instead of the constructor
 * whenever a test needs "the command exited non-zero".
 */
export const execErrorLikeExec = (
  cmd: string,
  code: number | null,
  stderr: string,
  opts: {
    timedOut?: boolean;
    /** What the command printed to stdout before failing (monkey's diagnosis lives there). */
    stdout?: string;
    /** The signal that ended it (ExecError.signal): exec's own timeout is `timedOut`, any other kill this alone. */
    signal?: NodeJS.Signals;
  } = {},
): ExecError =>
  new ExecError({ command: cmd, exitCode: code, stderr: stderr || `Command failed: ${cmd}\n`, timedOut: opts.timedOut, stdout: Buffer.from(opts.stdout ?? ''), signal: opts.signal });

/**
 * A failed typing's ExecError as exec throws it (A17): `cmd args` shown with `<typed text>` at the indexes the call
 * declared (ExecOptions.typed — a fake ExecFn passes its `opts?.typed`), node's own line standing in for a silent
 * child as execErrorLikeExec says. A fake that threw `[cmd, ...args].join(' ')` would put the text in the command.
 */
export const typingExecError = (
  cmd: string,
  args: readonly string[],
  typed: readonly number[] | undefined,
  code: number | null,
  stderr: string,
): ExecError => execErrorLikeExec(shownCommand(cmd, args, typed), code, stderr);
