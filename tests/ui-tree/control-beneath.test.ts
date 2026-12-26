import { describe, expect, it } from 'vitest';
import type { Rect, UiNode } from '../../src/adapters/types.js';
import { walkOf, type Placed } from '../../src/ui-tree/placed.js';
import { controlBeneath } from '../../src/ui-tree/reading-order.js';
import { node } from '../helpers/fake.js';

const SCREEN = { x: 0, y: 0, width: 400, height: 800 };
const SCREEN_AREA = SCREEN.width * SCREEN.height;
const button = (identifier: string, rect: Rect, over: Partial<UiNode> = {}): UiNode => node({ role: 'button', identifier, rect, ...over });
const ROW = { x: 0, y: 100, width: 400, height: 100 };
const ON_ROW = { x: 300, y: 120, width: 80, height: 40 };

interface Chrome { ancestry?: boolean; contentFrom?: number; bottomChrome?: string[] }

function beneath(listed: UiNode[], { ancestry = false, contentFrom = 0, bottomChrome = [] }: Chrome = {}): string | undefined {
  const order = walkOf(node({ role: 'other', rect: SCREEN, readingOrder: true, children: listed }));
  const placed = (id: string): Placed => order.find((p) => p.node.identifier === id)!;
  return controlBeneath(order, placed('on'), { ancestry, contentFrom, bottomChrome: new Set(bottomChrome.map(placed)) }, SCREEN_AREA)?.node.identifier ?? undefined;
}

describe('controlBeneath: the control a control listed before it lies whole on', () => {
  const on = button('on', ON_ROW);
  const row = button('row', ROW);

  it('names it', () => {
    expect(beneath([on, row])).toBe('row');
  });

  it.each<[string, UiNode[]]>([
    ['one listed before', [row, on]],
    ['one that holds only a part', [on, button('row', { ...ROW, width: 350 })]],
    ['one that starts at the same top', [on, button('row', { ...ROW, y: ON_ROW.y })]],
    ['no control', [on, node({ role: 'text', identifier: 'row', rect: ROW })]],
    ['one as large as the screen', [on, button('row', SCREEN)]],
    ['one right at the screen-sized bound', [on, button('row', { x: 0, y: 0, width: 400, height: 720 })]],
  ])('not %s', (_, listed) => {
    expect(beneath(listed)).toBeUndefined();
  });

  it('one just under the screen-sized bound still counts', () => {
    expect(beneath([on, button('row', { x: 0, y: 0, width: 400, height: 719 })])).toBe('row');
  });

  it('what is listed between the two must lie on it too', () => {
    const icon = node({ role: 'image', identifier: 'icon', rect: { x: 10, y: 110, width: 20, height: 20 } });
    const elsewhere = node({ role: 'text', identifier: 'elsewhere', rect: { x: 0, y: 300, width: 100, height: 20 } });
    expect(beneath([on, icon, row])).toBe('row');
    expect(beneath([on, elsewhere, row])).toBeUndefined();
    expect(beneath([on, icon, elsewhere, row])).toBeUndefined();
    expect(beneath([elsewhere, on, row])).toBe('row');
  });

  it('asks it of a control alone, in a flat list, clear of the bars', () => {
    expect(beneath([node({ role: 'text', identifier: 'on', rect: ON_ROW }), row])).toBeUndefined();
    expect(beneath([on, row], { ancestry: true })).toBeUndefined();
    expect(beneath([on, row], { contentFrom: 1 })).toBe('row');
    expect(beneath([on, row], { contentFrom: 2 })).toBeUndefined();
    expect(beneath([on, row], { bottomChrome: ['on'] })).toBeUndefined();
    expect(beneath([on, row], { bottomChrome: ['row'] })).toBeUndefined();
  });
});
