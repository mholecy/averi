import type { SourceKind } from '../corpus.js';
import { BLOCK } from '../differential.js';
import type { GoldenCheck } from '../golden.js';
import { replyKind } from '../../truth/replies.js';
import type { Verb } from './judges.js';
import { decodeXml } from '../../truth/truth.js';

/** Wider than averi's roles on purpose: averi reads idb's `TextArea`, a React Native multiline field, as `other`. */
export const IOS_INPUT_TYPES: ReadonlySet<string> = new Set(['TextField', 'SecureTextField', 'TextView', 'SearchField', 'TextArea']);

/** `key` is the identifier, # and its occurrence in the payload: it names the input across the trees of one capture. */
export interface Input {
  key: string;
  value?: string;
  secure: boolean;
}

export const RUN = 4;

export interface Quote {
  value: string;
  runs: string[];
}

export const runsOf = (value: string): string[] => {
  const cps = [...value];
  return [...new Set(Array.from({ length: Math.max(0, cps.length - RUN + 1) }, (_, i) => cps.slice(i, i + RUN).join('')))];
};

export function quotesIn(reply: string, values: readonly string[]): Quote[] {
  return values.flatMap((value) => {
    const runs = runsOf(value).filter((r) => reply.includes(r));
    return runs.length === 0 ? [] : [{ value, runs }];
  });
}

/**
 * A deliberate copy of src/adapters/android-tree-dialect.ts#normalizeNode's rule: the harness reads the raw tree on its
 * own.
 */
function androidInput(a: Record<string, string>): boolean {
  const cls = (a.class ?? '').split('.').pop() ?? '';
  return (
    cls.endsWith('EditText') ||
    cls.endsWith('AutoCompleteTextView') ||
    ((cls === 'ScrollView' || cls === 'HorizontalScrollView') && a.focusable === 'true' && a['long-clickable'] === 'true')
  );
}

const iosSecure = (o: Record<string, unknown>): boolean =>
  (typeof o.type === 'string' && o.type.replace(/^XCUIElementType/, '') === 'SecureTextField') ||
  o.subrole === 'AXSecureTextField' ||
  (Array.isArray(o.traits) && o.traits.includes('SecureTextField'));

const attrsOf = (tag: string): Record<string, string> => Object.fromEntries([...tag.matchAll(/\s([\w-]+)="([^"]*)"/g)].map((m) => [m[1], decodeXml(m[2])]));

function iosInputNodes(json: unknown): Record<string, unknown>[] {
  const nodes: Record<string, unknown>[] = [];
  const visit = (n: unknown): void => {
    if (n === null || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    const o = n as Record<string, unknown>;
    if ((typeof o.type === 'string' && IOS_INPUT_TYPES.has(o.type.replace(/^XCUIElementType/, ''))) || iosSecure(o)) nodes.push(o);
    Object.values(o).forEach(visit);
  };
  visit(json);
  return nodes;
}

function keyer(): (id: unknown) => string {
  const seen = new Map<string, number>();
  return (id) => {
    const name = typeof id === 'string' ? id : '';
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    return `${name}#${n}`;
  };
}

/** No sentence of averi, nor another sentinel, holds four of these characters in a row. */
export function sentinelOf(n: number): string {
  if (n >= 26) throw new Error(`golden leak: no sentinel for a 27th input of one capture`);
  const c = String.fromCharCode(97 + n);
  return `Zq${c}Xv${c}Kw${c}`;
}

export type SecureMark = 'bullets' | 'none';

export interface Sentinelled {
  payload: string;
  sentinels: Map<string, string>;
  swaps: [string, string][];
}

/**
 * `bullets` is a partly masked reading, as Android's show-the-last-character field holds; `none` a secure reading with
 * no bullet, padded because uiautomator's label is read without the trailing space (docs/adr/0043).
 */
export function sentinelled(payload: string, source: SourceKind, given: ReadonlyMap<string, string> = new Map(), secureMark: SecureMark = 'bullets'): Sentinelled {
  const sentinels = new Map(given);
  const swaps: [string, string][] = [];
  const key = keyer();
  const swap = (k: string, recorded: string | undefined, secure: boolean): string => {
    let s = sentinels.get(k);
    if (s === undefined) {
      s = `${secure && secureMark === 'bullets' ? '••••' : ''}${sentinelOf(sentinels.size)}${secure && secureMark === 'none' ? ' ' : ''}`;
      sentinels.set(k, s);
    }
    if (recorded !== undefined && !swaps.some(([v]) => v === recorded)) swaps.push([recorded, s]);
    return s;
  };
  const recordedOf = (v: unknown, placeholder?: unknown) => (typeof v === 'string' && v !== '' && v !== placeholder ? v : undefined);
  if (source === 'uiautomator') {
    const out = payload.replace(/<node\b[^>]*>/g, (tag) => {
      const a = attrsOf(tag);
      if (!androidInput(a)) return tag;
      const s = swap(key(a['resource-id']), recordedOf(a.text), a.password === 'true');
      return / text="[^"]*"/.test(tag) ? tag.replace(/ text="[^"]*"/, ` text="${s}"`) : tag.replace(/^<node\b/, `<node text="${s}"`);
    });
    return { payload: out, sentinels, swaps };
  }
  const json = JSON.parse(payload) as unknown;
  for (const o of iosInputNodes(json)) {
    if (source === 'wda') o.value = swap(key(o.rawIdentifier), recordedOf(o.value, o.placeholderValue), iosSecure(o));
    else o.AXValue = swap(key(o.AXUniqueId), recordedOf(o.AXValue), iosSecure(o));
  }
  return { payload: JSON.stringify(json), sentinels, swaps };
}

/** As src/ui-tree/selectors.ts#parseSelector spells one. */
const CONDITION = /(?<![\w-])(id|text|role|label|value)([:~])(?:"([^"]*)"|(\S+))/g;

/** Only a whole value is swapped: an expected error that merely holds one keeps it. */
export function swapped<T>(args: T, swaps: readonly (readonly [string, string])[]): T {
  const to = new Map(swaps.map(([from, s]) => [from, s]));
  const inSelector = (v: string): string =>
    v.replace(CONDITION, (whole, field: string, op: string, quoted?: string, bare?: string) => {
      const s = to.get(quoted ?? bare ?? '');
      return op === ':' && ['text', 'label', 'value'].includes(field) && s !== undefined ? `${field}:"${s}"` : whole;
    });
  const visit = (v: unknown): unknown =>
    typeof v === 'string'
      ? (to.get(v) ?? inSelector(v))
      : Array.isArray(v)
        ? v.map(visit)
        : v !== null && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, visit(x)]))
          : v;
  return visit(args) as T;
}

/** WDA's value of an empty field is its placeholder; idb tells no placeholder apart. */
export function inputsIn(payload: string, source: SourceKind): Input[] {
  const key = keyer();
  const input = (k: string, secure: boolean, v: unknown, placeholder?: unknown): Input =>
    typeof v === 'string' && v !== '' && v !== placeholder ? { key: k, value: v, secure } : { key: k, secure };
  if (source === 'uiautomator') {
    return [...payload.matchAll(/<node\b[^>]*>/g)]
      .map(([tag]) => attrsOf(tag))
      .filter(androidInput)
      .map((a) => input(key(a['resource-id']), a.password === 'true', a.text));
  }
  return iosInputNodes(JSON.parse(payload)).map((o) =>
    source === 'wda' ? input(key(o.rawIdentifier), iosSecure(o), o.value, o.placeholderValue) : input(key(o.AXUniqueId), iosSecure(o), o.AXValue),
  );
}

export interface Replied {
  target: string;
  verb: Verb;
  tool: string;
  args: Record<string, unknown>;
  reply: string;
}

export interface Excuse {
  name: string;
  why: string;
  excuses(row: Replied, run: string, input: Input): boolean;
}

const stringsOf = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(stringsOf) : v !== null && typeof v === 'object' ? Object.values(v).flatMap(stringsOf) : [];

export const OWN_ARGUMENTS: Excuse = {
  name: 'own arguments',
  why: "the call's own arguments hold the run: the author's selector or expected text, which a reply shows as written (ADR 0043, A54)",
  excuses: (row, run) => stringsOf(row.args).some((s) => s.includes(run)),
};

function inTreeRead(row: Replied, run: string): boolean {
  if (row.tool !== 'ui_snapshot') return false;
  const [tree] = row.reply.split(BLOCK);
  if (!isJson(tree)) return false;
  return tree.split(run).length === row.reply.split(run).length;
}

/** The bullets alone: a text of any other mask character is judged. */
const ALL_MASKED = /^[•●]+$/;

/** A secure input is not excused: averi prints its reading all bullets (docs/adr/0043). */
export const TREE_READ: Excuse = {
  name: 'the tree read',
  why: "ui_snapshot's JSON lists every node with its label and value: the tree itself, not a sentence naming a node",
  excuses: (row, run, input) => !input.secure && !ALL_MASKED.test(input.value ?? '') && inTreeRead(row, run),
};

function inputReadings(json: unknown): string[] {
  if (Array.isArray(json)) return json.flatMap(inputReadings);
  if (json === null || typeof json !== 'object') return [];
  const o = json as Record<string, unknown>;
  const own = o.role === 'textfield' ? [o.label, o.value].filter((t): t is string => typeof t === 'string') : [];
  return [...own, ...inputReadings(o.children)];
}

/** idb gives an empty secure field's placeholder as its value, which the app's own error copy may repeat. */
export const APP_COPY_IN_TREE_READ: Excuse = {
  name: "the app's copy in the tree read",
  why: "ui_snapshot's JSON holds the run only outside every input's label and value — in an error or a placeholder, the app's own copy, printed as read (ADR 0043, A189)",
  excuses: (row, run, input) => input.secure && inTreeRead(row, run) && !inputReadings(JSON.parse(row.reply.split(BLOCK)[0])).some((t) => t.includes(run)),
};

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

export const MASK: Excuse = {
  name: 'a mask',
  why: 'the run is a mask, all bullets: quoting it says a length only',
  excuses: (_row, run) => ALL_MASKED.test(run),
};

/** The order decides the counts only: the first excuse that answers a run is the one named. */
export const EXCUSES: readonly Excuse[] = [OWN_ARGUMENTS, TREE_READ, APP_COPY_IN_TREE_READ, MASK];

const AROUND = 60;

/** Every input's text is said by its length: an excerpt must never quote one. */
function excerpt(reply: string, texts: readonly Required<Input>[], quoted: readonly string[]): string {
  const whose = new Array<string | undefined>(reply.length).fill(undefined);
  for (const t of texts) {
    for (const run of runsOf(t.value)) {
      for (let at = reply.indexOf(run); at >= 0; at = reply.indexOf(run, at + 1)) for (let k = at; k < at + run.length; k++) whose[k] ??= t.key;
    }
  }
  const centre = Math.min(...quoted.map((run) => reply.indexOf(run)).filter((at) => at >= 0));
  let out = '';
  let first = -1;
  let firstEnd = -1;
  for (let i = 0; i < reply.length; ) {
    const key = whose[i];
    if (key === undefined) {
      out += reply[i++];
      continue;
    }
    let j = i;
    while (j < reply.length && whose[j] === key) j++;
    const said = `<${[...reply.slice(i, j)].length} characters of ${key}>`;
    if (first < 0 && centre >= i && centre < j) [first, firstEnd] = [out.length, out.length + said.length];
    out += said;
    i = j;
  }
  const from = Math.max(0, first - AROUND);
  const to = Math.min(out.length, firstEnd + AROUND);
  return `${from > 0 ? '…' : ''}${out.slice(from, to)}${to < out.length ? '…' : ''}`.replace(/\n/g, '⏎');
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function leakCheck(recording: string, target: string, rows: readonly Replied[], inputs: readonly Input[], excuses: readonly Excuse[]): GoldenCheck {
  const texts = inputs.filter((i): i is Required<Input> => i.value !== undefined && [...i.value].length >= RUN);
  const excused = new Map<string, number>();
  const lines: string[] = [];
  const quoting = new Set<Replied>();
  for (const row of rows) {
    for (const input of texts) {
      const [quote] = quotesIn(row.reply, [input.value]);
      if (quote === undefined) continue;
      const by = new Set<string>();
      const left = quote.runs.filter((run) => {
        const e = excuses.find((x) => x.excuses(row, run, input));
        if (e !== undefined) by.add(e.name);
        return e === undefined;
      });
      for (const name of by) excused.set(name, (excused.get(name) ?? 0) + 1);
      if (left.length === 0) continue;
      quoting.add(row);
      lines.push(`- ${row.target} ${row.verb}: ${input.key} (${[...input.value].length} characters): ${excerpt(row.reply, texts, left)}`);
    }
  }
  const short = inputs.filter((i) => i.value !== undefined && [...i.value].length < RUN).length;
  const texted = `${plural(texts.length, 'text')}${short === 0 ? '' : `, ${short} shorter than ${RUN} not judged`}`;
  const why = excused.size === 0 ? '' : ` (excused: ${[...excused].map(([n, k]) => `${n} ${k}`).join(', ')})`;
  const mismatch = quoting.size === 0 ? undefined : `${QUOTES}: ${quoting.size} of ${rows.length} replies`;
  const reply = mismatch === undefined ? `No reply quotes an input's text: ${rows.length === 1 ? '1 reply' : `${rows.length} replies`}, ${texted}${why}` : [`Quotes an input's text: ${quoting.size} of ${rows.length} replies, ${texted}${why}`, ...lines].join('\n');
  return { recording, target, verb: 'leak', says: LEAK_SAYS, ...(mismatch !== undefined && { mismatch }), reply, kind: replyKind(reply), calls: [] };
}

export const QUOTES = "quotes an input's text";
export const LEAK_SAYS = "no reply quotes four characters in a row of an input's text (ADR 0043, A54)";
