import type { Point, Rect, UiNode } from '../../src/adapters/types.js';
import { FakeAdapter, node } from './fake.js';

/**
 * As uiautomator reports a RecyclerView / LazyColumn: a row is in the tree only while it intersects the container, with
 * its bounds cut to it. A stroke that touches down outside the container moves nothing.
 */
export class LazyList extends FakeAdapter {
  offset: number;

  constructor(
    readonly labels: readonly string[],
    readonly rowHeight: number,
    readonly container: Rect,
    opts: {
      offset?: number;
      screen?: { width: number; height: number };
      carry?: (travel: number, durationMs: number | undefined) => number;
      dragSpeed?: number;
    } = {},
  ) {
    super({ s: node({ role: 'container' }) }, 's');
    this.offset = opts.offset ?? 0;
    this.dragSpeed = opts.dragSpeed;
    this.screenSize = opts.screen ?? { width: 1080, height: 2220 };
    this.carry = opts.carry ?? (() => 1);
  }

  readonly dragSpeed: number | undefined;
  moves: number[] = [];
  private readonly screenSize: { width: number; height: number };
  private readonly carry: (travel: number, durationMs: number | undefined) => number;

  get maxOffset(): number {
    return Math.max(0, this.labels.length * this.rowHeight - this.container.height);
  }

  rowRect(label: string): Rect {
    const i = this.labels.indexOf(label);
    return { x: 0, y: this.container.y + i * this.rowHeight - this.offset, width: this.container.width, height: this.rowHeight };
  }

  override async viewport() {
    return this.screenSize;
  }

  override async uiTree(): Promise<UiNode> {
    const top = this.container.y;
    const bottom = top + this.container.height;
    const rows: UiNode[] = [];
    for (const label of this.labels) {
      const r = this.rowRect(label);
      if (r.y + r.height <= top || r.y >= bottom) continue;
      const y = Math.max(r.y, top);
      const height = Math.min(r.y + r.height, bottom) - y;
      rows.push(node({ role: 'text', label, rect: { x: r.x, y, width: r.width, height } }));
    }
    const { width, height } = this.screenSize;
    return node({
      role: 'container',
      rect: { x: 0, y: 0, width, height },
      children: [
        node({ role: 'text', label: 'Header', rect: { x: 0, y: 0, width, height: top } }),
        node({ role: 'container', identifier: 'list', rect: { ...this.container }, clipsDescendants: true, children: rows }),
      ],
    });
  }

  override async swipe(from: Point, to: Point, durationMs?: number): Promise<void> {
    await super.swipe(from, to, durationMs);
    const c = this.container;
    const inside = from.x >= c.x && from.x < c.x + c.width && from.y >= c.y && from.y < c.y + c.height;
    if (!inside) return;
    const travel = from.y - to.y;
    const moved = travel * this.carry(Math.abs(travel), durationMs);
    const before = this.offset;
    this.offset = Math.min(this.maxOffset, Math.max(0, Math.round(this.offset + moved)));
    this.moves.push(this.offset - before);
  }
}

/**
 * The finger's travel plus AOSP OverScroller's spline fling, 2140·(0.35·v/2140)^1.736 px at v px/s at the Pixel_3a's
 * density. It overestimates: 1332 px in 300 ms gives about 2560 px, measured 2190.
 */
export const flingCarry = (travel: number, durationMs: number | undefined): number => {
  if (travel === 0) return 1;
  const v = travel / ((durationMs ?? 300) / 1000);
  return (travel + 2140 * ((0.35 * v) / 2140) ** 1.736) / travel;
};
