import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { androidLab, emulatorOpener } from '../../../scripts/truth/batch/android-lab.js';
import { androidRn, CMP_SECS, NPM_CI_SECS, oldNode, overlayMissing, PROOF_READS, RN_APK_PATH, RN_DEV } from '../../../scripts/truth/batch/android-rn.js';
import type { Run } from '../../../scripts/truth/batch/bounded.js';
import { nodeFs } from '../../../scripts/truth/batch/io.js';
import { GRADLE_STOP_SECS } from '../../../scripts/truth/batch/lab-build.js';
import type { NeedCtx } from '../../../scripts/truth/batch/runner.js';
import { CATALOG, DEV_DUMP, LAB_SERIAL, LAB_SERIAL37, labWorld, OVERLAY_LAYER, OVERLAY_VIEW, RELEASE_DUMP, runOf, type LabWorld, type WorldOptions } from './lab-fakes.js';

let dir: string;
let repo: string;
let world: LabWorld;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'batch-android-rn-')));
  repo = join(dir, 'repo');
  mkdirSync(join(dir, 'lab'));
  mkdirSync(join(repo, 'fixtures/apps/rn/android'), { recursive: true });
  writeFileSync(join(repo, 'fixtures/apps/cells.json'), CATALOG);
  world = labWorld({ dir });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  expect(world.violations).toEqual([]);
});
const fresh = (o: Omit<WorldOptions, 'dir'>) => (world = labWorld({ dir, ...o }));

const lab = () => {
  const run = runOf(world);
  return { run, seen: run.seen };
};
const ctx = (run: Run, env: Record<string, string> = {}): NeedCtx => ({ bounded: run, labDir: join(dir, 'lab'), config: { out: join(dir, 'out'), repo, env, serial: LAB_SERIAL, androidHome: '/sdk' }, fs: nodeFs, step: () => {} });
const kit = () => androidRn({ open: androidLab({ settle: async () => {} }).open, secs: 1234, jvms: [] });
type Spec = { check(c: NeedCtx): Promise<{ ok: boolean; why?: string }>; alive(c: NeedCtx): Promise<unknown> };
const need = (k: ReturnType<typeof kit>) => k.need as Spec;

describe('the React Native app\'s need: its calls', () => {
  it('npm ci, Gradle and its --stop each bounded and logged, this node first on PATH; the built APK installed, pulled and compared', async () => {
    const { run, seen } = lab();
    expect(await need(kit()).check(ctx(run, { PATH: '/bin' }))).toMatchObject({ ok: true });
    const PATH = [dirname(process.execPath), '/bin'].join(delimiter);
    const cwd = join(repo, 'fixtures/apps/rn/android');
    const log = join(dir, 'lab', 'rn-build.log');
    const env = { PATH, JAVA_HOME: join(dir, 'jdk17'), ANDROID_HOME: '/sdk' };
    expect(seen.find((s) => s.words.startsWith('npm '))).toMatchObject({ secs: NPM_CI_SECS, cwd: dirname(cwd), env: { PATH }, log });
    expect(seen.filter((s) => s.words.includes('gradlew'))).toEqual([
      { words: expect.stringContaining('--rerun :app:assembleRelease'), secs: 1234, cwd, env, log },
      { words: `${join(cwd, 'gradlew')} --stop`, secs: GRADLE_STOP_SECS, cwd, env, log },
    ]);
    const built = join(repo, RN_APK_PATH);
    const pulled = join(dir, 'lab', 'installed-rn.apk');
    expect(seen.some((s) => s.words === `adb -s ${LAB_SERIAL} install -r ${built}`)).toBe(true);
    expect(seen.at(-1)).toMatchObject({ words: `cmp -s ${built} ${pulled}`, secs: CMP_SECS });
  });

  it('the JDK lookup\'s warning is the need\'s', async () => {
    const { run } = lab();
    expect(await need(kit()).check(ctx(run, { JAVA_HOME: '/none' }))).toMatchObject({ ok: true, warning: expect.stringContaining("JAVA_HOME '/none'") });
  });

  it('alive: adb answers and the app is there; gone, not met', async () => {
    const { run } = lab();
    expect(await need(kit()).alive(ctx(run))).toEqual({ ok: false, why: 'the React Native app is not installed (pm path)' });
    world.st.rnApk = 'RN APK';
    expect(await need(kit()).alive(ctx(run))).toEqual({ ok: true, how: 'adb answers; the React Native app installed' });
  });
});

describe('nothing installed or built where it may not be', () => {
  const built = () => world.calls.filter((c) => /npm|gradlew|install/.test(c));

  it('an emulator not the lab\'s: the guard\'s why, nothing else asked', async () => {
    fresh({ avd: 'Pixel_7' });
    const { run } = lab();
    expect(await need(kit()).check(ctx(run))).toMatchObject({ ok: false, why: expect.stringContaining("not the lab's averi_lab") });
    expect(await need(kit()).alive(ctx(run))).toMatchObject({ ok: false });
    expect(world.calls.every((c) => c.endsWith('emu avd name'))).toBe(true);
  });

  it('a stale catalog', async () => {
    fresh({ buildFails: 'catalog' });
    const { run } = lab();
    expect(await need(kit()).check(ctx(run))).toMatchObject({ ok: false, why: expect.stringContaining('stale or unchecked') });
    expect(built()).toEqual([]);
  });

  it('no JDK 17: no Gradle call, and none to stop', async () => {
    fresh({ buildFails: 'java' });
    const { run } = lab();
    const k = kit();
    expect(await need(k).check(ctx(run))).toMatchObject({ ok: false, why: expect.stringContaining('no JDK 17') });
    const said: string[] = [];
    await k.lastly({ run, step: (w, t) => void said.push(`${w} ${t}`) });
    expect([world.calls.filter((c) => c.includes('gradlew')), said]).toEqual([[], []]);
  });
});

describe('the development build: the API 37 emulator alone, its overlay proven before the block may run', () => {
  const settled: number[] = [];
  beforeEach(() => void settled.splice(0));
  const dev = () => androidRn({ build: RN_DEV, open: emulatorOpener('serial37', async (ms) => void settled.push(ms)), secs: 1234, jvms: [] });
  const devCtx = (run: Run): NeedCtx => {
    const c = ctx(run);
    return { ...c, config: { ...c.config, serial37: LAB_SERIAL37 } };
  };
  const checked = (o: Omit<WorldOptions, 'dir'> = {}) => {
    fresh(o);
    return need(dev()).check(devCtx(lab().run));
  };
  const serials = () => new Set(world.calls.filter((c) => c.startsWith('adb ')).map((c) => c.split(' ')[2]));

  it('built bundled and in development mode, off Metro\'s port, into its own log, then installed, compared and proven', async () => {
    const { run, seen } = lab();
    const apk = join(repo, 'fixtures/apps/rn/android/app/build/outputs/apk/debug/app-debug.apk');
    const pulled = join(dir, 'lab', 'installed-rn-dev.apk');
    expect(await need(dev()).check(devCtx(run))).toEqual({
      ok: true,
      how: `averi_lab37 emulator ${LAB_SERIAL37}; the React Native app's development build built from the checkout under test under JDK 17: ${join(dir, 'jdk17')} (from java_home) and installed; the APK on the device is the one built (pulled: ${pulled}); its DebuggingOverlay in the dump, drawn over the cell`,
    });
    expect(seen.find((s) => s.words.includes('gradlew'))).toMatchObject({
      words: expect.stringMatching(/ -PlabDev -PreactNativeDevServerPort=9 :app:createBundleDebugJsAndAssets --rerun :app:assembleDebug$/),
      log: join(dir, 'lab', 'rn-dev-build.log'),
    });
    expect(world.calls).toContain(`adb -s ${LAB_SERIAL37} install -r ${apk}`);
    expect(world.calls.findIndex((c) => c.startsWith('cmp '))).toBeLessThan(world.calls.findIndex((c) => c.includes('am force-stop')));
    expect(serials()).toEqual(new Set([LAB_SERIAL37]));
    expect(settled).toEqual([1000]);
  });

  it('no serial for it: not met, no device asked; averi_lab there: refused, nothing done to it', async () => {
    expect(await need(dev()).check(ctx(lab().run))).toEqual({ ok: false, why: 'no API 37 lab emulator serial given (--serial37 or AVERI_LAB_SERIAL37)' });
    expect(world.calls).toEqual([]);
    expect(await checked({ avd37: 'averi_lab' })).toMatchObject({ ok: false, why: expect.stringContaining(`${LAB_SERIAL37} is AVD "averi_lab", not the lab's averi_lab37: refused`) });
    expect(world.calls).toEqual([`adb -s ${LAB_SERIAL37} emu avd name`]);
  });

  it('a dump before the cell is up is read again', async () => {
    expect(await checked({ devDumps: ['ERROR: null root node', '<node bounds="[0,0][1,1]" />', DEV_DUMP] })).toMatchObject({ ok: true });
    expect(settled).toHaveLength(3);
  });

  it.each<[string, Omit<WorldOptions, 'dir'>, string]>([
    ['no overlay', { devDumps: [RELEASE_DUMP] }, "its dump shows no DebuggingOverlay drawn over the cell: not React Native's development build"],
    ['no drawing order', { devDumps: [DEV_DUMP.replace(/drawing-order="\d+"/g, 'drawing-order="0"')] }, 'its dump tells no drawing order'],
    ['the cell never up', { devDumps: ['<hierarchy />'] }, `rn-wrapper not in its dump in ${PROOF_READS} reads`],
    ['not started', { startFails: true }, 'not started (am start: exit 1 Error type 3)'],
  ])('%s: not met', async (_, o, why) => {
    expect(await checked(o)).toEqual({ ok: false, why: `the React Native app's development build: ${why}` });
  });

  it('alive names it', async () => {
    expect(await need(dev()).alive(devCtx(lab().run))).toEqual({ ok: false, why: "the React Native app's development build is not installed (pm path)" });
  });
});

describe('overlayMissing: only a later-drawn layer of nothing but a blank full-screen View over the cell is the overlay', () => {
  const NONE = "its dump shows no DebuggingOverlay drawn over the cell: not React Native's development build";
  const ORDER = 'drawing-order="3"';
  const layerWith = (view: string) => OVERLAY_LAYER.replace(OVERLAY_VIEW, view);
  it.each([
    ['smaller', layerWith(OVERLAY_VIEW.replace('1080', '900'))],
    ['a ViewGroup', layerWith(OVERLAY_VIEW.replace('view.View', 'view.ViewGroup'))],
    ['with text', layerWith(OVERLAY_VIEW.replace('text=""', 'text="Saved"'))],
    ['with a description', layerWith(OVERLAY_VIEW.replace('text=""', 'text="" content-desc="Saved"'))],
    ['with an id', layerWith(OVERLAY_VIEW.replace('text=""', 'text="" resource-id="sheet"'))],
    ['beside other content', layerWith(`${OVERLAY_VIEW}<node text="Close" class="android.widget.TextView" bounds="[0,0][90,90]" drawing-order="2" />`)],
    ['holding content', layerWith(OVERLAY_VIEW.replace(' />', '><node text="Close" class="android.widget.TextView" bounds="[0,0][90,90]" drawing-order="1" /></node>'))],
    ['in no layer of its own', OVERLAY_VIEW.replace('drawing-order="1"', ORDER)],
    ['an empty layer', layerWith('')],
    ['drawn before the cell', OVERLAY_LAYER.replace(ORDER, 'drawing-order="1"')],
    ['gone', ''],
  ])('%s: none', (_, layer) => {
    expect(DEV_DUMP).toContain(OVERLAY_LAYER);
    expect(overlayMissing(DEV_DUMP.replace(OVERLAY_LAYER, layer))).toBe(NONE);
  });

  it('over another part of the screen than the cell\'s: none', () => {
    expect(overlayMissing(DEV_DUMP.replace('lab.rn-wrapper.P', 'lab.rn-wrapper.other'))).toBe(NONE);
  });

  it.each<[string, (dump: string) => string]>([
    ['the layer of order 0', (d) => d.replace(ORDER, 'drawing-order="0"')],
    ['the layer level with the cell', (d) => d.replace(ORDER, 'drawing-order="2"')],
    ['the cell of order 0', (d) => d.replace('drawing-order="2"', 'drawing-order="0"')],
    ['a third sibling of order 0', (d) => d.replace(OVERLAY_LAYER, `${OVERLAY_LAYER}${OVERLAY_VIEW.replace('drawing-order="1"', 'drawing-order="0"')}`)],
    ['two other siblings level', (d) => d.replace(OVERLAY_LAYER, `${OVERLAY_LAYER}${OVERLAY_VIEW}${OVERLAY_VIEW}`)],
    ['a root with no bounds', (d) => d.replace(' bounds="[0,0][1080,2220]"', '')],
  ])('%s: no drawing order', (_, untold) => {
    expect(untold(DEV_DUMP)).not.toBe(DEV_DUMP);
    expect(overlayMissing(untold(DEV_DUMP))).toBe('its dump tells no drawing order');
  });

  const inset = (part: string) => part.replaceAll('[0,0]', '[0,60]');
  const [ROOT, CELL] = DEV_DUMP.split(OVERLAY_LAYER);
  it.each([
    ['the overlay and the cell below the status bar', `${ROOT}${inset(OVERLAY_LAYER)}${inset(CELL)}`, undefined],
    ['only the cell below it', `${ROOT}${OVERLAY_LAYER}${inset(CELL)}`, undefined],
    ['only the overlay below it, the cell showing above', `${ROOT}${inset(OVERLAY_LAYER)}${CELL}`, NONE],
    ['a small blank View over a layer as small', `${ROOT}${`${OVERLAY_LAYER}${CELL}`.replaceAll('[0,0][1080,2220]', '[73,165][1008,286]')}`, NONE],
  ])('%s', (_, dump, missing) => {
    expect(overlayMissing(dump)).toBe(missing);
  });

  it.each(['[1,60][1080,2220]', '[0,61][1080,2220]', '[0,60][1079,2220]', '[0,60][1080,2219]'])('%s over a cell of [0,60][1080,2220]: a side of it shows, none', (bounds) => {
    expect(overlayMissing(`${ROOT}${inset(OVERLAY_LAYER).replaceAll('[0,60][1080,2220]', bounds)}${inset(CELL)}`)).toBe(NONE);
  });

  it('nested deeper, or listed after the cell: the overlay', () => {
    expect(overlayMissing(DEV_DUMP)).toBeUndefined();
    expect(overlayMissing(DEV_DUMP.replace(OVERLAY_LAYER, layerWith(OVERLAY_LAYER)))).toBeUndefined();
    expect(overlayMissing(DEV_DUMP.replace(OVERLAY_LAYER, '').replace(/<\/node>$/, `${OVERLAY_LAYER}</node>`))).toBeUndefined();
  });

  it('no node at all: no drawing order', () => {
    expect(overlayMissing('')).toBe('its dump tells no drawing order');
  });

  it('the captured dumps: the development build has it, the release build on API 37 has not, API 33 tells no order', () => {
    const captured = (run: string) => overlayMissing(readFileSync(new URL(`../../fixtures/truth/${run}/rn-wrapper.xml`, import.meta.url), 'utf8'));
    expect(captured('android-rn-dev-averi_lab37-api37')).toBeUndefined();
    expect(captured('android-rn-averi_lab37-api37')).toBe(NONE);
    expect(captured('android-rn-averi_lab-api33')).toBe('its dump tells no drawing order');
  });
});

describe('oldNode: a Node older than the locked React Native takes', () => {
  it.each(['20.19.0', '21.99.0', '22.12.9'])('%s: why', (v) => {
    expect(oldNode(v)).toBe(`node ${v}: the React Native app builds under node 22.13 or newer — put one first on PATH`);
  });
  it.each(['22.13.0', '22.24.0', '24.3.0', '26.0.0'])('%s: none', (v) => {
    expect(oldNode(v)).toBeUndefined();
  });
  it('its floor is the lockfile\'s React Native\'s own', () => {
    const lock = JSON.parse(readFileSync(new URL('../../../fixtures/apps/rn/package-lock.json', import.meta.url), 'utf8')) as { packages: Record<string, { engines?: { node?: string } }> };
    expect(lock.packages['node_modules/react-native'].engines?.node).toMatch(/^\^22\.13\.0 /);
  });
});
