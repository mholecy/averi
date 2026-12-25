import { describe, expect, it, vi } from 'vitest';

// The one sleep owner as a zero-delay macrotask yield, as in engine.test.ts.
vi.mock('../../src/util/sleep.js', () => ({ sleep: () => new Promise((r) => setTimeout(r, 0)) }));
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine, FlowError, type RunRequest } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { ReadHandOff } from '../../src/ui-tree/read-handoff.js';
import { FakeAdapter, node, screen } from '../helpers/fake.js';

// The flow engine's share of the read hand-off (docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-
// positive-verdict.md), counted in device reads on a fake: the ladder's re-detect after a rung that ended in a
// `wait:` reads nothing; after a tap, or on a detect that asks an absence, it reads fresh; a flow's tap after a
// `wait:` settles on one fresh read; nothing crosses runs; and a handed `no` never becomes the ladder's knowledge.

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

/** A start screen with a `go` button that leads home, every read counted. */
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
  // The entry probe is a producer too: the rung's tap takes its read as the settle's first sample, so the tap reads
  // once. Every count below starts with those two.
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

  // A247: the ladder's entry detect and a `wait:` take the kept read too — a `yes` ends them on it, and leaves it for
  // the next tap's settle.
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
    expect(fake.taps).toEqual(['go']); // not "already active" on the read before the prompt
  });

  it('a state, then a flow that requires it, then its tap: one read answers both detects and starts the settle (2 reads)', async () => {
    const { fake, reads } = counted();
    fake.current = 'home';
    const trace = await run(fake, { state: 'home', flow: 'at_home' });
    expect(trace.filter((t) => t.detail === 'already active')).toHaveLength(2);
    expect(fake.taps).toEqual(['home']);
    expect(reads()).toBe(2);
  });

  // Typing, not a tap: a tap's own settle reads the tree, which drops the kept read before the action does.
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
      fake.current = 'home'; // by itself: no action went through the run's adapter
      await FlowEngine.run(cfg, fake, opts, request);
      expect(fake.launches).toEqual([]);
      expect(reads()).toBe(2);
    }
  });

  // The rung's wait and the re-detect (entry 1, wait 0: the entry's read shows `go`; detect 1) miss `home`, which the
  // ladder's final wait then finds (1): that read is the first sample of the flow's tap (settle 1).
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

  // The ladder's safety rests on its probe's `bare` and `unknown`: a destructive rung is refused when the probe
  // before it read nothing rendered. The rung's wait read a rendered screen without `home`; every read after it is
  // the bare decor of a relaunching app. Counted as rendered, that handed tree would make the probe `no`, and the
  // wipe would run.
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

// The optional tap's presence probe and `branch:`'s arm poll produce (ADR 0030, amendment A84): both are read-only
// looks. The probe also takes the kept read, as a sighting only and through the verdict take that leaves it kept
// (ReadHandOff.forVerdict), so the settle of that step's own tap takes the same read as its first sample. A miss on
// the handed tree is discarded and a fresh read follows, so "(not present)" rests on a fresh read. A branch takes
// nothing: its arm is chosen only when every earlier arm is `no`, and a `no` on a handed tree is an absence on an
// old tree. Totals include the `wait:`'s read. A budget of 0 makes the probe's fresh look exactly one read.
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
  /** `counted()`, whose screen moves on to `home` by itself — no action — right after its first read. */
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

// A249: a fill's landed read-back and the read a scroll_until stopped on are kept for the next step's settle, as its
// first sample, and for nothing else; only where the tree read itself waits for a quiet screen (Android). Counts are of the whole flow; a fill reads 4 times (settle 2,
// after focus 1, read-back 1).
describe('FlowEngine — what a fill and a scroll_until hand on', () => {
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

  /** Two fields and a `go` button, on Android unless `settles` is false. `reads` counts; `after(n, fn)` changes the app by itself right after its n-th read. */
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

  it('fill → tap: the read-back is the settle\'s first sample — 5 reads (fill 4, settle 1)', async () => {
    const { fake, reads } = form();
    await runFlow(fake, FILL_A, TAP_GO);
    expect(fake.taps).toEqual(['a', 'go']);
    expect(reads()).toBe(5);
  });

  it('fill → fill → tap: 8 reads (4, 3, 1)', async () => {
    const { fake, reads } = form();
    await runFlow(fake, FILL_A, 'fill: { id: b, value: two }', TAP_GO);
    expect(fake.taps).toEqual(['a', 'b', 'go']);
    expect(fake.typed).toEqual(['one', 'two']);
    expect(reads()).toBe(8);
  });

  it('scroll_until → tap: the stop\'s read is the settle\'s first sample — 2 reads (stop 1, settle 1)', async () => {
    const { fake, reads } = form();
    await runFlow(fake, SCROLL_GO, TAP_GO);
    expect(fake.taps).toEqual(['go']);
    expect(reads()).toBe(2);
  });

  it('iOS, whose read waits for nothing, is offered nothing: the tap settles on two fresh reads, as it always did', async () => {
    for (const [step, before] of [[FILL_A, 4], [SCROLL_GO, 1]] as const) {
      const { fake, reads } = form({ settles: false });
      await runFlow(fake, step, TAP_GO);
      expect(fake.taps.at(-1)).toBe('go');
      expect(reads()).toBe(before + 2);
    }
  });

  // The residual (ADR 0030, amendment A249): what comes after the settle's one fresh read is not seen, as whatever came
  // after its second one never was; it is reached one read sooner. On iOS the second fresh read still sees it.
  it('a re-flow after the only fresh read is not seen: pressed at the old place; iOS\'s second fresh read sees it', async () => {
    for (const [step, last] of [[FILL_A, 4], [SCROLL_GO, 1]] as const) {
      const lastPress = async (settles: boolean): Promise<number | undefined> => {
        const { fake, button, after } = form({ settles });
        const presses: number[] = [];
        const tap = fake.tap.bind(fake);
        fake.tap = async (x, y) => {
          presses.push(y);
          await tap(x, y);
        };
        after(last + 1, () => (button.rect.y = 900));
        await runFlow(fake, step, TAP_GO).catch(() => undefined); // the fake throws where nothing lies under the press
        return presses.at(-1);
      };
      expect(await lastPress(true)).toBe(520);
      expect(await lastPress(false)).toBe(920);
    }
  });

  // The form re-flows when the keyboard goes, an autocomplete list pushes the button down, a fling still runs: the
  // fresh read disagrees with the kept one, and a second fresh read has to agree with it.
  for (const [what, step, last] of [['fill', FILL_A, 4], ['scroll_until', SCROLL_GO, 1]] as const) {
    it(`${what} → tap on a target that moved after the kept read: tapped where two fresh reads agree`, async () => {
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

    // The app takes the thing away by itself right after the kept read: no verdict may pass on that read.
    const verdicts: [string, string][] = [
      ['a wait', 'wait: { element: { id: caption }, timeout: 20ms }'],
      ['an assert', 'assert: [ { element: { id: caption } } ]'],
    ];
    for (const [who, verdict] of verdicts) {
      it(`${what} → ${who}: judged on a fresh read, not on the kept one`, async () => {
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
    expect(reads()).toBe(5); // entry 1 (the fill's first sample), settle 1, after focus 1, read-back 1, re-detect 1
  });

  it('a `back` that hides the keyboard after the fill drops the read: the tap settles on two fresh ones', async () => {
    const { fake, reads } = form();
    fake.attachKeyboard({ state: 'shown', frame: { x: 0, y: 1500, width: 1000, height: 500 } }, 'shown');
    await runFlow(fake, 'fill: { id: a, value: one, dismissKeyboard: true }', TAP_GO);
    expect(fake.keys).toEqual(['back']);
    expect(reads()).toBe(6);
  });

  // iOS: the dismissal's own read is the last one, and it is not a fill's proof. It is never answered from the
  // read-back: a keyboard still on its way up when that read was taken would be left up.
  it('an in-tree keyboard that rises right after the read-back is still found by the dismissal', async () => {
    const { fake, reads, after } = form({ settles: false });
    after(4, () => fake.live().children.push(node({ role: 'keyboard', rect: { x: 0, y: 1500, width: 1000, height: 500 } })));
    const trace = await runFlow(fake, 'fill: { id: a, value: one, dismissKeyboard: true }', TAP_GO);
    expect(trace.some((t) => t.detail?.includes('the soft keyboard is up and was left up'))).toBe(true);
    expect(reads()).toBe(7); // fill 4, dismissal 1, settle 2
  });

  it('a fill nothing proved hands nothing on: 2 fresh reads for the tap', async () => {
    const { fake, reads } = form();
    fake.typeText = async () => {};
    const caption = fake.live().children.find((c) => c.identifier === 'caption')!;
    caption.label = null; // no text of its own: the read-back has nothing to compare
    const trace = await runFlow(fake, 'fill: { id: caption, value: one }');
    expect(trace.map((t) => t.action)).toContain('⚠ fill');
    const alone = reads();
    await runFlow(fake, 'fill: { id: caption, value: one }', TAP_GO);
    expect(reads()).toBe(2 * alone + 2);
  });

  it('nothing crosses runs: a fill, then a tap in a run of its own, settles on two fresh reads', async () => {
    const { fake, reads } = form();
    await runFlow(fake, FILL_A);
    await runFlow(fake, TAP_GO);
    expect(reads()).toBe(6);
  });

  it('with a wipe later in the flow neither hands anything on', async () => {
    const wipe = 'launch: { clearState: true }';
    for (const [step, before] of [[FILL_A, 4], [SCROLL_GO, 1]] as const) {
      const { fake, reads } = form();
      await runFlow(fake, step, TAP_GO, wipe);
      expect(fake.launches).toHaveLength(1);
      expect(reads()).toBe(before + 2);
    }
  });
});
