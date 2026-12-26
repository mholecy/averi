import { describe, expect, it } from 'vitest';
import { aimFloor, type StrokeCarry } from '../../src/interact/aim-floor.js';

const RUN_8: StrokeCarry[] = [
  { drawn: 142, moved: 135 },
  { drawn: 188, moved: 198 },
  { drawn: 89, moved: 76 },
  { drawn: 51, moved: 33 },
  { drawn: 48, moved: 27 },
  { drawn: 48, moved: 27 },
];
/** The last two strokes of run 0 in tests/fixtures/d68-b10-recycler-convergence.json. */
const RUN_0_TAIL: StrokeCarry[] = [
  { drawn: 48, moved: 24 },
  { drawn: 48, moved: 27 },
];

describe('aimFloor: the stop when the shortest measured stroke would carry the match past the room left', () => {
  it('run 8: 15 px of room, the 48-px strokes carried it 27 — the stop, with what it was judged on', () => {
    expect(aimFloor({ room: 15, next: 48, strokes: RUN_8 })).toEqual({ room: 15, drawn: 48, moved: 27 });
  });

  it('the least carry of the strokes no longer than the next is the one judged: run 0, 24 px of room, carried 24 and 27 — no stop (one more could land it within a pixel)', () => {
    expect(aimFloor({ room: 24, next: 48, strokes: RUN_0_TAIL })).toBeUndefined();
    expect(aimFloor({ room: 22, next: 48, strokes: RUN_0_TAIL })).toEqual({ room: 22, drawn: 48, moved: 24 });
  });

  it('the boundary, within a pixel: room + 1 must be under the carry', () => {
    expect(aimFloor({ room: 25, next: 48, strokes: [{ drawn: 48, moved: 27 }] })).toEqual({ room: 25, drawn: 48, moved: 27 });
    expect(aimFloor({ room: 26, next: 48, strokes: [{ drawn: 48, moved: 27 }] })).toBeUndefined();
  });

  it('no measured stroke: no stop', () => {
    expect(aimFloor({ room: 0, next: 48, strokes: [] })).toBeUndefined();
  });

  it('only strokes no longer than the next (within a pixel) count: a longer one says nothing of a shorter one', () => {
    expect(aimFloor({ room: 15, next: 48, strokes: RUN_8.slice(0, 4) })).toBeUndefined();
    expect(aimFloor({ room: 15, next: 48, strokes: [{ drawn: 49, moved: 27 }] })).toEqual({ room: 15, drawn: 49, moved: 27 });
    expect(aimFloor({ room: 15, next: 48, strokes: [{ drawn: 50, moved: 27 }] })).toBeUndefined();
    expect(aimFloor({ room: 15, next: 60, strokes: [{ drawn: 50, moved: 27 }] })).toEqual({ room: 15, drawn: 50, moved: 27 });
  });

  it('of several short ones, the least carry; on a tie, the shorter stroke', () => {
    expect(aimFloor({ room: 10, next: 48, strokes: [{ drawn: 48, moved: 27 }, { drawn: 40, moved: 20 }, { drawn: 48, moved: 24 }] })).toEqual({ room: 10, drawn: 40, moved: 20 });
    expect(aimFloor({ room: 10, next: 48, strokes: [{ drawn: 48, moved: 20 }, { drawn: 40, moved: 20 }] })).toEqual({ room: 10, drawn: 40, moved: 20 });
    expect(aimFloor({ room: 10, next: 48, strokes: [{ drawn: 40, moved: 20 }, { drawn: 48, moved: 20 }] })).toEqual({ room: 10, drawn: 40, moved: 20 });
    expect(aimFloor({ room: 22, next: 48, strokes: [{ drawn: 48, moved: 20 }, { drawn: 40, moved: 27 }] })).toBeUndefined();
  });
});
