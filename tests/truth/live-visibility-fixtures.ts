import type { LabState, Stroke, TargetTruth } from '../../scripts/truth/schema.js';

// The iPhone 17, in points.

export const SCREEN = { x: 0, y: 0, width: 402, height: 874 };
export const at = 1;

export function state(over: Partial<LabState> = {}): LabState {
  return {
    cell: 'c',
    ready: true,
    screen: SCREEN,
    scale: 3,
    frames: { T: { x: 51, y: -2, width: 300, height: 64 } },
    events: [],
    safeArea: { top: 62, left: 0, bottom: 34, right: 0 },
    scrollViews: { page: SCREEN },
    offsets: { page: 382 },
    strokes: [],
    ...over,
  };
}
export const stroke = (from: number, to: number, view = 'page'): Stroke => ({ view, from, to, at });

export const c = { tag: 'T', view: 'page', fully: false, platform: 'ios' as const };
export const reached = state({ frames: { T: { x: 51, y: 300, width: 300, height: 64 } }, offsets: { page: 80 }, strokes: [stroke(382, 80)], events: [{ kind: 'tap', tag: 'T', at }] });

const list = { x: 0, y: 220, width: 1080, height: 2000 };
export const android = (over: Partial<LabState>): LabState => state({ screen: { x: 0, y: 0, width: 1080, height: 2220 }, scale: 1, safeArea: { top: 66, left: 0, bottom: 0, right: 0 }, scrollViews: { list }, ...over });

export const notFoundAfter = (swipes: number, cause: string) => `ERROR scroll_until id:"lab.scroll-top-edge-end.absent" failed after ${swipes} swipes (${cause}) — element never appeared in the tree`;

export const longList = (over: Partial<LabState> = {}) => {
  const offset = over.offsets?.list ?? 0;
  return state({ frames: { L: { x: 0, y: 62 + 1920 - offset, width: 402, height: 64 } }, scrollViews: { list: { x: 0, y: 62, width: 402, height: 812 } }, offsets: undefined, ...over });
};

export const targetOf = (over: Partial<TargetTruth>): TargetTruth => ({ tag: 'T', id: 'lab.c.T', color: '#000000', declared: 'open', frame: { x: 51, y: -2, width: 300, height: 64 }, reached: false, probe: [], drawn: 1, seen: '#000000', ...over });
