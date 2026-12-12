import { z } from 'zod';
import type { Point, Selector, UiNode } from '../adapters/types.js';
import { errorMessage } from '../util/error-message.js';
import { matchBudget, userRegex, type UserRegex } from '../util/user-regex.js';
import { SELECTOR_FIELDS, type ElementSpec } from './element-spec.js';
import { rectCentre } from './geometry.js';
import { printedText } from './masked-value.js';

/**
 * Selector syntax (ARCHITECTURE.md §3): whitespace-separated conditions, all must match.
 *   id:login_pin_field
 *   text:"Continue"
 *   role:button label~"Pay.*"
 *
 * Fields: id, text, role, label, value.
 *   `:` exact match (case-sensitive). `~` regex match (unanchored).
 *   `text` matches against label OR value; the others match their own field.
 *   A label or value is matched as averi prints it (`fieldValues`), a masked reading all bullets.
 * Values with spaces must be double-quoted. Conditions are separated by any
 * whitespace (a tab or a newline as a space).
 */

type Field = 'id' | 'text' | 'role' | 'label' | 'value';

/** One condition; a `re` one carries its pattern, compiled once at parse for every node it is tested on. */
type Condition =
  | { readonly field: Field; readonly op: 'eq'; readonly value: string }
  | { readonly field: Field; readonly op: 're'; readonly value: string; readonly re: UserRegex };

const CONDITION_RE = /(id|text|role|label|value)([:~])(?:"([^"]*)"|(\S+))/gy;

/**
 * The selector's conditions, or a throw saying why it has none: the grammar (with the quoting hint when spaces are
 * the defect), or a `~` value that does not compile, named as written. Every regex is compiled here, whatever the
 * other conditions, so a bad one is refused even when no node would ever reach it.
 */
export function parseSelector(selector: Selector): Condition[] {
  const input = selector.trim();
  if (input === '') throw new Error('Empty selector');

  const conditions: Condition[] = [];
  let pos = 0;
  let end = 0; // where the last condition ended, before the whitespace after it
  while (pos < input.length) {
    CONDITION_RE.lastIndex = pos;
    const match = CONDITION_RE.exec(input);
    if (!match) {
      throw new Error(
        `Invalid selector at "${input.slice(pos)}" — expected field:value or field~"regex" ` +
          `(fields: id, text, role, label, value)${unquotedSpaceHint(conditions, input.slice(end, pos), input.slice(pos))}`,
      );
    }
    const field = match[1] as Field;
    const value = match[3] ?? match[4];
    conditions.push(match[2] === ':' ? { field, op: 'eq', value } : { field, op: 're', value, re: compiled(match[0], value) });
    pos = end = CONDITION_RE.lastIndex;
    while (/\s/.test(input.charAt(pos))) pos++;
  }
  return conditions;
}

/**
 * `value` compiled as the matcher tests it (no flags, under util/user-regex.ts's bound), or a throw of the engine's
 * diagnosis ("Invalid regular expression: /Pay (/: Unterminated group") naming `written`, the condition as the selector
 * spells it.
 */
function compiled(written: string, value: string): UserRegex {
  try {
    return userRegex(value);
  } catch (e) {
    throw new Error(`${errorMessage(e)} — in the selector's ${written}`);
  }
}

/**
 * A string field that IS a selector, refused where the arguments are parsed with parseSelector's own words (zod's path
 * naming the field), as util/regex.ts#regexSource refuses a pattern: unrefined, a handler would bind a device and read
 * a tree before the selector threw. `orEmpty` for ui_snapshot's filter, where "" is no filter. A refinement, not a
 * new type: the JSON schema an MCP client lists is the plain string's, byte for byte.
 */
export const selectorString = ({ orEmpty = false } = {}): z.ZodEffects<z.ZodString> =>
  z.string().superRefine((selector, ctx) => {
    if (orEmpty && selector === '') return;
    try {
      parseSelector(selector);
    } catch (e) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: errorMessage(e) });
    }
  });

/**
 * `text:SIGN IN` parses `text:SIGN` and then fails at `IN` — the error would
 * name the second word, not the rule (measured 2026-09-17: three dead device
 * calls before the caller guessed the quoting). Spell out the rule and the
 * probable fix — but ONLY when spaces are the defect: for `bogus:x` the true
 * diagnosis is the field list, and a lecture about quoting would steer past it.
 */
function unquotedSpaceHint(parsed: Condition[], gap: string, rest: string): string {
  const last = parsed.at(-1);
  if (!last || /^\S+[:~]/.test(rest)) return ''; // the rest is itself a (mis-spelled?) condition
  if (gap === '') return ''; // no whitespace before the rest (`text:"a"b`): spaces are not the defect
  const rule = '. A value containing spaces must be double-quoted: text:"Sign in" (exact) or text~"Sign in" (regex)';
  const op = last.op === 're' ? '~' : ':';
  // Take the leftover words up to the next condition, each with the
  // whitespace before it as written (`gap` before the first; a tab stays a
  // tab), so the suggestion is the whole value and copy-pasteable.
  const tokens = rest.split(/(\s+)/); // a word at every even index, the whitespace before it at the odd one below
  let whole = last.value;
  for (let i = 0; i < tokens.length && !/^\S+[:~]/.test(tokens[i]); i += 2) whole += (i === 0 ? gap : tokens[i - 1]) + tokens[i];
  // The grammar has no escape inside "…" (CONDITION_RE: "([^"]*)"), so a value
  // with a double quote cannot be written at all — say that instead of
  // suggesting a string the parser would reject. Any other value is quoted
  // as it stands, with no escaping: the parser reads a backslash as the
  // value's own.
  if (whole.includes('"')) {
    return `${rule} — the value contains a double quote, which this grammar cannot express; match a distinctive part of it with ${last.field}~"…" instead`;
  }
  return `${rule} — did you mean ${last.field}${op}"${whole}"?`;
}

/**
 * What a condition on `field` reads of `node`. A label or value is read as averi prints it (ADR 0043, the A157 and A189
 * amendments; backlog A180): a reading masked-value.ts#isMaskedReading names — an input's reading masked in part, a
 * secure one with no bullet — all bullets (masked-value.ts#printedText), so a `value:` copied from ui_snapshot selects
 * the field in every tool, and no selector probes what the bullets hide (`value~"^S"`). The node matched is the read
 * one: a fill compares its text as read.
 */
function fieldValues(node: UiNode, field: Field): (string | null)[] {
  switch (field) {
    case 'id':
      return [node.identifier];
    case 'text':
      return [printedText(node, node.label), printedText(node, node.value)];
    case 'role':
      return [node.role];
    case 'label':
      return [printedText(node, node.label)];
    case 'value':
      return [printedText(node, node.value)];
  }
}

/**
 * A node's label and value, those it has, as a `text` condition reads them (`fieldValues`): a masked reading as printed
 * (ui-tree/masked-value.ts#printedText), so whatever compares a node's text through it reads what a selector reads.
 */
export const textsOf = (node: UiNode): string[] => fieldValues(node, 'text').filter((v): v is string => v !== null);

/** The strings of `field` a condition on it reads, of `node`, in `fieldValues`' order. */
const valuesOf = (node: UiNode, field: Field): string[] =>
  fieldValues(node, field).filter((v): v is string => v !== null);

/**
 * Each node under `root` that every condition holds of. One walk keeps the nodes every `eq` condition and every `re`
 * condition on the linear engine holds of; each `re` condition off it then tests, in one worker call
 * (util/user-regex.ts#UserRegex.someEach), the strings of the nodes still kept, each distinct string at most once, and
 * keeps those it holds of. A node's strings are tested in order and the first that matches decides it, so a `text`
 * condition never runs the pattern on a value after a label that matched. A node at a time, each a worker round trip,
 * a 1500-node tree took 32–36 ms, and twenty nodes each near the budget held the server for 1.4 s with no throw;
 * testing every node's string first, an `id:` that leaves one node still ran the pattern on every other label in the
 * tree (ADR 0048). The calls of one resolution share one MatchBudget.
 */
function findMatching(root: UiNode, conditions: Condition[]): UiNode[] {
  const holdsOf = (node: UiNode, field: Field, holds: (v: string) => boolean): boolean =>
    fieldValues(node, field).some((v) => v !== null && holds(v));
  type InWorker = Extract<Condition, { op: 're' }>;
  const inWorker = conditions.filter((cond): cond is InWorker => cond.op === 're' && !cond.re.linear);
  let found: UiNode[] = [];
  const walk = (node: UiNode) => {
    const matches = conditions.every(
      (cond) =>
        inWorker.includes(cond as InWorker) ||
        holdsOf(node, cond.field, cond.op === 'eq' ? (v) => v === cond.value : (v) => cond.re.test(v)),
    );
    if (matches) found.push(node);
    node.children.forEach(walk);
  };
  walk(root);
  const budget = matchBudget();
  for (const cond of inWorker) {
    if (found.length === 0) break;
    const held = cond.re.someEach(found.map((node) => valuesOf(node, cond.field)), budget);
    found = found.filter((_, i) => held[i]);
  }
  return found;
}

export function findAll(root: UiNode, selector: Selector): UiNode[] {
  return findMatching(root, parseSelector(selector));
}

/**
 * The structured spec as conditions — the SAME matcher the selector grammar
 * uses, so `text` means label-or-value in both forms by construction rather
 * than by two bodies agreeing. Every field is an exact match (`eq`): the spec
 * has no regex form, and `text: "Pay.*"` is the literal string. Built as
 * conditions directly, never by serializing the spec into a selector string —
 * the grammar has no escape inside `"…"`, so a value containing a double
 * quote could not be written at all (a 2026-10-04 probe: 120 of 512 specs).
 * Iterating SELECTOR_FIELDS means a payload carrying non-selector keys
 * (`value`, `timeout` on a fill/tap step) is ignored, and a field
 * added to the spec schema is matched here with no edit.
 */
function conditionsOf(spec: ElementSpec): Condition[] {
  const conditions: Condition[] = [];
  for (const field of SELECTOR_FIELDS) {
    const value = spec[field];
    if (value !== undefined) conditions.push({ field, op: 'eq', value });
  }
  return conditions;
}

/**
 * Exact-match element lookup; `text` matches label or value (selector
 * semantics). This IS the selector matcher over `conditionsOf(spec)`, not a
 * second matcher over the same fields that is one edit away from disagreeing,
 * pinned against the definition itself in tests/ui-tree/selectors.test.ts. At
 * the type's edge, a runtime `null` field matches nothing; the zod string
 * schemas make such a spec unreachable.
 */
export function findBySpec(root: UiNode, spec: ElementSpec): UiNode[] {
  return findMatching(root, conditionsOf(spec));
}

/**
 * What a caller points at: a selector string (the MCP tools' vocabulary,
 * `'id:login_button'`) or an ElementSpec (the flow descriptors'). Resolution
 * is the same either way; only the lookup differs. Here, with the two
 * lookups, because a miss (miss.ts) asks of the target too.
 */
export type Target = Selector | ElementSpec;

/** Every match, unfiltered — interact/resolve.ts#preferred is the policy over them. */
export const findTarget = (tree: UiNode, target: Target): UiNode[] =>
  typeof target === 'string' ? findAll(tree, target) : findBySpec(tree, target);

/** A node with area — one a tap may act on. */
export const hasArea = (node: UiNode): boolean => node.rect.width > 0 && node.rect.height > 0;

/** The matches a tap may act on and a reply may name: those with area — a zero-area node is never a target. */
export const withArea = (found: readonly UiNode[]): UiNode[] => found.filter(hasArea);

/**
 * The id a target names ALONE — one exact `id` and nothing else (`id:"x"`, `{ id: x }`) — or undefined. Only then is
 * "no tree read held a match" a statement about the id (miss.ts's `noIdListed`, `idUnlisted`): the fields AND
 * (`findMatching`), so `{ id, text }` misses with the id in every read when the text is what never matched; and a
 * regex id (`id~"…"`) names no one id.
 */
export function soleIdOf(target: Target): string | undefined {
  const conditions = typeof target === 'string' ? parseSelector(target) : conditionsOf(target);
  const [only, ...more] = conditions;
  return more.length === 0 && only?.field === 'id' && only.op === 'eq' ? only.value : undefined;
}

/**
 * Roles a user can operate. Used to disambiguate selectors that also match
 * decorative text (e.g. on iOS a field's title and error label share the
 * field's accessibilityIdentifier).
 */
export const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  'button',
  'textfield',
  'switch',
  'checkbox',
  'radiobutton',
  'slider',
]);

export const isInteractive = (node: UiNode): boolean => INTERACTIVE_ROLES.has(node.role);

/**
 * Pick a single target from multiple matches: when exactly one is interactive,
 * that is the one the author meant. Returns undefined when still ambiguous.
 */
export function preferInteractive(nodes: UiNode[]): { node: UiNode; note: string } | undefined {
  const interactive = nodes.filter(isInteractive);
  if (interactive.length !== 1) return undefined;
  const chosen = interactive[0];
  return {
    node: chosen,
    note: `${nodes.length} matches; picked the only interactive one (${chosen.role})`,
  };
}

/** Center of the node's rect — where taps land (geometry.ts#rectCentre, rounded as a tap is sent). */
export function tapPoint(node: UiNode): Point {
  return rectCentre(node.rect);
}
