import { FIT_ROOM_PX } from './scroll-read.js';

/** `moved`: px the stroke carried the match's uncut side. */
export interface StrokeCarry {
  readonly drawn: number;
  readonly moved: number;
}

/** `room`: px left on the match's uncut side before it leaves the container. */
export interface Overshoot {
  readonly room: number;
  readonly drawn: number;
  readonly moved: number;
}

export interface AimAsk {
  readonly room: number;
  readonly next: number;
  readonly strokes: readonly StrokeCarry[];
}

/**
 * Stops when a stroke no longer than the next one already carried the match further than its room: another would only
 * cut the other side. The least carry counts, because a longer drag carries more. docs/adr/0021
 */
export function aimFloor({ room, next, strokes }: AimAsk): Overshoot | undefined {
  const short = strokes.filter((c) => c.drawn <= next + FIT_ROOM_PX);
  if (short.length === 0) return undefined;
  const least = short.reduce((a, b) => (b.moved < a.moved || (b.moved === a.moved && b.drawn < a.drawn) ? b : a));
  return room + FIT_ROOM_PX < least.moved ? { room, drawn: least.drawn, moved: least.moved } : undefined;
}
