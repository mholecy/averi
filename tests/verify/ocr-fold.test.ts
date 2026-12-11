import { describe, expect, it } from 'vitest';
import { ocrFold, readingDifference, readingMatch } from '../../src/verify/ocr-fold.js';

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
    // A class matches one character: `…` folds to three, so it stays as written, never a class of dots.
    expect(readingMatch('^a[…]$', 'a.')).toBeUndefined();
    // Negated, it refuses the fold on the folded reading as well as as read.
    expect(readingMatch('^x[^–-]y$', 'x-y')).toBeUndefined();
    // A range's `-` and the digits of `\xe0` list no character: the fold joins the class all the same, and a
    // negated class refuses it, as it does beside a member listed twice.
    expect(readingMatch('^x[a-z–]y$', 'x-y')).toEqual(dash);
    expect(readingMatch('^[\\xe0é]$', 'e')?.folded?.pairs).toEqual([['é', 'e']]);
    expect(readingMatch('^x[^a-z–]y$', 'x–y')).toBeUndefined();
    expect(readingMatch('^[^\\xe0é]$', 'é')).toBeUndefined();
    expect(readingMatch('^[^éé]$', 'é')).toBeUndefined();
    expect(readingMatch('^[^a-z–]’$', '–’')).toBeUndefined();
    expect(readingMatch('^[^\\xe0é]’$', 'é’')).toBeUndefined();
    expect(readingMatch('^x[^–-]y$', 'xay')).toEqual({});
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
    // `’` ten thousand times compiles as written; folded, ten thousand `(?:')` groups overflow the stack on their first test.
    const pattern = '’'.repeat(10_000);
    expect(() => readingMatch(pattern, 'x')).not.toThrow();
    expect(readingMatch(pattern, 'x')).toBeUndefined();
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
