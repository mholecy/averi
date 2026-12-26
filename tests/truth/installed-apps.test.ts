import type { ExecFileOptions } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RN_APK_PATH } from '../../scripts/truth/batch/android-rn.js';
import { CATALOG_PATH } from '../../scripts/truth/batch/lab-lines.js';
import { installedApps, refuseStaleApps } from '../../scripts/truth/installed-apps.js';
import { APK_PATH } from '../../scripts/truth/lab-device.js';

// Each lab app on the emulator against the one built in this checkout (scripts/truth/installed-apps.ts, backlog A256):
// a checkout of files in a temporary folder, a device that is an exec.

/** What the module's own exec started, with its options: nothing is run by it here. */
const started = vi.hoisted(() => [] as { args: string[]; opts: ExecFileOptions }[]);
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: (_file: string, args: string[], opts: ExecFileOptions, done: (e: unknown, r?: unknown) => void) => {
    started.push({ args, opts });
    done(null, { stdout: args.includes('pm') ? 'package:/data/app/x/base.apk\n' : '{"cells":[]}' });
  },
}));

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const folder = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'averi-installed-'));
  made.push(d);
  return d;
};
function put(repo: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
}

const CATALOG = '{"version":3,"cells":[{"id":"old","layer":"none"},{"id":"new"}]}';
const OLD_CATALOG = '{"version":3,"cells":[{"id":"old","layer":"none"}]}';
const BASE = '/data/app/~~Hx==/dev.averi.lab-Hy==/base.apk';
const failure = (code: number, stderr: string) => Object.assign(new Error('Command failed'), { code, stderr });
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

interface Setting {
  /** The APKs built in the checkout, by their path. */
  built?: Record<string, string>;
  /** Files of the checkout written after its APKs were built. */
  since?: string[];
  /** `assets/cells.json` in the native APK built. */
  builtCells?: string | Error;
  pmPath?: string | Error;
  /** The bytes of base.apk on the device. */
  installed?: string | Error;
  installedCells?: string | Error;
}
function setting(s: Setting) {
  const repo = folder();
  put(repo, { [CATALOG_PATH]: CATALOG, 'fixtures/apps/rn/App.tsx': 'x', 'fixtures/apps/rn/src/Rtl.tsx': 'x', ...s.built });
  for (const path of [CATALOG_PATH, 'fixtures/apps/rn/App.tsx', 'fixtures/apps/rn/src/Rtl.tsx']) utimesSync(join(repo, path), 1000, 1000);
  for (const path of Object.keys(s.built ?? {})) utimesSync(join(repo, path), 2000, 2000);
  for (const path of s.since ?? []) {
    if (path !== CATALOG_PATH) put(repo, { [path]: 'x' });
    utimesSync(join(repo, path), 3000, 3000);
  }
  const calls: string[] = [];
  const answer = (said: string | Error) => (said instanceof Error ? Promise.reject(said) : Promise.resolve({ stdout: said }));
  const exec = (file: string, args: string[]) => {
    const line = [file, ...args].join(' ');
    calls.push(line);
    if (line.startsWith('adb -s emulator-5560 shell pm path ')) return answer(s.pmPath ?? `package:${BASE}\n`);
    // The path as the device's shell must be handed it: quoted (`=`, `~`).
    if (line === `adb -s emulator-5560 shell sha256sum '${BASE}'`) return answer(s.installed instanceof Error ? s.installed : `${sha(s.installed ?? 'BUILT')}  ${BASE}\n`);
    if (line === `adb -s emulator-5560 shell unzip -p '${BASE}' assets/cells.json`) return answer(s.installedCells ?? CATALOG);
    if (line === `unzip -p ${join(repo, APK_PATH)} assets/cells.json`) return answer(s.builtCells ?? CATALOG);
    return Promise.reject(new Error(`not expected: ${line}`));
  };
  const line = (apk: string) => `adb -s emulator-5560 install -r ${join(repo, apk)}`;
  return { calls, line, o: { serial: 'emulator-5560', repo, exec } };
}
const BUILT = { [APK_PATH]: 'BUILT', [RN_APK_PATH]: 'BUILT' };
const BUILD_NATIVE = 'build it (from the checkout root, under JDK 17: cd fixtures/apps/android && ./gradlew assembleDebug), then ';
const BUILD_RN = 'build it (from the checkout root, under JDK 17: rm -f fixtures/apps/rn/android/app/build/outputs/apk/release/app-release.apk && cd fixtures/apps/rn && npm ci && cd android && ./gradlew :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease), then ';
const nothing = { refusals: [], warnings: [] };
const refusal = (said: unknown) => ({ refusals: [said], warnings: [] });
const warning = (said: unknown) => ({ refusals: [], warnings: [said] });

describe('installedApps, with a build in the checkout', () => {
  it('the same bytes: nothing said, and two short device calls an app', async () => {
    const { o, calls } = setting({ built: BUILT });
    expect(await installedApps(['native', 'react-native'], o)).toEqual(nothing);
    expect(calls.filter((c) => c.startsWith('adb'))).toHaveLength(4);
  });

  it('other bytes: refused, with the line that installs the one built; a warning where only a missing app refuses', async () => {
    const { o, line } = setting({ built: BUILT, installed: 'OTHER' });
    const refusals = [
      `the AveriLab installed is not the one built in this checkout: ${line(APK_PATH)}`,
      `the AveriLabRN installed is not the one built in this checkout: ${line(RN_APK_PATH)}`,
    ];
    expect(await installedApps(['native', 'react-native'], o)).toEqual({ refusals, warnings: [] });
    expect(await installedApps(['native', 'react-native'], { ...o, onlyMissingRefuses: true })).toEqual({ refusals: [], warnings: refusals });
  });

  it.each<[string, Setting, string]>([
    ['the device hashes nothing', { installed: failure(127, 'sh: sha256sum: not found') }, 'sh: sha256sum: not found'],
    ['a split app', { pmPath: `package:${BASE}\npackage:/data/app/x/split_config.arm64_v8a.apk\n` }, 'pm path names 2 files, not one base.apk'],
    ['another file', { pmPath: 'package:/system/app/Lab/Lab.apk\n' }, 'pm path names no base.apk'],
    ['pm path that names nothing', { pmPath: '\n' }, 'pm path names 0 files, not one base.apk'],
    ['a build whose cells the host cannot read', { builtCells: failure(9, 'unzip: cannot find zipfile') }, 'the cells of its build here were not read (unzip: cannot find zipfile)'],
    ['a build that holds none', { builtCells: '' }, 'the cells of its build here were not read'],
  ])('%s: not known, never equal and never different', async (_, s, why) => {
    const { o } = setting({ built: BUILT, ...s });
    expect(await installedApps(['native'], o)).toEqual(warning(`whether the AveriLab installed is this checkout's is not known: ${why}`));
  });

  it('a native build with other cells than the catalog does not count: the installed app’s cells decide, and the build comes first', async () => {
    const old = setting({ built: BUILT, builtCells: OLD_CATALOG, installedCells: OLD_CATALOG });
    expect(await installedApps(['native'], old.o)).toEqual(refusal(`the AveriLab installed holds other cells than this checkout's fixtures/apps/cells.json: ${BUILD_NATIVE}${old.line(APK_PATH)}`));
    const newer = setting({ built: BUILT, builtCells: OLD_CATALOG, installed: 'NEWER' });
    expect(await installedApps(['native'], newer.o)).toEqual(warning("the AveriLab installed holds this checkout's cells, and no more of it was compared: its build here is older than fixtures/apps/cells.json"));
  });

  it('cells are compared as JSON, not as text', async () => {
    const { o } = setting({ built: BUILT, builtCells: JSON.stringify(JSON.parse(CATALOG), null, 2) });
    expect(await installedApps(['native'], o)).toEqual(nothing);
  });

  it.each([CATALOG_PATH, 'fixtures/apps/rn/src/Rtl.tsx', 'fixtures/apps/rn/package-lock.json', 'fixtures/apps/rn/android/app/build.gradle'])(
    'a React Native build older than %s is one warning, whether the device holds the same or another',
    async (newer) => {
      for (const installed of ['BUILT', 'NEWER']) {
        const { o, line, calls } = setting({ built: BUILT, since: [newer], installed });
        expect(await installedApps(['react-native'], o)).toEqual(
          warning(`whether the AveriLabRN installed is this checkout's is not known: its build here is older than its sources or fixtures/apps/cells.json: ${BUILD_RN}${line(RN_APK_PATH)}`),
        );
        expect(calls).toHaveLength(1);
      }
    },
  );

  it('what is no source of the Android app ages no build', async () => {
    const since = ['node_modules/x/index.js', 'android/build/x', 'android/app/build/x', 'android/.gradle/x', 'ios/AppDelegate.swift', 'README.md', 'android/local.properties'].map((f) => `fixtures/apps/rn/${f}`);
    expect(await installedApps(['react-native'], setting({ built: BUILT, since }).o)).toEqual(nothing);
  });
});

describe('a build here that cannot be read', () => {
  it('a folder of the React Native app that cannot be listed: not known, no throw', async () => {
    const { o } = setting({ built: BUILT });
    const src = join(o.repo, 'fixtures/apps/rn/src');
    chmodSync(src, 0o000);
    try {
      expect(await installedApps(['react-native'], o)).toEqual(
        warning(expect.stringMatching(/^whether the AveriLabRN installed is this checkout's is not known: the age of its build here was not read \(.*EACCES/)),
      );
    } finally {
      chmodSync(src, 0o755);
    }
  });

  it('the app not there either: built again first', async () => {
    const { o, line } = setting({ built: BUILT, builtCells: '', pmPath: failure(1, '') });
    expect(await installedApps(['native'], o)).toEqual(refusal(`AveriLab is not installed: the cells of its build here were not read: ${BUILD_NATIVE}${line(APK_PATH)}`));
  });
});

describe('installedApps, with no build in the checkout', () => {
  it('the native app is compared by its cells: the same warns that no more was compared', async () => {
    const { o, calls } = setting({});
    expect(await installedApps(['native'], o)).toEqual(warning("the AveriLab installed holds this checkout's cells, and no more of it was compared: it is not built here"));
    expect(calls.some((c) => c.includes('sha256sum'))).toBe(false);
  });

  it('other cells: refused, a warning where only a missing app refuses', async () => {
    const { o } = setting({ installedCells: OLD_CATALOG });
    const said = expect.stringContaining("the AveriLab installed holds other cells than this checkout's");
    expect(await installedApps(['native'], o)).toEqual(refusal(said));
    expect(await installedApps(['native'], { ...o, onlyMissingRefuses: true })).toEqual(warning(said));
  });

  it.each<[string, Setting, string]>([
    ['unread', { installedCells: failure(127, 'sh: unzip: not found') }, 'sh: unzip: not found'],
    ['empty', { installedCells: '' }, 'no cells read from its assets/cells.json'],
  ])('cells %s are not known, one line', async (_, s, why) => {
    expect(await installedApps(['native'], setting(s).o)).toEqual(warning(`whether the AveriLab installed is this checkout's is not known: ${why}`));
  });

  it('the React Native app is compared by nothing: one warning', async () => {
    const { o, calls } = setting({});
    expect(await installedApps(['react-native'], o)).toEqual(warning("whether the AveriLabRN installed is this checkout's is not known: it is not built here"));
    expect(calls).toHaveLength(1);
  });
});

describe('an app that is not there', () => {
  const gone = failure(1, '');
  it('is refused, whatever the runner asks, with the line that installs it, or whose checkout has it', async () => {
    const { o, line } = setting({ built: BUILT, pmPath: gone });
    expect(await installedApps(['native'], { ...o, onlyMissingRefuses: true })).toEqual(refusal(`AveriLab is not installed: ${line(APK_PATH)}`));
    expect(await installedApps(['native'], setting({ pmPath: gone }).o)).toEqual(refusal(`AveriLab is not installed: adb -s emulator-5560 install -r ${APK_PATH} (not built in this checkout: run it in the one that built it)`));
  });

  it('an old build here is built again first', async () => {
    const { o, line } = setting({ built: BUILT, builtCells: OLD_CATALOG, since: [CATALOG_PATH], pmPath: gone });
    expect(await installedApps(['native', 'react-native'], o)).toEqual({
      refusals: [
        `AveriLab is not installed: its build here is older than fixtures/apps/cells.json: ${BUILD_NATIVE}${line(APK_PATH)}`,
        `AveriLabRN is not installed: its build here is older than its sources or fixtures/apps/cells.json: ${BUILD_RN}${line(RN_APK_PATH)}`,
      ],
      warnings: [],
    });
  });

  it('a pm path that fails otherwise is not that: refused in its own words, or a warning', async () => {
    const { o } = setting({ pmPath: failure(1, 'error: device offline') });
    const said = 'whether AveriLab is installed is not known: error: device offline';
    expect(await installedApps(['native'], o)).toEqual(refusal(said));
    expect(await installedApps(['native'], { ...o, onlyMissingRefuses: true })).toEqual(warning(said));
  });
});

it('every call the module makes by itself is bounded', async () => {
  const { o } = setting({ built: BUILT, installed: 'BUILT' });
  await installedApps(['native'], { serial: o.serial, repo: o.repo });
  await installedApps(['native'], { serial: o.serial, repo: setting({}).o.repo });
  expect(started.map((s) => s.args.find((a) => /^(pm|unzip|sha256sum|-p)$/.test(a)))).toEqual(expect.arrayContaining(['pm', '-p', 'unzip']));
  for (const { opts } of started) expect(opts.timeout).toSatisfy((ms: number) => ms > 0 && ms <= 60_000);
});

it('refuseStaleApps says the warnings, and throws on a refusal', async () => {
  const said: string[] = [];
  await refuseStaleApps(['native'], setting({}).o, (l) => said.push(l));
  expect(said).toEqual([expect.stringMatching(/^warning: the AveriLab installed holds/)]);
  await expect(refuseStaleApps(['native'], setting({ built: BUILT, installed: 'OTHER' }).o, () => undefined)).rejects.toThrow(/^refused, nothing was measured: the AveriLab installed is not/);
});

// The runners themselves, run from a copy of this checkout whose builds the test decides, over an `adb` and an `unzip`
// of its own, first on PATH: a record a runner keeps goes to the copy. The adb answers the check and fails whatever a
// runner asks next, which ends it there.
describe('the runners', () => {
  const ROOT = fileURLToPath(new URL('../../', import.meta.url));
  let copy: string;
  beforeAll(() => {
    copy = folder();
    for (const path of ['scripts', 'src', 'package.json', 'tsconfig.json', 'fixtures/apps/cells', CATALOG_PATH]) cpSync(join(ROOT, path), join(copy, path), { recursive: true });
    cpSync(join(ROOT, 'fixtures/apps/rn'), join(copy, 'fixtures/apps/rn'), { recursive: true, filter: (f) => !/\/rn\/(node_modules|ios)$|\/build$/.test(f) });
    for (const path of ['node_modules', 'tests']) symlinkSync(join(ROOT, path), join(copy, path));
    mkdirSync(join(copy, 'bin'));
    writeFileSync(join(copy, 'bin/unzip'), `#!/bin/sh\ncat '${join(copy, CATALOG_PATH)}'\n`);
    writeFileSync(
      join(copy, 'bin/adb'),
      `#!/bin/sh
echo "$*" >> "$ADB_LOG"
case "$*" in
  *"emu avd name") echo averi_lab;;
  *getprop*) echo 33;;
  *"pm path"*) case $APPS in missing) exit 1;; offline) echo 'error: device offline' >&2; exit 1;; *) echo package:/data/app/x/base.apk;; esac;;
  *sha256sum*) echo "${'0'.repeat(64)}  /data/app/x/base.apk";;
  *"shell unzip"*) echo '{"cells":[]}';;
  *) echo 'no more answers' >&2; exit 1;;
esac
`,
    );
    for (const f of ['adb', 'unzip']) chmodSync(join(copy, 'bin', f), 0o755);
  });

  const RUNNERS = {
    reader: { refuses: 2, argv: ['scripts/truth/measure-reader.ts', '--serial', 'emulator-5560', '--out'] },
    wipe: { refuses: 2, argv: ['scripts/truth/measure-android.ts', '--serial', 'emulator-5560', '--leg', 'a253', '--out'] },
    'measure-android': { refuses: 1, argv: ['scripts/truth/measure-android.ts', '--serial', 'emulator-5560', '--leg', 'a192', '--out'] },
    capture: { refuses: 1, argv: ['scripts/truth/capture-android.ts', '--serial', 'emulator-5560', '--cells', 'open', '--out'] },
    baseline: { refuses: 1, argv: ['scripts/perf/baseline.ts', '--platform', 'android', '--device', 'emulator-5560', '--scenarios', 'tap', '--repeat', '1', '--out'] },
    live: { refuses: 1, argv: ['scripts/truth/live.ts', '--serial', 'emulator-5560', '--cases', 'k1', '--record'] },
  } as const;
  const run = (runner: keyof typeof RUNNERS, apps: 'missing' | 'offline' | 'other', built: boolean) => {
    for (const apk of [APK_PATH, RN_APK_PATH]) {
      rmSync(join(copy, apk), { force: true });
      if (built) put(copy, { [apk]: 'BUILT' });
    }
    const dir = folder();
    const log = join(dir, 'adb.log');
    const r = spawnSync(process.execPath, ['--import', 'tsx', ...RUNNERS[runner].argv, join(dir, 'out')], {
      cwd: copy,
      encoding: 'utf8',
      timeout: 40_000,
      env: { ...process.env, PATH: `${join(copy, 'bin')}${delimiter}${process.env.PATH}`, ADB_LOG: log, APPS: apps },
    });
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    const last = calls.map((c) => /pm path|sha256sum|shell unzip/.test(c)).lastIndexOf(true);
    return { status: r.status, stderr: r.stderr, wentOn: calls.slice(last + 1) };
  };

  it.each<[keyof typeof RUNNERS, 'missing' | 'offline' | 'other', boolean, string]>([
    ['reader', 'other', true, 'the AveriLab installed is not the one built in this checkout: adb -s emulator-5560 install -r '],
    ['reader', 'offline', true, 'whether AveriLab is installed is not known: error: device offline'],
    ['wipe', 'other', true, 'the AveriLab installed is not the one built in this checkout: adb -s emulator-5560 install -r '],
    ['measure-android', 'other', true, 'the AveriLab installed is not the one built in this checkout: adb -s emulator-5560 install -r '],
    ['capture', 'other', true, 'the AveriLab installed is not the one built in this checkout: adb -s emulator-5560 install -r '],
    ['capture', 'other', false, 'the AveriLab installed holds other cells than'],
    ['baseline', 'missing', true, 'AveriLab is not installed: adb -s emulator-5560 install -r '],
  ])('%s refuses, the app on the device %s, built here %s', (runner, apps, built, said) => {
    const r = run(runner, apps, built);
    expect(r.stderr).toContain(said);
    expect(r.stderr).not.toContain(`warning: ${said}`);
    expect(r.wentOn).toEqual([]);
    expect(r.status).toBe(RUNNERS[runner].refuses);
  }, 60_000);

  it.each<[keyof typeof RUNNERS, 'missing' | 'offline' | 'other', boolean, string]>([
    ['baseline', 'other', true, 'the AveriLab installed is not the one built in this checkout'],
    ['baseline', 'other', false, 'the AveriLab installed holds other cells than'],
    ['baseline', 'offline', true, 'whether AveriLab is installed is not known'],
    ['live', 'missing', true, 'AveriLab is not installed'],
    ['live', 'other', true, 'the AveriLab installed is not the one built in this checkout'],
    ['live', 'offline', true, 'whether AveriLab is installed is not known'],
  ])('%s warns and goes on, the app on the device %s, built here %s', (runner, apps, built, said) => {
    const r = run(runner, apps, built);
    expect(r.stderr.split('\n').filter((l) => l.startsWith('warning: ') && l.includes('AveriLab'))).toEqual([expect.stringContaining(`warning: ${said}`)]);
    expect(r.wentOn).not.toEqual([]);
  }, 60_000);
});
