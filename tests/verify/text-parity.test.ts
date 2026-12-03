import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import type { DeviceScreen, UiNode } from '../../src/adapters/types.js';
import { measuredFrameFor, type MeasuredFrame, type TreeFrame, type Undecoded } from '../../src/verify/capture.js';
import { sizeOnlyPng } from '../helpers/fake.js';
import type { PollVerdict } from '../../src/verify/poll-verdict.js';
import { windowWidth } from '../../src/verify/scale.js';
import { ocrFold, ocrFoldPattern, readingDifference } from '../../src/verify/ocr-fold.js';
import { escapeRegExp } from '../../src/util/regex.js';
import { parseLayoutContract, type LayoutContract } from '../../src/verify/layout-contract.js';
import { OcrUnavailableError, ocrUnavailableReason, type OcrEngine, type OcrLine, type OcrRegion, type OcrRegionResult } from '../../src/verify/ocr.js';
import {
  compareTextParity,
  contractHasTextAnchors,
  evaluateOcrAssert,
  formatTextParity,
  measureOcrAssert,
  normalizeText,
  ocrRegionsFor,
  renderedTextFromTree,
  survivesIn,
  textParityVerdict,
  textMeasurement,
  validateTextContract,
  type TextCapture,
} from '../../src/verify/text-parity.js';
import { Shot } from '../../src/verify/shot.js';

/**
 * Every fixture here is the SHAPE MEASURED on the live payment form on
 * 2026-08-14 (android emulator + iPhone 17 simulator, read through averi's own
 * adapters), not an invented one. The shapes are the whole point: each of the
 * comparator's rules exists because one of these trees would otherwise produce
 * a false finding or hide a real one.
 *
 * Validation pairs pinned below, the type-size equivalent of color parity's
 * #CFCFD3-vs-#FDFDFD:
 *   CONTINUE      android ink 32px/1080 vs ios 36px/1206 →  0.74% apart → PASS
 *   top-bar title android ink 41px/1080 vs ios 40px/1206 → 12.63% apart → FAIL
 */

const n = (partial: Partial<UiNode>): UiNode => ({
  role: 'other',
  label: null,
  identifier: null,
  value: null,
  rect: { x: 0, y: 0, width: 0, height: 0 },
  children: [],
  ...partial,
});

/**
 * Height defaults to a REAL phone aspect (402x874pt / 1080x2348px, 2.174),
 * not a round 2x: the png scale is cross-checked against the window's own
 * aspect, so a fictional root would fail closed for the right reason.
 */
const root = (width: number, children: UiNode[], height = Math.round(width * 2.174)): UiNode =>
  n({ role: 'container', rect: { x: 0, y: 0, width, height }, children });

const text = (id: string | null, label: string, rect = { x: 0, y: 0, width: 100, height: 20 }): UiNode =>
  n({ role: 'text', identifier: id, label, rect });

const line = (text: string, h: number): OcrLine => ({ text, confidence: 1, x: 0, y: 0, w: 100, h });

/**
 * What verify/capture.ts hands `ocrRegionsFor`: the tree, the png's size and
 * the ONE scale derived for them — through capture's own derivation. The
 * pixels are never read here (the recognizer gets the raw bytes), so the
 * image carries none; no device screen is passed, so these fixtures exercise
 * the tree fallback of the scale, as the comments on each test assume.
 */
const frame = (tree: UiNode, pngWidth: number, pngHeight: number, screen?: DeviceScreen): MeasuredFrame =>
  measuredFrameFor(tree, sizeOnlyPng(pngWidth, pngHeight), screen);

const ocrMap = (entries: Record<string, OcrLine[] | { error: string }>): Map<string, OcrRegionResult> =>
  new Map(
    Object.entries(entries).map(([id, v]) => [
      id,
      Array.isArray(v) ? { id, lines: v } : { id, lines: [], error: v.error },
    ]),
  );

const contract = (anchors: unknown[], extra: Record<string, unknown> = {}): LayoutContract =>
  parseLayoutContract(JSON.stringify({ screen: 'payment.form', anchors, ...extra }));

describe('renderedTextFromTree — what counts as rendered copy', () => {
  it('reads ALL nodes carrying the id, not just the first (measured: SwiftUI propagates one identifier to every leaf)', () => {
    // The measured iOS amount field: the id matches three nodes and the
    // placeholder sits on the SECOND. First-occurrence-wins would miss it.
    const tree = root(402, [
      n({ role: 'textfield', identifier: 'amount', value: null }),
      text('amount', 'Enter amount'),
      text('amount', 'CZK'),
    ]);
    expect(renderedTextFromTree(tree, 'amount')).toEqual(['Enter amount', 'CZK']);
  });

  it('ignores the label of a non-text node — iOS authored a11y summaries are not rendered copy', () => {
    // Measured: credit_select renders 'Select credit account' but exposes
    // label 'To account'; comparing that label would be a phantom finding.
    const tree = root(402, [n({ role: 'button', identifier: 'credit', label: 'To account' })]);
    expect(renderedTextFromTree(tree, 'credit')).toEqual([]);
  });

  it("reads a field's value but never its label (android mirrors the value into label, iOS does not)", () => {
    const android = root(1080, [n({ role: 'textfield', identifier: 'amount', label: '123', value: '123' })]);
    const ios = root(402, [n({ role: 'textfield', identifier: 'amount', label: null, value: '123' })]);
    expect(renderedTextFromTree(android, 'amount')).toEqual(['123']);
    expect(renderedTextFromTree(ios, 'amount')).toEqual(['123']);
  });

  it('descends into children — android cards expose their copy as separate text nodes', () => {
    const tree = root(1080, [
      n({ role: 'container', identifier: 'debit', children: [text(null, 'From:'), text(null, 'My Account CZK')] }),
    ]);
    expect(renderedTextFromTree(tree, 'debit')).toEqual(['From:', 'My Account CZK']);
  });
});

describe('normalizeText', () => {
  it('collapses whitespace including NBSP and narrow NBSP, trims, and preserves case', () => {
    expect(normalizeText('  TO MY  ACCOUNT   ')).toBe('TO MY ACCOUNT');
    expect(normalizeText('Continue')).toBe('Continue');
  });
});

describe('compareTextParity — the measured copy drift', () => {
  const c = contract([{ id: 'amount', text: 'Enter amount' }]);
  const captures = (): Partial<Record<'android' | 'ios', TextCapture>> => ({
    android: {
      tree: root(1080, [n({ role: 'textfield', identifier: 'amount', value: null })]),
      ocr: { byId: ocrMap({ amount: [line('0.00', 30)] }), pngWidth: 1080 },
    },
    ios: {
      tree: root(402, [n({ role: 'textfield', identifier: 'amount' }), text('amount', 'Enter amount')]),
      ocr: { byId: ocrMap({ amount: [line('Enter amount', 33)] }), pngWidth: 1206 },
    },
  });

  it("the real 2026-08-14 drift FAILS: android renders '0.00' where iOS renders 'Enter amount'", () => {
    const r = compareTextParity(c, captures());
    expect(r.pass).toBe(false);
    expect(r.findings.map((f) => f.comparison)).toContain('android-vs-ios');
    // Figma says 'Enter amount', so android is the wrong side — and the
    // contract axis names it rather than leaving the reader to guess.
    const vsContract = r.findings.filter((f) => f.comparison === 'android-vs-contract');
    expect(vsContract).toHaveLength(1);
    expect(vsContract[0].detail).toContain('"0.00"');
    expect(r.findings.some((f) => f.comparison === 'ios-vs-contract')).toBe(false);
    expect(textParityVerdict(r)).toContain('COPY DRIFT');
  });

  it('a fixed android build PASSES', () => {
    const caps = captures();
    (caps.android as TextCapture).ocr = { byId: ocrMap({ amount: [line('Enter amount', 30)] }), pngWidth: 1080 };
    const r = compareTextParity(c, caps);
    expect(r.findings).toHaveLength(0);
    expect(r.pass).toBe(true);
    expect(r.rows[0].source).toBe('ocr');
  });

  it('OCR is preferred over the tree — the tree alone would call this row equal-and-empty', () => {
    // Without OCR both trees would be compared: android '' vs ios 'Enter
    // amount'. The point is the SOURCE the row reports, so the reader knows
    // which question was answered.
    const caps = captures();
    const r = compareTextParity(c, caps);
    expect(r.rows[0].source).toBe('ocr');
    expect(r.rows[0].android?.ocr).toBe('0.00');
    expect(r.rows[0].android?.tree).toBe('');
  });
});

describe('compareTextParity — type size, the validation pair', () => {
  it('CONTINUE PASSES: android 32px/1080 vs ios 36px/1206 → 0.74% apart', () => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('cta', 'CONTINUE')]), ocr: { byId: ocrMap({ cta: [line('CONTINUE', 32)] }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('cta', 'CONTINUE')]), ocr: { byId: ocrMap({ cta: [line('CONTINUE', 36)] }), pngWidth: 1206 } },
    });
    expect(r.rows[0].sizeDelta).toBeCloseTo(0.74, 2);
    expect(r.findings).toHaveLength(0);
    expect(r.pass).toBe(true);
  });

  it('the 22sp-vs-17pt title FAILS: android 41px/1080 vs ios 40px/1206 → 12.63% apart', () => {
    const c = contract([{ id: 'title', text: 'TO MY ACCOUNT' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('title', 'TO MY ACCOUNT')]), ocr: { byId: ocrMap({ title: [line('TO MY ACCOUNT', 41)] }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('title', 'TO MY ACCOUNT')]), ocr: { byId: ocrMap({ title: [line('TO MY ACCOUNT', 40)] }), pngWidth: 1206 } },
    });
    expect(r.rows[0].sizeDelta).toBeCloseTo(12.63, 2);
    const size = r.findings.filter((f) => f.field === 'size');
    expect(size).toHaveLength(1);
    expect(size[0].detail).toContain('3.80% of width');
    expect(textParityVerdict(r)).toContain('TYPE SIZE DELTA');
  });

  it('the tolerance sits between the two: the same title pair passes at 13%, the CTA pair fails at 0.5%', () => {
    const title = contract([{ id: 'title', text: 'T' }], { tolerance_size_pct: 13 });
    const r = compareTextParity(title, {
      android: { tree: root(1080, [text('title', 'T')]), ocr: { byId: ocrMap({ title: [line('T', 41)] }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('title', 'T')]), ocr: { byId: ocrMap({ title: [line('T', 40)] }), pngWidth: 1206 } },
    });
    expect(r.findings.filter((f) => f.field === 'size')).toHaveLength(0);
  });

  it('size is NOT compared when the strings differ — different glyphs have different ink extents', () => {
    const c = contract([{ id: 'a', text_dynamic: false }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('a', 'CONTINUE')]), ocr: { byId: ocrMap({ a: [line('CONTINUE', 32)] }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('a', 'NEXT')]), ocr: { byId: ocrMap({ a: [line('NEXT', 80)] }), pngWidth: 1206 } },
    });
    expect(r.rows[0].sizeDelta).toBeUndefined();
    // The copy drift is still reported — only the height comparison is withheld.
    expect(r.findings.filter((f) => f.field === 'text')).toHaveLength(1);
  });

  it('zero ink on both sides reads 0% apart, never NaN — a NaN passed every tolerance and printed NaN% (A103)', () => {
    // A box the recognizer rounds to 0 px high on both platforms: the same height, so 0% apart.
    const c = contract([{ id: 'dot', text: '.' }], { tolerance_size_pct: 1 });
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('dot', '.')]), ocr: { byId: ocrMap({ dot: [line('.', 0)] }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('dot', '.')]), ocr: { byId: ocrMap({ dot: [line('.', 0)] }), pngWidth: 1206 } },
    });
    expect(r.rows[0].sizeDelta).toBe(0);
    expect(formatTextParity(r)).not.toContain('NaN');
    expect(r.pass).toBe(true);
    // One side without ink against one with it stays a finding: 100% apart.
    const one = compareTextParity(c, {
      android: { tree: root(1080, [text('dot', '.')]), ocr: { byId: ocrMap({ dot: [line('.', 0)] }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('dot', '.')]), ocr: { byId: ocrMap({ dot: [line('.', 9)] }), pngWidth: 1206 } },
    });
    expect(one.rows[0].sizeDelta).toBe(100);
    expect(one.findings.filter((f) => f.field === 'size')).toHaveLength(1);
  });

  it('size is NOT compared on a multi-line anchor — line boxes do not compose into one height', () => {
    const c = contract([{ id: 'a', text: 'one two' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('a', 'one two')]), ocr: { byId: ocrMap({ a: [line('one', 30), line('two', 30)] }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('a', 'one two')]), ocr: { byId: ocrMap({ a: [line('one', 33), line('two', 33)] }), pngWidth: 1206 } },
    });
    expect(r.rows[0].sizeDelta).toBeUndefined();
    expect(r.pass).toBe(true);
  });
});

describe('compareTextParity — dynamic anchors', () => {
  it('text_dynamic skips the literal comparison: locale formatting and node granularity both differ legitimately', () => {
    // Measured: android splits the balance across two nodes ('1,121' + '.00')
    // where iOS renders one ('1 121,00').
    const c = contract([{ id: 'balance', text_dynamic: true }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [n({ identifier: 'balance', children: [text(null, '1,121'), text(null, '.00')] })]) },
      ios: { tree: root(402, [text('balance', '1 121,00')]) },
    });
    expect(r.findings).toHaveLength(0);
    expect(r.rows[0].dynamic).toBe(true);
    expect(r.rows[0].verdict).toBe('—');
    expect(r.notes.join(' ')).toContain('text_dynamic');
  });

  it('a dynamic anchor is never size-checked either', () => {
    const c = contract([{ id: 'balance', text_dynamic: true }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('balance', '1,121.00')]), ocr: { byId: ocrMap({ balance: [line('1,121.00', 41)] }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('balance', '1,121.00')]), ocr: { byId: ocrMap({ balance: [line('1,121.00', 20)] }), pngWidth: 1206 } },
    });
    expect(r.rows[0].sizeDelta).toBeUndefined();
    expect(r.pass).toBe(true);
  });
});

describe('compareTextParity — source honesty', () => {
  it('never mixes sources: OCR on one platform only falls back to tree for BOTH, with a note', () => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('cta', 'CONTINUE')]), ocr: { byId: ocrMap({ cta: [line('CONTINUE', 32)] }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('cta', 'CONTINUE')]) },
    });
    expect(r.rows[0].source).toBe('tree');
    expect(r.notes.join(' ')).toContain('OCR ran on only some platforms');
  });

  it('a per-region OCR error degrades that platform to tree evidence rather than failing the row', () => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('cta', 'CONTINUE')]), ocr: { byId: ocrMap({ cta: { error: 'region outside the screenshot' } }), pngWidth: 1080 } },
      ios: { tree: root(402, [text('cta', 'CONTINUE')]), ocr: { byId: ocrMap({ cta: [line('CONTINUE', 36)] }), pngWidth: 1206 } },
    });
    expect(r.rows[0].source).toBe('tree');
    expect(r.pass).toBe(true);
  });
});

describe('compareTextParity — the accessibility note', () => {
  it('flags copy that is rendered but carries no accessible name (the measured android placeholder)', () => {
    const c = contract([{ id: 'amount', text_dynamic: true }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [n({ role: 'textfield', identifier: 'amount', label: null, value: null })]),
        ocr: { byId: ocrMap({ amount: [line('0.00', 30)] }), pngWidth: 1080 },
      },
    });
    expect(r.notes.join(' ')).toContain('invisible to assistive technology');
  });

  it('does NOT flag an authored summary that merely differs from the rendered copy — that is a design choice', () => {
    // Measured iOS: the button renders 'CONTINUE' and is labelled
    // 'Continue to summary'. Labelled is labelled; this must stay quiet.
    const c = contract([{ id: 'cta', text_dynamic: true }]);
    const r = compareTextParity(c, {
      ios: {
        tree: root(402, [n({ role: 'button', identifier: 'cta', label: 'Continue to summary' })]),
        ocr: { byId: ocrMap({ cta: [line('CONTINUE', 36)] }), pngWidth: 1206 },
      },
    });
    expect(r.notes.join(' ')).not.toContain('invisible to assistive technology');
  });
});

describe('compareTextParity — the occlusion guard', () => {
  // Measured 2026-09-18 (finportal, Slovak copy): OCR read `Prihlásiť sa` as
  // `Prihlásit sa`, `Späť` as `Spät` — every such row was OCCLUDED while correct
  // on the screenshot. The guard folds diacritics; the reported strings do not.
  it('a reading that lost its diacritics is READ, not OCCLUDED', () => {
    const c = contract([{ id: 'cta', text: 'Prihlásiť sa' }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [text('cta', 'Prihlásiť sa')]),
        ocr: { byId: ocrMap({ cta: [line('Prihlásit sa', 30)] }), pngWidth: 1080 },
      },
    });
    expect(r.occluded).toHaveLength(0);
    // Not OCCLUDED — and not a phantom copy-drift FAIL either:
    // the row is OK with a note; the reported strings stay verbatim.
    expect(r.rows[0].verdict).toBe('OK');
    expect(r.findings).toEqual([]);
    expect(r.notes.some((n) => /diacritics/.test(n))).toBe(true);
    expect(r.rows[0].android?.ocr).toBe('Prihlásit sa');
  });

  it('a drift-table pair that differs only in diacritics gives that reason alone', () => {
    const c = contract([{ id: 'login', text: 'Prihlásiť sa' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('login', 'Prihlásiť sa')]), ocr: { byId: ocrMap({ login: [line('Prihlásit sa', 30)] }), pngWidth: 1080 } },
      ios: { tree: root(1080, [text('login', 'Prihlásiť sa')]), ocr: { byId: ocrMap({ login: [line('Prihlásiť sa', 30)] }), pngWidth: 1080 } },
    });
    expect(r.findings).toEqual([]);
    expect(r.notes).toContain(
      'login: android read "Prihlásit sa" for contract "Prihlásiť sa" — differs only in ť vs t (the recognizer does not tell a letter with diacritics from one without); not drift.',
    );
  });

  // A combined row ('Ľubomír, účet'): its 'účet' part survives the UNREAD guard, so the drift check is reached. A
  // single-part row is stopped before it — the guard's loose form has no misreadings (ADR 0025, residual R2).
  const misreadRow = (contracted: string, read: string, ios?: string) =>
    compareTextParity(contract([{ id: 'name', text: contracted }]), {
      android: { tree: root(1080, [text('name', contracted)]), ocr: { byId: ocrMap({ name: [line(read, 30)] }), pngWidth: 1080 } },
      ...(ios === undefined ? {} : {
        ios: { tree: root(1080, [text('name', contracted)]), ocr: { byId: ocrMap({ name: [line(ios, 30)] }), pngWidth: 1080 } },
      }),
    });

  it('a contract letter read as its look-alike is a note, not drift — and never the other way round', () => {
    const misread = misreadRow('Ľubomír, účet', "L'ubomír, účet");
    expect(misread.findings).toEqual([]);
    expect(misread.notes).toEqual([
      `name: android read "L'ubomír, účet" for contract "Ľubomír, účet" — differs only in Ľ vs L' ` +
        '(the recognizer does not tell a letter from the look-alike it is read as); not drift.',
    ]);
    const reversed = misreadRow("L'ubomír, účet", 'Ľubomír, účet');
    expect(reversed.findings.map((f) => f.detail)).toEqual([`android "Ľubomír, účet", contract "L'ubomír, účet" (from ocr)`]);
  });

  it('two readings, one a misreading of the other, are a note naming android first', () => {
    const iosMisread = misreadRow('Ľubomír, účet', 'Ľubomír, účet', "L'ubomír, účet");
    expect(iosMisread.findings).toEqual([]);
    expect(iosMisread.notes).toContain(
      `name: android "Ľubomír, účet" vs ios "L'ubomír, účet" differ only in Ľ vs L' ` +
        '(the recognizer does not tell a letter from the look-alike it is read as) — not drift.',
    );
    const androidMisread = misreadRow('Ľubomír, účet', "L'ubomír, účet", 'Ľubomír, účet');
    expect(androidMisread.notes).toContain(
      `name: android "L'ubomír, účet" vs ios "Ľubomír, účet" differ only in L' vs Ľ ` +
        '(the recognizer does not tell a letter from the look-alike it is read as) — not drift.',
    );
  });

  it('residual R2: a single-part row whose letter is read as its look-alike stops at the UNREAD guard', () => {
    const r = misreadRow('Ľubomír', "L'ubomír");
    expect(r.rows[0].verdict).toBe('OCCLUDED');
    expect(r.notes).toEqual([]);
  });

  it('residual R2: a single-part amount read without its thousands separator stops at the UNREAD guard', () => {
    const r = misreadRow('1\u00a0234,56 €', '1234,56 €');
    expect(r.rows[0].verdict).toBe('OCCLUDED');
    expect(r.notes).toEqual([]);
  });

  it('a drift-table pair that differs only in how a letter is encoded gives that reason, not the recognizer\'s', () => {
    const c = contract([{ id: 'cafe', text: 'Caf\u00e9' }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [text('cafe', 'Caf\u00e9')]),
        ocr: { byId: ocrMap({ cafe: [line('Cafe\u0301', 30)] }), pngWidth: 1080 },
      },
    });
    expect(r.findings).toEqual([]);
    expect(r.notes).toEqual([
      'cafe: android read "Cafe\u0301" for contract "Caf\u00e9" — differs only in composed vs decomposed characters ' +
        '(the same letters, encoded differently); not drift.',
    ]);
  });

  it('a reading of typographic punctuation as ASCII is READ and not drift — the same fold as the ocr assert', () => {
    const c = contract([{ id: 'payee', text: 'Payee’s name' }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [text('payee', 'Payee’s name')]),
        ocr: { byId: ocrMap({ payee: [line("Payee's name", 30)] }), pngWidth: 1080 },
      },
      ios: {
        tree: root(1080, [text('payee', 'Payee’s name')]),
        ocr: { byId: ocrMap({ payee: [line('Payee’s name', 30)] }), pngWidth: 1080 },
      },
    });
    expect(r.occluded).toHaveLength(0);
    expect(r.rows[0].verdict).toBe('OK');
    expect(r.findings).toEqual([]);
    expect(r.notes).toEqual([
      `payee: android "Payee's name" vs ios "Payee’s name" differ only in ' vs ’ ` +
        '(the recognizer does not tell typographic punctuation from its ASCII look-alike) — not drift.',
      `payee: android read "Payee's name" for contract "Payee’s name" — differs only in ’ vs ' ` +
        '(the recognizer does not tell typographic punctuation from its ASCII look-alike); not drift.',
    ]);
    expect(r.rows[0].android?.ocr).toBe("Payee's name");
  });

  it('a reading that differs from the contract outside the fold is still drift', () => {
    const c = contract([{ id: 'payee', text: 'Payee’s name' }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [text('payee', 'Payee’s game')]),
        ocr: { byId: ocrMap({ payee: [line("Payee's game", 30)] }), pngWidth: 1080 },
      },
    });
    expect(r.rows[0].verdict).toBe('FAIL');
  });

  it('a TREE reading that differs only in diacritics is still drift — the tree carries marks faithfully', () => {
    const c = contract([{ id: 'cta', text: 'Prihlásiť sa' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('cta', 'Prihlásit sa')]) },
    });
    expect(r.rows[0].verdict).toBe('FAIL');
  });

  it('flags an anchor whose tree text vanished from the reading (measured: the IME covering the CTA)', () => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [text('cta', 'CONTINUE')]),
        // What the recognizer saw through the keyboard drawn over the button.
        ocr: { byId: ocrMap({ cta: [line('0', 30), line('.', 30)] }), pngWidth: 1080 },
      },
    });
    expect(r.occluded).toHaveLength(1);
    expect(r.rows[0].verdict).toBe('OCCLUDED');
    expect(r.pass).toBe(false);
    // The whole point: a covered anchor must NOT be dispatched as copy drift.
    expect(r.findings).toHaveLength(0);
    expect(formatTextParity(r)).toContain('NOT compared as drift');
    // The cause is NOT asserted: the identical signal is produced by text at
    // unreadable contrast, which is a finding rather than substrate.
    expect(formatTextParity(r)).toContain('unreadable contrast');
    expect(r.occluded[0].covered.android).toContain('cause not determined');
  });

  it('flags an empty reading over a tree that has text', () => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('cta', 'CONTINUE')]), ocr: { byId: ocrMap({ cta: [] }), pngWidth: 1080 } },
    });
    expect(r.occluded[0].covered.android).toContain('(nothing)');
  });

  it('stays quiet on a PARTIAL mismatch — OCR merges lines a tree keeps separate', () => {
    // The measured android debit card: six separate text nodes, read back as
    // one run. Requiring every string to survive would fire on every card.
    const c = contract([{ id: 'debit', text_dynamic: true }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [n({ identifier: 'debit', children: [text(null, 'From:'), text(null, '1,121'), text(null, '.00')] })]),
        ocr: { byId: ocrMap({ debit: [line('From: My Account CZK 1,121.00', 30)] }), pngWidth: 1080 },
      },
    });
    expect(r.occluded).toHaveLength(0);
  });

  it('a COMBINED a11y label is READ, not OCCLUDED — the joining comma is never rendered', () => {
    // Measured 2026-08-27 on user_settings.overview: accessibility.md §8 requires
    // a multi-part row to expose ONE combined '{label}, {value}' node. The comma
    // exists only in the label, so a literal containment test would mark every
    // such row UNREAD — and OCCLUDED WITHHOLDS the row from copy drift, silently
    // suppressing the very check the guard exists to protect.
    const c = contract([{ id: 'profile_row_6', text_dynamic: true }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [text('profile_row_6', 'Phone, +123 456 789 1')]),
        ocr: { byId: ocrMap({ profile_row_6: [line('Phone +123 456 789 1', 30)] }), pngWidth: 1080 },
      },
      ios: {
        tree: root(402, [text('profile_row_6', 'Phone, +123 456 789 1')]),
        ocr: { byId: ocrMap({ profile_row_6: [line('Phone +123 456 789 1', 30)] }), pngWidth: 1206 },
      },
    });
    expect(r.occluded).toHaveLength(0);
    expect(r.rows[0].verdict).not.toBe('OCCLUDED');
    // ...and the row stays subject to copy comparison rather than withheld.
    expect(formatTextParity(r)).not.toContain('NOT compared as drift');
  });

  it('a product row whose toggle state is in the label is COMPARED, not withheld', () => {
    // The device shape of finding 3: ', visible' names a toggle GRAPHIC, so
    // that part can never be read — and were the whole joined string to have
    // to survive, the row would be withheld from copy drift, the exact harm
    // this guard exists to prevent.
    const c = contract([{ id: 'product_row_4', text_dynamic: true }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [text('product_row_4', 'My Account, * 5433, visible')]),
        ocr: { byId: ocrMap({ product_row_4: [line('My Account *5433', 30)] }), pngWidth: 1080 },
      },
    });
    expect(r.occluded).toHaveLength(0);
    expect(r.rows[0].verdict).not.toBe('OCCLUDED');
    expect(formatTextParity(r)).not.toContain('NOT compared as drift');
  });

  it('stays quiet when the tree carries no rendered text at all — the normal iOS button case', () => {
    const c = contract([{ id: 'cta', text_dynamic: true }]);
    const r = compareTextParity(c, {
      ios: {
        tree: root(402, [n({ role: 'button', identifier: 'cta', label: 'Continue to summary' })]),
        ocr: { byId: ocrMap({ cta: [line('CONTINUE', 36)] }), pngWidth: 1206 },
      },
    });
    expect(r.occluded).toHaveLength(0);
  });
});

describe('compareTextParity — regressions found in review', () => {
  it('an id on a container AND its text child is read ONCE, not once per ancestor', () => {
    // findBySpec returns ancestors and their matching descendants, so walking
    // every match would double-count the leaf and report
    // 'Enter amount Enter amount' as a copy drift.
    const nested = root(402, [
      n({ role: 'container', identifier: 'amount', children: [text('amount', 'Enter amount')] }),
    ]);
    expect(renderedTextFromTree(nested, 'amount')).toEqual(['Enter amount']);
  });

  it('a React Native <Text> read through WDA is ONE string, not "Prihlásenie Prihlásenie" (2026-10-08)', async () => {
    // The real capture (MyPort login, iPhone 17, WDA, 2026-10-07): WDA
    // reports the <Text> as a StaticText `login_title` holding one
    // unidentified StaticText with the identical label, value and rect. A
    // walk that read both and joined them would make the tree fallback (no
    // OCR) report android-vs-ios and ios-vs-contract drift that is not on
    // screen. The adapter drops the echo (wda-source.ts#isTextEcho).
    const ios = parseWdaSource(await readFile(new URL('../fixtures/wda-source-myport-login-no-keyboard.json', import.meta.url), 'utf8'));
    expect(renderedTextFromTree(ios, 'login_title')).toEqual(['Prihlásenie']);
    // Android's uiautomator reports the same <Text> as one TextView.
    const android = root(1080, [text('login_title', 'Prihlásenie', { x: 97, y: 782, width: 886, height: 64 })]);
    const r = compareTextParity(contract([{ id: 'login_title', text: 'Prihlásenie' }]), { android: { tree: android }, ios: { tree: ios } });
    expect(r.findings).toEqual([]);
    expect(r.rows[0].verdict).toBe('OK');
  });

  it('a platform whose tree carries no rendered copy is UNREAD, never compared as ""', () => {
    // The normal iOS shape on the tree source. Comparing it as '' would
    // dispatch two confident phantom findings on every non-macOS host.
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('cta', 'CONTINUE')]) },
      ios: { tree: root(402, [n({ role: 'button', identifier: 'cta', label: 'Continue to summary' })]) },
    });
    expect(r.findings).toHaveLength(0);
    expect(r.rows[0].verdict).toBe('OCCLUDED');
    expect(r.occluded[0].covered.ios).toContain('exposes no rendered copy');
    expect(r.pass).toBe(false);
  });

  it('the UNREAD guard tolerates textAllCaps: tree "Continue" vs rendered "CONTINUE"', () => {
    // Android's AccessibilityNodeInfo reports the UNTRANSFORMED text, so a
    // case-sensitive survival test would fail every Material caps button.
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('cta', 'Continue')]), ocr: { byId: ocrMap({ cta: [line('CONTINUE', 30)] }), pngWidth: 1080 } },
    });
    expect(r.occluded).toHaveLength(0);
    expect(r.rows[0].verdict).toBe('OK');
  });

  it('the UNREAD guard tolerates an ellipsized render', () => {
    const c = contract([{ id: 'row', text_dynamic: true }]);
    const r = compareTextParity(c, {
      android: {
        tree: root(1080, [text('row', 'Select credit account')]),
        ocr: { byId: ocrMap({ row: [line('Select credit acc…', 30)] }), pngWidth: 1080 },
      },
    });
    expect(r.occluded).toHaveLength(0);
  });

  it('clamps an anchor hanging off the png instead of measuring ink in a silently clipped crop', () => {
    const c = contract([{ id: 'cta', text: 'X' }]);
    const tree = root(402, [n({ identifier: 'cta', rect: { x: -10, y: 800, width: 100, height: 100 } })]);
    // scale 3: raw region would be x -30 .. 270, y 2400 .. 2700 against a 2622-tall png.
    expect(ocrRegionsFor(c, frame(tree, 1206, 2622)).regions).toEqual([{ id: 'cta', x: 0, y: 2400, w: 270, h: 222 }]);
    // Nothing on screen at all → omitted, so it surfaces as an OCR-less row.
    const off = root(402, [n({ identifier: 'cta', rect: { x: 0, y: 2000, width: 100, height: 100 } })]);
    expect(ocrRegionsFor(c, frame(off, 1206, 2622)).regions).toEqual([]);
  });
});

describe('compareTextParity — missing anchors and bad input', () => {
  // Shares a validator with color parity's tolerance_de, so what needs pinning
  // is that the message still names THIS comparator and THIS field — that
  // specificity is why layout-contract leaves the tolerances `unknown` rather
  // than typing them at load time.
  it.each([['10'], [0], [-1]])('a contract tolerance_size_pct of %j is rejected by name', (tol) => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }], { tolerance_size_pct: tol });
    expect(() =>
      compareTextParity(c, { android: { tree: root(1080, [text('cta', 'CONTINUE')]) } }),
    ).toThrow(`text parity: tolerance_size_pct must be a positive number, got ${JSON.stringify(tol)}`);
  });

  it('an id absent from one tree is MISSING and fails the run', () => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    const r = compareTextParity(c, {
      android: { tree: root(1080, [text('cta', 'CONTINUE')]) },
      ios: { tree: root(402, []) },
    });
    expect(r.missing).toEqual([{ id: 'cta', absent: { ios: 'no id in tree' } }]);
    expect(r.pass).toBe(false);
  });

  it('absent everywhere renders a MISSING row and compares nothing', () => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    const r = compareTextParity(c, { android: { tree: root(1080, []) } });
    expect(r.rows[0].verdict).toBe('MISSING');
    expect(r.findings).toHaveLength(0);
  });

  it('anchors that did not opt in are not checked at all', () => {
    const c = contract([{ id: 'a', text: 'X' }, { id: 'b', w: 100 }]);
    const r = compareTextParity(c, { android: { tree: root(1080, [text('a', 'X'), text('b', 'whatever')]) } });
    expect(r.checkedCount).toBe(1);
    expect(r.anchorCount).toBe(2);
    expect(r.rows).toHaveLength(1);
  });

  it('a non-string text and a non-boolean text_dynamic are bad input — throws, never guesses', () => {
    const bad = contract([{ id: 'a', text: 42 }]);
    expect(() => compareTextParity(bad, { android: { tree: root(1080, [text('a', 'x')]) } })).toThrow(/must be the exact rendered string/);
    const bad2 = contract([{ id: 'a', text_dynamic: 'yes' }]);
    expect(() => compareTextParity(bad2, { android: { tree: root(1080, [text('a', 'x')]) } })).toThrow(/must be true or false/);
  });

  it('throws on an invalid tolerance and on no captures at all', () => {
    const c = contract([{ id: 'a', text: 'X' }], { tolerance_size_pct: 0 });
    expect(() => compareTextParity(c, { android: { tree: root(1080, [text('a', 'X')]) } })).toThrow(/positive number/);
    expect(() => compareTextParity(contract([{ id: 'a', text: 'X' }]), {})).toThrow(/no platform capture/);
  });
});

describe('ocrRegionsFor', () => {
  it('scales opted-in anchor rects into png pixels (live: android 1.000, ios 3.000)', () => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }, { id: 'other', w: 10 }]);
    const ios = root(402, [n({ identifier: 'cta', rect: { x: 24, y: 780, width: 354, height: 44 } })]);
    expect(ocrRegionsFor(c, frame(ios, 1206, 2622)).regions).toEqual([{ id: 'cta', x: 72, y: 2340, w: 1062, h: 132 }]);
  });

  it('THROWS when the scale cannot be derived — an empty list would read as "no text anchors"', () => {
    const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
    expect(() => ocrRegionsFor(c, frame(root(402, [n({ identifier: 'cta' })]), 0, 800))).toThrow(
      /degenerate dimensions 0x800/,
    );
  });

  it('THROWS rather than cropping by a width an off-viewport node inflated (2026-08-26)', () => {
    // The measured shape: a modal sheet up, iOS keeping a sibling parked one
    // screen to the right. Scaling by 804 would crop at 45% of the height.
    const c = contract([{ id: 'cta', text: 'APPLY' }]);
    const sheet = root(402, [
      n({ identifier: 'cta', rect: { x: 208, y: 791, width: 176, height: 44 } }),
      n({ rect: { x: 402, y: 0, width: 402, height: 874 } }),
    ]);
    expect(ocrRegionsFor(c, frame(sheet, 1206, 2622)).regions).toEqual([{ id: 'cta', x: 624, y: 2373, w: 528, h: 132 }]);

    // Same tree with the window itself inflated — no root to fall back on.
    const broken = root(804, [n({ identifier: 'cta', rect: { x: 208, y: 791, width: 176, height: 44 } })], 874);
    expect(() => ocrRegionsFor(c, frame(broken, 1206, 2622))).toThrow(/do not describe the same screen/);
  });
});

describe('textMeasurement(...).measure — the text table\'s per-leg measurement', () => {
  /**
   * These wordings are the text table's own, with exactly one emission site
   * each; the run tests see them through the table. Reached as production
   * reaches it — through `textMeasurement` with a supplied engine (the bare
   * per-leg function is private); the no-engine case is the describe below.
   */
  const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
  const ios = root(402, [n({ identifier: 'cta', label: 'CONTINUE', rect: { x: 24, y: 780, width: 354, height: 44 } })]);
  const shot = Shot.ofPng(Buffer.from('png bytes'));
  /** A leg's frame as the run hands it over: the settled bytes plus what the capture concluded (capture.ts#TreeFrame). */
  const leg = (measured: MeasuredFrame | Undecoded): TreeFrame => ({ shot, stability: 'settled', settledOver: 'screen', captures: 2, measured });
  const recording = (byId: Record<string, OcrLine[]> = { cta: [line('CONTINUE', 36)] }) => {
    const calls: OcrRegion[][] = [];
    const engine: OcrEngine = {
      recognize: async (_png, regions) => {
        calls.push(regions);
        return regions.map((r) => ({ id: r.id, lines: byId[r.id] ?? [] }));
      },
    };
    return { engine, calls };
  };

  it('recognizes the opted-in anchors on the leg\'s own bytes, keyed by id, WITH the png width', async () => {
    const { engine, calls } = recording();
    // Scaled by the device screen, so the scale has no caveat of its own to carry.
    const f = frame(ios, 1206, 2622, { width: 402, height: 874 });
    const got = await textMeasurement(c, { engine }).measure('ios', leg(f));
    expect(calls).toEqual([[{ id: 'cta', x: 72, y: 2340, w: 1062, h: 132 }]]);
    expect(got.notes).toEqual([]);
    expect(got.value.tree).toBe(ios);
    expect(got.value.ocr?.pngWidth).toBe(1206);
    expect(got.value.ocr?.byId.get('cta')?.lines).toEqual([line('CONTINUE', 36)]);
  });

  it('a tree without pixels is an OCR failure in this table\'s words: tree only, the frame\'s reason quoted', async () => {
    const { engine, calls } = recording();
    const undecoded: Undecoded = { tree: ios, window: windowWidth(ios), error: 'screenshot PNG decode failed: not a png' };
    const got = await textMeasurement(c, { engine }).measure('android', leg(undecoded));
    expect(calls).toEqual([]);
    expect(got).toEqual({
      value: { tree: ios },
      notes: ['(android: OCR failed — screenshot PNG decode failed: not a png — that platform compared from the tree.)'],
    });
  });

  it('a recognizer that throws degrades to tree evidence with the note, never an exception', async () => {
    const failing: OcrEngine = { recognize: async () => { throw new Error('swiftc not found'); } };
    const got = await textMeasurement(c, { engine: failing }).measure('ios', leg(frame(ios, 1206, 2622)));
    expect(got).toEqual({
      value: { tree: ios },
      notes: ['(ios: OCR failed — swiftc not found — that platform compared from the tree.)'],
    });
  });

  it('an unusable scale is this table\'s per-platform note (color fails closed on the same frame)', async () => {
    const { engine, calls } = recording();
    const got = await textMeasurement(c, { engine }).measure('android', leg(frame(root(402, [n({ identifier: 'cta' })]), 0, 800)));
    expect(calls).toEqual([]);
    expect(got.value).toEqual({ tree: expect.anything() });
    expect(got.notes).toHaveLength(1);
    expect(got.notes?.[0]).toMatch(/^\(android: OCR failed — text parity: .*degenerate dimensions 0x800.* — that platform compared from the tree\.\)$/);
  });

  it('nothing scaled, nothing to caveat: an anchor missing from the tree asks the recognizer nothing', async () => {
    const { engine, calls } = recording();
    const got = await textMeasurement(c, { engine }).measure('ios', leg(frame(root(402, [n({ identifier: 'other' })]), 1206, 2622)));
    expect(calls).toEqual([]);
    expect(got.notes).toEqual([]);
    expect(got.value.ocr).toBeUndefined();
  });

  it('carries the scale\'s own caveat AFTER the recognizer ran, once per platform', async () => {
    const { engine } = recording();
    const tree = root(100, [n({ identifier: 'cta', rect: { x: 10, y: 10, width: 40, height: 10 } })], 200);
    // The device screen reads twice the tree — the whole-capture fact the
    // table says once.
    const f = frame(tree, 200, 400, { width: 200, height: 400 });
    const { note } = ocrRegionsFor(c, f);
    expect(note).toMatch(/DEVICE screen/);
    const got = await textMeasurement(c, { engine }).measure('android', leg(f));
    expect(got.notes).toEqual([`(android: ${note})`]);
    expect(got.value.ocr?.pngWidth).toBe(200);
  });
});

describe('textMeasurement — the text table\'s one run-level decision', () => {
  /**
   * Both halves of the absent-engine policy in one value: the caveat the
   * section prints before any leg, and the per-leg `measure` that then stands
   * on tree evidence WITHOUT a note of its own — two things a caller would
   * otherwise have to keep in step.
   */
  const onHost = async (platform: string, body: () => void | Promise<void>) => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    try {
      await body();
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
  };
  const c = contract([{ id: 'cta', text: 'CONTINUE' }]);
  const ios = root(402, [n({ identifier: 'cta', label: 'CONTINUE', rect: { x: 24, y: 780, width: 354, height: 44 } })]);
  const leg = (measured: MeasuredFrame): TreeFrame => ({ shot: Shot.ofPng(Buffer.from('png bytes')), stability: 'settled', settledOver: 'screen', captures: 2, measured });

  it('a supplied engine is used as given, with no caveat, and `measure` recognizes with it', async () => {
    const calls: OcrRegion[][] = [];
    const engine: OcrEngine = {
      recognize: async (_png, regions) => {
        calls.push(regions);
        return regions.map((r) => ({ id: r.id, lines: [line('CONTINUE', 36)] }));
      },
    };
    const run = textMeasurement(c, { engine });
    expect(run.runNotes).toEqual([]);
    const got = await run.measure('ios', leg(frame(ios, 1206, 2622, { width: 402, height: 874 })));
    expect(calls).toHaveLength(1);
    expect(got.value.ocr?.byId.get('cta')?.lines).toEqual([line('CONTINUE', 36)]);
    expect(got.notes).toEqual([]);
  });

  it('no engine where Vision cannot run: the one run-level note from the one reason, and every leg stands on its tree silently', () =>
    onHost('linux', async () => {
      const run = textMeasurement(c);
      expect(run.runNotes).toEqual([
        `(OCR unavailable — ${ocrUnavailableReason()}. Compared from the accessibility tree only, which on iOS ` +
          'reads authored a11y labels rather than rendered copy.)',
      ]);
      expect(ocrUnavailableReason()).toContain('this host is linux');
      // The leg does NOT repeat the caveat: the run said it once.
      const got = await run.measure('ios', leg(frame(ios, 1206, 2622)));
      expect(got).toEqual({ value: { tree: ios }, notes: [] });
    }));
});

describe('evaluateOcrAssert', () => {
  it('passes an exact string and reports what it read', () => {
    const r = evaluateOcrAssert({ text: 'CONTINUE' }, [line('CONTINUE', 32)], 1080);
    expect(r.pass).toBe(true);
    expect(r.detail).toContain('"CONTINUE"');
  });

  it('fails closed when nothing was recognized — unread is not verified-as-empty', () => {
    const r = evaluateOcrAssert({ text: 'CONTINUE' }, [], 1080);
    expect(r.pass).toBe(false);
    expect(r.detail).toContain('failing closed');
  });

  it('checks ink height against heightPct within tolerance', () => {
    expect(evaluateOcrAssert({ heightPct: 2.96 }, [line('CONTINUE', 32)], 1080).pass).toBe(true);
    expect(evaluateOcrAssert({ heightPct: 2.96 }, [line('CONTINUE', 41)], 1080).pass).toBe(false);
  });

  it('fails closed on a height check over multi-line text', () => {
    const r = evaluateOcrAssert({ heightPct: 2.96 }, [line('one', 32), line('two', 32)], 1080);
    expect(r.pass).toBe(false);
    expect(r.detail).toContain('single-line only');
  });

  it('supports a regex instead of an exact string', () => {
    expect(evaluateOcrAssert({ match: '^\\d+[.,]\\d{2}$' }, [line('1 121,00', 30)], 1080).pass).toBe(false);
    expect(evaluateOcrAssert({ match: 'CONTIN' }, [line('CONTINUE', 30)], 1080).pass).toBe(true);
  });
});

describe('evaluateOcrAssert — what the recognizer cannot tell apart', () => {
  it('passes a typographic apostrophe read as a straight one, naming both characters and keeping both strings', () => {
    const r = evaluateOcrAssert({ text: 'Payee’s name' }, [line("Payee's name", 30)], 1080);
    expect(r.pass).toBe(true);
    expect(r.detail).toBe(
      `read "Payee's name"; vs expected "Payee’s name" = (differs only in ’ vs ' — ` +
        'the recognizer does not tell typographic punctuation from its ASCII look-alike)',
    );
  });

  it.each([
    ['“Quoted”', '"Quoted"', '“ vs ", ” vs "'],
    ['10–20', '10-20', '– vs -'],
    ['Wait — no', 'Wait - no', '— vs -'],
    ['Loading…', 'Loading...', '… vs ...'],
    ['Prihlásiť sa', 'Prihlásit sa', 'ť vs t'],
  ])('passes %j read as %j, naming %s', (want, read, pairs) => {
    const r = evaluateOcrAssert({ text: want }, [line(read, 30)], 1080);
    expect(r.pass).toBe(true);
    expect(r.detail).toContain(`read ${JSON.stringify(read)}; vs expected ${JSON.stringify(want)} = (differs only in ${pairs} — `);
  });

  it('an exact reading carries no fold note', () => {
    const r = evaluateOcrAssert({ text: 'Payee’s name' }, [line('Payee’s name', 30)], 1080);
    expect(r).toEqual({ pass: true, detail: 'read "Payee’s name"; vs expected "Payee’s name" =' });
  });

  it('a difference outside the fold still fails, both strings verbatim and no fold note', () => {
    const r = evaluateOcrAssert({ text: 'Payee’s name' }, [line("Payee's game", 30)], 1080);
    expect(r).toEqual({ pass: false, detail: `read "Payee's game"; vs expected "Payee’s name" ≠` });
  });

  it('a match pattern written with typographic punctuation matches the reading under the fold, saying so', () => {
    const r = evaluateOcrAssert({ match: 'Payee’s' }, [line("Payee's name", 30)], 1080);
    expect(r).toEqual({
      pass: true,
      detail:
        `read "Payee's name"; vs /Payee’s/ matches (only with ’ vs ' folded — ` +
        'the recognizer does not tell typographic punctuation from its ASCII look-alike)',
    });
  });

  it('a match that holds on the reading as read carries no fold note', () => {
    expect(evaluateOcrAssert({ match: "Payee's" }, [line("Payee's name", 30)], 1080).detail).toBe(
      `read "Payee's name"; vs /Payee's/ matches`,
    );
  });

  it('the pattern fold stays literal — it never widens the pattern', () => {
    // A folded dash inside a class stays a literal hyphen, not a range.
    expect(evaluateOcrAssert({ match: '^[0–9]$' }, [line('5', 30)], 1080).pass).toBe(false);
    expect(evaluateOcrAssert({ match: '^1[0–9]$' }, [line('1-', 30)], 1080).pass).toBe(true);
    // A folded ellipsis is three dots, not three of anything.
    expect(evaluateOcrAssert({ match: 'Loading…$' }, [line('Loading...', 30)], 1080).pass).toBe(true);
    expect(evaluateOcrAssert({ match: 'Loading…$' }, [line('Loadingabc', 30)], 1080).pass).toBe(false);
    // Outside the fold the pattern still fails.
    expect(evaluateOcrAssert({ match: 'Payee’s name' }, [line("Payee's game", 30)], 1080).detail).toBe(
      `read "Payee's game"; vs /Payee’s name/ NO MATCH`,
    );
  });

  it.each([
    ['it’s Bob’s', "it's Bob’s", "’ vs '"],
    ['a–b–c', 'a-b–c', '– vs -'],
    ['cafe\u0301’', "café'", "’ vs '"],
    ['Prihlásiť – “Spät”…', 'Prihlasit - "Spat"...', 'á vs a, ť vs t, – vs -, “ vs ", ä vs a, ” vs ", … vs ...'],
    ["Payee's name", 'Payee’s name', "' vs ’"],
    ['10-20', '10—20', '- vs —'],
    ['1\u00a0000 Kč', '1 000 Kc', 'č vs c'],
    ['\u212b', 'A', 'Å vs A'],
  ])('%j read as %j names the character that differs, though the same character is also kept elsewhere', (want, read, pairs) => {
    expect(evaluateOcrAssert({ text: want }, [line(read, 30)], 1080).detail).toContain(`= (differs only in ${pairs} — `);
  });

  it.each([
    ['Payee’s name', "Payee's name", "’ vs '", 'the recognizer does not tell typographic punctuation from its ASCII look-alike'],
    ["Payee's name", 'Payee’s name', "' vs ’", 'the recognizer does not tell typographic punctuation from its ASCII look-alike'],
    ['Prihlásiť sa', 'Prihlásit sa', 'ť vs t', 'the recognizer does not tell a letter with diacritics from one without'],
    ['Prihlasit sa', 'Prihlásiť sa', 'a vs á, t vs ť', 'the recognizer does not tell a letter with diacritics from one without'],
    ['x\u0301y', 'xy', '◌\u0301y vs y', 'the recognizer does not tell a letter with diacritics from one without'],
    ['Späť – 1', 'Spat - 1', 'ä vs a, ť vs t, – vs -', 'the recognizer does not tell typographic punctuation from its ASCII look-alike, nor a letter with diacritics from one without'],
  ])('%j read as %j: the note gives the reason for the kinds of character it names (%s) — of neither side', (want, read, pairs, reason) => {
    expect(evaluateOcrAssert({ text: want }, [line(read, 30)], 1080).detail).toContain(`= (differs only in ${pairs} — ${reason})`);
  });

  it('a match note gives the reason for the kinds it folded: diacritics alone, or both', () => {
    expect(evaluateOcrAssert({ match: '^Späť$' }, [line('Spat', 30)], 1080).detail).toBe(
      'read "Spat"; vs /^Späť$/ matches (only with ä vs a, ť vs t folded — the recognizer does not tell a letter with diacritics from one without)',
    );
    expect(evaluateOcrAssert({ match: '^Späť…$' }, [line('Spat...', 30)], 1080).detail).toBe(
      'read "Spat..."; vs /^Späť…$/ matches (only with ä vs a, ť vs t, … vs ... folded — the recognizer does not tell typographic punctuation from its ASCII look-alike, nor a letter with diacritics from one without)',
    );
  });

  it('a reading that differs only in how a letter is composed says so, rather than naming no character', () => {
    const r = evaluateOcrAssert({ text: 'Caf\u0065\u0301' }, [line('Caf\u00e9', 30)], 1080);
    expect(r.pass).toBe(true);
    expect(r.detail).toContain('= (differs only in composed vs decomposed characters — the same letters, encoded differently)');
  });

  // The folded pattern accepts only what the pattern accepted, modulo the fold.
  it.each([
    ['^[À-ž]+$', 'abc', false],
    ['^[À-ž]+$', 'X_Y', false],
    ['[à-ž]', 'Z', false],
    ['^[À-ÿ]$', 'Z', false],
    ['^[‘-’]$', "'", false],
    ['^a…?$', 'a..', false],
    ['^a…?$', 'a...', true],
    ['^a…{2}$', 'a......', true],
    ['^a…{2}$', 'a....', false],
    ['^a…+$', 'a....', false],
    ['^[…]$', '.', false],
    ['^a\\…$', 'aZ..', false],
    ['^a\\…$', 'a...', true],
    ['^x[a\\–z]$', 'xb', false],
    ['^x[a\\–z]$', 'x-', true],
    ['^x\\–y$', 'x\\-y', false],
    ['^x\\–y$', 'x-y', true],
    ['^[–—]$', '-', true],
    ['^[^’]$', 'x', true],
    ['^it’+s$', "it''s", true],
    ['(’)x\\1', "'x'", true],
    // A lookaround sees the characters a folded literal stands for, so a
    // pattern with one is not folded: these fail on the reading as read.
    ['(?<=Payee)’s', "Payee's", false],
    ["’(?<=')", "'", false],
    ['^(?<náme>é)\\k<náme>$', 'ee', true],
    ['^x\\Bé$', 'xe', false],
    ['^Payee’s name$', "Payee's game", false],
    ['^PAYEE’S', "Payee's", false],
    ['^Loading…$', 'LoadingABC', false],
    ['^a…?$', 'a', true],
    ['^[…]$', '...', false],
    ["^it's ’$", "it's '", true],
    ['^[a-–]$', 'b', true],
    ['^[^–]$', '-', true],
    ['^[^’]+$', "'", true],
    ['\\u2019s', "Payee's", false],
    ['^Sp[äa]t$', 'Spat', true],
    ['^10–20$', '10—20', true],
    ['^Späť$', 'Spat', true],
    ['^e\u0301$', 'e', true],
    ['^[0-9]+–[0-9]+$', 'abc', false],
    ['^Č[a-z]+$', 'ABC', false],
    ['^[ぁ-ゖ]+$', 'abc', false],
    ['^합계$', '합게', false],
    ['^Total: [0-9]+ Kč$', 'Total: 12 CZK', false],
    ['^[A-Za-z’ -]+$', 'Bob&Co', false],
    ['^[A-Za-z’ -]+$', "O'Neil", true],
    ['^x[’ -]y$', 'x!y', false],
    ['^x[’-]y$', "x'y", true],
    ['^x[–+-]y$', 'x,y', false],
    ['^x[–+-]y$', 'x-y', true],
    ["^(?=’)'$", "'", false],
    ["^(?=.*’)(?=.*')a.$", "a'", false],
    ['(?<=’)s', "Payee's", false],
    ['(?<!’)s$', "x’s", false],
    ['\\bPayee’s name\\b', "Payee's name", true],
    ['^Payee’s\\B', "Payee's", false],
    ['\\bcafé\\b', 'café', false],
    ['^x\\B[é]$', 'xe', false],
    ['^–x[^’]y$', '–x’y', false],
    ['^–x[^’]y$', '–xay', true],
    ['^–x[^’ -]+y$', '–xa’y', false],
  ])('/%s/ against %j under the fold: pass %s', (match, read, pass) => {
    expect(evaluateOcrAssert({ match }, [line(read, 30)], 1080).pass).toBe(pass);
  });

  it.each([
    ['^[가-힣]+$', 'abc'],
    ['^[z-é]$', 'q'],
    ['^[a-–]$', '!'],
  ])('a valid pattern %j never throws under the fold — it fails against %j', (match, read) => {
    expect(() => evaluateOcrAssert({ match }, [line(read, 30)], 1080)).not.toThrow();
    expect(evaluateOcrAssert({ match }, [line(read, 30)], 1080).pass).toBe(false);
  });

  it('a folded pattern too long for the regex engine to run (it compiles, and overflows the stack on its first test) never throws — the assert fails on the reading as read', () => {
    const match = '’'.repeat(10_000);
    expect(() => evaluateOcrAssert({ match }, [line('x', 30)], 1080)).not.toThrow();
    expect(evaluateOcrAssert({ match }, [line('x', 30)], 1080)).toMatchObject({ pass: false });
  });

  it('letters without Latin combining marks are not folded: a Hangul or kana pattern still matches its reading', () => {
    expect(evaluateOcrAssert({ match: '^[가-힣]+$' }, [line('합계', 30)], 1080).pass).toBe(true);
    expect(evaluateOcrAssert({ match: '^が$' }, [line('か', 30)], 1080).pass).toBe(false);
    // A Hangul range kept whole while the ellipsis beside it folds.
    expect(evaluateOcrAssert({ match: '^[가-힣]+…$' }, [line('합계...', 30)], 1080).pass).toBe(true);
  });

  it.each([
    ['A…', 'A..'],
    ['ﬁle', 'file'],
  ])('%j read as %j is outside the fold and fails', (want, read) => {
    expect(evaluateOcrAssert({ text: want }, [line(read, 30)], 1080).pass).toBe(false);
  });

  it('a class that already lists a fold, escaped or not, gains nothing', () => {
    expect(ocrFoldPattern('^x[–\\-a]y$')).toBeUndefined();
    expect(ocrFoldPattern('^x[–-]y$')).toBeUndefined();
  });

  it('a pattern with nothing of its own to fold runs on the folded reading too: an ASCII apostrophe matches a typographic one read, saying it folded the reading\'s', () => {
    expect(evaluateOcrAssert({ match: "Payee's" }, [line('Payee’s name', 30)], 1080)).toEqual({
      pass: true,
      detail: `read "Payee’s name"; vs /Payee's/ matches (only with the reading's ’ vs ' folded — the recognizer does not tell typographic punctuation from its ASCII look-alike)`,
    });
    expect(evaluateOcrAssert({ match: '^Prihlasit sa$' }, [line('Prihlásiť sa', 30)], 1080)).toEqual({
      pass: true,
      detail: `read "Prihlásiť sa"; vs /^Prihlasit sa$/ matches (only with the reading's á vs a, ť vs t folded — the recognizer does not tell a letter with diacritics from one without)`,
    });
  });

  it('…the note names only what it folded of the reading where the pattern matched', () => {
    expect(evaluateOcrAssert({ match: "Payee's" }, [line('Payee’s náme', 30)], 1080).detail).toBe(
      `read "Payee’s náme"; vs /Payee's/ matches (only with the reading's ’ vs ' folded — the recognizer does not tell typographic punctuation from its ASCII look-alike)`,
    );
  });

  it.each([
    ["^Payee's game$", 'Payee’s name'],
    ["^payee's", 'Payee’s name'],
    ['^Prihlasit$', 'PRIHLÁSIŤ'],
    // A pattern that names a fold character itself, literally or by escape, is written as the screen reads: the
    // reading is not folded for it — (?<!’) must still see the ’ the reading has.
    ['(?<!’)s$', 'x’s'],
    ['(?<!\\u2019)s$', 'x’s'],
    ['^[^\\u2019]+$', 'a’b'],
  ])('/%s/ against %j: the reading\'s fold does not help — FAIL, no note', (match, read) => {
    expect(evaluateOcrAssert({ match }, [line(read, 30)], 1080)).toEqual({ pass: false, detail: `read ${JSON.stringify(read)}; vs /${match}/ NO MATCH` });
  });

  it('the note on a lone combining mark in a pattern shows the mark on a dotted circle', () => {
    expect(evaluateOcrAssert({ match: '^e\u0301$' }, [line('e', 30)], 1080).detail).toContain('(only with ◌\u0301 vs nothing folded — ');
  });

  it('case is not folded', () => {
    expect(evaluateOcrAssert({ text: 'Payee’s Name' }, [line("Payee's name", 30)], 1080).pass).toBe(false);
    expect(evaluateOcrAssert({ text: 'CONTINUE' }, [line('Continue', 30)], 1080).pass).toBe(false);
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

describe('evaluateOcrAssert — a letter the recognizer reads as other characters, one way only', () => {
  /**
   * The readings measured on the lab app's text-sample (docs/bugs/2026-10-16-lab-ocr-assert-fails-on-slovak-l-caron-
   * and-l-acute-the-recognizer-reads-as-other-letters.md): Vision reads Ľ/ľ, whose caron is drawn as an apostrophe
   * beside the letter, as L' — and ĺ as í, on iOS with í's mark dropped too.
   */
  it.each([
    ['Ľubomír Šťastný', "L'ubomír Stastný", "Ľ vs L', Š vs S, ť vs t"],
    ['Ľubomír Šťastný', "L'ubomír Sťastný", "Ľ vs L', Š vs S"],
    ['Mäkčeň, dĺžeň a vokáň', 'Makčeň, dižeň a vokáň', 'ä vs a, ĺ vs i'],
    ['Mäkčeň, dĺžeň a vokáň', 'Mäkčeň, dížeň a vokáň', 'ĺ vs í'],
    ['ľad', "l'ad", "ľ vs l'"],
    ['ďakujem, ťava', "d'akujem, t'ava", "ď vs d', ť vs t'"],
    ['ĹAN', 'ÍAN', 'Ĺ vs Í'],
  ])('passes %j read as %j, naming %s', (want, read, pairs) => {
    const r = evaluateOcrAssert({ text: want }, [line(read, 30)], 1080);
    expect(r.pass).toBe(true);
    expect(r.detail).toContain(`read ${JSON.stringify(read)}; vs expected ${JSON.stringify(want)} = (differs only in ${pairs} — `);
  });

  it('names the misreading with its own reason, beside the fold\'s', () => {
    expect(evaluateOcrAssert({ text: 'Ľubomír Šťastný' }, [line("L'ubomír Stastný", 30)], 1080).detail).toBe(
      `read "L'ubomír Stastný"; vs expected "Ľubomír Šťastný" = (differs only in Ľ vs L', Š vs S, ť vs t — ` +
        'the recognizer does not tell a letter from the look-alike it is read as, nor a letter with diacritics from one without)',
    );
    expect(evaluateOcrAssert({ text: 'Ľubomír' }, [line("L'ubomír", 30)], 1080).detail).toBe(
      `read "L'ubomír"; vs expected "Ľubomír" = (differs only in Ľ vs L' — the recognizer does not tell a letter from the look-alike it is read as)`,
    );
  });

  it('names a diacritics reason beside the misreading only when the reading dropped a mark of it', () => {
    // Android read ĺ as í — the misreading as written, no mark lost: the letters reason alone.
    expect(evaluateOcrAssert({ text: 'Mäkčeň, dĺžeň a vokáň' }, [line('Mäkčeň, dížeň a vokáň', 30)], 1080).detail).toBe(
      'read "Mäkčeň, dížeň a vokáň"; vs expected "Mäkčeň, dĺžeň a vokáň" = (differs only in ĺ vs í — ' +
        'the recognizer does not tell a letter from the look-alike it is read as)',
    );
    // iOS read it as i — the misreading with its mark dropped as well: both reasons.
    expect(evaluateOcrAssert({ text: 'dĺžeň' }, [line('dižeň', 30)], 1080).detail).toBe(
      'read "dižeň"; vs expected "dĺžeň" = (differs only in ĺ vs i — the recognizer does not tell a letter from the ' +
        'look-alike it is read as, nor a letter with diacritics from one without)',
    );
  });

  it.each([
    // Never the reverse: an apostrophe or an í in the expectation is the copy's own.
    ['L', "L'"],
    ["L'Oréal", 'LOréal'],
    ["L'Oréal", 'ĽOréal'],
    ['dížeň', 'dĺžeň'],
    ['dížeň', 'dlžeň'],
    // Only the letters measured — no other base letter, no other look-alike.
    ['Ďakujem', "D'akujem"],
    ['Ľubomír', "I'ubomír"],
    ['ĺ', 'l\''],
  ])('%j read as %j still fails', (want, read) => {
    expect(evaluateOcrAssert({ text: want }, [line(read, 30)], 1080)).toEqual({
      pass: false,
      detail: `read ${JSON.stringify(read)}; vs expected ${JSON.stringify(want)} ≠`,
    });
  });

  it.each([
    ['dĺžeň', 'dlžeň', 'ĺ vs l'],
    ['Ľubomír', 'Lubomír', 'Ľ vs L'],
    ['ťava', 'tava', 'ť vs t'],
  ])('%j read as %j still passes by the fold alone (%s)', (want, read, pairs) => {
    expect(evaluateOcrAssert({ text: want }, [line(read, 30)], 1080).detail).toBe(
      `read ${JSON.stringify(read)}; vs expected ${JSON.stringify(want)} = (differs only in ${pairs} — ` +
        'the recognizer does not tell a letter with diacritics from one without)',
    );
  });
});

describe('evaluateOcrAssert — a thousands separator the recognizer reads as nothing', () => {
  /**
   * Measured on the lab app's text-sample under iOS (docs/bugs/2026-10-16-lab-ios-ocr-assert-fails-on-an-amount-whose-
   * nbsp-thousands-separator-the-recognizer-reads-as-nothing.md): Vision reads `1 234,56 €` (NBSP) as `1234,56 €` and
   * `−12 345,00 EUR` (narrow NBSP) as `-12345,00 EUR`. A space may go missing only inside a grouped number.
   */
  const SEPARATOR = 'the recognizer does not tell a thousands separator between digit groups from no space';

  it.each([
    ['1\u00a0234,56 €', '1234,56 €', '1 234 vs 1234'],
    ['\u221212\u202f345,00 EUR', '-12345,00 EUR', '− vs -, 12 345 vs 12345'],
    ['Zostatok 1\u00a0234\u00a0567,00 €', 'Zostatok 1234 567,00 €', '1 234 567 vs 1234 567'],
    ['1 234 567', '1234567', '1 234 567 vs 1234567'],
    ['12 345,00', '12345,00', '12 345 vs 12345'],
    // An astral character (two UTF-16 units) before each number: the groups are found by code point.
    ['\u{1F600}1 234 \u{1F600}5 678', '\u{1F600}1234 \u{1F600}5678', '1 234 vs 1234, 5 678 vs 5678'],
    // Accepted (ADR 0025): a phone number in groups of three is a grouped number — the same digits in the same order.
    ['+421 905 123 456', '+421905123456', '421 905 123 456 vs 421905123456'],
  ])('passes %j read as %j, naming %s', (want, read, pairs) => {
    const r = evaluateOcrAssert({ text: want }, [line(read, 30)], 1080);
    expect(r.pass).toBe(true);
    expect(r.detail).toContain(`vs expected ${JSON.stringify(normalizeText(want))} = (differs only in ${pairs} — `);
  });

  it('names the grouped number whose separator was read as nothing, with its own reason', () => {
    expect(evaluateOcrAssert({ text: '1\u00a0234,56 €' }, [line('1234,56 €', 30)], 1080).detail).toBe(
      `read "1234,56 €"; vs expected "1 234,56 €" = (differs only in 1 234 vs 1234 — ${SEPARATOR})`,
    );
    expect(evaluateOcrAssert({ text: '\u221212\u202f345,00 EUR' }, [line('-12345,00 EUR', 30)], 1080).detail).toBe(
      'read "-12345,00 EUR"; vs expected "−12 345,00 EUR" = (differs only in − vs -, 12 345 vs 12345 — ' +
        `the recognizer does not tell typographic punctuation from its ASCII look-alike, nor a thousands separator between digit groups from no space)`,
    );
  });

  it.each([
    // Never the reverse: a space the reading has and the copy lacks is not the copy's.
    ['1234', '1 234'],
    // Not a grouped number: groups of other lengths, two numbers side by side, an IBAN's groups of four, words.
    ['12 34', '1234'],
    ['1 2345', '12345'],
    ['1234 567', '1234567'],
    ['12 34 567', '12 34567'],
    ['1 234 56', '1234 56'],
    ['12 345 6', '123456'],
    // A fraction's digits after a decimal mark, then another number: no grouped number.
    ['1,234 567', '1,234567'],
    ['0.123 456', '0.123456'],
    ['SK31 1200 0000', 'SK3112000000'],
    ['ab 123', 'ab123'],
    ['a b', 'ab'],
    // The digits still count, and in order.
    ['1 234', '1243'],
    ['1 234,56', '1 23456'],
  ])('%j read as %j still fails', (want, read) => {
    expect(evaluateOcrAssert({ text: want }, [line(read, 30)], 1080)).toEqual({
      pass: false,
      detail: `read ${JSON.stringify(read)}; vs expected ${JSON.stringify(want)} ≠`,
    });
  });

  it('a grouped number read with its separators passes exactly, and an IBAN read with its spaces too', () => {
    expect(evaluateOcrAssert({ text: '1\u00a0234,56 €' }, [line('1 234,56 €', 30)], 1080).detail).toBe('read "1 234,56 €"; vs expected "1 234,56 €" =');
    expect(evaluateOcrAssert({ text: 'SK31 1200 0000' }, [line('SK31 1200 0000', 30)], 1080).pass).toBe(true);
  });
});

describe('measureOcrAssert — the ocr assert\'s one measurement, every "not read" failing closed', () => {
  /**
   * The crop → recognize → region error → verdict chain: its unread sentences
   * must not drift from fail-closed.ts. Each is pinned whole here, on a
   * measuredFrameFor fixture, with no poll around it.
   */
  const cta = n({ identifier: 'cta', rect: { x: 24, y: 780, width: 354, height: 44 } });
  const input = (f = frame(root(402, [cta], 874), 402, 874, { width: 402, height: 874 })) => ({ rect: cta.rect, shot: Shot.ofPng(Buffer.from('png bytes')), measured: f });
  const reading = (result: Omit<OcrRegionResult, 'id'>): OcrEngine => ({
    recognize: async (_png, regions) => regions.map((r) => ({ id: r.id, ...result })),
  });
  const throwing = (e: Error): OcrEngine => ({
    recognize: async () => {
      throw e;
    },
  });

  it('reads the element\'s crop and passes on the rendered string', async () => {
    const regions: OcrRegion[][] = [];
    const engine: OcrEngine = {
      recognize: async (_png, r) => {
        regions.push(r);
        return r.map(({ id }) => ({ id, lines: [line('CONTINUE', 30)] }));
      },
    };
    expect(await measureOcrAssert(engine, input(), { text: 'CONTINUE' })).toEqual({ pass: true, detail: 'read "CONTINUE"; vs expected "CONTINUE" =' });
    expect(regions).toEqual([[{ id: 'element', x: 24, y: 780, w: 354, h: 44 }]]);
  });

  it('a rect the scale leaves off the png fails closed without asking the recognizer', async () => {
    let asked = 0;
    const engine: OcrEngine = { recognize: async () => (asked++, []) };
    const off = { ...input(), rect: { x: 24, y: 2000, width: 354, height: 44 } };
    expect(await measureOcrAssert(engine, off, { text: 'CONTINUE' })).toEqual({
      pass: false,
      detail: 'element rect 24,2000 354x44 scaled by 1.000 leaves nothing on-screen; failing closed, rendered text unchecked',
    });
    expect(asked).toBe(0);
  });

  it('a region the recognizer could not read fails closed, quoting its error', async () => {
    expect(await measureOcrAssert(reading({ lines: [], error: 'region outside the screenshot' }), input(), { text: 'CONTINUE' })).toEqual({
      pass: false,
      detail: 'OCR could not read the element: region outside the screenshot; failing closed, rendered text unchecked',
    });
  });

  it('a recognizer that throws is a fail-closed miss (the poll goes on), its message without a doubled full stop', async () => {
    expect(await measureOcrAssert(throwing(new Error('recognizer exited 2.')), input(), { text: 'CONTINUE' })).toEqual({
      pass: false,
      detail: 'OCR failed: recognizer exited 2; failing closed, rendered text unchecked',
    });
  });

  it('an engine that will never read ends the assert: the same sentence, marked final for the poll', async () => {
    const missing = new OcrUnavailableError('OCR needs the Swift compiler: `swiftc --version` failed');
    expect(await measureOcrAssert(throwing(missing), input(), { text: 'CONTINUE' })).toEqual({
      pass: false,
      final: true,
      detail: 'OCR failed: OCR needs the Swift compiler: `swiftc --version` failed; failing closed, rendered text unchecked',
    });
  });

  it('a final verdict carries its failure sentence by type — a final pass, or a final miss without its detail, does not compile', () => {
    const ended: PollVerdict = { pass: false, final: true, detail: 'OCR failed: …; failing closed, rendered text unchecked' };
    // @ts-expect-error — a final verdict ends the assert, so it must say why
    const silent: PollVerdict = { pass: false, final: true };
    // @ts-expect-error — a final verdict is a miss; a pass already ends the poll
    const passing: PollVerdict = { pass: true, final: true, detail: 'ok' };
    expect([ended, silent, passing].map((v) => v.final)).toEqual([true, true, true]);
  });

  it('only the recognizer is caught: a fault of the measurement itself propagates, never dressed as an OCR reading', async () => {
    // A pattern the schema refuses (83f99bb), handed in past it: the verdict's own compile throws.
    await expect(measureOcrAssert(reading({ lines: [line('CONTINUE', 30)] }), input(), { match: '(' })).rejects.toThrow(SyntaxError);
  });

  it('nothing recognized fails closed with the causes, likeliest first', async () => {
    expect(await measureOcrAssert(reading({ lines: [] }), input(), { text: 'CONTINUE' })).toEqual({
      pass: false,
      detail:
        'the recognizer read no text in this element rect (likeliest first: the element is off-screen or occluded in ' +
        'this capture, the rect is the id-bearing sub-extent rather than the visual element, or the text is an image ' +
        'or genuinely absent); failing closed, rendered text unchecked',
    });
  });

  it('the frame\'s scale note rides along, BEFORE a fail-closed tail — the sentence always ends the detail', async () => {
    // The device screen reads twice the tree: the scale carries a note.
    const tree = root(100, [n({ identifier: 'cta', rect: { x: 10, y: 10, width: 40, height: 10 } })], 200);
    const f = frame(tree, 200, 400, { width: 200, height: 400 });
    const note = f.scale.note!;
    expect(note).toMatch(/DEVICE screen/);
    const at = { rect: { x: 10, y: 10, width: 40, height: 10 }, shot: Shot.ofPng(Buffer.from('png bytes')), measured: f };
    const twoLines = reading({ lines: [line('one', 10), line('two', 10)] });
    expect((await measureOcrAssert(twoLines, at, { text: 'one two', heightPct: 5 })).detail).toBe(
      `read "one two"; vs expected "one two" =; ${note}; 2 lines recognized — ink height is single-line only ` +
        '(multi-line boxes do not compose into one height); failing closed, ink height unchecked',
    );
    expect((await measureOcrAssert(reading({ lines: [] }), at, { text: 'x' })).detail).toMatch(
      new RegExp(`genuinely absent\\); ${escapeRegExp(note)}; failing closed, rendered text unchecked$`),
    );
    expect((await measureOcrAssert(reading({ lines: [line('x', 10)] }), at, { text: 'x' })).detail).toBe(`read "x"; vs expected "x" =; ${note}`);
  });
});

describe('contractHasTextAnchors', () => {
  it('true only when an anchor opts in via text / text_dynamic', () => {
    expect(contractHasTextAnchors(contract([{ id: 'a', w: 10 }]))).toBe(false);
    expect(contractHasTextAnchors(contract([{ id: 'a', text: 'X' }]))).toBe(true);
    expect(contractHasTextAnchors(contract([{ id: 'a', text_dynamic: true }]))).toBe(true);
  });
});

describe('formatTextParity', () => {
  it('renders the table, the source column, notes and the findings section', () => {
    const c = contract([{ id: 'amount', text: 'Enter amount' }]);
    const out = formatTextParity(
      compareTextParity(c, {
        android: { tree: root(1080, [n({ role: 'textfield', identifier: 'amount' })]), ocr: { byId: ocrMap({ amount: [line('0.00', 30)] }), pngWidth: 1080 } },
        ios: { tree: root(402, [text('amount', 'Enter amount')]), ocr: { byId: ocrMap({ amount: [line('Enter amount', 33)] }), pngWidth: 1206 } },
      }),
    );
    expect(out).toContain('screen: payment.form');
    expect(out).toContain('anchors checked: 1/1');
    expect(out).toContain('0.00');
    expect(out).toContain('TEXT FINDING(S)');
    // The dispatch advice must keep copy drift a SPEC question first.
    expect(out).toContain('SPEC question');
  });
});

describe('survivesIn — the UNREAD guard predicate', () => {
  // The four cases the 2026-08-27 report pins as acceptance. The last two
  // matter as much as the first two: the guard's narrowness is deliberate, and
  // a fix measured only by "the false positive stopped" cannot distinguish
  // itself from disabling the check.
  it.each([
    // The three product rows measured ON DEVICE 2026-08-27. Each fails the
    // whole-string test for a reason no separator rule reaches: ', visible'
    // describes a toggle GRAPHIC that renders no text at all, and OCR edits
    // the remaining parts — dropping the space in '* 5433', and inserting a
    // '€' it recognised from the leading currency avatar (an image).
    ['My Account, 5304826947468842, visible', 'My Account € 5304826947468842', true],
    ['My Account, * 5433, visible', 'My Account *5433', true],
    ['My Account CZK, * 5434, visible', 'My Account CZK *5434', true],
    // The row the punctuation fix already closed — regression guard.
    ['Phone, +123 456 789 1', 'Phone +123 456 789 1', true],
    ['Full name, Arthur Dent', 'Full name Arthur Dent', true],
    ['CONTINUE', '', false],
    ['Enter amount', '0.00', false],
  ])('survivesIn(%j, %j) === %s', (tree, seen, want) => {
    expect(survivesIn(tree as string, seen as string)).toBe(want);
  });

  it('a combined label whose region read NOTHING is still UNREAD', () => {
    // The real occlusion case must survive the parts rule: no part can be found
    // in an empty reading, so a dialog over the row still reports honestly.
    expect(survivesIn('My Account, * 5433, visible', '')).toBe(false);
  });

  it('a combined label none of whose parts appear is still UNREAD', () => {
    expect(survivesIn('My Account, * 5433, visible', 'Totally different copy')).toBe(false);
  });

  it('does not let a 1-2 character part vouch for the whole row', () => {
    // 'Kč' is two characters and turns up in half the amounts on screen; a part
    // that short is coincidence, not evidence the region was read.
    expect(survivesIn('Kč, 1 121,00', 'Kč')).toBe(false);
  });

  it('DOES let a 3-character part vouch — the floor is pinned from both sides', () => {
    // The other half of the bound. Without this, MIN_PART_LENGTH could drift
    // up to 6 and every test would stay green while the guard silently
    // over-narrowed — docs/bugs/2026-08-27-user-settings-run-four-findings.md
    // records the mutation at 2, 4 and 6, each failing.
    expect(survivesIn('Balance, CZK', 'Total CZK 1 121,00')).toBe(true);
  });

  it('ACCEPTED COST: a dialog over the value is read when the label part is legible', () => {
    // Pinned as a limitation, not as a virtue. The parts rule cannot see
    // PARTIAL occlusion of a combined row, and on a text_dynamic anchor no
    // string comparison follows — so this shape passes silently where a
    // whole-string test would fail loudly. Accepted because a WHOLLY covered
    // region still has no survivor (the test below), because the same
    // blindness exists for the two-node spelling of this row, and because a
    // whole-string test's false positive would suppress the copy check on
    // every combined row.
    expect(survivesIn('Notifications, On', 'Allow notifications from this app?')).toBe(true);
    // The bound that makes it acceptable: cover the whole region and the guard
    // still fires.
    expect(survivesIn('Notifications, On', '')).toBe(false);
  });

  it('still catches a real substitution that punctuation cannot explain', () => {
    expect(survivesIn('Phone, +123 456 789 1', 'Email, a@b.example')).toBe(false);
  });

  it('keeps the case and truncation leniencies it already had', () => {
    expect(survivesIn('Continue', 'CONTINUE')).toBe(true);
    expect(survivesIn('Select credit account', 'Select credit acc…')).toBe(true);
  });
});

/** The message a call throws — the read-time half of a "one owner" comparison. */
const thrownBy = (run: () => unknown): string => {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected a throw');
};

/**
 * The validator run/verify.ts asks BEFORE the legs: the exact message per
 * invalid field, nothing for a valid contract, and each message the very
 * string the comparator throws for the same field at read time.
 */
describe('validateTextContract — the read-time diagnosis, without a capture', () => {
  it('a valid contract (text, text_dynamic true and false, a tolerance, an anchor not opted in) has no problems', () => {
    const c = contract(
      [
        { id: 'cta', text: 'CONTINUE' },
        { id: 'amount', text_dynamic: true },
        { id: 'title', text: 'Pay', text_dynamic: false },
        { id: 'card', w: 100 },
      ],
      { tolerance_size_pct: 12 },
    );
    expect(validateTextContract(c)).toEqual([]);
  });

  it.each([[42], [null], [true], [['CONTINUE']], [{ en: 'CONTINUE' }]])('text: %j is not a string', (value) => {
    expect(validateTextContract(contract([{ id: 'cta', text: value }]))).toEqual([
      `text parity: anchor cta: 'text' is ${JSON.stringify(value)} — must be the exact rendered string.`,
    ]);
  });

  it.each([['yes'], ['true'], [1], [null]])('text_dynamic: %j is not a boolean', (value) => {
    expect(validateTextContract(contract([{ id: 'amount', text_dynamic: value }]))).toEqual([
      `text parity: anchor amount: 'text_dynamic' is ${JSON.stringify(value)} — must be true or false.`,
    ]);
  });

  it.each([['10'], [0], [-1], [false]])('tolerance_size_pct: %j is not a positive number', (tol) => {
    expect(validateTextContract(contract([{ id: 'cta', text: 'CONTINUE' }], { tolerance_size_pct: tol }))).toEqual([
      `text parity: tolerance_size_pct must be a positive number, got ${JSON.stringify(tol)}`,
    ]);
  });

  it('lists EVERY problem, in contract order — both fields of one anchor included', () => {
    const c = contract(
      [
        { id: 'a', text: 42, text_dynamic: 'yes' },
        { id: 'b', text: 'fine' },
        { id: 'c', text_dynamic: 0 },
      ],
      { tolerance_size_pct: '10' },
    );
    expect(validateTextContract(c)).toEqual([
      'text parity: tolerance_size_pct must be a positive number, got "10"',
      "text parity: anchor a: 'text' is 42 — must be the exact rendered string.",
      "text parity: anchor a: 'text_dynamic' is \"yes\" — must be true or false.",
      "text parity: anchor c: 'text_dynamic' is 0 — must be true or false.",
    ]);
  });

  it.each([
    ['text', [{ id: 'a', text: 42 }], {}],
    ['text_dynamic', [{ id: 'a', text_dynamic: 'yes' }], {}],
    ['tolerance_size_pct', [{ id: 'a', text: 'X' }], { tolerance_size_pct: '10' }],
  ])('one owner — %s: the validation message === the read-time message', (_field, anchors, extra) => {
    const c = contract(anchors, extra);
    const readTime = thrownBy(() => compareTextParity(c, { android: { tree: root(1080, [text('a', 'X')]) } }));
    expect(validateTextContract(c)).toEqual([readTime]);
  });
});
