import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import {
  MATCH_BUDGET_MS,
  RegexEngineError,
  RegexTimeoutError,
  RegexWorkerError,
  UserRegexError,
  matchBudget,
  runningWorker,
  setWorkerStartMsForTests,
  userRegex,
} from '../../src/util/user-regex.js';

/**
 * A user's pattern runs under a time bound (ADR 0048): exact on V8's linear engine where it can run, else in a worker
 * stopped at MATCH_BUDGET_MS with a RegexTimeoutError, never a silent no-match. Bounds here are generous (a loaded
 * machine); the unbounded runs took seconds to minutes (the ADR's table).
 */
const BOUND_MS = 400;

/** Real elapsed milliseconds, whatever clock a test fakes (tests/helpers/virtual-time.ts fakes `performance`). */
const realNow = (): number => Number(process.hrtime.bigint()) / 1e6;

const timed = <T>(fn: () => T): { value: T; ms: number } => {
  const start = realNow();
  const value = fn();
  return { value, ms: realNow() - start };
};

const timedThrow = (fn: () => unknown): { error: unknown; ms: number } => {
  const start = realNow();
  try {
    fn();
  } catch (error) {
    return { error, ms: realNow() - start };
  }
  throw new Error('expected a throw');
};

/** `^(?=e)(\w+\s?)+$` fails on `n` e's and a bang in time doubling with `n`: about 17 ms at 22 on the worker. */
const SLOW = String.raw`^(?=e)(\w+\s?)+$`;
const slowInput = (n: number, tail = '!'): string => `${'e'.repeat(n)}${tail}`;

afterEach(() => {
  vi.useRealTimers();
});

describe('userRegex: the measured blow-ups are bounded (A195)', () => {
  const cases: [string, string, string][] = [
    ['a repeat inside a repeat, failing late', String.raw`^(\w+\s?)+ – \d+$`, 'Prihlasit sa do aplikacie teraz hned – x'],
    ['a repeat inside a repeat, on a bang', String.raw`^(\w+\s?)+$`, `${'e'.repeat(30)}!`],
    ['an alternation of twins written out 27 times', `^${"(?:'|\\x27)".repeat(27)}$`, `${"'".repeat(27)}a`],
    ['seven .* in a row', "'.*'.*'.*'.*'.*'.*'X", "'".repeat(150)],
  ];
  for (const [name, source, input] of cases) {
    it(`${name}: no match, on the linear engine, in well under a second`, () => {
      const re = userRegex(source);
      expect(re.linear).toBe(true);
      const { value, ms } = timed(() => re.test(input));
      expect(value).toBe(false);
      expect(ms).toBeLessThan(BOUND_MS);
    });
  }

  it('a pattern the linear engine cannot run (a lookahead) is stopped at the budget, with no verdict', () => {
    const re = userRegex(String.raw`^(?=e)(\w+\s?)+$`);
    expect(re.linear).toBe(false);
    const input = `${'e'.repeat(30)}!`;
    const { error, ms } = timedThrow(() => re.test(input));
    expect(error).toBeInstanceOf(RegexTimeoutError);
    expect((error as Error).name).toBe('RegexTimeoutError');
    expect((error as Error).message).toBe(
      `the pattern /^(?=e)(\\w+\\s?)+$/ ran past ${MATCH_BUDGET_MS} ms on ${JSON.stringify(input)} and was stopped, so ` +
        'there is no verdict either way. A lookahead, a backreference, a long counted repeat or the i flag keeps a ' +
        "pattern off V8's linear engine, where a repeat inside a repeat such as (\\w+\\s?)+ can take exponential time: " +
        'write it without one of them',
    );
    expect(ms).toBeGreaterThanOrEqual(MATCH_BUDGET_MS - 5);
    expect(ms).toBeLessThan(MATCH_BUDGET_MS + BOUND_MS);
    // Asked again on the same input (a poll's next round): at once, not another budget.
    const again = timedThrow(() => re.test(input));
    expect(again.error).toBeInstanceOf(RegexTimeoutError);
    expect(again.ms).toBeLessThan(MATCH_BUDGET_MS / 2);
    // The worker was replaced: the same pattern on a short input still answers.
    expect(re.test('eee')).toBe(true);
    expect(re.test('abc')).toBe(false);
  });

  it('what the engine throws in the worker is thrown as it came, not as a timeout', () => {
    // Compiles, but too large to run: V8 compiles a pattern lazily, and its first match overflows the stack. At 10,000
    // repeats Node 24 runs it, and Node 20 past the budget.
    const re = userRegex(`(?=a)${'(?:a|b)'.repeat(30_000)}`);
    expect(re.linear).toBe(false);
    const { error, ms } = timedThrow(() => re.test('ab'));
    expect(error).not.toBeInstanceOf(RegexTimeoutError);
    expect(error).toBeInstanceOf(RegexEngineError);
    expect(error).toBeInstanceOf(UserRegexError);
    expect((error as Error).name).toBe('RegexEngineError');
    expect((error as RegexEngineError).engineName).toBe('SyntaxError');
    expect((error as Error).message).toMatch(/: Stack overflow$/);
    expect(ms).toBeLessThan(MATCH_BUDGET_MS);
  });

  it('a case-insensitive grep that blows up is stopped too, naming how many lines and the longest', () => {
    const re = userRegex(String.raw`^(\w+\s?)+$`, 'i');
    expect(re.linear).toBe(false);
    const lines = ['fine', `${'e'.repeat(30)}!`, 'ok'];
    const { error, ms } = timedThrow(() => re.filter(lines));
    expect(error).toBeInstanceOf(RegexTimeoutError);
    expect((error as Error).message).toContain(`ran past ${MATCH_BUDGET_MS} ms on one of 3 inputs (the longest: ${JSON.stringify(lines[1])})`);
    expect(ms).toBeLessThan(MATCH_BUDGET_MS + BOUND_MS);
  });

  // Round 2: a batch's budget is the whole call's, not each input's — twenty inputs each a fifth of the budget or
  // more held the server for well over a second, a node at a time, with no throw.
  it('a batch of slow inputs is stopped at one budget in all, though no input alone would reach it', () => {
    const re = userRegex(SLOW);
    const inputs = Array.from({ length: 20 }, (_, i) => slowInput(22, '!'.repeat(i + 1)));
    const { error, ms } = timedThrow(() => re.matchMap(inputs));
    expect(error).toBeInstanceOf(RegexTimeoutError);
    expect((error as Error).message).toContain('on one of 20 inputs (the longest: ');
    expect(ms).toBeLessThan(MATCH_BUDGET_MS + BOUND_MS);
  });

  it('calls that share a MatchBudget draw on it: what one took is gone for the next, and a spent one throws at once', () => {
    const re = userRegex(SLOW);
    // V8 interprets a pattern's first match in a worker and compiles it after: warmed, the draw below is small.
    re.test('e');
    const budget = matchBudget();
    expect(budget.remainingMs).toBe(MATCH_BUDGET_MS);
    expect(re.matchMap([slowInput(20)], budget).get(slowInput(20))).toBe(false);
    expect(budget.remainingMs).toBeLessThan(MATCH_BUDGET_MS);
    expect(budget.remainingMs).toBeGreaterThan(0);
    budget.remainingMs = 0;
    const worker = runningWorker();
    const { error, ms } = timedThrow(() => re.matchMap(['eee', 'fff'], budget));
    expect(error).toBeInstanceOf(RegexTimeoutError);
    // Of inputs as long as each other, the first is named.
    expect((error as Error).message).toContain('on one of 2 inputs (the longest: "eee")');
    expect(ms).toBeLessThan(MATCH_BUDGET_MS / 2);
    // Spent before the call: no worker was asked, so none was stopped.
    expect(runningWorker()).toBe(worker);
    // Nor is a single input kept as timed out on what was left of a budget: on a whole one, it answers.
    expect(() => re.matchMap(['ggg'], budget)).toThrow(RegexTimeoutError);
    expect(re.test('ggg')).toBe(false);
    // A call handed no budget has a whole one of its own.
    expect(re.matchMap(['eee']).get('eee')).toBe(true);
  });

  it('a batch that timed out keeps none of its inputs as timed out: the longest it named still answers', () => {
    const re = userRegex(String.raw`^(?=x|e)(\w+\s?)+$`);
    const fine = 'x'.repeat(100);
    expect(() => re.filter([fine, slowInput(30)])).toThrow(/one of 2 inputs \(the longest: "x{80}…" \(100 characters\)\)/);
    expect(re.test(fine)).toBe(true);
  });

  it('an input a single match timed out on throws at once for a few seconds, then is matched again', () => {
    useVirtualTime();
    const re = userRegex(String.raw`^(?=e)(\w+\s?)+e$`);
    const input = slowInput(30);
    expect(() => re.test(input)).toThrow(RegexTimeoutError);
    vi.advanceTimersByTime(4_999);
    expect(timedThrow(() => re.test(input)).ms).toBeLessThan(MATCH_BUDGET_MS / 2);
    vi.advanceTimersByTime(1);
    expect(timedThrow(() => re.test(input)).ms).toBeGreaterThanOrEqual(MATCH_BUDGET_MS - 5);
  });

  it('every input a single match timed out on is kept, not only the last', () => {
    const re = userRegex(String.raw`^(?=e)(\w+\s?)+f$`);
    const [a, b] = [slowInput(30), slowInput(31)];
    expect(() => re.test(a)).toThrow(RegexTimeoutError);
    expect(() => re.test(b)).toThrow(RegexTimeoutError);
    expect(timedThrow(() => re.test(a)).ms).toBeLessThan(MATCH_BUDGET_MS / 2);
    expect(timedThrow(() => re.test(b)).ms).toBeLessThan(MATCH_BUDGET_MS / 2);
  });

  it('a worker that fails is replaced on the next call, and its error ends nothing', async () => {
    const re = userRegex('^(?!x)a');
    expect(re.test('a')).toBe(true);
    const worker = runningWorker();
    expect(worker).toBeDefined();
    // One worker answers call after call.
    expect(re.test('b')).toBe(false);
    expect(runningWorker()).toBe(worker);
    // Not events.once: it would reject on the 'error' this test makes.
    const exited = new Promise((resolve) => worker!.once('exit', resolve));
    worker!.postMessage(null); // no request: the worker's handler throws, uncaught there
    await exited;
    expect(runningWorker()).toBeUndefined();
    expect(re.test('a')).toBe(true);
    expect(runningWorker()).not.toBe(worker);
  });

  it('a worker ended from outside, with no error, is replaced on the next call', async () => {
    const re = userRegex('^(?!x)a');
    expect(re.test('a')).toBe(true);
    const worker = runningWorker()!;
    const exited = new Promise((resolve) => worker.once('exit', resolve));
    await worker.terminate();
    await exited;
    expect(runningWorker()).toBeUndefined();
    const { value, ms } = timed(() => re.test('a'));
    expect(value).toBe(true);
    expect(ms).toBeLessThan(MATCH_BUDGET_MS);
    expect(runningWorker()).not.toBe(worker);
  });

  it('a worker that exits while a call waits throws RegexWorkerError at once, and keeps the input as no timeout', async () => {
    const re = userRegex('^(?!x)e');
    expect(re.test('e')).toBe(true);
    const worker = runningWorker()!;
    const exited = new Promise((resolve) => worker.once('exit', resolve));
    worker.postMessage(null); // the worker's handler throws on it, before it reads the request below
    const { error, ms } = timedThrow(() => re.test('eee'));
    expect(error).toBeInstanceOf(RegexWorkerError);
    expect((error as Error).message).toBe('the pattern worker exited before it answered');
    expect((error as Error).name).toBe('RegexWorkerError');
    expect(ms).toBeLessThan(MATCH_BUDGET_MS);
    await exited;
    expect(re.test('eee')).toBe(true);
  });

  it('a worker that does not start within its bound throws RegexWorkerError at once; the next call starts a fresh one', async () => {
    const re = userRegex('^(?!x)a');
    expect(re.test('a')).toBe(true);
    const worker = runningWorker()!;
    const exited = new Promise((resolve) => worker.once('exit', resolve));
    await worker.terminate();
    await exited;
    // A bound of 0 ms: no worker can set its word before the wait looks once.
    setWorkerStartMsForTests(0);
    let failed: { error: unknown; ms: number };
    try {
      failed = timedThrow(() => re.test('a'));
    } finally {
      setWorkerStartMsForTests();
    }
    expect(failed.error).toBeInstanceOf(RegexWorkerError);
    expect((failed.error as Error).message).toBe('the pattern worker did not start within 0 ms');
    expect((failed.error as Error).name).toBe('RegexWorkerError');
    expect(failed.ms).toBeLessThan(MATCH_BUDGET_MS);
    // The worker that did not start is not kept, nor is the input kept as timed out: the next call starts another.
    expect(runningWorker()).toBeUndefined();
    expect(re.test('a')).toBe(true);
    expect(runningWorker()).toBeDefined();
    expect(runningWorker()).not.toBe(worker);
  });

  it("a worker's late number for an earlier request does not end the wait: a call waits for its own", () => {
    const re = userRegex(SLOW);
    expect(re.test('e')).toBe(true);
    // A request sent past userRegex, its number not the next: the worker answers it, and sets the word to it, while
    // the call below waits. That call's own match takes a few ms too, so a wait ended by the stale number finds no
    // answer yet.
    const { port1, port2 } = new MessageChannel();
    runningWorker()!.postMessage({ port: port2, seq: 1_000, op: 'test', source: SLOW, flags: '', inputs: [slowInput(20)] }, [
      port2,
    ]);
    try {
      expect(re.test(slowInput(20, '?'))).toBe(false);
    } finally {
      port1.close();
    }
  });
});

describe('some: whether any input matches, the first that does deciding (A195)', () => {
  it('on the linear engine: in order, false for none and for no input', () => {
    const re = userRegex('^Pay');
    expect(re.linear).toBe(true);
    expect(re.some(['Settings', 'Pay'])).toBe(true);
    expect(re.some(['Settings'])).toBe(false);
    expect(re.some([])).toBe(false);
  });

  it('in the worker: a match before an input that would run long decides; after it, the call is stopped', () => {
    const re = userRegex(SLOW);
    expect(re.test('e')).toBe(true);
    // An input no other test times out on, so none is kept: it would be tried, were it reached.
    const first = timed(() => re.some(['eee', slowInput(30, '%')]));
    expect(first.value).toBe(true);
    expect(first.ms).toBeLessThan(MATCH_BUDGET_MS);
    expect(() => re.some([slowInput(30, '?'), 'eee'])).toThrow(RegexTimeoutError);
    expect(re.some(['fff', 'ggg'])).toBe(false);
    expect(re.some([])).toBe(false);
  });

  it('draws on the budget it is handed, and a spent one throws at once', () => {
    const re = userRegex(SLOW);
    expect(re.test('e')).toBe(true);
    const budget = matchBudget();
    expect(re.some([slowInput(18)], budget)).toBe(false);
    expect(budget.remainingMs).toBeLessThan(MATCH_BUDGET_MS);
    budget.remainingMs = 0;
    expect(() => re.some(['eee'], budget)).toThrow(RegexTimeoutError);
  });

  it('an input kept as timed out is not tried: another that matches decides, and none that does throws at once', () => {
    const re = userRegex(SLOW);
    const kept = slowInput(30, '#');
    expect(() => re.test(kept)).toThrow(RegexTimeoutError);
    expect(re.some([kept, 'eee'])).toBe(true);
    const { error, ms } = timedThrow(() => re.some([kept, 'fff']));
    expect(error).toBeInstanceOf(RegexTimeoutError);
    expect((error as Error).message).toContain(JSON.stringify(kept));
    expect(ms).toBeLessThan(MATCH_BUDGET_MS);
    expect(() => re.some([kept])).toThrow(RegexTimeoutError);
  });
});

describe("a pattern's first match in the worker runs compiled (A196)", () => {
  // V8 interprets a pattern's first match and compiles it only for the next unless its tier-up ticks are 0: SLOW on 20
  // e's took about 45 ms the first time and 4.5 ms after (ADR 0048, the A196 amendment).
  it("a pattern's first call costs the worker about what the same call costs again", () => {
    // A pattern no other test compiles: V8 shares a compiled pattern between RegExps of one source and flags.
    const re = userRegex(`${SLOW}(?:)(?:)(?:)(?:)`);
    expect(re.linear).toBe(false);
    const cost = (): number => {
      const budget = matchBudget();
      expect(re.matchMap([slowInput(20, '#')], budget).get(slowInput(20, '#'))).toBe(false);
      return MATCH_BUDGET_MS - budget.remainingMs;
    };
    const first = cost();
    const again = cost();
    expect(first).toBeLessThan(3 * again);
  });

  it("a pattern whose match on '' would run long answers a reading it decides at once", () => {
    // `(?:a?|b?){26}` backtracks 2^26 ways on '' before the lookahead fails, and matches 'Sign in' at its first place.
    const re = userRegex('(?:a?|b?){26}(?=.)');
    expect(re.linear).toBe(false);
    expect(re.test('Sign in')).toBe(true);
    expect(re.test('Sign in')).toBe(true);
  });
});

describe('its V8 flags, set after the process has run regexps (A206)', () => {
  const moduleFile = join(import.meta.dirname, '../../src/util/user-regex.ts');

  it('are the two ADR 0048 judged safe to set so, and no other file sets one', () => {
    // A flag that turns a tier off crashes on a pattern V8 marked before it (the A206 amendment): a new flag is
    // measured there first. A module Stryker instrumented (scripts/mutation/mutate.ts) is read by the run below.
    const text = readFileSync(moduleFile, 'utf8');
    if (!text.includes('stryMutAct_')) {
      const list = /const V8_FLAGS = (\[[^\]]*\])/.exec(text)?.[1];
      expect(list === undefined ? undefined : (JSON.parse(list.replaceAll("'", '"')) as string[])).toEqual([
        '--enable-experimental-regexp-engine',
        '--regexp-tier-up-ticks=0',
      ]);
    }
    const src = join(import.meta.dirname, '../../src');
    const setting = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((path) => path.endsWith('.ts') && readFileSync(join(src, path), 'utf8').includes('setFlagsFromString'))
      .map((path) => path.split('\\').join('/'));
    expect(setting).toEqual(['util/user-regex.ts']);
  });

  it('a pattern V8 marked for compiling before they are set matches after, as does each engine, with no crash', { timeout: 30_000 }, () => {
    // Under tsx, as the server's tests run it: tsx turns source maps on, so each `new Function` runs Node's own
    // sourceURL pattern — the one `--no-regexp-tier-up` crashed on. Matched once, a pattern is marked for compiling.
    const script = `
      process.setSourceMapsEnabled(true);
      new Function('return 1');
      const marked = /a(b|c)+d/g;
      marked.exec('xabcd' + Math.random());
      const { userRegex } = await import(${JSON.stringify(pathToFileURL(moduleFile).href)});
      new Function('return 2');
      marked.lastIndex = 0;
      const linear = userRegex('ab+c');
      const worker = userRegex('a(?=b)');
      // The ticks at 0: a new pattern's first match costs about what the next does, not ten times (the A196 amendment).
      const slow = new RegExp(${JSON.stringify(SLOW)} + '(?:)');
      const cost = () => {
        const t = performance.now();
        slow.test('e'.repeat(20) + '#');
        return performance.now() - t;
      };
      const first = cost();
      console.log(JSON.stringify([marked.exec('xabcd' + Math.random()) !== null, linear.linear, linear.test('xabbc'),
        worker.linear, worker.test('ab'), first < 3 * cost()]));
    `;
    const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    // A mutation run's active mutant, handed on: the module evaluates in the child, and its flags, set once in this
    // process, would hide a mutant here (scripts/mutation/mutate.ts).
    const mutant = (globalThis as { __stryker__?: { activeMutant?: string } }).__stryker__?.activeMutant;
    const run = spawnSync(process.execPath, ['--import', tsx, '--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 20_000,
      env: mutant === undefined ? process.env : { ...process.env, __STRYKER_ACTIVE_MUTANT__: mutant },
    });
    expect({ status: run.status, signal: run.signal, stdout: run.stdout.trim(), stderr: run.stderr }).toEqual({
      status: 0,
      signal: null,
      stdout: '[true,true,true,false,true,true]',
      stderr: '',
    });
  });
});

describe('someEach: some of each group, in one call (A199)', () => {
  it('on the linear engine: each group in order, false for an empty group and none for no group', () => {
    const re = userRegex('^Pay');
    expect(re.linear).toBe(true);
    expect(re.someEach([['Settings', 'Pay'], ['Settings'], [], ['Payee']])).toEqual([true, false, false, true]);
    expect(re.someEach([])).toEqual([]);
  });

  it("in the worker: a group's match decides it before its input that would run long; a group with none is stopped", () => {
    const re = userRegex(SLOW);
    expect(re.test('e')).toBe(true);
    const slow = slowInput(30, '&');
    const first = timed(() => re.someEach([['eee', slow], ['fff'], [], ['ggg', 'eee']]));
    expect(first.value).toEqual([true, false, false, true]);
    expect(first.ms).toBeLessThan(MATCH_BUDGET_MS);
    expect(() => re.someEach([['eee', slow], [slow, 'eee']])).toThrow(RegexTimeoutError);
    expect(() => re.someEach([['eee'], ['fff', slowInput(30, '=')]])).toThrow(/on one of 3 inputs/);
  });

  it('is one worker call, drawing on the budget it is handed; a spent one throws at once', () => {
    const re = userRegex(SLOW);
    expect(re.test('e')).toBe(true);
    const post = vi.spyOn(runningWorker()!, 'postMessage');
    const budget = matchBudget();
    expect(re.someEach([[slowInput(18)], ['eee'], [slowInput(18), 'fff']], budget)).toEqual([false, true, false]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(budget.remainingMs).toBeLessThan(MATCH_BUDGET_MS);
    budget.remainingMs = 0;
    expect(() => re.someEach([['eee']], budget)).toThrow(RegexTimeoutError);
  });

  it('an input in several groups is tested once: thirty nodes reading one slow text spend its time once', () => {
    const re = userRegex(SLOW);
    expect(re.test('e')).toBe(true);
    // About 8 ms at 21 on the worker (SLOW's note): thirty times would be past the budget.
    const groups = Array.from({ length: 30 }, (_, i) => [`f${i}`, slowInput(21)]);
    expect(re.someEach(groups)).toEqual(groups.map(() => false));
  });

  it('an input kept as timed out is not tried: another in its group decides, and a group with none throws at once', () => {
    const re = userRegex(SLOW);
    const kept = slowInput(30, '+');
    expect(() => re.test(kept)).toThrow(RegexTimeoutError);
    expect(re.someEach([[kept, 'eee'], ['fff']])).toEqual([true, false]);
    const { error, ms } = timedThrow(() => re.someEach([['eee'], [kept, 'fff']]));
    expect(error).toBeInstanceOf(RegexTimeoutError);
    expect((error as Error).message).toContain(JSON.stringify(kept));
    expect(ms).toBeLessThan(MATCH_BUDGET_MS);
    expect(() => re.someEach([[kept]])).toThrow(RegexTimeoutError);
  });

  it('a group whose every input is kept as timed out throws before any worker call', () => {
    const re = userRegex(SLOW);
    const kept = slowInput(30, '~');
    expect(() => re.test(kept)).toThrow(RegexTimeoutError);
    expect(re.test('e')).toBe(true);
    const post = vi.spyOn(runningWorker()!, 'postMessage');
    expect(() => re.someEach([['eee'], [kept, kept]])).toThrow(JSON.stringify(kept));
    expect(post).not.toHaveBeenCalled();
  });

  it('groups with no input answer false without a worker call', () => {
    const re = userRegex(SLOW);
    expect(re.test('e')).toBe(true);
    const post = vi.spyOn(runningWorker()!, 'postMessage');
    post.mockClear(); // the worker may be the one an earlier test spied on, and its spy kept
    expect(re.someEach([[], []])).toEqual([false, false]);
    expect(re.someEach([])).toEqual([]);
    expect(post).not.toHaveBeenCalled();
  });

  it('an input kept as timed out is tried again once its few seconds have passed', () => {
    useVirtualTime();
    const re = userRegex(SLOW);
    const kept = slowInput(30, '^');
    expect(() => re.test(kept)).toThrow(RegexTimeoutError);
    // The worker to watch, started before the time passes: any call after it drops the expired entry itself.
    expect(re.test('e')).toBe(true);
    const post = vi.spyOn(runningWorker()!, 'postMessage');
    post.mockClear();
    vi.advanceTimersByTime(5_000);
    expect(() => re.someEach([[kept]])).toThrow(RegexTimeoutError);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('answers as RegExp does, on either engine', () => {
    const groups = [['Pay', 'Settings'], ['Settings'], ['Payee', 'Pay'], [], ['x', 'Pay']];
    for (const re of [userRegex('^Pay'), userRegex('^(?!x)Pay')]) {
      expect(re.someEach(groups)).toEqual(groups.map((g) => g.some((s) => /^Pay/.test(s))));
    }
  });
});

describe('userRegex answers as RegExp does (A195)', () => {
  const patterns: [string, string][] = [
    ['Sign in', ''],
    ['^Pay', ''],
    [String.raw`Total: \d+(\.\d{2})? EUR$`, ''],
    ["Payee['’]s name", ''],
    [String.raw`^(\w+\s?)+$`, ''],
    ['.*error.*', ''],
    [String.raw`[A-Z][a-z]+ \d{1,3}`, ''],
    [String.raw`^\s*$`, ''],
    ["(?<=')s", ''],
    ['a|b|c', ''],
    [String.raw`\bfoo\b`, ''],
    ['^(?<word>[a-z]+)$', ''],
    ['', ''],
    // Off the linear engine: the worker's answers must be the same.
    ['^(?!Error)', ''],
    [String.raw`(\w)\1`, ''],
    ['x{0,100}y', ''],
    ['sign IN', 'i'],
    ['activitymanager.*9', 'i'],
  ];
  const inputs = [
    'Sign in to your account',
    'Total: 12.50 EUR',
    'Total: 12 EUR',
    'Payee’s name',
    "Payee's name",
    'Settings',
    'Hello world 42',
    'Error: network unavailable',
    'error error',
    '',
    '   ',
    'foo bar',
    'food',
    'it’s',
    "it's",
    'aab',
    'xxxy',
    'SIGN IN',
    'ActivityManager: proc 9',
    'Prihlásiť sa',
  ];

  for (const [source, flags] of patterns) {
    it(`/${source}/${flags}: test, exec and filter equal RegExp's on every input`, () => {
      const re = userRegex(source, flags);
      const plain = new RegExp(source, flags);
      for (const input of inputs) {
        expect(re.test(input), JSON.stringify(input)).toBe(plain.test(input));
        const m = plain.exec(input);
        expect(re.exec(input), JSON.stringify(input)).toEqual(m === null ? null : { index: m.index, text: m[0] });
      }
      expect(re.filter(inputs)).toEqual(inputs.map((input) => plain.test(input)));
    });
  }

  it('routes by what the linear engine runs: lookahead, backreference, a long counted repeat and i are off it', () => {
    expect(userRegex(String.raw`^(\w+\s?)+$`).linear).toBe(true);
    // A lookbehind: on V8 12.4 (Node 22) and 13.6 (Node 24), not on 11.3 (Node 20).
    expect(userRegex("(?<=')s").linear).toBe(Number(process.versions.v8.split('.')[0]) >= 12);
    expect(userRegex('^(?!Error)').linear).toBe(false);
    expect(userRegex(String.raw`(\w)\1`).linear).toBe(false);
    expect(userRegex('x{0,100}y').linear).toBe(false);
    expect(userRegex('sign IN', 'i').linear).toBe(false);
    // The longest counted repeat the linear engine runs, measured on Node 20, 22 and 24: 16.
    expect(userRegex('x{16}').linear).toBe(true);
    expect(userRegex('x{0,16}').linear).toBe(true);
    expect(userRegex('x{17}').linear).toBe(false);
  });

  it('compiles a pattern once: asked again, the same object, among others asked between', () => {
    const a = userRegex('^(?!x)kept');
    expect(userRegex('^(?!x)other')).not.toBe(a);
    expect(userRegex('^(?!x)kept')).toBe(a);
    expect(userRegex('^(?!x)kept', 'i')).not.toBe(a);
  });

  it('a reading of 80 characters is named whole; past 80, its first 80 and its length', () => {
    const re = userRegex(SLOW);
    const at = 'e'.repeat(79) + '!';
    expect(() => re.test(at)).toThrow(`on ${JSON.stringify(at)} and was stopped`);
    const past = 'e'.repeat(80) + '!';
    expect(() => re.test(past)).toThrow(`on ${JSON.stringify(`${'e'.repeat(80)}…`)} (81 characters) and was stopped`);
  });

  it('a pattern that does not compile throws the engine\'s diagnosis, as RegExp does', () => {
    expect(() => userRegex('(')).toThrow(/Invalid regular expression: \/\(\/: Unterminated group/);
  });

  it('refuses the g and y flags: a match carries no state from one input to the next', () => {
    expect(() => userRegex('a', 'g')).toThrow(/no g or y flag/);
    expect(() => userRegex('a', 'y')).toThrow(/no g or y flag/);
  });

  it('a filter of thousands of lines, some repeated, answers every input in order', () => {
    const lines = Array.from({ length: 2_500 }, (_, i) => `line ${i % 2_000} ActivityManager`);
    const re = userRegex(String.raw`9\d* activitymanager`, 'i');
    expect(re.filter(lines)).toEqual(lines.map((l) => /9\d* activitymanager/i.test(l)));
  });

  it('matchMap answers each distinct input once, on either engine', () => {
    for (const re of [userRegex('^Pay'), userRegex('^(?!x)Pay')]) {
      expect([...re.matchMap(['Pay', 'Settings', 'Pay', 'Payee'])]).toEqual([
        ['Pay', true],
        ['Settings', false],
        ['Payee', true],
      ]);
      expect(re.matchMap([]).size).toBe(0);
    }
  });
});

/**
 * Every `new RegExp(` / `RegExp(` in src/ outside util/user-regex.ts compiles a pattern averi itself builds from
 * fixed parts — listed here by file and count with what it compiles. A new one fails until it either goes through
 * util/user-regex.ts#userRegex (a user's pattern) or is added here (a fixed one), so a feature that takes a user's
 * pattern cannot compile it unbounded by forgetting.
 */
describe('every user pattern compiles in util/user-regex.ts (A195)', () => {
  const FIXED: Record<string, number> = {
    'adapters/android-bounds.ts': 1, // BOUNDS_PATTERN
    'adapters/android-wm.ts': 1, // an insets frame, around BOUNDS_PATTERN
    'adapters/discovery.ts': 1, // an adb devices line, from ADB_STATES' keys
    'adapters/failure-text.ts': 5, // home, tmp and volume paths, and the host's folders, escaped
    'adapters/ios-data-container.ts': 1, // a data container's path, around the escaped udid
    'adapters/ios-typing.ts': 2, // what idb and WebDriverAgent refuse to type, from fixed classes
    'adapters/typeable.ts': 1, // not printable ASCII
    'flow/credentials.ts': 4, // a variable name and its ${…} references
    'flow/load.ts': 1, // a .env line
    'ui-tree/masked-value.ts': 3, // a masked reading's bullets
  };
  const src = join(import.meta.dirname, '../../src');
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
    );

  /**
   * A string's `.match(`, `.search(` and `.matchAll(` compile a string argument as a regex. Given a regex literal or a
   * module constant (`BOUNDS_RE`) they run a fixed pattern; given anything else, these do — each a fixed one.
   */
  const HANDED: Record<string, number> = {
    'adapters/android-start.ts': 1, // a start command's diagnosis line, from its READING row
    'adapters/discovery.ts': 1, // a device.plist key, from fixed patterns
    'adapters/typeable.ts': 2, // a typing path's refused characters (`refuses`), fixed classes
  };
  // Comments are not code: a doc naming `new RegExp(match)` compiles nothing. A module Stryker instrumented (a
  // mutation run's sandbox, scripts/mutation/mutate.ts) wraps each argument in its own code: the scan reads the rest.
  const codes = (): [string, string][] =>
    files(src)
      .map((file): [string, string] => [relative(src, file), readFileSync(file, 'utf8')])
      .filter(([path, text]) => path !== 'util/user-regex.ts' && !text.includes('stryMutAct_'))
      .map(([path, text]) => [path, text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')]);
  const counted = (re: RegExp): Record<string, number> =>
    Object.fromEntries(
      codes()
        .map(([path, code]) => [path, (code.match(re) ?? []).length] as const)
        .filter(([, count]) => count > 0),
    );

  it('no file compiles a RegExp from a string but those listed, as many times as listed', () => {
    expect(counted(/\bRegExp\(/g)).toEqual(FIXED);
  });

  it('no file hands .match, .search or .matchAll anything but a regex literal or a constant, but those listed', () => {
    expect(counted(/\.(?:match|search|matchAll)\(\s*(?!\/|[A-Z][A-Z0-9_]*\s*[),])/g)).toEqual(HANDED);
  });
});
