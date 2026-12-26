import { isTyped, type TypedPresentationKind } from '../adapters/types.js';
import { layerLabelWords } from './node-words.js';
import type { MarkedLayer } from './presentation.js';
import type { NoScrollRemedy, Remedy, RemedyCase } from './standing.js';

export type RemedyPurpose = 'touch' | 'pixel';

const pronoun = (purpose: RemedyPurpose): 'it' | 'the element' => (purpose === 'touch' ? 'it' : 'the element');

export function presentedOr<R extends Exclude<Remedy, { readonly of: 'presented' }>>(
  remedy: RemedyCase<'presented'> | R,
  purpose: RemedyPurpose,
  otherwise: (remedy: R) => string,
): string {
  return remedy.of === 'presented' ? presentedRemedy(purpose, remedy.layer) : otherwise(remedy);
}

interface TypedWords {
  readonly article: string;
  readonly noun: string;
}
const TYPED_WORDS: Readonly<Record<TypedPresentationKind, TypedWords>> = {
  alert: { article: 'an', noun: 'alert' },
  actionSheet: { article: 'an', noun: 'action sheet' },
  popover: { article: 'a', noun: 'popover' },
  dialog: { article: 'a', noun: 'dialog' },
};
const typedWords = (layer: MarkedLayer | undefined): TypedWords | undefined => (layer === undefined || !isTyped(layer.kind) ? undefined : TYPED_WORDS[layer.kind]);

/** No parenthesis inside: a miss's note already sits in one. */
export const presentedLayerName = (layer: MarkedLayer | undefined): string => {
  if (layer?.kind === 'backdrop') return BACKDROP;
  const typed = typedWords(layer);
  return typed === undefined ? 'a sheet or modal' : `${typed.article} ${typed.noun}${layer?.label ? ` ${layerLabelWords(layer.label)}` : ''}`;
};

/**
 * An overlay that lets touches through has the same tree as a menu's backdrop, hence the way out in the words (ADR
 * 0018).
 */
const BACKDROP = "a menu's backdrop";
const backdropEvidence = (layer: MarkedLayer): string =>
  `an empty element the tree lists over the whole screen, ${layer.listedAhead === true ? 'before' : 'after'} the screen's content`;

/** The way out sits in a parenthesis, so what a caller appends follows the refusal's own clause. */
const backdropRemedy = (purpose: RemedyPurpose, wayOut: string, layer: MarkedLayer): string => {
  const what = pronoun(purpose);
  return (
    `${BACKDROP} is presented over ${what} (${backdropEvidence(layer)}) — close it first ` +
  `(if a screenshot shows no menu up, the backdrop is an overlay that lets touches through: ${wayOut}); no scroll moves ${what} out from under that backdrop`
  );
};

export const presentedRemedy = (purpose: RemedyPurpose, layer?: MarkedLayer): string => {
  if (layer?.kind === 'backdrop') return backdropRemedy(purpose, purpose === 'touch' ? 'tap the target by its coordinates (its centre from ui_snapshot)' : 'judge the element on that screenshot', layer);
  const what = pronoun(purpose);
  const typed = typedWords(layer);
  return typed !== undefined
    ? `${typed.article} ${typed.noun} is presented over ${what}${layer?.label ? ` (${layerLabelWords(layer.label)})` : ''} — close it first`
    : `a screen is presented over ${what} (a modal or a sheet) — close it first; no scroll moves ${what} out from under that screen`;
};

export const presentedStop = (layer?: MarkedLayer): string => {
  if (layer?.kind === 'backdrop') return `${backdropRemedy('touch', 'swipe, then tap the target, by coordinates', layer)}, and a swipe on it may close the menu`;
  const typed = typedWords(layer);
  return `${presentedRemedy('touch', layer)}, ${typed === undefined ? 'and a swipe on it may dismiss it' : `and a swipe would land on the ${typed.noun}`}`;
};

export const orderRemedyText = (remedy: RemedyCase<'unordered' | 'seenOver'>, purpose: RemedyPurpose): string => {
  if (remedy.of === 'seenOver')
    return purpose === 'touch'
      ? 'if it is a menu or a popover, close it first; no scroll moves it out from under it'
      : 'if it is a menu or a popover, close it first; else assert something in the element that lies clear of it';
  const look = remedy.why === undefined ? 'see a screenshot' : `a screenshot could not tell either (${remedy.why})`;
  return purpose === 'touch'
    ? `no scroll tells which is on top: ${look} — if the other is drawn over it (a menu, a popover), close it first; if it is the one on top, tap it by coordinates`
    : `no scroll tells which is on top: ${look} — if the other is drawn over the element (a menu, a popover), close it first; if the element is the one on top, assert something in it that lies clear of the other`;
};

const PINNED_TOUCH = 'no scroll moves it out from under that: neither lies in a scroll view — if it is a menu or a popover, close it first;';

export const bothPinnedRemedyText = (purpose: RemedyPurpose): string =>
  purpose === 'pixel'
    ? 'no scroll moves the element out from under that: neither lies in a scroll view — if it is a menu or a popover, close it first; else assert something in the element that lies clear of it'
    : `${PINNED_TOUCH} if a screenshot shows this element on top, tap it by coordinates`;

/**
 * The dump cannot tell a cut control from a whole one that thin, and a tap on a cut strip is what the refusal prevents.
 */
export const cutPinnedRemedyText = ({ under }: RemedyCase<'bothPinned'>): string =>
  `${PINNED_TOUCH} only if a screenshot shows it whole — a control that thin laid flush against that ${under.role} — tap it by coordinates`;

export const noScrollRemedyText = (remedy: NoScrollRemedy, purpose: RemedyPurpose): string =>
  remedy.of === 'bothPinned' ? bothPinnedRemedyText(purpose) : orderRemedyText(remedy, purpose);
