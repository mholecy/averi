import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
/** What the engine tells its eyes: whether two questions may share a screenshot now. */
let eyesShare: (() => boolean) | undefined;
vi.mock('../../src/verify/eyes.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/verify/eyes.js')>();
  return { ...real, eyesOn: (...args: Parameters<typeof real.eyesOn>) => ((eyesShare = args[1]), real.eyesOn(...args)) };
});
import { useVirtualTime } from '../helpers/virtual-time.js';
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { FakeAdapter, node, screen } from '../helpers/fake.js';

// No read saved brings a wipe nearer (docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-
// verdict.md, amendment A247). A cheap rung that only looks — waits and asserts the loading screen already satisfies —
// takes its time from its reads, and the state may arrive in that time; shared, those reads would hand the ladder to
// its `clearState` rung seconds sooner. So a rung with a wipe after it keeps the reads it had.

beforeEach(() => useVirtualTime());
afterEach(() => {
  vi.useRealTimers();
});

/** `home` appears by itself at `homeAt` ms beside `go` and `other`, on a device whose every read costs `readMs`. */
function loading(readMs: number, homeAt: number) {
  const part = (id: string, y: number) => node({ identifier: id, label: id, rect: { x: 0, y, width: 200, height: 40 } });
  const start = performance.now();
  let reads = 0;
  const fake = new FakeAdapter({ start: screen() }, 'start');
  fake.uiTree = async () => {
    reads++;
    vi.advanceTimersByTime(readMs);
    const home = performance.now() - start >= homeAt ? [part('home', 300)] : [];
    return screen(part('go', 100), part('other', 200), ...home);
  };
  return { fake, reads: () => reads };
}

const ladder = (look: string, after: string) =>
  parseConfig(`
app:
  android: { package: com.example.app }
states:
  home:
    detect: { element: { id: home } }
    reach: [look, ${after}]
  loading:
    detect: { element: { id: go } }
flows:
  look: ${look}
  wipe:
    steps: [ { launch: { clearState: true } } ]
  relaunch:
    steps: [ { launch: {} } ]
`);

const ensureHome = (fake: FakeAdapter, cfg: ReturnType<typeof ladder>) =>
  FlowEngine.run(cfg, fake, { env: {}, session: new EngineSession(), ensureTimeoutMs: 100 }, { state: 'home' }).catch(() => undefined);

/** Rungs that act on nothing: each passes on the loading screen, whose reads are all the time it takes. */
const LOOKING_RUNGS: [string, string][] = [
  ['a wait after a wait', '{ steps: [ { wait: { element: { id: go } } }, { wait: { element: { id: other } } } ] }'],
  ['a `requires:` state already active, then a wait', '{ requires: loading, steps: [ { wait: { element: { id: other } } } ] }'],
];

const THREE_ASSERTS = '{ steps: [ { assert: [ { element: { id: go } }, { element: { id: other } }, { element: { id: go } } ] } ] }';

describe('FlowEngine — a rung with a wipe after it saves no read', () => {
  it('asserts: the state that arrives while the rung looks is found, and nothing is wiped', async () => {
    const { fake } = loading(2300, 5000);
    await ensureHome(fake, ladder(THREE_ASSERTS, 'wipe'));
    expect(fake.launches).toEqual([]);
  });

  it('the eyes share no screenshot in a rung with a wipe after it, and do in one without', async () => {
    for (const [after, shares] of [['wipe', false], ['relaunch', true]] as const) {
      const { fake, reads } = loading(2300, 60_000);
      const read = fake.uiTree;
      const said: (boolean | undefined)[] = [];
      fake.uiTree = async () => {
        said.push(eyesShare?.());
        return read();
      };
      await ensureHome(fake, ladder(THREE_ASSERTS.replaceAll('{ element: { id: go } }', '{ element: { id: go }, absent: true, timeout: 0s }'), after));
      expect(reads()).toBeGreaterThan(1);
      expect(said[1]).toBe(shares);
    }
  });

  for (const [what, look] of LOOKING_RUNGS) {
    it(`${what}: the state that arrives while the rung looks is found, and nothing is wiped`, async () => {
      const { fake } = loading(2300, 8000); // the entry, the rung's two reads (to 6.9 s), then the re-detect's
      await ensureHome(fake, ladder(look, 'wipe'));
      expect(fake.launches).toEqual([]);
    });

    it(`${what}, no wipe after the rung: the entry read answers them (entry 1, re-detect 1)`, async () => {
      const { fake, reads } = loading(2300, 4000);
      await ensureHome(fake, ladder(look, 'relaunch'));
      expect(fake.launches).toEqual([]);
      expect(reads()).toBe(2);
    });
  }

  it('an inner ladder\'s final wait hands its read to no assert of a rung with a wipe after it', async () => {
    const { fake } = loading(2300, 12_500);
    const cfg = parseConfig(`
app:
  android: { package: com.example.app }
states:
  home:
    detect: { element: { id: home } }
    reach: [look, wipe]
  inner:
    detect: { element: { id: late } }
    reach: [glance]
flows:
  look: { requires: inner, steps: [ { assert: [ { element: { id: go } } ] } ] }
  glance: { steps: [ { assert: [ { element: { id: go } } ] } ] }
  wipe:
    steps: [ { launch: { clearState: true } } ]
`);
    const plain = fake.uiTree;
    let reads = 0;
    // `late` shows from the 4th read: outer entry, inner entry, inner re-detect, then the inner ladder's final wait.
    fake.uiTree = async () => {
      const tree = await plain();
      if (++reads >= 4) tree.children.push(node({ identifier: 'late', rect: { x: 0, y: 400, width: 200, height: 40 } }));
      return tree;
    };
    await FlowEngine.run(cfg, fake, { env: {}, session: new EngineSession(), ensureTimeoutMs: 100 }, { state: 'home' }).catch(() => undefined);
    // The assert reads for itself (5th, to 11.5 s), so the outer re-detect's read ends at 13.8 s, with home on it.
    expect(fake.launches).toEqual([]);
  });

  it('asserts, no wipe after the rung: they share the entry read (entry 1, asserts 0, re-detect 1)', async () => {
    const { fake, reads } = loading(2300, 4000);
    await ensureHome(fake, ladder(THREE_ASSERTS, 'relaunch'));
    expect(fake.launches).toEqual([]);
    expect(reads()).toBe(2);
  });
});
