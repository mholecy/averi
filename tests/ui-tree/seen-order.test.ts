import { describe, expect, it } from 'vitest';
import { seenOrderOf } from '../../src/ui-tree/seen-order.js';
import { node } from '../helpers/fake.js';

// THE ORDER SEEN (ui-tree/seen-order.ts) read either way round: what the eyes saw of a node against a peer, from the
// node's side and from the peer's.
describe('seenOrderOf — either way round', () => {
  const field = node({ role: 'textfield', identifier: 'field' });
  const title = node({ role: 'text', identifier: 'title' });
  const other = node({ role: 'text', identifier: 'other' });

  it('over and under swap sides, their colours with them', () => {
    const seen = seenOrderOf(field, [{ peer: title, as: 'order', seen: 'over', overlap: '#111111', own: '#111111', other: '#222222' }]);
    expect(seen.between(field, title)).toEqual({ as: 'order', seen: 'over', overlap: '#111111', own: '#111111', other: '#222222' });
    expect(seen.between(title, field)).toEqual({ as: 'order', seen: 'under', overlap: '#111111', own: '#222222', other: '#111111' });
  });

  it("clear is the peer's nothing painted over the node — from the peer's side it says nothing", () => {
    const seen = seenOrderOf(field, [{ peer: title, as: 'margin', seen: 'clear', overlap: '#FFFFFF', beside: '#FFFFFF' }]);
    expect(seen.between(field, title)).toEqual({ as: 'margin', seen: 'clear', overlap: '#FFFFFF', beside: '#FFFFFF' });
    expect(seen.between(title, field)).toBeUndefined();
  });

  it('a peer read as its own wrapper is given for a reply to name: of that node only', () => {
    const over = { as: 'order', seen: 'over', overlap: '#111111', own: '#111111', other: '#FFFFFF' } as const;
    const wrapper = { peer: title, ...over, as: 'wrapper' } as const;
    const seen = seenOrderOf(field, [wrapper, { peer: other, ...over }]);
    expect(seen.ownWrappers(field)).toEqual([wrapper]);
    expect(seen.ownWrappers(title)).toEqual([]);
  });

  it('a pair not looked at: nothing', () => {
    const seen = seenOrderOf(field, [{ peer: title, as: 'margin', seen: 'clear', overlap: '#FFFFFF', beside: '#FFFFFF' }]);
    expect(seen.between(field, other)).toBeUndefined();
    expect(seen.between(title, other)).toBeUndefined();
  });
});
