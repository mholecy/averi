import type { SourceKind } from '../corpus.js';
import { BLOCK } from '../differential.js';
import type { GoldenCheck } from '../golden.js';
import { replyKind } from '../../truth/replies.js';
import type { Verb } from './judges.js';
import { decodeXml } from '../../truth/truth.js';

/**
 * WDA's and idb's element types of an input: src/adapters/ios-node.ts#IOS_ROLE_MAP's `textfield` types, and idb's
 * `TextArea` (a React Native multiline field, which averi reads as `other`): what the app holds as typed text, wider
 * than averi's roles on purpose. tests/differential/golden-leak.test.ts holds it a superset of the map's.
 */
export const IOS_INPUT_TYPES: ReadonlySet<string> = new Set(['TextField', 'SecureTextField', 'TextView', 'SearchField', 'TextArea']);

/**
 * One input of a raw tree: `key` names it across the trees of one capture (its identifier, `#` and which input of that
 * identifier it is, in the payload's order: `lab.form-basic.name#0`, `#2` for the third with none); `value` its own
 * text as the source writes it, absent where it holds none.
 */
export interface Input {
  key: string;
  value?: string;
}

/** How many characters in a row of a value a reply may not hold (the A149 rule: four). */
export const RUN = 4;

/** A value a reply quotes: every run of RUN characters of it (code points, each once, in the value's order) the reply holds. */
export interface Quote {
  value: string;
  runs: string[];
}

/** The runs of RUN code points of `value`, each once. */
export const runsOf = (value: string): string[] => {
  const cps = [...value];
  return [...new Set(Array.from({ length: Math.max(0, cps.length - RUN + 1) }, (_, i) => cps.slice(i, i + RUN).join('')))];
};

/** The values `reply` quotes RUN characters of, in `values`' order — a value shorter than RUN never. */
export function quotesIn(reply: string, values: readonly string[]): Quote[] {
  return values.flatMap((value) => {
    const runs = runsOf(value).filter((r) => reply.includes(r));
    return runs.length === 0 ? [] : [{ value, runs }];
  });
}

/**
 * Whether a uiautomator node is a text input, as src/adapters/android-tree-dialect.ts#normalizeNode reads one (a
 * deliberate copy, the harness reading the raw tree on its own): a class ending `EditText` or `AutoCompleteTextView`,
 * or a Compose text input dumped as a focusable, long-clickable (Horizontal)ScrollView.
 */
function androidInput(a: Record<string, string>): boolean {
  const cls = (a.class ?? '').split('.').pop() ?? '';
  return cls.endsWith('EditText') || cls.endsWith('AutoCompleteTextView') || ((cls === 'ScrollView' || cls === 'HorizontalScrollView') && a.focusable === 'true' && a['long-clickable'] === 'true');
}

const attrsOf = (tag: string): Record<string, string> => Object.fromEntries([...tag.matchAll(/\s([\w-]+)="([^"]*)"/g)].map((m) => [m[1], decodeXml(m[2])]));

/** The input nodes of a WDA or idb payload, parsed, in the payload's order (depth first, as rawNodes reads it). */
function iosInputNodes(json: unknown): Record<string, unknown>[] {
  const nodes: Record<string, unknown>[] = [];
  const visit = (n: unknown): void => {
    if (n === null || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    const o = n as Record<string, unknown>;
    if (typeof o.type === 'string' && IOS_INPUT_TYPES.has(o.type.replace(/^XCUIElementType/, ''))) nodes.push(o);
    Object.values(o).forEach(visit);
  };
  visit(json);
  return nodes;
}

/** Keys each identifier by its occurrence: `<id>#<n>`. */
function keyer(): (id: unknown) => string {
  const seen = new Map<string, number>();
  return (id) => {
    const name = typeof id === 'string' ? id : '';
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    return `${name}#${n}`;
  };
}

/**
 * The `n`th input's sentinel: `Zq?Xv?Kw?`, `?` the `n`th letter — nine characters no sentence of averi holds four of in
 * a row, nor another sentinel. A capture with more than 26 inputs is refused (the corpus's most is 10).
 */
export function sentinelOf(n: number): string {
  if (n >= 26) throw new Error(`golden leak: no sentinel for a 27th input of one capture`);
  const c = String.fromCharCode(97 + n);
  return `Zq${c}Xv${c}Kw${c}`;
}

/** Whether a value is masked, all of it or part (src/ui-tree/masked-value.ts#hasBullet's marks): its sentinel keeps the mask in front. */
const MASKED = /[•●]/;

/** A raw tree with every input's own text a sentinel (sentinelled). */
export interface Sentinelled {
  payload: string;
  /** Each input's sentinel by its key (Input.key), the given ones included. */
  sentinels: Map<string, string>;
  /** Each recorded value this tree held and the sentinel now in its place, for the call's arguments (swapped). */
  swaps: [string, string][];
}

/**
 * `payload` with every input's own text a sentinel of its own — a recorded value, a placeholder-only field and an empty
 * one alike, so a reply that quotes an input's text quotes something no other string of the replay holds, however
 * short or common the recorded value (`0,00`, `+421`, `Name`). A masked value's sentinel keeps four bullets in front
 * (`••••ZqbXvbKwb`): a partly masked reading, as Android's show-the-last-character field holds, so a reply that says it
 * by its length (ADR 0043's A103) still does. Nothing else of the tree changes: WDA's `placeholderValue` stays, so the
 * field reads filled. `given`: the sentinels of the capture's other tree (an Android capture's after-back dump), kept
 * for the same key, so one field is one sentinel across them. JSON payloads are written back by JSON.stringify.
 */
export function sentinelled(payload: string, source: SourceKind, given: ReadonlyMap<string, string> = new Map()): Sentinelled {
  const sentinels = new Map(given);
  const swaps: [string, string][] = [];
  const key = keyer();
  const swap = (k: string, recorded: string | undefined): string => {
    let s = sentinels.get(k);
    if (s === undefined) {
      s = sentinelOf(sentinels.size);
      if (recorded !== undefined && MASKED.test(recorded)) s = `••••${s}`;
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
      const s = swap(key(a['resource-id']), recordedOf(a.text));
      return / text="[^"]*"/.test(tag) ? tag.replace(/ text="[^"]*"/, ` text="${s}"`) : tag.replace(/^<node\b/, `<node text="${s}"`);
    });
    return { payload: out, sentinels, swaps };
  }
  const json = JSON.parse(payload) as unknown;
  for (const o of iosInputNodes(json)) {
    if (source === 'wda') o.value = swap(key(o.rawIdentifier), recordedOf(o.value, o.placeholderValue));
    else o.AXValue = swap(key(o.AXUniqueId), recordedOf(o.AXValue));
  }
  return { payload: JSON.stringify(json), sentinels, swaps };
}

/** A call's arguments with each recorded value of `swaps`, wherever a string holds it, its sentinel (longest first). */
export function swapped<T>(args: T, swaps: readonly (readonly [string, string])[]): T {
  const order = [...swaps].sort((a, b) => b[0].length - a[0].length);
  const visit = (v: unknown): unknown =>
    typeof v === 'string'
      ? order.reduce((s, [from, to]) => s.split(from).join(to), v)
      : Array.isArray(v)
        ? v.map(visit)
        : v !== null && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, visit(x)]))
          : v;
  return visit(args) as T;
}

/**
 * The inputs of a raw tree's payload, each with its own text where it holds one: WDA's `value` (not where it is the
 * `placeholderValue`: WDA's value of an EMPTY field, src/adapters/wda-source.ts#WdaElement), idb's `AXValue` (idb tells
 * no placeholder apart: an empty field's is its placeholder, as averi reads it too), uiautomator's `text`. The
 * harness's own reading, no averi code.
 */
export function inputsIn(payload: string, source: SourceKind): Input[] {
  const key = keyer();
  const withValue = (k: string, v: unknown, placeholder?: unknown): Input => (typeof v === 'string' && v !== '' && v !== placeholder ? { key: k, value: v } : { key: k });
  if (source === 'uiautomator') {
    return [...payload.matchAll(/<node\b[^>]*>/g)].map(([tag]) => attrsOf(tag)).filter(androidInput).map((a) => withValue(key(a['resource-id']), a.text));
  }
  return iosInputNodes(JSON.parse(payload)).map((o) => (source === 'wda' ? withValue(key(o.rawIdentifier), o.value, o.placeholderValue) : withValue(key(o.AXUniqueId), o.AXValue)));
}

// --- the judge ---

/** One replayed row as the judge reads it: its key's target and verb, the call it made and what it answered. */
export interface Replied {
  target: string;
  verb: Verb;
  tool: string;
  args: Record<string, unknown>;
  reply: string;
}

/**
 * A named reason a run of an input's text in a reply is no leak. `excuses` is asked per run: a run it does not excuse
 * still quotes. Every excuse the judge applies is one of these, by name — the counts in a check's reply say which.
 */
export interface Excuse {
  name: string;
  why: string;
  excuses(row: Replied, run: string, input: Input): boolean;
}

/** Every string a call's arguments hold, at any depth. */
const stringsOf = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(stringsOf) : v !== null && typeof v === 'object' ? Object.values(v).flatMap(stringsOf) : [];

/** The rule's own exception: the author's selector and expected text are shown as written (ADR 0043's A54 amendment). */
export const OWN_ARGUMENTS: Excuse = {
  name: 'own arguments',
  why: "the call's own arguments hold the run: the author's selector or expected text, which a reply shows as written (ADR 0043, A54)",
  excuses: (row, run) => stringsOf(row.args).some((s) => s.includes(run)),
};

/**
 * ui_snapshot's tree: its first block, the JSON of every node — labels, values, placeholders, errors and rects, an
 * input's text among them: the screen as the agent reads it, which ADR 0043's A54 rule leaves as it is (the rule is
 * about the sentences that name a node). Only a run whose every occurrence lies in that JSON; the note beneath it
 * (src/mcp/tools.ts's second block) is judged.
 */
export const TREE_READ: Excuse = {
  name: 'the tree read',
  why: "ui_snapshot's JSON lists every node with its label and value: the tree itself, not a sentence naming a node",
  excuses: (row, run) => {
    if (row.tool !== 'ui_snapshot') return false;
    const [tree] = row.reply.split(BLOCK);
    if (!isJson(tree)) return false;
    return tree.split(run).length === row.reply.split(run).length;
  },
};

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/**
 * A text all bullets (• ●, src/ui-tree/masked-value.ts#BULLETS): a secure field's mask, which holds no character of
 * what was typed — quoting it says its length, as the A103 amendment says a masked reading. A mask with a character
 * shown (Android's `•••••t`) is no such text: its runs are judged.
 */
export const MASK: Excuse = {
  name: 'a mask',
  why: 'the text is a mask, all bullets: quoting it says its length only',
  excuses: (_row, _run, input) => /^[•●]+$/.test(input.value ?? ''),
};

/**
 * The excuses golden applies (golden.ts#goldenRecording), each named in the leak check's reply where it let a quote
 * through — the three the raw census of the committed corpus found (A149): the author's arguments, the tree read and a
 * mask.
 */
export const EXCUSES: readonly Excuse[] = [OWN_ARGUMENTS, TREE_READ, MASK];

/** How many characters of a reply an excerpt keeps on each side of the first quote. */
const AROUND = 60;

/**
 * `reply` with every span its runs of `input`'s text cover said by its length (`<11 characters of lab.f.name#0>`), cut
 * to AROUND characters each side of the first, newlines shown `⏎` — the text itself never.
 */
function excerpt(reply: string, runs: readonly string[], input: Input): string {
  const covered = new Array<boolean>(reply.length).fill(false);
  for (const run of runs) for (let at = reply.indexOf(run); at >= 0; at = reply.indexOf(run, at + 1)) covered.fill(true, at, at + run.length);
  let out = '';
  let first = -1;
  let firstEnd = -1;
  for (let i = 0; i < reply.length; ) {
    if (!covered[i]) {
      out += reply[i++];
      continue;
    }
    let j = i;
    while (j < reply.length && covered[j]) j++;
    const said = `<${[...reply.slice(i, j)].length} characters of ${input.key}>`;
    if (first < 0) [first, firstEnd] = [out.length, out.length + said.length];
    out += said;
    i = j;
  }
  const from = Math.max(0, first - AROUND);
  const to = Math.min(out.length, firstEnd + AROUND);
  return `${from > 0 ? '…' : ''}${out.slice(from, to)}${to < out.length ? '…' : ''}`.replace(/\n/g, '⏎');
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * One capture's leak check (golden.ts asks it after the capture's rows): every reply of `rows` against the text of every
 * input of `inputs` — a reply that holds RUN characters in a row of one is a quote, unless an excuse of `excuses` lets
 * each such run through. Keyed `<capture> <target> leak` (`values`: the recorded texts; `sentinels`: the sentinel
 * replay's, golden.ts#sentinelReplay). Its reply is one line — the replies and texts judged, the texts too short to
 * judge, and the quotes each excuse let through, by name — then a line per row and input quoted, the quote said by its
 * length; it sends nothing (`calls` empty).
 */
export function leakCheck(recording: string, target: string, rows: readonly Replied[], inputs: readonly Input[], excuses: readonly Excuse[]): GoldenCheck {
  const texts = inputs.filter((i): i is Required<Input> => i.value !== undefined && [...i.value].length >= RUN);
  const excused = new Map<string, number>();
  const lines: string[] = [];
  const quoting = new Set<Replied>();
  for (const row of rows) {
    for (const input of texts) {
      const [quote] = quotesIn(row.reply, [input.value]);
      if (quote === undefined) continue;
      // Each quote counted once under every excuse that let one of its runs through.
      const by = new Set<string>();
      const left = quote.runs.filter((run) => {
        const e = excuses.find((x) => x.excuses(row, run, input));
        if (e !== undefined) by.add(e.name);
        return e === undefined;
      });
      for (const name of by) excused.set(name, (excused.get(name) ?? 0) + 1);
      if (left.length === 0) continue;
      quoting.add(row);
      lines.push(`- ${row.target} ${row.verb}: ${input.key} (${[...input.value].length} characters): ${excerpt(row.reply, left, input)}`);
    }
  }
  const short = inputs.filter((i) => i.value !== undefined && [...i.value].length < RUN).length;
  const texted = `${plural(texts.length, 'text')}${short === 0 ? '' : `, ${short} shorter than ${RUN} not judged`}`;
  const why = excused.size === 0 ? '' : ` (excused: ${[...excused].map(([n, k]) => `${n} ${k}`).join(', ')})`;
  const mismatch = quoting.size === 0 ? undefined : `${QUOTES}: ${quoting.size} of ${rows.length} replies`;
  const reply = mismatch === undefined ? `No reply quotes an input's text: ${rows.length === 1 ? '1 reply' : `${rows.length} replies`}, ${texted}${why}` : [`Quotes an input's text: ${quoting.size} of ${rows.length} replies, ${texted}${why}`, ...lines].join('\n');
  return { recording, target, verb: 'leak', says: LEAK_SAYS, ...(mismatch !== undefined && { mismatch }), reply, kind: replyKind(reply), calls: [] };
}

/** The leak check's class (Known.cls): what its mismatch says first. */
export const QUOTES = "quotes an input's text";
export const LEAK_SAYS = "no reply quotes four characters in a row of an input's text (ADR 0043, A54)";
