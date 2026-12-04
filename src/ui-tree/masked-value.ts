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
 * that repeats it, as an unlabelled Android EditText's label does. A bullet in any other node (a card row's `Visa ••••
 * 4321`) or in an input said plain is the app's own text. One rule, whether a sentence says the text by its length or
 * the tree prints it as bullets (`allBullets`).
 */
export const isPartlyMaskedReading = (n: Pick<UiNode, 'role'> & { readonly secure?: boolean }, text: string): boolean =>
  n.role === INPUT_ROLE && n.secure !== false && hasBullet(text) && !isMaskedValue(text);

/**
 * `text` with every character that is no bullet a •, a • or ● kept: a reading masked in part as a whole mask, one • per
 * UTF-16 unit, so its `length` — what a fill compares (interact/fill-landing.ts) — is kept.
 */
export const allBullets = (text: string): string => text.replace(NOT_BULLET, '•');

/**
 * `tree` as `ui_snapshot` prints it (ADR 0043, the A157 amendment): every node's label and value that is an input's
 * reading masked in part (`isPartlyMaskedReading`: Android's show-the-last-character `•••••t`, and the same text as the
 * label of an EditText with no content-desc) `allBullets`; every other field, and the key order, as read. A copy: the
 * read tree is left as it is.
 */
export function maskedTree(tree: UiNode): UiNode {
  const shown = (text: string | null) => (text !== null && isPartlyMaskedReading(tree, text) ? allBullets(text) : text);
  return { ...tree, label: shown(tree.label), value: shown(tree.value), children: tree.children.map(maskedTree) };
}
