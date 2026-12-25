import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/flow/config.js';
import { WipesAhead } from '../../src/flow/wipes-ahead.js';

/**
 * "Is a wipe ahead?" for the reach ladder (docs/adr/0033-a-held-rendered-no-ends-the-second-look-before-a-cheap-rung.md),
 * through `flow/wipes-ahead.ts#WipesAhead` alone; the ladder's own pins are in tests/flow/bare-tree-ladder.test.ts.
 */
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
  // The hold is the ladder's question alone (ADR 0033), so none of these moves it.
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
    expect(await wipes.running(['cheap', 'wipe'], 0, asked(wipes))).toEqual({ read: false, rung: false, hold: false });
  });

  it('restores on throw', async () => {
    const wipes = fresh();
    await expect(wipes.beforeFlow('wipe', () => Promise.reject(new Error('failed')))).rejects.toThrow('failed');
    expect(await asked(wipes)()).toEqual(none);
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
