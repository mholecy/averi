import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { SOURCE_ROUTE, wdaProjectPath, WdaServer } from '../../src/adapters/wda.js';
import { ACTIONS_ROUTE, BLOCKS, copyWda, differing, IDLE_REPEAT, IDLES, judgeActions, judgeIdle, measureWda, MOMENTS, OFFSETS_MS, PAIRS, patchedSource, READS, REST, wdaGround, type Build, type WdaGround } from '../../scripts/truth/measure-wda.js';
import { IosLab } from '../../scripts/truth/lab-device.js';
import type { LabState } from '../../scripts/truth/schema.js';

const HELPERS = 'WebDriverAgentLib/Categories/XCUIApplication+FBHelpers.m';
const installed = dirname(wdaProjectPath());

describe('the patch', () => {
  it("fits the installed WebDriverAgent and puts its one customActions line under the exclusion", () => {
    const text = readFileSync(join(installed, HELPERS), 'utf8');
    const patched = patchedSource(text)!;
    const added = patched.split('\n').filter((l) => !text.split('\n').includes(l));
    expect(added).toEqual(['  if (![excludedAttributes containsObject:@"customActions"]) {', '    info[@"customActions"] = FBValueOrNull(wrappedSnapshot.wdCustomActions);']);
    expect(patched.split('\n')).toHaveLength(text.split('\n').length + 2);
  });

  it('does not fit a text whose line moved, changed or came twice', () => {
    const text = readFileSync(join(installed, HELPERS), 'utf8');
    expect(patchedSource(text.replace('wrappedSnapshot.wdCustomActions', 'nil'))).toBeUndefined();
    expect(patchedSource(text.replace('  info[@"rect"]', '  info[@"box"]'))).toBeUndefined();
    expect(patchedSource(text + text)).toBeUndefined();
  });

  it('copies two packages, one patched; a package it does not fit is not copied', () => {
    const dir = mkdtempSync(join(tmpdir(), 'measure-wda-'));
    try {
      const from = join(dir, 'from');
      mkdirSync(dirname(join(from, HELPERS)), { recursive: true });
      writeFileSync(join(from, HELPERS), 'other');
      expect(copyWda(from, join(dir, 'work'))).toContain('the patch does not fit');
      expect(existsSync(join(dir, 'work'))).toBe(false);
      const text = readFileSync(join(installed, HELPERS), 'utf8');
      writeFileSync(join(from, HELPERS), text);
      expect(copyWda(from, join(dir, 'work'))).toBeUndefined();
      expect(readFileSync(join(dir, 'work/unpatched/package', HELPERS), 'utf8')).toBe(text);
      expect(readFileSync(join(dir, 'work/patched/package', HELPERS), 'utf8')).toBe(patchedSource(text));
      expect(readFileSync(join(from, HELPERS), 'utf8')).toBe(text);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

interface Fake {
  misfit?: string;
  cost?: (build: Build, block: number) => number;
  unpatched?: boolean;
  otherTree?: boolean;
  waits?: number;
  rest?: number;
  jitter?: () => number;
  still?: boolean;
  deaf?: boolean;
  noStart?: string;
}
const MOVES = [400, 1000];

function fake(o: Fake = {}) {
  let clock = 0;
  let cell = '';
  let started = 0;
  let readyAt = 0;
  let idle = 10;
  let block = 0;
  const calls: string[] = [];
  const files: string[] = [];
  const node = (id: string, y: number, extra: object) => ({ type: 'Button', rawIdentifier: id, name: id, label: id, value: null, rect: { x: 0, y, width: 100, height: 40 }, isEnabled: '1', isVisible: '1', ...extra });
  const g: WdaGround = {
    bundle: 'lab.app',
    lab: {
      udid: 'U',
      launch: async (c: string) => ((cell = c), (started = clock), (readyAt = clock += 1000), {} as LabState),
      state: async () => ({ cell, ready: clock >= readyAt }) as LabState,
      simctl: async (...args: string[]) => {
        if (args[0] === 'launch') {
          if (args.at(-1) === o.noStart) throw new Error('no launch');
          [cell, started, readyAt] = [args.at(-1)!, clock, clock + 2000];
        }
        return { stdout: '' };
      },
      close: async () => void calls.push('close'),
    },
    copies: () => o.misfit,
    async up(build) {
      calls.push(`up ${build}`);
      block++;
      return {
        async read(route) {
          expect(route).toBe(build === 'lab' ? SOURCE_ROUTE : ACTIONS_ROUTE);
          const moving = build === 'lab' && !['form-basic', 'held-spinners'].includes(cell) && clock - started >= MOVES[0] && clock - started < MOVES[1];
          const waited = idle === 10 && build === 'lab' ? (cell === 'held-spinners' ? (o.rest ?? 0) : moving ? (o.waits ?? 0) : 0) : 0;
          const ms = build === 'lab' ? 50 + waited + (o.jitter?.() ?? 0) : (o.cost?.(build, block) ?? 50);
          clock += ms;
          const y = moving && waited === 0 && o.still !== true ? 300 : 100;
          const extra = build === 'unpatched' || o.unpatched === true ? { customActions: null } : {};
          const body = { sessionId: 's', value: { type: 'Application', label: 'Lab', rect: { x: 0, y: 0, width: 402, height: 874 }, ...extra, children: [node(`lab.${cell}.A`, build === 'patched' && o.otherTree === true ? 101 : y, extra)] } };
          return { ms, body };
        },
        async settings(set) {
          if (set !== undefined && o.deaf !== true) idle = set.waitForIdleTimeout as number;
          return { waitForIdleTimeout: idle };
        },
        end: async () => void calls.push(`end ${build}`),
      };
    },
    write: (file) => void files.push(file),
    wait: async (ms) => void (clock += Math.max(ms, 1)),
    now: () => clock,
  };
  return { g, calls, files };
}

describe('a252-actions', () => {
  const run = (o: Fake = {}) => measureWda('a252-actions', fake(o).g);
  const cheaper: Fake = { cost: (b) => (b === 'patched' ? 60 : 100) };

  it('A/B/B/A/A/B, a start a block and every one ended; a clear gain with equal trees says CHANGE', async () => {
    const { g, calls, files } = fake(cheaper);
    const a = await measureWda('a252-actions', g);
    expect(calls).toEqual([...['unpatched', 'patched', ...BLOCKS].flatMap((b) => [`up ${b}`, `end ${b}`]), 'close']);
    expect(a).toMatchObject({ missing: [], said: expect.stringMatching(/^CHANGE averi .*sheet-long-list \(2 nodes\) 100 ms with, 60 without: 40 %/) });
    expect(a.wrong).toBeUndefined();
    expect(a.readings).toHaveLength(2 * BLOCKS.length);
    expect((a.readings as { ms: number[] }[]).every((r) => r.ms.length === READS)).toBe(true);
    expect(files.sort()).toEqual(['scroll-bounded.patched.wda.json', 'scroll-bounded.unpatched.wda.json', 'sheet-long-list.patched.wda.json', 'sheet-long-list.unpatched.wda.json']);
  });

  it('a small gain, a few milliseconds, or one within the blocks’ spread says LEAVE', async () => {
    expect((await run({ cost: (b) => (b === 'patched' ? 90 : 100) })).said).toMatch(/^LEAVE it/);
    expect((await run({ cost: (b) => (b === 'patched' ? 12 : 20) })).said).toMatch(/^LEAVE it/);
    expect((await run({ cost: (b, block) => (b === 'patched' ? 60 : block === 3 ? 55 : 100) })).said).toMatch(/^LEAVE it.*within the blocks' spread/);
  });

  it('another tree is wrong, whatever the gain', async () => {
    expect((await run({ ...cheaper, otherTree: true })).wrong).toBe("averi's tree is another one without customActions: scroll-bounded, sheet-long-list");
  });

  it('CHANGE is never said beside a tree that differs, nor beside something missing', async () => {
    expect((await run({ ...cheaper, otherTree: true })).said).toMatch(/^LEAVE it/);
    const blocks = (await run(cheaper)).readings;
    const judged = (missing: string[]) => judgeActions({ leg: 'a252-actions', question: '', missing, readings: blocks }).said;
    expect(judged([])).toMatch(/^CHANGE averi/);
    expect(judged(['block 6 (patched): build failed'])).toMatch(/^CANNOT TELL/);
  });

  it('a patch that does not fit starts nothing; one that is not in the build tells nothing', async () => {
    const { g, calls } = fake({ misfit: 'the patch does not fit' });
    expect(await measureWda('a252-actions', g)).toMatchObject({ missing: ['the patch does not fit'], readings: [] });
    expect(calls).toEqual(['close']);
    expect((await run({ unpatched: true })).missing[0]).toContain('the patched build still sent customActions');
  });

  it('a build that fails is missing, not thrown; past the bound the rest is missing', async () => {
    const { g } = fake();
    g.up = async () => Promise.reject(new Error('build failed\nmore'));
    expect(await measureWda('a252-actions', g)).toMatchObject({ leg: 'a252-actions', missing: ['build failed'] });
    const slow = await run({ cost: () => 5000 });
    expect(slow.missing.at(-1)).toBe("block 6 (patched): past the leg's bound");
  });
});

describe('a252-idle', () => {
  const run = (o: Fake = {}) => measureWda('a252-idle', fake(o).g);
  const FIRST = MOMENTS.length * OFFSETS_MS.length * 2 * IDLE_REPEAT + REST.length * 2 * 5;
  const second = (a: { readings: unknown[] }) => (a.readings as { pass: number; moment: string; offset?: number; idle: number }[]).filter((r) => r.pass === 2);

  it('no read waits: LEAVE, though the screens moved, and nothing is read again', async () => {
    const a = await run();
    expect(a.missing).toEqual([]);
    expect(a.said).toMatch(/^LEAVE it, no wait of 100 ms: launch does not wait \(at most 0 ms at 100, still moving 0 of 12 under 0/);
    expect(a.said).toMatch(/push does not wait .*still moving [1-9]\d* of 12 under 0 and [1-9]/);
    expect(a.readings).toHaveLength(FIRST);
  });

  it('it waits, and 0 gives a moving tree there: LEAVE until a settle trial, told by the first such place read again', async () => {
    const a = await run({ waits: 600 });
    expect(a.said).toMatch(/^LEAVE it until a settle trial.*: push at 500 ms: .*push waits \(at most 600 ms/);
    expect(a.missing).toEqual([]);
    expect(second(a)).toHaveLength(2 * PAIRS);
  });

  it('it waits where nothing moves: CHANGE, and only that place is read again, as often under both', async () => {
    const a = await run({ rest: 5000 });
    expect(a.said).toMatch(/^CHANGE averi, endless spinners waited for nothing: .*endless spinners waits \(at most 5000 ms\)/);
    expect(a.missing).toEqual([]);
    expect(second(a).map((r) => [r.moment, r.idle])).toEqual(Array.from({ length: PAIRS }, (_, i) => (i % 2 === 0 ? [10, 0] : [0, 10])).flat().map((s) => ['endless spinners', s]));
  });

  it('a motion no read met, a setting not taken, a cell that does not start: each missing', async () => {
    expect((await run({ still: true })).missing).toEqual(['push', 'sheet', 'keyboard rising'].map((m) => `${m}: no read under 0 met the motion, so nothing is told of it`));
    expect((await run({ deaf: true })).missing[0]).toBe('launch at 100 ms, idle 0, 1: WebDriverAgent keeps waitForIdleTimeout 10, not 0');
    const lost = await run({ noStart: 'sheet-medium' });
    expect(lost.missing[0]).toBe('sheet at 100 ms, idle 10, 1: no launch');
    expect(lost.missing.at(-1)).toBe('sheet: not read under both settings');
    expect(lost.said).toMatch(/^CANNOT TELL/);
  });

  it('a trial that broke off once is read again', async () => {
    const { g } = fake();
    const launch = g.lab.simctl;
    let failed = false;
    g.lab.simctl = async (...args) => {
      if (args[0] === 'launch' && !failed) {
        failed = true;
        throw new Error('once');
      }
      return launch(...args);
    };
    const a = await measureWda('a252-idle', g);
    expect(a).toMatchObject({ missing: [], notes: ['launch at 100 ms, idle 10, 1: once'] });
    expect(a.readings).toHaveLength(FIRST);
  });

  it('its bound holds, and the WebDriverAgent is ended', async () => {
    const { g, calls } = fake({ rest: 300_000 });
    const a = await measureWda('a252-idle', g);
    expect(a.missing.some((m) => m.includes("past the leg's bound"))).toBe(true);
    expect(a.said).toMatch(/^CANNOT TELL/);
    expect(calls).toEqual(['up lab', 'end lab', 'close']);
  });

  describe('over noise', () => {
    const noise = (most: number, seed: number) => {
      let state = seed;
      return () => (most * (state = (state * 16807) % 2147483647)) / 2147483647;
    };
    const RUNS = 100;
    const verdicts = async (most: number, o: Fake = {}) => {
      const said: string[] = [];
      for (let i = 1; i <= RUNS; i++) {
        const a = await run({ ...o, jitter: noise(most, i * 7919) });
        said.push(a.missing.length > 0 && a.said!.startsWith('LEAVE') ? `CANNOT TELL, ${a.said}` : a.said!);
      }
      return { said, of: (word: string) => said.filter((s) => s.startsWith(word)).length };
    };

    it.each([100, 300, 900])('no wait at all, up to %i ms of noise a read: CHANGE in under 5 % of the runs', async (most) => {
      expect((await verdicts(most)).of('CHANGE')).toBeLessThan(0.05 * RUNS);
    }, 120_000);

    it('a wait of 300 ms is found: CHANGE at up to 100 ms of noise, and never no wait at any', async () => {
      expect((await verdicts(100, { rest: 300 })).of('CHANGE averi, endless spinners')).toBe(RUNS);
      const more = await verdicts(300, { rest: 300 });
      expect(more.said.filter((s) => /endless spinners waits/.test(s)).length).toBeGreaterThanOrEqual(0.95 * RUNS);
      for (const v of [more, await verdicts(900, { rest: 300 })]) expect(v.of('LEAVE it, no wait')).toBe(0);
    }, 120_000);
  });
});

describe('judgeIdle', () => {
  const judged = (pairs: { ms: [number, number]; at?: [number, number]; moving?: [boolean, boolean] }[], first10 = [350, 350, 350]) => {
    const row = (moment: string, offset: number | undefined, idle: number, ms: number, more: object) => ({ moment, cell: 'c', idle, ...(offset !== undefined && { offset, at: offset, differs: moment === 'launch' ? 0 : 2 }), ms, pass: 1, ...more });
    const first = [...MOMENTS.flatMap((m) => OFFSETS_MS.map((o) => [m.moment, o] as const)), ...REST.map((r) => [r.moment, undefined] as const)].flatMap(([m, o]) =>
      first10.flatMap((ms) => IDLES.map((s) => row(m, o, s, s === 10 && m === 'push' && o === 500 ? ms : 50, {}))));
    const second = pairs.flatMap(({ ms, at = [500, 500], moving = [true, true] }, pair) => IDLES.map((s, i) => row('push', 500, s, ms[i], { pass: 2, pair, at: at[i], differs: moving[i] ? 2 : 0 })));
    return judgeIdle({ leg: 'a252-idle', question: '', missing: [], readings: [...first, ...second] });
  };
  const six = (p: Parameters<typeof judged>[0][number]) => Array.from({ length: PAIRS }, () => p);

  it('CHANGE wants every read under 10 above every one under 0', () => {
    expect(judged(six({ ms: [350, 50] }))).toMatchObject({ missing: [], said: expect.stringMatching(/^CHANGE averi, push waited/) });
    const one = judged([...six({ ms: [350, 50] }).slice(1), { ms: [350, 360] }]);
    expect(one).toMatchObject({ missing: [expect.stringContaining('push at 500 ms')], said: expect.stringMatching(/^CANNOT TELL/) });
  });

  it('a pair whose reads began apart is not counted, and too few pairs tell nothing', () => {
    const a = judged([...six({ ms: [350, 50] }).slice(1), { ms: [350, 50], at: [500, 650] }]);
    expect(a).toMatchObject({ missing: [expect.stringContaining(`5 of ${PAIRS} pairs`)], said: expect.stringMatching(/^CANNOT TELL/) });
  });

  it('one more moving tree under 0 than under 10 keeps the setting', () => {
    expect(judged([...six({ ms: [350, 50] }).slice(1), { ms: [350, 50], moving: [false, true] }]).said).toMatch(/^LEAVE it until a settle trial/);
  });

  it('a first difference that the second pass does not bear out is no wait', () => {
    expect(judged(six({ ms: [50, 50] }))).toMatchObject({ missing: [], said: expect.stringMatching(/^LEAVE it, no wait/) });
  });

  it('one long read in three is a doubt; read again and still apart, nothing is told', () => {
    const now = (tens: number[]) => judged(tens.map((ten) => ({ ms: [ten, 50] })), [50, 50, 350]);
    expect(now([])).toMatchObject({ missing: [expect.stringContaining('push at 500 ms: 0 of 6 pairs')], said: expect.stringMatching(/^CANNOT TELL/) });
    expect(now([50, 50, 50, 50, 350, 350])).toMatchObject({ missing: [expect.stringContaining('too far apart')], said: expect.stringMatching(/^CANNOT TELL/) });
    expect(now([50, 50, 50, 50, 50, 350]).said).toMatch(/^LEAVE it, no wait/);
  });
});

it('differing: a node moved counts on both sides, one added once, none for the same tree', () => {
  const tree = (...ys: number[]) => parseWdaSourceValue({ value: { type: 'Application', rect: { x: 0, y: 0, width: 402, height: 874 }, children: ys.map((y) => ({ type: 'Button', name: 'a', label: 'a', rect: { x: 0, y, width: 9, height: 9 } })) } });
  expect([differing(tree(1, 2), tree(1, 2)), differing(tree(1), tree(2)), differing(tree(1, 1), tree(1))]).toEqual([0, 2, 1]);
});

it('an up whose first read fails ends the server it started, and says why the read failed', async () => {
  const [started, ended]: [unknown[], unknown[]] = [[], []];
  const source = vi.spyOn(WdaServer.prototype, 'source').mockImplementation(async function (this: WdaServer) {
    started.push(this);
    throw new Error('GET /source did not complete');
  });
  const shutdown = vi.spyOn(WdaServer.prototype, 'shutdown').mockImplementation(async function (this: WdaServer) {
    ended.push(this);
    throw new Error('the server did not end');
  });
  const work = mkdtempSync(join(tmpdir(), 'measure-wda-'));
  try {
    const g = wdaGround({ lab: new IosLab('U'), work, write: () => undefined, wait: async () => undefined });
    for (let i = 1; i <= 2; i++) {
      await expect(g.up('patched')).rejects.toThrow('GET /source did not complete');
      expect(ended).toEqual(started);
      expect(ended).toHaveLength(i);
    }
    await g.shutdown();
    expect(ended).toHaveLength(2);
  } finally {
    source.mockRestore();
    shutdown.mockRestore();
    rmSync(work, { recursive: true, force: true });
  }
});
