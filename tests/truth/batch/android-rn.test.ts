import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { androidLab } from '../../../scripts/truth/batch/android-lab.js';
import { androidRn, CMP_SECS, NPM_CI_SECS, oldNode, RN_APK_PATH } from '../../../scripts/truth/batch/android-rn.js';
import type { Run } from '../../../scripts/truth/batch/bounded.js';
import { nodeFs } from '../../../scripts/truth/batch/io.js';
import { GRADLE_STOP_SECS } from '../../../scripts/truth/batch/lab-build.js';
import type { NeedCtx } from '../../../scripts/truth/batch/runner.js';
import { CATALOG, LAB_SERIAL, labWorld, runOf, type LabWorld, type WorldOptions } from './lab-fakes.js';

// scripts/truth/batch/android-rn.ts over the fake lab: what each call of the React Native app's need is given, and each
// refusal before the build. What a failure of it does to a batch is lab-run.test.ts's. No device, nothing built.

const HEAD = 'a'.repeat(40);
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

/** The world's calls, git answered for a checkout at `head` whose main is `main`. */
const lab = (head = HEAD, main = HEAD) => {
  const run = runOf(world);
  const all: Run = async (cmd, args, call) => {
    if (cmd !== 'git') return run(cmd, args, call);
    const said = args.join(' ');
    const out = said.includes('--show-toplevel') ? `${repo}\n` : said.includes('refs/heads/main') ? `${main}\n` : said.includes('rev-parse') ? `${head}\n` : '';
    return { code: 0, timedOut: false, signal: null, out, err: '' };
  };
  return { run: all, seen: run.seen };
};
const ctx = (run: Run, env: Record<string, string> = {}): NeedCtx => ({ bounded: run, head: HEAD, labDir: join(dir, 'lab'), config: { out: join(dir, 'out'), repo, env, serial: LAB_SERIAL, androidHome: '/sdk' }, fs: nodeFs, step: () => {} });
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

  it('the checkout moved off main since the run began', async () => {
    const { run } = lab('b'.repeat(40));
    expect(await need(kit()).check(ctx(run))).toMatchObject({ ok: false, why: expect.stringContaining("is not main's") });
    expect(built()).toEqual([]);
  });

  it('a stale catalog', async () => {
    fresh({ buildFails: 'catalog' });
    const { run } = lab();
    expect(await need(kit()).check(ctx(run))).toMatchObject({ ok: false, why: expect.stringContaining('stale or unchecked') });
    expect(built()).toEqual([]);
  });

  it('main and the checkout both moved to another commit since the run began', async () => {
    const { run } = lab('b'.repeat(40), 'b'.repeat(40));
    expect(await need(kit()).check(ctx(run))).toEqual({ ok: false, why: "the checkout's HEAD (bbbbbbbb) is not the commit the run started on (aaaaaaaa) — rerun" });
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
