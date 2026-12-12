import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { SELECTOR_FIELDS, type ElementSpec } from '../../src/ui-tree/element-spec.js';
import { findAll, findBySpec, findTarget, hasArea, INTERACTIVE_ROLES, isInteractive, preferInteractive, parseSelector, selectorString, soleIdOf, tapPoint, textsOf, withArea } from '../../src/ui-tree/selectors.js';
import { MATCH_BUDGET_MS, RegexTimeoutError, userRegex } from '../../src/util/user-regex.js';

const node = (partial: Partial<UiNode>): UiNode => ({
  role: 'container',
  label: null,
  identifier: null,
  value: null,
  rect: { x: 0, y: 0, width: 100, height: 50 },
  children: [],
  ...partial,
});

const tree: UiNode = node({
  role: 'container',
  children: [
    node({ role: 'textfield', identifier: 'username_field', value: 'alice' }),
    node({ role: 'button', identifier: 'login_button', label: 'Log in' }),
    node({
      role: 'container',
      children: [
        node({ role: 'button', label: 'Pay now', rect: { x: 20, y: 200, width: 60, height: 40 } }),
        node({ role: 'button', label: 'Pay later' }),
        node({ role: 'text', label: 'Continue' }),
      ],
    }),
  ],
});

describe('parseSelector', () => {
  it('parses a single id condition', () => {
    expect(parseSelector('id:login_button')).toEqual([
      { field: 'id', op: 'eq', value: 'login_button' },
    ]);
  });

  it('parses quoted values with spaces', () => {
    expect(parseSelector('text:"Log in"')).toEqual([{ field: 'text', op: 'eq', value: 'Log in' }]);
  });

  it('parses multiple conditions including regex', () => {
    expect(parseSelector('role:button label~"Pay.*"')).toEqual([
      { field: 'role', op: 'eq', value: 'button' },
      { field: 'label', op: 're', value: 'Pay.*', re: userRegex('Pay.*') },
    ]);
  });

  // A87: compiled at parse, so a bad regex is refused whatever the other conditions — not a bare SyntaxError from
  // the first node the other conditions let through, nor no error at all (a poll to "Timed out … to appear") when
  // they let none through.
  it.each([
    ['alone', 'label~"Pay ("'],
    ['after a condition', 'role:button label~"Pay ("'],
    ['after a condition no node meets', 'id:nope label~"Pay ("'],
    ['before another condition', 'label~"Pay (" role:button'],
    ['unquoted', 'role:button label~Pay('],
  ])('a regex that does not compile is refused at parse, naming the condition as written (%s)', (_, selector) => {
    const written = selector.includes('"') ? 'label~"Pay ("' : 'label~Pay(';
    const pattern = selector.includes('"') ? 'Pay (' : 'Pay(';
    const refusal = `Invalid regular expression: /${pattern}/: Unterminated group — in the selector's ${written}`;
    expect(() => parseSelector(selector)).toThrow(new Error(refusal));
    expect(() => findAll(tree, selector)).toThrow(new Error(refusal));
  });

  it('any whitespace separates conditions, as a space does (a tab, a newline)', () => {
    const both = [
      { field: 'role', op: 'eq', value: 'button' },
      { field: 'label', op: 're', value: 'Pay.*', re: userRegex('Pay.*') },
    ];
    expect(parseSelector('role:button\tlabel~"Pay.*"')).toEqual(both);
    expect(parseSelector('role:button \n\t label~"Pay.*"')).toEqual(both);
  });

  it('the quoting hint keeps the words\' own whitespace and quotes as the grammar reads (no escapes)', () => {
    expect(() => parseSelector('text:SIGN\tIN')).toThrow(/Invalid selector at "IN".*did you mean text:"SIGN\tIN"\?/s);
    expect(() => parseSelector('text:a  b\tc role:button')).toThrow(/did you mean text:"a  b\tc"\?/);
    expect(() => parseSelector('label~\\d+ items')).toThrow(/did you mean label~"\\d\+ items"\?/);
  });

  it('no quoting hint when no whitespace precedes the rest: spaces are not the defect', () => {
    expect(() => parseSelector('text:"a"b')).toThrow(/^Invalid selector at "b" — expected field:value or field~"regex" \(fields: id, text, role, label, value\)$/);
  });

  it('rejects unknown fields and garbage', () => {
    expect(() => parseSelector('bogus:x')).toThrow(/Invalid selector/);
    // The quoting rule is prescribed ONLY when spaces are the defect — an unknown
    // field or garbage gets the field list, not a lecture about quoting.
    expect(() => parseSelector('bogus:x')).not.toThrow(/double-quoted/);
    expect(() => parseSelector('@@@')).not.toThrow(/double-quoted/);
    expect(() => parseSelector('text:a bogus:x')).not.toThrow(/double-quoted/);
    // Measured 2026-09-17: `text:SIGN IN` failed at "IN" and the caller read the
    // second word, not the rule — the error must state the quoting rule and the fix.
    expect(() => parseSelector('text:SIGN IN')).toThrow(
      /Invalid selector at "IN".*must be double-quoted.*did you mean text:"SIGN IN"\?/s,
    );
    expect(() => parseSelector('label~Pay now please')).toThrow(/did you mean label~"Pay now please"\?/);
    expect(() => parseSelector('role:button text:Sign in now')).toThrow(/did you mean text:"Sign in now"\?/);
    expect(() => parseSelector('text:Sign in role:button')).toThrow(/did you mean text:"Sign in"\?/); // stops at the next condition
    // The grammar has no escape inside "…": say so instead of suggesting a string it would reject.
    expect(() => parseSelector('text:a" b')).toThrow(/cannot express; match a distinctive part of it with text~/);
    expect(() => parseSelector('text:a" b')).not.toThrow(/did you mean/);
    expect(() => parseSelector('text:a bogus:x')).not.toThrow(/did you mean/);
    // The quoted exact form was always valid — a3's "correct form is the regex" was wrong.
    expect(parseSelector('text:"SIGN IN"')).toEqual([{ field: 'text', op: 'eq', value: 'SIGN IN' }]);
    expect(() => parseSelector('')).toThrow(/Empty selector/);
  });
});

describe('findAll', () => {
  it('finds by id anywhere in the tree', () => {
    const found = findAll(tree, 'id:login_button');
    expect(found).toHaveLength(1);
    expect(found[0].label).toBe('Log in');
  });

  it('text: matches label or value', () => {
    expect(findAll(tree, 'text:"Log in"')).toHaveLength(1);
    expect(findAll(tree, 'text:alice')[0].identifier).toBe('username_field');
  });

  it('combines role and regex label conditions', () => {
    const found = findAll(tree, 'role:button label~"Pay.*"');
    expect(found.map((n) => n.label)).toEqual(['Pay now', 'Pay later']);
  });

  it('preferInteractive picks the sole interactive node when labels share the id (iOS field convention)', () => {
    // Measured on the payment form: textfield + title label + error label all
    // carry the field's accessibilityIdentifier.
    const shared: UiNode = node({
      children: [
        node({ role: 'textfield', identifier: 'payment.form.amount_input' }),
        node({ role: 'text', identifier: 'payment.form.amount_input', label: 'Amount' }),
        node({ role: 'text', identifier: 'payment.form.amount_input', label: 'Value is too small' }),
      ],
    });
    const preferred = preferInteractive(findAll(shared, 'id:payment.form.amount_input'));
    expect(preferred?.node.role).toBe('textfield');
    expect(preferred?.note).toMatch(/3 matches.*interactive/);
  });

  it('preferInteractive stays undecided when several interactive nodes match', () => {
    const twoButtons: UiNode = node({
      children: [
        node({ role: 'button', identifier: 'dup', label: 'A' }),
        node({ role: 'button', identifier: 'dup', label: 'B' }),
      ],
    });
    expect(preferInteractive(findAll(twoButtons, 'id:dup'))).toBeUndefined();
  });

  it('isInteractive: the roles a user can operate, and no other', () => {
    expect([...INTERACTIVE_ROLES]).toEqual(['button', 'textfield', 'switch', 'checkbox', 'radiobutton', 'slider']);
    for (const role of INTERACTIVE_ROLES) expect(isInteractive(node({ role }))).toBe(true);
    for (const role of ['text', 'container', 'image', '']) expect(isInteractive(node({ role }))).toBe(false);
  });
});

describe('a masked reading is matched as printed (ADR 0043, the A189 amendment, backlog A180)', () => {
  // A hidden Material password (secure, its plain text read, its label repeating it), Android's show-the-last-character
  // field, and a field said plain: every selector reads the first two as ui_snapshot prints them.
  const hidden = node({ role: 'textfield', identifier: 'pw', label: 'Secret42', value: 'Secret42', secure: true });
  const partly = node({ role: 'textfield', identifier: 'pin', label: '•••••t', value: '•••••t', secure: true });
  const plain = node({ role: 'textfield', identifier: 'shown', label: 'Secret42', value: 'Secret42', secure: false });
  // A padded password: uiautomator's label trimmed, its value as dumped.
  const padded = node({ role: 'textfield', identifier: 'padded', label: 'hunter2', value: 'hunter2 ', secure: true });
  const masked = node({ role: 'container', children: [hidden, partly, plain, padded] });
  const ids = (selector: string) => findAll(masked, selector).map((n) => n.identifier);

  it.each([
    ['value:"Secret42"', ['shown']],
    ['text:"Secret42"', ['shown']],
    ['label:"Secret42"', ['shown']],
    ['value~"^S"', ['shown']],
    ['text~"42$"', ['shown']],
    ['value:"••••••••"', ['pw', 'padded']],
    ['label:"••••••••"', ['pw']],
    ['value:"••••••"', ['pin']],
    ['value~"^•+$"', ['pw', 'pin', 'padded']],
    ['label:"hunter2"', []],
    ['label~"^h"', []],
    ['text:"hunter2"', []],
    ['label:"•••••••"', ['padded']],
  ])('%s finds %j', (selector, found) => {
    expect(ids(selector)).toEqual(found);
  });

  it('textsOf: the label and value a `text` condition reads, as printed, those the node has', () => {
    expect(textsOf(hidden)).toEqual(['••••••••', '••••••••']);
    expect(textsOf(partly)).toEqual(['••••••', '••••••']);
    expect(textsOf(plain)).toEqual(['Secret42', 'Secret42']);
    expect(textsOf(node({ label: 'Pay', value: null }))).toEqual(['Pay']);
    expect(textsOf(node({}))).toEqual([]);
  });

  it('the spec form alike, and the node found is the read one, its text as read', () => {
    expect(findBySpec(masked, { text: 'Secret42' })).toEqual([plain]);
    const [found] = findBySpec(masked, { text: '••••••••' });
    expect(found).toBe(hidden);
    expect(found.value).toBe('Secret42');
  });
});

describe('selectorString — the schema a selector argument is checked by', () => {
  it('a selector parseSelector refuses is an issue in its own words; a good one passes', () => {
    expect(selectorString().safeParse('text:"Continue"').success).toBe(true);
    const bad = selectorString().safeParse('nope:x');
    expect(bad.success).toBe(false);
    expect(bad.error?.issues).toHaveLength(1);
    expect(() => parseSelector('nope:x')).toThrow(bad.error?.issues[0].message);
    expect(bad.error?.issues[0].message).not.toBe('');
  });

  it('"" is refused, unless orEmpty: no filter', () => {
    expect(selectorString().safeParse('').success).toBe(false);
    expect(selectorString({ orEmpty: true }).safeParse('').success).toBe(true);
    expect(selectorString({ orEmpty: true }).safeParse('nope:x').success).toBe(false);
  });
});

describe('tapPoint', () => {
  it('returns the rect center', () => {
    const target = findAll(tree, 'label:"Pay now"')[0];
    expect(tapPoint(target)).toEqual({ x: 50, y: 220 });
  });
});

/**
 * findBySpec is derived from the selector matcher (`findMatching(root,
 * conditionsOf(spec))`, eq-only), not a second matcher over the spec's four
 * fields — a second place where "what does `text` mean" could drift. The
 * derivation was proved by a frozen copy of a hand-written matcher run as an
 * oracle (zero differences over 864 specs × 217 nodes); no oracle is kept,
 * because one hard-codes the four fields and so could never pin the claim the
 * derivation makes — "a field added to ElementSpec is matched with no edit".
 * What pins the behaviour is the DEFINITION, stated once here and checked
 * against the same combinatorial tree: a node matches when every field the
 * spec sets equals the node's (`text` against label OR value), never as a
 * regex, and the result is the pre-order filter. The two traps the oracle
 * surfaced stay pinned below: the spec must NEVER be serialized into a
 * selector string (the grammar has no escape for `"`), and `text: 'Pay.*'`
 * is a literal.
 */
const NODE_FIELD: Record<(typeof SELECTOR_FIELDS)[number], (n: UiNode) => (string | null)[]> = {
  id: (n) => [n.identifier],
  role: (n) => [n.role],
  label: (n) => [n.label],
  text: (n) => [n.label, n.value],
};

/** The pre-order filter the definition describes — no selector grammar, no shared code with the implementation. */
function expectedBySpec(root: UiNode, spec: ElementSpec): UiNode[] {
  const found: UiNode[] = [];
  const walk = (n: UiNode) => {
    const ok = SELECTOR_FIELDS.every((f) => spec[f] === undefined || NODE_FIELD[f](n).includes(spec[f] as string));
    if (ok) found.push(n);
    n.children.forEach(walk);
  };
  walk(root);
  return found;
}

/**
 * The same spec written in the selector grammar. The grammar has no escape
 * for `"`, so a value containing one cannot be spelled at all; an empty spec
 * is not a selector (`parseSelector('')` throws). `id:""` IS spellable and
 * is included, so the property covers the empty-string field too.
 */
const selectorFor = (spec: ElementSpec): string | undefined => {
  const parts = SELECTOR_FIELDS.filter((f) => spec[f] !== undefined).map((f) => [f, spec[f] as string] as const);
  if (parts.length === 0 || parts.some(([, v]) => v.includes('"'))) return undefined;
  return parts.map(([f, v]) => `${f}:"${v}"`).join(' ');
};

describe('findBySpec — derived from the selector matcher, pinned against its definition', () => {
  // Every combination of identifier × label × value over values that exercise
  // null, the empty string, regex metacharacters, spaces and a double quote.
  // Every sixth node hangs under the one before it, so an ancestor and its
  // descendant can both match one spec — that is what makes the pre-order
  // half of the assertion below mean something beyond the `{}` case.
  const VALUES = [null, '', 'Pay', 'Pay.*', 'a b', 'say "hi"'] as const;
  const ROLES = ['button', 'text', 'other'] as const;
  const leaves: UiNode[] = [];
  let count = 0;
  for (const identifier of VALUES) {
    for (const label of VALUES) {
      for (const value of VALUES) {
        const n = node({ identifier, label, value, role: ROLES[count % ROLES.length] });
        if (count % 6 === 5) leaves[leaves.length - 1].children.push(n);
        else leaves.push(n);
        count++;
      }
    }
  }
  const combinatorial: UiNode = node({ role: 'container', children: leaves });
  const nested = leaves.filter((l) => l.children.length > 0).length;

  const specValues = [undefined, ...VALUES.filter((v): v is Exclude<typeof v, null> => v !== null)];
  const specs: ElementSpec[] = [];
  for (const id of specValues) {
    for (const text of specValues) {
      for (const role of [undefined, 'button', 'text', ''] as const) {
        for (const label of [undefined, 'Pay', 'Pay.*', 'a b', '', 'say "hi"'] as const) {
          const spec: ElementSpec = {};
          if (id !== undefined) spec.id = id;
          if (text !== undefined) spec.text = text;
          if (role !== undefined) spec.role = role;
          if (label !== undefined) spec.label = label;
          specs.push(spec);
        }
      }
    }
  }

  it(`returns exactly the definition's pre-order filter, by identity, for ${specs.length} specs over ${count + 1} nodes`, () => {
    expect(specs.length).toBeGreaterThan(500);
    expect(nested).toBeGreaterThan(30);
    let nonEmpty = 0;
    let nestedMatches = 0;
    for (const spec of specs) {
      const expected = expectedBySpec(combinatorial, spec);
      const actual = findBySpec(combinatorial, spec);
      if (expected.length > 0) nonEmpty++;
      // A parent and its child both in the result is the order-sensitive case.
      if (expected.some((n, i) => i > 0 && expected[i - 1].children.includes(n))) nestedMatches++;
      expect(actual.length, JSON.stringify(spec)).toBe(expected.length);
      actual.forEach((n, i) => expect(n, JSON.stringify(spec)).toBe(expected[i]));
    }
    // The definition is only worth something if it actually matched things —
    // and matched ancestor+descendant pairs, or pre-order would go unexercised.
    expect(nonEmpty).toBeGreaterThan(100);
    expect(nestedMatches).toBeGreaterThan(10);
  });

  it('finds exactly what the selector grammar finds for the same fields spelled with `:` (no `~`), by identity and in order — for every spec the grammar can spell', () => {
    let checked = 0;
    for (const spec of specs) {
      const selector = selectorFor(spec);
      if (selector === undefined) continue;
      checked++;
      const viaGrammar = findAll(combinatorial, selector);
      const viaSpec = findBySpec(combinatorial, spec);
      expect(viaSpec.length, selector).toBe(viaGrammar.length);
      viaSpec.forEach((n, i) => expect(n, selector).toBe(viaGrammar[i]));
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('a value containing a double quote resolves — the spec is never serialized into the selector grammar', () => {
    expect(() => findBySpec(combinatorial, { text: 'say "hi"' })).not.toThrow();
    expect(findBySpec(combinatorial, { text: 'say "hi"' })).toEqual(expectedBySpec(combinatorial, { text: 'say "hi"' }));
    expect(findBySpec(combinatorial, { text: 'say "hi"' }).length).toBeGreaterThan(0);
    expect(() => findAll(combinatorial, 'text:"say "hi""')).toThrow(/Invalid selector/);
  });

  it('text is a literal, never a regex: `Pay.*` matches the node whose label IS "Pay.*", not every "Pay…"', () => {
    const literal = findBySpec(combinatorial, { text: 'Pay.*' });
    expect(literal.length).toBeGreaterThan(0);
    expect(literal.every((n) => n.label === 'Pay.*' || n.value === 'Pay.*')).toBe(true);
    expect(literal.length).toBeLessThan(findAll(combinatorial, 'text~"Pay.*"').length);
  });

  it('text matches label OR value, exactly as the selector grammar says', () => {
    expect(findBySpec(tree, { text: 'Log in' })).toHaveLength(1);
    expect(findBySpec(tree, { text: 'alice' })[0].identifier).toBe('username_field');
  });

  it('extra, non-selector keys on the payload are ignored (a fill step carries `value`, a tap step `timeout`)', () => {
    const payload = { id: 'username_field', value: 'zzz', timeout: '2s' } as ElementSpec;
    expect(findBySpec(tree, payload)).toEqual(expectedBySpec(tree, { id: 'username_field' }));
    expect(findBySpec(tree, payload)).toHaveLength(1);
  });

  it('DOCUMENTED DEVIATION: a runtime null field matches nothing (the pre-2026-10-04 `===` matched null-fielded nodes); the zod string schemas make it unreachable', () => {
    const nullId = { id: null } as unknown as ElementSpec;
    expect(leaves.some((n) => n.identifier === null), 'the tree has null-id nodes a `===` matcher would return').toBe(true);
    expect(findBySpec(combinatorial, nullId)).toEqual([]);
    const nullText = { text: null } as unknown as ElementSpec;
    expect(leaves.some((n) => n.label === null || n.value === null), 'the tree has null-text nodes a `===` matcher would return').toBe(true);
    expect(findBySpec(combinatorial, nullText)).toEqual([]);
  });

  it('an empty spec matches every node, in pre-order', () => {
    expect(findBySpec(tree, {})).toEqual(expectedBySpec(tree, {}));
    expect(findBySpec(tree, {})[0]).toBe(tree);
  });
});

// A195 (ADR 0048): a selector's `~` pattern runs under util/user-regex.ts's bound.
describe('a selector regex runs under the bound', () => {
  const slow = node({ role: 'text', label: `${'e'.repeat(30)}!` });
  const root = node({ role: 'container', children: [node({ role: 'button', label: 'Pay' }), slow] });

  it('an ambiguous pattern the linear engine runs answers at once: Pay matches, the bang fails late', () => {
    const start = performance.now();
    expect(findAll(root, String.raw`label~"^(\w+\s?)+$"`).map((n) => n.label)).toEqual(['Pay']);
    expect(performance.now() - start).toBeLessThan(400);
  });

  it('one off the linear engine that runs past the bound throws: no "not found" from a stopped match', () => {
    expect(() => findAll(root, String.raw`label~"^(?=e)(\w+\s?)+$"`)).toThrow(RegexTimeoutError);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // A node at a time, each a worker round trip, a 1500-node tree took 32–36 ms off the linear engine (ADR 0048).
  it('a resolution off the linear engine tests the distinct strings of the tree in one call per condition', () => {
    const labels = Array.from({ length: 1_500 }, (_, i) => node({ role: 'text', label: `row ${i % 500}`, value: 'v' }));
    const big = node({ role: 'container', children: labels });
    const re = userRegex('^(?!x)row 4\\d\\d$');
    expect(re.linear).toBe(false);
    const someEach = vi.spyOn(re, 'someEach');
    const test = vi.spyOn(re, 'test');
    const found = findAll(big, String.raw`role:text label~"^(?!x)row 4\d\d$"`);
    expect(found).toHaveLength(300);
    expect(found.every((n) => /^row 4\d\d$/.test(n.label ?? ''))).toBe(true);
    expect(test).not.toHaveBeenCalled();
    expect(someEach).toHaveBeenCalledTimes(1);
    expect([...someEach.mock.calls[0][0]]).toEqual(labels.map((n) => [n.label]));
  });

  // Twenty nodes each a fifth of the budget or more held the server 1.4 s, a node at a time, with no throw.
  it('slow nodes are stopped at one budget for the whole resolution, though no node alone would reach it', () => {
    const many = node({
      role: 'container',
      children: Array.from({ length: 20 }, (_, i) => node({ role: 'text', label: `${'e'.repeat(22)}${'!'.repeat(i + 1)}` })),
    });
    const start = performance.now();
    expect(() => findAll(many, String.raw`label~"^(?=e)(\w+\s?)+$"`)).toThrow(/on one of 20 inputs/);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('regex conditions share the budget: every worker call of a resolution draws on one MatchBudget', () => {
    const tree = node({
      role: 'container',
      children: [1, 2, 3].map((i) => node({ role: 'text', label: `a${i}`, value: `b${i}`, identifier: `c${i}` })),
    });
    const re = userRegex(String.raw`^(?=\w)\w\d$`);
    const someEach = vi.spyOn(re, 'someEach');
    const pattern = String.raw`~"^(?=\w)\w\d$"`;
    expect(findAll(tree, `label${pattern} value${pattern} id${pattern}`)).toHaveLength(3);
    expect(someEach).toHaveBeenCalledTimes(3);
    const budgets = someEach.mock.calls.map(([, budget]) => budget);
    expect(budgets[0]).toBeDefined();
    expect(budgets.every((b) => b === budgets[0])).toBe(true);
    expect(budgets[0]!.remainingMs).toBeLessThan(MATCH_BUDGET_MS);
  });

  it('a worker condition reads only the nodes the other conditions left: an id narrows before a slow label is tried', () => {
    const tree = node({
      role: 'container',
      children: [node({ role: 'text', identifier: 'search', label: 'eee' }), node({ role: 'text', identifier: 'para', label: `${'e'.repeat(30)}!` })],
    });
    const found = findAll(tree, String.raw`id:search label~"^(?=e)(\w+\s?)+$"`);
    expect(found.map((n) => n.identifier)).toEqual(['search']);
  });

  it('a worker condition reads only the nodes an earlier worker condition left', () => {
    const tree = node({
      role: 'container',
      children: [
        node({ role: 'text', label: 'eee', value: 'fff' }),
        node({ role: 'text', label: 'zzz', value: `${'e'.repeat(30)}!` }),
      ],
    });
    const re = userRegex(String.raw`^(?=e)(\w+\s?)+$`);
    const someEach = vi.spyOn(re, 'someEach');
    findAll(tree, String.raw`label~"^(?=e)(\w+\s?)+$" value~"^(?=e)(\w+\s?)+$"`);
    expect(someEach.mock.calls.map(([groups]) => [...groups])).toEqual([[[], ['eee'], ['zzz']], [['fff']]]);
  });

  // A199: a `text` condition reads a node's label and value; the first that matches decides the node, so a value that
  // would run long behind it spends none of the budget, as an assert's `some` does.
  it("a node's value that matches decides it: its other value that would run long is not tried", () => {
    const slowValue = `${'e'.repeat(30)}!`;
    const tree = node({
      role: 'container',
      children: [
        node({ role: 'textfield', label: 'eee', value: slowValue }),
        node({ role: 'text', label: 'fff' }),
        node({ role: 'textfield', label: 'eee', value: 'ggg' }),
      ],
    });
    const start = performance.now();
    const found = findAll(tree, String.raw`text~"^(?=e)(\w+\s?)+$"`);
    expect(found.map((n) => n.value)).toEqual([slowValue, 'ggg']);
    expect(performance.now() - start).toBeLessThan(MATCH_BUDGET_MS);
  });

  it('a node whose only value would run long is still stopped: no "not found" from a stopped match', () => {
    const tree = node({
      role: 'container',
      children: [node({ role: 'textfield', label: 'eee', value: 'fff' }), node({ role: 'text', label: `${'e'.repeat(30)}?` })],
    });
    expect(() => findAll(tree, String.raw`text~"^(?=e)(\w+\s?)+$"`)).toThrow(RegexTimeoutError);
  });
});

describe('findTarget and withArea — a target as a selector string or a spec, and the matches with area (A193)', () => {
  it('a selector string is looked up as a selector, a spec as a spec: the same login button either way', () => {
    const login = tree.children[1];
    expect(findTarget(tree, 'id:login_button')).toEqual([login]);
    expect(findTarget(tree, { id: 'login_button' })).toEqual([login]);
    expect(findTarget(tree, 'label:"Pay now"')).toEqual([tree.children[2].children[0]]);
    expect(findTarget(tree, 'id:nowhere')).toEqual([]);
  });

  it('withArea keeps the matches with area and drops a zero-width or zero-height one, in order', () => {
    const wide = node({ label: 'a' });
    const flat = node({ label: 'b', rect: { x: 0, y: 0, width: 100, height: 0 } });
    const thin = node({ label: 'c', rect: { x: 0, y: 0, width: 0, height: 50 } });
    const last = node({ label: 'd', rect: { x: 5, y: 5, width: 1, height: 1 } });
    expect(withArea([wide, flat, thin, last])).toEqual([wide, last]);
    expect([wide, flat, thin, last].map(hasArea)).toEqual([true, false, false, true]);
    expect(withArea([])).toEqual([]);
  });
});

describe('soleIdOf — the id a target names alone, or none (A193)', () => {
  it('one exact id, as a selector or a spec: that id', () => {
    expect(soleIdOf('id:login_button')).toBe('login_button');
    expect(soleIdOf('id:"a b"')).toBe('a b');
    expect(soleIdOf({ id: 'login_button' })).toBe('login_button');
  });

  it('a regex id, another field, or an id with more: none', () => {
    expect(soleIdOf('id~login')).toBeUndefined();
    expect(soleIdOf('label:login_button')).toBeUndefined();
    expect(soleIdOf({ text: 'login_button' })).toBeUndefined();
    expect(soleIdOf('id:login_button text:Log')).toBeUndefined();
    expect(soleIdOf('text:Log id:login_button')).toBeUndefined();
    expect(soleIdOf({ id: 'login_button', text: 'Log in' })).toBeUndefined();
  });

  it('a spec with no condition: none, and no throw', () => {
    expect(soleIdOf({})).toBeUndefined();
  });
});
