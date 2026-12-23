import { INPUT_ROLE, type UiNode } from '../adapters/types.js';

/**
 * The mask characters, in two sets. BULLETS — • and ● — are written by a
 * mask and by almost nothing else; the rest — ∙ · and * — are masks too
 * (measured 2026-09-17, both platforms) but also ordinary text (a middle
 * dot in a name, an asterisk in a password). One owner for both, so the
 * whole-reading test below and the partial one cannot drift apart.
 */
const BULLETS = '•●';
const ALSO_MASKS = '∙·*';

const ALL_MASK = new RegExp(`^[${BULLETS}${ALSO_MASKS}]+$`);
const ANY_BULLET = new RegExp(`[${BULLETS}]`);
const NOT_BULLET = new RegExp(`[^${BULLETS}]`, 'g');

/**
 * A secure field's read-back: bullets only (• ● ∙ · or *), one per character.
 * uiautomator and WDA both expose a password field this way (measured
 * 2026-09-17, both platforms), so its CONTENT can never be compared — only its
 * length can. Tree vocabulary, so it lives with the tree (ARCHITECTURE.md §2,
 * UI tree).
 */
export const isMaskedValue = (observed: string): boolean => observed.length > 0 && ALL_MASK.test(observed);

/**
 * A reading with a • or ● ANYWHERE in it — a PARTLY masked one, such as
 * Android's show-the-last-character password field (`•••••t`), whose
 * content is not comparable either. Only the BULLETS set: `*` and `·` in a
 * plain reading are ordinary text, and counting them would turn a real
 * text mismatch into a lengths-only one.
 */
export const hasBullet = (observed: string): boolean => ANY_BULLET.test(observed);

/**
 * Whether `text` on `n` is an input's reading masked in part, which holds typed characters (ADR 0043, the A103 and A157
 * amendments): `hasBullet` but not `isMaskedValue` (Android's show-the-last-character `•••••t`; a whole mask `••••`
 * holds none), on an input (`INPUT_ROLE`) whose source does not say it is plain (types.ts#UiNode.secure true or absent;
 * a node that carries no `secure`, as node-words.ts#QuotedNode, is unknown) — whether the text is the value or a label
 * (an unlabelled Android EditText's label repeats its value). A bullet in any other node (a card row's `Visa ••••
 * 4321`) or in an input said plain is the app's own text. One half of `isMaskedReading`, the rule every exit that
 * prints or matches a node's text asks.
 */
export const isPartlyMaskedReading = (n: Pick<UiNode, 'role'> & { readonly secure?: boolean }, text: string): boolean =>
  n.role === INPUT_ROLE && n.secure !== false && hasBullet(text) && !isMaskedValue(text);

/**
 * `text` with every character that is no bullet a •, a • or ● kept: a masked reading (`isMaskedReading`) as a whole
 * mask, one • per UTF-16 unit, so its `length` — what a fill compares (interact/fill-landing.ts) — is kept.
 */
export const allBullets = (text: string): string => text.replace(NOT_BULLET, '•');

/**
 * What the reading tests ask of a node: a tree's node (types.ts#UiNode), or a quoted copy (node-words.ts#QuotedNode),
 * which carries no value nor secure mark, so no secure reading with no bullet.
 */
type ReadingNode = Pick<UiNode, 'role'> & Partial<Pick<UiNode, 'value' | 'secure' | 'placeholder' | 'maskChar'>>;

/**
 * Whether `text` is `n`'s reading: its value, or the same but for outer space — uiautomator's label is read trimmed
 * (adapters/android-tree-dialect.ts#trimOuter), its value as dumped, so a padded password (`text="hunter2 "`) reads
 * label `hunter2` — as node-words.ts's `ownTextOf` reads an input's own text.
 */
const isReading = (n: ReadingNode, text: string): boolean => typeof n.value === 'string' && text.trim() === n.value.trim();

/**
 * Whether `text` on `n` is a secure input's reading with no bullet (ADR 0043, the A189 amendment): an input
 * (`INPUT_ROLE`) its source says secure (types.ts#UiNode.secure `true`; unknown is not enough), `text` its reading —
 * its `value`, or a label that repeats it (an Android EditText with no content-desc), outer space aside (`isReading`) —
 * non-empty, holding no bullet (a reading with one is `isPartlyMaskedReading`'s, or a whole mask printed as read), and
 * not its own `placeholder` (WDA's `placeholderValue`, an empty field's). A reading of `*` or `·` alone is one too: a
 * mask or typed text, the dump does not say, and its bullets say the same length. A Material password field hidden
 * reads its plain text so (measured, the A163 amendment), and its hint while empty, which the dump does not tell apart
 * (A144); idb gives an empty secure field's placeholder as its value, named nowhere
 * (adapters/ios-tree-source.ts#idbSecure). A label that is not the reading (iOS's accessibility label, unless it equals
 * the reading) is the app's own words.
 */
export const isSecureReadingWithNoBullet = (n: ReadingNode, text: string): boolean =>
  n.role === INPUT_ROLE && n.secure === true && isReading(n, text) && text !== '' && !hasBullet(text) && text !== n.placeholder;

/**
 * Whether averi never prints `text` on `n` as read: an input's reading masked in part (`isPartlyMaskedReading`) or a
 * secure one with no bullet (`isSecureReadingWithNoBullet`), but not an empty field's placeholder that mixes words and
 * bullets (`PIN ••••`, `placeholderReadingOf` `empty`): text the source names as the app's. The one test (ADR 0043, the
 * A189 amendment): every exit that prints or matches a node's text asks it, and prints or matches such a reading as
 * `allBullets` of it, or says it by its length. The read tree keeps the reading as read.
 */
export const isMaskedReading = (n: ReadingNode, text: string): boolean =>
  (isPartlyMaskedReading(n, text) || isSecureReadingWithNoBullet(n, text)) && placeholderReadingOf(n, text) !== 'empty';

/**
 * What a secure input's reading that equals its own named placeholder says (ADR 0043, the A192 amendment). Where the
 * source says what it masks with (types.ts#UiNode.maskChar): `mask`, a placeholder of that character alone, which reads
 * the same under as many typed ones; `empty`, any other, which no typed text was seen to read as. Where it does not:
 * `text`, empty or holding that very text (a hidden Material field reads plain). Undefined, nothing claimed, for any other text: no
 * secure input, no placeholder named, or one that is a mask, whole or in part, of a source that does not say its own.
 */
export function placeholderReadingOf(n: ReadingNode, text: string | null): 'empty' | 'mask' | 'text' | undefined {
  if (n.role !== INPUT_ROLE || n.secure !== true || text === null || text !== n.placeholder || !isReading(n, text)) return undefined;
  const { maskChar } = n;
  if (maskChar !== undefined) return readsAsTyped(text, maskChar) ? 'mask' : 'empty';
  return isMaskedValue(text) || isPartlyMaskedReading(n, text) ? undefined : 'text';
}

/**
 * Whether a `placeholder` reads as so many typed characters may: made of the source's mask character alone, or, where
 * the source names none (types.ts#UiNode.maskChar), a mask of any (`isMaskedValue`).
 */
export const readsAsTyped = (placeholder: string, maskChar: string | undefined): boolean =>
  maskChar === undefined ? isMaskedValue(placeholder) : [...placeholder].every((c) => c === maskChar);

/**
 * What an assert that passes on `n`'s reading cannot tell (verify/assert.ts): `placeholderReadingOf`'s `text` or `mask`,
 * and `mask` too for a placeholder that is a mask of a source that names none.
 */
export function untoldReadingOf(n: ReadingNode): 'mask' | 'text' | undefined {
  const says = placeholderReadingOf(n, n.value ?? null);
  if (says !== undefined) return says === 'empty' ? undefined : says;
  const { value, placeholder } = n;
  const isPlaceholder = n.role === INPUT_ROLE && n.secure === true && typeof value === 'string' && value === placeholder;
  return isPlaceholder && readsAsTyped(value, n.maskChar) ? 'mask' : undefined;
}

/** What a reading equal to the placeholder may be where the tree cannot tell: an assert's and a fill's one wording. */
export const EMPTY_OR_THAT_TEXT = 'empty, or holding that very text';

/**
 * `text` on `n` as averi prints it: a masked reading (`isMaskedReading`) `allBullets`, its length kept; else as read.
 */
export function printedText(n: ReadingNode, text: string): string;
export function printedText(n: ReadingNode, text: string | null): string | null;
export function printedText(n: ReadingNode, text: string | null): string | null {
  return text !== null && isMaskedReading(n, text) ? allBullets(text) : text;
}

/**
 * `tree` as `ui_snapshot` prints it (ADR 0043, the A157 and A189 amendments): every node's label and value
 * `printedText` — an input's reading masked in part (Android's show-the-last-character `•••••t`) and a secure input's
 * reading with no bullet (a hidden Material password, an empty one's hint) all bullets; every other field, and the key
 * order, as read. A copy: the read tree is left as it is. `withNoBullet`: each printed node whose value was a secure
 * reading with no bullet (a label is one only when it repeats the value), in tree order, for the note that says so
 * (mcp/tool-text.ts#snapshotNote).
 */
export function maskedTree(read: UiNode): { readonly tree: UiNode; readonly withNoBullet: readonly UiNode[] } {
  const withNoBullet: UiNode[] = [];
  const print = (n: UiNode): UiNode => {
    const printed: UiNode = { ...n, label: printedText(n, n.label), value: printedText(n, n.value), children: [] };
    if (n.value !== null && isSecureReadingWithNoBullet(n, n.value)) withNoBullet.push(printed);
    return Object.assign(printed, { children: n.children.map(print) });
  };
  return { tree: print(read), withNoBullet };
}
