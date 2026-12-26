import { PNG } from 'pngjs';
import type { Rect } from '../../src/adapters/types.js';
import type { DeviceUsableScreen, UsableScreen } from '../../src/ui-tree/usable-screen.js';

export type Rgb = readonly [number, number, number];

export function paint(size: { readonly width: number; readonly height: number }, screen: Rgb, fills: readonly (readonly [Rect, Rgb])[]): PNG {
  const img = new PNG({ width: size.width, height: size.height });
  const put = (r: Rect, [red, g, b]: Rgb) => {
    for (let y = r.y; y < r.y + r.height; y++)
      for (let x = r.x; x < r.x + r.width; x++) {
        const o = (y * size.width + x) * 4;
        img.data[o] = red;
        img.data[o + 1] = g;
        img.data[o + 2] = b;
        img.data[o + 3] = 255;
      }
  };
  put({ x: 0, y: 0, width: size.width, height: size.height }, screen);
  for (const [r, c] of fills) put(r, c);
  return img;
}

export const usableOf = (screen: Rect): DeviceUsableScreen => ({ box: { ...screen }, boxes: [{ ...screen }], oriented: { ...screen }, from: 'device' });

export const IPHONE_17: UsableScreen = { ...usableOf({ x: 0, y: 0, width: 402, height: 874 }), statusBand: 62 };
