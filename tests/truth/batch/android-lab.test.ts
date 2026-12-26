import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Run } from '../../../scripts/truth/batch/bounded.js';
import { nodeFs } from '../../../scripts/truth/batch/io.js';
import { androidLab, HANDLER_URLS } from '../../../scripts/truth/batch/android-lab.js';
import type { NeedCtx } from '../../../scripts/truth/batch/runner.js';
import { CATALOG, DEVICE_APK, fixture, LAB_SERIAL, labWorld, runOf, type LabWorld, type WorldOptions } from './lab-fakes.js';

let dir: string;
let world: LabWorld;
const steps: string[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'batch-android-lab-'));
  mkdirSync(join(dir, 'lab'));
  mkdirSync(join(dir, 'repo', 'fixtures', 'apps'), { recursive: true });
  writeFileSync(join(dir, 'repo', 'fixtures', 'apps', 'cells.json'), CATALOG);
  world = labWorld({ dir });
  steps.length = 0;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  expect(world.violations).toEqual([]);
});

const fresh = (o: Omit<WorldOptions, 'dir'> = {}) => (world = labWorld({ dir, ...o }));
const config = (serial: string | null = LAB_SERIAL) => ({ out: join(dir, 'out'), repo: join(dir, 'repo'), env: {}, ...(serial === null ? {} : { serial }) });
const needCtx = (run: Run = runOf(world), serial: string | null = LAB_SERIAL): NeedCtx => ({ bounded: run, labDir: join(dir, 'lab'), config: config(serial), fs: nodeFs, step: (w, t) => void steps.push(`${w} ${t}`) });
const builtRef = (apk: string) => ({ ensure: async () => ({ ok: true as const, how: 'built' }), built: () => apk });
type Spec = { check(c: NeedCtx): Promise<unknown>; alive(c: NeedCtx): Promise<unknown> };
const settle = async () => {};

describe('the android need: guard, this run\'s build installed, the APK pulled and its cells.json main\'s, the handlers counted', () => {
  it('met: its how; the APK pulled into the lab folder, its cells.json and the handler counts kept beside it', async () => {
    const android = androidLab({ settle });
    const r = await (android.need as Spec).check(needCtx());
    const apk = join(dir, 'lab', 'installed.apk');
    expect(r).toEqual({ ok: true, how: `averi_lab emulator ${LAB_SERIAL}; not rebuilt; the APK's assets/cells.json is main's (pulled: ${apk}); handlers: averilab://shared/open 2, averilab://cell/open 1` });
    expect(world.calls).toEqual([
      `adb -s ${LAB_SERIAL} emu avd name`,
      `adb -s ${LAB_SERIAL} get-state`,
      `adb -s ${LAB_SERIAL} shell pm path dev.averi.lab`,
      `adb -s ${LAB_SERIAL} pull ${DEVICE_APK} ${apk}`,
      `unzip -p ${apk} assets/cells.json`,
      `adb -s ${LAB_SERIAL} shell cmd package query-activities --brief -a android.intent.action.VIEW -d averilab://shared/open`,
      `adb -s ${LAB_SERIAL} shell cmd package query-activities --brief -a android.intent.action.VIEW -d averilab://cell/open`,
    ]);
    expect(android.pulled()).toBe(apk);
    expect(readFileSync(join(dir, 'lab', 'android-installed-cells.json'), 'utf8')).toBe(CATALOG);
    expect(readFileSync(join(dir, 'lab', 'android-handlers.txt'), 'utf8')).toBe('handlers: averilab://shared/open 2, averilab://cell/open 1\n');
    expect(HANDLER_URLS).toEqual(['averilab://shared/open', 'averilab://cell/open']);
  });

  it('open: the guarded emulator over the ctx\'s own fs and the kit\'s settle', async () => {
    const fs = { ...nodeFs };
    const settled: number[] = [];
    const r = await androidLab({ settle: async (ms) => void settled.push(ms) }).open({ bounded: runOf(world), config: config(), fs });
    expect(r.ok && r.value.fs).toBe(fs);
    if (r.ok) await r.value.key('KEYCODE_HOME');
    expect(settled).toEqual([1000]);
  });

  it('a second check pulls into a fresh file: an earlier pull is never overwritten', async () => {
    const android = androidLab({ settle });
    await (android.need as Spec).check(needCtx());
    await (android.need as Spec).check(needCtx());
    expect(android.pulled()).toBe(join(dir, 'lab', 'installed-2.apk'));
  });

  it('no serial given: not met, nothing called; an emulator not the lab AVD: the guard\'s why', async () => {
    const check = (androidLab({ settle }).need as Spec).check;
    expect(await check(needCtx(runOf(world), null))).toEqual({ ok: false, why: 'no lab emulator serial given (--serial or AVERI_LAB_SERIAL)' });
    expect(world.calls).toEqual([]);
    fresh({ avd: 'Pixel_7' });
    expect(await check(needCtx())).toEqual({ ok: false, why: `the lab guard refused ${LAB_SERIAL} (nothing was done to it): ${LAB_SERIAL} is AVD "Pixel_7", not the lab's averi_lab: refused` });
    expect(world.calls).toEqual([`adb -s ${LAB_SERIAL} emu avd name`]);
  });

  it('the lab not installed, adb unreachable, the cells.json not main\'s: not met, each its why — unreachable is unknown, never missing', async () => {
    const check = () => (androidLab({ settle }).need as Spec).check(needCtx());
    fresh({ installed: false });
    expect(await check()).toEqual({ ok: false, why: 'the lab APK is not installed (pm path) (rerun with ONLY=lab,…)' });
    fresh({ reachable: false });
    expect(await check()).toEqual({ ok: false, why: 'whether the lab is installed is unknown (adb get-state: exit 1 error: device offline) (rerun with ONLY=lab,…)' });
    fresh({ apkCells: '{"cells":[]}\n' });
    expect(await check()).toEqual({ ok: false, why: `the installed APK (${DEVICE_APK})'s cells.json is not main's (rerun with ONLY=lab,…)` });
  });

  it('a pull that fails, or an unzip that fails: not met, never compared as equal', async () => {
    const r = await (androidLab({ settle }).need as Spec).check(needCtx(async (cmd, args, call) => (args.includes('pull') ? { code: 1, timedOut: false, signal: null, out: '', err: 'adb: error: remote object does not exist' } : runOf(world)(cmd, args, call))));
    expect(r).toEqual({ ok: false, why: 'the installed APK not pulled (exit 1 adb: error: remote object does not exist) (rerun with ONLY=lab,…)' });
    const none = await (androidLab({ settle }).need as Spec).check(needCtx(async (cmd, args, call) => (args.includes('pull') ? { code: 0, timedOut: false, signal: null, out: '', err: '' } : runOf(world)(cmd, args, call))));
    expect(none).toEqual({ ok: false, why: 'the installed APK not pulled (exit 0 but no file) (rerun with ONLY=lab,…)' });
    const u = await (androidLab({ settle }).need as Spec).check(needCtx(async (cmd, args, call) => (cmd === 'unzip' ? { code: 11, timedOut: false, signal: null, out: '', err: 'caution: filename not matched' } : runOf(world)(cmd, args, call))));
    expect(u).toEqual({ ok: false, why: `the installed APK (${DEVICE_APK})'s cells.json could not be read (rerun with ONLY=lab,…)` });
    expect(existsSync(join(dir, 'lab', 'android-installed-cells.json'))).toBe(false);
  });

  it('this run\'s build: installed -r (batch-11\'s lab install, the data kept) before the check, said in the how; its failure not met', async () => {
    fresh({ apkCells: '{"old":1}\n' });
    const apk = join(dir, 'built.apk');
    writeFileSync(apk, `BUILT:${CATALOG}`);
    const r = await (androidLab({ settle, build: builtRef(apk) }).need as Spec).check(needCtx());
    expect(r).toMatchObject({ ok: true, how: expect.stringContaining("; this run's build installed; the APK's assets/cells.json is main's") });
    expect(world.calls[1]).toBe(`adb -s ${LAB_SERIAL} install -r ${apk}`);
    const bad = await (androidLab({ settle, build: builtRef(join(dir, 'none.apk')) }).need as Spec).check(needCtx());
    expect(bad).toEqual({ ok: false, why: `this run's build not installed (adb install -r: exit 1 adb: failed to stat ${join(dir, 'none.apk')}: No such file or directory)` });
  });

  it('this run\'s build failed: a WARN, the APK already installed used', async () => {
    const failed = { ensure: async () => ({ ok: false as const, why: 'the Android build failed (exit 1; android-build.log)' }), built: () => undefined };
    const r = await (androidLab({ settle, build: failed }).need as Spec).check(needCtx());
    expect(r).toMatchObject({ ok: true, warning: 'the Android build failed (exit 1; android-build.log); the app already installed is used', how: expect.stringMatching(/^averi_lab emulator LAB-SERIAL; not rebuilt;/) });
    expect(world.calls.some((c) => c.includes('install -r'))).toBe(false);
  });

  it('a count that cannot be read is said, never a number', async () => {
    const android = androidLab({ settle });
    const r = await (android.need as Spec).check(needCtx(async (cmd, args, call) => (args.includes('query-activities') ? { code: 1, timedOut: false, signal: null, out: '', err: 'no' } : runOf(world)(cmd, args, call))));
    expect(r).toMatchObject({ ok: true, how: expect.stringMatching(/handlers: averilab:\/\/shared\/open not read \(query-activities: exit 1 no\), averilab:\/\/cell\/open not read \(query-activities: exit 1 no\)$/) });
  });

  it('alive: the guard, get-state and pm path — no pull, no handlers', async () => {
    const alive = (androidLab({ settle }).need as Spec).alive;
    expect(await alive(needCtx())).toEqual({ ok: true, how: 'adb answers; the lab installed' });
    expect(world.calls).toEqual([`adb -s ${LAB_SERIAL} emu avd name`, `adb -s ${LAB_SERIAL} get-state`, `adb -s ${LAB_SERIAL} shell pm path dev.averi.lab`]);
    fresh({ installed: false });
    expect(await alive(needCtx())).toEqual({ ok: false, why: 'the lab APK is not installed (pm path)' });
    fresh({ reachable: false });
    expect(await alive(needCtx())).toEqual({ ok: false, why: 'adb get-state: exit 1 error: device offline' });
    expect(await alive(needCtx(runOf(world), null))).toMatchObject({ ok: false });
  });
});

describe('the handlers\' need: the counts a block expects', () => {
  it('as expected: met; one off: not met naming each; read again each time it is asked', async () => {
    const android = androidLab({ settle });
    const ok = android.handlersNeed({ 'averilab://shared/open': 2, 'averilab://cell/open': 1 }) as Spec;
    expect(await ok.check(needCtx())).toEqual({ ok: true, how: 'handlers as expected: averilab://shared/open 2, averilab://cell/open 1' });
    expect(await ok.alive(needCtx())).toEqual({ ok: true, how: 'handlers as expected: averilab://shared/open 2, averilab://cell/open 1' });
    const off = android.handlersNeed({ 'averilab://shared/open': 3, 'averilab://cell/open': 2 }) as Spec;
    expect(await off.check(needCtx())).toEqual({ ok: false, why: 'averilab://shared/open has 2 handler(s), 3 expected; averilab://cell/open has 1 handler(s), 2 expected' });
    expect(await off.check(needCtx(runOf(world), null))).toMatchObject({ ok: false });
  });

  it('its recheck reads the counts again: a handler gone since the check is seen before the next block', async () => {
    const n = androidLab({ settle }).handlersNeed({ 'averilab://shared/open': 2 }) as Spec;
    expect(await n.check(needCtx())).toMatchObject({ ok: true });
    const one = fixture('query-activities-api33-b10-cell.txt');
    const later: Run = async (cmd, args, call) => (args.includes('query-activities') ? { code: 0, timedOut: false, signal: null, out: one, err: '' } : runOf(world)(cmd, args, call));
    expect(await n.alive(needCtx(later))).toEqual({ ok: false, why: 'averilab://shared/open has 1 handler(s), 2 expected' });
  });
});
