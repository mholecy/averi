import { INPUT_ROLE, type UiNode } from '../adapters/types.js';

/** ∙ · and * mask too but are also ordinary text; • and ● are written by almost nothing else. */
const BULLETS = '•●';
const ALSO_MASKS = '∙·*';

const ALL_MASK = new RegExp(`^[${BULLETS}${ALSO_MASKS}]+$`);
const ANY_BULLET = new RegExp(`[${BULLETS}]`);
const NOT_BULLET = new RegExp(`[^${BULLETS}]`, 'g');

export const isMaskedValue = (observed: string): boolean => observed.length > 0 && ALL_MASK.test(observed);

/** Android's password field shows the last typed character: `•••••t`. */
export const hasBullet = (observed: string): boolean => ANY_BULLET.test(observed);

/**
 * Any text of the input, not its value alone: an unlabelled Android EditText's label repeats its value (docs/adr/0043).
 */
export const isPartlyMaskedReading = (n: Pick<UiNode, 'role'> & { readonly secure?: boolean }, text: string): boolean =>
  n.role === INPUT_ROLE && n.secure !== false && hasBullet(text) && !isMaskedValue(text);

/** One • per UTF-16 unit, so the `length` is kept. */
export const allBullets = (text: string): string => text.replace(NOT_BULLET, '•');

type ReadingNode = Pick<UiNode, 'role'> & Partial<Pick<UiNode, 'value' | 'secure' | 'placeholder' | 'maskChar'>>;

/** uiautomator's label is read trimmed, its value as dumped. */
const isReading = (n: ReadingNode, text: string): boolean => typeof n.value === 'string' && text.trim() === n.value.trim();

/** A hidden Material password field reads its plain text, with no bullet (docs/adr/0043). */
export const isSecureReadingWithNoBullet = (n: ReadingNode, text: string): boolean =>
  n.role === INPUT_ROLE && n.secure === true && isReading(n, text) && text !== '' && !hasBullet(text) && text !== n.placeholder;

/** An empty field's placeholder that mixes words and bullets (`PIN ••••`) is the app's text. */
export const isMaskedReading = (n: ReadingNode, text: string): boolean =>
  (isPartlyMaskedReading(n, text) || isSecureReadingWithNoBullet(n, text)) && placeholderReadingOf(n, text) !== 'empty';

/** What a reading equal to the field's own placeholder says; undefined claims nothing (docs/adr/0043). */
export function placeholderReadingOf(n: ReadingNode, text: string | null): 'empty' | 'mask' | 'text' | undefined {
  if (n.role !== INPUT_ROLE || n.secure !== true || text === null || text !== n.placeholder || !isReading(n, text)) return undefined;
  const { maskChar } = n;
  if (maskChar !== undefined) return readsAsTyped(text, maskChar) ? 'mask' : 'empty';
  return isMaskedValue(text) || isPartlyMaskedReading(n, text) ? undefined : 'text';
}

export const readsAsTyped = (placeholder: string, maskChar: string | undefined): boolean =>
  maskChar === undefined ? isMaskedValue(placeholder) : [...placeholder].every((c) => c === maskChar);

export function untoldReadingOf(n: ReadingNode): 'mask' | 'text' | undefined {
  const says = placeholderReadingOf(n, n.value ?? null);
  if (says !== undefined) return says === 'empty' ? undefined : says;
  const { value, placeholder } = n;
  const isPlaceholder = n.role === INPUT_ROLE && n.secure === true && typeof value === 'string' && value === placeholder;
  return isPlaceholder && readsAsTyped(value, n.maskChar) ? 'mask' : undefined;
}

export const EMPTY_OR_THAT_TEXT = 'empty, or holding that very text';

export function printedText(n: ReadingNode, text: string): string;
export function printedText(n: ReadingNode, text: string | null): string | null;
export function printedText(n: ReadingNode, text: string | null): string | null {
  return text !== null && isMaskedReading(n, text) ? allBullets(text) : text;
}

export function maskedTree(read: UiNode): { readonly tree: UiNode; readonly withNoBullet: readonly UiNode[] } {
  const withNoBullet: UiNode[] = [];
  const print = (n: UiNode): UiNode => {
    const printed: UiNode = { ...n, label: printedText(n, n.label), value: printedText(n, n.value), children: [] };
    if (n.value !== null && isSecureReadingWithNoBullet(n, n.value)) withNoBullet.push(printed);
    return Object.assign(printed, { children: n.children.map(print) });
  };
  return { tree: print(read), withNoBullet };
}
