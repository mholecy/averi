import { encodePng } from '../adapters/png-encode.js';
import type { DeviceAdapter, RawImage, ScreenCapture } from '../adapters/types.js';
import { decodePng } from './png.js';

/** docs/adr/0035-android-captures-raw-pixels.md */
export class Shot {
  #encoded: Promise<Buffer> | undefined;
  #decoded: { image: RawImage } | { error: unknown } | undefined;

  private constructor(private readonly capture: ScreenCapture) {}

  static of(capture: ScreenCapture): Shot {
    return new Shot(capture);
  }

  static ofPng(bytes: Buffer): Shot {
    return new Shot({ kind: 'png', bytes });
  }

  png(): Promise<Buffer> {
    if (this.capture.kind === 'png') return Promise.resolve(this.capture.bytes);
    this.#encoded ??= encodePng(this.capture.image);
    return this.#encoded;
  }

  decode(): RawImage {
    if (this.capture.kind === 'rgba') return this.capture.image;
    if (this.#decoded === undefined) {
      try {
        this.#decoded = { image: decodePng(this.capture.bytes) };
      } catch (error) {
        this.#decoded = { error };
      }
    }
    if ('error' in this.#decoded) throw this.#decoded.error;
    return this.#decoded.image;
  }

  tryDecode(): RawImage | undefined {
    try {
      return this.decode();
    } catch {
      return undefined;
    }
  }

  equals(other: Shot): boolean {
    const [a, b] = [this.capture, other.capture];
    if (a.kind === 'png' && b.kind === 'png') return a.bytes.equals(b.bytes);
    const [x, y] = [this.tryDecode(), other.tryDecode()];
    return x !== undefined && y !== undefined && x.width === y.width && x.height === y.height && x.data.equals(y.data);
  }
}

export async function captureShot(adapter: Pick<DeviceAdapter, 'screenshot' | 'capture'>): Promise<Shot> {
  if (adapter.capture === undefined) return Shot.ofPng(nonEmpty(await adapter.screenshot()));
  const shot = await adapter.capture();
  return shot.kind === 'png' ? Shot.ofPng(nonEmpty(shot.bytes)) : Shot.of(shot);
}

/** Two empty buffers are equal: without this floor a dead device's captures would settle. */
function nonEmpty(bytes: Buffer): Buffer {
  if (bytes.length === 0) {
    throw new Error(
      'the device adapter returned an empty screenshot (0 bytes) — no frame can settle on nothing; ' +
        'DeviceAdapter.screenshot must throw on a failed capture instead (adapters/screenshot-bytes.ts)',
    );
  }
  return bytes;
}
