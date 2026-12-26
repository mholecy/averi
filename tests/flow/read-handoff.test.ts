import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/util/sleep.js', () => ({ sleep: () => new Promise((r) => setTimeout(r, 0)) }));
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine, FlowError, type RunRequest } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { ReadHandOff } from '../../src/ui-tree/read-handoff.js';
import { FakeAdapter, node, screen } from '../helpers/fake.js';

const CFG = parseConfig(`
app:
  android: { package: com.example.app }
states:
  home:
    detect: { element: { id: home } }
    reach: [open_home]
  home_by_tap:
    detect: { element: { id: home } }
    reach: [tap_home]
  home_no_prompt:
    detect:
      all:
        - element: { id: home }
        - element: { id: prompt }
          absent: true
    reach: [open_home]
  guarded:
    detect: { element: { id: home } }
    reach: [wait_go, wipe]
  no_prompt:
    detect: { element: { id: prompt }, absent: true }
    reach: [tap_home]
  home_later:
    detect: { element: { id: home } }
    reach: [wait_go]
flows:
  open_home:
    steps:
      - tap: { id: go }
      - wait: { element: { id: home } }
  tap_home:
    steps:
      - tap: { id: go }
  wait_go:
    steps:
      - wait: { element: { id: go } }
  wait_then_tap:
    steps:
      - wait: { element: { id: go } }
      - tap: { id: go }
  tap_go:
    steps:
      - tap: { id: go }
  wait_twice:
    steps:
      - wait: { element: { id: go } }
      - wait: { element: { id: other } }
  wait_no_prompt:
    steps:
      - wait: { element: { id: go } }
      - wait: { state: no_prompt }
  at_home:
    requires: home
    steps:
      - tap: { id: home }
  tap_other:
    steps:
      - tap: { id: other }
  wipe:
    steps:
      - launch: { clearState: true }
`);

const OPTS = { pollMs: 5, tapTimeoutMs: 200, waitTimeoutMs: 300, ensureTimeoutMs: 100, reachRecheckMs: 50, env: {} };

function counted() {
  const label = (id: string, y: number) =>
    node({ role: 'button', identifier: id, label: id, rect: { x: 0, y, width: 200, height: 40 } });
  const fake = new FakeAdapter(
    { start: screen(label('go', 100), label('other', 200)), home: screen(label('home', 100), label('other', 200)) },
    'start',
    (id, self) => {
      if (id === 'go') self.current = 'home';
    },
  );
  let reads = 0;
  const real = fake.uiTree.bind(fake);
  fake.uiTree = async () => {
    reads++;
    return real();
  };
  return { fake, reads: () => reads };
}

const run = (fake: FakeAdapter, request: RunRequest) =>
  FlowEngine.run(CFG, fake, { ...OPTS, session: new EngineSession() }, request);

describe('FlowEngine — the read hand-off', () => {
  it('a rung ending in a wait: the re-detect after it reads nothing (entry 1, tap 1, wait 1)', async () => {
    const { fake, reads } = counted();
    const trace = await run(fake, { state: 'home' });
    expect(trace.at(-1)).toEqual({ action: 'state home', detail: 'reached after open_home' });
    expect(reads()).toBe(3);
  });

  it('a rung ending in a tap: the re-detect reads fresh (entry 1, tap 1, detect 1)', async () => {
    const { fake, reads } = counted();
    await run(fake, { state: 'home_by_tap' });
    expect(reads()).toBe(3);
  });

  it('a detect that asks an absence reads fresh after a wait (entry 1, tap 1, wait 1, detect 1)', async () => {
    const { fake, reads } = counted();
    await run(fake, { state: 'home_no_prompt' });
    expect(reads()).toBe(4);
  });

  it('a tap after a wait settles on the wait\'s read and one fresh read', async () => {
    const { fake, reads } = counted();
    await run(fake, { flow: 'wait_then_tap' });
    expect(fake.taps).toEqual(['go']);
    expect(reads()).toBe(2);
  });

  it('a wait after a wait passes on the first one\'s read (1 read)', async () => {
    const { fake, reads } = counted();
    await run(fake, { flow: 'wait_twice' });
    expect(reads()).toBe(1);
  });

  it('a wait that asks an absence reads fresh after a wait (2 reads)', async () => {
    const { fake, reads } = counted();
    await run(fake, { flow: 'wait_no_prompt' });
    expect(reads()).toBe(2);
  });

  it('a prompt that comes after the wait\'s read is seen by the entry detect of a state that asks its absence', async () => {
    const { fake, reads } = counted();
    const counting = fake.uiTree;
    fake.uiTree = async () => {
      const tree = await counting();
      if (reads() === 1) fake.live().children.push(node({ identifier: 'prompt', rect: { x: 0, y: 400, width: 200, height: 40 } }));
      return tree;
    };
    const cfg = parseConfig(`
app:
  android: { package: com.example.app }
states:
  no_prompt:
    detect: { element: { id: prompt }, absent: true }
    reach: [go_home]
flows:
  go_home:
    steps: [ { tap: { id: go } } ]
  needs_none:
    requires: no_prompt
    steps: [ { wait: { element: { id: home } } } ]
  f:
    steps: [ { wait: { element: { id: go } } } ]
`);
    const session = new EngineSession();
    const handOff = new ReadHandOff();
    await FlowEngine.run(cfg, fake, { ...OPTS, session, handOff }, { flow: 'f' });
    await FlowEngine.run(cfg, fake, { ...OPTS, session, handOff }, { flow: 'needs_none' });
    expect(fake.taps).toEqual(['go']);
  });

  it('a state, then a flow that requires it, then its tap: one read answers both detects and starts the settle (2 reads)', async () => {
    const { fake, reads } = counted();
    fake.current = 'home';
    const trace = await run(fake, { state: 'home', flow: 'at_home' });
    expect(trace.filter((t) => t.detail === 'already active')).toHaveLength(2);
    expect(fake.taps).toEqual(['home']);
    expect(reads()).toBe(2);
  });

  it('an action between drops the read: the wait after it reads fresh, and never passes on the screen before it', async () => {
    const { fake, reads } = counted();
    fake.typeText = async () => {
      fake.current = 'home';
    };
    const failure = await FlowEngine.run(
      parseConfig(`
app:
  android: { package: com.example.app }
flows:
  f:
    steps:
      - wait: { element: { id: go } }
      - type: { value: x }
      - wait: { element: { id: go }, timeout: 20ms }
`),
      fake,
      { ...OPTS, session: new EngineSession() },
      { flow: 'f' },
    ).then(() => undefined, (e: unknown) => e);
    expect(failure).toBeInstanceOf(FlowError);
    expect(reads()).toBeGreaterThan(1);
  });

  it('a handed `no` is never believed: a wait and an entry detect whose element came after the read find it fresh', async () => {
    for (const request of [{ flow: 'wait_home' }, { flow: 'needs_home' }]) {
      const { fake, reads } = counted();
      const cfg = parseConfig(`
app:
  android: { package: com.example.app }
states:
  home:
    detect: { element: { id: home } }
    reach: [wipe]
flows:
  wait_go:
    steps: [ { wait: { element: { id: go } } } ]
  wait_home:
    steps: [ { wait: { element: { id: home } } } ]
  needs_home:
    requires: home
    steps: [ { wait: { element: { id: home } } } ]
  wipe:
    steps: [ { launch: { clearState: true } } ]
`);
      const handOff = new ReadHandOff();
      const opts = { ...OPTS, session: new EngineSession(), handOff };
      await FlowEngine.run(cfg, fake, opts, { flow: 'wait_go' });
      fake.current = 'home';
      await FlowEngine.run(cfg, fake, opts, request);
      expect(fake.launches).toEqual([]);
      expect(reads()).toBe(2);
    }
  });

  it('a state reached in the ladder\'s final wait hands that read to the flow\'s first tap', async () => {
    const { fake, reads } = counted();
    const counting = fake.uiTree;
    fake.uiTree = async () => {
      if (reads() === 2) fake.current = 'home';
      return counting();
    };
    const trace = await run(fake, { state: 'home_later', flow: 'tap_other' });
    expect(trace).toContainEqual({ action: 'state home_later', detail: 'reached' });
    expect(fake.taps).toEqual(['other']);
    expect(reads()).toBe(4);
  });

  it('nothing crosses runs: a run that starts with a tap settles on two fresh reads', async () => {
    const { fake, reads } = counted();
    await run(fake, { flow: 'wait_go' });
    await run(fake, { flow: 'tap_go' });
    expect(reads()).toBe(3);
  });

  it('a handed `no` is not knowledge: bare fresh reads after it still refuse the destructive rung', async () => {
    const { fake, reads } = counted();
    const counting = fake.uiTree;
    fake.uiTree = async () => (reads() >= 2 ? screen() : counting());
    const failure = await run(fake, { state: 'guarded' }).then(() => undefined, (e: unknown) => e);
    expect(failure).toBeInstanceOf(FlowError);
    expect(String((failure as Error).message)).toMatch(/refused/);
    expect(fake.launches).toEqual([]);
  });
});

describe('FlowEngine — the optional probe and branch: produce', () => {
  const flowOf = (...steps: string[]) =>
    parseConfig(`
app:
  android: { package: com.example.app }
flows:
  f:
    steps:
${steps.map((s) => `      - ${s}`).join('\n')}
`);
  const runFlow = (fake: FakeAdapter, ...steps: string[]) =>
    FlowEngine.run(flowOf(...steps), fake, { ...OPTS, optionalTimeoutMs: 0, session: new EngineSession() }, { flow: 'f' });
  const optionalLines = (trace: { action: string; detail?: string }[]) => trace.filter((t) => t.action === 'optional');
  const movesOnAfterFirstRead = () => {
    const c = counted();
    const counting = c.fake.uiTree;
    c.fake.uiTree = async () => {
      const tree = await counting();
      if (c.reads() === 1) c.fake.current = 'home';
      return tree;
    };
    return c;
  };

  it('wait → optional tap, present: the probe and the settle take the wait\'s read — 2 reads (wait 1, settle 1)', async () => {
    const { fake, reads } = counted();
    await runFlow(fake, 'wait: { element: { id: go } }', 'optional: [ { tap: { id: go } } ]');
    expect(fake.taps).toEqual(['go']);
    expect(reads()).toBe(2);
  });

  it('wait → optional platform override tap, present: 2 reads, as a bare one', async () => {
    const { fake, reads } = counted();
    await runFlow(fake, 'wait: { element: { id: go } }', 'optional: [ { android: { tap: { id: go } } } ]');
    expect(fake.taps).toEqual(['go']);
    expect(reads()).toBe(2);
  });

  it('optional tap, present, as the first step: the settle takes the probe\'s read — 2 reads (probe 1, settle 1)', async () => {
    const { fake, reads } = counted();
    await runFlow(fake, 'optional: [ { tap: { id: go } } ]');
    expect(fake.taps).toEqual(['go']);
    expect(reads()).toBe(2);
  });

  it('optional tap, absent, as the first step: 1 read, skipped (not present) naming its selector', async () => {
    const { fake, reads } = counted();
    const trace = await runFlow(fake, 'optional: [ { tap: { id: promo } } ]');
    expect(fake.taps).toEqual([]);
    expect(reads()).toBe(1);
    expect(optionalLines(trace)).toEqual([{ action: 'optional', detail: 'skipped id:"promo" (not present)' }]);
  });

  it('wait → optional tap, absent: the handed miss is discarded and a fresh read decides — 2 reads, never 1', async () => {
    const { fake, reads } = counted();
    const trace = await runFlow(fake, 'wait: { element: { id: go } }', 'optional: [ { tap: { id: promo } } ]');
    expect(fake.taps).toEqual([]);
    expect(reads()).toBe(2);
    expect(optionalLines(trace)).toEqual([{ action: 'optional', detail: 'skipped id:"promo" (not present)' }]);
  });

  it('wait → optional tap missing from the handed tree, present on the fresh read: tapped — 3 reads (wait 1, probe 1, settle 1)', async () => {
    const { fake, reads } = movesOnAfterFirstRead();
    await runFlow(fake, 'wait: { element: { id: go } }', 'optional: [ { tap: { id: home } } ]');
    expect(fake.taps).toEqual(['home']);
    expect(reads()).toBe(3);
  });

  it('an optional platform override with no variant for this platform: 0 reads, its `skip`', async () => {
    const { fake, reads } = counted();
    const trace = await runFlow(fake, 'optional: [ { ios: { tap: { id: go } } } ]');
    expect(reads()).toBe(0);
    expect(trace).toContainEqual({ action: 'skip', detail: 'no android variant for platform-specific step' });
    expect(optionalLines(trace)).toEqual([]);
  });

  it('wait → branch → tap: the branch reads fresh and its read is the tap\'s first sample — 3 reads (wait 1, branch 1, settle 1)', async () => {
    const { fake, reads } = counted();
    await runFlow(fake, 'wait: { element: { id: go } }', 'branch: [ { when: { element: { id: go } }, do: [ { tap: { id: go } } ] } ]');
    expect(fake.taps).toEqual(['go']);
    expect(reads()).toBe(3);
  });

  it('branch → tap as the first step: 2 reads (branch 1, settle 1)', async () => {
    const { fake, reads } = counted();
    await runFlow(fake, 'branch: [ { when: { element: { id: go } }, do: [ { tap: { id: go } } ] } ]');
    expect(fake.taps).toEqual(['go']);
    expect(reads()).toBe(2);
  });

  it('a branch never decides on a handed tree: the screen moved on after the wait\'s read, and the branch matches what it reads fresh', async () => {
    const { fake } = movesOnAfterFirstRead();
    const trace = await runFlow(
      fake,
      'wait: { element: { id: go } }',
      'branch: [ { when: { element: { id: go } }, do: [ { tap: { id: go } } ] }, { when: { element: { id: home } }, do: [ { tap: { id: home } } ] } ]',
    );
    expect(trace).toContainEqual({ action: 'branch', detail: 'matched element id:"home"' });
    expect(fake.taps).toEqual(['home']);
  });
});

describe('FlowEngine — a fill and a scroll_until hand nothing on', () => {
  const flowOf = (...steps: string[]) =>
    parseConfig(`
app:
  android: { package: com.example.app }
flows:
  f:
    steps:
${steps.map((s) => `      - ${s}`).join('\n')}
`);
  const runFlow = (fake: FakeAdapter, ...steps: string[]) =>
    FlowEngine.run(flowOf(...steps), fake, { ...OPTS, tapTimeoutMs: 2000, waitTimeoutMs: 20, optionalTimeoutMs: 0, session: new EngineSession() }, { flow: 'f' });

  function form({ settles = true } = {}) {
    const at = (y: number) => ({ x: 0, y, width: 200, height: 40 });
    const button = node({ role: 'button', identifier: 'go', label: 'go', rect: at(500) });
    const a = node({ role: 'textfield', identifier: 'a', rect: at(100) });
    const fake = Object.assign(new FakeAdapter({ form: screen(a, node({ role: 'textfield', identifier: 'b', rect: at(200) }), node({ role: 'text', identifier: 'caption', label: 'caption', rect: at(300) }), button) }, 'form'), settles ? { treeReadSettles: true as const } : {});
    const later = new Map<number, () => void>();
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      const tree = await real();
      later.get(++reads)?.();
      return tree;
    };
    return { fake, a, button, reads: () => reads, after: (n: number, fn: () => void) => void later.set(n, fn) };
  }

  const FILL_A = 'fill: { id: a, value: one }';
  const TAP_GO = 'tap: { id: go }';
  const SCROLL_GO = 'scroll_until: { element: { id: go } }';

  it('the tap after one settles on two fresh reads, whether the read waits for a quiet screen (Android) or not', async () => {
    for (const settles of [true, false]) {
      for (const [step, before] of [[FILL_A, 4], [SCROLL_GO, 1]] as const) {
        const { fake, reads } = form({ settles });
        await runFlow(fake, step, TAP_GO);
        expect(fake.taps.at(-1)).toBe('go');
        expect(reads()).toBe(before + 2);
      }
    }
  });

  it('a re-flow after the first of the two is seen: pressed at the new place', async () => {
    for (const settles of [true, false]) {
      for (const [step, last] of [[FILL_A, 4], [SCROLL_GO, 1]] as const) {
        const { fake, button, after } = form({ settles });
        after(last + 1, () => (button.rect.y = 900));
        await runFlow(fake, step, TAP_GO);
        expect(fake.tapPoints.at(-1)).toEqual({ x: 100, y: 920 });
      }
    }
  });

  for (const [what, step, last] of [['fill', FILL_A, 4], ['scroll_until', SCROLL_GO, 1]] as const) {
    it(`${what} → tap on a target that moved after the step's last read: tapped where two fresh reads agree`, async () => {
      const { fake, button, reads, after } = form();
      after(last, () => (button.rect.y = 900));
      await runFlow(fake, step, TAP_GO);
      expect(fake.tapPoints.at(-1)).toEqual({ x: 100, y: 920 });
      expect(reads()).toBe(last + 2);
    });

    it(`${what} → tap on a target still moving on the next read: never tapped where it no longer is`, async () => {
      const { fake, button, reads, after } = form();
      after(last, () => (button.rect.y = 700));
      after(last + 1, () => (button.rect.y = 900));
      await runFlow(fake, step, TAP_GO);
      expect(fake.tapPoints.at(-1)).toEqual({ x: 100, y: 920 });
      expect(reads()).toBe(last + 3);
    });

    const verdicts: [string, string][] = [
      ['a wait', 'wait: { element: { id: caption }, timeout: 20ms }'],
      ['an assert', 'assert: [ { element: { id: caption } } ]'],
    ];
    for (const [who, verdict] of verdicts) {
      it(`${what} → ${who}: judged on a fresh read`, async () => {
        const { fake, after } = form();
        after(last, () => (fake.live().children = fake.live().children.filter((c) => c.identifier !== 'caption')));
        await expect(runFlow(fake, step, verdict)).rejects.toBeInstanceOf(FlowError);
      });
    }

    it(`${what} → optional tap: its probe reads fresh, and skips what has left`, async () => {
      const { fake, reads, after } = form();
      after(last, () => (fake.live().children = fake.live().children.filter((c) => c.identifier !== 'go')));
      const trace = await runFlow(fake, step, 'optional: [ { tap: { id: go } } ]');
      expect(fake.taps).not.toContain('go');
      expect(trace).toContainEqual({ action: 'optional', detail: 'skipped id:"go" (not present)' });
      expect(reads()).toBe(last + 1);
    });
  }

  it('fill → assert on the value: an app that reverts it right after the read-back fails the assert', async () => {
    const { fake, a, after } = form();
    after(4, () => (a.value = ''));
    await expect(runFlow(fake, FILL_A, 'assert: [ { element: { id: a, text: one } } ]')).rejects.toBeInstanceOf(FlowError);
  });

  it('a state whose rung ends in a fill is detected on a fresh read', async () => {
    const { fake, reads } = form();
    const cfg = parseConfig(`
app:
  android: { package: com.example.app }
states:
  filled: { detect: { element: { id: a, text: one } }, reach: [fill_a] }
flows:
  fill_a: { steps: [ { ${FILL_A} } ] }
`);
    await FlowEngine.run(cfg, fake, { ...OPTS, session: new EngineSession() }, { state: 'filled' });
    expect(reads()).toBe(5);
  });

  it('an in-tree keyboard that rises right after the read-back is still found by the dismissal', async () => {
    const { fake, reads, after } = form({ settles: false });
    after(4, () => fake.live().children.push(node({ role: 'keyboard', rect: { x: 0, y: 1500, width: 1000, height: 500 } })));
    const trace = await runFlow(fake, 'fill: { id: a, value: one, dismissKeyboard: true }', TAP_GO);
    expect(trace.some((t) => t.detail?.includes('the soft keyboard is up and was left up'))).toBe(true);
    expect(reads()).toBe(7);
  });
});
