import { setFlagsFromString } from 'node:v8';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';

/**
 * A regular expression a user wrote — a selector's `field~"…"`, an assert's `match`, an ocr assert's `match` and its
 * OCR fold (verify/ocr-fold.ts#readingMatch), get_logs' `grep` — run under a time bound (ADR 0048).
 *
 * Why: a JS regex runs synchronously on the event loop, and V8's default engine backtracks. An ambiguous pattern on a
 * reading that makes it fail late goes exponential — `^(\w+\s?)+$` on 30 `é` and a `!` took 4.6 s through the OCR
 * fold, `’.*’.*’.*’.*’.*’.*’X` on 150 `'` ran past 60 s — and the whole MCP server, every other tool call included,
 * waits for it. The trigger is in the reading, so no rule on the pattern alone can tell which will.
 *
 * How, exact either way:
 * - A pattern V8's linear engine can run (no lookahead, no backreference, no counted repeat past a few dozen, no `i`
 *   or `u` flag, on Node 22) is compiled with the `l` flag: matched in time linear in the input, same answers.
 *   Compiling with `l` is itself the probe — V8 refuses a pattern its linear engine cannot run.
 * - Any other runs in a worker thread, the caller blocked on Atomics.wait for at most MATCH_BUDGET_MS; past it the
 *   worker is terminated and the match throws RegexTimeoutError. A timed-out match has no verdict: never a no-match,
 *   never evidence of absence.
 *
 * Every user pattern compiles here (tests/util/user-regex.test.ts's source scan refuses a `new RegExp` elsewhere that
 * is not on its list of fixed patterns), so the next feature that takes one inherits the bound.
 */

/** How long one match — or one chunk of a batch (`filter`) — may run off the linear engine before it is stopped. */
export const MATCH_BUDGET_MS = 100;

/** How long the worker may take to start, once per worker: a start is no match, so it is not held to the budget. */
const WORKER_START_MS = 5_000;

/** How many inputs one worker call of `filter` carries: each chunk has the whole budget. */
const FILTER_CHUNK = 1_000;

/** A match of a user's pattern stopped at MATCH_BUDGET_MS: no verdict either way. */
export class RegexTimeoutError extends Error {
  constructor(source: string, flags: string, input: string) {
    super(
      `the pattern /${source}/${flags} ran past ${MATCH_BUDGET_MS} ms on ${preview(input)} and was stopped, ` +
        'so there is no verdict either way. A lookahead, a backreference, a long counted repeat or the i flag keeps ' +
        "a pattern off V8's linear engine, where a repeat inside a repeat such as (\\w+\\s?)+ can take exponential " +
        'time: write it without one of them',
    );
    this.name = 'RegexTimeoutError';
  }
}

const preview = (input: string): string =>
  JSON.stringify(input.length > 80 ? `${input.slice(0, 80)}…` : input) + (input.length > 80 ? ` (${input.length} characters)` : '');

/** One match's place: where it starts and what it matched. */
export interface UserMatch {
  readonly index: number;
  readonly text: string;
}

/** A user's pattern, compiled: every match under the bound. */
export interface UserRegex {
  readonly source: string;
  readonly flags: string;
  /** Whether it ran on the linear engine (true) or runs in the worker under MATCH_BUDGET_MS (false). */
  readonly linear: boolean;
  /** Whether `input` matches. Throws RegexTimeoutError past the budget. */
  test(input: string): boolean;
  /** The first match in `input`, or null. Throws RegexTimeoutError past the budget. */
  exec(input: string): UserMatch | null;
  /** `test` of each input, in order. Throws RegexTimeoutError when a chunk runs past the budget. */
  filter(inputs: readonly string[]): boolean[];
}

// The `l` flag parses only with this flag set. Set at runtime, process-wide; it only lets a pattern ask for the
// linear engine. Where a Node refuses it, `l` stays an invalid flag and every pattern goes to the worker (`linearOf`).
try {
  setFlagsFromString('--enable-experimental-regexp-engine');
} catch {
  // Every pattern runs in the worker.
}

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
    return {
      source,
      flags,
      linear: true,
      test: (input) => linear.test(input),
      exec: (input) => matchOf(linear.exec(input)),
      filter: (inputs) => inputs.map((input) => linear.test(input)),
    };
  }
  // The input a match last timed out on: asked again (a poll re-reading the same text), it throws at once rather
  // than spending another budget.
  let timedOutOn: string | undefined;
  const run = <T>(op: Op, inputs: readonly string[], shown: string): T => {
    if (timedOutOn !== undefined && inputs.includes(timedOutOn)) throw new RegexTimeoutError(source, flags, timedOutOn);
    const answer = inWorker(op, source, flags, inputs);
    if (answer === TIMED_OUT) {
      timedOutOn = inputs.length === 1 ? inputs[0] : shown;
      throw new RegexTimeoutError(source, flags, shown);
    }
    return answer as T;
  };
  return {
    source,
    flags,
    linear: false,
    test: (input) => run<boolean[]>('test', [input], input)[0],
    exec: (input) => run<(UserMatch | null)[]>('exec', [input], input)[0],
    filter: (inputs) => {
      const out: boolean[] = [];
      for (let i = 0; i < inputs.length; i += FILTER_CHUNK) {
        const chunk = inputs.slice(i, i + FILTER_CHUNK);
        out.push(...run<boolean[]>('test', chunk, longest(chunk)));
      }
      return out;
    },
  };
}

/** The longest input of a chunk, named when the chunk times out: the likeliest culprit, and a real input. */
const longest = (inputs: readonly string[]): string => inputs.reduce((a, b) => (b.length > a.length ? b : a), '');

const matchOf = (m: RegExpExecArray | null): UserMatch | null => (m === null ? null : { index: m.index, text: m[0] });

type Op = 'test' | 'exec';

const TIMED_OUT = Symbol('timed out');

/**
 * The worker: compiles each request's pattern (the last one kept) and answers on the request's own port — the answers,
 * or what the engine threw — then flips the shared word the caller waits on. CommonJS source, evaluated: no file to resolve from src/ or dist/.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const word = new Int32Array(workerData);
let kept;
let keptKey;
const done = () => { Atomics.store(word, 0, 1); Atomics.notify(word, 0); };
done();
parentPort.on('message', ({ port, op, source, flags, inputs }) => {
  try {
    const key = flags + '/' + source;
    if (keptKey !== key) {
      kept = new RegExp(source, flags);
      keptKey = key;
    }
    const re = kept;
    port.postMessage({ answers: op === 'test' ? inputs.map((s) => re.test(s)) : inputs.map((s) => {
      const m = re.exec(s);
      return m === null ? null : { index: m.index, text: m[0] };
    }) });
  } catch (e) {
    port.postMessage({ error: String(e && e.message), name: String(e && e.name) });
  }
  port.close();
  done();
});
`;

interface Running {
  readonly worker: Worker;
  readonly word: Int32Array;
}

let running: Running | undefined;

/**
 * Wait until the shared word is no longer 0, for at most `ms`: false when it is still 0. Atomics.wait keeps its own
 * time, so a test's fake clock cannot stretch the wait, and it wakes only on the worker's notify, which follows its 1.
 */
const waitFor = (word: Int32Array, ms: number): boolean => Atomics.wait(word, 0, 0, ms) !== 'timed-out' || Atomics.load(word, 0) !== 0;

function started(): Running {
  if (running !== undefined) return running;
  const word = new Int32Array(new SharedArrayBuffer(4));
  // No execArgv of the parent's: a loader it was started with (`--import tsx`) would start in the worker too, waiting on
  // the thread this blocks. V8's own flags are the process's, so the worker's engine is the caller's.
  const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: word.buffer, execArgv: [] });
  worker.unref();
  if (!waitFor(word, WORKER_START_MS)) {
    void worker.terminate();
    throw new Error(`the pattern worker did not start within ${WORKER_START_MS} ms`);
  }
  running = { worker, word };
  return running;
}

/** `op` of `source` on each input, in the worker, or TIMED_OUT past MATCH_BUDGET_MS (the worker terminated). */
function inWorker(op: Op, source: string, flags: string, inputs: readonly string[]): unknown[] | typeof TIMED_OUT {
  const { worker, word } = started();
  const { port1, port2 } = new MessageChannel();
  Atomics.store(word, 0, 0);
  worker.postMessage({ port: port2, op, source, flags, inputs }, [port2]);
  const answered = waitFor(word, MATCH_BUDGET_MS);
  const reply = answered ? receiveMessageOnPort(port1) : undefined;
  port1.close();
  if (reply === undefined) {
    // Terminated, not awaited: V8 stops a running match at its next interrupt check, and the next call starts anew.
    running = undefined;
    void worker.terminate();
    return TIMED_OUT;
  }
  const answer = reply.message as { answers: unknown[] } | { error: string; name: string };
  if ('answers' in answer) return answer.answers;
  // What the engine threw in the worker — a pattern too large to run overflows its stack — thrown here as it came.
  const error = new Error(answer.error);
  error.name = answer.name;
  throw error;
}
