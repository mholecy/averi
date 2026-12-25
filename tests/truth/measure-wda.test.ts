import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { SOURCE_ROUTE, wdaProjectPath } from '../../src/adapters/wda.js';
import { ACTIONS_ROUTE, BLOCKS, copyWda, differing, measureWda, OFFSETS_MS, patchedSource, READS, WDA_LEGS, type Build, type WdaGround } from '../../scripts/truth/measure-wda.js';
import type { LabState } from '../../scripts/truth/schema.js';

// A252's legs off the device: the patch on the installed WebDriverAgent's own text, and both legs over a fake
// WebDriverAgent with a clock of its own. What a read costs is what the owner's run is for.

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
  /** A read's time by build, the big cell's. */
  cost?: (build: Build, block: number) => number;
  /** The patched build still sends the key. */
  unpatched?: boolean;
  /** The patched build's tree is another one. */
  otherTree?: boolean;
  /** How long a read under 10 waits while the screen moves; `rest`: on the endless spinners. */
  waits?: number;
  rest?: number;
  /** A read under 0 sees the screen as it moves. */
  still?: boolean;
  /** The setting is not taken. */
  deaf?: boolean;
  noStart?: string;
}
/** The motion of every moving cell, from the app's first word. */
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
          const ms = build === 'lab' ? 50 + waited : (o.cost?.(build, block) ?? 50);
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

  it('no read waits: LEAVE, though the screens moved', async () => {
    const a = await run();
    expect(a.missing).toEqual([]);
    expect(a.said).toMatch(/^LEAVE it, no read waited 100 ms: launch does not wait \(at most 0 ms at 100, still moving 0 of 12 under 0/);
    expect(a.said).toMatch(/push does not wait .*still moving [1-9]\d* of 12 under 0 and [1-9]/);
    expect(a.readings).toHaveLength(4 * OFFSETS_MS.length * 2 * 3 + 2 * 2 * 5);
  });

  it('it waits, and 0 gives a moving tree there: LEAVE until a settle trial', async () => {
    expect((await run({ waits: 600 })).said).toMatch(/^LEAVE it until a settle trial.*: push, sheet, keyboard rising: .*push waits \(at most 600 ms/);
  });

  it('it waits where nothing moves: CHANGE', async () => {
    expect((await run({ rest: 10_000 })).said).toMatch(/^CHANGE averi, endless spinners waited for nothing: .*endless spinners waits \(at most 10000 ms\)/);
  });

  it('a motion no read met, a setting not taken, a cell that does not start: each missing', async () => {
    expect((await run({ still: true })).missing).toEqual(['push', 'sheet', 'keyboard rising'].map((m) => `${m}: no read under 0 met the motion, so nothing is told of it`));
    expect((await run({ deaf: true })).missing[0]).toBe('launch at 100 ms, idle 0, 1: WebDriverAgent keeps waitForIdleTimeout 10, not 0');
    const lost = await run({ noStart: 'sheet-medium' });
    expect(lost.missing[0]).toBe('sheet at 100 ms, idle 10, 1: no launch');
    expect(lost.missing.at(-1)).toBe('sheet: not read under both settings');
  });

  it('its bound holds, and the WebDriverAgent is ended', async () => {
    const { g, calls } = fake({ rest: 200_000 });
    const a = await measureWda('a252-idle', g);
    expect(a.missing.at(-1)).toContain("past the leg's bound");
    expect(calls).toEqual(['up lab', 'end lab', 'close']);
    expect(WDA_LEGS['a252-idle'].secs + WDA_LEGS['a252-actions'].secs).toBeLessThanOrEqual(1200);
  });
});

it('differing: a node moved counts on both sides, one added once, none for the same tree', () => {
  const tree = (...ys: number[]) => parseWdaSourceValue({ value: { type: 'Application', rect: { x: 0, y: 0, width: 402, height: 874 }, children: ys.map((y) => ({ type: 'Button', name: 'a', label: 'a', rect: { x: 0, y, width: 9, height: 9 } })) } });
  expect([differing(tree(1, 2), tree(1, 2)), differing(tree(1), tree(2)), differing(tree(1, 1), tree(1))]).toEqual([0, 2, 1]);
});
