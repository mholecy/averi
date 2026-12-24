import { setFlagsFromString } from 'node:v8';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { monotonicNow } from './clock.js';

/**
 * A regular expression a user wrote — a selector's `field~"…"`, an assert's `match`, an ocr assert's `match` and
 * its OCR fold (verify/ocr-fold.ts#readingMatch), get_logs' `grep` — run under a time bound (ADR 0048).
 *
 * Why: a JS regex runs synchronously on the event loop, and V8's default engine backtracks. An ambiguous pattern on a
 * reading that makes it fail late goes exponential — `^(\w+\s?)+$` on 30 `é` and a `!` took 4.6 s through the OCR
 * fold, `’.*’.*’.*’.*’.*’.*’X` on 150 `'` ran past 60 s — and the whole MCP server, every other tool call
 * included, waits for it. The trigger is in the reading, so no rule on the pattern alone can tell which will.
 *
 * How, exact either way:
 * - A pattern V8's linear engine can run (no lookahead, no backreference, no counted repeat past 16, no `i`, `u`, `v`
 *   or `d` flag, no `(?i:…)`, no lookbehind with a group in it, and on Node 20 none at all: ADR 0048's A198 amendment) is compiled with the `l` flag: matched in time linear in the input, same answers. Compiling
 *   with `l` is itself the probe — V8 refuses a pattern its linear engine cannot run.
 * - Any other runs in a worker thread, the caller blocked on Atomics.wait for at most MATCH_BUDGET_MS; past it the
 *   worker is terminated and the match throws RegexTimeoutError. A timed-out match has no verdict: never a no-match,
 *   never evidence of absence. A batch (`matchMap`, `some`, `someEach`) is one worker call, and the calls that share
 *   a MatchBudget (one selector resolution, one assert's read) draw on one MATCH_BUDGET_MS between them. A worker
 *   that fails or exits answers nothing: the call throws RegexWorkerError at once, and the next starts another worker.
 *
 * Every user pattern compiles here (tests/util/user-regex.test.ts's source scan refuses a `new RegExp` elsewhere that
 * is not on its list of fixed patterns, and a `.match(`, `.search(` or `.matchAll(` given anything but a regex
 * literal), so the next feature that takes one inherits the bound.
 */

/** How long the matches of one MatchBudget — one call when none is shared — may run off the linear engine. */
export const MATCH_BUDGET_MS = 100;

/** How long the worker may take to start, once per worker: a start is no match, so it is not held to the budget. */
const WORKER_START_MS = 5_000;

/** The start bound in force: WORKER_START_MS but under setWorkerStartMsForTests. */
let workerStartMs = WORKER_START_MS;

/**
 * Test-only: the worker's start bound set to `ms` (WORKER_START_MS when none is given), so
 * tests/util/user-regex.test.ts can meet a worker that does not start within it. Production never calls it.
 */
export function setWorkerStartMsForTests(ms: number = WORKER_START_MS): void {
  workerStartMs = ms;
}

/** How long an input a single match timed out on throws again at once, rather than spend another budget. */
const TIMED_OUT_KEPT_MS = 5_000;

/**
 * A user's pattern that gave no verdict: stopped at its bound (RegexTimeoutError), the worker it runs in did not
 * start (RegexWorkerError), or the engine refused to run it (RegexEngineError). Never a no-match: a catch that reads a
 * miss as absence lets this through.
 */
export class UserRegexError extends Error {}

/** A match of a user's pattern stopped at MATCH_BUDGET_MS: no verdict either way. */
export class RegexTimeoutError extends UserRegexError {
  /**
   * `inputs` is how many the stopped call carried; `input` the one named — of several, the longest sent, which the
   * match may have stopped before trying.
   */
  constructor(source: string, flags: string, input: string, inputs = 1) {
    const on = inputs === 1 ? preview(input) : `one of ${inputs} inputs (the longest: ${preview(input)})`;
    super(
      `the pattern /${source}/${flags} ran past ${MATCH_BUDGET_MS} ms on ${on} and was stopped, so there is no ` +
        'verdict either way. A lookahead, a backreference, a long counted repeat or the i flag keeps a pattern off ' +
        "V8's linear engine, where a repeat inside a repeat such as (\\w+\\s?)+ can take exponential time: write it " +
        'without one of them',
    );
    this.name = 'RegexTimeoutError';
  }
}

/** The worker a pattern off the linear engine runs in did not start. */
export class RegexWorkerError extends UserRegexError {
  constructor(message: string) {
    super(message);
    this.name = 'RegexWorkerError';
  }
}

/**
 * What the engine threw running a pattern in the worker — a pattern too large to run overflows its stack — with the
 * engine's message, and its error's name as `engineName`.
 */
export class RegexEngineError extends UserRegexError {
  constructor(
    message: string,
    readonly engineName: string,
  ) {
    super(message);
    this.name = 'RegexEngineError';
  }
}

const preview = (input: string): string =>
  JSON.stringify(input.length > 80 ? `${input.slice(0, 80)}…` : input) +
  (input.length > 80 ? ` (${input.length} characters)` : '');

/** One match's place: where it starts and what it matched. */
export interface UserMatch {
  readonly index: number;
  readonly text: string;
}

/**
 * MATCH_BUDGET_MS shared by the worker calls handed it, so a caller that matches several patterns for one answer
 * waits about the budget in all. Each call takes what its matches took, timed in the worker.
 */
export interface MatchBudget {
  remainingMs: number;
}

/** A whole MATCH_BUDGET_MS, for the calls of one answer to share. */
export const matchBudget = (): MatchBudget => ({ remainingMs: MATCH_BUDGET_MS });

/** A user's pattern, compiled: every match under the bound. */
export interface UserRegex {
  readonly source: string;
  readonly flags: string;
  /** Whether it ran on the linear engine (true) or runs in the worker under MATCH_BUDGET_MS (false). */
  readonly linear: boolean;
  /** Whether `input` matches. Throws a UserRegexError (RegexTimeoutError past the budget). */
  test(input: string): boolean;
  /** The first match in `input`, or null. Throws a UserRegexError (RegexTimeoutError past the budget). */
  exec(input: string): UserMatch | null;
  /**
   * `test` of each distinct input, in one worker call on `budget` (a whole one when none is handed). Throws a
   * UserRegexError (RegexTimeoutError past what is left of the budget).
   */
  matchMap(inputs: Iterable<string>, budget?: MatchBudget): ReadonlyMap<string, boolean>;
  /**
   * Whether any input matches, tested in their order and stopped at the first that does, in one worker call on
   * `budget` (a whole one when none is handed): a match before an input that would run long decides. Throws a
   * UserRegexError when none matched before the budget ran out.
   */
  some(inputs: Iterable<string>, budget?: MatchBudget): boolean;
  /**
   * `some` of each group, in one worker call on `budget` (a whole one when none is handed): a group's inputs are tested
   * in their order and the first that matches decides it, so an input after it that would run long is not tried. An
   * input in several groups is tested once. Throws a UserRegexError when a group none of whose inputs matched could
   * not be decided before the budget ran out.
   */
  someEach(groups: Iterable<readonly string[]>, budget?: MatchBudget): boolean[];
  /** `test` of each input, in order: `matchMap` of them. */
  filter(inputs: readonly string[]): boolean[];
}

/**
 * The V8 flags this module sets as it loads: process-wide, so the worker, started after, has them too.
 * - `--enable-experimental-regexp-engine`: the `l` flag parses only with it. It only lets a pattern ask for the linear
 *   engine.
 * - `--regexp-tier-up-ticks=0`: V8 interprets a pattern's first match and compiles it to machine code only after this
 *   many, by default one, and an interpreted match that backtracks runs about ten times slower (ADR 0048, the A196
 *   amendment): a pattern new to the worker would spend on its first input the budget a compiled match decides it in a
 *   tenth of. At 0 a pattern compiles on its first match, in the worker and on the main thread, where a pattern matched
 *   once costs about 2 µs more.
 *
 * Set after the process has compiled and run regexps (Node's own, a loader's), which Node does not support in general.
 * These two are safe so (ADR 0048, the A206 amendment): the first gates a flag's parse, and V8 11–13 (Node 20–24) read
 * the second only as they create a pattern, so a pattern made before keeps its count (V8 14 also reads it at tier-up,
 * where 0 only picks the compile from source). A flag that turns a tier off is not:
 * `--no-regexp-tier-up` left a pattern V8 had marked for compiling (one matched once) to a match that crashed the
 * process. tests/util/user-regex.test.ts pins this list and runs it after such a pattern.
 *
 * A Node without a flag prints so on stderr and goes on: `l` stays an invalid flag and every pattern goes to the
 * worker (`linearOf`), or a first match runs interpreted, only slower.
 */
const V8_FLAGS = ['--enable-experimental-regexp-engine', '--regexp-tier-up-ticks=0'];
for (const flag of V8_FLAGS) setFlagsFromString(flag);

/**
 * `source` compiled under `flags` (no `g` or `y`: a match carries no state from one input to the next). Throws the
 * engine's SyntaxError when it does not compile — the one RegExp's construction would throw.
 */
export function userRegex(source: string, flags = ''): UserRegex {
  if (/[gy]/.test(flags)) throw new Error(`userRegex takes no g or y flag (given ${flags})`);
  const key = `${flags}/${source}`;
  const kept = compiled.get(key);
  if (kept !== undefined) return kept;
  const made = compile(source, flags);
  if (compiled.size >= COMPILED_KEPT) compiled.clear();
  compiled.set(key, made);
  return made;
}

/** Compiled patterns kept, so a poll that re-reads one pattern per round compiles and probes it once. */
const compiled = new Map<string, UserRegex>();
const COMPILED_KEPT = 256;

/** `source` with the `l` flag, or undefined when the linear engine cannot run it (or this Node has no `l`). */
function linearOf(source: string, flags: string): RegExp | undefined {
  try {
    return new RegExp(source, `${flags}l`);
  } catch {
    return undefined;
  }
}

function compile(source: string, flags: string): UserRegex {
  new RegExp(source, flags); // throws the engine's diagnosis for a pattern that does not compile
  const linear = linearOf(source, flags);
  if (linear !== undefined) {
    const matchMap = (inputs: Iterable<string>): Map<string, boolean> => {
      const out = new Map<string, boolean>();
      for (const input of inputs) if (!out.has(input)) out.set(input, linear.test(input));
      return out;
    };
    return {
      source,
      flags,
      linear: true,
      test: (input) => linear.test(input),
      exec: (input) => matchOf(linear.exec(input)),
      matchMap,
      some: (inputs) => {
        for (const input of inputs) if (linear.test(input)) return true;
        return false;
      },
      someEach: (groups) => [...groups].map((group) => group.some((input) => linear.test(input))),
      filter: (inputs) => inputs.map((input) => linear.test(input)),
    };
  }
  // The inputs a single match timed out on, on a whole budget, each until when it throws again at once: a poll
  // re-reading the same text spends one budget on it, not one per round. Not a batch's (which of its inputs ran long
  // is not known), nor one stopped on what was left of a shared budget.
  const timedOut = new Map<string, number>();
  const expire = (): void => {
    const now = monotonicNow();
    for (const [input, until] of timedOut) if (until <= now) timedOut.delete(input);
  };
  const stoppedBefore = (inputs: readonly string[]): string | undefined => {
    expire();
    return inputs.find((input) => timedOut.has(input));
  };
  // `inputs` are the distinct strings the call may test; `request` what the worker is handed.
  const run = <T>(request: Request, inputs: readonly string[], budget: MatchBudget): T[] => {
    const stopped = stoppedBefore(inputs);
    if (stopped !== undefined) throw new RegexTimeoutError(source, flags, stopped);
    const whole = budget.remainingMs >= MATCH_BUDGET_MS;
    const answer = budget.remainingMs > 0 ? inWorker(request, source, flags, budget) : TIMED_OUT;
    if (answer !== TIMED_OUT) return answer as T[];
    if (inputs.length === 1 && whole) {
      if (timedOut.size >= TIMED_OUT_KEPT) timedOut.clear();
      timedOut.set(inputs[0], monotonicNow() + TIMED_OUT_KEPT_MS);
    }
    throw new RegexTimeoutError(source, flags, longest(inputs), inputs.length);
  };
  const matchMap = (inputs: Iterable<string>, budget = matchBudget()): Map<string, boolean> => {
    const distinct = [...new Set(inputs)];
    const out = new Map<string, boolean>();
    if (distinct.length === 0) return out;
    const answers = run<boolean>({ op: 'test', inputs: distinct }, distinct, budget);
    distinct.forEach((input, i) => out.set(input, answers[i]));
    return out;
  };
  return {
    source,
    flags,
    linear: false,
    test: (input) => run<boolean>({ op: 'test', inputs: [input] }, [input], matchBudget())[0],
    exec: (input) => run<UserMatch | null>({ op: 'exec', inputs: [input] }, [input], matchBudget())[0],
    matchMap,
    // An input kept as timed out is tried last, by not being tried: the others may still match.
    some: (inputs, budget = matchBudget()) => {
      const distinct = [...new Set(inputs)];
      const stopped = stoppedBefore(distinct);
      const rest = distinct.filter((input) => !timedOut.has(input));
      if (rest.length > 0 && run<boolean>({ op: 'some', inputs: rest }, rest, budget)[0]) return true;
      if (stopped !== undefined) throw new RegexTimeoutError(source, flags, stopped);
      return false;
    },
    // As `some`, per group: a group's input kept as timed out is not tried, and throws only when no other decides it;
    // a group left with no other input throws before the worker is called.
    someEach: (groups, budget = matchBudget()) => {
      const all = [...groups];
      expire();
      const rest = all.map((group) => group.filter((input) => !timedOut.has(input)));
      all.forEach((group, i) => {
        const stopped = rest[i].length === 0 ? group.find((input) => timedOut.has(input)) : undefined;
        if (stopped !== undefined) throw new RegexTimeoutError(source, flags, stopped);
      });
      const distinct = [...new Set(rest.flat())];
      const request: Request = { op: 'someEach', inputs: rest };
      const answers = distinct.length > 0 ? run<boolean>(request, distinct, budget) : rest.map(() => false);
      all.forEach((group, i) => {
        const stopped = answers[i] ? undefined : group.find((input) => timedOut.has(input));
        if (stopped !== undefined) throw new RegexTimeoutError(source, flags, stopped);
      });
      return answers;
    },
    filter: (inputs) => {
      const tested = matchMap(inputs);
      return inputs.map((input) => tested.get(input) === true);
    },
  };
}

/** Inputs kept per pattern as timed out: one more, and all are dropped. */
const TIMED_OUT_KEPT = 64;

/** The longest input of a batch, named when it times out: the likeliest culprit, and a real input. */
const longest = (inputs: readonly string[]): string => inputs.reduce((a, b) => (b.length > a.length ? b : a), '');

const matchOf = (m: RegExpExecArray | null): UserMatch | null => (m === null ? null : { index: m.index, text: m[0] });

/** What the worker is handed to match: groups of strings for `someEach`, strings for the rest. */
type Request =
  | { op: 'someEach'; inputs: readonly (readonly string[])[] }
  | { op: 'test' | 'exec' | 'some'; inputs: readonly string[] };

const TIMED_OUT = Symbol('timed out');

/** The shared word once the worker is up, before any request: requests count from it. */
const STARTED = 1;

/** The shared word a worker leaves as it exits, whatever ended it but a terminate: it answers no more. */
const EXITED = -1;

/** Patterns the worker keeps compiled: one more, and all are dropped. */
const WORKER_KEPT = 16;

/**
 * The worker: compiles each request's pattern (WORKER_KEPT kept) and answers on the request's own port — the
 * answers and how long they took, or what the engine threw — then sets the shared word the caller waits on to the
 * request's number. CommonJS source, evaluated: no file to resolve from src/ or dist/.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const word = new Int32Array(workerData);
const kept = new Map();
const flip = (value) => { Atomics.store(word, 0, value); Atomics.notify(word, 0); };
process.on('exit', () => flip(${EXITED}));
flip(${STARTED});
parentPort.on('message', ({ port, seq, op, source, flags, inputs }) => {
  const began = performance.now();
  try {
    const key = flags + '/' + source;
    let re = kept.get(key);
    if (re === undefined) {
      if (kept.size >= ${WORKER_KEPT}) kept.clear();
      re = new RegExp(source, flags);
      kept.set(key, re);
    }
    const seen = new Map();
    const once = (s) => {
      if (!seen.has(s)) seen.set(s, re.test(s));
      return seen.get(s);
    };
    const answers = op === 'test' ? inputs.map((s) => re.test(s)) : op === 'some' ? [inputs.some((s) => re.test(s))]
      : op === 'someEach' ? inputs.map((group) => group.some(once)) : inputs.map((s) => {
      const m = re.exec(s);
      return m === null ? null : { index: m.index, text: m[0] };
    });
    port.postMessage({ answers, ms: performance.now() - began });
  } catch (e) {
    port.postMessage({ error: String(e && e.message), name: String(e && e.name) });
  }
  port.close();
  flip(seq);
});
`;

interface Running {
  readonly worker: Worker;
  readonly word: Int32Array;
  /** The number of the last request sent. */
  sent: number;
}

let running: Running | undefined;

/**
 * Wait until the shared word is `value`, or EXITED, for at most `ms`; the word as the wait ends. A worker's late
 * number for an earlier request wakes the wait and it waits on. Timed on the process's real clock, as Atomics.wait
 * is: the suite's faked `performance` (tests/helpers/virtual-time.ts) could neither stretch nor end it.
 */
const waitFor = (word: Int32Array, value: number, ms: number): number => {
  const until = realNow() + ms;
  for (;;) {
    const now = Atomics.load(word, 0);
    const left = until - realNow();
    if (now === value || now === EXITED || left <= 0) return now;
    Atomics.wait(word, 0, now, left);
  }
};

const realNow = (): number => Number(process.hrtime.bigint()) / 1e6;

function started(): Running {
  if (running !== undefined) return running;
  const word = new Int32Array(new SharedArrayBuffer(4));
  // No execArgv of the parent's: a loader it was started with (`--import tsx`) would start in the worker too,
  // waiting on the thread this blocks. V8's own flags are the process's, so the worker's engine is the caller's.
  const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: word.buffer, execArgv: [] });
  worker.unref();
  // A worker that fails or exits is gone: the next call starts another. Listened to, its error is no uncaught one that
  // would end the server.
  const gone = (): void => {
    if (running?.worker === worker) running = undefined;
  };
  worker.on('error', gone);
  worker.on('exit', gone);
  if (waitFor(word, STARTED, workerStartMs) !== STARTED) {
    void worker.terminate();
    throw new RegexWorkerError(`the pattern worker did not start within ${workerStartMs} ms`);
  }
  running = { worker, word, sent: STARTED };
  return running;
}

/** The worker running now, if any: for tests/util/user-regex.test.ts to see which one answers, and to make one fail. */
export const runningWorker = (): Worker | undefined => running?.worker;

/**
 * `request` of `source`, in the worker, waiting at most what is left of `budget` and taking from it what the matches
 * took; TIMED_OUT past it (the worker terminated). A worker that exits before it answers throws RegexWorkerError: no
 * timeout, the pattern was not what stopped it.
 */
function inWorker(
  { op, inputs }: Request,
  source: string,
  flags: string,
  budget: MatchBudget,
): unknown[] | typeof TIMED_OUT {
  const now = started();
  const { worker, word } = now;
  const seq = (now.sent += 1);
  const { port1, port2 } = new MessageChannel();
  worker.postMessage({ port: port2, seq, op, source, flags, inputs }, [port2]);
  // The worker posts its reply before it sets the word: a reply there is an answer, however late the wake.
  const ended = waitFor(word, seq, budget.remainingMs);
  const reply = receiveMessageOnPort(port1);
  port1.close();
  if (reply === undefined) {
    // Terminated, not awaited: V8 stops a running match at its next interrupt check, and the next call starts anew.
    running = undefined;
    void worker.terminate();
    if (ended === EXITED) throw new RegexWorkerError('the pattern worker exited before it answered');
    budget.remainingMs = 0;
    return TIMED_OUT;
  }
  const answer = reply.message as { answers: unknown[]; ms: number } | { error: string; name: string };
  if ('answers' in answer) {
    budget.remainingMs -= answer.ms;
    return answer.answers;
  }
  throw new RegexEngineError(answer.error, answer.name);
}
