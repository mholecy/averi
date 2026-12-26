import { channel } from 'node:diagnostics_channel';
import { DEFAULT_TIMEOUT_MS, ExecError, execOptions, type ExecFn, type ExecResult } from './exec.js';
import { shownArgs, shownCommand } from './failure-text.js';
import { IdbHelperTimeout, type IdbHelper } from './idb-helper.js';
import { withCompanionRecovery } from './idb-recovery.js';
import { detectXcodeEnv } from './xcode-env.js';

const NUM = /^-?\d+(\.\d+)?$/;
const ANY = /^[\s\S]*$/;
const NUMS = Symbol('one or more numbers');
type Word = string | RegExp | typeof NUMS;

/**
 * Exactly the argv averi sends; anything else is the CLI's. A read the helper dies under is retried on the CLI, an
 * input is not: its event may have reached the simulator (ADR 0032).
 */
const READ_ARGV: readonly (readonly Word[])[] = [
  ['ui', 'describe-all', '--json'],
  ['screenshot', '-'],
  ['describe', '--json'],
];
const HID_ARGV: readonly (readonly Word[])[] = [
  ['ui', 'tap', NUM, NUM],
  ['ui', 'swipe', NUM, NUM, NUM, NUM, '--duration', NUM],
  ['ui', 'text', '--', ANY],
  ['ui', 'key-sequence', NUMS],
  ['ui', 'key', NUM],
  ['ui', 'button', 'HOME'],
];

function fits(shape: readonly Word[], args: readonly string[]): boolean {
  const variadic = shape.at(-1) === NUMS;
  const fixed = (variadic ? shape.slice(0, -1) : shape) as readonly (string | RegExp)[];
  if (variadic ? args.length <= fixed.length : args.length !== fixed.length) return false;
  return args.every((a, i) => {
    const w = i < fixed.length ? fixed[i] : NUM;
    return typeof w === 'string' ? w === a : w.test(a);
  });
}

/**
 * The CLI and the helper would receive these differently: node turns a lone surrogate into U+FFFD in an argv but keeps
 * it in JSON, where fb-idb's gRPC cannot encode it; execFile refuses a NUL.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const sameForBoth = (args: readonly string[]) => args.every((w) => !w.includes('\0') && !LONE_SURROGATE.test(w));

function helperKind(args: readonly string[]): 'read' | 'input' | undefined {
  if (!sameForBoth(args)) return undefined;
  if (READ_ARGV.some((s) => fits(s, args))) return 'read';
  if (HID_ARGV.some((s) => fits(s, args))) return 'input';
  return undefined;
}

export const INPUT_LOST =
  'the idb helper exited during this input; it may or may not have reached the simulator — look at the screen before repeating it';

export function inputLost(command: string): ExecError {
  return new ExecError({ command, exitCode: null, stderr: INPUT_LOST });
}

/**
 * The helper's calls are no process, so instrumentation of execFile never sees them. `end` publishes the same object as
 * `start`: subscribers key on it.
 */
export const IDB_HELPER_CALL_START = channel('averi:idb-helper:start');
export const IDB_HELPER_CALL_END = channel('averi:idb-helper:end');
export interface IdbHelperCall {
  argv: readonly string[];
  ok?: boolean;
}

/**
 * Before the first `--`: argparse takes every word after it as a positional. `typed` holds indexes into `args` and
 * moves with the words.
 */
export function withUdid(
  args: readonly string[],
  udid: string,
  typed: readonly number[] = [],
): { argv: string[]; typed: number[] } {
  const found = args.indexOf('--');
  const at = found === -1 ? args.length : found;
  return {
    argv: [...args.slice(0, at), '--udid', udid, ...args.slice(at)],
    typed: typed.map((i) => (i >= at ? i + 2 : i)),
  };
}

interface IdbCallOptions {
  timeoutMs?: number;
  helper?: IdbHelper;
  typed?: readonly number[];
}

export function runIdb(exec: ExecFn, udid: string, args: string[], opts: IdbCallOptions = {}): Promise<ExecResult> {
  return withCompanionRecovery(exec, udid, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, (timeoutMs = opts.timeoutMs) =>
    runOnce(exec, udid, args, { ...opts, timeoutMs }),
  );
}

export function warmIdbHelper(exec: ExecFn, helper: IdbHelper): void {
  helper.warm(() => detectXcodeEnv(exec));
}

async function runOnce(exec: ExecFn, udid: string, args: string[], opts: IdbCallOptions): Promise<ExecResult> {
  const env = await detectXcodeEnv(exec);
  const { argv, typed } = withUdid(args, udid, opts.typed);
  const kind = helperKind(args);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = performance.now() + timeoutMs;
  let cliTimeoutMs = opts.timeoutMs;
  const pending =
    opts.helper !== undefined && kind !== undefined ? opts.helper.run(argv, { env, timeoutMs, typed }) : undefined;
  if (pending !== undefined) {
    const command = shownCommand('idb', argv, typed);
    const call: IdbHelperCall = { argv: shownArgs(argv, typed) };
    IDB_HELPER_CALL_START.publish(call);
    const end = (ok: boolean) => {
      call.ok = ok;
      IDB_HELPER_CALL_END.publish(call);
    };
    let reply;
    try {
      reply = await pending;
    } catch (e) {
      end(false);
      if (e instanceof IdbHelperTimeout) throw new ExecError({ command, exitCode: null, stderr: '', timedOut: true });
      throw e;
    }
    end(reply.kind === 'answer' && reply.code === 0);
    if (reply.kind === 'answer') {
      // As exec: node's own message stands in for an empty stderr.
      if (reply.code !== 0) throw new ExecError({ command, exitCode: reply.code, stderr: reply.stderr || `Command failed: ${command}\n`, stdout: reply.stdout });
      return { stdout: reply.stdout, stderr: reply.stderr };
    }
    // `unsent`, and a read the helper died under, fall through to the CLI.
    if (reply.kind === 'died' && kind === 'input') throw inputLost(command);
    cliTimeoutMs = Math.max(1, Math.floor(deadline - performance.now()));
  }
  return exec('idb', argv, { env, ...execOptions(cliTimeoutMs, opts.typed === undefined ? undefined : typed) });
}
