import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MATCH_BUDGET_MS, RegexTimeoutError, userRegex } from '../../src/util/user-regex.js';

/**
 * A user's pattern runs under a time bound (ADR 0048): exact on V8's linear engine where it can run, else in a worker
 * stopped at MATCH_BUDGET_MS with a RegexTimeoutError, never a silent no-match. Bounds here are generous (a loaded
 * machine); the unbounded runs took seconds to minutes (the ADR's table).
 */
const BOUND_MS = 400;

const timed = <T>(fn: () => T): { value: T; ms: number } => {
  const start = performance.now();
  const value = fn();
  return { value, ms: performance.now() - start };
};

const timedThrow = (fn: () => unknown): { error: unknown; ms: number } => {
  const start = performance.now();
  try {
    fn();
  } catch (error) {
    return { error, ms: performance.now() - start };
  }
  throw new Error('expected a throw');
};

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
    expect((error as Error).message).toContain(`ran past ${MATCH_BUDGET_MS} ms`);
    expect((error as Error).message).toContain('no verdict either way');
    expect((error as Error).message).toContain(JSON.stringify(input));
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
    // Compiles, but too large to run: V8 compiles a pattern lazily, and its first match overflows the stack.
    const re = userRegex(`(?=a)${'(?:a|b)'.repeat(10_000)}`);
    expect(re.linear).toBe(false);
    const { error, ms } = timedThrow(() => re.test('ab'));
    expect(error).not.toBeInstanceOf(RegexTimeoutError);
    expect((error as Error).name).toBe('SyntaxError');
    expect((error as Error).message).toMatch(/: Stack overflow$/);
    expect(ms).toBeLessThan(MATCH_BUDGET_MS);
  });

  it('a case-insensitive grep that blows up is stopped too, naming the chunk\'s longest line', () => {
    const re = userRegex(String.raw`^(\w+\s?)+$`, 'i');
    expect(re.linear).toBe(false);
    const lines = ['fine', `${'e'.repeat(30)}!`, 'ok'];
    const { error, ms } = timedThrow(() => re.filter(lines));
    expect(error).toBeInstanceOf(RegexTimeoutError);
    expect((error as Error).message).toContain(JSON.stringify(lines[1]));
    expect(ms).toBeLessThan(MATCH_BUDGET_MS + BOUND_MS);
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
    expect(userRegex("(?<=')s").linear).toBe(true);
    expect(userRegex('^(?!Error)').linear).toBe(false);
    expect(userRegex(String.raw`(\w)\1`).linear).toBe(false);
    expect(userRegex('x{0,100}y').linear).toBe(false);
    expect(userRegex('sign IN', 'i').linear).toBe(false);
  });

  it('a pattern that does not compile throws the engine\'s diagnosis, as RegExp does', () => {
    expect(() => userRegex('(')).toThrow(/Invalid regular expression: \/\(\/: Unterminated group/);
  });

  it('refuses the g and y flags: a match carries no state from one input to the next', () => {
    expect(() => userRegex('a', 'g')).toThrow(/no g or y flag/);
    expect(() => userRegex('a', 'y')).toThrow(/no g or y flag/);
  });

  it('a filter longer than one chunk answers every input, in order', () => {
    const lines = Array.from({ length: 2_500 }, (_, i) => `line ${i} ActivityManager`);
    const re = userRegex(String.raw`9\d* activitymanager`, 'i');
    expect(re.filter(lines)).toEqual(lines.map((l) => /9\d* activitymanager/i.test(l)));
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

  it('no file compiles a RegExp from a string but those listed, as many times as listed', () => {
    const found: Record<string, number> = {};
    for (const file of files(src)) {
      const path = relative(src, file);
      if (path === 'util/user-regex.ts') continue;
      // Comments are not code: a doc naming `new RegExp(match)` compiles nothing.
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const count = (code.match(/\bRegExp\(/g) ?? []).length;
      if (count > 0) found[path] = count;
    }
    expect(found).toEqual(FIXED);
  });
});
