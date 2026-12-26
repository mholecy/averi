import type { Rect, UiNode } from '../adapters/types.js';
import { rectText } from '../ui-tree/geometry.js';
import { coverText, nodeText } from '../ui-tree/node-words.js';
import { cannotHide, type KeyboardRemedy } from '../ui-tree/soft-keyboard.js';
import { coverClause } from '../ui-tree/cover.js';
import { noScrollRemedyText, presentedOr, presentedRemedy } from '../ui-tree/remedy-text.js';
import { outsideItsScrollView, type PixelStanding, type Remedy } from '../ui-tree/standing.js';
import { systemBarName } from '../ui-tree/system-bar.js';

/** Not the tap guard's advice: before an assert no guard taps, so the author has to hide the keyboard. */
export const keyboardOver = (rect: Rect, keyboard: Rect, remedy: KeyboardRemedy): string => `${keyboardCovers(rect, keyboard)} — ${hideKeyboard(remedy)}`;

const keyboardCovers = (rect: Rect, keyboard: Rect): string => `the soft keyboard covers the element (element ${rectText(rect)}, keyboard ${rectText(keyboard)})`;

const hideKeyboard = ({ dismissal, advice }: KeyboardRemedy): string =>
  dismissal === 'back'
    ? 'dismiss it (e.g. `dismissKeyboard: true` on the fill, or press back) and re-run'
    : 'hide it first and re-run (in a flow: a tap: step on an element that hides it, such as the screen title, ' +
      `before this assert, or \`dismissKeyboard: true\` on a fill that leaves it up); ${cannotHide(advice)}`;

export function pixelMissText(standing: Exclude<PixelStanding, { readonly kind: 'reachable' }>, element: UiNode, keyboard: KeyboardRemedy): string {
  const at = `(element ${rectText(element.rect)}`;
  switch (standing.kind) {
    case 'offScreen': {
      if (outsideItsScrollView(standing)) {
        const view = nodeText(standing.scroller);
        const where = standing.sliver === undefined ? `${OUTSIDE_ITS_SCROLL_VIEW} ${view} ${at}` : `${TOO_THIN_IN_ITS_SCROLL_VIEW} ${view} ${at}, drawn ${rectText(standing.sliver)}`;
        return `${where}, screen ${rectText(standing.box)}) — ${presentedOr(standing.remedy, 'pixel', () => 'scroll it into view: scroll_until the element first and re-run')}`;
      }
      const where = standing.sliver === undefined ? `${OFF_THE_SCREEN} ${at}` : `${TOO_THIN_ON_THE_SCREEN} ${at}, on the screen ${rectText(standing.sliver)}`;
      return `${where}, screen ${rectText(standing.box)}) — ${presentedOr(standing.remedy, 'pixel', () => 'scroll it on-screen: scroll_until the element first and re-run')}`;
    }
    case 'underKeyboard':
      // No presented remedy reaches here today: idb's band is found only in a flat list, which holds no presented
      // screen. The type allows it.
      return `${keyboardCovers(element.rect, standing.band)} — ${presentedOr(standing.remedy, 'pixel', () => hideKeyboard(keyboard))}`;
    case 'systemBar': {
      const bar = systemBarName(standing.bar.edge);
      return `the ${bar} is drawn over the element ${at}, ${bar} ${rectText(standing.band)}) — ${coverRemedy(standing.remedy)}`;
    }
    case 'cut': {
      const cut = `the element may be cut at the navigation bar ${at}, navigation bar from y ${standing.bar.top}): it ends on the bar's top edge, as its scroll container ${rectText(standing.container)} does, so the crop may read only what shows of it`;
      return `${cut} — ${presentedOr(standing.remedy, 'pixel', () => 'scroll it up: scroll_until the element with `fully: true` first and re-run')}`;
    }
    case 'covered': {
      return `${coverText(standing.cover.node, standing.cover.reach)} ${coverClause(standing.cover, { of: 'pixel', at: `${at})` })} — ${coverRemedy(standing.remedy)}`;
    }
    default: {
      // An unworded kind must not read as nothing over the element.
      const unworded: never = standing;
      throw new Error(`pixel assert: a standing ${(unworded as { kind: string }).kind} with no sentence`);
    }
  }
}

export const OFF_THE_SCREEN = 'nothing of the element lies on the screen';

export const TOO_THIN_ON_THE_SCREEN = 'only a sliver of the element lies on the screen, too thin to measure';

export const OUTSIDE_ITS_SCROLL_VIEW = 'nothing of the element is drawn: it lies outside its scroll view';

export const TOO_THIN_IN_ITS_SCROLL_VIEW = 'only a sliver of the element is drawn, too thin to measure: the rest lies outside its scroll view';

const coverRemedy = (remedy: CoverRemedy): string => {
  const scroll = 'the capture would show it, not the element; scroll_until the element with `fully: true` first and re-run';
  switch (remedy.of) {
    case 'presented':
      return `the capture would show it, not the element; ${presentedRemedy('pixel', remedy.layer)}`;
    case 'fixed':
      return FIXED_REMEDY[remedy.what];
    case 'pinned':
    case 'stuck':
      return `${scroll} — or, if no scroll moves it out from under that, ${CLEAR_CHILD}`;
    case 'scroll':
      return scroll;
    case 'unordered':
    case 'seenOver':
    case 'bothPinned':
      return `the capture ${remedy.of === 'unordered' ? 'may' : 'would'} show it, not the element; ${noScrollRemedyText(remedy, 'pixel')}`;
  }
};

type CoverRemedy = Extract<PixelStanding, { readonly kind: 'systemBar' | 'covered' }>['remedy'];

const CLEAR_CHILD = 'assert something in it that lies clear of that';

const FIXED_REMEDY: Record<Extract<Remedy, { of: 'fixed' }>['what'], string> = {
  root: `that is content drawn over the root's background, which the capture would show, not the root; no scroll moves it — ${CLEAR_CHILD}`,
  screen: `the capture would show it, not the element — ${CLEAR_CHILD}; no scroll moves the screen itself out from under it`,
  header: `the capture would show it, not the element — ${CLEAR_CHILD} (its title, say); no scroll moves an element laid from the screen's top edge out from under it`,
  footer: `the capture would show it, not the element — ${CLEAR_CHILD} (its content above the bar, say); no scroll moves an element laid to the screen's bottom edge out from under it`,
};
