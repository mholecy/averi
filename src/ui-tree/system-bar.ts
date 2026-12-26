import type { Point } from '../adapters/types.js';
import type { SystemBar } from './standing.js';

const SYSTEM_BAR_WORDS: Readonly<Record<SystemBar['edge'], { readonly name: string; readonly pinned: string }>> = {
  top: { name: 'status bar', pinned: 'it is pinned under the status bar (a layout that does not keep clear of it?)' },
  bottom: { name: 'navigation bar', pinned: 'it is pinned under the navigation bar (a layout that does not keep clear of it?)' },
};

export const systemBarName = (edge: SystemBar['edge']): string => SYSTEM_BAR_WORDS[edge].name;

export const pinnedUnder = (edge: SystemBar['edge']): string => SYSTEM_BAR_WORDS[edge].pinned;

const bandText = (bar: SystemBar): string => (bar.edge === 'top' ? `in the top ${bar.bottom} of the screen` : `from y ${bar.top} to the bottom of the screen`);

export const underSystemBar = (at: Point, bar: SystemBar): string => {
  const name = systemBarName(bar.edge);
  return `under the ${name} at (${at.x},${at.y}), ${bandText(bar)} (tree units), where a tap goes to the ${name}`;
};

export const partlyUnderSystemBar = (bar: SystemBar): string => `partly under the ${systemBarName(bar.edge)}, ${bandText(bar)} (tree units)`;
