import type { Platform, Rect, UiNode } from '../adapters/types.js';
import { collectRects } from '../ui-tree/geometry.js';
import { failClosed } from './fail-closed.js';
import { problemsThrownBy, positiveTolerance, type LayoutAnchor, type LayoutContract } from './layout-contract.js';
import type { WindowWidth } from './scale.js';
import { comparedScope, nothingCompared } from './parity-scope.js';
import { headerWithRule, row, type Column } from './table.js';

/**
 * Every delta is a % of the window's width, except aspect, a relative % of a ratio. Absolute y is shown and never
 * judged: it drifts with the device's aspect ratio.
 */

export const DEFAULT_TOLERANCE_PCT = 2.0;

export type RectField = 'x' | 'y' | 'w' | 'h' | 'gap' | 'aspect';
export type RectComparison = 'android-vs-contract' | 'ios-vs-contract' | 'android-vs-ios';

export interface RectFinding {
  /** For a gap, both ids: "prevId -> id". */
  anchor: string;
  field: RectField;
  comparison: RectComparison;
  /** % of window width; for aspect the relative spread in %. */
  delta: number;
  /** Device units for x/w/h, % for gap, ratio for aspect. */
  android?: number;
  ios?: number;
  /** Figma units, % for gap. */
  contract?: number;
}

export type RectEntry =
  | {
      kind: 'field';
      anchor: string;
      field: RectField;
      /** Figma units, % for gap. */
      contract?: number;
      /** Device units, % for gap, ratio for aspect. */
      android?: number;
      ios?: number;
      dAc?: number;
      dIc?: number;
      /** For aspect the spread in %, never negative. */
      dAi?: number;
      aspectOver?: boolean;
      aspectOptOut?: boolean;
    }
  | { kind: 'missing'; anchor: string; absentOn: Platform[] }
  | { kind: 'skipped'; anchor: string };

export interface RectParityResult {
  screen: string;
  tolerancePct: number;
  aspectTolerancePct: number;
  frameWidth: number;
  frameWidthDeclared: boolean;
  platforms: Platform[];
  anchorCount: number;
  widths: { platform: Platform; width: number; note?: string }[];
  entries: RectEntry[];
  missing: { id: string; absentOn: Platform[] }[];
  skipped: string[];
  findings: RectFinding[];
  pass: boolean;
}

export interface RectLeg {
  tree: UiNode;
  window: WindowWidth;
}

const norm = (value: number, width: number): number => (value / width) * 100;

const FIELDS: { field: 'x' | 'y' | 'w' | 'h'; get: (r: Rect) => number }[] = [
  { field: 'x', get: (r) => r.x },
  { field: 'y', get: (r) => r.y },
  { field: 'w', get: (r) => r.width },
  { field: 'h', get: (r) => r.height },
];

interface CompareContext {
  platforms: readonly Platform[];
  widthOf: Partial<Record<Platform, number>>;
  frameWidth: number;
  tolerancePct: number;
  aspectTolerancePct: number;
}

interface Comparison {
  entries: RectEntry[];
  findings: RectFinding[];
}

const findingIfOver = (
  ctx: CompareContext,
  anchor: string,
  field: RectField,
  comparison: RectComparison,
  delta: number | undefined,
  values: { android?: number; ios?: number; contract?: number },
): RectFinding[] =>
  delta !== undefined && Math.abs(delta) > ctx.tolerancePct
    ? [{ anchor, field, comparison, delta, ...values }]
    : [];

function compareFields(
  anchor: LayoutAnchor,
  found: Partial<Record<Platform, Rect>>,
  ctx: CompareContext,
): Comparison {
  const entries: RectEntry[] = [];
  const findings: RectFinding[] = [];
  const a = found.android;
  const i = found.ios;
  for (const { field, get } of FIELDS) {
    const want = anchor[field];
    const aRaw = a === undefined ? undefined : get(a);
    const iRaw = i === undefined ? undefined : get(i);
    const aVal = aRaw === undefined ? undefined : norm(aRaw, ctx.widthOf.android as number);
    const iVal = iRaw === undefined ? undefined : norm(iRaw, ctx.widthOf.ios as number);
    const cVal = want !== undefined && ctx.frameWidth > 0 ? norm(want, ctx.frameWidth) : undefined;
    const dAc = aVal !== undefined && cVal !== undefined ? aVal - cVal : undefined;
    const dIc = iVal !== undefined && cVal !== undefined ? iVal - cVal : undefined;
    const dAi = aVal !== undefined && iVal !== undefined ? aVal - iVal : undefined;
    entries.push({
      kind: 'field',
      anchor: anchor.id,
      field,
      contract: want,
      android: aRaw,
      ios: iRaw,
      dAc,
      dIc,
      dAi,
    });
    if (field === 'y') continue;
    const values = { android: aRaw, ios: iRaw, contract: want };
    findings.push(
      ...findingIfOver(ctx, anchor.id, field, 'android-vs-contract', dAc, values),
      ...findingIfOver(ctx, anchor.id, field, 'ios-vs-contract', dIc, values),
      ...findingIfOver(ctx, anchor.id, field, 'android-vs-ios', dAi, values),
    );
  }
  return { entries, findings };
}

function compareGap(
  anchor: LayoutAnchor,
  found: Partial<Record<Platform, Rect>>,
  prev: { anchor: LayoutAnchor; rects: Partial<Record<Platform, Rect>> },
  ctx: CompareContext,
): Comparison {
  const gaps: Partial<Record<Platform, number>> = {};
  for (const p of ctx.platforms) {
    const cur = found[p] as Rect;
    const before = prev.rects[p] as Rect;
    gaps[p] = norm(cur.y - (before.y + before.height), ctx.widthOf[p] as number);
  }
  let cGap: number | undefined;
  if (
    anchor.y !== undefined &&
    prev.anchor.y !== undefined &&
    prev.anchor.h !== undefined &&
    ctx.frameWidth > 0
  ) {
    cGap = norm(anchor.y - (prev.anchor.y + prev.anchor.h), ctx.frameWidth);
  }
  const dAc = gaps.android !== undefined && cGap !== undefined ? gaps.android - cGap : undefined;
  const dIc = gaps.ios !== undefined && cGap !== undefined ? gaps.ios - cGap : undefined;
  const dAi = gaps.android !== undefined && gaps.ios !== undefined ? gaps.android - gaps.ios : undefined;
  const gapId = `${prev.anchor.id} -> ${anchor.id}`;
  const values = {
    android: gaps.android,
    ios: gaps.ios,
    contract: cGap === undefined ? undefined : Math.round(cGap * 100) / 100,
  };
  return {
    entries: [
      {
        kind: 'field',
        anchor: anchor.id,
        field: 'gap',
        contract: cGap,
        android: gaps.android,
        ios: gaps.ios,
        dAc,
        dIc,
        dAi,
      },
    ],
    findings: [
      ...findingIfOver(ctx, gapId, 'gap', 'android-vs-contract', dAc, values),
      ...findingIfOver(ctx, gapId, 'gap', 'ios-vs-contract', dIc, values),
      ...findingIfOver(ctx, gapId, 'gap', 'android-vs-ios', dAi, values),
    ],
  };
}

/**
 * Compared even when the contract omits w/h: an unpinned height is what it catches. Normalizing by width first would
 * change nothing: (w/W)/(h/W) = w/h.
 */
function compareAspect(anchor: LayoutAnchor, a: Rect, i: Rect, ctx: CompareContext): Comparison {
  const ratioOf = (r: Rect): number | undefined => {
    const v = r.width / r.height;
    return Number.isFinite(v) && v !== 0 ? v : undefined;
  };
  const aAspect = ratioOf(a);
  const iAspect = ratioOf(i);
  if (aAspect === undefined || iAspect === undefined) return { entries: [], findings: [] };
  if (anchor.aspect === false) {
    return {
      entries: [
        { kind: 'field', anchor: anchor.id, field: 'aspect', android: aAspect, ios: iAspect, aspectOptOut: true },
      ],
      findings: [],
    };
  }
  const spread = (Math.abs(aAspect - iAspect) / Math.max(aAspect, iAspect)) * 100;
  const over = spread > ctx.aspectTolerancePct;
  return {
    entries: [
      { kind: 'field', anchor: anchor.id, field: 'aspect', android: aAspect, ios: iAspect, dAi: spread, aspectOver: over },
    ],
    findings: over
      ? [{ anchor: anchor.id, field: 'aspect', comparison: 'android-vs-ios', delta: spread, android: aAspect, ios: iAspect }]
      : [],
  };
}

function tolerancesOf(contract: LayoutContract): { tolerancePct: number; aspectTolerancePct: number } {
  const tolerancePct = contract.tolerance_pct ?? DEFAULT_TOLERANCE_PCT;
  const aspectTolerancePct =
    contract.tolerance_aspect_pct === undefined
      ? tolerancePct
      : positiveTolerance(contract.tolerance_aspect_pct, 'rect parity: tolerance_aspect_pct');
  return { tolerancePct, aspectTolerancePct };
}

export function validateRectContract(contract: LayoutContract): string[] {
  return problemsThrownBy('rect parity: ', [() => void tolerancesOf(contract)]);
}

export function compareRectParity(
  contract: LayoutContract,
  legs: Partial<Record<Platform, RectLeg>>,
): RectParityResult {
  const platforms = (['android', 'ios'] as const).filter((p) => legs[p] !== undefined);
  if (platforms.length === 0) throw new Error('rect parity: no platform tree provided');
  const single = platforms.length === 1;
  const { tolerancePct, aspectTolerancePct } = tolerancesOf(contract);
  const frameWidth =
    contract.figma_frame_width ?? Math.max(0, ...contract.anchors.map((a) => a.w ?? 0));
  if (single && frameWidth <= 0) {
    throw new Error(
      'rect parity: single-platform run with neither figma_frame_width nor any anchor w — ' +
        'contract values cannot be normalized, so nothing would actually be compared. ' +
        'Declare figma_frame_width in the contract.',
    );
  }

  // A refused width fails the whole table: a verdict over the other platform alone would read as a completed
  // comparison.
  const present = platforms.map((p) => ({ platform: p, leg: legs[p] as RectLeg }));
  const widths: RectParityResult['widths'] = [];
  const widthOf: Partial<Record<Platform, number>> = {};
  const rectsOf: Partial<Record<Platform, Map<string, Rect>>> = {};
  for (const { platform: p, leg } of present) {
    const { window } = leg;
    if (window.error !== undefined) throw new Error(`rect parity: ${p}: ${window.error}; failing closed.`);
    widths.push({ platform: p, width: window.width, note: window.note });
    widthOf[p] = window.width;
  }
  // Rects are in screen coordinates, the contract's x is from the canvas's own edge.
  for (const { platform: p, leg } of present) rectsOf[p] = fromWindowLeft(collectRects(leg.tree), leg.window.left);

  const entries: RectEntry[] = [];
  const missing: { id: string; absentOn: Platform[] }[] = [];
  const skipped: string[] = [];
  const findings: RectFinding[] = [];
  const ctx: CompareContext = { platforms, widthOf, frameWidth, tolerancePct, aspectTolerancePct };
  const collect = (c: Comparison): void => {
    entries.push(...c.entries);
    findings.push(...c.findings);
  };

  let prev: { anchor: LayoutAnchor; rects: Partial<Record<Platform, Rect>> } | null = null;

  for (const anchor of contract.anchors) {
    const found: Partial<Record<Platform, Rect>> = {};
    const absentOn: Platform[] = [];
    for (const p of platforms) {
      const rect = rectsOf[p]?.get(anchor.id);
      if (rect === undefined) absentOn.push(p);
      else found[p] = rect;
    }
    if (absentOn.length > 0) {
      missing.push({ id: anchor.id, absentOn });
      entries.push({ kind: 'missing', anchor: anchor.id, absentOn });
      prev = null;
      continue;
    }

    // The gap chain continues over a skipped anchor.
    const hasContractFields = FIELDS.some(({ field }) => anchor[field] !== undefined);
    if (single && !hasContractFields) {
      skipped.push(anchor.id);
      entries.push({ kind: 'skipped', anchor: anchor.id });
      continue;
    }

    collect(compareFields(anchor, found, ctx));
    if (prev !== null) collect(compareGap(anchor, found, prev, ctx));
    const a = found.android;
    const i = found.ios;
    if (a !== undefined && i !== undefined) collect(compareAspect(anchor, a, i, ctx));

    prev = { anchor, rects: found };
  }

  return {
    screen: contract.screen ?? '(unnamed)',
    tolerancePct,
    aspectTolerancePct,
    frameWidth,
    frameWidthDeclared: contract.figma_frame_width !== undefined,
    platforms: [...platforms],
    anchorCount: contract.anchors.length,
    widths,
    entries,
    missing,
    skipped,
    findings,
    pass: findings.length === 0 && missing.length === 0,
  };
}

function thresholdLabel(r: RectParityResult, fields: RectField[]): string {
  const width = `${r.tolerancePct.toFixed(2)}%`;
  const aspect = `${r.aspectTolerancePct.toFixed(2)}%`;
  if (!aspectThresholdLive(r)) return width;
  const hasAspect = fields.includes('aspect');
  const hasWidth = fields.some((f) => f !== 'aspect');
  if (hasAspect && !hasWidth) return `${aspect} ratio spread`;
  if (!hasAspect) return `${width} of width`;
  return `${width} of width / ${aspect} ratio spread`;
}

function aspectThresholdLive(r: RectParityResult): boolean {
  return r.aspectTolerancePct !== r.tolerancePct && judgedFields(r).includes('aspect');
}

function judgedEntries(r: RectParityResult): { anchor: string; field: RectField }[] {
  return r.entries.flatMap((e) =>
    e.kind === 'field' && e.field !== 'y' && (e.dAc !== undefined || e.dIc !== undefined || e.dAi !== undefined)
      ? [{ anchor: e.anchor, field: e.field }]
      : [],
  );
}

/** A threshold that judged nothing must not be announced. */
const judgedFields = (r: RectParityResult): RectField[] => [...new Set(judgedEntries(r).map((e) => e.field))];

export const rectAnchorsCompared = (r: RectParityResult): number => new Set(judgedEntries(r).map((e) => e.anchor)).size;

export function rectParityVerdict(r: RectParityResult): string {
  if (r.pass) {
    const compared = rectAnchorsCompared(r);
    if (compared === 0) return `rect parity: ${nothingCompared(r.anchorCount)}`;
    return `rect parity: WITHIN TOLERANCE (${thresholdLabel(r, judgedFields(r))}) ${comparedScope(compared, r.anchorCount)}.`;
  }
  const bits: string[] = [];
  if (r.findings.length > 0) {
    bits.push(`${r.findings.length} DELTA(S) OVER ${thresholdLabel(r, r.findings.map((f) => f.field))}`);
  }
  if (r.missing.length > 0) bits.push(`${r.missing.length} MISSING anchor(s)`);
  return `rect parity: ${bits.join(' + ')}`;
}

const g = (v: number): string => String(Number(v.toPrecision(6)));

const WIDTH_BIAS_NOTE_PCT = 5;

const fmtDelta = (v: number | undefined): string =>
  v === undefined ? '  —' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;

export function formatRectParity(r: RectParityResult): string {
  const lines: string[] = [];
  lines.push(
    `screen: ${r.screen}   tolerance: ${r.tolerancePct.toFixed(2)}% of screen width` +
      (aspectThresholdLive(r) ? `   aspect: ${r.aspectTolerancePct.toFixed(2)}% ratio spread` : ''),
  );
  lines.push(
    `widths: ${r.widths.map((w) => `${w.platform} ${g(w.width)}`).join('   ')}   figma frame ${g(r.frameWidth)}` +
      (r.frameWidthDeclared ? '' : ' (inferred from the widest anchor w — declare figma_frame_width)'),
  );
  for (const w of r.widths) if (w.note !== undefined) lines.push(`  ! ${w.platform}: ${w.note}`);
  // iOS reports points, the frame's own unit; Android reports pixels of a density unknown here. An inferred frame width
  // is no frame.
  const ios = r.widths.find((w) => w.platform === 'ios');
  if (r.frameWidthDeclared && r.frameWidth > 0 && ios !== undefined && ios.width > 0) {
    const biasPct = (ios.width / r.frameWidth - 1) * 100;
    if (Math.abs(biasPct) > WIDTH_BIAS_NOTE_PCT) {
      lines.push(
        `  ! ios ${g(ios.width)} pt vs figma frame ${g(r.frameWidth)} pt (${biasPct > 0 ? '+' : ''}${biasPct.toFixed(1)}%): ` +
          'fixed-height, fluid-width controls change shape on this',
        '    device and equal point sizes read as a different % of width — aspect and type-size rows on ios are',
        '    WIDTH-BIASED, not drift. Tolerate them in the contract with the reason inline (tolerance_aspect_pct,',
        '    text parity tolerance_size_pct); do not fix code for them.',
      );
      if (r.platforms.includes('android')) {
        lines.push(
          '    android cannot be judged this way (uiautomator reports pixels; the density is unknown here) —',
          '    its rows carry the same bias against the frame, unmarked.',
        );
      }
    }
  }
  lines.push('');

  const both = r.platforms.length === 2;
  const deltaTitles = both ? ['a-vs-c', 'i-vs-c', 'a-vs-i'] : r.platforms[0] === 'android' ? ['a-vs-c'] : ['i-vs-c'];
  const columns: Column[] = [
    { title: 'anchor', width: 38, align: 'left' },
    { title: 'field', width: 7, align: 'left' },
    { title: 'figma', width: 8 },
    ...r.platforms.map((p) => ({ title: p, width: 8 })),
    ...deltaTitles.map((t) => ({ title: t, width: 8 })),
  ];
  lines.push(...headerWithRule(columns));

  let lastAnchor: string | undefined;
  let lastWasField = false;
  for (const e of r.entries) {
    if (lastWasField && e.anchor !== lastAnchor) lines.push('');
    if (e.kind === 'missing') {
      lines.push(`${e.anchor.padEnd(38)} MISSING on ${e.absentOn.join(' + ')}`);
      lastWasField = false;
    } else if (e.kind === 'skipped') {
      lines.push(`${e.anchor.padEnd(38)} skipped — no contract fields to compare on a single-platform run`);
      lastWasField = false;
    } else {
      const anchorCell = e.anchor === lastAnchor && lastWasField ? '' : e.anchor;
      const measured = (v: number | undefined): string =>
        v === undefined ? ''
        : e.field === 'gap' ? `${v.toFixed(2)}%`
        : e.field === 'aspect' ? v.toFixed(3)
        : v.toFixed(1);
      const figmaCell =
        e.contract === undefined ? '' : e.field === 'gap' ? `${e.contract.toFixed(2)}%` : g(e.contract);
      const deltas =
        e.field === 'aspect'
          ? (both ? ['—', '—', e.aspectOptOut ? 'opt-out' : `${(e.dAi as number).toFixed(2)}%`] : [])
          : both
            ? [fmtDelta(e.dAc), fmtDelta(e.dIc), fmtDelta(e.dAi)]
            : [fmtDelta(r.platforms[0] === 'android' ? e.dAc : e.dIc)];
      lines.push(
        row(
          columns,
          [
            anchorCell,
            e.field === 'gap' ? 'gap^' : e.field,
            figmaCell,
            ...r.platforms.map((p) => measured(e[p])),
            ...deltas,
          ],
          e.aspectOver ? '  <-- ASPECT' : '',
        ),
      );
      lastWasField = true;
    }
    lastAnchor = e.anchor;
  }
  if (lastWasField) lines.push('');

  if (r.missing.length > 0) {
    lines.push('MISSING ANCHORS — these are not parity findings yet; resolve them first:');
    for (const m of r.missing) lines.push(`  ${m.id}: absent on ${m.absentOn.join(' + ')}`);
    lines.push(
      '  Causes, in order of likelihood: the element is off-screen (scroll, then re-read);',
      '  iOS does not surface plain containers (use a labeled/interactive child id); the id',
      '  was never applied on that platform (that IS a finding: the element needs its id on',
      '  both platforms).',
      '',
    );
  }

  if (r.findings.length > 0) {
    lines.push(
      `${r.findings.length} DELTA(S) OVER ${thresholdLabel(r, r.findings.map((f) => f.field))} — ` +
        'each is a code-fix finding carrying its numbers:',
    );
    for (const f of r.findings) {
      const unit = f.field === 'aspect' ? '%' : '% of width';
      const bits: string[] = [];
      if (f.android !== undefined) bits.push(`android ${f.android.toFixed(1)}`);
      if (f.ios !== undefined) bits.push(`ios ${f.ios.toFixed(1)}`);
      if (f.contract !== undefined) bits.push(`contract ${g(f.contract)}`);
      lines.push(
        `  ${f.anchor} ${f.field}: ${f.comparison} ${f.delta >= 0 ? '+' : ''}${f.delta.toFixed(2)}${unit} (${bits.join(', ')})`,
      );
    }
    lines.push(
      '',
      'Dispatch these to the implementers verbatim, then RE-MEASURE. A fix that should',
      "change a rect and doesn't is a mis-aimed fix — the card run edited a padding that",
      "wasn't the effective one and only the re-measure exposed it.",
      '',
    );
  }

  lines.push(rectParityVerdict(r));
  return lines.join('\n');
}

export interface RectExpectation {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  frameWidth: number;
  tolerancePct?: number;
}

function fromWindowLeft(rects: Map<string, Rect>, left: number | undefined): Map<string, Rect> {
  if (left === undefined || left === 0) return rects;
  return new Map([...rects].map(([id, r]) => [id, { ...r, x: r.x - left }]));
}

export function evaluateRectAssert(
  rect: Rect,
  expected: RectExpectation,
  window: WindowWidth,
): { pass: boolean; detail: string } {
  const tolerancePct = expected.tolerancePct ?? DEFAULT_TOLERANCE_PCT;
  if (window.error !== undefined) return { pass: false, detail: failClosed(window.error, 'geometry') };
  const { width } = window;
  const parts: string[] = [];
  let pass = true;
  const checks: { field: 'x' | 'y' | 'w' | 'h'; raw: number; want?: number }[] = [
    { field: 'x', raw: rect.x - (window.left ?? 0), want: expected.x },
    { field: 'y', raw: rect.y, want: expected.y },
    { field: 'w', raw: rect.width, want: expected.w },
    { field: 'h', raw: rect.height, want: expected.h },
  ];
  for (const { field, raw, want } of checks) {
    if (want === undefined) continue;
    const delta = norm(raw, width) - norm(want, expected.frameWidth);
    const over = Math.abs(delta) > tolerancePct;
    if (field !== 'y' && over) pass = false;
    const suffix = field === 'y' ? ' (measured only, never fails)' : over ? ' OVER' : '';
    parts.push(`${field} ${raw.toFixed(1)} vs contract ${g(want)} → Δ${delta >= 0 ? '+' : ''}${delta.toFixed(2)}%${suffix}`);
  }
  const widthNote = `screen width ${g(width)}${window.note === undefined ? '' : ` (${window.note})`}`;
  return { pass, detail: `${parts.join(' · ')}; ${widthNote}` };
}
