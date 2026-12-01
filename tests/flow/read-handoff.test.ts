import { describe, expect, it, vi } from 'vitest';

// The one sleep owner as a zero-delay macrotask yield, as in engine.test.ts.
vi.mock('../../src/util/sleep.js', () => ({ sleep: () => new Promise((r) => setTimeout(r, 0)) }));
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine, FlowError, type RunRequest } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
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
