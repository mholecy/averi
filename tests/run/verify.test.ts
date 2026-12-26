import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { PersistentReadError, type Platform, type UiNode } from '../../src/adapters/types.js';
import { parseConfig } from '../../src/flow/config.js';
import { EngineSession } from '../../src/flow/launch.js';
import { contractProblems, parityTable, runVerification } from '../../src/run/verify.js';
import { Verifier } from '../../src/verify/assert.js';
import type { LayoutContract } from '../../src/verify/layout-contract.js';
import { ocrEngineFor, ocrUnavailableReason, type OcrEngine } from '../../src/verify/ocr.js';
import { escapeRegExp } from '../../src/util/regex.js';
import { FakeAdapter, node } from '../helpers/fake.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { boundReads } from '../helpers/terminal-read.js';
import { Shot } from '../../src/verify/shot.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
vi.mock('../../src/verify/ocr.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/verify/ocr.js')>();
  return { ...real, ocrEngineFor: vi.fn(real.ocrEngineFor) };
});
beforeEach(() => {
  resetSleeps();
  vi.mocked(ocrEngineFor).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

const CFG = parseConfig(
  ['app:', '  android: { package: com.example.app }', '  ios: { bundleId: com.example.app }'].join('\n'),
);

const SCREEN: UiNode = node({
  role: 'container',
  rect: { x: 0, y: 0, width: 100, height: 200 },
  children: [node({ identifier: 'card', rect: { x: 10, y: 10, width: 40, height: 40 } })],
});

const whitePng = (): Buffer => {
  const image = new PNG({ width: 100, height: 200 });
  image.data.fill(255);
  return PNG.sync.write(image);
};

function fake(platform: Platform): FakeAdapter {
  const adapter = new FakeAdapter({ s: SCREEN }, 's');
  adapter.platform = platform;
  adapter.nextScreenshot = whitePng();
  return adapter;
}

const request = (over: Partial<Parameters<typeof runVerification>[0]> = {}) => ({
  platforms: ['android', 'ios'] as Platform[],
  cfg: CFG,
  env: {},
  specs: [],
  baselineDir: '/tmp/averi-test-baselines',
  ...over,
  session: over.session ?? new EngineSession(),
});

const contract = (anchors: LayoutContract['anchors']): LayoutContract => ({ screen: 's', anchors });

describe('runVerification legs', () => {
  it('reports both platforms in canonical order with one screenshot each', async () => {
    const adapters = { android: fake('android'), ios: fake('ios') };
    const out = await runVerification(request(), async (p) => adapters[p]);

    expect(out.sections[0]).toContain('## android');
    expect(out.sections[1]).toContain('## ios');
    expect(out.screenshots).toHaveLength(2);
    expect(out.sections[0]).toContain('appAlive: true');
  });

  it('a leg that cannot start is reported as FAILED without sinking the other leg', async () => {
    const ios = fake('ios');
    const out = await runVerification(request(), async (p) => {
      if (p === 'android') throw new Error('No booted Android emulator/device found (adb devices)');
      return ios;
    });

    expect(out.sections[0]).toContain('## android');
    expect(out.sections[0]).toContain('FAILED: No booted Android emulator');
    expect(out.sections[1]).toContain('## ios');
    expect(out.screenshots).toHaveLength(1);
  });

  it('returns the SETTLED frame, not the first capture after the asserts', async () => {
    const adapter = fake('android');
    const settled = whitePng();
    const moving = [Buffer.from('frame mid-animation 1'), Buffer.from('frame mid-animation 2'), settled, settled];
    let i = 0;
    adapter.screenshot = async () => {
      const shot = moving[Math.min(i++, moving.length - 1)];
      adapter.screenshots.push(shot);
      return shot;
    };
    const out = await runVerification(request({ platforms: ['android'] }), async () => adapter);
    expect(out.screenshots[0].equals(settled)).toBe(true);
    expect(adapter.screenshots).toHaveLength(4);
    expect(sleeps).toEqual([300, 300, 300]);
  });

  it('a leg whose frame never settled says so in ONE line before its health line; a settled leg adds nothing (2026-10-05)', async () => {
    const adapter = fake('android');
    let i = 0;
    adapter.screenshot = async () => {
      const shot = Buffer.from(`frame mid-animation ${i++}`);
      adapter.screenshots.push(shot);
      return shot;
    };
    const out = await runVerification(request({ platforms: ['android'] }), async () => adapter);
    const section = out.sections[0];
    expect(section).toContain('\n' + '⚠ frame: the screen did not settle: 6 captures, each different from the last, before the stability budget or the deadline ran out — an animation or live content; wait for it to finish or hide the live content and re-run — the last capture is returned as the best available' + '\nappAlive');
    expect(adapter.screenshots).toHaveLength(6);
    expect(out.screenshots[0].equals(Buffer.from('frame mid-animation 5'))).toBe(true);

    const still = fake('android');
    const settledOut = await runVerification(request({ platforms: ['android'] }), async () => still);
    expect(settledOut.sections[0]).not.toContain('⚠ frame');
  });

  it('the leg asks whether the app runs only after its final frame is in — the health line speaks for the settled screen', async () => {
    const adapter = fake('android');
    const events: string[] = [];
    let captureStarted!: () => void;
    const started = new Promise<void>((r) => (captureStarted = r));
    adapter.isAppRunning = async () => {
      events.push('asked');
      await Promise.race([started, new Promise((r) => setTimeout(r, 100))]);
      events.push('answered');
      return true;
    };
    adapter.screenshot = async () => {
      captureStarted();
      events.push('capture');
      adapter.screenshots.push(adapter.nextScreenshot);
      return adapter.nextScreenshot;
    };
    const out = await runVerification(request({ platforms: ['android'] }), async () => adapter);
    expect(events.filter((e) => e === 'capture').length).toBeGreaterThan(0);
    expect(events.indexOf('asked')).toBeGreaterThan(events.lastIndexOf('capture'));
    expect(out.sections[0]).toMatch(/\nappAlive: true$/);
    expect(out.screenshots).toHaveLength(1);
  });

  it('a health check that throws still fails its leg, and only its leg', async () => {
    const android = fake('android');
    android.appRunning = false;
    android.logs = async () => null as unknown as string[];
    const out = await runVerification(request(), async (p) => (p === 'android' ? android : fake('ios')));
    expect(out.sections[0]).toMatch(/^## android\nFAILED: /);
    expect(out.sections[1]).toContain('appAlive: true');
    expect(out.screenshots).toHaveLength(1);
  });

  it('runs each leg in the environment the request names: the trace opens with it; without one it names none', async () => {
    const cfg = parseConfig(`
app:
  android: { package: com.example.app }
credentials:
  username: plain-user
environments:
  staging:
    credentials:
      username: staging-user
flows:
  touch_card:
    steps:
      - tap: { id: card }
`);
    const run = (environment?: string) =>
      runVerification(request({ platforms: ['android'], cfg, flow: 'touch_card', environment }), async () => fake('android'));
    const named = await run('staging');
    expect(named.sections[0]).toContain('environment staging');
    expect(named.sections[0]).toContain('overrides: username');
    expect((await run()).sections[0]).not.toContain('environment');
  });

  it('an environment averi.yaml does not declare is refused before ANY adapter is resolved — no leg runs', async () => {
    const cfg = parseConfig(`
app:
  android: { package: a }
credentials:
  username: \${AVERI_USER}
environments:
  staging:
    credentials:
      username: \${AVERI_STAGING_USER}
states:
  home:
    detect: { element: { id: home } }
flows: {}
`);
    const calls: string[] = [];
    const resolve = async (p: Platform) => {
      calls.push(`resolveAdapter(${p})`);
      return fake(p);
    };
    await expect(runVerification(request({ cfg, environment: 'nope' }), resolve)).rejects.toThrow(
      /Unknown environment "nope" \(from requested\) — known: staging/,
    );
    expect(calls).toEqual([]);
  });

  it('surfaces a failing assert without throwing', async () => {
    useVirtualTime();
    const adapters = { android: fake('android'), ios: fake('ios') };
    const out = await runVerification(
      request({ platforms: ['android'], specs: [{ element: { id: 'nope' } }] }),
      async (p) => adapters[p],
    );

    expect(out.sections[0]).toContain('1/1 asserts FAILED');
    expect(out.sections[0]).toContain('FAIL  element id:"nope" exists');
  });
});

describe('a leg section, line for line', () => {
  const STATEFUL = parseConfig(
    [
      'app:',
      '  android: { package: com.example.app }',
      'states:',
      '  home:',
      '    detect: { element: { id: card } }',
    ].join('\n'),
  );
  const one = (over: Partial<Parameters<typeof runVerification>[0]>) =>
    runVerification(request({ platforms: ['android'], ...over }), async () => fake('android'));

  it('a state and no asserts: the trace, then the health line', async () => {
    const out = await one({ cfg: STATEFUL, state: 'home' });
    expect(out.sections).toEqual(['## android\nstate home: already active\nappAlive: true']);
  });

  it('asserts and no state: the verdict, then one line per assert, then the health line', async () => {
    const out = await one({ specs: [{ element: { id: 'card' } }] });
    expect(out.sections).toEqual(['## android\nAll 1 asserts passed\nPASS  element id:"card" exists\nappAlive: true']);
  });

  it('neither: the head, then the health line', async () => {
    const out = await one({});
    expect(out.sections).toEqual(['## android\nappAlive: true']);
  });

  it('a frame that never settled: its note sits after the asserts and before the health line', async () => {
    const adapter = fake('android');
    let i = 0;
    adapter.screenshot = async () => Buffer.from(`frame ${i++}`);
    const out = await runVerification(
      request({ platforms: ['android'], cfg: STATEFUL, state: 'home', specs: [{ element: { id: 'card' } }] }),
      async () => adapter,
    );
    expect(out.sections[0]).toMatch(
      /^## android\nstate home: already active\nAll 1 asserts passed\nPASS {2}element id:"card" exists\n⚠ frame: the screen did not settle: [^\n]*\nappAlive: true$/,
    );
  });
});

describe('a leg whose tree read no wait cures', () => {
  it('keeps the assert results, the screenshot and the health line', async () => {
    const ios = fake('ios');
    const specs = [{ element: { id: 'card' } }, { element: { id: 'card' }, absent: true }];
    ios.uiTree = boundReads(specs.length, async () => {
      throw new PersistentReadError('idb cannot read the UI tree: wedged until a reboot');
    });
    const out = await runVerification(
      request({ platforms: ['ios'], specs }),
      async () => ios,
    );
    expect(out.sections[0]).toContain('## ios');
    expect(out.sections[0]).toContain('2/2 asserts FAILED');
    expect(out.sections[0]).toContain('idb cannot read the UI tree: wedged until a reboot');
    expect(out.sections[0]).toContain('appAlive: true');
    expect(out.screenshots).toHaveLength(1);
  });
});

describe('a leg whose screenshot baseline does not decode', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'averi-baselines-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('keeps the trace, the other assert, the final frame and the health line', async () => {
    await mkdir(join(dir, 'android'), { recursive: true });
    await writeFile(join(dir, 'android', 'dash.png'), 'version https://git-lfs.github.com/spec/v1\noid sha256:4d7a2146\nsize 12345\n');
    const cfg = parseConfig(
      ['app:', '  android: { package: com.example.app }', 'states:', '  home:', '    detect: { element: { id: card } }'].join('\n'),
    );
    const out = await runVerification(
      request({ platforms: ['android'], cfg, state: 'home', baselineDir: dir, specs: [{ screenshot: { baseline: 'dash' } }, { element: { id: 'card' } }] }),
      async () => fake('android'),
    );
    expect(out.sections[0]).toMatch(
      /^## android\nstate home: already active\n1\/2 asserts FAILED\nFAIL {2}screenshot matches baseline "dash" \(threshold 1%\) — baseline .+ does not decode .+\nPASS {2}element id:"card" exists\nappAlive: true$/,
    );
    expect(out.screenshots).toHaveLength(1);
  });
});

describe('parity containment', () => {
  it('CONTAINS a comparator error instead of discarding a minutes-long run', async () => {
    const out = await runVerification(
      request({ platforms: ['android'], contract: contract([{ id: 'card' }]) }),
      async () => fake('android'),
    );

    const rect = out.sections.find((s) => s.startsWith('## rect parity'));
    expect(rect).toContain('FAILED:');
    expect(rect).toContain('figma_frame_width');
    expect(out.sections[0]).toContain('## android');
    expect(out.screenshots).toHaveLength(1);
  });

  it('SKIPS the table when no leg produced a UI tree, naming the reason per leg', async () => {
    const broken = fake('android');
    broken.uiTree = async () => {
      throw new Error('null root node');
    };
    const out = await runVerification(
      request({ platforms: ['android'], contract: contract([{ id: 'card', x: 10, w: 40 }]) }),
      async () => broken,
    );

    const rect = out.sections.find((s) => s.startsWith('## rect parity'));
    expect(rect).toContain('UI tree read failed');
    expect(rect).toContain('null root node');
    expect(rect).toContain('SKIPPED: no leg produced a UI tree.');
  });

  it('notes a leg that failed entirely and compares with the rest', async () => {
    const ios = fake('ios');
    const out = await runVerification(
      request({ contract: contract([{ id: 'card', x: 10, w: 40 }]) }),
      async (p) => {
        if (p === 'android') throw new Error('adb gone');
        return ios;
      },
    );

    const rect = out.sections.find((s) => s.startsWith('## rect parity'));
    expect(rect).toContain('(android leg failed — compared without it)');
    expect(rect).not.toContain('SKIPPED');
  });
});

describe('a run on both platforms whose parity compared nothing', () => {
  const NOTHING =
    "## parity\nFAILED: the contract's tables compared nothing — not one anchor was compared in any table, so this run says nothing about " +
    "parity; the platforms' own results above stand. Each table names its cause: for MISSING anchors check the contract's ids " +
    'with ui_snapshot and end the run on their screen (state, flow); for a SKIPPED or FAILED table fix the reason it gives, a platform that FAILED first; then re-run.';
  const headsOf = (sections: string[]): string[] => sections.map((s) => s.split('\n')[0]);
  const verify = (over: Parameters<typeof request>[0], adapters = { android: fake('android'), ios: fake('ios') }) =>
    runVerification(request(over), async (p) => adapters[p]);

  it('every anchor missing on the screen the legs ended on: FAILED after the tables, the legs and screenshots kept', async () => {
    const out = await verify({
      specs: [{ element: { id: 'card' } }],
      contract: contract([{ id: 'transfer_amount', x: 24, w: 345, bg: '#FDFDFD', text: 'Amount' }]),
    });
    expect(headsOf(out.sections)).toEqual(['## android', '## ios', '## rect parity', '## color parity', '## text parity', '## parity']);
    expect(out.sections.at(-1)).toBe(NOTHING);
    for (const leg of out.sections.slice(0, 2)) expect(leg).toMatch(/\nAll 1 asserts passed\n[^]*\nappAlive: true$/);
    expect(out.sections[2]).toContain('rect parity: 1 MISSING anchor(s)');
    expect(out.screenshots).toHaveLength(2);
  });

  it('SKIPPED tables compared nothing', async () => {
    const adapters = { android: fake('android'), ios: fake('ios') };
    for (const adapter of Object.values(adapters)) {
      adapter.uiTree = async () => {
        throw new Error('null root node');
      };
    }
    const out = await verify({ contract: contract([{ id: 'card', x: 10, w: 40 }]) }, adapters);
    expect(out.sections[2]).toContain('SKIPPED: no leg produced a UI tree.');
    expect(out.sections.at(-1)).toBe(NOTHING);
  });

  it('a FAILED table compared nothing: one leg could not start and the contract pins no value', async () => {
    const ios = fake('ios');
    const out = await runVerification(request({ contract: contract([{ id: 'card' }]) }), async (p) => {
      if (p === 'android') throw new Error('No booted Android emulator/device found (adb devices)');
      return ios;
    });
    expect(out.sections[2]).toContain('FAILED: rect parity: single-platform run');
    expect(out.sections.at(-1)).toBe(NOTHING);
  });

  it('one empty table beside one that compared fails nothing', async () => {
    const readsNothing: OcrEngine = { recognize: async (_png, regions) => regions.map(({ id }) => ({ id, lines: [] })) };
    const out = await verify({ ocrEngine: readsNothing, contract: contract([{ id: 'card', text_dynamic: true }]) });
    expect(headsOf(out.sections)).toEqual(['## android', '## ios', '## rect parity', '## text parity']);
    expect(out.sections[3]).not.toContain('MATCHES');
  });

  it.each([
    ['colour', { bg: '#FFFFFF' }, 'color parity: 1 MISSING anchor(s)'],
    ['text', { text: 'CONTINUE' }, 'text parity: 1 MISSING anchor(s)'],
  ])('the %s table alone compared: an anchor on android only, against the contract', async (_table, pinned, verdict) => {
    const ios = new FakeAdapter({ s: node({ role: 'container', rect: { x: 0, y: 0, width: 100, height: 200 } }) }, 's');
    ios.platform = 'ios';
    ios.nextScreenshot = whitePng();
    const ocrEngine: OcrEngine = {
      recognize: async (_png, regions) => regions.map(({ id }) => ({ id, lines: [{ text: 'CONTINUE', confidence: 1, x: 0, y: 0, w: 10, h: 10 }] })),
    };
    const out = await verify({ ocrEngine, contract: contract([{ id: 'card', ...pinned }]) }, { android: fake('android'), ios });
    expect(out.sections[2]).toContain('rect parity: 1 MISSING anchor(s)');
    expect(out.sections.at(-1)).toContain(verdict);
    expect(out.sections).toHaveLength(4);
  });

  it('an anchor over its tolerance was compared', async () => {
    const out = await verify({ contract: { screen: 's', figma_frame_width: 100, anchors: [{ id: 'card', x: 60, w: 20 }] } });
    expect(out.sections.at(-1)).toContain('DELTA(S) OVER');
  });

  it('a run asked for one platform keeps its result', async () => {
    const out = await verify({ platforms: ['ios'], contract: { screen: 's', figma_frame_width: 100, anchors: [{ id: 'card' }] } });
    expect(headsOf(out.sections)).toEqual(['## ios', '## rect parity']);
    expect(out.sections[1]).toContain('NOTHING COMPARED on any of 1 anchor(s).');
  });

  it('the claim note stays the last line of the reply', async () => {
    const ios = fake('ios');
    Object.assign(ios, { fallback: { note: 'WebDriverAgent did not start; idb answers' } });
    const out = await verify({ contract: contract([{ id: 'transfer_amount' }]) }, { android: fake('android'), ios });
    expect(out.sections.at(-1)).toBe(`${NOTHING}\n⚠ WebDriverAgent did not start; idb answers`);
  });
});

describe('a CONTENT width never reaches a rect verdict', () => {
  const contentWidthTree = (): UiNode =>
    node({
      role: 'container',
      rect: { x: 0, y: 0, width: 0, height: 0 },
      children: [
        node({
          rect: { x: 16, y: 100, width: 368, height: 600 },
          children: [node({ identifier: 'card', rect: { x: 16, y: 120, width: 368, height: 100 } })],
        }),
      ],
    });

  it('fails the rect table closed instead of WITHIN TOLERANCE', async () => {
    const adapter = new FakeAdapter({ s: contentWidthTree() }, 's');
    adapter.platform = 'ios';
    adapter.nextScreenshot = whitePng();
    adapter.viewportSize = { width: 402, height: 874 };
    const out = await runVerification(
      request({
        platforms: ['ios'],
        contract: { screen: 's', figma_frame_width: 402, anchors: [{ id: 'card', x: 16, w: 385 }] },
      }),
      async () => adapter,
    );
    const rect = out.sections.find((s) => s.startsWith('## rect parity'));
    expect(rect).not.toContain('WITHIN TOLERANCE');
    expect(rect).toContain('FAILED:');
    expect(rect).toContain('CONTENT width');
  });

  it('the table reads the window off the leg\'s frame, witness included — it no longer measures the tree itself', async () => {
    const adapter = fake('android');
    adapter.viewportSize = { width: 200, height: 400 };
    const out = await runVerification(
      request({ platforms: ['android'], contract: { screen: 's', figma_frame_width: 100, anchors: [{ id: 'card', x: 10, w: 40 }] } }),
      async () => adapter,
    );
    const rect = out.sections.find((s) => s.startsWith('## rect parity'));
    expect(rect).toContain('\n  ! android: window 100 wide on a 200x400 DEVICE screen');
    expect(rect).toContain('WITHIN TOLERANCE');
  });
});

describe('a leg without a tree — the one no-tree wording every table shares', () => {
  it('rect parity notes the leg with the frame\'s own reason, byte for byte, and compares what is left', async () => {
    const android = fake('android');
    android.uiTree = async () => {
      throw new Error('adb: device offline');
    };
    const out = await runVerification(
      request({ contract: contract([{ id: 'card', x: 10, w: 40 }]) }),
      async (p) => (p === 'android' ? android : fake('ios')),
    );
    const rect = out.sections.find((s) => s.startsWith('## rect parity'));
    expect(rect).toContain(
      '\n(android: UI tree read failed — UI tree read failed after 5 attempts: adb: device offline — compared without it)\n',
    );
    expect(rect).not.toContain('(ios:');
  });
});

describe('the contract is validated before the legs', () => {
  const untouched = () => {
    const calls: string[] = [];
    const adapter = new Proxy(fake('android'), {
      get(target, prop, receiver) {
        calls.push(`adapter.${String(prop)}`);
        return Reflect.get(target, prop, receiver);
      },
    });
    const resolve = async (p: Platform) => {
      calls.push(`resolveAdapter(${p})`);
      return adapter;
    };
    return { calls, resolve };
  };

  it('a bad bg refuses before any adapter call, naming the problem, its dimension and the recovery', async () => {
    const { calls, resolve } = untouched();
    const bad = contract([{ id: 'card', x: 10, w: 40, bg: '#white' }]);
    await expect(runVerification(request({ contract: bad, state: 'home', flow: 'pay' }), resolve)).rejects.toThrow(
      'verify: the layout contract has 1 invalid field in the tables this run would produce — refused before the run:\n' +
        "- color parity: anchor card: 'bg' value '#white' is neither #RRGGBB(AA) nor a <hue>.<colorN> token name.\n" +
        'Fix the contract and re-run; nothing was run on a device.',
    );
    expect(calls).toEqual([]);
    expect(sleeps).toEqual([]);
  });

  it('control for the above: the same contract with the bg fixed resolves both adapters and runs', async () => {
    const { calls, resolve } = untouched();
    const out = await runVerification(request({ contract: contract([{ id: 'card', x: 10, w: 40, bg: '#FFFFFF' }]) }), resolve);
    expect(calls).toContain('resolveAdapter(android)');
    expect(calls).toContain('resolveAdapter(ios)');
    expect(calls).toContain('adapter.screenshot');
    expect(out.sections.some((s) => s.startsWith('## color parity'))).toBe(true);
  });

  it.each([
    ['a repeated anchor id', contract([{ id: 'card', x: 10 }, { id: 'card', x: 20 }]), 'layout contract: anchors.1.id: duplicate anchor id "card" (anchors.0 has it)'],
    ['no anchor at all', contract([]), 'layout contract: anchors: '],
    ['a tolerance_pct of zero', { ...contract([{ id: 'card', x: 10 }]), tolerance_pct: 0 }, 'layout contract: tolerance_pct: '],
  ])('a contract in memory with %s is refused by the schema before any adapter call', async (_name, bad, message) => {
    const { calls, resolve } = untouched();
    await expect(runVerification(request({ contract: bad }), resolve)).rejects.toThrow(message);
    expect(calls).toEqual([]);
  });

  it('lists ALL problems across dimensions in one refusal — one edit, not one run per typo', async () => {
    const { calls, resolve } = untouched();
    const bad: LayoutContract = {
      screen: 's',
      tolerance_aspect_pct: '15',
      tolerance_size_pct: 0,
      anchors: [
        { id: 'card', bg: '#white', sample: 'fancy' },
        { id: 'title', text: 42 },
      ],
    };
    await expect(runVerification(request({ contract: bad }), resolve)).rejects.toThrow(
      'verify: the layout contract has 5 invalid fields in the tables this run would produce — refused before the run:\n' +
        '- rect parity: tolerance_aspect_pct must be a positive number, got "15"\n' +
        '- color parity: anchor card: unknown sample mode "fancy" — "dominant" or "patches".\n' +
        "- color parity: anchor card: 'bg' value '#white' is neither #RRGGBB(AA) nor a <hue>.<colorN> token name.\n" +
        '- text parity: tolerance_size_pct must be a positive number, got 0\n' +
        "- text parity: anchor title: 'text' is 42 — must be the exact rendered string.\n" +
        'Fix the contract and re-run; nothing was run on a device.',
    );
    expect(calls).toEqual([]);
  });

  describe('given a contractPath, the run loads the file itself', () => {
    const inTempDir = async <T>(run: (dir: string) => Promise<T>): Promise<T> => {
      const dir = await mkdtemp(join(tmpdir(), 'averi-contract-'));
      try {
        return await run(dir);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    };

    it('names the contract file in the refusal', async () => {
      await inTempDir(async (dir) => {
        const { calls, resolve } = untouched();
        const contractPath = join(dir, 'home.layout.json');
        await writeFile(contractPath, JSON.stringify(contract([{ id: 'card', x: 10, w: 40, bg: '#white' }])));
        await expect(runVerification(request({ contractPath }), resolve)).rejects.toThrow(
          `verify: the layout contract ${contractPath} has 1 invalid field in the tables this run would produce — refused before the run:\n` +
            "- color parity: anchor card: 'bg' value '#white' is neither #RRGGBB(AA) nor a <hue>.<colorN> token name.\n" +
            'Fix the contract and re-run; nothing was run on a device.',
        );
        expect(calls).toEqual([]);
      });
    });

    it("a typo'd path fails before any adapter is resolved", async () => {
      await inTempDir(async (dir) => {
        const { calls, resolve } = untouched();
        const contractPath = join(dir, 'no-such.layout.json');
        const failure = await runVerification(request({ contractPath }), resolve).then(
          () => undefined,
          (e: Error) => e.message,
        );
        expect(failure).toMatch(
          new RegExp(`^verify: layout contract ${escapeRegExp(contractPath)} could not be read: `),
        );
        expect(failure).toBe(
          `verify: layout contract ${contractPath} could not be read: ENOENT (no such file) — ` +
            'check `contractPath`, the path given for the layout contract (a relative one resolves against the ' +
            "server's working directory, not against averi.yaml); nothing was run on a device.",
        );
        expect(calls).toEqual([]);
      });
    });

    it('a relative path resolves against the working directory, and a miss says where it looked', async () => {
      await inTempDir(async (dir) => {
        const cwd = process.cwd();
        process.chdir(dir);
        try {
          const here = process.cwd();
          await writeFile(join(here, 'home.layout.json'), JSON.stringify(contract([{ id: 'card', x: 10, w: 40 }])));
          const adapters = { android: fake('android'), ios: fake('ios') };
          const out = await runVerification(request({ contractPath: 'home.layout.json' }), async (p) => adapters[p]);
          expect(out.sections.some((s) => s.includes('rect parity'))).toBe(true);

          const { calls, resolve } = untouched();
          await expect(runVerification(request({ contractPath: 'typo.layout.json' }), resolve)).rejects.toThrow(
            `verify: layout contract typo.layout.json could not be read (resolved to ${join(here, 'typo.layout.json')}): ENOENT (no such file) — `,
          );
          expect(calls).toEqual([]);
        } finally {
          process.chdir(cwd);
        }
      });
    });

    it('a path that is a directory says so, by its code and in words', async () => {
      await inTempDir(async (dir) => {
        const { calls, resolve } = untouched();
        await expect(runVerification(request({ contractPath: dir }), resolve)).rejects.toThrow(
          `verify: layout contract ${dir} could not be read: EISDIR (it is a directory, not a file) — `,
        );
        expect(calls).toEqual([]);
      });
    });

    it('a contract in memory AND a contractPath is refused, naming both — the types forbid it, a JS caller is told', async () => {
      await inTempDir(async (dir) => {
        const { calls, resolve } = untouched();
        const c = contract([{ id: 'card', x: 10, w: 40 }]);
        const contractPath = join(dir, 'home.layout.json');
        await writeFile(contractPath, JSON.stringify(c));
        const both = { ...request(), contract: c, contractPath } as unknown as Parameters<typeof runVerification>[0];
        await expect(runVerification(both, resolve)).rejects.toThrow(
          'verify: both `contract` and `contractPath` were given — pass one',
        );
        expect(calls).toEqual([]);
      });
    });

    it('a file that is not a contract fails the same way, naming the path', async () => {
      await inTempDir(async (dir) => {
        const { calls, resolve } = untouched();
        const contractPath = join(dir, 'broken.layout.json');
        await writeFile(contractPath, '{ not json');
        await expect(runVerification(request({ contractPath }), resolve)).rejects.toThrow(contractPath);
        expect(calls).toEqual([]);
      });
    });

    it('a valid file produces the same tables an in-memory contract does', async () => {
      await inTempDir(async (dir) => {
        const c = contract([{ id: 'card', x: 10, w: 40 }]);
        const contractPath = join(dir, 'home.layout.json');
        await writeFile(contractPath, JSON.stringify(c));
        const adapters = { android: fake('android'), ios: fake('ios') };
        const fromFile = await runVerification(request({ contractPath }), async (p) => adapters[p]);
        const inMemory = await runVerification(request({ contract: c }), async (p) => adapters[p]);
        expect(fromFile.sections.some((s) => s.includes('rect parity'))).toBe(true);
        expect(fromFile.sections).toEqual(inMemory.sections);
      });
    });
  });

  it('every problem line opens with the title of the table it belongs to', () => {
    const everyField: LayoutContract = {
      screen: 's',
      tolerance_de: '6',
      tolerance_size_pct: '10',
      tolerance_aspect_pct: '15',
      anchors: [
        { id: 'a', bg: '#white', sample: 'fancy' },
        { id: 'b', bg: 7 },
        { id: 'c', text: 42, text_dynamic: 'yes' },
      ],
    };
    const problems = contractProblems(everyField);
    expect(problems.map((line) => line.split(': ')[0])).toEqual([
      'rect parity',
      'color parity',
      'color parity',
      'color parity',
      'color parity',
      'text parity',
      'text parity',
      'text parity',
    ]);
  });

  it('a geometry-only contract is never refused for a colour or text field', async () => {
    const geometryOnly: LayoutContract = {
      screen: 's',
      tolerance_de: '6',
      tolerance_size_pct: '10',
      anchors: [{ id: 'card', x: 10, w: 40 }],
    };
    expect(contractProblems(geometryOnly)).toEqual([]);
    const adapters = { android: fake('android'), ios: fake('ios') };
    const out = await runVerification(request({ contract: geometryOnly }), async (p) => adapters[p]);
    expect(out.sections.map((s) => s.split('\n')[0])).toEqual(['## android', '## ios', '## rect parity']);
    expect(out.sections[2]).not.toContain('FAILED');
    expect(out.screenshots).toHaveLength(2);
  });

  it('…and a text-only opt-in is not refused for a colour field, nor a colour-only one for a text field', () => {
    const textOnly: LayoutContract = { screen: 's', tolerance_de: '6', anchors: [{ id: 'card', text: 'Hello' }] };
    expect(contractProblems(textOnly)).toEqual([]);
    const colorOnly: LayoutContract = { screen: 's', tolerance_size_pct: '10', anchors: [{ id: 'card', bg: '#FFFFFF' }] };
    expect(contractProblems(colorOnly)).toEqual([]);
    expect(contractProblems({ ...textOnly, tolerance_size_pct: '10' })).toEqual([
      'text parity: tolerance_size_pct must be a positive number, got "10"',
    ]);
    expect(contractProblems({ ...colorOnly, tolerance_de: '6' })).toEqual([
      'color parity: tolerance_de must be a positive number, got "6"',
    ]);
  });

  it('a bad bg_dark does not refuse the run: the light axis never reads it', async () => {
    const c = contract([{ id: 'card', x: 10, w: 40, bg: '#FFFFFF', bg_dark: '#white' }]);
    const out = await runVerification(request({ platforms: ['android'], contract: c }), async () => fake('android'));
    const color = out.sections.find((s) => s.startsWith('## color parity'));
    expect(color).toBeDefined();
    expect(color).not.toContain('FAILED');
  });

  it('a valid full contract (geometry, fill, copy, all three tolerances) has no problems and gets all three tables', async () => {
    const full: LayoutContract = {
      screen: 's',
      figma_frame_width: 100,
      tolerance_de: 6,
      tolerance_size_pct: 12,
      tolerance_aspect_pct: 15,
      anchors: [{ id: 'card', x: 10, w: 40, bg: '#FFFFFF', sample: 'patches', text: 'Hello', text_dynamic: false }],
    };
    expect(contractProblems(full)).toEqual([]);
    const adapters = { android: fake('android'), ios: fake('ios') };
    const out = await runVerification(
      request({
        contract: full,
        ocrEngine: { recognize: async (_png, regions) => regions.map((r) => ({ id: r.id, lines: [] })) },
      }),
      async (p) => adapters[p],
    );
    expect(out.sections.map((s) => s.split('\n')[0])).toEqual([
      '## android',
      '## ios',
      '## rect parity',
      '## color parity',
      '## text parity',
    ]);
    for (const section of out.sections) expect(section).not.toContain('FAILED:');
  });
});

describe('color parity opt-in', () => {
  it('is appended only when an anchor declares a fill', async () => {
    const withBg = await runVerification(
      request({ platforms: ['android'], contract: contract([{ id: 'card', x: 10, w: 40, bg: '#FFFFFF' }]) }),
      async () => fake('android'),
    );
    expect(withBg.sections.some((s) => s.startsWith('## color parity'))).toBe(true);

    const withoutBg = await runVerification(
      request({ platforms: ['android'], contract: contract([{ id: 'card', x: 10, w: 40 }]) }),
      async () => fake('android'),
    );
    expect(withoutBg.sections.some((s) => s.startsWith('## color parity'))).toBe(false);
  });

  it('notes an undecodable screenshot rather than failing the run', async () => {
    const adapter = fake('android');
    adapter.nextScreenshot = Buffer.from('not a png');
    const out = await runVerification(
      request({ platforms: ['android'], contract: contract([{ id: 'card', x: 10, w: 40, bg: '#FFFFFF' }]) }),
      async () => adapter,
    );

    const color = out.sections.find((s) => s.startsWith('## color parity'));
    expect(color).toContain('screenshot PNG decode failed');
    expect(color).toContain('SKIPPED: no leg produced both a UI tree and a decodable screenshot.');
  });
});

describe('the device screen behind the pixel tables', () => {
  const blindFake = (): FakeAdapter => {
    const adapter = fake('android');
    adapter.viewport = async () => {
      throw new Error('adb: device offline');
    };
    return adapter;
  };

  it('says so in the color table when the device screen could not be read', async () => {
    const out = await runVerification(
      request({ platforms: ['android'], contract: contract([{ id: 'card', x: 10, w: 40, bg: '#FFFFFF' }]) }),
      async () => blindFake(),
    );
    const color = out.sections.find((s) => s.startsWith('## color parity'));
    expect(color).toContain('scaled from the UI tree — no usable device screen size');
  });

  it('says so in the text table too, and the run survives it', async () => {
    const out = await runVerification(
      request({
        platforms: ['android'],
        contract: contract([{ id: 'card', text: 'CONTINUE' }]),
        ocrEngine: {
          recognize: async (_png, regions) =>
            regions.map((r) => ({ id: r.id, lines: [{ text: 'CONTINUE', confidence: 1, x: 0, y: 0, w: 10, h: 10 }] })),
        },
      }),
      async () => blindFake(),
    );
    const text = out.sections.find((s) => s.startsWith('## text parity'));
    expect(text).toContain('scaled from the UI tree — no usable device screen size');
    expect(text).toContain('CONTINUE');
  });

  it('carries the device-vs-tree disagreement into the text table, not just the color one', async () => {
    const adapter = fake('android');
    adapter.viewportSize = { width: 200, height: 400 };
    const out = await runVerification(
      request({
        platforms: ['android'],
        contract: contract([{ id: 'card', text: 'CONTINUE' }]),
        ocrEngine: {
          recognize: async (_png, regions) =>
            regions.map((r) => ({ id: r.id, lines: [{ text: 'CONTINUE', confidence: 1, x: 0, y: 0, w: 10, h: 10 }] })),
        },
      }),
      async () => adapter,
    );
    const text = out.sections.find((s) => s.startsWith('## text parity'));
    expect(text).toMatch(/android: scaled by the 200x400 DEVICE screen; the tree reads 100/);
  });

  it('a leg WITH a device screen says nothing — the note is for the degraded path only', async () => {
    const out = await runVerification(
      request({ platforms: ['android'], contract: contract([{ id: 'card', x: 10, w: 40, bg: '#FFFFFF' }]) }),
      async () => fake('android'),
    );
    const color = out.sections.find((s) => s.startsWith('## color parity'));
    expect(color).not.toContain('unavailable');
    expect(color).toContain('scale 1.000');
  });
});

describe('text parity opt-in', () => {
  const engine = (byId: Record<string, string>, h = 10): OcrEngine => ({
    recognize: async (_png, regions) =>
      regions.map((r) => ({
        id: r.id,
        lines: byId[r.id] === undefined ? [] : [{ text: byId[r.id], confidence: 1, x: 0, y: 0, w: 10, h }],
      })),
  });

  it('is appended only when an anchor declares text or text_dynamic', async () => {
    const withText = await runVerification(
      request({
        platforms: ['android'],
        contract: contract([{ id: 'card', text: 'Hello' }]),
        ocrEngine: engine({ card: 'Hello' }),
      }),
      async () => fake('android'),
    );
    expect(withText.sections.some((s) => s.startsWith('## text parity'))).toBe(true);

    const withoutText = await runVerification(
      request({ platforms: ['android'], contract: contract([{ id: 'card', x: 10, w: 40 }]) }),
      async () => fake('android'),
    );
    expect(withoutText.sections.some((s) => s.startsWith('## text parity'))).toBe(false);
  });

  it('compares the RENDERED copy: OCR sees text the tree does not carry', async () => {
    const out = await runVerification(
      request({
        platforms: ['android'],
        contract: contract([{ id: 'card', text: 'CONTINUE' }]),
        ocrEngine: engine({ card: 'PROCEED' }),
      }),
      async () => fake('android'),
    );
    const text = out.sections.find((s) => s.startsWith('## text parity'));
    expect(text).toContain('PROCEED');
    expect(text).toContain('COPY DRIFT');
  });

  it('a recognizer failure degrades to tree evidence with a note, never sinking the run', async () => {
    const failing: OcrEngine = { recognize: async () => { throw new Error('swiftc not found'); } };
    const out = await runVerification(
      request({
        platforms: ['android'],
        contract: contract([{ id: 'card', text: 'CONTINUE' }]),
        ocrEngine: failing,
      }),
      async () => fake('android'),
    );
    const text = out.sections.find((s) => s.startsWith('## text parity'));
    expect(text).toContain('OCR failed — swiftc not found');
    expect(text).toContain('text parity:');
    expect(out.screenshots).toHaveLength(1);
  });

  it('notes an undecodable screenshot instead of throwing out of the OCR pass', async () => {
    const adapter = fake('android');
    adapter.nextScreenshot = Buffer.from('not a png');
    const out = await runVerification(
      request({
        platforms: ['android'],
        contract: contract([{ id: 'card', text: 'CONTINUE' }]),
        ocrEngine: engine({ card: 'CONTINUE' }),
      }),
      async () => adapter,
    );
    const text = out.sections.find((s) => s.startsWith('## text parity'));
    expect(text).toContain('(android: OCR failed — screenshot PNG decode failed: ');
    expect(text).toContain('that platform compared from the tree.)');
    expect(text).toContain('text parity:');
  });

  it('a tree the scale walk cannot traverse fails the tables, not the leg', async () => {
    const adapter = fake('android');
    adapter.uiTree = async () => ({ ...node({ rect: { x: 0, y: 0, width: 0, height: 0 } }), children: undefined as unknown as UiNode[] });
    const out = await runVerification(
      request({
        platforms: ['android'],
        contract: contract([{ id: 'card', x: 10, w: 40, bg: '#FFFFFF', text: 'CONTINUE' }]),
        ocrEngine: engine({ card: 'CONTINUE' }),
      }),
      async () => adapter,
    );
    expect(out.sections[0]).toContain('## android');
    expect(out.sections[0]).toContain('appAlive: true');
    expect(out.screenshots).toHaveLength(1);
    const color = out.sections.find((s) => s.startsWith('## color parity'));
    expect(color).toMatch(/FAILED: color parity: android: the png scale could not be derived from this tree/);
    const text = out.sections.find((s) => s.startsWith('## text parity'));
    expect(text).toContain('OCR failed — text parity: the png scale could not be derived from this tree');
    const rect = out.sections.find((s) => s.startsWith('## rect parity'));
    expect(rect).toMatch(/FAILED: rect parity: android: the window width could not be derived from this tree/);
  });
});

describe('parityTable — the containment every table shares', () => {
  const leg = (platform: Platform): Parameters<typeof parityTable>[2][number] => ({
    status: 'fulfilled',
    value: { trace: [], results: [], final: { frame: { shot: Shot.ofPng(whitePng()), stability: 'settled', settledOver: 'screen', captures: 2 } }, health: platform },
  });

  it('a collector that throws for one leg degrades that leg to a note and compares the other', async () => {
    const { section, anchorsCompared } = await parityTable<string>('probe parity', ['android', 'ios'], [leg('android'), leg('ios')], {
      collect: (_leg, p) => {
        if (p === 'android') throw new Error('adb: device offline');
        return { value: `${p} artifact` };
      },
      empty: 'SKIPPED: nothing measured.',
      compare: (c) => ({ body: `compared ${Object.keys(c).join(',')}`, anchorsCompared: 3 }),
    });
    expect(section).toBe(
      '## probe parity\n(android: probe parity could not be measured — adb: device offline — compared without it)\ncompared ios',
    );
    expect(anchorsCompared).toBe(3);
  });

  it('a collector that rejects for every leg prints the empty message under the notes', async () => {
    const { section, anchorsCompared } = await parityTable<string>('probe parity', ['android'], [leg('android')], {
      collect: async () => {
        throw new Error('boom');
      },
      empty: 'SKIPPED: nothing measured.',
      compare: () => ({ body: 'never', anchorsCompared: 1 }),
    });
    expect(section).toBe('## probe parity\n(android: probe parity could not be measured — boom — compared without it)\nSKIPPED: nothing measured.');
    expect(anchorsCompared).toBe(0);
  });

  it('the run-level notes come first, then each leg\'s in platform order — the one order, deterministic', async () => {
    const { section } = await parityTable<string>('probe parity', ['android', 'ios'], [leg('android'), leg('ios')], {
      collect: async (_leg, p) => {
        await new Promise((r) => setTimeout(r, p === 'android' ? 10 : 0));
        return { value: p, notes: [`(${p}: caveat)`] };
      },
      empty: 'SKIPPED',
      runNotes: ['(run-level)'],
      compare: () => ({ body: 'body', anchorsCompared: 1 }),
    });
    expect(section).toBe('## probe parity\n(run-level)\n(android: caveat)\n(ios: caveat)\nbody');
  });
});

describe('the recognizer is decided only for a contract that opts into text', () => {
  it('a rect-only contract prints no OCR note, even on a host without OCR', async () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    try {
      const out = await runVerification(
        request({ platforms: ['android'], contract: contract([{ id: 'card', x: 10, w: 40, bg: '#FFFFFF' }]) }),
        async () => fake('android'),
      );
      for (const section of out.sections) expect(section).not.toContain('OCR unavailable');
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
  });
});

describe('OCR unavailable — one reason, quoted by both callers', () => {
  it('the text table degrades with the note and the ocr assert fails closed, both naming the one reason', async () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    try {
      const reason = ocrUnavailableReason();
      expect(reason).toBe('OCR needs the macOS Vision framework (this host is linux)');

      const out = await runVerification(
        request({ platforms: ['android'], contract: contract([{ id: 'card', text: 'CONTINUE' }]) }),
        async () => fake('android'),
      );
      const text = out.sections.find((s) => s.startsWith('## text parity'));
      expect(text).toContain(`(OCR unavailable — ${reason}. Compared from the accessibility tree only`);
      expect(text?.split('OCR unavailable').length).toBe(2);

      const result = await new Verifier(fake('android'), { pollMs: 5, timeoutMs: 100 }).assert({
        element: { id: 'card' },
        ocr: { text: 'CONTINUE' },
      });
      expect(result.pass).toBe(false);
      expect(result.detail).toContain(reason!);
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
  });
});

describe('one OCR choice per run — the text table and every leg\'s ocr asserts', () => {
  const recording = () => {
    const regionIds: string[] = [];
    const engine: OcrEngine = {
      recognize: async (_png, regions) => {
        regionIds.push(...regions.map((r) => r.id));
        return regions.map((r) => ({ id: r.id, lines: [{ text: 'CONTINUE', confidence: 1, x: 0, y: 0, w: 10, h: 10 }] }));
      },
    };
    return { engine, regionIds };
  };

  it('the request\'s engine reaches both legs\' ocr asserts and the table, decided once', async () => {
    const { engine, regionIds } = recording();
    const adapters = { android: fake('android'), ios: fake('ios') };
    // A host without Vision, so an assert that chose its own engine fails at once instead of compiling one.
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    const out = await runVerification(
      request({
        contract: contract([{ id: 'card', text: 'CONTINUE' }]),
        specs: [{ element: { id: 'card' }, ocr: { text: 'CONTINUE' } }],
        ocrEngine: engine,
      }),
      async (p) => adapters[p],
    ).finally(() => Object.defineProperty(process, 'platform', real));
    expect(vi.mocked(ocrEngineFor)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(ocrEngineFor)).toHaveBeenCalledWith(engine);
    expect(regionIds.filter((id) => id === 'element')).toHaveLength(2);
    expect(regionIds.filter((id) => id === 'card')).toHaveLength(2);
    expect(out.sections[0]).toContain('## android');
    expect(out.sections[0]).toMatch(/PASS.*renders text "CONTINUE"/);
    expect(out.sections[1]).toMatch(/PASS.*renders text "CONTINUE"/);
  });

  it('with no engine on a host without Vision, every leg\'s ocr assert fails closed on the run\'s one reason', async () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    try {
      const out = await runVerification(
        request({
          contract: contract([{ id: 'card', text: 'CONTINUE' }]),
          specs: [{ element: { id: 'card' }, ocr: { text: 'CONTINUE' } }],
        }),
        async (p) => fake(p),
      );
      expect(vi.mocked(ocrEngineFor)).toHaveBeenCalledTimes(1);
      const failed = `${ocrUnavailableReason()}; failing closed, rendered text unchecked`;
      expect(out.sections[0]).toContain(failed);
      expect(out.sections[1]).toContain(failed);
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
  });
});

describe('flow composition', () => {
  const FLOW_CFG = parseConfig(
    [
      'app:',
      '  android: { package: com.example.app }',
      'states:',
      '  ready:',
      '    detect: { element: { id: card } }',
      'flows:',
      '  open_card:',
      '    steps:',
      '      - tap: { id: card }',
    ].join('\n'),
  );

  it('ensures the state BEFORE running the flow, and traces both', async () => {
    const adapter = fake('android');
    const out = await runVerification(
      request({ platforms: ['android'], cfg: FLOW_CFG, state: 'ready', flow: 'open_card' }),
      async () => adapter,
    );

    const section = out.sections[0];
    expect(section).toContain('state ready: already active');
    expect(section).toContain('flow open_card: start');
    expect(section).toContain('flow open_card: done');
    expect(section.indexOf('state ready')).toBeLessThan(section.indexOf('flow open_card'));
    expect(adapter.taps).toEqual(['card']);
  });

  it('reports a flow failure as a failed leg rather than throwing', async () => {
    const adapter = fake('android');
    adapter.launch = async () => {
      throw new Error('launch failed');
    };
    const out = await runVerification(
      request({
        platforms: ['android'],
        cfg: parseConfig('app:\n  android: { package: com.example.app }\nflows:\n  relaunch:\n    steps:\n      - launch: {}\n'),
        flow: 'relaunch',
      }),
      async () => adapter,
    );
    expect(out.sections[0]).toContain('FAILED:');
    expect(out.sections[0]).toContain('launch failed');
  });

  it('an unknown state or flow is ONE refusal naming each, before any adapter is resolved', async () => {
    const calls: Platform[] = [];
    const resolve = async (p: Platform) => {
      calls.push(p);
      return fake(p);
    };
    const refused = await runVerification(request({ cfg: FLOW_CFG, state: 'nirvana', flow: 'nonexistent' }), resolve).catch(
      (e: unknown) => e as Error,
    );
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toBe(
      'Unknown state "nirvana" — known: ready\n' +
        'Unknown flow "nonexistent" — known: open_card\n' +
        'Nothing was run on a device.',
    );
    expect(calls).toEqual([]);
  });

  it('with no flows defined the refusal says so, rather than an empty list', async () => {
    const calls: Platform[] = [];
    const none = parseConfig('app:\n  android: { package: com.example.app }\n');
    await expect(
      runVerification(request({ cfg: none, flow: 'touch_card' }), async (p) => {
        calls.push(p);
        return fake(p);
      }),
    ).rejects.toThrow('Unknown flow "touch_card" — averi.yaml defines no flows\nNothing was run on a device.');
    expect(calls).toEqual([]);
  });

  it('a flow that fails after the state was ensured keeps the state\'s lines in the FAILED section', async () => {
    const wiping = parseConfig(
      [
        'app:',
        '  android: { package: com.example.app }',
        'states:',
        '  ready:',
        '    detect: { element: { id: card } }',
        '    reach: [cold]',
        'flows:',
        '  cold:',
        '    steps:',
        '      - launch: { clearState: true }',
        '  relaunch:',
        '    steps:',
        '      - launch: {}',
      ].join('\n'),
    );
    const login = node({
      role: 'container',
      rect: { x: 0, y: 0, width: 100, height: 200 },
      children: [node({ identifier: 'login_button', label: 'Log in', rect: { x: 10, y: 10, width: 40, height: 40 } })],
    });
    const adapter = new FakeAdapter({ s: SCREEN, login }, 'login');
    adapter.platform = 'android';
    adapter.nextScreenshot = whitePng();
    const launch = adapter.launch.bind(adapter);
    adapter.launch = async (appId, opts) => {
      if (opts?.clearState !== true) throw new Error('launch failed');
      const launched = await launch(appId, opts);
      adapter.current = 's';
      return launched;
    };
    const out = await runVerification(
      request({ platforms: ['android'], cfg: wiping, state: 'ready', flow: 'relaunch' }),
      async () => adapter,
    );
    const section = out.sections[0];
    expect(section).toContain('FAILED: launch failed');
    expect(section).toContain('Steps that ran before the failure:');
    expect(section).toContain('⚠ clearState: app state wiped');
    expect(section).toContain('state ready: reached');
  });

  it('a state and a flow in one leg open with ONE environment line', async () => {
    const cfg = parseConfig(
      [
        'app:',
        '  android: { package: com.example.app }',
        'credentials:',
        '  username: plain-user',
        'environments:',
        '  staging:',
        '    credentials:',
        '      username: staging-user',
        'states:',
        '  ready:',
        '    detect: { element: { id: card } }',
        'flows:',
        '  open_card:',
        '    steps:',
        '      - tap: { id: card }',
      ].join('\n'),
    );
    const out = await runVerification(
      request({ platforms: ['android'], cfg, state: 'ready', flow: 'open_card', environment: 'staging' }),
      async () => fake('android'),
    );
    const section = out.sections[0];
    expect(section.split('\n').filter((l) => l.startsWith('environment staging'))).toHaveLength(1);
    expect(section.indexOf('environment staging')).toBeLessThan(section.indexOf('state ready'));
  });
});

describe('assert verdict line', () => {
  it('is omitted entirely when no asserts were requested — the default verify call', async () => {
    const out = await runVerification(request({ platforms: ['android'], specs: [] }), async () =>
      fake('android'),
    );
    expect(out.sections[0]).not.toContain('asserts passed');
    expect(out.sections[0]).not.toContain('asserts FAILED');
  });

  it('states the total when every assert passed', async () => {
    const out = await runVerification(
      request({ platforms: ['android'], specs: [{ element: { id: 'card' } }] }),
      async () => fake('android'),
    );
    expect(out.sections[0]).toContain('All 1 asserts passed');
  });
});

describe('tree read is gated and ordered', () => {
  function tracked(): { adapter: FakeAdapter; ops: string[] } {
    const adapter = fake('android');
    const ops: string[] = [];
    const tree = adapter.uiTree.bind(adapter);
    const shot = adapter.screenshot.bind(adapter);
    adapter.uiTree = async () => {
      ops.push('uiTree');
      return tree();
    };
    adapter.screenshot = async () => {
      ops.push('screenshot');
      return shot();
    };
    return { adapter, ops };
  }

  it('does not read the tree at all without a contract', async () => {
    const { adapter, ops } = tracked();
    await runVerification(request({ platforms: ['android'] }), async () => adapter);
    expect(ops).toEqual(['screenshot', 'screenshot']);
  });

  const color = { element: { id: 'card' }, color: { expected: '#FFFFFF' } };
  const settledPair = ['uiTree', 'screenshot', 'screenshot'];

  it('returns the settled frame its last colour assert left, no new capture, and asks the health after it', async () => {
    const { adapter, ops } = tracked();
    adapter.isAppRunning = async () => {
      ops.push('health');
      return true;
    };
    const out = await runVerification(request({ platforms: ['android'], specs: [color, color] }), async () => adapter);
    expect(ops).toEqual(['screenshot', ...settledPair, 'health']);
    expect(out.screenshots).toEqual([adapter.nextScreenshot]);
    expect(out.sections[0]).toMatch(/\nappAlive: true$/);
  });

  it('captures a new frame when the health check finds the app gone, or cannot ask: the picture is of the screen now', async () => {
    const home = Buffer.from('the home screen');
    for (const [answer, line] of [
      [() => Promise.resolve(false), 'appAlive: false'],
      [() => Promise.reject(new Error('device offline')), 'appAlive: unknown'],
    ] as const) {
      const { adapter, ops } = tracked();
      adapter.isAppRunning = async () => {
        ops.push('health');
        adapter.nextScreenshot = home;
        return answer();
      };
      const out = await runVerification(request({ platforms: ['android'], specs: [color] }), async () => adapter);
      expect(ops).toEqual([...settledPair, 'health', 'screenshot', 'screenshot']);
      expect(out.screenshots).toEqual([home]);
      expect(out.sections[0]).toContain(line);
    }
  });

  it('captures a new frame where a contract needs a tree, or the last assert read afresh or failed', async () => {
    const withContract = tracked();
    await runVerification(
      request({ platforms: ['android'], specs: [color], contract: contract([{ id: 'card', x: 10, w: 40 }]) }),
      async () => withContract.adapter,
    );
    expect(withContract.ops).toEqual([...settledPair, 'screenshot', 'screenshot', 'uiTree']);
    const read = tracked();
    await runVerification(request({ platforms: ['android'], specs: [color, { element: { id: 'card' }, rect: { x: 10, frameWidth: 100 } }] }), async () => read.adapter);
    expect(read.ops).toEqual([...settledPair, 'uiTree', 'screenshot', 'screenshot']);
    useVirtualTime();
    const wrong = { ...color, color: { expected: '#000000' }, timeout: '1s' };
    const alone = tracked();
    await new Verifier(alone.adapter).assert(wrong);
    const failed = tracked();
    await runVerification(request({ platforms: ['android'], specs: [wrong] }), async () => failed.adapter);
    expect(failed.ops).toEqual([...alone.ops, 'screenshot', 'screenshot']);
  });

  it('captures a new frame after one that settled over the element alone: a clock ticked elsewhere on it', async () => {
    const { adapter, ops } = tracked();
    const image = PNG.sync.read(whitePng());
    let tick = 0;
    adapter.screenshot = async () => {
      ops.push('screenshot');
      if (tick < 4) image.data[image.data.length - 4] = ++tick;
      return PNG.sync.write(image);
    };
    const out = await runVerification(request({ platforms: ['android'], specs: [color] }), async () => adapter);
    expect(out.sections[0]).toContain('All 1 asserts passed');
    expect(ops).toEqual([...settledPair, ...settledPair, 'screenshot', 'screenshot']);
  });

  it('captures a new frame once the one left is over a second old', async () => {
    useVirtualTime();
    const { adapter, ops } = tracked();
    const engine: OcrEngine = {
      recognize: async (_png, regions) => {
        vi.advanceTimersByTime(1_001);
        return regions.map((r) => ({ id: r.id, lines: [{ text: 'OK', confidence: 1, x: 0, y: 0, w: 20, h: 10 }] }));
      },
    };
    await runVerification(request({ platforms: ['android'], specs: [{ element: { id: 'card' }, ocr: { text: 'OK' } }], ocrEngine: engine }), async () => adapter);
    expect(ops).toEqual([...settledPair, 'screenshot', 'screenshot']);
  });

  it('starts the PNG encode beside the health check; one that fails fails the call, not the process', async () => {
    const { adapter, ops } = tracked();
    // Not a spy: one handles the promise it returns, and would hide a rejection nobody else handles.
    const { png } = Shot.prototype;
    Shot.prototype.png = () => {
      ops.push('encode');
      return Promise.reject(new Error('no room'));
    };
    adapter.isAppRunning = async () => {
      ops.push('health');
      await new Promise((r) => setTimeout(r, 5));
      return true;
    };
    try {
      await expect(runVerification(request({ platforms: ['android'] }), async () => adapter)).rejects.toThrow('no room');
    } finally {
      Shot.prototype.png = png;
    }
    expect(ops.slice(0, 4)).toEqual(['screenshot', 'screenshot', 'encode', 'health']);
  });

  /** uiautomator reports live bounds during an animation: a tree read before the png settled would not match it. */
  it('reads the tree AFTER the png has settled, so the tree describes the frame the wait found still', async () => {
    const { adapter, ops } = tracked();
    await runVerification(
      request({ platforms: ['android'], contract: contract([{ id: 'card', x: 10, w: 40 }]) }),
      async () => adapter,
    );
    expect(ops.indexOf('uiTree')).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf('uiTree')).toBeGreaterThan(ops.lastIndexOf('screenshot'));
  });
});

describe('baselineDir reaches the Verifier', () => {
  it('writes a first-run baseline under the requested directory', async () => {
    const { mkdtemp, readdir } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = await mkdtemp(join(tmpdir(), 'averi-baseline-'));
    try {
      const out = await runVerification(
        request({
          platforms: ['android'],
          baselineDir: dir,
          specs: [{ screenshot: { baseline: 'dash' } }],
        }),
        async () => fake('android'),
      );

      expect(out.sections[0]).toContain('baseline created at');
      expect(await readdir(join(dir, 'android'))).toEqual(['dash.png']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('color parity per-leg notes', () => {
  it('names the leg whose UI tree could not be read', async () => {
    const ok = fake('android');
    const broken = fake('ios');
    broken.uiTree = async () => {
      throw new Error('null root node');
    };
    const out = await runVerification(
      request({ contract: contract([{ id: 'card', x: 10, w: 40, bg: '#FFFFFF' }]) }),
      async (p) => (p === 'android' ? ok : broken),
    );

    const color = out.sections.find((s) => s.startsWith('## color parity'));
    expect(color).toContain('(ios: UI tree read failed');
    expect(color).toContain('null root node');
    expect(color).not.toContain('SKIPPED');
  });
});

describe('a leg whose final screenshot is refused', () => {
  const STATE_CFG = parseConfig(
    [
      'app:',
      '  android: { package: com.example.app }',
      '  ios: { bundleId: com.example.app }',
      'states:',
      '  ready:',
      '    detect: { element: { id: card } }',
    ].join('\n'),
  );
  const REFUSAL = '`adb -s emulator-5554 exec-out screencap -p` on device emulator-5554 returned 0 bytes — not a PNG';
  const refusing = (platform: Platform): FakeAdapter => {
    const adapter = fake(platform);
    adapter.screenshot = async () => {
      throw new Error(`${REFUSAL}\nsecond line, not quoted`);
    };
    return adapter;
  };

  it('keeps the trace, the asserts and the health line, adds the ⚠ line, and returns no image for that leg', async () => {
    const adapters = { android: refusing('android'), ios: fake('ios') };
    const out = await runVerification(
      request({ cfg: STATE_CFG, state: 'ready', specs: [{ element: { id: 'card' } }] }),
      async (p) => adapters[p],
    );
    const android = out.sections[0];
    expect(android).toMatch(/^## android\n/);
    expect(android).not.toContain('FAILED');
    expect(android).toContain('state ready: already active');
    expect(android).toContain('PASS');
    expect(android).toContain(`\n⚠ screenshot: ${REFUSAL} — no image is returned\nappAlive: true`);
    expect(android).not.toContain('second line');
    expect(out.sections[1]).not.toContain('⚠ screenshot');
    expect(out.screenshots).toEqual([adapters.ios.nextScreenshot]);
  });

  it('a parity table notes the leg without a screenshot and compares what is left', async () => {
    const adapters = { android: refusing('android'), ios: fake('ios') };
    const out = await runVerification(
      request({ contract: { screen: 's', figma_frame_width: 100, anchors: [{ id: 'card', x: 10, w: 40 }] } }),
      async (p) => adapters[p],
    );
    const rect = out.sections.find((s) => s.startsWith('## rect parity'));
    expect(rect).toContain(`(android: no screenshot — ${REFUSAL} — compared without it)`);
  });
});

describe('runVerification — the read hand-off of a leg (ADR 0030)', () => {
  const STATEFUL = parseConfig(
    [
      'app:',
      '  android: { package: com.example.app }',
      'states:',
      '  on_card:',
      '    detect: { element: { id: card } }',
    ].join('\n'),
  );

  it('a leg with a state and an element assert reads the tree once for both', async () => {
    const adapter = fake('android');
    let reads = 0;
    const real = adapter.uiTree.bind(adapter);
    adapter.uiTree = async () => {
      reads++;
      return real();
    };
    const out = await runVerification(
      request({ platforms: ['android'], cfg: STATEFUL, state: 'on_card', specs: [{ element: { id: 'card' } }] }),
      async () => adapter,
    );
    expect(out.sections[0]).toContain('PASS');
    expect(reads).toBe(1);
  });

});
