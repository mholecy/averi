import { describe, expectTypeOf, it } from 'vitest';
import type { FillOptions } from '../../src/interact/fill.js';
import type { ScrollOptions } from '../../src/interact/scroll.js';
import type { TapOptions } from '../../src/interact/tap.js';
import type { Eyes, OrderEyes } from '../../src/ui-tree/eyes.js';

/** Type-level only: npm run lint fails on an optional eyes, the run never does (ADR 0024). */
describe('the verbs that ask the eyes require them (A30)', () => {
  it('tap: the order question', () => {
    expectTypeOf<TapOptions['eyes']>().toEqualTypeOf<OrderEyes>();
  });

  it('fill: the order question, as its focus tap asks it', () => {
    expectTypeOf<FillOptions['eyes']>().toEqualTypeOf<OrderEyes>();
  });

  it('scroll_until: both questions', () => {
    expectTypeOf<ScrollOptions['eyes']>().toEqualTypeOf<Eyes>();
  });
});
