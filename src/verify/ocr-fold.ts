import { escapeRegExp } from '../util/regex.js';
import { RegexEngineError, UserRegexError, userRegex } from '../util/user-regex.js';

/**
 * What a text recognizer may read the app's copy as — one notion of "a
 * recognizer difference".
 * docs/adr/0025-what-the-recognizer-may-read-the-apps-copy-as.md
 *
 * Measured on device: macOS Vision reads Slovak `Prihlásiť sa` as
 * `Prihlásit sa` (combining marks dropped), a typographic `Payee’s name` as
 * `Payee's name` (curly punctuation read as its ASCII look-alike), `Ľubomír`
 * as `L'ubomír`, `dĺžeň` as `dížeň`, and on iOS `−12 345,00 EUR` as
 * `-12345,00 EUR`.
 * None is on the screen — the screenshot shows the right glyphs — so an exact
 * compare of a READING against the app's copy fails on text that is correct.
 *
 * Two parts, deliberately narrow:
 * - the FOLD — punctuation look-alikes and combining marks, nothing else. Case
 *   is NOT folded (a case difference renders, and the recognizer reads it); a
 *   letter keeps its base letter, digits never change. The fold runs either
 *   way round: a typographic expectation read as ASCII and an ASCII one read
 *   typographic are alike, and a `match` pattern either has its own characters
 *   folded (`ocrFoldPattern`) or, naming none (`foldFree`), meets the folded
 *   reading (`readingMatch`).
 * - the copy's MISREADINGS and dropped SEPARATORS run copy → reading only: a
 *   letter of the copy read as other characters (`MISREADINGS`), a space
 *   between a grouped number's groups read as nothing (`GROUPED_NUMBER`) —
 *   never the reverse, since an apostrophe, an `í` or a space the expectation
 *   has is the copy's own. Not for `match` patterns.
 * And it applies to recognizer readings ONLY — the tree carries the app's
 * characters exactly, so a `’` → `'` change there is a copy change the tree
 * can see.
 */

/** Typographic punctuation → the ASCII the recognizer reads it as. */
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

/**
 * Strip Latin combining marks only (NFD, drop U+0300–U+036F, recompose):
 * `ť` → `t`, case and spacing untouched. Recomposing keeps every letter that
 * has no such mark as it was — a Hangul syllable, a kana with its voicing
 * mark — rather than leaving it in pieces.
 */
const foldMarks = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');

const foldChar = (c: string): string => PUNCTUATION[c] ?? foldMarks(c);

/** Code points of the composed form, so `ť` is one character whether it arrived as one or as `t` + caron. */
const charsOf = (s: string): string[] => [...s.normalize('NFC')];

/** The string as the recognizer could have read it: look-alikes to ASCII, combining marks dropped. */
export const ocrFold = (s: string): string => charsOf(s).map(foldChar).join('');

/**
 * The literal character an escape `\c` stands for when it is a fold candidate:
 * every character the fold changes is outside ASCII, and outside ASCII an
 * escape in a pattern without the `u` flag is an identity escape.
 */
const escapedLiteral = (c: string | undefined): string | undefined =>
  c !== undefined && c.charCodeAt(0) > 0x7f && foldChar(c) !== c ? c : undefined;

/**
 * A group `ocrFoldPattern` has open: how many folds came before it (`folds`),
 * where its alternative now being read starts in the folded pattern, its `|`
 * included (`from`), the literal text that alternative matches so far — or
 * undefined once it holds anything else (a class, a group, a quantifier, an
 * anchor, an escape naming more than one character) — and the texts of its
 * earlier alternatives (`texts`).
 */
interface Group {
  folds: number;
  from: number;
  text: string | undefined;
  texts: Set<string>;
}

/**
 * A `match` pattern folded for a folded reading, with the characters it
 * folded — or undefined when there is nothing to fold or it cannot be folded
 * safely.
 *
 * What holds: the folded pattern accepts a folded reading only if the pattern
 * itself accepts some string that folds to it. Only the pattern's own
 * typographic and accented characters are folded here; a pattern with none
 * (`foldFree`) is run as written on the folded reading instead
 * (`readingMatch`), which holds the same. So:
 * - a literal character outside a class — bare or as an identity escape (`\–`)
 *   — becomes its fold as one unit, `(?:…)`, so a quantifier after it still
 *   binds to the whole fold (`…?` is `(?:\.\.\.)?`, never `\.\.\.?`);
 * - a class folds as a whole (`foldClass`): every character listed on its own
 *   (not a range endpoint), written as itself or as an escape (`[\u2013]`,
 *   `[\xe9]`, `[\351]`), is folded whether or not the class admits its fold
 *   too, so `[–-]` and `[\u2013]` admit a reading `x—y` folded as `[–]` does.
 *   The fold stands beside the class as written, which a lookahead keeps off
 *   it so that one place matches one way — `[’ -]` is `(?:(?!')[’ -]|')`, so
 *   no trailing `-` becomes a range; `[…]` is `(?:(?!\.\.\.)[…]|\.\.\.)` — and
 *   a negated class refuses it too: `[^’]` is `(?:(?!')[^’])`. Range
 *   endpoints stay as written: a positive class then admits fewer folds, and
 *   a pattern with a negated class that would refuse fewer (`[^à-ÿ]`,
 *   `[^\W]`) is not folded;
 * - escapes outside a class other than an identity escape (`\u2019`, `\d`),
 *   group names and backreference names stay as written;
 * - a group's alternative whose folded literal text an earlier alternative
 *   of it has is dropped (`(?:’|')` is `(?:(?:'))`): it matches nothing the
 *   earlier one does not, and two of them would match one place two ways;
 * - a pattern with a fold inside a group that may match more than once
 *   (`(?:’|')+`, `(’){2}`; `repeats`) is not folded: folded, a place could
 *   match two ways, and a failing reading take exponential time;
 * - a pattern with a lookaround is not folded: the lookaround would see the
 *   characters a folded literal stands for (`’(?<=')` accepts nothing, its
 *   fold `'(?<=')` would accept `'`);
 * - a pattern with a group opened by any other `(?` than `(?:` or `(?<name>`
 *   (a modifier group, `(?i:…)`) is not folded: what it holds is not read;
 * - a pattern with a word boundary (`\b`, `\B`) is not folded when the fold
 *   turns a letter into a word character (`é` → `e`), which would move the
 *   boundary; a punctuation fold keeps a non-word character non-word.
 */
function ocrFoldPattern(source: string): { source: string; folded: [string, string][] } | undefined {
  const cps = [...source];
  const folded: [string, string][] = [];
  let out = '';
  let boundary = false;
  // The groups open here, innermost last (`Group`).
  const groups: Group[] = [];
  /** What the innermost group's alternative matches now gains: a literal text, or something else (undefined). */
  const gain = (text: string | undefined) => {
    const top = groups.at(-1);
    if (top !== undefined && top.text !== undefined) top.text = text === undefined ? undefined : top.text + text;
  };
  /** Ends the innermost group's alternative: dropped when an earlier one matches the same literal text. */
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
        // An escaped ASCII punctuation mark is that mark; any other escape is taken as no literal text (erring safe).
        gain(next !== undefined && /[!-/:-@[-`{-~]/.test(next) ? next : undefined);
      }
      i++;
      continue;
    }
    if (c === '(') {
      gain(undefined);
      // `(`, `(?:` or `(?<name>`, written as it is. Any other `(?` is not folded: a lookaround (`(?=`, `(?!`,
      // `(?<=`, `(?<!`), or a modifier group (`(?i:…)`) where the engine has them, whose flags and what it holds
      // are not read here.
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
      // A group repeated more than once with a fold inside is not folded (`repeats`).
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
  // Without the `u` flag a word character is ASCII: a folded punctuation mark
  // stays a non-word character, but a folded letter (`é` → `e`) becomes a word
  // character, which would move a word boundary.
  if (boundary && folded.some(([, f]) => /\w/.test(f))) return undefined;
  return { source: out, folded };
}

/**
 * Whether a quantifier at `cps[at]` lets what it follows match more than once:
 * `*`, `+`, or a `{n}`, `{n,}` or `{n,m}` whose upper bound is over 1 (a `{` in
 * any other form is a literal). A group so repeated with a fold inside could
 * match one place two ways once folded — `(?:’|')+` is `(?:'|')+` — and a
 * failing reading would be tried every way it splits, which takes exponential
 * time by the fold's own doing. So such a pattern is not folded: the reading as
 * read decides. Two cases this leaves are bounded by the time bound every
 * match runs under instead (util/user-regex.ts, ADR 0048): a loop ambiguous
 * as written (`(\w+\s?)+`), which can take that long on a folded reading as on
 * any reading; and a fold beside an ASCII twin that is no literal text, so
 * `ocrFoldPattern` does not drop it (`(?:’|\x27)`, `(?:’|['])`, `(?:’|'b?)`
 * written out twenty-seven times: seconds on twenty-seven `'` then `a`,
 * unbounded).
 */
function repeats(cps: readonly string[], at: number): boolean {
  const q = cps[at];
  if (q === '*' || q === '+') return true;
  const braces = /^\{(\d+)(,(\d*))?\}/.exec(cps.slice(at).join(''));
  if (braces === null) return false;
  const most = braces[2] === undefined ? braces[1] : braces[3];
  return most === '' || Number(most) > 1;
}

/**
 * Whether `source` names no character the fold changes — neither literally nor
 * by an escape. Every character the fold changes is outside ASCII, so every
 * escape naming a character outside ASCII counts: `\u2019`, `\xe9`, and an
 * octal escape from `\200` up (`\351` is `é`; in a pattern with that many
 * groups it would be a backreference — counted all the same, erring safe). The
 * rest name ASCII or no one character in a pattern without the `u` flag, as
 * `readingMatch` runs every pattern: a shorter octal escape and `\0` stay below
 * `\200`, `\cA` is a control character, `\1` a backreference (or U+0001 in a
 * pattern with no group), `\u{e9}` and `\p{L}` the literal `u{e9}` and `p{L}`.
 * A doubled backslash before one counts too, erring safe. Such a pattern is
 * also tried, as written, on the folded reading, so what it accepts of a
 * typographic or accented character it accepts of that character's ASCII form
 * too: a literal `'` matches a `’` read, and so does a class or escape that
 * leaves typographic and accented characters out — `^[a-z]+$` passes on
 * `résumé`, `^\w+$` on `café`, with a note. A negated class with a range
 * reaching past ASCII (`negatedPastAscii`) is not such a class: `[^¿-ſ]`
 * refuses `é` and would admit its `e`. A pattern that names one is written as
 * the screen reads (`ocrFoldPattern` folds it instead): `(?<!’)s$` must still
 * see the `’` a reading has.
 */
function foldFree(source: string): boolean {
  if (ocrFold(source) !== source) return false;
  for (const m of source.matchAll(/\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|[23][0-7]{2})/g)) {
    // No hex digits: an octal escape, `\200` or above.
    if (m[1] === undefined && m[2] === undefined) return false;
    if (parseInt(m[1] ?? m[2], 16) > 0x7f) return false;
  }
  return !negatedPastAscii(source);
}

/**
 * Whether `source` holds a negated class with a range reaching past ASCII
 * (`[^¿-ſ]`, `[^×-÷]`): it refuses fold characters it names by no character
 * (`é` inside `¿-ſ`), and admits their folds (`e`), so the folded reading
 * would pass where the reading as read fails. A class escape (`[^\W]`, which
 * is `\w`) is not counted: it reads on the folded reading as `\w` does, which
 * `foldFree` lets pass `café` folded, with a note.
 */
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

/**
 * The characters of `read` the fold changed, as `[read, fold]` pairs, where
 * their folds lie in `[start, end)` of `ocrFold(read)` (a dropped mark: where
 * it stood, `end` included) — what a match found there in the folded reading
 * took on trust.
 */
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

/** The control character each one-letter control escape stands for. */
const CONTROL_ESCAPES: Readonly<Record<string, string>> = { b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };

/**
 * One member of a class as the engine reads it in a pattern without the `u`
 * flag: `size`, its length in code points, and `char`, the one character it
 * lists — absent for a class escape (`\d`, `\W`), with `wide` when that
 * escape holds characters the fold changes (`\D`, `\W` and `\S` hold every
 * one, the marks it drops among them; `\d`, `\w` and `\s` none).
 */
interface ClassMember {
  size: number;
  char?: string;
  wide?: boolean;
}

/** `n` hex digits from `cps[at]` as the character they name, or undefined when there are not `n` of them. */
function hexChar(cps: readonly string[], at: number, n: number): string | undefined {
  const digits = cps.slice(at, at + n).join('');
  return /^[0-9a-fA-F]+$/.test(digits) && digits.length === n ? String.fromCharCode(parseInt(digits, 16)) : undefined;
}

/**
 * The class member at `cps[i]`, a whole escape one member: `\xe9` and `\351`
 * are `é`, `\u2013` is `–`, `\cJ` and `\t` control characters, `\–` the `–`
 * itself. An escape the engine reads as no escape is the character after the
 * backslash, and what follows it members of their own: `\x4` is `x` then `4`,
 * `\u{e9}` is `u` then `{`, `e`, `9` and `}`; `\c` before anything but a
 * letter, digit or `_` is a backslash, the `c` a member of its own.
 */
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
  // A legacy octal escape: up to three digits from `0`–`3`, up to two from `4`–`7`.
  const octal = /^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/.exec(cps.slice(i + 1, i + 4).join(''));
  if (octal !== null) return { size: 1 + octal[0].length, char: String.fromCharCode(parseInt(octal[0], 8)) };
  return { size: 2, char: CONTROL_ESCAPES[next] ?? next };
}

/**
 * The class opening at `cps[start]` as the engine reads it: whether it is
 * negated, the index of its closing `]`, every lone member's character (not a
 * range endpoint, not a class escape), `pastAscii` when a range reaches past
 * ASCII (every character the fold changes is outside it), and `exact`, false
 * when it holds what no list of characters names — such a range, or a class
 * escape holding fold characters (`ClassMember`'s `wide`). Undefined for a
 * class that does not close.
 */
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
  // The pattern compiles as written (readingMatch), so a class read as the
  // engine reads it closes; one that does not is no class this can fold.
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

/**
 * The class opening at `cps[start]`, with the fold of each lone member added
 * — whether or not the class admits it already — and every lone member the
 * fold changes as `added`; or undefined for a negated class the fold cannot
 * keep refusing what it refuses as written. A member is one character or one
 * whole escape (`classMemberAt`), and `x-y` is a range when both ends are one
 * character each and the `-` is written bare.
 *
 * A range stays as written, never expanded: a positive class then admits
 * fewer folds. A negated class refuses a fold character's fold beside it, so
 * on the folded reading it refuses what it refused as read; that holds only
 * when it can name every fold character it refuses. A range reaching past
 * ASCII (`[^à-ÿ]`, `[^\xe0-\xff]`), a class escape holding fold characters
 * (`[^\W]`) or a mark (`[^\u0301]`, whose fold is nothing, gone from the
 * folded reading) it cannot: `^x[^à-ÿ]’$` on a reading `xé’` folded would be
 * `[^à-ÿ]` on `e`, which it admits. Such a pattern is not folded at all.
 */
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
  // Each fold is an alternative beside the class as written, never a member
  // appended inside it (after a trailing `-` it would make a range): a
  // listed character's fold is one more string the class accepts where the
  // character stands, or, negated, one more it refuses. The class as written
  // is guarded by a lookahead for the folds, so each place in a reading
  // matches one way: where the class admits a fold too (`[.…]` admits `.`, its
  // fold `...` three of them), two ways would let a failing run of it be
  // tried every way it splits, which takes exponential time. A mark's fold,
  // nothing, is no guard (it would refuse every place), only an alternative.
  const folds = [...new Set(added.map(([, f]) => escapeRegExp(f)))];
  const guard = folds.filter((f) => f !== '').join('|');
  const before = guard === '' ? '' : `(?!${guard})`;
  return { text: negated ? `(?:${before}${text})` : `(?:${before}${text}|${folds.join('|')})`, end, added };
}

/**
 * A letter of the app's copy the recognizer reads as other characters, beyond
 * dropping its marks — measured, and ONE WAY: the copy's letter may be read as
 * these, never the reverse (an apostrophe or an `í` in the copy is the copy's
 * own). Each is a misreading of a glyph, not of a language:
 * - `Ľ ľ ď ť` — the caron drawn as an apostrophe beside the letter (Unicode's
 *   "caron with vertical comma form"); Vision reads `Ľubomír` as `L'ubomír` on
 *   both platforms. `Ď` and `Ť` take a normal caron above and are not listed.
 * - `Ĺ ĺ` — the l with acute read as an i with acute (`dĺžeň` as `dížeň`; with
 *   the í's mark dropped as well, `dižeň`).
 * docs/bugs/2026-10-16-lab-ocr-assert-fails-on-slovak-l-caron-and-l-acute-the-recognizer-reads-as-other-letters.md
 */
const MISREADINGS: Readonly<Record<string, readonly string[]>> = {
  Ľ: ["L'"],
  ľ: ["l'"],
  ď: ["d'"],
  ť: ["t'"],
  Ĺ: ['Í'],
  ĺ: ['í'],
};

/**
 * A grouped number of the copy — 1 to 3 digits, then one or more groups of
 * exactly 3, each after one space, and no digit (nor a space and a digit)
 * either side, nor a decimal mark after a digit before it (`1,234 567` is a
 * fraction's digits and another number): `1 234`, `12 345,00`, `1 234 567`. A space between its groups
 * the recognizer may read as nothing — Vision reads iOS's narrow-NBSP separators so
 * (`12 345,00` as `12345,00`), and its NBSP ones on macOS 27.0.1, not on 27.3 —
 * and leaving one out changes no digit nor its place. Any other space stays: `12 34`, `1 2345`, `12 34 567`
 * and an IBAN's groups of four are two numbers, or no grouped one. Matched on
 * the copy as compared, whitespace collapsed (verify/text-parity.ts
 * `normalizeText`), so a typed ASCII space counts like the app's NBSP: the
 * shape is the guard, not the code point. A fixed pattern, never built from
 * the text. docs/bugs/2026-10-16-lab-ios-ocr-assert-fails-on-an-amount-whose-nbsp-thousands-separator-the-recognizer-reads-as-nothing.md
 */
const GROUPED_NUMBER = /(?<!\d)(?<!\d )(?<!\d[.,])\d{1,3}(?: \d{3})+(?!\d)(?! \d)/g;

/**
 * A way the recognizer may read a unit of the copy beyond the unit's own fold
 * — copy → reading only: a misreading, or a separator read as nothing.
 */
type Way = 'letters' | 'separator';

/** A kind of difference the recognizer makes between the app's copy and its reading: the fold's own, or a way beyond it. */
type Kind = 'punctuation' | 'diacritics' | Way;

/** What the recognizer cannot tell apart, per kind, in the order a note names them — said of neither side. */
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

/** `the recognizer does not tell …, nor …` for the kinds present, in CANNOT_TELL's order. */
const reasonFor = (kinds: ReadonlySet<Kind>): string =>
  `the recognizer does not tell ${(Object.keys(CANNOT_TELL) as Kind[])
    .filter((kind) => kinds.has(kind))
    .map((kind) => CANNOT_TELL[kind])
    .join(', nor ')}`;

/**
 * Why folded pairs are forgiven, naming only the kinds present: a punctuation
 * look-alike (`’ vs '`, either way round), a letter's diacritics (`ť vs t`), or
 * both — `the recognizer does not tell typographic punctuation from its ASCII
 * look-alike, nor a letter with diacritics from one without`.
 */
const foldReason = (pairs: readonly (readonly [string, string])[]): string =>
  reasonFor(new Set(pairs.flatMap(([a, b]) => foldKinds(a + b))));

/**
 * One way a unit of the copy may come out of the recognizer: as `raw`, which
 * the fold makes `folded`; `kind` names a way beyond the unit's own fold — a
 * misreading (`letters`) or a separator read as nothing (`separator`).
 */
interface Reading {
  raw: string;
  folded: string;
  kind?: Way;
}

/**
 * One character of the app's copy, with every way the recognizer may read it
 * — its own fold first — and, inside a grouped number, which one (its start).
 */
interface Unit {
  text: string;
  readings: readonly Reading[];
  group?: number;
}

/** Per code point of the copy, the start of the grouped number (`GROUPED_NUMBER`) it lies in, if any. */
function groupsOf(chars: readonly string[]): (number | undefined)[] {
  const group: (number | undefined)[] = [];
  // A match's UTF-16 offset as the index of its code point.
  const charAt: number[] = [];
  chars.forEach((c, k) => {
    for (let u = 0; u < c.length; u++) charAt.push(k);
  });
  for (const m of chars.join('').matchAll(GROUPED_NUMBER)) {
    // The pattern is ASCII, so its match is as many code points as UTF-16 units.
    const start = charAt[m.index];
    for (let k = start; k < start + m[0].length; k++) group[k] = start;
  }
  return group;
}

/**
 * The copy as units, one per composed code point: each read as itself folded,
 * or as one of its misreadings folded (a misread `ĺ` as `í` may lose the
 * `í`'s mark as well), and a space between a grouped number's groups as
 * nothing too.
 */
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

/** A unit of the copy with the reading the alignment chose for it. */
type ReadUnit = Reading & { text: string };

/**
 * Each unit as the alignment read it — except a grouped number with a
 * separator read as nothing, which is read as one whole (`12 345` read as
 * `12345`), so a note names the number rather than an invisible space.
 */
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

/** How the alignment first reached a position of the folded reading: from which position, by which reading of the unit. */
interface Step {
  from: number;
  pick: number;
}

/**
 * Which reading of each unit spells `folded` (the folded reading) left to
 * right, or undefined when none does. A set of reachable positions per unit,
 * each remembering how it was first reached: linear in the units times the
 * positions reachable (a handful), no backtracking, no pattern built from the
 * text.
 */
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

/** How a reading differs from the app's copy only in what the recognizer may read it as. */
export interface RecognizerDifference {
  /**
   * The spans that differ, as `[copy, read]` — the copy's side first, each the
   * smallest stretch of both whose folds line up. None: the two differ only in
   * how their letters are encoded (`namePairs` says so).
   */
  pairs: readonly (readonly [string, string])[];
  /** Why that is forgiven — the recognizer's reason for the kinds of difference named. */
  reason: string;
}

/**
 * How `read` differs from the app's `copy` ONLY in what the recognizer may
 * read it as — undefined when the two are equal, or differ in more.
 *
 * The copy is split into units, one per character, each offering what the
 * recognizer may read it as; the units are matched left to right against the
 * folded reading (`align`). Then copy and reading are walked side by side
 * along those folds, and wherever two stretches that fold alike are spelled
 * differently, that pair is named. So `it’s Bob’s` read as `it's Bob’s` names
 * `’ vs '` once — the second `’` was read as written.
 */
export function readingDifference(copy: string, read: string): RecognizerDifference | undefined {
  if (copy === read) return undefined;
  const units = unitsOf(copy);
  const picks = align(units, ocrFold(read));
  if (picks === undefined) return undefined;
  const { pairs, kinds } = differingSpans(asRead(units, picks), charsOf(read));
  return { pairs, reason: pairs.length > 0 ? reasonFor(kinds) : 'the same letters, encoded differently' };
}

/**
 * The copy as the alignment read it (`a`) and the reading's characters (`b`),
 * walked side by side along their folds into the smallest aligned spans: each
 * span spelled differently on the two sides is a pair, `[copy, read]`, and the
 * kinds of difference it shows are gathered for the reason.
 */
function differingSpans(a: readonly ReadUnit[], b: readonly string[]): { pairs: [string, string][]; kinds: Set<Kind> } {
  const pairs: [string, string][] = [];
  const kinds = new Set<Kind>();
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    // One aligned span: grow the side whose fold is shorter until both folds
    // have the same length (equal, since the alignment spelled the reading).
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
    // The span's ways beyond the fold (a misreading, a dropped separator), and the fold's own kinds where the
    // reading is not the copy as those ways would write it.
    for (const kind of ways) kinds.add(kind);
    if (rawA !== spanB) for (const kind of foldKinds(rawA + spanB)) kinds.add(kind);
  }
  return { pairs, kinds };
}

/** How a reading matches a `match` pattern: as read (`{}`, no `folded`), or only with characters folded. */
export interface ReadingMatch {
  /** The characters folded for the match; absent when the reading matched as read. */
  folded?: FoldedMatch;
}

/** The characters a `match` pattern's answer took on trust, and of which side. */
export interface FoldedMatch {
  /** Whose characters were folded: the pattern's own (`ocrFoldPattern`) or the reading's (`foldFree`). */
  of: 'pattern' | 'reading';
  /** The characters folded, as `[as written, folded]`. */
  pairs: readonly (readonly [string, string])[];
  /** Why that is forgiven — the recognizer's reason for the kinds of fold named. */
  reason: string;
}

/**
 * Whether `read` matches the `match` pattern `pattern` — undefined when it
 * does not, even folded.
 *
 * Tried in this order, the first that matches answering: the pattern as
 * written on the reading as read; the folded pattern (`ocrFoldPattern`) on
 * the folded reading; and, for a pattern naming no character the fold
 * changes (`foldFree`), the pattern as written on the folded reading. The
 * fold only, both ways round, never a misreading or a dropped separator
 * (ADR 0025's residual R1), and case is not folded: `^Payee's game$` still
 * fails on `Payee’s name`.
 *
 * The pattern as written must compile (an assert refuses one at parse that
 * does not). A folded attempt the engine cannot run — a pattern the fold
 * leaves uncompilable, or one too large to run (V8 compiles a pattern
 * lazily: a long folded one overflows the stack on its first test) — is no
 * match. Every attempt runs under util/user-regex.ts's bound (ADR 0048): one
 * stopped there — or whose worker failed — throws its UserRegexError,
 * whichever attempt it was, since a stopped match is no verdict and so no NO
 * MATCH (`noVerdict`).
 */
export function readingMatch(pattern: string, read: string): ReadingMatch | undefined {
  if (userRegex(pattern).test(read)) return {};
  const ofPattern = patternFoldMatch(pattern, read);
  if (ofPattern !== undefined) return { folded: { of: 'pattern', pairs: ofPattern, reason: foldReason(ofPattern) } };
  const ofReading = readingFoldMatch(pattern, read);
  if (ofReading !== undefined) return { folded: { of: 'reading', pairs: ofReading, reason: foldReason(ofReading) } };
  return undefined;
}

/**
 * Whether a folded attempt's throw is no verdict, to propagate: a UserRegexError but the engine's own refusal
 * (RegexEngineError, a folded pattern too large to run), which is no match.
 */
const noVerdict = (e: unknown): boolean => e instanceof UserRegexError && !(e instanceof RegexEngineError);

/** The folded pattern on the folded reading: the pattern's characters it folded when that matches, else undefined. */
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

/**
 * The pattern as written on the folded reading, for a pattern with nothing of
 * its own to fold (`foldFree`): the reading's characters it folded where the
 * pattern matched — all it folded when the match spans none of them (`(?<=')s`
 * on `’s`) — else undefined.
 */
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

/** A combining mark shown on a dotted circle, so a note can print it on its own. */
const shown = (c: string): string => (c === '' ? 'nothing' : /^\p{M}/u.test(c) ? `◌${c}` : c);

/**
 * `’ vs ', … vs ...` — folded characters as a note names them, each pair once;
 * no pair at all is two strings that differ only in how letters are encoded.
 */
export const namePairs = (pairs: readonly (readonly [string, string])[]): string =>
  pairs.length === 0 ?
    'composed vs decomposed characters'
  : [...new Set(pairs.map(([a, b]) => `${shown(a)} vs ${shown(b)}`))].join(', ');
