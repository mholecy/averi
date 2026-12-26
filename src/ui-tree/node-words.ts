import { INPUT_ROLE, type Rect, type UiNode } from '../adapters/types.js';
import { charactersText } from '../util/count.js';
import { rectText, sameRect } from './geometry.js';
import { isMaskedReading } from './masked-value.js';

/** `ownText` is a flag, not the text: a quoted copy outlives the read its value belongs to. */
export interface QuotedNode extends Pick<UiNode, 'role' | 'label' | 'identifier' | 'rect'> {
  readonly ownText?: true;
}

export type NamedNode = QuotedNode | UiNode;

export type NamingPolicy = 'own-text' | 'every-label';

/**
 * Apart from `NamingPolicy` so that interact/resolve.ts#ResolveOptions cannot carry it into a list of other nodes (ADR
 * 0043).
 */
export type SubjectPolicy = 'subject';

export type TextPolicy = NamingPolicy | SubjectPolicy;

function ownTextOf(n: NamedNode, text: string | null): string | undefined {
  if (text === null) return undefined;
  if ('value' in n) {
    const own = n.role === INPUT_ROLE ? n.value?.trim() : undefined;
    return own && text.trim() === own ? own : undefined;
  }
  return n.ownText === true && text === n.label ? text.trim() || undefined : undefined;
}

export const quoted = (n: NamedNode): QuotedNode => {
  const { role, label, identifier, rect } = n;
  return { role, label, identifier, rect: { ...rect }, ...(ownTextOf(n, label) !== undefined && { ownText: true as const }) };
};

/**
 * An input labelled by its own text is said by that text's length, as it may be a password typed a moment ago (ADR
 * 0043); an assert's own subject only when masked.
 */
function textWords(n: NamedNode, text: string | null, policy: TextPolicy): { readonly words: string; readonly byLength: boolean } {
  if (policy === 'every-label') return { words: text === null ? 'null' : `<${charactersText(text.trim().length)}>`, byLength: true };
  if (policy === 'subject') {
    const byLength = text !== null && isMaskedReading(n, text);
    return { words: byLength ? `<${charactersText(text.length)}>` : JSON.stringify(text), byLength };
  }
  const own = ownTextOf(n, text);
  return own === undefined ? { words: JSON.stringify(text), byLength: false } : { words: `<its text, ${charactersText(own.length)}>`, byLength: true };
}

export const layerLabelWords = (label: string): string => JSON.stringify(label);

export const labelWords = (n: NamedNode): string => textWords(n, n.label, 'own-text').words;

export const subjectWords = (n: NamedNode, text: string | null): string => textWords(n, text, 'subject').words;

export function listedText(n: NamedNode, text: string | null, policy: TextPolicy = 'own-text'): string {
  const { words, byLength } = textWords(n, text, policy);
  return byLength ? `${words} at ${rectText(n.rect)}` : words;
}

export const nodeText = (n: NamedNode): string =>
  `${n.role}${n.label ? ` ${labelWords(n)}` : n.identifier ? ` id:${n.identifier}` : ''} (${rectText(n.rect)})`;

export const coverText = (cover: NamedNode, reach?: Rect): string =>
  reach === undefined || sameRect(reach, cover.rect) ? nodeText(cover) : `${nodeText(cover).slice(0, -1)}, reaching ${rectText(reach)})`;

export const outsideScrollViewText = (scroller: NamedNode, where = 'outside'): string => `${where} its scroll view ${nodeText(scroller)}`;

/** Not `nodeText`: replies quote this phrasing, and an agent may match on it. */
export const coverName = (cover: NamedNode): string => `${cover.role}${cover.label === null ? '' : ` ${listedText(cover, cover.label)}`}`;
