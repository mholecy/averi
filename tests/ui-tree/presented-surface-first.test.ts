import { describe, expect, it } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { node } from '../helpers/fake.js';
import { judged, list, rect, sheet } from '../helpers/presented-trees.js';

/** On a tree whose source judged presented layers the presentation reads no role of a later node, and the rows do. */
const unjudgeable = (n: UiNode, asked: string): { readonly node: UiNode; readonly arm: () => void } => {
  let armed = false;
  const role = n.role;
  Object.defineProperty(n, 'role', {
    get: () => {
      if (armed) throw new Error(asked);
      return role;
    },
  });
  return { node: n, arm: () => (armed = true) };
};

describe('presentedOver — the cheap surface test before the rows', () => {
  it('a node drawn after the target that is no presented surface is never judged by the rows', () => {
    const { row, layer } = list();
    const later = unjudgeable(node({ role: 'container', rect: rect(0, 650, 402, 150) }), 'the rows judged a node that is no presented surface');
    const order = drawOrder(judged(layer, later.node));
    later.arm();
    expect(order.presentedOver(row)).toBeUndefined();
    expect(order.presentedAt(row, { x: 201, y: 726 })).toBeUndefined();
  });

  it('a presented surface is still judged by the rows: the sheet’s button over a row is named, its form — a scroll view the rows excuse — is not', () => {
    const { row, layer: beneath } = list();
    const { addPhone, layer } = sheet();
    const order = drawOrder(judged(beneath, layer));
    expect(order.presentedOver(row)).toBe(addPhone);
    expect(order.presentedAt(row, { x: 201, y: 500 })).toBe(layer);
  });
});
