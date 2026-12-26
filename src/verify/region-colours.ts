import type { Rect } from '../adapters/types.js';
import type { Edge } from '../ui-tree/geometry.js';
import { pngRegion, type EdgeBounds, type RgbaImage } from './capture.js';
import { ciede2000, srgbToLab, type Rgb } from './ciede2000.js';

/** CIEDE2000, about one just-noticeable difference. */
export const EYES_SAME_DE = 1.0;

/** Twice `EYES_SAME_DE`, so that no pixel reads as both. */
export const EYES_APART_DE = 2.0;

/** Leaves room for an outline's few pixels at a line's ends. */
export const LINE_SHARE = 0.9;

/** In png pixels: a narrower strip may be an antialiased edge. */
export const FLANK_MIN_PX = 4;

export const distance = (a: Rgb, b: Rgb): number => ciede2000(srgbToLab(...a), srgbToLab(...b));

/** Pixel by pixel, not through `sampleDominant`, whose 4-bit buckets hold #FFFFFF and #F2F2F7 as one. */
export function oneColour(png: RgbaImage, bounds: EdgeBounds, ref: Rgb): boolean {
  return nearShare(png, bounds, ref, EYES_SAME_DE) >= LINE_SHARE;
}

export function nearShare(png: RgbaImage, bounds: EdgeBounds, ref: Rgb, within: number): number {
  const { near, total } = nearCount(png, bounds, ref, within);
  return total === 0 ? 0 : near / total;
}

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

export const DOMINANT_SHARE = 0.5;

export function landBeside(png: RgbaImage, scale: number, rects: readonly Rect[]): EdgeBounds[] {
  return rects.flatMap((r) => {
    const at = pngRegion(r, scale, png);
    return at === undefined || at.x1 - at.x0 < FLANK_MIN_PX || at.y1 <= at.y0 ? [] : [at];
  });
}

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

export function pixelsOf(png: RgbaImage, bounds: EdgeBounds): Rgb[] {
  const out: Rgb[] = [];
  eachPixel(png, bounds, (key) => out.push(rgbOf(key)));
  return out;
}

type ColourCount = readonly [Rgb, number];

export function colourCounts(png: RgbaImage, bounds: EdgeBounds, except: readonly EdgeBounds[] = []): ColourCount[] {
  const counts = new Map<number, number>();
  eachPixel(png, bounds, (key, x, y) => {
    if (!except.some((e) => x >= e.x0 && x < e.x1 && y >= e.y0 && y < e.y1)) counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  return [...counts].map(([key, n]) => [rgbOf(key), n]);
}

export const commonest = (counts: readonly ColourCount[]): Rgb | undefined =>
  counts.reduce<ColourCount | undefined>((best, c) => (best === undefined || c[1] > best[1] ? c : best), undefined)?.[0];

export const commonestApart = (png: RgbaImage, bounds: EdgeBounds, ref: Rgb): Rgb =>
  commonest(colourCounts(png, bounds).filter(([rgb]) => distance(rgb, ref) > EYES_SAME_DE)) ?? ref;
