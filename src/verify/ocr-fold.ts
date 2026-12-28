import { escapeRegExp } from '../util/regex.js';
import { RegexEngineError, UserRegexError, userRegex } from '../util/user-regex.js';

/**
 * The fold runs both ways round; misreadings and dropped separators run from the copy to the reading only.
 * docs/adr/0025-what-the-recognizer-may-read-the-apps-copy-as.md
 */

const PUNCTUATION: Readonly<Record<string, string>> = {
  '’': "'",
  '‘': "'",
  'ʼ': "'",
  '′': "'",
  '‛': "'",
  '“': '"',
  '”': '"',
  '„': '"',
  '″': '"',
  '–': '-',
  '—': '-',
  '‒': '-',
  '−': '-',
  '…': '...',
};

/** Recomposed, so that a letter without such a mark (a Hangul syllable) stays whole. */
const foldMarks = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');

const foldChar = (c: string): string => PUNCTUATION[c] ?? foldMarks(c);

const charsOf = (s: string): string[] => [...s.normalize('NFC')];

export const ocrFold = (s: string): string => charsOf(s).map(foldChar).join('');

/** Outside ASCII, an escape in a pattern without the u flag is an identity escape. */
const escapedLiteral = (c: string | undefined): string | undefined =>
  c !== undefined && c.charCodeAt(0) > 0x7f && foldChar(c) !== c ? c : undefined;

/** `text`: the literal text the open alternative matches so far, undefined once it holds anything else. */
interface Group {
  folds: number;
  from: number;
  text: string | undefined;
  texts: Set<string>;
}

/**
 * The folded pattern must accept a folded reading only if the pattern itself accepts some string that folds to it, and
 * must match each place one way only (two ways take exponential time). A pattern that cannot keep both is not folded.
 */
function ocrFoldPattern(source: string): { source: string; folded: [string, string][] } | undefined {
  const cps = [...source];
  const folded: [string, string][] = [];
  let out = '';
  let boundary = false;
  const groups: Group[] = [];
  const gain = (text: string | undefined) => {
    const top = groups.at(-1);
    if (top !== undefined && top.text !== undefined) top.text = text === undefined ? undefined : top.text + text;
  };
  const endAlternative = () => {
    const top = groups.at(-1);
    if (top === undefined || top.text === undefined) return;
    if (top.texts.has(top.text)) out = out.slice(0, top.from);
    else top.texts.add(top.text);
  };
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i];
    if (c === '\\') {
      const next = cps[i + 1];
      if (next === 'b' || next === 'B') boundary = true;
      const lit = escapedLiteral(next);
      if (lit !== undefined) {
        out += `(?:${escapeRegExp(foldChar(lit))})`;
        folded.push([lit, foldChar(lit)]);
        gain(foldChar(lit));
      } else if (next === 'k' && cps[i + 2] === '<') {
        const end = cps.indexOf('>', i + 2);
        const stop = end === -1 ? cps.length - 1 : end;
        out += cps.slice(i, stop + 1).join('');
        gain(undefined);
        i = stop;
        continue;
      } else {
        out += c + (next ?? '');
        // Any other escape counts as no literal text, the safe side.
        gain(next !== undefined && /[!-/:-@[-`{-~]/.test(next) ? next : undefined);
      }
      i++;
      continue;
    }
    if (c === '(') {
      gain(undefined);
      // Any other group is not folded: a lookaround would see the fold's characters, and a modifier group's flags are
      // not read here.
      const name = cps[i + 2] === '<' && cps[i + 3] !== '=' && cps[i + 3] !== '!' ? cps.indexOf('>', i + 3) : -1;
      let stop = i;
      if (cps[i + 1] === '?') {
        if (cps[i + 2] === ':') stop = i + 2;
        else if (name !== -1) stop = name;
        else return undefined;
      }
      out += cps.slice(i, stop + 1).join('');
      groups.push({ folds: folded.length, from: out.length, text: '', texts: new Set() });
      i = stop;
      continue;
    }
    if (c === '|') {
      endAlternative();
      const top = groups.at(-1);
      if (top !== undefined) {
        top.from = out.length;
        top.text = '';
      }
      out += c;
      continue;
    }
    if (c === ')') {
      endAlternative();
      const group = groups.pop();
      if (group !== undefined && folded.length > group.folds && repeats(cps, i + 1)) return undefined;
      out += c;
      continue;
    }
    if (c === '[') {
      const cls = foldClass(cps, i);
      if (cls === undefined) return undefined;
      out += cls.text;
      folded.push(...cls.added);
      gain(undefined);
      i = cls.end;
      continue;
    }
    const f = foldChar(c);
    if (f === c) {
      out += c;
      gain('.^$*+?{}'.includes(c) ? undefined : c);
    } else {
      out += `(?:${escapeRegExp(f)})`;
      folded.push([c, f]);
      gain(f);
    }
  }
  if (folded.length === 0) return undefined;
  // A folded letter becomes a word character, which would move the boundary.
  if (boundary && folded.some(([, f]) => /\w/.test(f))) return undefined;
  return { source: out, folded };
}

function repeats(cps: readonly string[], at: number): boolean {
  const q = cps[at];
  if (q === '*' || q === '+') return true;
  const braces = /^\{(\d+)(,(\d*))?\}/.exec(cps.slice(at).join(''));
  if (braces === null) return false;
  const most = braces[2] === undefined ? braces[1] : braces[3];
  return most === '' || Number(most) > 1;
}

function foldFree(source: string): boolean {
  if (ocrFold(source) !== source) return false;
  for (const m of source.matchAll(/\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|[23][0-7]{2})/g)) {
    // No hex digits: an octal escape from 200 up.
    if (m[1] === undefined && m[2] === undefined) return false;
    if (parseInt(m[1] ?? m[2], 16) > 0x7f) return false;
  }
  return !negatedPastAscii(source);
}

/** Such a class refuses characters it does not name, and would admit their folds. */
function negatedPastAscii(source: string): boolean {
  const cps = [...source];
  for (let i = 0; i < cps.length; i++) {
    if (cps[i] === '\\') {
      i++;
    } else if (cps[i] === '[') {
      const cls = classAt(cps, i);
      if (cls === undefined) return false;
      if (cls.negated && cls.pastAscii) return true;
      i = cls.end;
    }
  }
  return false;
}

/** A dropped mark folds to nothing and counts where it stood, `end` included. */
function readingFolds(read: string, start: number, end: number): [string, string][] {
  const pairs: [string, string][] = [];
  let at = 0;
  for (const c of charsOf(read)) {
    const f = foldChar(c);
    const next = at + f.length;
    const inside = f.length === 0 ? at >= start && at <= end : next > start && at < end;
    if (f !== c && inside) pairs.push([c, f]);
    at = next;
  }
  return pairs;
}

const CONTROL_ESCAPES: Readonly<Record<string, string>> = { b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };

/** `wide`: a class escape that holds characters the fold changes. */
interface ClassMember {
  size: number;
  char?: string;
  wide?: boolean;
}

function hexChar(cps: readonly string[], at: number, n: number): string | undefined {
  const digits = cps.slice(at, at + n).join('');
  return /^[0-9a-fA-F]+$/.test(digits) && digits.length === n ? String.fromCharCode(parseInt(digits, 16)) : undefined;
}

/** As the engine reads it without the u flag: an escape it does not know is the character after the backslash. */
function classMemberAt(cps: readonly string[], i: number): ClassMember {
  const c = cps[i];
  const next = cps[i + 1];
  if (c !== '\\' || next === undefined) return { size: 1, char: c };
  if (/[dws]/.test(next)) return { size: 2 };
  if (/[DWS]/.test(next)) return { size: 2, wide: true };
  if (next === 'x' || next === 'u') {
    const digits = next === 'x' ? 2 : 4;
    const named = hexChar(cps, i + 2, digits);
    if (named !== undefined) return { size: 2 + digits, char: named };
  }
  if (next === 'c') {
    const letter = cps[i + 2];
    return letter !== undefined && /^\w$/.test(letter) ?
        { size: 3, char: String.fromCharCode(letter.charCodeAt(0) % 32) }
      : { size: 1, char: c };
  }
  // A legacy octal escape.
  const octal = /^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/.exec(cps.slice(i + 1, i + 4).join(''));
  if (octal !== null) return { size: 1 + octal[0].length, char: String.fromCharCode(parseInt(octal[0], 8)) };
  return { size: 2, char: CONTROL_ESCAPES[next] ?? next };
}

/** `exact` is false when the class holds characters that no list of its members names. */
function classAt(
  cps: readonly string[],
  start: number,
): { negated: boolean; end: number; lone: string[]; exact: boolean; pastAscii: boolean } | undefined {
  const members: ClassMember[] = [];
  let i = start + 1;
  const negated = cps[i] === '^';
  if (negated) i++;
  while (i < cps.length && cps[i] !== ']') {
    const member = classMemberAt(cps, i);
    members.push(member);
    i += member.size;
  }
  if (i >= cps.length) return undefined;
  const lone: string[] = [];
  let pastAscii = false;
  let wide = false;
  for (let k = 0; k < members.length; k++) {
    const from = members[k].char;
    const dash = members[k + 1];
    const to = members[k + 2]?.char;
    if (from !== undefined && dash?.size === 1 && dash.char === '-' && to !== undefined) {
      if (to.charCodeAt(0) > 0x7f) pastAscii = true;
      k += 2;
    } else if (from === undefined) {
      if (members[k].wide === true) wide = true;
    } else {
      lone.push(from);
    }
  }
  return { negated, end: i, lone, exact: !pastAscii && !wide, pastAscii };
}

function foldClass(
  cps: readonly string[],
  start: number,
): { text: string; end: number; added: [string, string][] } | undefined {
  const cls = classAt(cps, start);
  if (cls === undefined) return undefined;
  const { negated, lone, end } = cls;
  const text = cps.slice(start, end + 1).join('');
  let exact = cls.exact;
  const added: [string, string][] = lone.flatMap((c) => (foldChar(c) === c ? [] : [[c, foldChar(c)]]));
  if (added.some(([, f]) => f === '')) exact = false;
  if (negated && !exact) return undefined;
  if (added.length === 0) return { text, end, added };
  // The folds stand beside the class, never inside it, where one after a trailing - would make a range. The lookahead
  // keeps each place matching one way; a mark folds to nothing, and as a guard would refuse every place.
  const folds = [...new Set(added.map(([, f]) => escapeRegExp(f)))];
  const guard = folds.filter((f) => f !== '').join('|');
  const before = guard === '' ? '' : `(?!${guard})`;
  return { text: negated ? `(?:${before}${text})` : `(?:${before}${text}|${folds.join('|')})`, end, added };
}

/**
 * One way only: the copy read as these, never the reverse. The caron of Ľ, ľ, ď and ť is drawn as an apostrophe,
 * which Vision can also read as a second t in ť; capital Ď and Ť take one above.
 * docs/bugs/2026-10-16-lab-ocr-assert-fails-on-slovak-l-caron-and-l-acute-the-recognizer-reads-as-other-letters.md
 */
const MISREADINGS: Readonly<Record<string, readonly string[]>> = {
  Ľ: ["L'"],
  ľ: ["l'"],
  ď: ["d'"],
  ť: ["t'", 'tť'],
  Ĺ: ['Í'],
  ĺ: ['í'],
};

/**
 * Vision can read an NBSP thousands separator as nothing. Groups of exactly three only, so an IBAN's fours or two plain
 * numbers stay apart.
 * docs/bugs/2026-10-16-lab-ios-ocr-assert-fails-on-an-amount-whose-nbsp-thousands-separator-the-recognizer-reads-as-nothing.md
 */
const GROUPED_NUMBER = /(?<!\d)(?<!\d )(?<!\d[.,])\d{1,3}(?: \d{3})+(?!\d)(?! \d)/g;

type Way = 'letters' | 'separator';

type Kind = 'punctuation' | 'diacritics' | Way;

const CANNOT_TELL: Readonly<Record<Kind, string>> = {
  punctuation: 'typographic punctuation from its ASCII look-alike',
  letters: 'a letter from the look-alike it is read as',
  diacritics: 'a letter with diacritics from one without',
  separator: 'a thousands separator between digit groups from no space',
};

function foldKinds(s: string): Kind[] {
  return charsOf(s).flatMap((c): Kind[] =>
    PUNCTUATION[c] !== undefined ? ['punctuation']
    : foldMarks(c) !== c ? ['diacritics']
    : [],
  );
}

const reasonFor = (kinds: ReadonlySet<Kind>): string =>
  `the recognizer does not tell ${(Object.keys(CANNOT_TELL) as Kind[])
    .filter((kind) => kinds.has(kind))
    .map((kind) => CANNOT_TELL[kind])
    .join(', nor ')}`;

const foldReason = (pairs: readonly (readonly [string, string])[]): string =>
  reasonFor(new Set(pairs.flatMap(([a, b]) => foldKinds(a + b))));

interface Reading {
  raw: string;
  folded: string;
  kind?: Way;
}

interface Unit {
  text: string;
  readings: readonly Reading[];
  group?: number;
}

function groupsOf(chars: readonly string[]): (number | undefined)[] {
  const group: (number | undefined)[] = [];
  const charAt: number[] = [];
  chars.forEach((c, k) => {
    for (let u = 0; u < c.length; u++) charAt.push(k);
  });
  for (const m of chars.join('').matchAll(GROUPED_NUMBER)) {
    // The pattern is ASCII, so a match's length is in code points too.
    const start = charAt[m.index];
    for (let k = start; k < start + m[0].length; k++) group[k] = start;
  }
  return group;
}

function unitsOf(copy: string): Unit[] {
  const chars = charsOf(copy);
  const group = groupsOf(chars);
  return chars.map((c, k) => ({
    text: c,
    readings: [
      { raw: c, folded: foldChar(c) },
      ...(MISREADINGS[c] ?? []).map((raw): Reading => ({ raw, folded: ocrFold(raw), kind: 'letters' })),
      ...(c === ' ' && group[k] !== undefined ? [{ raw: '', folded: '', kind: 'separator' } as const] : []),
    ],
    group: group[k],
  }));
}

type ReadUnit = Reading & { text: string };

/** A number with a dropped separator becomes one unit, so that a note names the number, not an invisible space. */
function asRead(units: readonly Unit[], picks: readonly number[]): ReadUnit[] {
  const dropped = new Set(units.flatMap((unit, u) => (unit.readings[picks[u]].kind === 'separator' ? [unit.group] : [])));
  const out: (ReadUnit & { group?: number })[] = [];
  units.forEach((unit, u) => {
    const reading = unit.readings[picks[u]];
    const last = out[out.length - 1];
    if (unit.group !== undefined && dropped.has(unit.group) && last?.group === unit.group) {
      last.text += unit.text;
      last.raw += reading.raw;
      last.folded += reading.folded;
    } else {
      const whole = unit.group !== undefined && dropped.has(unit.group);
      out.push({ text: unit.text, ...reading, ...(whole ? { kind: 'separator' as const, group: unit.group } : {}) });
    }
  });
  return out;
}

interface Step {
  from: number;
  pick: number;
}

function align(units: readonly Unit[], folded: string): number[] | undefined {
  const reached: Map<number, Step>[] = [new Map([[0, { from: 0, pick: -1 }]])];
  for (const unit of units) {
    const next = new Map<number, Step>();
    for (const at of reached[reached.length - 1].keys()) {
      unit.readings.forEach((r, pick) => {
        const to = at + r.folded.length;
        if (!next.has(to) && folded.startsWith(r.folded, at)) next.set(to, { from: at, pick });
      });
    }
    if (next.size === 0) return undefined;
    reached.push(next);
  }
  if (!reached[units.length].has(folded.length)) return undefined;
  const picks: number[] = [];
  let at = folded.length;
  for (let u = units.length; u > 0; u--) {
    const step = reached[u].get(at) as Step;
    picks[u - 1] = step.pick;
    at = step.from;
  }
  return picks;
}

export interface RecognizerDifference {
  /** Copy first, reading second. Empty when only the encoding of the letters differs. */
  pairs: readonly (readonly [string, string])[];
  reason: string;
}

export function readingDifference(copy: string, read: string): RecognizerDifference | undefined {
  if (copy === read) return undefined;
  const units = unitsOf(copy);
  const picks = align(units, ocrFold(read));
  if (picks === undefined) return undefined;
  const { pairs, kinds } = differingSpans(asRead(units, picks), charsOf(read));
  return { pairs, reason: pairs.length > 0 ? reasonFor(kinds) : 'the same letters, encoded differently' };
}

function differingSpans(a: readonly ReadUnit[], b: readonly string[]): { pairs: [string, string][]; kinds: Set<Kind> } {
  const pairs: [string, string][] = [];
  const kinds = new Set<Kind>();
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    let spanA = '';
    let rawA = '';
    let spanB = '';
    const ways = new Set<Way>();
    let lengthA = 0;
    let lengthB = 0;
    do {
      if (i < a.length && (lengthA <= lengthB || j >= b.length)) {
        const unit = a[i++];
        spanA += unit.text;
        rawA += unit.raw;
        lengthA += unit.folded.length;
        if (unit.kind !== undefined) ways.add(unit.kind);
      } else if (j < b.length) {
        spanB += b[j];
        lengthB += foldChar(b[j++]).length;
      }
    } while ((lengthA !== lengthB || spanA === '' || spanB === '') && (i < a.length || j < b.length));
    if (spanA === spanB) continue;
    pairs.push([spanA, spanB]);
    for (const kind of ways) kinds.add(kind);
    if (rawA !== spanB) for (const kind of foldKinds(rawA + spanB)) kinds.add(kind);
  }
  return { pairs, kinds };
}

export interface ReadingMatch {
  folded?: FoldedMatch;
}

export interface FoldedMatch {
  of: 'pattern' | 'reading';
  /** As written first, folded second. */
  pairs: readonly (readonly [string, string])[];
  reason: string;
}

export function readingMatch(pattern: string, read: string): ReadingMatch | undefined {
  if (userRegex(pattern).test(read)) return {};
  const ofPattern = patternFoldMatch(pattern, read);
  if (ofPattern !== undefined) return { folded: { of: 'pattern', pairs: ofPattern, reason: foldReason(ofPattern) } };
  const ofReading = readingFoldMatch(pattern, read);
  if (ofReading !== undefined) return { folded: { of: 'reading', pairs: ofReading, reason: foldReason(ofReading) } };
  return undefined;
}

/**
 * The engine's refusal of a folded pattern too large to run is no match; any other UserRegexError is no verdict and
 * propagates.
 * docs/adr/0048-a-users-regex-runs-under-a-time-bound.md
 */
const noVerdict = (e: unknown): boolean => e instanceof UserRegexError && !(e instanceof RegexEngineError);

function patternFoldMatch(pattern: string, read: string): [string, string][] | undefined {
  const fold = ocrFoldPattern(pattern);
  if (fold === undefined) return undefined;
  try {
    return userRegex(fold.source).test(ocrFold(read)) ? fold.folded : undefined;
  } catch (e) {
    if (noVerdict(e)) throw e;
    return undefined;
  }
}

function readingFoldMatch(pattern: string, read: string): [string, string][] | undefined {
  const folded = ocrFold(read);
  if (folded === read || !foldFree(pattern)) return undefined;
  try {
    const m = userRegex(pattern).exec(folded);
    if (m === null) return undefined;
    const here = readingFolds(read, m.index, m.index + m.text.length);
    return here.length > 0 ? here : readingFolds(read, 0, folded.length);
  } catch (e) {
    if (noVerdict(e)) throw e;
    return undefined;
  }
}

const shown = (c: string): string => (c === '' ? 'nothing' : /^\p{M}/u.test(c) ? `◌${c}` : c);

export const namePairs = (pairs: readonly (readonly [string, string])[]): string =>
  pairs.length === 0 ?
    'composed vs decomposed characters'
  : [...new Set(pairs.map(([a, b]) => `${shown(a)} vs ${shown(b)}`))].join(', ');
