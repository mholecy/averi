import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { namePairs, ocrFold, readingDifference, readingMatch } from '../../src/verify/ocr-fold.js';
import { MATCH_BUDGET_MS, RegexTimeoutError } from '../../src/util/user-regex.js';

/**
 * `pattern` as written, and with `x{0,100}` after its `^`, which keeps it off V8's linear engine (ADR 0048): a timing
 * test of the fold's own rules runs both, since on the linear engine a fold that made a place ambiguous would still be
 * fast, and off it, it is stopped at the bound and throws.
 */
const onBothEngines = (pattern: string): string[] => [pattern, pattern.replace(/^\^/, '^x{0,100}')];

/**
 * The recognizer's fold over strings (src/verify/ocr-fold.ts): what a `match`
 * pattern accepts of a reading (`readingMatch`), and what the recognizer may
 * read the app's copy as (`readingDifference`, ADR 0025). The ocr assert's own
 * tests (tests/verify/text-parity.test.ts, `evaluateOcrAssert`) pin the words
 * a reply says of them.
 */

describe('readingMatch', () => {
  it('a reading the pattern matches as read folds nothing', () => {
    expect(readingMatch('^Payee’s name$', 'Payee’s name')).toEqual({});
  });

  it("a pattern naming typographic or accented characters matches a reading of their ASCII only with its own folded, saying which and why", () => {
    expect(readingMatch('^Späť…$', 'Spat...')).toEqual({
      folded: {
        of: 'pattern',
        pairs: [
          ['ä', 'a'],
          ['ť', 't'],
          ['…', '...'],
        ],
        reason:
          'the recognizer does not tell typographic punctuation from its ASCII look-alike, nor a letter with diacritics from one without',
      },
    });
  });

  it("a pattern naming no fold character runs on the folded reading too, naming the reading's characters folded where it matched", () => {
    expect(readingMatch("Payee's", 'Payee’s náme')).toEqual({
      folded: {
        of: 'reading',
        pairs: [['’', "'"]],
        reason: 'the recognizer does not tell typographic punctuation from its ASCII look-alike',
      },
    });
    expect(readingMatch('^Prihlasit sa$', 'Prihlásiť sa')).toEqual({
      folded: {
        of: 'reading',
        pairs: [
          ['á', 'a'],
          ['ť', 't'],
        ],
        reason: 'the recognizer does not tell a letter with diacritics from one without',
      },
    });
  });

  it("a match spanning none of the reading's folded characters names all it folded", () => {
    // `’s` folds to `'s`: the lookbehind sees the `'`, the match is the `s` alone.
    expect(readingMatch("(?<=')s", 'it’s')).toEqual({
      folded: {
        of: 'reading',
        pairs: [['’', "'"]],
        reason: 'the recognizer does not tell typographic punctuation from its ASCII look-alike',
      },
    });
  });

  it("a mark the fold drops right where the match ends is the match's", () => {
    // No letter composes `t` with a grave: the mark stays a character of its own, folded to nothing where the match
    // `at` ends (a space follows only once it is dropped) — named alone, not with the reading's `’` beyond the match.
    expect(readingMatch('^at(?= )', 'at\u0300 it’s')?.folded?.pairs).toEqual([['\u0300', '']]);
  });

  it('a class folds as a whole: listing a fold character beside its fold admits a reading of the fold, as alone', () => {
    const dash = {
      folded: {
        of: 'pattern',
        pairs: [['–', '-']],
        reason: 'the recognizer does not tell typographic punctuation from its ASCII look-alike',
      },
    };
    expect(readingMatch('^x[–]y$', 'x—y')).toEqual(dash);
    expect(readingMatch('^x[–-]y$', 'x—y')).toEqual(dash);
    expect(readingMatch('^x[-–]y$', 'x—y')).toEqual(dash);
    expect(readingMatch('^x[–\\-a]y$', 'x—y')).toEqual(dash);
    // Each fold character the class lists is named, the second's fold already listed by the first's.
    expect(readingMatch('^x[–—]y$', 'x-y')?.folded?.pairs).toEqual([
      ['–', '-'],
      ['—', '-'],
    ]);
    // A class matches one character, and `…` folds to three: never a class of dots.
    expect(readingMatch('^a[…]$', 'a.')).toBeUndefined();
    // Negated, it refuses the fold on the folded reading as well as as read.
    expect(readingMatch('^x[^–-]y$', 'x-y')).toBeUndefined();
    // A fold the class admits already joins it all the same, and a negated class refuses it, as it does beside a
    // member listed twice.
    expect(readingMatch('^x[a-z–]y$', 'x-y')).toEqual(dash);
    expect(readingMatch('^[\\xe0é]$', 'e')?.folded?.pairs).toEqual([
      ['à', 'a'],
      ['é', 'e'],
    ]);
    expect(readingMatch('^x[^a-z–]y$', 'x–y')).toBeUndefined();
    expect(readingMatch('^[^\\xe0é]$', 'é')).toBeUndefined();
    expect(readingMatch('^[^éé]$', 'é')).toBeUndefined();
    expect(readingMatch('^[^a-z–]’$', '–’')).toBeUndefined();
    expect(readingMatch('^[^\\xe0é]’$', 'é’')).toBeUndefined();
    expect(readingMatch('^x[^–-]y$', 'xay')).toEqual({});
  });

  it('a class member written as an escape folds as the character it names, the whole escape one member', () => {
    const dash = [['–', '-']];
    expect(readingMatch('^x[\\u2013]y$', 'x—y')?.folded?.pairs).toEqual(dash);
    expect(readingMatch('^x[\\x96\\u2013]y$', 'x-y')?.folded?.pairs).toEqual(dash);
    expect(readingMatch('^caf[\\xe9]$', 'cafe')?.folded?.pairs).toEqual([['é', 'e']]);
    expect(readingMatch('^caf[\\351]$', 'cafe')?.folded?.pairs).toEqual([['é', 'e']]);
    expect(readingMatch('^caf[\\–]$', 'caf-')?.folded?.pairs).toEqual(dash);
    // Every escape is stepped over whole: `\t`, `\cJ`, `\b`, `\d`, `\x41`, `\101`, `\]` and `\\` list no fold
    // character, and what follows each is a member of its own.
    expect(readingMatch('^x[\\t\\cJ\\b\\d\\x41\\101\\]\\\\–]y$', 'x—y')?.folded?.pairs).toEqual(dash);
    // An escape of a fold character beside its fold, negated, refuses the fold as the character itself does.
    expect(readingMatch('^caf[^\\xe9]’$', "cafe'")).toBeUndefined();
    expect(readingMatch('^caf[^\\351]’$', 'cafa’')).toEqual({});
    expect(readingMatch("^caf[^\\351]’$", "cafa'")?.folded?.pairs).toEqual([
      ['é', 'e'],
      ['’', "'"],
    ]);
    // Without the `u` flag `\u{e9}` is no escape: `\u` is `u`, then `{`, `e`, `9` and `}` as written.
    expect(new RegExp('^[\\u{e9}]$').test('9')).toBe(true);
    expect(readingMatch('^x[\\u{e9}]–$', 'x9-')?.folded?.pairs).toEqual(dash);
  });

  it('a member whose fold is more than one character admits, or negated refuses, that fold where it stands', () => {
    expect(readingMatch('^a[…]$', 'a...')?.folded?.pairs).toEqual([['…', '...']]);
    expect(readingMatch('^a[…b]+$', 'a...b...')?.folded?.pairs).toEqual([['…', '...']]);
    // `[^…]+` refuses the `…` a reading `x…’` holds; on the folded reading it refuses its `...` too.
    expect(new RegExp('^x[^…]+’$').test('x…’')).toBe(false);
    expect(readingMatch('^x[^…]+’$', 'x…’')).toBeUndefined();
    expect(readingMatch('^x[^…]+’$', "xab'")?.folded?.pairs).toEqual([
      ['…', '...'],
      ['’', "'"],
    ]);
  });

  it('a negated class with a range or class escape reaching a fold character is not folded: as read decides', () => {
    // `[^à-ÿ]` refuses `é`; folded, `é` is `e`, which a range left as written would admit.
    expect(new RegExp('^x[^à-ÿ]’$').test('xé’')).toBe(false);
    expect(readingMatch('^x[^à-ÿ]’$', 'xé’')).toBeUndefined();
    expect(readingMatch("^x[^à-ÿ]’$", "xa'")).toBeUndefined();
    expect(readingMatch('^x[^à-ÿ]’$', 'xa’')).toEqual({});
    expect(readingMatch('^x[^\\xe0-\\xff]’$', 'xé’')).toBeUndefined();
    expect(readingMatch('^x[^\\340-\\377]’$', 'xé’')).toBeUndefined();
    expect(readingMatch('^x[^\\u00e0-\\u00ff]’$', 'xé’')).toBeUndefined();
    expect(readingMatch('^x[^\\W]’$', 'xé’')).toBeUndefined();
    // `\D` and `\S` hold the marks the fold drops: `[^\D]` refuses a mark before a digit the folded reading lacks.
    expect(readingMatch('^x[^\\D]’$', 'x\u03011’')).toBeUndefined();
    expect(readingMatch('^x[^\\S]’$', 'x\u0301 ’')).toBeUndefined();
    // `\u{a}-é` is the range `}`-`é`, reaching past ASCII.
    expect(readingMatch('^x[^\\u{a}-é]’$', 'xé’')).toBeUndefined();
    // A mark the fold drops cannot be refused on the folded reading, where it is gone.
    expect(readingMatch("^x[^\\u0301]’$", "xa'")).toBeUndefined();
    expect(readingMatch("^x[^\\u0301]?’$", "x'")).toBeUndefined();
    // A range or class escape within ASCII reaches no fold character, and a `-` that ends no range is a member.
    expect(readingMatch("^x[^a-z]’$", "x1'")?.folded?.pairs).toEqual([['’', "'"]]);
    expect(readingMatch("^x[^\\x41-\\x5a\\d\\w\\s]’$", "x.'")?.folded?.pairs).toEqual([['’', "'"]]);
    expect(readingMatch("^x[^\\w-é]’$", "xa'")).toBeUndefined();
    expect(readingMatch("^x[^\\w-é]’$", "x.'")?.folded?.pairs).toEqual([
      ['é', 'e'],
      ['’', "'"],
    ]);
    expect(readingMatch("^x[^a\\-é]’$", "xb'")?.folded?.pairs).toEqual([
      ['é', 'e'],
      ['’', "'"],
    ]);
    // A positive class keeps a range as written: it admits fewer folds, never more.
    expect(readingMatch('^x[à-ÿ]$', 'xe')).toBeUndefined();
    // A range's escaped end is the whole escape: `\xe9-ÿ` is `é`-`ÿ`, no lone `é`.
    expect(readingMatch('^x[\\xe9-ÿ]$', 'xe')).toBeUndefined();
    expect(readingMatch('^x[à-ÿ]’$', "xé'")).toBeUndefined();
    expect(readingMatch('^x[à-ÿ]’$', "x÷'")?.folded?.pairs).toEqual([['’', "'"]]);
    // A positive class listing a mark admits the nothing it folds to.
    expect(readingMatch('^e[\\u0301]$', 'é')?.folded?.pairs).toEqual([['\u0301', '']]);
  });

  it('a pattern naming a fold character is never run as written on the folded reading', () => {
    // An escape naming one counts, as `’` and `\xe9` do.
    expect(readingMatch('^it\\u2019s$', "it's")).toBeUndefined();
    expect(readingMatch('^caf\\xe9$', 'cafe')).toBeUndefined();
    expect(readingMatch('^it\\u0027s$', 'it’s')?.folded?.of).toBe('reading');
    expect(readingMatch('^caf\\x65$', 'café')?.folded?.of).toBe('reading');
  });

  it('an octal escape naming a character outside ASCII counts as one naming a fold character; a backreference does not', () => {
    // `\351` is `é` in a pattern without the `u` flag: run on the folded reading, the lookbehind would never see it.
    expect(new RegExp('(?<!\\351)s$').test('cafés')).toBe(false);
    expect(readingMatch('(?<!\\351)s$', 'cafés')).toBeUndefined();
    // `\100` is `@`, ASCII; `\1` names a group — neither names a fold character.
    expect(readingMatch('^caf\\100$', 'caf@')).toEqual({});
    // `\240` is a no-break space: outside ASCII, so counted too, as `\xa0` is — erring safe.
    expect(readingMatch('^caf\\240?e$', 'café')).toBeUndefined();
    expect(readingMatch('^ca\\100e$', 'ca@é')?.folded?.of).toBe('reading');
    expect(readingMatch('^(e)\\1s$', 'eés')?.folded?.of).toBe('reading');
  });

  it('a folded pattern the engine cannot run is no match, never a throw', () => {
    // `’` ten thousand times compiles as written; folded, ten thousand `(?:')` groups run on the linear engine, and off
    // it (`x{0,100}`, ADR 0048) overflow the backtracking engine's stack on their first test, in the worker.
    for (const pattern of ['’'.repeat(10_000), `x{0,100}${'’'.repeat(10_000)}`]) {
      expect(() => readingMatch(pattern, 'x')).not.toThrow();
      expect(readingMatch(pattern, 'x')).toBeUndefined();
    }
  });

  it('a pattern the fold could not fold safely is no match on a reading it matches only folded', () => {
    // A lookaround would see the characters a folded literal stands for; a word boundary would move with `é` → `e`.
    expect(readingMatch("’(?<=')", "'")).toBeUndefined();
    expect(readingMatch('\\bcafé\\b', 'cafe')).toBeUndefined();
    // A punctuation fold keeps a non-word character non-word: the boundary stays.
    expect(readingMatch('\\bit’s\\b', "it's")?.folded?.of).toBe('pattern');
  });

  it('a reading neither as read nor folded is no match: case is not folded', () => {
    expect(readingMatch('Payee’s name', "Payee's game")).toBeUndefined();
    expect(readingMatch('^Payee’s$', 'payee’s')).toBeUndefined();
  });
});

describe('readingDifference', () => {
  const PUNCTUATION = 'the recognizer does not tell typographic punctuation from its ASCII look-alike';
  const LETTERS = 'the recognizer does not tell a letter from the look-alike it is read as';
  const SEPARATOR = 'a thousands separator between digit groups from no space';

  it('equal strings, and strings that differ in more than the recognizer may read, are no difference', () => {
    expect(readingDifference('abc', 'abc')).toBeUndefined();
    expect(readingDifference('Payee’s name', "Payee's game")).toBeUndefined();
  });

  it('names each differing span once, the copy first: the second `’` was read as written', () => {
    expect(readingDifference('it’s Bob’s', "it's Bob’s")).toEqual({ pairs: [['’', "'"]], reason: PUNCTUATION });
  });

  it('a letter misread runs copy → reading only (D1, D4)', () => {
    expect(readingDifference('Ľubomír', "L'ubomír")).toEqual({ pairs: [['Ľ', "L'"]], reason: LETTERS });
    expect(readingDifference("L'ubomír", 'Ľubomír')).toBeUndefined();
    expect(readingDifference('dĺžeň', 'dižeň')).toEqual({
      pairs: [['ĺ', 'i']],
      reason: `${LETTERS}, nor a letter with diacritics from one without`,
    });
  });

  it("a grouped number's separators read as nothing are named as the whole number; a space between two numbers stays (D2)", () => {
    expect(readingDifference('1 234 567', '1234567')).toEqual({
      pairs: [['1 234 567', '1234567']],
      reason: `the recognizer does not tell ${SEPARATOR}`,
    });
    expect(readingDifference('−12 345,00 EUR', '-12345,00 EUR')).toEqual({
      pairs: [
        ['−', '-'],
        ['12 345', '12345'],
      ],
      reason: `${PUNCTUATION}, nor ${SEPARATOR}`,
    });
    expect(readingDifference('12 34', '1234')).toBeUndefined();
    expect(readingDifference('1234', '1 234')).toBeUndefined();
  });

  it('composed and decomposed letters differ in no pair', () => {
    expect(readingDifference('ť', 'ť')).toEqual({ pairs: [], reason: 'the same letters, encoded differently' });
  });
});

// verify/text-hint.ts#foldedTextHint quotes its hit in either scope, a masked input's reading included, because a
// fold touches no mask character: a partly masked reading is folded to no other text, so the hint never says it as
// anything the caller did not write (A147).
describe('ocr-fold — the mask characters are no recognizer reading', () => {
  it.each(['•', '●', '∙', '·', '*'])('%s folds to itself and is read as nothing else', (mask) => {
    expect(ocrFold(`${mask}${mask}t`)).toBe(`${mask}${mask}t`);
    expect(readingDifference(`${mask}${mask}t`, 'abt')).toBeUndefined();
  });
});

// String tests of the fold's own parts (A159): each asked through readingMatch, readingDifference, ocrFold and
// namePairs, so tests/verify/ocr-fold.test.ts alone holds src/verify/ocr-fold.ts in the mutation run.
describe('ocrFold — the punctuation look-alikes and the marks', () => {
  it.each([
    ['’', "'"],
    ['‘', "'"],
    ['ʼ', "'"],
    ['′', "'"],
    ['‛', "'"],
    ['“', '"'],
    ['”', '"'],
    ['„', '"'],
    ['″', '"'],
    ['–', '-'],
    ['—', '-'],
    ['‒', '-'],
    ['−', '-'],
    ['…', '...'],
  ])('%s folds to %s', (typographic, ascii) => {
    expect(ocrFold(`a${typographic}b`)).toBe(`a${ascii}b`);
  });

  it('drops Latin combining marks only, recomposing the rest', () => {
    expect(ocrFold('Prihlásiť')).toBe('Prihlasit');
    expect(ocrFold('한 が')).toBe('한 が');
  });
});

describe('readingMatch — the pattern folded (ocrFoldPattern)', () => {
  const pairsOf = (pattern: string, read: string) => readingMatch(pattern, read)?.folded?.pairs;

  it('an identity escape of a fold character outside a class folds as the character; of another, stays', () => {
    expect(pairsOf('^x\\–y$', 'x-y')).toEqual([['–', '-']]);
    expect(pairsOf('^caf\\é$', 'cafe')).toEqual([['é', 'e']]);
    expect(readingMatch("^\\÷'$", '÷’')?.folded).toEqual({
      of: 'reading',
      pairs: [['’', "'"]],
      reason: 'the recognizer does not tell typographic punctuation from its ASCII look-alike',
    });
    expect(pairsOf('^\\d’$', "1'")).toEqual([['’', "'"]]);
  });

  it('a word boundary written `\\B` counts as `\\b` does; another escape is no boundary', () => {
    expect(readingMatch('^x\\Bé$', 'xe')).toBeUndefined();
    expect(pairsOf('^\\dcafé$', '1cafe')).toEqual([['é', 'e']]);
  });

  it("a backreference's name stays as written, and what follows it folds; `\\k` without `<` is a `k`", () => {
    expect(pairsOf('^(?<n>é)\\k<n>é$', 'eee')).toEqual([
      ['é', 'e'],
      ['é', 'e'],
    ]);
    expect(pairsOf('^(?<náme>é)\\k<náme>$', 'ee')).toEqual([['é', 'e']]);
    expect(pairsOf('^\\ké$', 'ke')).toEqual([['é', 'e']]);
    // With no group named, `\k<` is the characters `k<`; with no `>` after, the rest stays as written.
    expect(readingMatch("^x\\k<é’$", "xk<é'")).toBeUndefined();
    // Another escape before a `<` names nothing; a `>` before `\k<` ends no name.
    expect(pairsOf("^\\d<’$", "1<'")).toEqual([['’', "'"]]);
    expect(pairsOf('^(?<n>é)>\\k<n>é$', 'e>ee')).toEqual([
      ['é', 'e'],
      ['é', 'e'],
    ]);
  });

  it('a lookahead or lookbehind of either kind leaves the pattern unfolded; another group folds', () => {
    expect(readingMatch("’(?=')", "''")).toBeUndefined();
    expect(readingMatch("’(?!')", "'")).toBeUndefined();
    expect(readingMatch('(?<!x)’', "'")).toBeUndefined();
    expect(readingMatch('(?<=x)’', "x'")).toBeUndefined();
    expect(pairsOf('(?:’)', "'")).toEqual([['’', "'"]]);
    expect(pairsOf('(’)', "'")).toEqual([['’', "'"]]);
    // A group's name stays as written: folded, `(?<né>` would not compile.
    expect(pairsOf("(?<né>x)’", "x'")).toEqual([['’', "'"]]);
    // `?=`, `?<=` and `?<` after anything but `(` are a quantifier and characters.
    expect(pairsOf("^a?=’$", "a='")).toEqual([['’', "'"]]);
    expect(pairsOf("^a?<=’$", "a<='")).toEqual([['’', "'"]]);
    expect(pairsOf("^a?<’$", "a<'")).toEqual([['’', "'"]]);
  });

  it('a word boundary with a letter folded leaves the pattern unfolded, whatever else is folded beside it', () => {
    expect(readingMatch("\\bcafé’", "cafe'")).toBeUndefined();
  });
});

describe('readingMatch — the members of a class (foldClass)', () => {
  const pairsOf = (pattern: string, read: string) => readingMatch(pattern, read)?.folded?.pairs;

  it('reads each escape to its own length, no further', () => {
    // `\x4` is `x` then `4`, the `]` after it still closing the class.
    expect(pairsOf('^x[\\x4]–$', 'x4-')).toEqual([['–', '-']]);
    // `\-` is a `-`: the four characters after it are members of their own, no `\uXXXX`.
    expect(pairsOf("^[\\-00e9]’$", "e'")).toEqual([['’', "'"]]);
    // `\c` before a `*` is a backslash, then `c` and `*`.
    expect(pairsOf('^x[\\c*–]y$', 'x—y')).toEqual([['–', '-']]);
    // `\–` is the `–`, the `1` after it a member, no octal escape.
    expect(pairsOf('^x[\\–1]y$', 'x-y')).toEqual([['–', '-']]);
    // `\4` is one octal digit when the next is none: the `é` after it is a member.
    expect(pairsOf("^[\\4é]’$", "e'")).toEqual([
      ['é', 'e'],
      ['’', "'"],
    ]);
  });

  it("names a range's end exactly: a control escape ends within ASCII", () => {
    expect(pairsOf("^[^\\x00-\\cJ]’$", "a'")).toEqual([['’', "'"]]);
    // A `-` right after the `^` is a member, no range from the `^`.
    expect(pairsOf("^x[^-é]’$", "xa'")).toEqual([
      ['é', 'e'],
      ['’', "'"],
    ]);
  });

  it('a negated `\\W` with a fold before it leaves the pattern unfolded', () => {
    expect(readingMatch("^’x[^\\W]$", "'xé")).toBeUndefined();
  });

  it('several folds of one class stand beside it, each its own alternative', () => {
    expect(pairsOf('^x[’–“]y$', 'x—y')).toEqual([
      ['’', "'"],
      ['–', '-'],
      ['“', '"'],
    ]);
  });
});

describe("readingMatch — the reading's characters a fold-free match took (readingFolds)", () => {
  const pairsOf = (pattern: string, read: string) => readingMatch(pattern, read)?.folded?.pairs;

  it('names only the characters inside the match: not one just before it, nor one just after', () => {
    expect(pairsOf("Payee'", 'Payee’é')).toEqual([['’', "'"]]);
    expect(pairsOf("'s", 'é’s')).toEqual([['’', "'"]]);
    expect(pairsOf("^'", '’ \u0300')).toEqual([['’', "'"]]);
  });

  it('a mark dropped where the match starts is its; one dropped before is not', () => {
    expect(pairsOf('e$', '’\u0300é')).toEqual([
      ['\u0300', ''],
      ['é', 'e'],
    ]);
    expect(pairsOf('e$', '’\u0300 é')).toEqual([['é', 'e']]);
  });

  it('an escape naming a character outside ASCII counts, `\\u`, `\\x` and octal; one naming ASCII does not', () => {
    // As written on the folded reading, the lookbehind would never see the typographic character it names.
    expect(readingMatch('(?<!\\u2019)s$', 'it’s')).toBeUndefined();
    expect(readingMatch('(?<!\\xe9)s$', 'cafés')).toBeUndefined();
    expect(readingMatch('^ca\\27e$', 'ca\u0017é')?.folded?.of).toBe('reading');
    expect(readingMatch('^ca\\x7fe$', 'ca\u007fé')?.folded?.of).toBe('reading');
  });
});

describe('readingDifference — the alignment', () => {
  const LETTERS = 'the recognizer does not tell a letter from the look-alike it is read as';

  it.each([
    ['Ľ', "L'"],
    ['ľ', "l'"],
    ['ď', "d'"],
    ['ť', "t'"],
    ['Ĺ', 'Í'],
    ['ĺ', 'í'],
  ])('%s may be read as %s', (copy, read) => {
    expect(readingDifference(`a${copy}b`, `a${read}b`)).toEqual({ pairs: [[copy, read]], reason: LETTERS });
  });

  it('reads no character more or fewer than the copy has: a reading longer, shorter, or without a leading space', () => {
    expect(readingDifference('ab', 'abc')).toBeUndefined();
    expect(readingDifference('ab', 'a')).toBeUndefined();
    expect(readingDifference(' 1', '1')).toBeUndefined();
    // Only a grouped number's space may be read as nothing, never its digits.
    expect(readingDifference('1 234', '1 24')).toBeUndefined();
  });

  it("a grouped number's shape: a letter or a decimal mark before it, a letter after", () => {
    const SEPARATOR = 'the recognizer does not tell a thousands separator between digit groups from no space';
    expect(readingDifference('a 1 234', 'a 1234')).toEqual({ pairs: [['1 234', '1234']], reason: SEPARATOR });
    expect(readingDifference('a,123 456', 'a,123456')).toEqual({ pairs: [['123 456', '123456']], reason: SEPARATOR });
    expect(readingDifference('1x123 456', '1x123456')).toEqual({ pairs: [['123 456', '123456']], reason: SEPARATOR });
    expect(readingDifference('1 234 x', '1234 x')).toEqual({ pairs: [['1 234', '1234']], reason: SEPARATOR });
    expect(readingDifference('1,234 567', '1,234567')).toBeUndefined();
  });

  it('a mark either side has beyond the other is a pair of its own, against nothing', () => {
    expect(readingDifference('’\u0300', "'")?.pairs).toEqual([
      ['’', "'"],
      ['\u0300', ''],
    ]);
    // A mark first on either side joins the letter after it in one span.
    expect(readingDifference('\u0300a', 'a')?.pairs).toEqual([['\u0300a', 'a']]);
    expect(readingDifference('a', '\u0300a')?.pairs).toEqual([['a', '\u0300a']]);
    expect(readingDifference("'", '’\u0300')).toEqual({
      pairs: [
        ["'", '’'],
        ['', '\u0300'],
      ],
      reason:
        'the recognizer does not tell typographic punctuation from its ASCII look-alike, nor a letter with diacritics from one without',
    });
  });
});

describe('namePairs', () => {
  it('names each pair once, a mark on a dotted circle, nothing as such; no pair is an encoding', () => {
    expect(namePairs([])).toBe('composed vs decomposed characters');
    expect(
      namePairs([
        ['’', "'"],
        ['’', "'"],
        ['…', '...'],
      ]),
    ).toBe("’ vs ', … vs ...");
    expect(
      namePairs([
        ['\u0301', ''],
        ['', 'x'],
      ]),
    ).toBe('◌\u0301 vs nothing, nothing vs x');
    // A mark after a letter it does not compose with is shown with that letter.
    expect(namePairs([['x\u0300', 'x']])).toBe('x\u0300 vs x');
  });
});

describe('readingMatch — a folded class matches one way only', () => {
  const pairsOf = (pattern: string, read: string) => readingMatch(pattern, read)?.folded?.pairs;
  /** readingMatch's answer and how long it took, in ms. */
  const timed = (pattern: string, read: string) => {
    const start = performance.now();
    const answer = readingMatch(pattern, read);
    return { answer, ms: performance.now() - start };
  };

  it('a long failing run of a character the class admits both as written and as a fold stays fast', () => {
    // `[.…]` admits `.` itself and, folded, `...`: as two alternatives, a run of dots that fails at its end
    // would be tried every way it splits into them.
    for (const [pattern, read] of [
      ['^[.…]+$', `…${'.'.repeat(60)}!`],
      ["^[’']+$", `${"'".repeat(60)}!`],
      ["^[\\w’' ]+$", `${"a'".repeat(40)}!`],
      ['^[\\w –-]+$', `${'a-'.repeat(40)}!`],
      ['^[\\s\\S’]+x$', "'".repeat(60)],
    ]) {
      for (const each of onBothEngines(pattern)) {
        const { answer, ms } = timed(each, read);
        expect(answer, each).toBeUndefined();
        expect(ms, each).toBeLessThan(100);
      }
    }
  });

  it('still folds: a fold the class admits where the character stands', () => {
    expect(pairsOf('^[.…]$', '...')).toEqual([['…', '...']]);
    expect(pairsOf('^x[’]+y$', "x''y")).toEqual([['’', "'"]]);
    expect(pairsOf("^[’a]+$", "a'a'")).toEqual([['’', "'"]]);
    // A mark's fold, nothing, guards nothing: the class as written still admits its `a`, beside
    // another member's fold or alone.
    expect(pairsOf("^x[a\u0301’]+$", "xa'")).toEqual([
      ['\u0301', ''],
      ['’', "'"],
    ]);
    expect(pairsOf("^x[a\u0301]+’$", "xa'")).toEqual([
      ['\u0301', ''],
      ['’', "'"],
    ]);
  });
});

describe('readingMatch — a `\\c` member, a hex escape and a negated range', () => {
  const pairsOf = (pattern: string, read: string) => readingMatch(pattern, read)?.folded?.pairs;

  it('a `\\c` before no letter is a backslash: the `’` after it stays a member a negated class refuses', () => {
    expect(readingMatch('^x[^ab\\c’]’y$', 'x’’y')).toBeUndefined();
    expect(readingMatch('^x[^\\c’]’y$', 'x’’y')).toBeUndefined();
  });

  it('a character before `d` is no escape, and a class with no fold of its own gains no alternative', () => {
    expect(readingMatch('^x[^’d]’$', 'x’’')).toBeUndefined();
    expect(pairsOf('^[’d]$', "'")).toEqual([['’', "'"]]);
    // `[ab]` admits one of its letters still, never nothing.
    expect(readingMatch("^x[ab]’$", "x'")).toBeUndefined();
  });

  it('`\\x` before a non-hex digit is the `x`: the `é` after it stays a member', () => {
    expect(readingMatch('^x[^\\xé9]’$', 'xé’')).toBeUndefined();
    expect(pairsOf('^[\\xé9]$', 'e')).toEqual([['é', 'e']]);
  });

  it('a negated range reaching past ASCII: no pass on the folded reading either', () => {
    // `é` is inside `¿-ſ` and `×-÷`; folded, `e` is not, so the pattern as written would admit the folded reading.
    expect(readingMatch("^x[^¿-ſ]'$", "xé'")).toBeUndefined();
    expect(readingMatch('^x[^×-÷]y$', 'xéy')).toBeUndefined();
    expect(readingMatch('^x[^\\xbf-\\u017f]y$', 'xéy')).toBeUndefined();
    // A negated range within ASCII, its last character included, or a positive one past it: still fold-free.
    expect(pairsOf("^x[^a-\\x7f]’$", "x1'")).toEqual([['’', "'"]]);
    expect(pairsOf("^x[^a-z]'$", 'x1’')).toEqual([['’', "'"]]);
    expect(pairsOf("^[a-z×-÷]+'s$", 'café’s')).toEqual([
      ['é', 'e'],
      ['’', "'"],
    ]);
    // `[^\W]` is `\w`: a fold-free pattern as before.
    expect(pairsOf("^x[^\\W]'$", "xé'")).toEqual([['é', 'e']]);
  });
});

describe('readingMatch — a fold inside a repeated group (A194)', () => {
  const pairsOf = (pattern: string, read: string) => readingMatch(pattern, read)?.folded?.pairs;
  /** readingMatch's answer and how long it took, in ms. */
  const timed = (pattern: string, read: string) => {
    const start = performance.now();
    const answer = readingMatch(pattern, read);
    return { answer, ms: performance.now() - start };
  };

  it('a failing reading stays fast where the fold would give a place two ways to match', () => {
    // Folded, `’` is `'`: `(?:’|')` would match each `'` two ways, and a run of them that fails at its end would be
    // tried every way it splits. Each run is long enough that without the rule it takes a second or more.
    for (const [pattern, read] of [
      ["^(?:’|')+$", `${"'".repeat(26)}!`],
      ['^(?:…|\\.)+$', `${'.'.repeat(48)}!`],
      ["^(x’|x')*$", `${"x'".repeat(26)}!`],
      ["^(?:[’]|'){26}$", `${"'".repeat(26)}!`],
      ["^(?:a(?:’|'))+$", `${"a'".repeat(26)}!`],
    ]) {
      for (const each of onBothEngines(pattern)) {
        const { answer, ms } = timed(each, read);
        expect(answer, each).toBeUndefined();
        expect(ms, each).toBeLessThan(100);
      }
    }
  });

  it('a group holding a fold is folded when it matches once at most', () => {
    expect(pairsOf("^(x’y)$", "x'y")).toEqual([['’', "'"]]);
    expect(pairsOf("^(?:a’)?b$", "a'b")).toEqual([['’', "'"]]);
    expect(pairsOf("^(?<n>’)?(?:a)+$", "'aa")).toEqual([['’', "'"]]);
    // A repeated group with no fold inside, or a fold repeated on its own, is folded.
    expect(pairsOf("^(?:ab)+’$", "abab'")).toEqual([['’', "'"]]);
    expect(pairsOf("^’+$", "''")).toEqual([['’', "'"]]);
    // A `{` that is no quantifier is a literal.
    expect(pairsOf("^(’){x}$", "'{x}")).toEqual([['’', "'"]]);
    // A quantifier later in the pattern is not this group's, after a literal `{` either.
    expect(pairsOf("^(’){x}y{2}$", "'{x}yy")).toEqual([['’', "'"]]);
  });

  it('a repeated group holding a fold is not folded: the reading as read decides', () => {
    expect(readingMatch("^(?:’)+$", "''")).toBeUndefined();
    expect(readingMatch("^(’){2}$", "''")).toBeUndefined();
    expect(readingMatch("^(’){2,}$", "''")).toBeUndefined();
    expect(readingMatch("^(’){1,3}$", "''")).toBeUndefined();
    // A fold before the group does not hide the one inside it.
    expect(readingMatch("^’(?:’)+$", "'''")).toBeUndefined();
    expect(readingMatch("^(?:x(?:’)?)*$", "x'x")).toBeUndefined();
    expect(readingMatch("^(?:’)+$", '’’')).toEqual({});
  });
});

describe('readingMatch — a group\'s alternatives the same once folded', () => {
  const pairsOf = (pattern: string, read: string) => readingMatch(pattern, read)?.folded?.pairs;

  it('a later alternative whose folded text an earlier one has is dropped: a failing reading stays fast', () => {
    // `(?:’|')` folded is `(?:'|')`: twenty-six of them in a row would match each `'` two ways.
    for (const [pattern, read] of [
      [`^${"(?:’|')".repeat(26)}$`, `${"'".repeat(26)}a`],
      [`^${'(?:…|\\.\\.\\.)'.repeat(20)}$`, `${'...'.repeat(20)}a`],
      [`^${"(?:\\.’|\\.')".repeat(26)}$`, `${".'".repeat(26)}a`],
    ]) {
      for (const each of onBothEngines(pattern)) {
        const start = performance.now();
        expect(readingMatch(each, read), each).toBeUndefined();
        expect(performance.now() - start, each).toBeLessThan(100);
      }
    }
  });

  it('what the group accepts stays: the alternatives after a dropped one, and one with a group in it', () => {
    expect(pairsOf("^(?:’|'|b)–$", 'b-')).toEqual([
      ['’', "'"],
      ['–', '-'],
    ]);
    expect(pairsOf("^(?:’|')–$", "'-")).toEqual([
      ['’', "'"],
      ['–', '-'],
    ]);
    // `(')` is a group: kept, and `\1` still names it.
    expect(pairsOf("^(?:’|('))–\\1$", "'-'")).toEqual([
      ['’', "'"],
      ['–', '-'],
    ]);
  });

  it('an alternative is the same as an earlier one only when both are the same literal text', () => {
    const passes = (pattern: string, read: string) => expect(readingMatch(pattern, read)?.folded).toBeDefined();
    // A class, an escape naming more than one character, a quantifier, a group or a backreference is no literal text.
    passes("^(?:[a]’|[b]')–$", "b'-");
    passes('^(?:\\d|d)–$', 'd-');
    passes("^(?:a\\*|a*)–$", 'aa-');
    passes('^(?<n>a)(?:\\k<n>x|x)–$', 'ax-');
    passes("^(?:(a)’|')–$", "'-");
    // An escaped fold character is its fold; the empty alternative is a text of its own.
    passes('^(?:\\’|)–$', '-');
    // Outside any group a `|` ends no group's alternative.
    passes('’|x', "'");
  });

  it('a group that only looks like a lookaround folds', () => {
    const passes = (pattern: string, read: string) => expect(readingMatch(pattern, read)?.folded).toBeDefined();
    passes('^(=’)$', "='");
    passes('^(<=’)$', "<='");
    passes('^(?:=’)$', "='");
    passes('^=ab(?<n>’)$', "=ab'");
    passes('^!ab(?<n>’)$', "!ab'");
    // A negative lookbehind is a lookaround all the same.
    expect(readingMatch('^’(?<!x)$', "'")).toBeUndefined();
    // A `>` after a lookaround does not make it a named group.
    expect(readingMatch("^’(?!x)>$", "'>")).toBeUndefined();
    expect(readingMatch("^’(?<=')>$", "'>")).toBeUndefined();
    expect(readingMatch("^’(?<!x)>$", "'>")).toBeUndefined();
  });
});

describe('readingMatch — a `(?` other than `(?:`, a lookaround or a named group', () => {
  // A modifier group (`(?i:…)`) compiles where the engine has modifiers (Node 24; Node 22 behind a flag).
  const modifiers = (() => {
    try {
      new RegExp('(?i:a)');
      return true;
    } catch {
      return false;
    }
  })();

  it.runIf(modifiers)('is not folded: what it holds is not read, so a lookbehind after it is still seen', () => {
    // As written it matches nothing: the lookbehind refuses the `’` just read.
    expect(readingMatch('^’(?i:)(?<!’)$', "'")).toBeUndefined();
    expect(readingMatch('^(?i:’)$', "'")).toBeUndefined();
  });

  // Node 20's V8 has no modifiers, behind a flag or not: no pattern with one compiles there.
  const flagged = spawnSync(process.execPath, ['--v8-options'], { encoding: 'utf8' }).stdout.includes('--js-regexp-modifiers');
  it.runIf(modifiers || flagged)('is not folded, on an engine with modifiers whatever runs the suite', () => {
    const module = pathToFileURL(fileURLToPath(new URL('../../src/verify/ocr-fold.ts', import.meta.url))).href;
    const code = `import { readingMatch } from ${JSON.stringify(module)};
      console.log(JSON.stringify([readingMatch('^’(?i:)(?<!’)$', "'"), readingMatch('^(?i:’)$', "'")]));`;
    const flags = modifiers ? [] : ['--js-regexp-modifiers'];
    const run = spawnSync(process.execPath, [...flags, '--import', 'tsx', '--input-type=module', '-e', code], {
      encoding: 'utf8',
    });
    expect(run.stderr).toBe('');
    expect(JSON.parse(run.stdout)).toEqual([null, null]);
  });
});

describe('readingMatch — a `{…}` that matches once at most is no repeat', () => {
  const pairsOf = (pattern: string, read: string) => readingMatch(pattern, read)?.folded?.pairs;

  it('`{1}` and `{0,1}` fold; `{1,}` and `{0,2}` do not', () => {
    expect(pairsOf("^(’){1}$", "'")).toEqual([['’', "'"]]);
    expect(pairsOf("^(’){0,1}x$", "'x")).toEqual([['’', "'"]]);
    expect(readingMatch("^(’){1,}$", "''")).toBeUndefined();
    expect(readingMatch("^(’){0,2}$", "''")).toBeUndefined();
  });
});

describe("readingMatch — a user's own ambiguous pattern runs under the bound (A195, ADR 0048)", () => {
  /** readingMatch's answer and how long it took, in ms. */
  const timed = (pattern: string, read: string) => {
    const start = performance.now();
    const answer = readingMatch(pattern, read);
    return { answer, ms: performance.now() - start };
  };

  // Each took seconds or more before the bound (ADR 0048's table): the fold, the fold-free path and the reading as
  // read.
  for (const [name, pattern, read] of [
    ['through the fold', String.raw`^(\w+\s?)+ – \d+$`, 'Prihlásiť sa do aplikácie teraz hneď – x'],
    ['on the fold-free path', String.raw`^(\w+\s?)+$`, `${'é'.repeat(30)}!`],
    ['a fold beside its ASCII twin, 27 times', `^${'(?:’|\\x27)'.repeat(27)}$`, `${"'".repeat(27)}a`],
    ['seven folds and .* in a row', '’.*’.*’.*’.*’.*’.*’X', "'".repeat(150)],
  ] as const) {
    it(`${name}: no match, in well under a second`, () => {
      const { answer, ms } = timed(pattern, read);
      expect(answer).toBeUndefined();
      expect(ms).toBeLessThan(400);
    });
  }

  it('a pattern off the linear engine that runs past the budget throws: no NO MATCH from a stopped match', () => {
    // A lookahead keeps it off the linear engine; the fold changes nothing here, so the reading as read decides.
    expect(() => readingMatch(String.raw`^(?=e)(\w+\s?)+$`, `${'e'.repeat(30)}!`)).toThrow(RegexTimeoutError);
  });

  it('a timeout in the folded pattern or on the folded reading throws too, not "no fold match"', () => {
    // `x{0,100}` keeps each off the linear engine. As read each fails fast; folded, `(?:'|\x27)` gives each quote two
    // ways (the pattern's fold), and `é` read as `e` makes `(\w+\s?)+` split every way (the reading's fold).
    const start = performance.now();
    expect(() => readingMatch(`^x{0,100}${'(?:’|\\x27)'.repeat(27)}$`, `${"'".repeat(27)}a`)).toThrow(RegexTimeoutError);
    expect(() => readingMatch(String.raw`^x{0,100}(\w+\s?)+$`, `${'é'.repeat(30)}!`)).toThrow(RegexTimeoutError);
    expect(performance.now() - start).toBeLessThan(MATCH_BUDGET_MS * 2 + 800);
  });
});
