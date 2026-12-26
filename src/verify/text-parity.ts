import type { Platform, Rect, UiNode } from '../adapters/types.js';
import { collectRects, rectText } from '../ui-tree/geometry.js';
import { errorMessage } from '../util/error-message.js';
import { pngRegion, type MeasuredFrame, type TreeFrame } from './capture.js';
import { printedText } from '../ui-tree/masked-value.js';
import { findBySpec } from '../ui-tree/selectors.js';
import { problemsThrownBy, positiveTolerance, type LayoutAnchor, type LayoutContract } from './layout-contract.js';
import type { Contributed } from './contribution.js';
import {
  ocrEngineFor,
  OcrUnavailableError,
  type OcrEngine,
  type OcrEngineChoice,
  type OcrLine,
  type OcrRegion,
  type OcrRegionResult,
} from './ocr.js';
import { failClosed } from './fail-closed.js';
import { namePairs, ocrFold, readingDifference, readingMatch, type RecognizerDifference } from './ocr-fold.js';
import type { PixelMeasureInput, PollVerdict } from './poll-verdict.js';
import { nothingCompared } from './parity-scope.js';
import { headerWithRule, row as tableRow, type Column } from './table.js';

/**
 * OCR is what the screen shows; the tree is what accessibility says, on iOS an authored summary of a card or button. A
 * row never compares one with the other.
 */

export const DEFAULT_SIZE_TOLERANCE_PCT = 10.0;

export type TextComparison = 'android-vs-ios' | 'android-vs-contract' | 'ios-vs-contract';
export type TextField = 'text' | 'size';
export type TextSource = 'ocr' | 'tree';

export interface TextFinding {
  anchor: string;
  field: TextField;
  comparison: TextComparison;
  delta?: number;
  detail: string;
}

export interface TextMeasurement {
  tree: string;
  ocr?: string;
  /** % of the png's width, single-line anchors only. */
  inkPct?: number;
}

export interface TextRow {
  id: string;
  source: TextSource;
  android?: TextMeasurement;
  ios?: TextMeasurement;
  contract?: string;
  /** Relative difference in %. */
  sizeDelta?: number;
  dynamic: boolean;
  verdict: 'OK' | 'FAIL' | 'MISSING' | 'OCCLUDED' | '—';
  absent?: Partial<Record<Platform, string>>;
}

export interface TextParityResult {
  screen: string;
  sizeTolerancePct: number;
  platforms: Platform[];
  anchorCount: number;
  checkedCount: number;
  rows: TextRow[];
  findings: TextFinding[];
  missing: { id: string; absent: Partial<Record<Platform, string>> }[];
  occluded: { id: string; covered: Partial<Record<Platform, string>> }[];
  notes: string[];
  pass: boolean;
}

export interface TextOcr {
  byId: Map<string, OcrRegionResult>;
  pngWidth: number;
}

export interface TextCapture {
  tree: UiNode;
  ocr?: TextOcr;
}

/** Case is kept: a case difference is a finding. */
export const normalizeText = (raw: string): string => raw.replace(/[\s  ]+/g, ' ').trim();

/** Every node with the id, not the first: SwiftUI gives one identifier to every leaf. */
export function renderedTextFromTree(tree: UiNode, id: string): string[] {
  const matches = findBySpec(tree, { id });
  // Only the outermost matches: a nested one would be collected twice.
  const inner = new Set<UiNode>();
  const markDescendants = (n: UiNode): void => {
    for (const child of n.children) {
      inner.add(child);
      markDescendants(child);
    }
  };
  for (const m of matches) markDescendants(m);

  const out: string[] = [];
  const walk = (n: UiNode): void => {
    if (n.role === 'text' && n.label !== null) out.push(n.label);
    // A field's label is never read: on Android it mirrors the value.
    else if (n.role === 'textfield' && n.value !== null) out.push(printedText(n, n.value));
    n.children.forEach(walk);
  };
  for (const node of matches) if (!inner.has(node)) walk(node);
  return out;
}

/** For the unread guard only, never for drift or a reported string. */
const looseForm = (s: string): string =>
  // Android's tree holds the text before textAllCaps, and the comma that joins a combined label is never drawn.
  ocrFold(s).toLowerCase().replace(/[,;:]+/g, ' ').replace(/\s+/g, ' ').trim();

function survivesWhole(treeString: string, got: string): boolean {
  const want = looseForm(treeString);
  if (want === '') return false;
  if (got.includes(want)) return true;
  const head = got.replace(/[…\.]+$/, '').trim();
  return head.length >= 3 && want.startsWith(head);
}

/** How iOS joins a combined label's parts. The space keeps 1,121.00 whole. */
const COMBINED_SEPARATOR = ', ';

/** The same floor as the ellipsis prefix in `survivesWhole`. */
const MIN_PART_LENGTH = 3;

export function survivesIn(treeString: string, seen: string): boolean {
  const got = looseForm(seen);
  if (survivesWhole(treeString, got)) return true;
  // One surviving part means the region was read, not that the copy is right: a part such as a switch's state is never
  // drawn.
  const parts = treeString.split(COMBINED_SEPARATOR);
  if (parts.length < 2) return false;
  return parts.some(
    (part) => looseForm(part).length >= MIN_PART_LENGTH && survivesWhole(part, got),
  );
}

function hasAccessibleName(tree: UiNode, id: string): boolean {
  let found = false;
  const walk = (n: UiNode): void => {
    if (n.label !== null || n.value !== null) found = true;
    else n.children.forEach(walk);
  };
  for (const node of findBySpec(tree, { id })) walk(node);
  return found;
}

/**
 * No edge inset, which would clip glyphs. Throws on a failed scale: an empty list would read as a contract without text
 * anchors.
 */
export function ocrRegionsFor(
  contract: LayoutContract,
  frame: MeasuredFrame,
): { regions: OcrRegion[]; note?: string } {
  const { tree, image, scale: scaled } = frame;
  if (scaled.error !== undefined) throw new Error(`text parity: ${scaled.error}; failing closed`);
  const rects = collectRects(tree);
  const regions: OcrRegion[] = [];
  for (const anchor of contract.anchors) {
    if (!wantsTextCheck(anchor)) continue;
    const rect = rects.get(anchor.id);
    if (rect === undefined) continue;
    const region = regionForRect(anchor.id, rect, scaled.scale, image);
    if (region !== undefined) regions.push(region);
  }
  return { regions, note: scaled.note };
}

function ocrRegionForRect(
  id: string,
  rect: Rect,
  frame: MeasuredFrame,
): { region: OcrRegion; note?: string; error?: undefined } | { region?: undefined; note?: undefined; error: string } {
  const { image, scale: scaled } = frame;
  if (scaled.error !== undefined) return { error: scaled.error };
  const region = regionForRect(id, rect, scaled.scale, image);
  return region === undefined
    ? { error: `element rect ${rectText(rect)} scaled by ${scaled.scale.toFixed(3)} leaves nothing on-screen` }
    : { region, note: scaled.note };
}

function regionForRect(
  id: string,
  rect: Rect,
  scale: number,
  png: { width: number; height: number },
): OcrRegion | undefined {
  const r = pngRegion(rect, scale, png);
  return r === undefined ? undefined : { id, x: r.x0, y: r.y0, w: r.x1 - r.x0, h: r.y1 - r.y0 };
}

export interface TextMeasurementRun {
  runNotes: string[];
  measure: (platform: Platform, frame: TreeFrame) => Promise<Contributed<TextCapture>>;
}

export function textMeasurement(contract: LayoutContract, choice: OcrEngineChoice = ocrEngineFor()): TextMeasurementRun {
  const runNotes =
    choice.unavailable === undefined
      ? []
      : [
          `(OCR unavailable — ${choice.unavailable}. Compared from the accessibility tree only, which on iOS ` +
            'reads authored a11y labels rather than rendered copy.)',
        ];
  return { runNotes, measure: (platform, frame) => measureTextLeg(contract, platform, frame, choice.engine) };
}

const ocrFailedNote = (platform: Platform, reason: string): string =>
  `(${platform}: OCR failed — ${reason} — that platform compared from the tree.)`;

/** An OCR failure is a note, never a throw: the table then stands on the tree. */
async function measureTextLeg(
  contract: LayoutContract,
  platform: Platform,
  { shot, measured: frame }: TreeFrame,
  engine: OcrEngine | undefined,
): Promise<Contributed<TextCapture>> {
  const treeOnly: Contributed<TextCapture> = { value: { tree: frame.tree }, notes: [] };
  if (engine === undefined) return treeOnly;
  if (frame.error !== undefined) return { ...treeOnly, notes: [ocrFailedNote(platform, frame.error)] };
  try {
    const { regions, note } = ocrRegionsFor(contract, frame);
    if (regions.length === 0) return treeOnly;
    const results = await engine.recognize(await shot.png(), regions);
    return {
      value: { tree: frame.tree, ocr: { byId: new Map(results.map((r) => [r.id, r])), pngWidth: frame.image.width } },
      notes: note === undefined ? [] : [`(${platform}: ${note})`],
    };
  } catch (e) {
    return { ...treeOnly, notes: [ocrFailedNote(platform, errorMessage(e))] };
  }
}

function wantsTextCheck(anchor: LayoutAnchor): boolean {
  return anchor.text !== undefined || anchor.text_dynamic !== undefined;
}

export function contractHasTextAnchors(contract: LayoutContract): boolean {
  return contract.anchors.some(wantsTextCheck);
}

function expectedTextOf(anchor: LayoutAnchor): string | undefined {
  const raw = anchor.text;
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new Error(
      `text parity: anchor ${anchor.id}: 'text' is ${JSON.stringify(raw)} — must be the exact rendered string.`,
    );
  }
  return normalizeText(raw);
}

function isDynamic(anchor: LayoutAnchor): boolean {
  const raw = anchor.text_dynamic;
  if (raw === undefined) return false;
  if (typeof raw !== 'boolean') {
    throw new Error(
      `text parity: anchor ${anchor.id}: 'text_dynamic' is ${JSON.stringify(raw)} — must be true or false.`,
    );
  }
  return raw;
}

function sizeTolerancePctOf(contract: LayoutContract): number {
  return positiveTolerance(contract.tolerance_size_pct ?? DEFAULT_SIZE_TOLERANCE_PCT, 'text parity: tolerance_size_pct');
}

export function validateTextContract(contract: LayoutContract): string[] {
  return problemsThrownBy('text parity: ', [
    () => void sizeTolerancePctOf(contract),
    ...contract.anchors
      .filter(wantsTextCheck)
      .flatMap((anchor) => [() => void expectedTextOf(anchor), () => void isDynamic(anchor)]),
  ]);
}

function inkPctOf(lines: OcrLine[], pngWidth: number): number | undefined {
  if (lines.length !== 1 || pngWidth <= 0) return undefined;
  return (lines[0].h / pngWidth) * 100;
}

function measure(
  anchor: LayoutAnchor,
  platform: Platform,
  capture: TextCapture,
): { measurement?: TextMeasurement; absent?: string; note?: string; occluded?: string } {
  const id = anchor.id;
  if (findBySpec(capture.tree, { id }).length === 0) return { absent: 'no id in tree' };

  const treeStrings = renderedTextFromTree(capture.tree, id);
  const measurement: TextMeasurement = { tree: normalizeText(treeStrings.join(' ')) };

  const ocr = capture.ocr;
  const ocrResult = ocr?.byId.get(id);
  if (ocr !== undefined && ocrResult !== undefined && ocrResult.error === undefined) {
    const lines = ocrResult.lines;
    measurement.ocr = normalizeText(lines.map((l) => l.text).join(' '));
    measurement.inkPct = inkPctOf(lines, ocr.pngWidth);
  }

  // The tree gives the layout rect, the screenshot whatever is drawn over it. Only the loss of every string counts: OCR
  // merges and reorders lines.
  if (measurement.ocr !== undefined && treeStrings.length > 0) {
    const seen = measurement.ocr;
    const substantial = treeStrings.map(normalizeText).filter((s) => s.length >= 2);
    if (substantial.length > 0 && !substantial.some((s) => survivesIn(s, seen))) {
      return {
        measurement,
        occluded:
          `the tree renders ${JSON.stringify(substantial.join(' '))} but the screenshot region reads ` +
          `${JSON.stringify(seen === '' ? '(nothing)' : seen)} — UNREAD, cause not determined. Either ` +
          'something is drawn over the layout rect (a keyboard, sheet or dialog — the usual case), or ' +
          'the text is rendered at a contrast the recognizer cannot resolve, which would be a real ' +
          'defect. LOOK AT THE SCREENSHOT before dismissing this row',
      };
    }
  }

  // An authored name that differs from the rendered copy is a design choice and is not reported.
  const note =
    measurement.ocr !== undefined && measurement.ocr !== '' && !hasAccessibleName(capture.tree, id)
      ? `${id} [${platform}]: renders ${JSON.stringify(measurement.ocr)} but carries no label, value or text ` +
        `node — the copy is invisible to assistive technology.`
      : undefined;

  return { measurement, note };
}

export function compareTextParity(
  contract: LayoutContract,
  captures: Partial<Record<Platform, TextCapture>>,
): TextParityResult {
  const platforms = (['android', 'ios'] as const).filter((p) => captures[p] !== undefined);
  if (platforms.length === 0) throw new Error('text parity: no platform capture provided');

  const sizeTolerancePct = sizeTolerancePctOf(contract);

  const rows: TextRow[] = [];
  const findings: TextFinding[] = [];
  const missing: { id: string; absent: Partial<Record<Platform, string>> }[] = [];
  const occluded: { id: string; covered: Partial<Record<Platform, string>> }[] = [];
  const notes: string[] = [];
  let checkedCount = 0;

  for (const anchor of contract.anchors) {
    if (!wantsTextCheck(anchor)) continue;
    checkedCount++;
    const id = anchor.id;
    const expected = expectedTextOf(anchor);
    const dynamic = isDynamic(anchor);

    const measured: Partial<Record<Platform, TextMeasurement>> = {};
    const absent: Partial<Record<Platform, string>> = {};
    const covered: Partial<Record<Platform, string>> = {};
    for (const p of platforms) {
      const got = measure(anchor, p, captures[p] as TextCapture);
      if (got.note !== undefined) notes.push(got.note);
      if (got.occluded !== undefined) covered[p] = got.occluded;
      if (got.measurement === undefined) absent[p] = got.absent as string;
      else measured[p] = got.measurement;
    }

    const anyAbsent = Object.keys(absent).length > 0;
    if (anyAbsent) missing.push({ id, absent });
    if (Object.keys(measured).length === 0) {
      rows.push({ id, source: 'tree', verdict: 'MISSING', absent, dynamic, contract: expected });
      continue;
    }

    const present = platforms.filter((p) => measured[p] !== undefined);
    const source: TextSource = present.every((p) => measured[p]?.ocr !== undefined) ? 'ocr' : 'tree';
    if (source === 'tree' && present.some((p) => measured[p]?.ocr !== undefined)) {
      notes.push(
        `${id}: OCR ran on only some platforms — compared from the tree instead, which reads ` +
          `authored accessibility labels rather than rendered copy on iOS. Treat this row as weaker evidence.`,
      );
    }
    const seen = (p: Platform): string | undefined => {
      const m = measured[p];
      if (m === undefined) return undefined;
      return source === 'ocr' ? m.ocr : m.tree;
    };

    // No string read is not the empty string: compared, it would report a false drift.
    for (const p of present) {
      // The reason `measure` gave is the more specific one.
      if (covered[p] !== undefined || seen(p) !== '') continue;
      covered[p] =
        source === 'tree'
          ? 'the accessibility tree exposes no rendered copy for this anchor (on iOS a button or card ' +
            'collapses into one authored a11y label) — the tree cannot answer what it renders; run with OCR'
          : 'the recognizer read nothing in this rect and the tree offers no copy either — nothing to compare';
    }

    if (Object.keys(covered).length > 0) {
      occluded.push({ id, covered });
      rows.push({
        id,
        source,
        android: measured.android,
        ios: measured.ios,
        contract: expected,
        dynamic,
        verdict: 'OCCLUDED',
        absent: anyAbsent ? absent : undefined,
      });
      continue;
    }

    const before = findings.length;

    if (!dynamic) {
      const a = seen('android');
      const i = seen('ios');
      // The tree carries the app's characters exactly, so only OCR readings are forgiven.
      const recognizerDifference = (copy: string, read: string): RecognizerDifference | undefined =>
        source === 'ocr' ? readingDifference(copy, read) : undefined;
      if (a !== undefined && i !== undefined && a !== i) {
        // Neither reading is the copy, so either may stand for it.
        const iosAsCopy = (): RecognizerDifference | undefined => {
          const d = recognizerDifference(i, a);
          return d && { ...d, pairs: d.pairs.map(([ios, android]) => [android, ios] as const) };
        };
        const between = recognizerDifference(a, i) ?? iosAsCopy();
        if (between !== undefined) {
          notes.push(
            `${id}: android ${JSON.stringify(a)} vs ios ${JSON.stringify(i)} differ only in ${namePairs(between.pairs)} (${between.reason}) — not drift.`,
          );
        } else {
          findings.push({
            anchor: id,
            field: 'text',
            comparison: 'android-vs-ios',
            detail: `android ${JSON.stringify(a)}, ios ${JSON.stringify(i)} (from ${source})`,
          });
        }
      }
      if (expected !== undefined) {
        for (const p of present) {
          const got = seen(p) as string;
          if (got === expected) continue;
          const difference = recognizerDifference(expected, got);
          if (difference !== undefined) {
            notes.push(
              `${id}: ${p} read ${JSON.stringify(got)} for contract ${JSON.stringify(expected)} — differs only in ${namePairs(difference.pairs)} (${difference.reason}); not drift.`,
            );
            continue;
          }
          findings.push({
            anchor: id,
            field: 'text',
            comparison: p === 'android' ? 'android-vs-contract' : 'ios-vs-contract',
            detail: `${p} ${JSON.stringify(got)}, contract ${JSON.stringify(expected)} (from ${source})`,
          });
        }
      }
    }

    // Only for equal strings: different glyphs have different ink extents.
    let sizeDelta: number | undefined;
    const aInk = measured.android?.inkPct;
    const iInk = measured.ios?.inkPct;
    const sameString = !dynamic && seen('android') !== undefined && seen('android') === seen('ios');
    if (aInk !== undefined && iInk !== undefined && sameString) {
      // Two boxes rounded to 0 px: 0 / 0 is NaN, which no tolerance fails.
      const larger = Math.max(aInk, iInk);
      sizeDelta = larger === 0 ? 0 : (Math.abs(aInk - iInk) / larger) * 100;
      if (sizeDelta > sizeTolerancePct) {
        findings.push({
          anchor: id,
          field: 'size',
          comparison: 'android-vs-ios',
          delta: sizeDelta,
          detail: `android ${aInk.toFixed(2)}% of width, ios ${iInk.toFixed(2)}% — ${sizeDelta.toFixed(2)}% apart`,
        });
      }
    }

    const comparable =
      (!dynamic && (expected !== undefined || present.length === 2)) || sizeDelta !== undefined;
    if (!comparable) {
      notes.push(
        `${id}: nothing to compare on this run` +
          (dynamic ? ' (text_dynamic: literal comparison is skipped by design).' : ' (no contract text and only one platform).'),
      );
    }

    rows.push({
      id,
      source,
      android: measured.android,
      ios: measured.ios,
      contract: expected,
      sizeDelta,
      dynamic,
      verdict: findings.length > before ? 'FAIL' : comparable ? 'OK' : '—',
      absent: anyAbsent ? absent : undefined,
    });
  }

  return {
    screen: contract.screen ?? '(unnamed)',
    sizeTolerancePct,
    platforms: [...platforms],
    anchorCount: contract.anchors.length,
    checkedCount,
    rows,
    findings,
    missing,
    occluded,
    notes,
    pass: findings.length === 0 && missing.length === 0 && occluded.length === 0,
  };
}

export const textAnchorsCompared = (r: TextParityResult): number =>
  r.rows.filter((row) => row.verdict === 'OK' || row.verdict === 'FAIL').length;

export function textParityVerdict(r: TextParityResult): string {
  if (r.pass) {
    const compared = textAnchorsCompared(r);
    if (compared === 0) return `text parity: ${nothingCompared(r.anchorCount)}`;
    const uncompared = r.checkedCount - compared;
    return (
      `text parity: MATCHES (size tolerance ${r.sizeTolerancePct.toFixed(2)}%) on ${compared} of ${r.anchorCount} anchor(s) — ` +
      `${r.anchorCount - r.checkedCount} not opted in${uncompared > 0 ? `, ${uncompared} not compared` : ''}.`
    );
  }
  const bits: string[] = [];
  const text = r.findings.filter((f) => f.field === 'text').length;
  const size = r.findings.filter((f) => f.field === 'size').length;
  if (text > 0) bits.push(`${text} COPY DRIFT(S)`);
  if (size > 0) bits.push(`${size} TYPE SIZE DELTA(S) OVER ${r.sizeTolerancePct.toFixed(2)}%`);
  if (r.missing.length > 0) bits.push(`${r.missing.length} MISSING anchor(s)`);
  if (r.occluded.length > 0) bits.push(`${r.occluded.length} OCCLUDED anchor(s)`);
  return `text parity: ${bits.join(' + ')}`;
}

const clip = (s: string | undefined, width: number): string =>
  s === undefined ? '—' : s === '' ? '(none)' : s.length <= width ? s : `${s.slice(0, width - 1)}…`;

export function formatTextParity(r: TextParityResult): string {
  const lines: string[] = [];
  lines.push(
    `screen: ${r.screen}   size tolerance: ${r.sizeTolerancePct.toFixed(2)}% relative ink height   ` +
      `anchors checked: ${r.checkedCount}/${r.anchorCount}`,
  );
  lines.push(
    '  source "ocr" = what the screen renders; "tree" = what accessibility exposes, which on iOS is an',
    '  authored summary, not the visible copy. Ink height is compared only where both strings match.',
  );
  lines.push('');

  const W = 24;
  const columns: Column[] = [
    { title: 'anchor', width: 32, align: 'left' },
    { title: 'src', width: 5, align: 'left' },
    ...r.platforms.map((p) => ({ title: p, width: W, align: 'left' as const })),
    { title: 'contract', width: W, align: 'left' },
    { title: 'Δsize', width: 7 },
  ];
  lines.push(...headerWithRule(columns, '  verdict'));
  for (const row of r.rows) {
    if (row.verdict === 'MISSING') {
      const where = Object.entries(row.absent ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([p, reason]) => `${p} (${reason})`)
        .join(' + ');
      lines.push(`${row.id.padEnd(32)} MISSING on ${where}`);
      continue;
    }
    const shown = (p: Platform): string => {
      const m = row[p];
      if (m === undefined) return '—';
      return clip(row.source === 'ocr' ? m.ocr : m.tree, W);
    };
    lines.push(
      tableRow(
        columns,
        [
          row.id,
          row.source,
          ...r.platforms.map(shown),
          row.dynamic ? '(dynamic)' : clip(row.contract, W),
          row.sizeDelta === undefined ? '—' : `${row.sizeDelta.toFixed(2)}%`,
        ],
        `  ${row.verdict}`,
      ),
    );
  }
  lines.push('');

  for (const note of r.notes) lines.push(`  note: ${note}`);
  if (r.notes.length > 0) lines.push('');

  if (r.missing.length > 0) {
    lines.push('MISSING ANCHORS — these are not text findings yet; resolve them first:');
    for (const m of r.missing) {
      for (const [p, reason] of Object.entries(m.absent).sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(`  ${m.id}: ${p} — ${reason}`);
      }
    }
    lines.push('');
  }

  if (r.occluded.length > 0) {
    lines.push('UNREAD ANCHORS — the tree has copy the screenshot does not show; NOT compared as drift:');
    for (const o of r.occluded) {
      for (const [p, reason] of Object.entries(o.covered).sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(`  ${o.id}: ${p} — ${reason}`);
      }
    }
    lines.push(
      '  Usually an overlay: a focused field raises the IME over the bottom of the screen and the',
      '  tree still reports the covered element at its layout rect — dismiss it and re-run.',
      '  But the SAME signal means text rendered at unreadable contrast, which is a finding, not',
      '  substrate. Open the returned screenshot and decide which one you are looking at before',
      '  re-running; a row cleared by a re-run was an overlay, a row that persists was not.',
      '',
    );
  }

  if (r.findings.length > 0) {
    lines.push(`${r.findings.length} TEXT FINDING(S) — each is a code-fix finding carrying its numbers:`);
    for (const f of r.findings) {
      lines.push(`  ${f.anchor} ${f.field}: ${f.comparison} — ${f.detail}`);
    }
    lines.push(
      '',
      'Copy drift is a SPEC question before it is a code question: check which side matches the',
      'Figma frame and the feature spec before dispatching a fix — the 2026-08-14 amount placeholder',
      "drift ('0.00' vs 'Enter amount') had Figma on iOS's side, and guessing would have fixed the",
      'wrong platform.',
      '',
    );
  }

  lines.push(textParityVerdict(r));
  return lines.join('\n');
}

export interface OcrExpectation {
  text?: string;
  match?: string;
  /** % of the png's width. */
  heightPct?: number;
  /** Relative, in %. */
  tolerancePct?: number;
}

/** Only the OCR work is caught: any other throw is a bug and propagates. */
export async function measureOcrAssert(
  engine: OcrEngine,
  { rect, shot, measured }: PixelMeasureInput,
  expectation: OcrExpectation,
): Promise<PollVerdict & { detail: string }> {
  const { region, note, error } = ocrRegionForRect('element', rect, measured);
  if (region === undefined) return { pass: false, detail: failClosed(error, 'rendered text') };
  let read: OcrRegionResult | undefined;
  try {
    [read] = await engine.recognize(await shot.png(), [region]);
  } catch (e) {
    const detail = failClosed(`OCR failed: ${errorMessage(e)}`, 'rendered text');
    return e instanceof OcrUnavailableError ? { pass: false, final: true, detail } : { pass: false, detail };
  }
  const notes = note === undefined ? [] : [note];
  if (read?.error !== undefined) {
    return { pass: false, detail: failClosed([`OCR could not read the element: ${read.error}`, ...notes].join('; '), 'rendered text') };
  }
  return evaluateOcrAssert(expectation, read?.lines ?? [], measured.image.width, notes);
}

export function evaluateOcrAssert(
  expectation: OcrExpectation,
  lines: OcrLine[],
  pngWidth: number,
  notes: string[] = [],
): { pass: boolean; detail: string } {
  const seen = normalizeText(lines.map((l) => l.text).join(' '));
  if (lines.length === 0) {
    const reason =
      'the recognizer read no text in this element rect (likeliest first: the element is off-screen or ' +
      'occluded in this capture, the rect is the id-bearing sub-extent rather than the visual element, ' +
      'or the text is an image or genuinely absent)';
    return { pass: false, detail: failClosed([reason, ...notes].join('; '), 'rendered text') };
  }
  const parts: string[] = [`read ${JSON.stringify(seen)}`];
  let pass = true;
  if (expectation.text !== undefined) {
    const want = normalizeText(expectation.text);
    const difference = readingDifference(want, seen);
    const ok = seen === want || difference !== undefined;
    if (!ok) pass = false;
    parts.push(
      `vs expected ${JSON.stringify(want)} ${ok ? '=' : '≠'}` +
        (difference !== undefined ? ` (differs only in ${namePairs(difference.pairs)} — ${difference.reason})` : ''),
    );
  }
  if (expectation.match !== undefined) {
    const match = readingMatch(expectation.match, seen);
    const ok = match !== undefined;
    if (!ok) pass = false;
    const folded = match?.folded;
    const note =
      folded === undefined ? ''
      : ` (only with ${folded.of === 'reading' ? "the reading's " : ''}${namePairs(folded.pairs)} folded — ${folded.reason})`;
    parts.push(`vs /${expectation.match}/ ${ok ? 'matches' : 'NO MATCH'}${note}`);
  }
  let heightUnchecked: string | undefined;
  if (expectation.heightPct !== undefined) {
    const tol = expectation.tolerancePct ?? DEFAULT_SIZE_TOLERANCE_PCT;
    const ink = inkPctOf(lines, pngWidth);
    if (ink === undefined) {
      pass = false;
      heightUnchecked = failClosed(
        `${lines.length} lines recognized — ink height is single-line only ` +
          '(multi-line boxes do not compose into one height)',
        'ink height',
      );
    } else {
      const delta = (Math.abs(ink - expectation.heightPct) / Math.max(ink, expectation.heightPct)) * 100;
      const ok = delta <= tol;
      if (!ok) pass = false;
      parts.push(
        `ink height ${ink.toFixed(2)}% of width vs expected ${expectation.heightPct}% → ` +
          `${delta.toFixed(2)}% ${ok ? '≤' : '>'} ${tol}%`,
      );
    }
  }
  parts.push(...notes);
  if (heightUnchecked !== undefined) parts.push(heightUnchecked);
  return { pass, detail: parts.join('; ') };
}
