import type { Platform, Rect } from '../adapters/types.js';
import { deltaEHex, rgbToHex, type Rgb } from './ciede2000.js';
import { collectRects, rectText } from '../ui-tree/geometry.js';
import { clipThenInset, insetBy, pngRegion, type MeasuredFrame, type EdgeBounds, type PngRegion, type RgbaImage } from './capture.js';
import { failClosed } from './fail-closed.js';
import { problemsThrownBy, positiveTolerance, type LayoutAnchor, type LayoutContract } from './layout-contract.js';
import { comparedScope, nothingCompared } from './parity-scope.js';
import { headerWithRule, row as tableRow, type Column } from './table.js';

export const DEFAULT_TOLERANCE_DE = 8.0;
/**
 * Looser than android-vs-ios: a gradient background and translucent fills drift both platforms from the contract
 * together.
 */
export const CONTRACT_TOL_FACTOR = 1.5;
const EDGE_INSET = 0.12;
const PATCH_INSET = 0.15;
const PATCH_SIZE = 9;

const HEX_RE = /^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/;
const TOKEN_RE = /^[a-z][a-z0-9]*\.color\d+$/;

export type ColorTheme = 'light' | 'dark';
export type ColorSampleMode = 'dominant' | 'patches';

type Region = EdgeBounds;

export const normalizeHex = (raw: string): string => raw.slice(0, 7).toUpperCase();

const sampleRegion = (rect: Rect, scale: number, img: RgbaImage): PngRegion | undefined =>
  pngRegion(rect, scale, img, EDGE_INSET);

/**
 * Must stay the region `sampleFill` reads (clip, then inset): the judge of what lies over the element asks this one.
 */
export const colorSampleRect = (rect: Rect, screen: Rect): Rect => {
  const bounds = (r: Rect): EdgeBounds => ({ x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height });
  const asRect = (b: EdgeBounds): Rect => ({ x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0 });
  const read = clipThenInset(bounds(rect), bounds(screen), EDGE_INSET, 'units');
  if (read !== undefined) return asRect(read);
  return rect.width > 0 && rect.height > 0 ? asRect(insetBy(bounds(rect), EDGE_INSET, 'units')) : { ...rect };
};

const CLIPPED_CAVEAT = 0.4;
const SHARE_CAVEAT = 0.4;

function sampleCaveats(region: PngRegion, sample: { share: number }): string[] {
  const notes: string[] = [];
  if (region.clipped > CLIPPED_CAVEAT) {
    notes.push(
      `clipped ${Math.round(region.clipped * 100)}% off-png — the remaining sliver's dominant may be ` +
        `a neighbor's fill; scroll it fully on-screen and re-run to trust this row`,
    );
  }
  if (sample.share < SHARE_CAVEAT) {
    notes.push(
      `dominant bucket covers only ${Math.round(sample.share * 100)}% of the region — busy content; ` +
        `consider sample: "patches" or a tighter anchor`,
    );
  }
  return notes;
}

export function patchRegions(region: Region): Region[] {
  const { x0, y0, x1, y1 } = region;
  const w = x1 - x0;
  const h = y1 - y0;
  const p = Math.max(1, Math.min(PATCH_SIZE, w, h));
  const centers: [number, number][] = [
    [x0 + w * PATCH_INSET, y0 + h * PATCH_INSET],
    [x1 - w * PATCH_INSET, y0 + h * PATCH_INSET],
    [x0 + w * PATCH_INSET, y1 - h * PATCH_INSET],
    [x1 - w * PATCH_INSET, y1 - h * PATCH_INSET],
    [(x0 + x1) / 2, (y0 + y1) / 2],
  ];
  return centers.map(([cx, cy]) => {
    const px0 = Math.max(x0, Math.min(Math.trunc(cx - p / 2), x1 - p));
    const py0 = Math.max(y0, Math.min(Math.trunc(cy - p / 2), y1 - p));
    return { x0: px0, y0: py0, x1: px0 + p, y1: py0 + p };
  });
}

export function sampleDominant(
  img: RgbaImage,
  regions: Region[],
): { rgb: Rgb; share: number } | undefined {
  const counts = new Map<number, number>();
  const sums = new Map<number, [number, number, number]>();
  let total = 0;
  const { data, width } = img;
  for (const { x0, y0, x1, y1 } of regions) {
    for (let y = y0; y < y1; y++) {
      const base = y * width * 4;
      for (let x = x0; x < x1; x++) {
        const o = base + x * 4;
        const r = data[o];
        const g = data[o + 1];
        const b = data[o + 2];
        const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        const c = counts.get(k);
        if (c === undefined) {
          counts.set(k, 1);
          sums.set(k, [r, g, b]);
        } else {
          counts.set(k, c + 1);
          const s = sums.get(k) as [number, number, number];
          s[0] += r;
          s[1] += g;
          s[2] += b;
        }
        total++;
      }
    }
  }
  if (total === 0) return undefined;
  let bestKey = -1;
  let bestCount = -1;
  for (const [k, c] of counts) {
    if (c > bestCount) {
      bestCount = c;
      bestKey = k;
    }
  }
  const s = sums.get(bestKey) as [number, number, number];
  return {
    rgb: [Math.round(s[0] / bestCount), Math.round(s[1] / bestCount), Math.round(s[2] / bestCount)],
    share: bestCount / total,
  };
}

export function contractHasColorAnchors(contract: LayoutContract): boolean {
  return contract.anchors.some((a) => a.bg !== undefined || a.bg_dark !== undefined || a.sample !== undefined);
}

function sampleModeOf(anchor: LayoutAnchor, id: string): ColorSampleMode {
  const mode = anchor.sample ?? 'dominant';
  if (mode !== 'dominant' && mode !== 'patches') {
    throw new Error(`color parity: anchor ${id}: unknown sample mode ${JSON.stringify(mode)} — "dominant" or "patches".`);
  }
  return mode;
}

type ContractTarget = { kind: 'hex'; hex: string } | { kind: 'token'; token: string } | undefined;

function contractTargetOf(anchor: LayoutAnchor, id: string, theme: ColorTheme): ContractTarget {
  const key = theme === 'dark' ? 'bg_dark' : 'bg';
  const raw = anchor[key];
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new Error(
      `color parity: anchor ${id}: '${key}' is ${JSON.stringify(raw)} — must be a '#RRGGBB(AA)' string or a <hue>.<colorN> token name.`,
    );
  }
  if (HEX_RE.test(raw)) return { kind: 'hex', hex: normalizeHex(raw) };
  if (TOKEN_RE.test(raw)) return { kind: 'token', token: raw };
  throw new Error(
    `color parity: anchor ${id}: '${key}' value '${raw}' is neither #RRGGBB(AA) nor a <hue>.<colorN> token name.`,
  );
}

const themeOf = (opts: ColorParityOptions): ColorTheme => opts.theme ?? 'light';

function toleranceDeOf(contract: LayoutContract): number {
  return positiveTolerance(contract.tolerance_de ?? DEFAULT_TOLERANCE_DE, 'color parity: tolerance_de');
}

export function validateColorContract(contract: LayoutContract, opts: ColorParityOptions = {}): string[] {
  const theme = themeOf(opts);
  return problemsThrownBy('color parity: ', [
    () => void toleranceDeOf(contract),
    ...contract.anchors.flatMap((anchor) => [
      () => void sampleModeOf(anchor, anchor.id),
      () => void contractTargetOf(anchor, anchor.id, theme),
    ]),
  ]);
}

export interface ColorPlatformStats {
  platform: Platform;
  pngWidth: number;
  pngHeight: number;
  rootWidth: number;
  scale: number;
  translucent: boolean;
  note?: string;
}

export interface ColorSample {
  hex: string;
  share: number;
}

export type ColorComparison = 'android-vs-ios' | 'android-vs-contract' | 'ios-vs-contract';

export interface ColorFinding {
  anchor: string;
  comparison: ColorComparison;
  de: number;
  limit: number;
  detail: string;
}

export interface ColorRow {
  id: string;
  android?: ColorSample;
  ios?: ColorSample;
  deAi?: number;
  deAc?: number;
  deIc?: number;
  verdict: 'OK' | 'FAIL' | 'MISSING' | '—';
  absent?: Partial<Record<Platform, string>>;
}

export interface ColorParityResult {
  screen: string;
  theme: ColorTheme;
  toleranceDe: number;
  contractToleranceDe: number;
  platforms: Platform[];
  anchorCount: number;
  stats: ColorPlatformStats[];
  rows: ColorRow[];
  findings: ColorFinding[];
  missing: { id: string; absent: Partial<Record<Platform, string>> }[];
  notes: string[];
  pass: boolean;
}

export interface ColorParityOptions {
  theme?: ColorTheme;
}

function statsFor(platform: Platform, capture: MeasuredFrame): ColorPlatformStats {
  const { image, scale: scaled } = capture;
  if (scaled.error !== undefined) {
    throw new Error(`color parity: ${platform}: ${scaled.error}; failing closed.`);
  }
  let translucent = false;
  for (let o = 3; o < image.data.length; o += 4) {
    if (image.data[o] < 255) {
      translucent = true;
      break;
    }
  }
  return {
    platform,
    pngWidth: image.width,
    pngHeight: image.height,
    rootWidth: scaled.width,
    scale: scaled.scale,
    translucent,
    note: scaled.note,
  };
}

function sampleFill(
  png: RgbaImage,
  rect: Rect,
  scale: number,
  mode: ColorSampleMode,
): { hex: string; share: number; caveats: string[]; absent?: undefined } | { absent: 'off-png' | 'empty' } {
  const region = sampleRegion(rect, scale, png);
  if (region === undefined) return { absent: 'off-png' };
  const s = sampleDominant(png, mode === 'patches' ? patchRegions(region) : [region]);
  if (s === undefined) return { absent: 'empty' };
  return { hex: rgbToHex(s.rgb), share: s.share, caveats: sampleCaveats(region, s) };
}

function sampleAnchor(
  id: string,
  platform: Platform,
  rect: Rect | undefined,
  capture: MeasuredFrame,
  scale: number,
  mode: ColorSampleMode,
): { sample?: ColorSample; absent?: string; notes: string[] } {
  if (rect === undefined) return { absent: 'no id in tree', notes: [] };
  const got = sampleFill(capture.image, rect, scale, mode);
  if (got.absent !== undefined) {
    return { absent: got.absent === 'off-png' ? 'rect outside png (off-screen)' : 'empty sample region', notes: [] };
  }
  const notes = got.caveats.map((caveat) => `${id} [${platform}]: ${caveat}.`);
  return { sample: { hex: got.hex, share: got.share }, notes };
}

export function compareColorParity(
  contract: LayoutContract,
  captures: Partial<Record<Platform, MeasuredFrame>>,
  opts: ColorParityOptions = {},
): ColorParityResult {
  const platforms = (['android', 'ios'] as const).filter((p) => captures[p] !== undefined);
  if (platforms.length === 0) throw new Error('color parity: no platform capture provided');
  const theme = themeOf(opts);

  const tol = toleranceDeOf(contract);
  const ctol = tol * CONTRACT_TOL_FACTOR;

  const stats: ColorPlatformStats[] = [];
  const scaleOf: Partial<Record<Platform, number>> = {};
  const rectsOf: Partial<Record<Platform, Map<string, Rect>>> = {};
  for (const p of platforms) {
    const capture = captures[p] as MeasuredFrame;
    const platformStats = statsFor(p, capture);
    stats.push(platformStats);
    scaleOf[p] = platformStats.scale;
    rectsOf[p] = collectRects(capture.tree);
  }

  const rows: ColorRow[] = [];
  const findings: ColorFinding[] = [];
  const missing: { id: string; absent: Partial<Record<Platform, string>> }[] = [];
  const notes: string[] = [];

  for (const anchor of contract.anchors) {
    const id = anchor.id;
    const mode = sampleModeOf(anchor, id);

    const sampled: Partial<Record<Platform, ColorSample>> = {};
    const absent: Partial<Record<Platform, string>> = {};
    for (const p of platforms) {
      const measured = sampleAnchor(
        id,
        p,
        rectsOf[p]?.get(id),
        captures[p] as MeasuredFrame,
        scaleOf[p] as number,
        mode,
      );
      notes.push(...measured.notes);
      if (measured.sample === undefined) absent[p] = measured.absent as string;
      else sampled[p] = measured.sample;
    }

    const anyAbsent = Object.keys(absent).length > 0;
    const anySampled = Object.keys(sampled).length > 0;
    if (anyAbsent) missing.push({ id, absent });
    if (!anySampled) {
      rows.push({ id, verdict: 'MISSING', absent });
      continue;
    }

    let targetHex: string | undefined;
    const target = contractTargetOf(anchor, id, theme);
    if (target?.kind === 'token') {
      notes.push(
        `${id}: contract '${target.token}' is a token name — token names resolve in the superrepo ` +
          `layer (put the resolved hex in the contract); vs-contract skipped.`,
      );
    } else if (target?.kind === 'hex') {
      targetHex = target.hex;
    } else if (theme === 'dark' && anchor.bg !== undefined) {
      notes.push(`${id}: no bg_dark in contract — vs-contract skipped under dark theme.`);
    }

    const a = sampled.android;
    const i = sampled.ios;
    let deAi: number | undefined;
    let deAc: number | undefined;
    let deIc: number | undefined;
    if (a && i) {
      deAi = deltaEHex(a.hex, i.hex);
      if (deAi > tol) {
        findings.push({ anchor: id, comparison: 'android-vs-ios', de: deAi, limit: tol, detail: `android ${a.hex}, ios ${i.hex}` });
      }
    }
    if (a && targetHex !== undefined) {
      deAc = deltaEHex(a.hex, targetHex);
      if (deAc > ctol) {
        findings.push({ anchor: id, comparison: 'android-vs-contract', de: deAc, limit: ctol, detail: `android ${a.hex}, contract ${targetHex}` });
      }
    }
    if (i && targetHex !== undefined) {
      deIc = deltaEHex(i.hex, targetHex);
      if (deIc > ctol) {
        findings.push({ anchor: id, comparison: 'ios-vs-contract', de: deIc, limit: ctol, detail: `ios ${i.hex}, contract ${targetHex}` });
      }
    }

    const comparable = deAi !== undefined || deAc !== undefined || deIc !== undefined;
    if (!comparable) {
      notes.push(`${id}: nothing to compare on this run (no usable contract target and only one platform).`);
    }
    rows.push({
      id,
      android: a,
      ios: i,
      deAi,
      deAc,
      deIc,
      verdict: findings.some((f) => f.anchor === id) ? 'FAIL' : comparable ? 'OK' : '—',
      absent: anyAbsent ? absent : undefined,
    });
  }

  return {
    screen: contract.screen ?? '(unnamed)',
    theme,
    toleranceDe: tol,
    contractToleranceDe: ctol,
    platforms: [...platforms],
    anchorCount: contract.anchors.length,
    stats,
    rows,
    findings,
    missing,
    notes,
    pass: findings.length === 0 && missing.length === 0,
  };
}

export const colorAnchorsCompared = (r: ColorParityResult): number =>
  r.rows.filter((row) => row.verdict === 'OK' || row.verdict === 'FAIL').length;

export function colorParityVerdict(r: ColorParityResult): string {
  if (r.pass) {
    const compared = colorAnchorsCompared(r);
    if (compared === 0) return `color parity: ${nothingCompared(r.anchorCount)}`;
    return `color parity: WITHIN TOLERANCE (dE ${r.toleranceDe.toFixed(2)} / contract ${r.contractToleranceDe.toFixed(2)}) ${comparedScope(compared, r.anchorCount)}.`;
  }
  const bits: string[] = [];
  if (r.findings.length > 0) bits.push(`${r.findings.length} COLOR DELTA(S) OVER TOLERANCE`);
  if (r.missing.length > 0) bits.push(`${r.missing.length} MISSING anchor(s)`);
  return `color parity: ${bits.join(' + ')}`;
}

const fde = (v: number | undefined): string => (v === undefined ? '—' : v.toFixed(2));

export function formatColorParity(r: ColorParityResult): string {
  const lines: string[] = [];
  lines.push(
    `screen: ${r.screen}   theme: ${r.theme}   tolerance: dE(a,i) ${r.toleranceDe.toFixed(2)} · ` +
      `vs-contract ${r.contractToleranceDe.toFixed(2)} (${CONTRACT_TOL_FACTOR}x — gradient bg + composited translucent fills)`,
  );
  for (const p of ['android', 'ios'] as const) {
    const s = r.stats.find((st) => st.platform === p);
    if (s === undefined) {
      let line = `${p}: (not provided — platform-to-platform axis skipped`;
      if (r.toleranceDe > 6) {
        line +=
          '; consider tolerance_de: 6 in the contract — the real 2026-08-13 bug measured dE00 10.19, UNDER the default vs-contract axis';
      }
      lines.push(line + ')');
      continue;
    }
    let line = `${p}: png ${s.pngWidth}x${s.pngHeight}  root ${s.rootWidth}  scale ${s.scale.toFixed(3)}`;
    if (s.translucent) line += '   ! alpha<255 pixels present — alpha ignored, RGB used as stored';
    if (s.note !== undefined) line += `   ! ${s.note}`;
    lines.push(line);
  }
  lines.push('');

  const columns: Column[] = [
    { title: 'anchor', width: 38, align: 'left' },
    { title: 'android', width: 9 },
    { title: 'ios', width: 9 },
    { title: 'dE(a,i)', width: 8 },
    { title: 'dE(a,c)', width: 8 },
    { title: 'dE(i,c)', width: 8 },
  ];
  lines.push(...headerWithRule(columns, '  verdict'));
  for (const row of r.rows) {
    if (row.verdict === 'MISSING') {
      const where = Object.entries(row.absent ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([p, reason]) => `${p} (${reason})`)
        .join(' + ');
      lines.push(`${row.id.padEnd(38)} MISSING on ${where}`);
      continue;
    }
    lines.push(
      tableRow(
        columns,
        [
          row.id,
          row.android?.hex ?? '—',
          row.ios?.hex ?? '—',
          fde(row.deAi),
          fde(row.deAc),
          fde(row.deIc),
        ],
        `  ${row.verdict}`,
      ),
    );
  }
  lines.push('');

  for (const note of r.notes) lines.push(`  note: ${note}`);
  if (r.notes.length > 0) lines.push('');

  if (r.missing.length > 0) {
    lines.push('MISSING ANCHORS — these are not color findings yet; resolve them first:');
    for (const m of r.missing) {
      for (const [p, reason] of Object.entries(m.absent).sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(`  ${m.id}: ${p} — ${reason}`);
      }
    }
    lines.push(
      '  Causes, in order of likelihood: the element is off-screen in this capture (scroll, then',
      '  re-run so tree AND screenshot come from the same state); iOS does not surface plain',
      '  containers (use a labeled/interactive child id); the id was never applied on that',
      '  platform (that IS a finding: the element needs its id on both platforms).',
      '',
    );
  }

  if (r.findings.length > 0) {
    lines.push(`${r.findings.length} COLOR DELTA(S) OVER TOLERANCE — each is a code-fix finding carrying its numbers:`);
    for (const f of r.findings) {
      lines.push(`  ${f.anchor}: ${f.comparison} dE ${f.de.toFixed(2)} > ${f.limit.toFixed(2)} (${f.detail})`);
    }
    lines.push(
      '',
      'Dispatch these to the implementers verbatim, then RE-MEASURE. A fix that should',
      'change a fill and doesn\'t is a mis-aimed fix — the 2026-08-13 grey card shipped',
      'precisely because nobody re-sampled color after the token edit.',
      '',
    );
  }

  lines.push(colorParityVerdict(r));
  return lines.join('\n');
}

export const NO_AREA = 'the element has no area';

export interface ColorExpectation {
  expected: string;
  deltaE?: number;
  sample?: ColorSampleMode;
  /** An annotation only: averi does not switch the device to this theme. */
  theme?: ColorTheme;
}

export function evaluateColorAssert(
  rect: Rect,
  expectation: ColorExpectation,
  frame: MeasuredFrame,
): { pass: boolean; detail: string } {
  const tol = expectation.deltaE ?? DEFAULT_TOLERANCE_DE;
  const { image, scale: scaled } = frame;
  if (scaled.error !== undefined) {
    return { pass: false, detail: failClosed(scaled.error, 'color') };
  }
  const scale = scaled.scale;
  const mode: ColorSampleMode = expectation.sample ?? 'dominant';
  const got = sampleFill(image, rect, scale, mode);
  if (got.absent !== undefined) {
    // A rect of no area does reach the sampler: Android lists inverted bounds clamped flat, idb a node scrolled off the
    // screen as 0x0.
    const reason =
      !(rect.width > 0 && rect.height > 0) ? `${NO_AREA} (rect ${rectText(rect)}): collapsed, or a node listed as 0x0 once scrolled off the screen`
      : got.absent === 'off-png' ? `element rect is outside the screenshot (off-screen in this capture; scale ${scale.toFixed(3)})`
      : 'sample region is empty after inset/clamp';
    return { pass: false, detail: failClosed(reason, 'color') };
  }
  const { hex, share } = got;
  const expectedHex = normalizeHex(expectation.expected);
  const de = deltaEHex(hex, expectedHex);
  const pass = de <= tol;
  const notes = [...got.caveats];
  if (scaled.note !== undefined) notes.push(scaled.note);
  return {
    pass,
    detail:
      `sampled ${hex} (${mode}, ${Math.round(share * 100)}% of region) vs expected ${expectedHex} → ` +
      `dE00 ${de.toFixed(2)} ${pass ? '≤' : '>'} ${tol}; scale ${scale.toFixed(3)}` +
      (notes.length > 0 ? `; ${notes.join('; ')}` : ''),
  };
}
