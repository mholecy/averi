// A namespace import: `zlib.crc32` is missing before Node 22.2 / 20.15.
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import type { RgbaImage } from './types.js';

/**
 * Two settings: a photo at level 6 would cost the time the raw capture saves.
 * docs/adr/0035-android-captures-raw-pixels.md
 */
export async function encodePng(image: RgbaImage): Promise<Buffer> {
  const { width, height } = image;
  const data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.length);
  if (width <= 0 || height <= 0 || data.length !== width * height * 4) {
    throw new Error(`encodePng: a ${width}x${height} image needs ${width * height * 4} bytes, it has ${data.length}`);
  }
  const photo = (await compressedRatio(data, width, height)) >= PHOTO_RATIO;
  const filtered = scanlines(data, width, height, photo);
  const idat = await deflate(filtered, photo ? { level: 1, strategy: zlib.constants.Z_RLE } : { level: 6 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit, RGBA, deflate, filter method 0, not interlaced
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/** Of the sampled rows; measured: UI screens under 0.02, a photo 0.25. */
export const PHOTO_RATIO = 0.08;

const deflate = promisify(zlib.deflate);
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function compressedRatio(data: Buffer, width: number, height: number): Promise<number> {
  const rowBytes = width * 4;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 16) rows.push(data.subarray(y * rowBytes, (y + 1) * rowBytes));
  const sample = Buffer.concat(rows);
  return (await deflate(sample, { level: 1 })).length / sample.length;
}

/**
 * PNG filters 0 (None) and 2 (Up). Up helps identical and noisy rows; on text and flat runs it only scatters what
 * deflate folds.
 */
function scanlines(data: Buffer, width: number, height: number, photo: boolean): Buffer {
  const rowBytes = width * 4;
  const out = Buffer.allocUnsafe(height * (rowBytes + 1));
  const aligned = data.byteOffset % 4 === 0 ? data : Buffer.from(data);
  const pixels = new Uint32Array(aligned.buffer, aligned.byteOffset, width * height);
  const noisy = width * NOISY_ROW;
  const row = new Uint32Array(width);
  const rowView = Buffer.from(row.buffer);
  for (let y = 0; y < height; y++) {
    const at = y * (rowBytes + 1);
    const from = y * rowBytes;
    if (y > 0 && !photo && aligned.compare(aligned, from - rowBytes, from, from, from + rowBytes) === 0) {
      out[at] = 2;
      out.fill(0, at + 1, at + 1 + rowBytes);
      continue;
    }
    if (y > 0 && (photo || changesInRow(pixels, y, width) > noisy)) {
      out[at] = 2;
      upRow(pixels, row, y, width);
      rowView.copy(out, at + 1);
    } else {
      out[at] = 0;
      aligned.copy(out, at + 1, from, from + rowBytes);
    }
  }
  return out;
}

const NOISY_ROW = 0.25;

function changesInRow(pixels: Uint32Array, y: number, width: number): number {
  let changes = 0;
  for (let x = 1, i = y * width + 1; x < width; x++, i++) if (pixels[i] !== pixels[i - 1]) changes++;
  return changes;
}

/** Four bytes a step: the masks keep each byte's borrow out of its neighbour. */
function upRow(pixels: Uint32Array, row: Uint32Array, y: number, width: number): void {
  for (let x = 0, i = y * width, up = i - width; x < width; x++, i++, up++) {
    const a = pixels[i]!;
    const b = pixels[up]!;
    row[x] = ((a | 0x80808080) - (b & 0x7f7f7f7f)) ^ ((a ^ ~b) & 0x80808080);
  }
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(head.subarray(4))) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

function crc32(data: Uint8Array, seed = 0): number {
  return typeof zlib.crc32 === 'function' ? zlib.crc32(data, seed) : tableCrc32(data, seed);
}

export function tableCrc32(data: Uint8Array, seed = 0): number {
  let c = ~seed;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
