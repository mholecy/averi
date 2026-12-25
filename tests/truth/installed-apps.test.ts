import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { RN_APK_PATH } from '../../scripts/truth/batch/android-rn.js';
import { CATALOG_PATH } from '../../scripts/truth/batch/lab-lines.js';
import { installedApps, refuseStaleApps } from '../../scripts/truth/installed-apps.js';
import { APK_PATH } from '../../scripts/truth/lab-device.js';

// Each lab app on the emulator against the one built in this checkout (scripts/truth/installed-apps.ts, backlog A256):
// a checkout of files in a temporary folder, a device that is an exec.

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const folder = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'averi-installed-'));
  made.push(d);
  return d;
};

const CATALOG = '{"cells":["old","new"]}';
const OLD_CATALOG = '{"cells":["old"]}';
const BASE = '/data/app/~~Hx==/dev.averi.lab-Hy==/base.apk';
const failure = (code: number, stderr: string) => Object.assign(new Error('Command failed'), { code, stderr });
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

interface Setting {
  /** The APKs built in the checkout, by their path. */
  built?: Record<string, string>;
  /** `assets/cells.json` in the native APK built. */
  builtCells?: string;
  catalog?: string;
  pmPath?: string | Error;
  /** The bytes of base.apk on the device. */
  installed?: string | Error;
  installedCells?: string | Error;
}
function setting(s: Setting) {
  const repo = folder();
  for (const [path, text] of Object.entries({ [CATALOG_PATH]: s.catalog ?? CATALOG, ...s.built })) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const calls: string[] = [];
  const answer = (said: string | Error) => (said instanceof Error ? Promise.reject(said) : Promise.resolve({ stdout: said }));
  const exec = (file: string, args: string[]) => {
    const line = [file, ...args].join(' ');
    calls.push(line);
    if (line.startsWith('adb -s emulator-5560 shell pm path ')) return answer(s.pmPath ?? `package:${BASE}\n`);
    if (line === `adb -s emulator-5560 shell sha256sum ${BASE}` || line === `adb -s emulator-5560 shell sha256sum '${BASE}'`) return answer(s.installed instanceof Error ? s.installed : `${sha(s.installed ?? 'BUILT')}  ${BASE}\n`);
    if (/^adb -s emulator-5560 shell unzip -p \S+ assets\/cells\.json$/.test(line)) return answer(s.installedCells ?? CATALOG);
    if (line === `unzip -p ${join(repo, APK_PATH)} assets/cells.json`) return answer(s.builtCells ?? CATALOG);
    return Promise.reject(new Error(`not expected: ${line}`));
  };
  return { repo, calls, o: { serial: 'emulator-5560', repo, exec } };
}
const BUILT = { [APK_PATH]: 'BUILT', [RN_APK_PATH]: 'BUILT' };

describe('installedApps, with a build in the checkout', () => {
  it('the same bytes: nothing said, and two short device calls an app', async () => {
    const { o, calls } = setting({ built: BUILT });
    expect(await installedApps(['native', 'react-native'], o)).toEqual({ refusals: [], warnings: [] });
    expect(calls.filter((c) => c.startsWith('adb'))).toHaveLength(4);
  });

  it('other bytes: refused, with the line that installs the one built', async () => {
    const { o, repo } = setting({ built: BUILT, installed: 'OLDER' });
    expect(await installedApps(['native', 'react-native'], o)).toEqual({
      refusals: [
        `the AveriLab installed is not the one built in this checkout: adb -s emulator-5560 install -r ${join(repo, APK_PATH)}`,
        `the AveriLabRN installed is not the one built in this checkout: adb -s emulator-5560 install -r ${join(repo, RN_APK_PATH)}`,
      ],
      warnings: [],
    });
  });

  it.each<[string, Partial<Setting>, string]>([
    ['the device hashes nothing', { installed: failure(127, 'sh: sha256sum: not found') }, 'sh: sha256sum: not found'],
    ['a split app', { pmPath: `package:${BASE}\npackage:/data/app/x/split_config.arm64_v8a.apk\n` }, 'pm path names 2 files, not one base.apk'],
    ['another file', { pmPath: 'package:/system/app/Lab/Lab.apk\n' }, 'pm path names no base.apk'],
  ])('%s: not known, never equal and never different', async (_, s, why) => {
    const { o } = setting({ built: BUILT, ...s });
    expect(await installedApps(['native'], o)).toEqual({ refusals: [], warnings: [`whether the AveriLab installed is the one built in this checkout is not known: ${why}`] });
  });

  it('a build older than the catalog is none of this checkout: the cells decide, and the app is built first', async () => {
    const old = setting({ built: BUILT, builtCells: OLD_CATALOG, installedCells: OLD_CATALOG });
    const { refusals, warnings } = await installedApps(['native'], old.o);
    expect(warnings).toEqual([]);
    expect(refusals).toEqual([
      `the AveriLab installed holds other cells than this checkout's fixtures/apps/cells.json: build it (from the checkout root, under JDK 17: cd fixtures/apps/android && ./gradlew assembleDebug), then adb -s emulator-5560 install -r ${join(old.repo, APK_PATH)}`,
    ]);
    const newer = setting({ built: BUILT, builtCells: OLD_CATALOG, installed: 'NEWER' });
    expect(await installedApps(['native'], newer.o)).toEqual({ refusals: [], warnings: [expect.stringContaining('its build here is older than fixtures/apps/cells.json')] });
  });
});

describe('installedApps, with no build in the checkout', () => {
  it('the native app is compared by its cells: the same warns that no more was compared', async () => {
    const { o, calls } = setting({});
    expect(await installedApps(['native'], o)).toEqual({ refusals: [], warnings: ["the AveriLab installed holds this checkout's cells, and no more of it was compared: it is not built here"] });
    expect(calls.some((c) => c.includes('sha256sum'))).toBe(false);
  });

  it('other cells: refused, or a warning where the runner asked for one', async () => {
    const { o } = setting({ installedCells: OLD_CATALOG });
    const said = expect.stringContaining("the AveriLab installed holds other cells than this checkout's");
    expect(await installedApps(['native'], o)).toEqual({ refusals: [said], warnings: [] });
    expect(await installedApps(['native'], { ...o, otherCells: 'warn' })).toEqual({ refusals: [], warnings: [said] });
  });

  it.each<[string, Setting]>([
    ['unread', { installedCells: failure(127, 'sh: unzip: not found') }],
    ['empty', { installedCells: '' }],
  ])('cells %s are not known, one line', async (_, s) => {
    expect(await installedApps(['native'], setting(s).o)).toEqual({ refusals: [], warnings: [expect.stringMatching(/^whether the AveriLab installed is this checkout's is not known: /)] });
  });

  it("the React Native app's cells are in its bundle, where nothing reads them: one warning, no device call past pm path", async () => {
    const { o, calls } = setting({});
    expect(await installedApps(['react-native'], o)).toEqual({ refusals: [], warnings: ["whether the AveriLabRN installed is this checkout's is not known: it is not built here"] });
    expect(calls).toHaveLength(1);
  });
});

describe('an app that is not there', () => {
  it('is refused with the line that installs it, or whose checkout has it', async () => {
    const { o, repo } = setting({ built: BUILT, pmPath: failure(1, '') });
    expect((await installedApps(['native'], o)).refusals).toEqual([`AveriLab is not installed: adb -s emulator-5560 install -r ${join(repo, APK_PATH)}`]);
    const bare = setting({ pmPath: failure(1, '') });
    expect((await installedApps(['native'], bare.o)).refusals).toEqual([`AveriLab is not installed: adb -s emulator-5560 install -r ${APK_PATH} (not built in this checkout: run it in the one that built it)`]);
  });

  it('a pm path that fails otherwise is said in its own words', async () => {
    const { o } = setting({ pmPath: failure(1, 'error: device offline') });
    expect((await installedApps(['native'], o)).refusals).toEqual(['whether AveriLab is installed is not known: error: device offline']);
  });
});

describe('refuseStaleApps', () => {
  it('says the warnings, and throws on a refusal', async () => {
    const said: string[] = [];
    await refuseStaleApps(['native'], setting({}).o, (l) => said.push(l));
    expect(said).toEqual([expect.stringMatching(/^warning: the AveriLab installed holds/)]);
    await expect(refuseStaleApps(['native'], setting({ built: BUILT, installed: 'OLDER' }).o, () => undefined)).rejects.toThrow(/^refused, nothing was measured: the AveriLab installed is not/);
  });
});

// The runners themselves, over an `adb` of this test's own, first on PATH: a lab emulator with no lab app on it.
describe('every runner asks before it drives the device', () => {
  const ROOT = fileURLToPath(new URL('../../', import.meta.url));
  const runner = (argv: string[]) => {
    const dir = folder();
    const log = join(dir, 'adb.log');
    writeFileSync(join(dir, 'adb'), `#!/bin/sh\necho "$*" >> '${log}'\ncase "$*" in\n  *"emu avd name") echo averi_lab;;\n  *getprop*) echo 33;;\n  *) exit 1;;\nesac\n`);
    chmodSync(join(dir, 'adb'), 0o755);
    const r = spawnSync(process.execPath, ['--import', 'tsx', ...argv, ...(/perf|live/.test(argv[0]) ? [] : ['--out', join(dir, 'out')])], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
    });
    return { status: r.status, stderr: r.stderr, calls: readFileSync(log, 'utf8').trim().split('\n') };
  };
  it.each<[string, number, string[]]>([
    ['measure-reader.ts', 2, ['scripts/truth/measure-reader.ts', '--serial', 'emulator-5560']],
    ['measure-wipe.ts', 2, ['scripts/truth/measure-android.ts', '--serial', 'emulator-5560', '--leg', 'a253']],
    ['measure-android.ts', 1, ['scripts/truth/measure-android.ts', '--serial', 'emulator-5560', '--leg', 'a192']],
    ['capture-android.ts', 1, ['scripts/truth/capture-android.ts', '--serial', 'emulator-5560', '--cells', 'open']],
    ['live.ts (a warning: it goes on)', 1, ['scripts/truth/live.ts', '--serial', 'emulator-5560', '--cases', 'k1']],
    ['baseline.ts', 1, ['scripts/perf/baseline.ts', '--platform', 'android', '--device', 'emulator-5560', '--scenarios', 'tap']],
  ])('%s: said, exit %i, no app started', (_, status, argv) => {
    const r = runner(argv);
    expect(r.stderr).toContain('AveriLab is not installed: adb -s emulator-5560 install -r ');
    expect(r.status).toBe(status);
    expect(r.calls.some((c) => c.includes('am start'))).toBe(false);
  }, 60_000);
});
