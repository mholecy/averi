import { z } from 'zod';
import type { Point, Selector, UiNode } from '../adapters/types.js';
import { errorMessage } from '../util/error-message.js';
import { matchBudget, userRegex, type UserRegex } from '../util/user-regex.js';
import { SELECTOR_FIELDS, type ElementSpec } from './element-spec.js';
import { rectCentre } from './geometry.js';
import { printedText } from './masked-value.js';

/**
 * `:` matches exactly, `~` by an unanchored regex; `text` is the label OR the value; a value with spaces is
 * double-quoted; every condition must hold.
 */

type Field = 'id' | 'text' | 'role' | 'label' | 'value';

type Condition =
  | { readonly field: Field; readonly op: 'eq'; readonly value: string }
  | { readonly field: Field; readonly op: 're'; readonly value: string; readonly re: UserRegex };

const CONDITION_RE = /(id|text|role|label|value)([:~])(?:"([^"]*)"|(\S+))/gy;

export function parseSelector(selector: Selector): Condition[] {
  const input = selector.trim();
  if (input === '') throw new Error('Empty selector');

  const conditions: Condition[] = [];
  let pos = 0;
  let end = 0;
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

function compiled(written: string, value: string): UserRegex {
  try {
    return userRegex(value);
  } catch (e) {
    throw new Error(`${errorMessage(e)} — in the selector's ${written}`);
  }
}

/** A refinement, not a new type: the JSON schema an MCP client lists stays a plain string's. */
export const selectorString = ({ orEmpty = false } = {}): z.ZodEffects<z.ZodString> =>
  z.string().superRefine((selector, ctx) => {
    if (orEmpty && selector === '') return;
    try {
      parseSelector(selector);
    } catch (e) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: errorMessage(e) });
    }
  });

/** A field name and a value: a time (10:30), a URL or a word that ends in a colon belongs to the value before it. */
const UNKNOWN_CONDITION = /^[A-Za-z][\w.-]*[:~](?=\S)(?!\/\/)/;

/** Only when spaces are the defect: for `bogus:x` a hint on quoting would steer past the field list. */
function unquotedSpaceHint(parsed: Condition[], gap: string, rest: string): string {
  const last = parsed.at(-1);
  if (!last || UNKNOWN_CONDITION.test(rest)) return '';
  if (gap === '') return '';
  const rule = '. A value containing spaces must be double-quoted: text:"Sign in" (exact) or text~"Sign in" (regex)';
  const op = last.op === 're' ? '~' : ':';
  const tokens = rest.split(/(\s+)/); // words at even indexes, the whitespace before each at the odd one below
  let whole = last.value;
  for (let i = 0; i < tokens.length && !UNKNOWN_CONDITION.test(tokens[i]); i += 2) whole += (i === 0 ? gap : tokens[i - 1]) + tokens[i];
  // The grammar has no escape inside quotes, so such a value cannot be written at all.
  if (whole.includes('"')) {
    return `${rule} — the value contains a double quote, which this grammar cannot express; match a distinctive part of it with ${last.field}~"…" instead`;
  }
  return `${rule} — did you mean ${last.field}${op}"${whole}"?`;
}

/** As averi prints them, so no selector probes what a masked reading's bullets hide (ADR 0043). */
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

const valuesOf = (node: UiNode, field: Field): string[] =>
  fieldValues(node, field).filter((v): v is string => v !== null);

export const textsOf = (node: UiNode): string[] => valuesOf(node, 'text');

/**
 * A pattern off the linear engine runs in one worker call over the nodes still kept: a call per node is slow, and the
 * budget is shared (ADR 0048).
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

/** Never serialised into a selector string: the grammar has no escape for a double quote. */
function conditionsOf(spec: ElementSpec): Condition[] {
  const conditions: Condition[] = [];
  for (const field of SELECTOR_FIELDS) {
    const value = spec[field];
    if (value !== undefined) conditions.push({ field, op: 'eq', value });
  }
  return conditions;
}

export function findBySpec(root: UiNode, spec: ElementSpec): UiNode[] {
  return findMatching(root, conditionsOf(spec));
}

export type Target = Selector | ElementSpec;

export const findTarget = (tree: UiNode, target: Target): UiNode[] =>
  typeof target === 'string' ? findAll(tree, target) : findBySpec(tree, target);

export const hasArea = (node: UiNode): boolean => node.rect.width > 0 && node.rect.height > 0;

export const withArea = (found: readonly UiNode[]): UiNode[] => found.filter(hasArea);

/** Alone, as a miss of several conditions says nothing of the id. */
export function soleIdOf(target: Target): string | undefined {
  const conditions = typeof target === 'string' ? parseSelector(target) : conditionsOf(target);
  const [only, ...more] = conditions;
  return more.length === 0 && only?.field === 'id' && only.op === 'eq' ? only.value : undefined;
}

export const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  'button',
  'textfield',
  'switch',
  'checkbox',
  'radiobutton',
  'slider',
]);

export const isInteractive = (node: UiNode): boolean => INTERACTIVE_ROLES.has(node.role);

/** On iOS a field's title and error label may share the field's identifier. */
export function preferInteractive(nodes: UiNode[]): { node: UiNode; note: string } | undefined {
  const interactive = nodes.filter(isInteractive);
  if (interactive.length !== 1) return undefined;
  const chosen = interactive[0];
  return {
    node: chosen,
    note: `${nodes.length} matches; picked the only interactive one (${chosen.role})`,
  };
}

export function tapPoint(node: UiNode): Point {
  return rectCentre(node.rect);
}
