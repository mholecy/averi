import { zeroRect, type Rect } from './types.js';

export const BOUNDS_PATTERN = String.raw`\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]`;
export const BOUNDS_RE = new RegExp(BOUNDS_PATTERN);

export function parseBounds(bounds: string | undefined): Rect {
  const m = bounds?.match(BOUNDS_RE);
  if (!m) return zeroRect();
  const [, l, t, r, b] = m.map(Number);
  return { x: l, y: t, width: r - l, height: b - t };
}
