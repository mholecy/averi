// A namespace import: Node before 20.15 has no `crc32`, and a named import of a missing export fails the ESM link.
import * as zlib from 'node:zlib';
import { PNG } from 'pngjs';
import type { RawImage } from '../adapters/types.js';

/** The fast path must answer byte for byte as pngjs; what it declines, pngjs decodes or refuses in its own words. */

export type { RawImage, RgbaImage } from '../adapters/types.js';

export function decodePng(bytes: Uint8Array): RawImage {
  const buffer = asBuffer(bytes);
  const fast = fastDecode(buffer);
  if (fast !== undefined) return fast;
  const png = PNG.sync.read(buffer);
  return { width: png.width, height: png.height, data: png.data };
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const IHDR = 0x49484452;
const IDAT = 0x49444154;
const IEND = 0x49454e44;
const PLTE = 0x504c5445;
const tRNS = 0x74524e53;
const gAMA = 0x67414d41;

const BYTES_PER_PIXEL: Readonly<Record<number, number>> = { 2: 3, 6: 4 };

type Crc32 = (data: Uint8Array) => number;

const nativeCrc: Crc32 | null = typeof zlib.crc32 === 'function' ? zlib.crc32 : null;

function asBuffer(bytes: Uint8Array): Buffer {
  return Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
}

/**
 * Mirrors pngjs's parser, not only the spec: it skips without a CRC check the ancillary chunks pngjs skips so, and
 * declines what pngjs throws on or treats specially.
 */
export function fastDecode(input: Uint8Array, crc32: Crc32 | null = nativeCrc): RawImage | undefined {
  if (crc32 === null) return undefined;
  const bytes = asBuffer(input);
  if (bytes.length < SIGNATURE.length || !bytes.subarray(0, SIGNATURE.length).equals(SIGNATURE)) return undefined;

  let header: Header | undefined;
  const idat: Buffer[] = [];
  let offset = SIGNATURE.length;
  for (;;) {
    if (offset + 8 > bytes.length) return undefined;
    const length = bytes.readUInt32BE(offset);
    const type = bytes.readUInt32BE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) return undefined;
    if (header === undefined && type !== IHDR) return undefined;
    const crcOk = (): boolean => crc32(bytes.subarray(offset + 4, dataEnd)) >>> 0 === bytes.readUInt32BE(dataEnd);

    if (type === IHDR) {
      if (header !== undefined || length !== 13 || !crcOk()) return undefined;
      header = parseHeader(bytes.subarray(dataStart, dataEnd));
      if (header === undefined) return undefined;
    } else if (type === IDAT) {
      if (!crcOk()) return undefined;
      idat.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === gAMA) {
      if (length !== 4 || !crcOk()) return undefined;
    } else if (type === IEND) {
      if (!crcOk() || dataEnd + 4 !== bytes.length) return undefined;
      break;
    } else if (type === PLTE || type === tRNS) {
      return undefined;
    } else if ((bytes[offset + 4]! & 0x20) === 0) {
      return undefined; // an unknown critical chunk
    }
    offset = dataEnd + 4;
  }
  if (header === undefined || idat.length === 0) return undefined;

  const { width, height, bpp } = header;
  const rowBytes = width * bpp;
  const expected = height * (rowBytes + 1);
  const stream = idat.length === 1 ? idat[0]! : Buffer.concat(idat);
  let inflated: Buffer;
  try {
    const { buffer, engine } = zlib.inflateSync(stream, { maxOutputLength: expected, info: true }) as unknown as InflateInfo;
    if (engine.bytesWritten !== stream.length) return undefined; // bytes after the zlib stream: Node ignores them, pngjs throws
    inflated = buffer;
  } catch {
    return undefined;
  }
  if (inflated.length !== expected) return undefined;

  const out = Buffer.allocUnsafe(width * height * 4);
  const pixels = bpp === 4 ? out : Buffer.allocUnsafe(rowBytes * height);
  if (!unfilter(inflated, pixels, rowBytes, height, bpp)) return undefined;
  if (bpp === 3) {
    for (let src = 0, dst = 0; src < pixels.length; src += 3, dst += 4) {
      out[dst] = pixels[src]!;
      out[dst + 1] = pixels[src + 1]!;
      out[dst + 2] = pixels[src + 2]!;
      out[dst + 3] = 255;
    }
  }
  return { width, height, data: out };
}

interface InflateInfo {
  buffer: Buffer;
  engine: { bytesWritten: number };
}

interface Header {
  width: number;
  height: number;
  bpp: number;
}

function parseHeader(ihdr: Buffer): Header | undefined {
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const [depth, colorType, compression, filter, interlace] = [ihdr[8], ihdr[9], ihdr[10], ihdr[11], ihdr[12]];
  const bpp = BYTES_PER_PIXEL[colorType!];
  if (depth !== 8 || bpp === undefined || compression !== 0 || filter !== 0 || interlace !== 0) return undefined;
  if (width === 0 || height === 0) return undefined;
  return { width, height, bpp };
}

/**
 * Four bytes at a time for the commonest filter: the low seven bits summed, the top bit XORed back in, so that no carry
 * crosses a byte.
 */
function unfilter(raw: Uint8Array, out: Uint8Array, rowBytes: number, height: number, bpp: number): boolean {
  const words = rowBytes % 4 === 0 && out.byteOffset % 4 === 0 ? new Uint32Array(out.buffer, out.byteOffset, out.length >> 2) : undefined;
  for (let y = 0; y < height; y++) {
    const filterType = raw[y * (rowBytes + 1)]!;
    const src = y * (rowBytes + 1) + 1;
    const row = y * rowBytes;
    const above = row - rowBytes; // negative on the first row: "up" is then 0
    switch (filterType) {
      case 0: // None
        out.set(raw.subarray(src, src + rowBytes), row);
        break;
      case 1: // Sub: + left
        for (let x = 0; x < bpp; x++) out[row + x] = raw[src + x]!;
        for (let x = bpp; x < rowBytes; x++) out[row + x] = raw[src + x]! + out[row + x - bpp]!;
        break;
      case 2: // Up: + up
        out.set(raw.subarray(src, src + rowBytes), row);
        if (y > 0) {
          if (words !== undefined) {
            for (let i = row >> 2, end = (row + rowBytes) >> 2, up = above >> 2; i < end; i++, up++) {
              const a = words[i]!;
              const b = words[up]!;
              words[i] = ((a & 0x7f7f7f7f) + (b & 0x7f7f7f7f)) ^ ((a ^ b) & 0x80808080);
            }
          } else for (let x = 0; x < rowBytes; x++) out[row + x] += out[above + x]!;
        }
        break;
      case 3: // Average: + floor((left + up) / 2)
        for (let x = 0; x < rowBytes; x++) {
          const left = x >= bpp ? out[row + x - bpp]! : 0;
          const up = y > 0 ? out[above + x]! : 0;
          out[row + x] = raw[src + x]! + ((left + up) >> 1);
        }
        break;
      case 4: // Paeth: + whichever of left, up, up-left is nearest left + up - upLeft
        for (let x = 0; x < rowBytes; x++) {
          const left = x >= bpp ? out[row + x - bpp]! : 0;
          const up = y > 0 ? out[above + x]! : 0;
          const upLeft = x >= bpp && y > 0 ? out[above + x - bpp]! : 0;
          const p = left + up - upLeft;
          const pLeft = Math.abs(p - left);
          const pUp = Math.abs(p - up);
          const pUpLeft = Math.abs(p - upLeft);
          out[row + x] = raw[src + x]! + (pLeft <= pUp && pLeft <= pUpLeft ? left : pUp <= pUpLeft ? up : upLeft);
        }
        break;
      default:
        return false;
    }
  }
  return true;
}
