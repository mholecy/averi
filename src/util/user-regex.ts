import { setFlagsFromString } from 'node:v8';
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { monotonicNow } from './clock.js';

/** A backtracking match would block the whole server: docs/adr/0048-a-users-regex-runs-under-a-time-bound.md */

export const MATCH_BUDGET_MS = 100;

const WORKER_START_MS = 5_000;

let workerStartMs = WORKER_START_MS;

export function setWorkerStartMsForTests(ms: number = WORKER_START_MS): void {
  workerStartMs = ms;
}

const TIMED_OUT_KEPT_MS = 5_000;

type BudgetAtStart = 'whole' | 'shared' | 'spent';

/** No verdict: never to be read as a no-match. */
export class UserRegexError extends Error {}

export class RegexTimeoutError extends UserRegexError {
  constructor(source: string, flags: string, input: string, inputs = 1, budget: BudgetAtStart = 'whole') {
    const on = inputs === 1 ? preview(input) : `one of ${inputs} inputs (the longest: ${preview(input)})`;
    const bound = budget === 'whole' ? `${MATCH_BUDGET_MS} ms` : `what earlier matches had left of the ${MATCH_BUDGET_MS} ms they share`;
    super(
      budget === 'spent'
        ? `the pattern /${source}/${flags} was not run on ${on}: earlier matches had spent the ${MATCH_BUDGET_MS} ms they share, so there is no verdict either way`
        : `the pattern /${source}/${flags} ran past ${bound} on ${on} and was stopped, so there is no ` +
          'verdict either way. A lookahead, a backreference, a long counted repeat or the i flag keeps a pattern off ' +
          "V8's linear engine, where a repeat inside a repeat such as (\\w+\\s?)+ can take exponential time: write it " +
          'without one of them',
    );
    this.name = 'RegexTimeoutError';
  }
}

export class RegexWorkerError extends UserRegexError {
  constructor(message: string) {
    super(message);
    this.name = 'RegexWorkerError';
  }
}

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

export interface UserMatch {
  readonly index: number;
  readonly text: string;
}

export interface MatchBudget {
  remainingMs: number;
}

export const matchBudget = (): MatchBudget => ({ remainingMs: MATCH_BUDGET_MS });

export interface UserRegex {
  readonly source: string;
  readonly flags: string;
  readonly linear: boolean;
  test(input: string): boolean;
  exec(input: string): UserMatch | null;
  matchMap(inputs: Iterable<string>, budget?: MatchBudget): ReadonlyMap<string, boolean>;
  some(inputs: Iterable<string>, budget?: MatchBudget): boolean;
  someEach(groups: Iterable<readonly string[]>, budget?: MatchBudget): boolean[];
  filter(inputs: readonly string[]): boolean[];
}

/**
 * Process-wide. The first lets the `l` flag parse; the second compiles a pattern on its first match, which else
 * backtracks interpreted, about ten times slower. A flag that turns a tier off can crash the running process.
 * docs/adr/0048-a-users-regex-runs-under-a-time-bound.md
 */
const V8_FLAGS = ['--enable-experimental-regexp-engine', '--regexp-tier-up-ticks=0'];
for (const flag of V8_FLAGS) setFlagsFromString(flag);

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

const compiled = new Map<string, UserRegex>();
const COMPILED_KEPT = 256;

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
  // Only a single input stopped on a whole budget is kept: which input of a batch ran long is not known.
  const timedOut = new Map<string, number>();
  const expire = (): void => {
    const now = monotonicNow();
    for (const [input, until] of timedOut) if (until <= now) timedOut.delete(input);
  };
  const stoppedBefore = (inputs: readonly string[]): string | undefined => {
    expire();
    return inputs.find((input) => timedOut.has(input));
  };
  const run = <T>(request: Request, inputs: readonly string[], budget: MatchBudget): T[] => {
    const stopped = stoppedBefore(inputs);
    if (stopped !== undefined) throw new RegexTimeoutError(source, flags, stopped);
    const atStart: BudgetAtStart = budget.remainingMs >= MATCH_BUDGET_MS ? 'whole' : budget.remainingMs > 0 ? 'shared' : 'spent';
    const answer = atStart === 'spent' ? TIMED_OUT : inWorker(request, source, flags, budget);
    if (answer !== TIMED_OUT) return answer as T[];
    if (inputs.length === 1 && atStart === 'whole') {
      if (timedOut.size >= TIMED_OUT_KEPT) timedOut.clear();
      timedOut.set(inputs[0], monotonicNow() + TIMED_OUT_KEPT_MS);
    }
    throw new RegexTimeoutError(source, flags, longest(inputs), inputs.length, atStart);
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
    some: (inputs, budget = matchBudget()) => {
      const distinct = [...new Set(inputs)];
      const stopped = stoppedBefore(distinct);
      const rest = distinct.filter((input) => !timedOut.has(input));
      if (rest.length > 0 && run<boolean>({ op: 'some', inputs: rest }, rest, budget)[0]) return true;
      if (stopped !== undefined) throw new RegexTimeoutError(source, flags, stopped);
      return false;
    },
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

const TIMED_OUT_KEPT = 64;

const longest = (inputs: readonly string[]): string => inputs.reduce((a, b) => (b.length > a.length ? b : a), '');

const matchOf = (m: RegExpExecArray | null): UserMatch | null => (m === null ? null : { index: m.index, text: m[0] });

type Request =
  | { op: 'someEach'; inputs: readonly (readonly string[])[] }
  | { op: 'test' | 'exec' | 'some'; inputs: readonly string[] };

const TIMED_OUT = Symbol('timed out');

const STARTED = 1;

const EXITED = -1;

const WORKER_KEPT = 16;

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
  sent: number;
}

let running: Running | undefined;

/** On the real clock, as Atomics.wait is: the tests fake `performance`. */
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
  // None of the parent's execArgv: a loader (`--import tsx`) would start in the worker and wait on the thread this
  // blocks.
  const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: word.buffer, execArgv: [] });
  worker.unref();
  // With no listener the worker's error would be uncaught and end the server.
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

/** Test-only. */
export const runningWorker = (): Worker | undefined => running?.worker;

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
  // The worker posts its reply before it sets the word, so a reply here is an answer even when the wait ran out.
  const ended = waitFor(word, seq, budget.remainingMs);
  const reply = receiveMessageOnPort(port1);
  port1.close();
  if (reply === undefined) {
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
