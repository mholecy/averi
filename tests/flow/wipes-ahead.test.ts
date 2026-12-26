import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/flow/config.js';
import { WipesAhead } from '../../src/flow/wipes-ahead.js';

const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  wiped:
    detect: { element: { id: login_root } }
    reach: [wipe]
  looped:
    detect: { element: { id: loop_root } }
    reach: [cyclic]
flows:
  cheap:
    steps:
      - tap: { id: later }
  cheap2:
    steps:
      - tap: { id: close }
  wipe:
    steps:
      - launch: { clearState: true }
  marked:
    destructive: true
    steps:
      - tap: { id: log_out }
  via_wipe:
    requires: wiped
    steps:
      - tap: { id: tab }
  cyclic:
    requires: looped
    steps:
      - tap: { id: loop }
`);

const fresh = (): WipesAhead => new WipesAhead(cfg);

describe('WipesAhead.noneAheadOf', () => {
  it('all cheap rungs: no wipe ahead', () => {
    expect(fresh().noneAheadOf(['cheap', 'cheap2'], 0)).toBe(true);
  });

  it('the rung at i itself counts', () => {
    expect(fresh().noneAheadOf(['wipe'], 0)).toBe(false);
    expect(fresh().noneAheadOf(['cheap', 'wipe'], 1)).toBe(false);
  });

  it('a wipe after i counts, one before i does not', () => {
    expect(fresh().noneAheadOf(['cheap', 'wipe'], 0)).toBe(false);
    expect(fresh().noneAheadOf(['wipe', 'cheap'], 1)).toBe(true);
  });

  it('transitive: a `requires:` into a ladder that wipes is a wipe', () => {
    expect(fresh().noneAheadOf(['via_wipe'], 0)).toBe(false);
  });

  it('a `requires:` cycle counts as a wipe (flowIsDestructive is conservative)', () => {
    expect(fresh().noneAheadOf(['cyclic'], 0)).toBe(false);
  });
});

describe('WipesAhead.noneAfterRunning', () => {
  it('true outside a rung and in one no wipe follows, whatever that rung does itself; false in one a wipe follows, transitively', async () => {
    const wipes = fresh();
    const asked = (rungs: string[], i: number) => wipes.running(rungs, i, async () => wipes.noneAfterRunning());
    expect(wipes.noneAfterRunning()).toBe(true);
    expect(await asked(['cheap', 'cheap2'], 0)).toBe(true);
    expect(await asked(['cheap', 'wipe'], 1)).toBe(true);
    expect(await asked(['cheap', 'wipe'], 0)).toBe(false);
    expect(await asked(['cheap', 'via_wipe'], 0)).toBe(false);
  });
});

describe('WipesAhead — a wipe outside the ladders', () => {
  const asked = (wipes: WipesAhead) => async () => ({ read: wipes.noneAfterRunning(), rung: wipes.noneAfterRung(['cheap', 'cheap2'], 0), hold: wipes.noneAheadOf(['cheap'], 0) });
  const steps = (name: string) => cfg.flows[name].steps;
  const none = { read: true, rung: true, hold: true };
  const ahead = { read: false, rung: false, hold: true };

  it('the flow that runs after: its own steps and its `requires:` count, no flow is none', async () => {
    const wipes = fresh();
    expect(await wipes.beforeFlow('via_wipe', asked(wipes))).toEqual(ahead);
    expect(await wipes.beforeFlow('wipe', asked(wipes))).toEqual(ahead);
    expect(await wipes.beforeFlow('cheap', asked(wipes))).toEqual(none);
    expect(await wipes.beforeFlow(undefined, asked(wipes))).toEqual(none);
  });

  it('while a flow\'s `requires:` is ensured, its own steps count, and the `requires:` itself does not', async () => {
    const wipes = fresh();
    expect(await wipes.beforeStepsOf('wipe', asked(wipes))).toEqual(ahead);
    expect(await wipes.beforeStepsOf('via_wipe', asked(wipes))).toEqual(none);
  });

  it('the steps after the running one count; every step of a flow marked `destructive: true` does', async () => {
    const wipes = fresh();
    expect(await wipes.beforeSteps(steps('wipe'), asked(wipes))).toEqual(ahead);
    expect(await wipes.beforeSteps(steps('cheap'), asked(wipes))).toEqual(none);
    expect(await wipes.inFlow('marked', asked(wipes))).toEqual(ahead);
    expect(await wipes.inFlow('wipe', asked(wipes))).toEqual(none);
    expect(await wipes.inFlow('unknown', asked(wipes))).toEqual(none);
  });

  it('after a rung, only the rungs behind it count, and an enclosing ladder\'s', async () => {
    const wipes = fresh();
    expect(wipes.noneAfterRung(['cheap', 'wipe'], 0)).toBe(false);
    expect(wipes.noneAfterRung(['wipe', 'cheap'], 0)).toBe(true);
    expect(wipes.noneAfterRung(['wipe', 'cheap', 'cheap2'], 1)).toBe(true);
    expect(await wipes.running(['cheap', 'wipe'], 0, asked(wipes))).toEqual({ read: false, rung: false, hold: false });
  });

  it('restores on throw', async () => {
    const wipes = fresh();
    await expect(wipes.beforeFlow('wipe', () => Promise.reject(new Error('failed')))).rejects.toThrow('failed');
    expect(await asked(wipes)()).toEqual(none);
  });
});

describe('WipesAhead.isAhead', () => {
  const looking = (wipes: WipesAhead, rungs: string[], i: number) => wipes.lookingBefore(rungs, i, async () => wipes.isAhead());

  it('a look between rungs has the wipes to come ahead: the rung at i and those behind it, not the ones before it', async () => {
    const wipes = fresh();
    expect(wipes.isAhead()).toBe(false);
    expect(await looking(wipes, ['cheap', 'wipe'], 0)).toBe(true);
    expect(await looking(wipes, ['cheap', 'wipe'], 1)).toBe(true);
    expect(await looking(wipes, ['wipe', 'cheap'], 1)).toBe(false);
    expect(await looking(wipes, ['cheap', 'cheap2'], 0)).toBe(false);
    expect(wipes.isAhead()).toBe(false);
    expect(await looking(wipes, ['wipe'], 0)).toBe(true);
  });

  it('a look hides no wipe of an enclosing ladder or a later step, and changes neither question', async () => {
    const wipes = fresh();
    expect(await wipes.running(['cheap', 'wipe'], 0, async () => wipes.isAhead())).toBe(true);
    expect(await wipes.beforeFlow('wipe', () => looking(wipes, ['cheap'], 0))).toBe(true);
    expect(await wipes.lookingBefore(['wipe'], 0, async () => wipes.noneAfterRunning())).toBe(true);
  });

  it('a look inside a look: the outer one is still ahead after the inner', async () => {
    const wipes = fresh();
    expect(await wipes.lookingBefore(['wipe'], 0, async () => [await looking(wipes, ['wipe'], 0), wipes.isAhead()])).toEqual([true, true]);
    expect(wipes.isAhead()).toBe(false);
  });

  it('restores on throw', async () => {
    const wipes = fresh();
    await expect(wipes.lookingBefore(['wipe'], 0, () => Promise.reject(new Error('unread')))).rejects.toThrow('unread');
    expect(wipes.isAhead()).toBe(false);
  });
});

describe('WipesAhead.running', () => {
  it("a ladder entered inside a rung sees the enclosing ladder's later wipes; outside it does not", async () => {
    const wipes = fresh();
    const inside = await wipes.running(['cheap', 'wipe'], 0, async () => wipes.noneAheadOf(['cheap'], 0));
    expect(inside).toBe(false);
    expect(wipes.noneAheadOf(['cheap'], 0)).toBe(true);
  });

  it('the running rung itself is not ahead of the ladders inside it', async () => {
    const wipes = fresh();
    expect(await wipes.running(['wipe', 'cheap'], 0, async () => wipes.noneAheadOf(['cheap'], 0))).toBe(true);
    expect(await wipes.running(['cheap', 'wipe'], 1, async () => wipes.noneAheadOf(['cheap'], 0))).toBe(true);
  });

  it('nests: an outer wipe stays ahead through a cheap inner ladder', async () => {
    const wipes = fresh();
    const deep = await wipes.running(['cheap', 'wipe'], 0, () =>
      wipes.running(['cheap', 'cheap2'], 0, async () => wipes.noneAheadOf(['cheap'], 0)),
    );
    expect(deep).toBe(false);
    expect(wipes.noneAheadOf(['cheap'], 0)).toBe(true);
  });

  it('restores on throw', async () => {
    const wipes = fresh();
    await expect(
      wipes.running(['cheap', 'wipe'], 0, async () => {
        throw new Error('rung failed');
      }),
    ).rejects.toThrow('rung failed');
    expect(wipes.noneAheadOf(['cheap'], 0)).toBe(true);
  });
});
