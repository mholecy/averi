import type { UiNode } from '../adapters/types.js';
import type { DrawOrder } from './draw-order.js';
import type { KeyboardCover, KeyboardReading } from './keyboard-cover.js';

/** `witnessed` is false for idb's band, read by its shape alone, which no guard acts on (docs/adr/0006). */
export type KeyboardLine = { readonly y: number; readonly witnessed: boolean };

export interface KeyboardPosition {
  /** `subject` exempts a node of idb's band from the band's line, not a WDA key from the reading's (docs/adr/0017). */
  line(subject?: UiNode, line?: KeyboardLine): KeyboardLine | undefined;
  readingLine(): Promise<KeyboardLine | undefined>;
  owns(node: UiNode): boolean;
}

export function coverLine(cover: KeyboardCover): KeyboardLine {
  return { y: cover.top.y, witnessed: true };
}

const higher = (a: KeyboardLine | undefined, b: KeyboardLine | undefined): KeyboardLine | undefined => (a === undefined ? b : b === undefined || a.y <= b.y ? a : b);

export function keyboardPosition(
  order: Pick<DrawOrder, 'keyboardBandTop' | 'ofKeyboardBand'>,
  reading?: Pick<KeyboardReading, 'ofKeyboard'> & Partial<Pick<KeyboardReading, 'cover' | 'corroborated'>>,
): KeyboardPosition {
  let asked: Promise<KeyboardLine | undefined> | undefined;
  const ask = async (): Promise<KeyboardLine | undefined> => {
    if (reading?.cover === undefined || reading.corroborated === undefined) return undefined;
    const cover = await reading.cover();
    if (cover === undefined || !(await reading.corroborated())) return undefined;
    return coverLine(cover);
  };
  return {
    line(subject, line) {
      const top = order.keyboardBandTop;
      const band: KeyboardLine | undefined = top === undefined || (subject !== undefined && order.ofKeyboardBand(subject)) ? undefined : { y: top, witnessed: false };
      return higher(line, band);
    },
    readingLine: () => (asked ??= ask()),
    owns: (node) => (reading?.ofKeyboard(node) ?? false) || order.ofKeyboardBand(node),
  };
}
