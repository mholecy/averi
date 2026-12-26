import { describe, expect, it } from 'vitest';
import { PersistentReadError, type UiNode } from '../../src/adapters/types.js';
import type { Condition } from '../../src/flow/config.js';
import { conditionStateRefs, describeCondition, evaluateCondition, type ConditionContext } from '../../src/flow/condition.js';
import { isBareTree } from '../../src/ui-tree/bare-tree.js';
import type { Verdict } from '../../src/ui-tree/verdict.js';
import { node, screen } from '../helpers/fake.js';
import { CallCancelledError } from '../../src/util/cancellation.js';

const VIEWPORT = { width: 1000, height: 2000 };

const BARE = (): UiNode => screen(node({ identifier: 'content', rect: { x: 0, y: 0, width: 1000, height: 2000 } }));
const RENDERED = (): UiNode =>
  screen(
    node({ identifier: 'content', rect: { x: 0, y: 0, width: 1000, height: 2000 } }),
    node({ role: 'text', label: 'Prehľad', identifier: 'title', rect: { x: 0, y: 100, width: 300, height: 40 } }),
  );

const ctx = (states: Record<string, Condition> = {}, onViewport?: () => void): ConditionContext => ({
  detectOf: (name) => {
    const detect = states[name];
    if (detect === undefined) throw new Error(`asked for state ${name}`);
    return detect;
  },
  viewport: async () => {
    onViewport?.();
    return VIEWPORT;
  },
});

const evaluate = (cond: Condition, tree: UiNode, c = ctx()) => evaluateCondition(cond, tree, c);

describe('the fixtures', () => {
  it('BARE is bare and RENDERED is not', () => {
    expect(isBareTree(BARE())).toBe(true);
    expect(isBareTree(RENDERED())).toBe(false);
  });
});

describe('a leaf: present and absent, on a rendered and on a bare tree', () => {
  const present = (id: string): Condition => ({ element: { id } });
  const absent = (id: string): Condition => ({ element: { id }, absent: true });

  it.each<[string, Condition, Verdict, Verdict]>([
    ['present, found', present('content'), 'yes', 'yes'],
    ['present, not found', present('modal'), 'no', 'unknown'],
    ['absent, visible', absent('content'), 'no', 'no'],
    ['absent, not in the tree', absent('modal'), 'yes', 'unknown'],
  ])('%s: rendered %s, bare %s', async (_, cond, onRendered, onBare) => {
    expect(await evaluate(cond, RENDERED())).toBe(onRendered);
    expect(await evaluate(cond, BARE())).toBe(onBare);
  });

  it('absent, in the tree but off the viewport: yes on a rendered tree, unknown on a bare one', async () => {
    const offscreen = node({ identifier: 'card', rect: { x: 0, y: -300, width: 100, height: 100 } });
    const rendered = RENDERED();
    rendered.children.push(offscreen);
    const bare = BARE();
    bare.children.push(structuredClone(offscreen));
    expect(await evaluate(absent('card'), rendered)).toBe('yes');
    expect(await evaluate(absent('card'), bare)).toBe('unknown');
  });

  describe('absent, a node off the screen size read earlier (an unfold, `wm size`)', () => {
    const UNFOLDED = { width: 2208, height: 1840 };
    const tree = (): UiNode =>
      node({
        role: 'container',
        rect: { x: 0, y: 0, ...UNFOLDED },
        children: [
          node({ role: 'text', label: 'Transfer', identifier: 'title', rect: { x: 40, y: 100, width: 400, height: 60 } }),
          node({ role: 'button', label: 'Pay', identifier: 'pay', rect: { x: 1300, y: 1500, width: 400, height: 120 } }),
        ],
      });
    const resized = (size: { width: number; height: number }, states: Record<string, Condition> = {}) => {
      const asked: boolean[] = [];
      const viewport = async (opts?: { fresh?: boolean }) => {
        asked.push(opts?.fresh === true);
        return opts?.fresh === true ? size : VIEWPORT;
      };
      return { asked, c: { ...ctx(states), viewport } };
    };

    it.each<[string, Condition]>([
      ['a leaf', absent('pay')],
      ['a state', { state: 'no_pay' }],
      ['an all', { all: [absent('pay'), present('title')] }],
      ['an any', { any: [present('modal'), absent('pay')] }],
    ])('%s holds only on the size read again, read once', async (_, cond) => {
      const states = { no_pay: absent('pay') };
      const unfolded = resized(UNFOLDED, states);
      expect(await evaluate(cond, tree(), unfolded.c)).toBe('no');
      const unchanged = resized(VIEWPORT, states);
      expect(await evaluate(cond, tree(), unchanged.c)).toBe('yes');
      for (const { asked } of [unfolded, unchanged]) expect(asked.filter((fresh) => fresh)).toHaveLength(1);
    });

    it.each<[string, Condition, Verdict]>([
      ['nothing found', absent('modal'), 'yes'],
      ['a condition another arm fails', { all: [absent('pay'), present('modal')] }, 'no'],
      ['a visible node', absent('title'), 'no'],
      ['an any that holds through another arm', { any: [{ all: [absent('pay'), present('modal')] }, present('title')] }, 'yes'],
    ])('%s reads no size again', async (_, cond, verdict) => {
      const { c, asked } = resized(UNFOLDED);
      expect(await evaluate(cond, tree(), c)).toBe(verdict);
      expect(asked).not.toContain(true);
    });
  });

  describe('a screen size that cannot be read', () => {
    const offline = new Error('adb: device offline');
    const failing = (which: 'fresh' | 'every', error: Error = offline): ConditionContext => ({
      ...ctx(),
      viewport: async (opts) => {
        if (which === 'every' || opts?.fresh === true) throw error;
        return VIEWPORT;
      },
    });
    const tree = (): UiNode => {
      const t = RENDERED();
      t.children.push(node({ identifier: 'card', rect: { x: 0, y: -300, width: 100, height: 100 } }));
      return t;
    };

    it.each([
      ['fresh', 'the screen size could not be read again, so the absence is not verified: adb: device offline'],
      ['every', 'the screen size could not be read, so the absence is not verified: adb: device offline'],
    ] as const)('decides no absence (%s read fails)', async (which, message) => {
      const unread = { name: 'ScreenSizeUnread', message };
      await expect(evaluate(absent('card'), tree(), failing(which))).rejects.toMatchObject(unread);
      await expect(evaluate({ all: [absent('card'), present('title')] }, tree(), failing(which))).rejects.toMatchObject(unread);
    });

    it('leaves a condition that another arm decides', async () => {
      expect(await evaluate({ any: [absent('card'), present('title')] }, tree(), failing('fresh'))).toBe('yes');
      expect(await evaluate({ all: [absent('card'), present('modal')] }, tree(), failing('every'))).toBe('no');
    });

    it('a PersistentReadError passes through', async () => {
      const wedged = new PersistentReadError('the device is wedged');
      for (const which of ['fresh', 'every'] as const) await expect(evaluate(absent('card'), tree(), failing(which, wedged))).rejects.toBe(wedged);
    });

    it('a cancelled call passes through, and is no failed read', async () => {
      const cancelled = new CallCancelledError();
      for (const which of ['fresh', 'every'] as const) await expect(evaluate(absent('card'), tree(), failing(which, cancelled))).rejects.toBe(cancelled);
    });
  });

  it('absent in landscape: judged on the turned screen the tree\'s window witnesses, not the portrait panel the device reports', async () => {
    const landscape = node({
      role: 'container',
      rect: { x: 0, y: 0, width: 2000, height: 1000 },
      children: [
        node({ role: 'text', label: 'Saved', identifier: 'toast', rect: { x: 1500, y: 100, width: 300, height: 40 } }),
        node({ role: 'text', label: 'Footer', identifier: 'footer', rect: { x: 0, y: 1500, width: 300, height: 40 } }),
      ],
    });
    expect(await evaluate(absent('toast'), landscape)).toBe('no');
    expect(await evaluate(absent('footer'), landscape)).toBe('yes');
  });

  it('a state is its detect on the same tree, with the same three values', async () => {
    const c = ctx({ no_modal: absent('modal') });
    expect(await evaluate({ state: 'no_modal' }, RENDERED(), c)).toBe('yes');
    expect(await evaluate({ state: 'no_modal' }, BARE(), c)).toBe('unknown');
  });
});

describe("any:/all: are Kleene's three-valued or/and", () => {
  const ARM: Record<Verdict, Condition> = {
    yes: { element: { id: 'content' } },
    no: { element: { id: 'content' }, absent: true },
    unknown: { element: { id: 'modal' } },
  };
  const VALUES: Verdict[] = ['yes', 'no', 'unknown'];
  const any = (a: Verdict, b: Verdict): Verdict =>
    a === 'yes' || b === 'yes' ? 'yes'
    : a === 'unknown' || b === 'unknown' ? 'unknown'
    : 'no';
  const all = (a: Verdict, b: Verdict): Verdict =>
    a === 'no' || b === 'no' ? 'no'
    : a === 'unknown' || b === 'unknown' ? 'unknown'
    : 'yes';

  it('the leaves answer what their names say', async () => {
    for (const v of VALUES) expect(await evaluate(ARM[v], BARE())).toBe(v);
  });

  const pairs = VALUES.flatMap((a) => VALUES.map((b) => [a, b] as const));
  it.each(pairs)('any(%s, %s)', async (a, b) => {
    expect(await evaluate({ any: [ARM[a], ARM[b]] }, BARE())).toBe(any(a, b));
  });
  it.each(pairs)('all(%s, %s)', async (a, b) => {
    expect(await evaluate({ all: [ARM[a], ARM[b]] }, BARE())).toBe(all(a, b));
  });

  it('the table, spelled out where it differs from two-valued logic', async () => {
    expect(await evaluate({ any: [ARM.unknown, ARM.no] }, BARE())).toBe('unknown');
    expect(await evaluate({ any: [ARM.unknown, ARM.yes] }, BARE())).toBe('yes');
    expect(await evaluate({ all: [ARM.unknown, ARM.yes] }, BARE())).toBe('unknown');
    expect(await evaluate({ all: [ARM.unknown, ARM.no] }, BARE())).toBe('no');
    expect(await evaluate({ any: [] }, BARE())).toBe('no');
    expect(await evaluate({ all: [] }, BARE())).toBe('yes');
  });

  it('nested combinators and states carry unknown up', async () => {
    const c = ctx({ s: { all: [ARM.yes, ARM.unknown] } });
    expect(await evaluate({ any: [ARM.no, { state: 's' }] }, BARE(), c)).toBe('unknown');
    expect(await evaluate({ all: [ARM.yes, { any: [ARM.no, ARM.unknown] }] }, BARE(), c)).toBe('unknown');
  });

  it('each stops at the arm that decides it: any at a yes, all at a no — the arms after it are never asked', async () => {
    let viewportReads = 0;
    const c = ctx({}, () => viewportReads++);
    const asked = { element: { id: 'never' }, absent: true };
    expect(await evaluate({ any: [ARM.unknown, ARM.yes, asked] }, BARE(), c)).toBe('yes');
    expect(viewportReads).toBe(0);
    expect(await evaluate({ all: [ARM.unknown, { element: { id: 'modal' }, absent: false }, ARM.no, asked] }, BARE(), c)).toBe('no');
    expect(viewportReads).toBe(1);
    expect(await evaluate({ any: [ARM.unknown, { state: 'missing' }] }, BARE(), c).catch((e: Error) => e.message)).toBe('asked for state missing');
  });
});

describe('the name and the references', () => {
  it('describeCondition names every shape, an absent element as absent', () => {
    expect(describeCondition({ all: [{ element: { id: 'a' } }, { any: [{ state: 's' }, { element: { text: 'OK' }, absent: true }] }] })).toBe(
      'all(element id:"a", any(state s, element text:"OK" absent))',
    );
    expect(describeCondition({ element: { id: 'spinner' }, absent: true })).toBe('element id:"spinner" absent');
    expect(describeCondition({ element: { id: 'spinner' }, absent: false })).toBe('element id:"spinner"');
  });

  it('conditionStateRefs finds a state at any depth', () => {
    expect(conditionStateRefs({ any: [{ state: 'a' }, { all: [{ element: { id: 'x' } }, { state: 'b' }] }] })).toEqual(['a', 'b']);
  });
});
