import { describe, expect, it, vi } from 'vitest';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { IPHONE, judged, list, sheet } from '../helpers/presented-trees.js';

describe('a target’s facts are built once per node and draw order', () => {
  it('every question about one node asks the presentation over it once; another node is asked its own', () => {
    const { row, title, layer: beneath } = list();
    const { layer } = sheet();
    const order = drawOrder(judged(beneath, layer));
    const over = vi.spyOn(order.presentation, 'over');
    order.exposure(row, IPHONE);
    order.coversOf(row, row.rect);
    order.presentedOver(row);
    order.presentedAt(row, { x: 201, y: 726 });
    order.paintsOver(row, row.rect);
    expect(over.mock.calls.map(([n]) => n)).toEqual([row]);
    order.exposure(title, IPHONE);
    expect(over.mock.calls.map(([n]) => n)).toEqual([row, title]);
  });
});
