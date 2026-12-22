import { channel } from 'node:diagnostics_channel';
import { DEFAULT_TIMEOUT_MS, ExecError, execOptions, type ExecFn, type ExecResult } from './exec.js';
import { shownArgs, shownCommand } from './failure-text.js';
import { COMPANION_RECONNECTING, companionHeadline, companionTrouble } from './idb-companion.js';
import { IdbHelperTimeout, type IdbHelper } from './idb-helper.js';
import { detectXcodeEnv } from './xcode-env.js';

/** A number as IosAdapter writes one into an argv (`String(x)`, `String(ms / 1000)`). */
const NUM = /^-?\d+(\.\d+)?$/;
/** Any one string — `ui text`'s text, after `--` (what the CLI and the helper would both receive alike: sameForBoth).
 */
const ANY = /^[\s\S]*$/;
/** One or more numbers, to the end of the argv — `ui key-sequence`'s codes (clearText sends `count` of them). Last only. */
const NUMS = Symbol('one or more numbers');
/** A word of an allowlisted shape: a literal, a pattern (NUM, ANY), or NUMS as the last word. */
type Word = string | RegExp | typeof NUMS;

/**
 * The idb calls the helper may serve, word by word, the `--udid` excluded (runIdb puts it in, as for the CLI:
 * withUdid):
 * - D7a: the tree read, `ui describe-all --json`. A read: a helper that dies under one is retried on the CLI.
 * - D26b: the screenshot (ios.ts#screenshotVia), `screenshot -` (the PNG on stdout, carried as base64 of its bytes —
 *   idb-helper-script.ts). A read too: it changes nothing on the simulator, so a death under it is retried on the CLI;
 *   its timeout is the caller's (ios.ts, 15 s as describe-all's) and counts toward TIMEOUTS_IN_A_ROW like any other.
 *   `screenshot <file>` (or none) is the CLI's: averi never sends it.
 * - D7b: every HID argv IosAdapter sends (ios.ts) — tap, longPress (`tap … --duration`), swipe, typeText (D24's
 *   split included: two `ui text`; the text after `--` (D74), so none is taken for an option), clearText
 *   (`key-sequence` 42… then 76…), pressKey (`key 40`, `button HOME`). Input: a helper that dies under one is NOT
 *   retried — the event may have reached the simulator (HID_ARGV, runIdb).
 * Exactly these shapes and nothing near them: an argv averi does not send, or a word out of shape (a number that is
 * no plain decimal, another button), is the CLI's. `describe --json` (the memoized viewport, one call an adapter)
 * stays on the CLI: not worth a shape.
 */
const READ_ARGV: readonly (readonly Word[])[] = [
  ['ui', 'describe-all', '--json'],
  ['screenshot', '-'],
];
const HID_ARGV: readonly (readonly Word[])[] = [
  ['ui', 'tap', NUM, NUM],
  ['ui', 'tap', NUM, NUM, '--duration', NUM],
  ['ui', 'swipe', NUM, NUM, NUM, NUM, '--duration', NUM],
  ['ui', 'text', '--', ANY],
  ['ui', 'key-sequence', NUMS],
  ['ui', 'key', NUM],
  ['ui', 'button', 'HOME'],
];

/** Whether an argv is of a shape: as many words as it has (or, ending in NUMS, at least one more), each fitting. */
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
 * A word the CLI and the helper would receive differently (D7b, `ui text` takes any string): a lone surrogate reaches
 * the CLI's argv as U+FFFD (node encodes it so) but the helper's JSON as the surrogate itself, which fb-idb's gRPC
 * cannot encode; a NUL makes execFile refuse the call where the helper would type it. Measured 2026-10-31 (node 22).
 * Such an argv is the CLI's, so its outcome is the CLI's alone.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const sameForBoth = (args: readonly string[]) => args.every((w) => !w.includes('\0') && !LONE_SURROGATE.test(w));

/** Which allowlist an argv is on, or none: the CLI's alone. */
function helperKind(args: readonly string[]): 'read' | 'input' | undefined {
  if (!sameForBoth(args)) return undefined;
  if (READ_ARGV.some((s) => fits(s, args))) return 'read';
  if (HID_ARGV.some((s) => fits(s, args))) return 'input';
  return undefined;
}

/**
 * The helper died with an input request it had taken (D7b): it acknowledged the line (`{"got": id}`, idb-helper.ts),
 * so gen_main was running it, and the HID event may or may not have reached the simulator — fb-idb sends it over the
 * companion's gRPC before it answers, and a death between the two is indistinguishable from one before. Not retried:
 * a tap repeated is two taps, a `ui text` repeated types the text twice. (A request the helper never took is `unsent`
 * and runs on the CLI.) Thrown in exec's shape — an ExecError, exit `null` and no signal, as a CLI that ended without
 * an exit code reads, not timed out — so the first line is exec's, `Command failed (exit null): idb ui tap 120 640
 * --udid U` (the command as shown: shownCommand), and INPUT_LOST stands where the CLI's stderr would. The one error text the helper adds
 * (ADR 0032, D7b).
 */
export const INPUT_LOST =
  'the idb helper exited during this input; it may or may not have reached the simulator — look at the screen before repeating it';

/** `command` is the argv as shown (shownCommand): runIdb's, a typed word `<typed text>` in it. */
export function inputLost(command: string): ExecError {
  return new ExecError({ command, exitCode: null, stderr: INPUT_LOST });
}

/**
 * A helper call, as a diagnostics_channel subscriber sees it: it is no process, so the execFile wrapper never sees
 * it. `start` is published with `{ argv }` (as shown: a typed word is `<typed text>`, A17) when the
 * helper takes a call, `end` with the same object and `ok` set when it answers (a nonzero code, a death, a timeout:
 * not ok) — the subscriber keys its record by the object.
 */
export const IDB_HELPER_CALL_START = channel('averi:idb-helper:start');
export const IDB_HELPER_CALL_END = channel('averi:idb-helper:end');
export interface IdbHelperCall {
  argv: readonly string[];
  ok?: boolean;
}

/**
 * `args` with `--udid <udid>` in, as idb's CLI wants it after the subcommand: before the first `--` (D74,
 * ios.ts#idbText's `ui text -- <text>`: argparse takes every word after `--` as a positional, so a text starting with
 * a dash is typed, not read as `-h` or an unknown option), else last. `typed` (ExecOptions.typed, indexes into
 * `args`) moves with the words: an index at or past the `--` is two further on. Exported for the helper's contract
 * test.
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

/**
 * Each simulator's recovery in flight (recovered), settled once its second run has: that run is what starts the new
 * companion, and two started at once would each take the other's socket.
 */
const recoveries = new Map<string, Promise<void>>();

/**
 * One idb invocation, the way every idb caller makes it (runOnce), and the one place that reads a failure for what it
 * says of the simulator's companion (idb-companion.ts; docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md,
 * amendment A229). Only a failure is read, so a success costs nothing. The error then starts with the cause and its
 * remedy; its fields are the failure's own.
 *
 * A registry entry whose socket file is gone (`unlinked`) is recovered from here: the entry is cleared and the same
 * argv runs once more, an input too. That is no repeated tap: fb-idb raises this error while it connects, before the
 * client that would send the event exists (tests/adapters/idb-companion-contract.test.ts holds it to that). No other
 * failure is run again, and averi stops no companion: it did not start it. A call that finds a recovery in flight waits
 * it out before its own run, the first one included. The caller's timeout is one budget over all of it.
 */
export async function runIdb(exec: ExecFn, udid: string, args: string[], opts: IdbCallOptions = {}): Promise<ExecResult> {
  const deadline = performance.now() + (opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const left = () => Math.floor(deadline - performance.now());
  let first = opts;
  if (recoveries.has(udid)) {
    await othersDone(udid, left);
    const timeoutMs = left(); // read once: a 0 passed on would read as no timeout given
    if (timeoutMs <= 0) {
      const { argv, typed } = withUdid(args, udid, opts.typed);
      throw new ExecError({ command: shownCommand('idb', argv, typed), exitCode: null, stderr: '', timedOut: true, headline: COMPANION_RECONNECTING });
    }
    first = { ...opts, timeoutMs };
  }
  try {
    return await runOnce(exec, udid, args, first);
  } catch (e) {
    const trouble = troubleOf(e);
    if (trouble === undefined) throw e;
    const again = trouble === 'unlinked' ? await recovered(exec, udid, left, (timeoutMs) => runOnce(exec, udid, args, { ...opts, timeoutMs })) : undefined;
    if (again === 'waiting') throw (e as ExecError).withHeadline(COMPANION_RECONNECTING);
    if (again?.ran === true) return again.result;
    const failure = again === undefined ? e : again.failure;
    const still = troubleOf(failure);
    throw still === undefined ? failure : (failure as ExecError).withHeadline(companionHeadline(still, udid));
  }
}

/** A call that ran out of time, or was killed, may have been connected: its stderr says nothing certain. */
const troubleOf = (e: unknown) => (e instanceof ExecError && !e.didNotAnswer ? companionTrouble(e.stderr) : undefined);

type SecondRun = { ran: true; result: ExecResult } | { ran: false; failure: unknown };

/** Waits out the simulator's recovery in flight, within the budget: true when none is left and there is time to run. */
async function othersDone(udid: string, left: () => number): Promise<boolean> {
  for (let other = recoveries.get(udid); other !== undefined && left() > 0; other = recoveries.get(udid)) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([other, new Promise<void>((r) => (timer = setTimeout(r, left())))]);
    clearTimeout(timer);
  }
  return left() > 0;
}

/**
 * The second run; `waiting` when the budget went behind another call's recovery; undefined when there was none: the
 * entry would not clear, or the deadline came first.
 */
async function recovered(
  exec: ExecFn,
  udid: string,
  left: () => number,
  run: (timeoutMs: number) => Promise<ExecResult>,
): Promise<SecondRun | 'waiting' | undefined> {
  const second = async (): Promise<SecondRun | undefined> => {
    const timeoutMs = left();
    if (timeoutMs <= 0) return undefined;
    return run(timeoutMs).then(
      (result) => ({ ran: true, result }),
      (failure: unknown) => ({ ran: false, failure }),
    );
  };
  if (recoveries.has(udid)) return (await othersDone(udid, left)) ? second() : 'waiting';
  const recovery = clearEntry(exec, udid, left()).then((cleared) => (cleared ? second() : undefined));
  const settled = recovery.then(() => {
    recoveries.delete(udid);
  });
  recoveries.set(udid, settled);
  return recovery;
}

/** `idb disconnect <udid>`: this simulator's registry entry alone, and no process. Whether it was cleared. */
async function clearEntry(exec: ExecFn, udid: string, timeoutMs: number): Promise<boolean> {
  if (timeoutMs <= 0) return false;
  try {
    await exec('idb', ['disconnect', udid], { env: await detectXcodeEnv(exec), timeoutMs });
    return true;
  } catch {
    return false; // the call's own failure is the one said
  }
}

/**
 * One run of an idb argv: the Xcode env probe
 * first (xcode-env.ts, memoized per ExecFn), then `idb <args> --udid <udid>`
 * — the flag after the subcommand, last or before a `--` (withUdid, D74).
 * Beside xcode-env.ts, not part of the tree-source seam, because input uses
 * it and input is not behind that seam. It also routes to the idb helper
 * (idb-helper.ts, D7a) and publishes the helper's calls on the diagnostics
 * channels above, their argv as shown (shownArgs).
 *
 * With a `helper` (D7a, docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md) an argv on READ_ARGV or
 * HID_ARGV (helperKind) is offered to it first; when it takes the call, the answer is the CLI's, to the byte of the
 * error an agent reads: a nonzero code throws the ExecError exec builds for the same failure (`Command failed (exit
 * N): idb <argv> --udid U` and the stderr — exec.ts), a timeout the same `Command timed out: idb …`; a helper that
 * died under a read is retried once on the CLI, whose answer or error is the one returned — under an input it had
 * taken (D7b) it is not: inputLost says the event may or may not have landed. A request the helper never took
 * (`unsent`: the write failed, or it died before it acknowledged the line) runs on the CLI either way. When the helper
 * does not take the call (not ready yet, busy, off), the CLI runs it.
 *
 * `typed` (A17, ExecOptions.typed: indexes into `args`) names the words that are typed text. Every error thrown
 * here shows the argv with `<typed text>` there (shownCommand) — exec's on the CLI, and on the helper's path the
 * nonzero answer's, the timeout's and inputLost's — and the instrumentation channel publishes it so; the helper
 * alone gets the text, on its stdin.
 */
async function runOnce(exec: ExecFn, udid: string, args: string[], opts: IdbCallOptions): Promise<ExecResult> {
  const env = await detectXcodeEnv(exec);
  const { argv, typed } = withUdid(args, udid, opts.typed);
  const kind = helperKind(args);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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
      // exec passes node's own message when stderr is empty: `Command failed: <command>\n` (child_process.execFile),
      // the shown command in it.
      if (reply.code !== 0) throw new ExecError({ command, exitCode: reply.code, stderr: reply.stderr || `Command failed: ${command}\n`, stdout: reply.stdout });
      return { stdout: reply.stdout, stderr: reply.stderr };
    }
    // `unsent` never reached the helper: the CLI runs it below, input or not. A read the helper died under is retried
    // there too; an input it died under may already have reached the simulator.
    if (reply.kind === 'died' && kind === 'input') throw inputLost(command);
  }
  return exec('idb', argv, { env, ...execOptions(opts.timeoutMs, opts.typed === undefined ? undefined : typed) });
}
