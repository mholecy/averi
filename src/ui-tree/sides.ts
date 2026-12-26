import type { Edge } from './geometry.js';

/** A `scroll_until` direction is where the content lies, a swipe's where the finger travels. */
export type Direction = 'up' | 'down' | 'left' | 'right';

export interface SideWords {
  readonly reveals: Direction;
  readonly past: string;
  readonly lies: string;
}

export const SIDES: Readonly<Record<Edge, SideWords>> = {
  top: { reveals: 'up', past: 'above', lies: 'above' },
  bottom: { reveals: 'down', past: 'below', lies: 'below' },
  left: { reveals: 'left', past: 'left of', lies: 'to the left' },
  right: { reveals: 'right', past: 'right of', lies: 'to the right' },
};

export const clippedOutText = (sides: readonly Edge[]): string => `clipped out ${sides.map((side) => SIDES[side].past).join(' or ')} its scroll container`;

export const revealText = (side: Edge): string => `scroll_until it with direction: "${SIDES[side].reveals}"`;
