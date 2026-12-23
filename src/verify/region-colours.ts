import type { Rect } from '../adapters/types.js';
import type { Edge } from '../ui-tree/geometry.js';
import { pngRegion, type EdgeBounds, type RgbaImage } from './capture.js';
import { ciede2000, srgbToLab, type Rgb } from './ciede2000.js';

/**
 * WHAT COLOURS A REGION OF THE SCREENSHOT SHOWS, pixel by pixel — the leaf the eyes' judges read by (verify/eyes.ts,
 * verify/listed-beside.ts): when two colours are one surface, when a line or a strip is one colour, and which exact
 * colours a region holds. Pure over a decoded png; it knows no question and no tree.
 */

/**
 * Two colours read as one surface: CIEDE2000 within this — about one just-noticeable difference. Measured on the
 * lab's k7 stop (Android, emulator-5554, `form-keyboard` after one stroke): every row of the bar's padding is exactly
 * `#F2F2F7` (ΔE 0.00 to the colour beside `Continue`), the field's rows `#FFFFFF`, ΔE 3.64 from it.
 */
export const EYES_SAME_DE = 1.0;

/**
 * The surface's colour and the target's own must lie further apart than this for a band to be told from the target:
 * twice `EYES_SAME_DE`, so no row can read as both. k7's pair, `#F2F2F7` against `#FFFFFF`, lies 3.64 apart — told
 * apart here, though under the colour assert's own tolerance (color-parity.ts#DEFAULT_TOLERANCE_DE, 8) and in one
 * 4-bit bucket of its sampler (`sampleDominant`): a colour ASSERT could not tell them, a row-by-row reading against
 * the two references can, because a screenshot of a drawn surface is pixel-exact (no noise on the measured rows).
 * Closer pairs are `unjudged`, and the reply says the tree's claim could not be checked.
 */
export const EYES_APART_DE = 2.0;

/** A line (a row along a top or bottom edge, a column along a side edge), or a strip, is one colour when this share of its pixels lies within EYES_SAME_DE of it — an outline's few pixels at a line's ends aside. Counted pixel by pixel, unbucketed (`oneColour`). */
export const LINE_SHARE = 0.9;

/** A strip beside the neighbour or the target narrower than this (png px) is no plain surface to read: an antialiased edge. */
export const FLANK_MIN_PX = 4;

export const distance = (a: Rgb, b: Rgb): number => ciede2000(srgbToLab(...a), srgbToLab(...b));

/**
 * `bounds` is one colour with `ref`: LINE_SHARE of its pixels within EYES_SAME_DE of it, each pixel judged as it is —
 * never through `sampleDominant`'s 4-bit buckets, which put #FFFFFF and #F2F2F7 in one (a line half of each would read
 * one colour, its mean between them).
 */
export function oneColour(png: RgbaImage, bounds: EdgeBounds, ref: Rgb): boolean {
  return nearShare(png, bounds, ref, EYES_SAME_DE) >= LINE_SHARE;
}

/** The share of `bounds`' pixels within `within` (ΔE00) of `ref` (`nearCount`'s); 0 for an empty one. */
export function nearShare(png: RgbaImage, bounds: EdgeBounds, ref: Rgb, within: number): number {
  const { near, total } = nearCount(png, bounds, ref, within);
  return total === 0 ? 0 : near / total;
}

/** How many of `bounds`' pixels lie within `within` (ΔE00) of `ref`, of how many, each pixel judged as it is. */
export function nearCount(png: RgbaImage, bounds: EdgeBounds, ref: Rgb, within: number): { readonly near: number; readonly total: number } {
  const { data, width } = png;
  const memo = new Map<number, boolean>();
  let total = 0;
  let near = 0;
  for (let y = bounds.y0; y < bounds.y1; y++) {
    for (let x = bounds.x0; x < bounds.x1; x++) {
      const o = (y * width + x) * 4;
      const key = (data[o]! << 16) | (data[o + 1]! << 8) | data[o + 2]!;
      let hit = memo.get(key);
      if (hit === undefined) {
        hit = distance([data[o]!, data[o + 1]!, data[o + 2]!], ref) <= within;
        memo.set(key, hit);
      }
      total++;
      if (hit) near++;
    }
  }
  return { near, total };
}

/** The `i`-th one-pixel line of `r` from `edge` inward, across its whole extent. */
export function lineOf(r: EdgeBounds, edge: Edge, i: number): EdgeBounds {
  switch (edge) {
    case 'bottom':
      return { ...r, y0: r.y1 - 1 - i, y1: r.y1 - i };
    case 'top':
      return { ...r, y0: r.y0 + i, y1: r.y0 + i + 1 };
    case 'right':
      return { ...r, x0: r.x1 - 1 - i, x1: r.x1 - i };
    case 'left':
      return { ...r, x0: r.x0 + i, x1: r.x0 + i + 1 };
  }
}

/** A region is mostly one surface when its dominant colour (`sampleDominant`) holds at least this share of it. */
export const DOMINANT_SHARE = 0.5;

/** The strips of `rects` beside a node, landed whole in the png, each at least FLANK_MIN_PX wide. */
export function landBeside(png: RgbaImage, scale: number, rects: readonly Rect[]): EdgeBounds[] {
  return rects.flatMap((r) => {
    const at = pngRegion(r, scale, png);
    return at === undefined || at.x1 - at.x0 < FLANK_MIN_PX || at.y1 <= at.y0 ? [] : [at];
  });
}

/** Every pixel of `bounds`, row by row, as its colour packed in one number (`rgbOf`) — read off the png as it is, no bucket. */
function eachPixel(png: RgbaImage, bounds: EdgeBounds, visit: (key: number, x: number, y: number) => void): void {
  const { data, width } = png;
  for (let y = bounds.y0; y < bounds.y1; y++) {
    for (let x = bounds.x0; x < bounds.x1; x++) {
      const o = (y * width + x) * 4;
      visit((data[o]! << 16) | (data[o + 1]! << 8) | data[o + 2]!, x, y);
    }
  }
}

const rgbOf = (key: number): Rgb => [key >> 16, (key >> 8) & 0xff, key & 0xff];

/** The pixels of `bounds`, row by row. */
export function pixelsOf(png: RgbaImage, bounds: EdgeBounds): Rgb[] {
  const out: Rgb[] = [];
  eachPixel(png, bounds, (key) => out.push(rgbOf(key)));
  return out;
}

/** An exact colour, and how often it occurs. */
type ColourCount = readonly [Rgb, number];

/** How often each exact colour occurs in `bounds`, outside every one of `except`. */
export function colourCounts(png: RgbaImage, bounds: EdgeBounds, except: readonly EdgeBounds[] = []): ColourCount[] {
  const counts = new Map<number, number>();
  eachPixel(png, bounds, (key, x, y) => {
    if (!except.some((e) => x >= e.x0 && x < e.x1 && y >= e.y0 && y < e.y1)) counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  return [...counts].map(([key, n]) => [rgbOf(key), n]);
}

/** The commonest of `counts`, the first of equals; undefined when there is none. */
export const commonest = (counts: readonly ColourCount[]): Rgb | undefined =>
  counts.reduce<ColourCount | undefined>((best, c) => (best === undefined || c[1] > best[1] ? c : best), undefined)?.[0];

/** The commonest exact colour among `bounds`' pixels further than EYES_SAME_DE from `ref` (the ink over a control); `ref` when none is. */
export const commonestApart = (png: RgbaImage, bounds: EdgeBounds, ref: Rgb): Rgb =>
  commonest(colourCounts(png, bounds).filter(([rgb]) => distance(rgb, ref) > EYES_SAME_DE)) ?? ref;
