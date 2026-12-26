/**
 * A capture command can exit 0 with nothing or with a message. Two empty buffers are equal, so unchecked, a dead device
 * would pass as a settled frame.
 */

import * as zlib from 'node:zlib';
import { errorMessage } from '../util/error-message.js';
import type { RawImage } from './types.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface ScreenshotSource {
  device: string;
  command: string;
  remedy: string;
}

export function screenshotPng(bytes: Buffer, source: ScreenshotSource): Buffer {
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return bytes;
  }
  throw transportError(source, described(bytes), 'a PNG');
}

function transportError(source: ScreenshotSource, what: string, expected = 'a screenshot'): Error {
  return new Error(
    `\`${source.command}\` on ${source.device} returned ${what} — not ${expected}, though the command reported success: ` +
      `the device transport failed (a dying or hung emulator / simulator), not the app's screen. ${source.remedy}`,
  );
}

/**
 * `refused` sends the caller to `screencap -p`; `lasting` only on proof that this device never gives a raw frame. The
 * total length tells which of the two headers it has (ADR 0035).
 */
export function screencapRaw(bytes: Buffer, source: ScreenshotSource): RawVerdict {
  if (bytes.length === 0) throw transportError(source, '0 bytes');
  if (bytes[0] !== GZIP_MAGIC[0] || bytes[1] !== GZIP_MAGIC[1]) {
    return { refused: `the device answered ${described(bytes)}, not a gzip stream`, lasting: NO_GZIP.test(bytes.toString('latin1')) };
  }
  let frame: Buffer;
  try {
    // Sync on purpose: 1 to 2 ms for a UI frame, where the thread pool took 6 to 8.
    frame = zlib.gunzipSync(bytes);
  } catch (e) {
    throw transportError(source, `a damaged gzip stream (${bytes.length} bytes: ${errorMessage(e)})`);
  }
  if (frame.length === 0) return { refused: 'screencap wrote an empty frame (0 bytes after gunzip)', lasting: false };
  if (frame.length < LEGACY_HEADER_BYTES) throw transportError(source, `a frame of ${frame.length} bytes, shorter than its header`);
  const width = frame.readUInt32LE(0);
  const height = frame.readUInt32LE(4);
  const format = frame.readUInt32LE(8);
  // Before the length: another format has another number of bytes per pixel.
  if (format !== RGBA_8888) return { refused: `screencap wrote pixel format ${format}, not RGBA_8888 (${RGBA_8888})`, lasting: true };
  const pixelBytes = width * height * 4;
  const header = [HEADER_BYTES, LEGACY_HEADER_BYTES].find((h) => frame.length === h + pixelBytes);
  if (width === 0 || height === 0 || header === undefined) {
    throw transportError(
      source,
      `a ${width}x${height} frame of ${frame.length} bytes, not the ${HEADER_BYTES}- or ${LEGACY_HEADER_BYTES}-byte header plus ${pixelBytes} pixel bytes`,
    );
  }
  return { image: { width, height, data: frame.subarray(header) } };
}

export type RawVerdict = { image: RawImage } | { refused: string; lasting: boolean };

const GZIP_MAGIC = [0x1f, 0x8b] as const;
/** The device shell's words: toybox says `inaccessible or not found`, mksh and others `not found`. */
const NO_GZIP = /\bgzip\b[^\n]*\b(?:not found|inaccessible)/i;
/** API 28 added the colour space field. */
const HEADER_BYTES = 16;
const LEGACY_HEADER_BYTES = 12;
/** android.graphics.PixelFormat.RGBA_8888 */
const RGBA_8888 = 1;

function described(bytes: Buffer): string {
  if (bytes.length === 0) return '0 bytes';
  const head = bytes.subarray(0, 60).toString('latin1').trim().replace(/[^\x20-\x7e]/g, '.');
  return `${bytes.length} bytes starting "${head}"`;
}
