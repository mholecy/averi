import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { MeasuredReader } from '../../scripts/truth/android-reader.js';
import { ReaderFailure, type FailureKind, type TreeRead } from '../../src/adapters/android-reader-protocol.js';
import { appsOf, askedOf, dotsIn, exitOf, GO, judge, LEG_RUNS, LEGS, median, onInterrupt, serialOf, settingsLine, settingsOf, watchCommand, type Ground, type Leg, type LegLab } from '../../scripts/truth/measure-reader.js';
import type { LabState } from '../../scripts/truth/schema.js';

describe('the command line', () => {
  it('every leg unless ONLY names some, in the run’s order', () => {
    expect(askedOf([], undefined)).toEqual({ ok: true, legs: Object.keys(LEGS) });
    expect(askedOf(['--serial', 'emulator-5556', '--out', '/x'], 'trees, connect')).toEqual({ ok: true, serial: 'emulator-5556', out: '/x', legs: ['connect', 'trees'] });
  });

  it('refuses a leg it does not have, an unknown option, a relative folder', () => {
    expect(askedOf([], 'tree')).toMatchObject({ ok: false, why: expect.stringContaining('ONLY names tree') });
    expect(askedOf(['--device', 'x'], undefined).ok).toBe(false);
    expect(askedOf(['--out', 'x'], undefined)).toMatchObject({ ok: false, why: '--out x is not an absolute path' });
  });

  it('takes emulator-5554 only when it is named', () => {
    const devices = (...serials: string[]) => `List of devices attached\n${serials.map((s) => `${s}\tdevice\n`).join('')}`;
    expect(serialOf('emulator-5554', '')).toEqual({ serial: 'emulator-5554' });
    expect(serialOf(undefined, devices('emulator-5554'))).toEqual({ why: expect.stringContaining('only emulator-5554 runs') });
    expect(serialOf(undefined, devices('emulator-5554', 'emulator-5556', 'R58M12'))).toEqual({ serial: 'emulator-5556' });
    expect(serialOf(undefined, devices('emulator-5556', 'emulator-5558'))).toEqual({ why: expect.stringContaining('several emulators run') });
    expect(serialOf(undefined, `${devices()}emulator-5556\toffline\n`)).toEqual({ why: expect.stringContaining('no emulator runs') });
  });
});

describe('the verdicts', () => {
  const verdict = (leg: Leg, readings: unknown[], missing: string[] = []) => LEG_RUNS[leg].judge({ readings, missing });
  const times = <T>(n: number, one: T): T[] => Array.from({ length: n }, () => one);

  it('what is wrong fails whatever is missing; too little read is never a PASS', () => {
    expect(judge(1, 1, 20, 'x', ['y']).verdict).toBe('FAIL');
    expect(judge(0, 19, 20, 'x', [])).toEqual({ verdict: 'INCONCLUSIVE', why: 'x; 19 of 20 read' });
    expect(judge(0, 20, 20, 'x', ['y'])).toEqual({ verdict: 'INCONCLUSIVE', why: 'x; 20 of 20 read, first missing: y' });
    expect(judge(0, 20, 20, 'x', [])).toEqual({ verdict: 'PASS', why: 'x' });
  });

  it('a leg that read nothing cannot tell', () => {
    for (const leg of Object.keys(LEGS) as Leg[]) expect(verdict(leg, []), leg).toMatchObject({ verdict: 'INCONCLUSIVE' });
  });

  it('connect: every start of the 20', () => {
    const good = { ok: true, startMs: 400, connectMs: 30, first: 'a tree' };
    expect(verdict('connect', times(GO.connects, good)).verdict).toBe('PASS');
    expect(verdict('connect', [...times(19, good), { ok: false, why: 'busy: x' }])).toMatchObject({ verdict: 'FAIL', why: expect.stringContaining('19 of 20 (busy: x)') });
  });

  it('timing: the wait is no part of the 150 ms, and each cell is held to it', () => {
    const of = (what: string, by: string, hostMs: number, quiet = 0) => times(10, { what, by, hostMs, quiet });
    const all = (form: number) => [
      ...of('quiet open', 'dump', 2300).slice(5), ...of('quiet open', 'reader', 940, 900), ...of('at once open', 'reader', 40),
      ...of('quiet form-basic', 'dump', 2400).slice(5), ...of('quiet form-basic', 'reader', form), ...of('at once form-basic', 'reader', 90),
      ...of('after a tap', 'dump', 2500).slice(5), ...of('after a tap', 'reader', 1150, 1050),
    ];
    expect(verdict('timing', all(150)).verdict).toBe('PASS');
    expect(verdict('timing', all(151)).verdict).toBe('FAIL');
  });

  it('release: a dump that failed, or a reader that still held after its idle time', () => {
    const good = { by: 'asked', holds: false, ok: true };
    expect(verdict('release', times(20, good)).verdict).toBe('PASS');
    expect(verdict('release', [...times(19, good), { by: 'idle', holds: true, ok: true }]).verdict).toBe('FAIL');
    expect(verdict('release', [...times(19, good), { by: 'asked', holds: false, ok: false, said: 'Killed' }])).toMatchObject({ verdict: 'FAIL', why: expect.stringContaining('asked: Killed') });
  });

  it('killed: gone within the second, its adb too; a watch that saw no reader measured nothing', () => {
    const good = { who: 'host', end: 'gone', ms: 80, adbLeft: false };
    expect(verdict('killed', times(7, good)).verdict).toBe('PASS');
    for (const bad of [{ ...good, ms: 1001 }, { ...good, end: 'there' }, { ...good, adbLeft: true }]) expect(verdict('killed', [...times(6, good), bad]).verdict).toBe('FAIL');
    expect(verdict('killed', [...times(6, good), { ...good, end: 'none' }]).verdict).toBe('INCONCLUSIVE');
  });

  it('stale: wrong by the policy fails; early under the shorter wait is said', () => {
    const good = { holds: 3, shown: 3 };
    expect(verdict('stale', [...times(199, good), { holds: 3, shown: 2, shownByPolicy: 3 }])).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('1 wrong after 250 ms') });
    expect(verdict('stale', [...times(199, good), { holds: 3, shown: 2, shownByPolicy: 2 }])).toMatchObject({ verdict: 'FAIL', why: expect.stringContaining('1 stale in 200') });
    expect(verdict('stale', times(199, good)).verdict).toBe('INCONCLUSIVE');
  });

  it('settles: only a trial seen moving counts, and one wrong fails', () => {
    const good = { cell: 'keypad-slide', seenMoving: true, wrong: false, quiet: 990 };
    expect(verdict('settles', times(60, good)).verdict).toBe('PASS');
    expect(verdict('settles', [...times(59, good), { ...good, seenMoving: false }]).verdict).toBe('INCONCLUSIVE');
    expect(verdict('settles', [...times(60, good), { ...good, wrong: true }]).verdict).toBe('FAIL');
  });

  it('trees: a cell that differs fails by name, one excused once is named, one not read cannot pass', () => {
    const good = { cell: 'open', equal: true, verbatim: true, attempts: [{ primed: true }] };
    const excused = { cell: 'rn-spinner', equal: true, verbatim: true, attempts: [{ primed: true }, { primed: true }] };
    expect(verdict('trees', [good, excused])).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('on a second launch, two dumps having differed: rn-spinner') });
    expect(verdict('trees', [good, { ...good, cell: 'fab', equal: false }])).toMatchObject({ verdict: 'FAIL', why: expect.stringContaining('differ: fab') });
    expect(verdict('trees', [good], ['fab: x']).verdict).toBe('INCONCLUSIVE');
  });

  it('held: every cell that differs is named and the leg is no PASS, nor the run', () => {
    const good = { cell: 'rn-banner', equal: true, framesSame: true };
    expect(verdict('held', Array.from({ length: 6 }, () => good)).verdict).toBe('PASS');
    const off = verdict('held', [good, { ...good, cell: 'rn-field', equal: false }, { ...good, cell: 'form-basic', equal: false }], ['x: y']);
    expect(off).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(/rn-field, form-basic.*x: y/) });
    expect(exitOf([`a251 held: ${off.verdict} — x`])).toBe(3);
    expect(verdict('held', [good], ['x: y']).verdict).toBe('INCONCLUSIVE');
  });

  it('holder: says that another process was named, not which', () => {
    const busy = { holder: 'a reader', kind: 'busy', said: 'busy: another process holds UiAutomation' };
    const why = verdict('holder', [busy, busy, busy, { holder: 'none', kind: 'connected' }]).why;
    expect(why).toContain('3 of 3 refusals said another process holds UiAutomation, not which');
  });

  it('the exit code: 0 only when every line passed, 1 a FAIL, else 3', () => {
    expect(exitOf(['a251 trees: PASS — x', 'a251 held: PASS — x', 'a251 cleanup: OK — x'])).toBe(0);
    expect(exitOf(['a251 trees: FAIL — x', 'a251 held: INCONCLUSIVE — x'])).toBe(1);
    expect(exitOf(['a251 trees: PASS — x', 'a251 stale: INCONCLUSIVE — x'])).toBe(3);
    expect(exitOf(['a251 trees: PASS — x', 'a251 cleanup: WARN — x'])).toBe(3);
    expect(exitOf([])).toBe(3);
  });

  it('the median, of none NaN', () => {
    expect([median([3, 1, 2]), median([4, 1, 2, 3]), median([])]).toEqual([2, 2.5, NaN]);
  });
});

function groundOf(shows: (typed: number, quietMs: number) => number, o: { over?: () => boolean; kinds?: (FailureKind | 'connected')[]; positions?: readonly number[]; noOffsets?: boolean; nullRoot?: boolean } = {}) {
  let typed = 0;
  let cell = '';
  let accepted = 0;
  let reads = 0;
  const ended: number[] = [];
  const state = (): LabState => ({ cell, ready: true, screen: { x: 0, y: 0, width: 100, height: 200 }, scale: 1, frames: { 5: { x: 10, y: 10, width: 20, height: 20 } }, events: [], scrollViews: { list: { x: 0, y: 0, width: 100, height: 200 }, page: { x: 0, y: 0, width: 100, height: 200 } }, ...(o.noOffsets !== true && { offsets: { list: 0, page: 0 } }), fields: { pin: { value: '1'.repeat(typed), focused: false, error: null }, name: { value: 'a'.repeat(typed), focused: true, error: null } } });
  const tree = (n: number, y = 0) =>
    `<hierarchy rotation="0"><node resource-id="lab.${cell}.dots" text="${'●'.repeat(n) || '–'}" bounds="[0,${y}][9,${y + 9}]" /><node resource-id="lab.${cell}.name" text="${'a'.repeat(n)}" bounds="[0,20][9,29]" /></hierarchy>`;
  const lab: LegLab = {
    adb: async (...args: string[]) => {
      if (args.includes('text')) typed++;
      return { stdout: args.includes('uiautomator') ? tree(typed) : '' };
    },
    launch: async (id) => {
      cell = id;
      typed = 0;
      return state();
    },
    state: async () => state(),
    tap: async () => void (cell === 'keypad-static' && typed++),
    swipe: async () => undefined,
  };
  const reader = {
    read: async (quietMs = 1000): Promise<TreeRead> => {
      if (o.nullRoot === true) throw new ReaderFailure('null-root', 'null root node');
      return { xml: tree(shows(typed, quietMs), o.positions?.[reads++]), connect: 0, connection: 1, quiet: quietMs, walk: 5, during: 0, hostMs: quietMs + 6 };
    },
    acted: () => void (reads = 0),
    release: async () => undefined,
    holds: async () => false,
    ask: async () => {
      const kind = o.kinds?.[accepted++];
      if (kind !== undefined && kind !== 'connected') throw new ReaderFailure(kind, 'held');
      return { id: 'r', ok: true, facts: { connect: '5' }, body: '' };
    },
  } as unknown as MeasuredReader;
  const ground: Ground = {
    labs: { native: lab, 'react-native': lab },
    run: { start: async () => reader, end: async () => void ended.push(1) },
    cells: { native: ['open', 'fab'], 'react-native': ['rn-field'] },
    over: o.over ?? (() => false),
    pause: async () => undefined,
    write: () => undefined,
    hold: async () => ({ adb: 1, reader: 2, kill: () => undefined }),
    hostHas: () => false,
  };
  return { ground, ended };
}
const ranOn = async (leg: Leg, g: Ground) => LEG_RUNS[leg].judge(await LEG_RUNS[leg].run(g));

describe('the legs on a fake phone', () => {
  it('stale: 200 changes over both screens, a tree one change behind caught', async () => {
    expect(await ranOn('stale', groundOf((n) => n).ground)).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('0 stale in 200') });
    expect(await ranOn('stale', groundOf((n, quiet) => (quiet < 1000 ? n - 1 : n)).ground)).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('200 wrong after 250 ms') });
    expect((await ranOn('stale', groundOf((n) => n - 1).ground)).verdict).toBe('FAIL');
  });

  it('settles: 20 trials seen moving a cell; a read taken before the rest is wrong; a phone that never moves proves nothing', async () => {
    expect(await ranOn('settles', groundOf((n) => n, { positions: [5, 9, 9] }).ground)).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('0 wrong settles in 60') });
    expect(await ranOn('settles', groundOf((n) => n, { positions: [5, 7, 9] }).ground)).toMatchObject({ verdict: 'FAIL', why: expect.stringContaining('60 wrong') });
    expect((await ranOn('settles', groundOf((n) => n).ground)).verdict).toBe('INCONCLUSIVE');
  });

  it('settles: an offset that was not read is missing, never the same as another', async () => {
    const r = await LEG_RUNS.settles.run(groundOf((n) => n, { positions: [5, 9, 9], noOffsets: true }).ground);
    expect(r.missing).toContainEqual(expect.stringContaining('scroll-collapsing: the offset of list was not read'));
    expect(LEG_RUNS.settles.judge(r).verdict).toBe('INCONCLUSIVE');
  });

  it('release: a tree the app has not handed over yet is no matter of the dumps', async () => {
    expect(await ranOn('release', groundOf((n) => n, { nullRoot: true }).ground)).toMatchObject({ verdict: 'PASS' });
  });

  it('holder: three refusals that name the other one, then the connection', async () => {
    const kinds: (FailureKind | 'connected')[] = ['connected', 'busy', 'busy', 'busy', 'connected', 'busy'];
    expect(await ranOn('holder', groundOf((n) => n, { kinds }).ground)).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('3 of 3 refusals') });
    expect((await ranOn('holder', groundOf((n) => n, { kinds: ['connected', 'busy', 'failed', 'busy'] }).ground)).verdict).toBe('FAIL');
  });

  it('a leg past its bound stops, and what it left is missing, its reader ended', async () => {
    for (const leg of ['connect', 'timing', 'release', 'killed', 'stale', 'settles', 'held', 'trees'] as const) {
      const { ground } = groundOf((n) => n, { over: () => true });
      const r = await LEG_RUNS[leg].run(ground);
      expect(r.missing.length, leg).toBeGreaterThan(0);
      expect(LEG_RUNS[leg].judge(r).verdict, leg).toBe('INCONCLUSIVE');
    }
  });
});

it('the keypad’s dots as the tree lists them: none is 0, no node is unread', () => {
  const xml = (text: string) => `<node text="${text}" resource-id="lab.keypad-static.dots" bounds="[0,0][1,1]" />`;
  expect([dotsIn(xml('●●●'), 'keypad-static'), dotsIn(xml('–'), 'keypad-static'), dotsIn('<node />', 'keypad-static')]).toEqual([3, 0, undefined]);
});

it('the watch on the device ends by itself, and says when it met no reader', () => {
  expect(watchCommand(41)).toContain('/proc/41/cmdline');
  expect(watchCommand(41)).toContain('echo none; exit;');
  expect(watchCommand(41)).toContain('-gt 250');
});

function treesOn(o: { unprimed?: 'throws' | 'no tree'; unprimedReads?: number; stale?: boolean; drops?: boolean; ticks?: number; phases?: boolean } = {}) {
  const { ground } = groundOf((n) => n);
  let [cell, connection, dumps, launches, polls, primes] = ['', 0, 0, 0, 0, 0];
  let held = false;
  let cached: string | undefined;
  const log: string[] = [];
  const tree = (text: string) => `<hierarchy rotation="0"><node text="${text}" bounds="[0,0][9,9]" /></hierarchy>`;
  const shown = () => tree(`${cell} ${launches} ${Math.min(dumps, o.ticks ?? 0)}${o.phases === true && polls > 2 ? ' welcome' : ''}`);
  const state = () => ({ cell, ready: true, frames: {}, events: o.phases === true ? [{ kind: 'phase', tag: polls > 2 ? 'welcome' : 'bare', at: 0 }] : [] }) as unknown as LabState;
  const lab: LegLab = {
    ...ground.labs.native,
    adb: async () => {
      if (held) throw new Error('already registered');
      dumps++;
      log.push('dump');
      return { stdout: shown() };
    },
    launch: async (id) => {
      [cell, polls] = [id, 0];
      launches++;
      log.push('launch');
      if (o.drops === true) connection++;
      return state();
    },
    state: async () => (polls++, state()),
  };
  const connect = () => {
    if (!held) connection++;
    held = true;
  };
  const reader = {
    ask: async () => {
      connect();
      return { id: 'r', ok: true, facts: { connection: String(connection) }, body: '' };
    },
    read: async () => {
      connect();
      log.push('read');
      const unprimed = log.at(-2) !== 'launch' && primes++ < (o.unprimedReads ?? Infinity) ? o.unprimed : undefined;
      if (unprimed === 'throws') throw new ReaderFailure('null-root', 'null root node');
      if (unprimed === 'no tree') return { xml: 'null root node', connection, connect: 0, quiet: 0, walk: 0, during: 0, hostMs: 0 };
      const xml = o.stale === true ? (cached ??= shown()) : shown();
      return { xml, connection, connect: 0, quiet: 0, walk: 0, during: 0, hostMs: 0 };
    },
    release: async () => void ([held, cached] = [false, undefined]),
  } as unknown as MeasuredReader;
  return { log, ground: { ...ground, labs: { native: lab, 'react-native': lab }, run: { start: async () => reader, end: async () => undefined } } };
}

describe('trees on a fake phone', () => {
  it('reads by the connection that held through the launch, one tree read before it, and records which', async () => {
    const { ground, log } = treesOn();
    const r = await LEG_RUNS.trees.run(ground);
    expect(LEG_RUNS.trees.judge(r)).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('3 of 3 cells') });
    expect(log.slice(0, 4)).toEqual(['read', 'launch', 'read', 'dump']);
    expect(r.readings[1]).toMatchObject({ cell: 'fab', attempts: [{ connection: 2, primed: true }] });
  });

  it('a held reader that keeps the tree of before the launch FAILS: a new connection is never asked instead', async () => {
    expect(await ranOn('trees', treesOn({ stale: true }).ground)).toMatchObject({ verdict: 'FAIL', why: expect.stringContaining('0 of 3 cells') });
  });

  it.each(['throws', 'no tree'] as const)('no whole tree read before the launch (%s): an equal tree proves nothing and is missing; one that differs still FAILS', async (unprimed) => {
    const r = await LEG_RUNS.trees.run(treesOn({ unprimed }).ground);
    expect(r).toEqual({ readings: [], missing: ['open', 'fab', 'rn-field'].map((cell) => `${cell}: no whole tree was read before the last launch, so a stale one could not have shown`) });
    expect(LEG_RUNS.trees.judge(r).verdict).toBe('INCONCLUSIVE');
    const { ground } = treesOn({ unprimed });
    const lab: LegLab = { ...ground.labs.native, adb: async () => (await ground.labs.native.adb(), { stdout: '<hierarchy rotation="0"><node text="other" bounds="[0,0][9,9]" /></hierarchy>' }) };
    expect(await ranOn('trees', { ...ground, labs: { native: lab, 'react-native': lab } })).toMatchObject({ verdict: 'FAIL', why: expect.stringContaining('0 of 3 cells') });
  });

  it('an equal tree with none read before the launch takes a second launch, which decides; the verdict tells it from two dumps that differed', async () => {
    const r = await LEG_RUNS.trees.run(treesOn({ unprimed: 'throws', unprimedReads: 1 }).ground);
    expect(r.missing).toEqual([]);
    expect(r.readings[0]).toMatchObject({ cell: 'open', equal: true, attempts: [{ equal: true, primed: false }, { equal: true, primed: true }] });
    const { verdict, why } = LEG_RUNS.trees.judge(r);
    expect(verdict).toBe('PASS');
    expect(why).toContain('on a second launch, no whole tree having been read before the first: open');
    expect(why).not.toContain('two dumps');
  });

  it('a mismatch is excused only where two dumps differ too, and then a held read across another launch decides', async () => {
    const once = await LEG_RUNS.trees.run(treesOn({ ticks: 2 }).ground);
    expect(LEG_RUNS.trees.judge(once)).toMatchObject({ verdict: 'PASS', why: expect.stringContaining('having differed: open') });
    expect(await ranOn('trees', treesOn({ ticks: 99 }).ground)).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringContaining('its dumps differ between themselves') });
  });

  it('a read by another connection than the launch was held by is missing, whatever it shows', async () => {
    expect(await ranOn('trees', treesOn({ drops: true }).ground)).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringContaining('connection') });
  });

  it('a cell that shows itself by phases is read at its last, as the app tells it', async () => {
    const { ground, log } = treesOn({ phases: true });
    expect(await ranOn('trees', ground)).toMatchObject({ verdict: 'PASS' });
    expect(log.filter((l) => l === 'dump')).toHaveLength(3);
  });
});

describe('before and after the legs', () => {
  it('only the trees and held legs drive the React Native app', () => {
    expect(appsOf(['stale'])).toEqual(['native']);
    expect(appsOf(['trees'])).toEqual(['native', 'react-native']);
    expect(appsOf(['held'])).toEqual(['native', 'react-native']);
  });

  it('a second interrupt changes nothing: one cleanup, one exit, after it', async () => {
    const proc = new EventEmitter();
    let done = () => {};
    const cleanUp = vi.fn(() => new Promise<void>((r) => (done = r)));
    const exit = vi.fn();
    onInterrupt(proc, cleanUp, exit, () => undefined);
    proc.emit('SIGINT');
    proc.emit('SIGINT');
    proc.emit('SIGTERM');
    expect(proc.listenerCount('SIGINT')).toBe(1);
    expect(exit).not.toHaveBeenCalled();
    done();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledOnce());
    expect(cleanUp).toHaveBeenCalledOnce();
  });

  it('the accessibility settings: the same, changed, or not read', async () => {
    const read = await settingsOf(async (key) => (key === 'accessibility_enabled' ? '0\n' : 'null\n'));
    expect(read).toEqual({ accessibility_enabled: '0', enabled_accessibility_services: 'null' });
    expect(settingsLine(read, read)).toMatch(/: OK/);
    expect(settingsLine(read, { ...read, accessibility_enabled: '1' })).toMatch(/: WARN — accessibility_enabled was 0, is 1/);
    // Android writes 0 when the last UiAutomation lets go, so never set and 0 are one.
    const neverSet = await settingsOf(async () => 'null\n');
    expect(settingsLine(neverSet, read)).toMatch(/: OK/);
    const unread = await settingsOf(async () => Promise.reject(new Error('offline')));
    expect(settingsLine(read, unread)).toMatch(/: WARN — accessibility_enabled not compared/);
  });
});

it('the record of stale and settles says they ran on the native app alone', () => {
  expect([LEG_RUNS.stale.scope, LEG_RUNS.settles.scope]).toEqual([expect.stringContaining('native lab app only'), expect.stringContaining('native lab app only')]);
});
