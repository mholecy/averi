import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { shellQuote } from '../../src/adapters/adb-shell.js';
import { boundedExec } from './android-reader.js';
import { RN_APK_PATH, RN_GRADLE_ARGS } from './batch/android-rn.js';
import { CELLS_ENTRY } from './batch/lab-emu.js';
import { CATALOG_PATH } from './batch/lab-lines.js';
import { APK_BUILD } from './chooser-premise.js';
import { adbLine } from './chooser-readers.js';
import { adbSaid, APK_PATH, LAB_APP, type Exec } from './lab-device.js';
import type { LabApp } from './schema.js';

/**
 * Whether the lab apps on an emulator are the ones built in this checkout (backlog A256), asked by the runners that take
 * an app already installed, before they measure: an older app has no newer cell, and the run would report each as "the
 * app did not report ready". `npm run truth:lab` builds, installs and compares by itself (batch/android-lab.ts,
 * batch/android-rn.ts).
 *
 * The device hashes the installed base.apk and the host the APK built: `adb install` keeps the file's bytes, which
 * android-rn.ts relies on too (it pulls the APK and compares it with `cmp`). Only a build that is not old counts:
 *
 * - native: the catalog inside the APK is the checkout's. With no build, or an old one, the installed app's own catalog
 *   is compared; with one that cannot be read, nothing. Not noticed: a build older than the app's Kotlin sources, its
 *   cells the same.
 * - React Native: the APK is no older, by its file time, than the catalog and the app's sources (`rnBuildOld`). Its
 *   catalog is in the compiled bundle, where nothing reads it, so with no such build nothing is compared. The time errs
 *   towards a warning: a fresh clone's sources are new. Gradle leaves an APK as it is when its contents are the same,
 *   so the build line removes it first, or the warning would stay.
 *
 * What was not compared, or compared in part, is a warning and never "the same". An app that is not there is refused, and
 * so are one that differs and a `pm path` that failed, unless the runner asks for `onlyMissingRefuses`. Nothing is
 * installed, and the caller has guarded the device (lab-device.ts#AndroidLab.guard).
 */

const APPS: Record<LabApp, { apk: string; build: string }> = {
  native: { apk: APK_PATH, build: APK_BUILD },
  'react-native': { apk: RN_APK_PATH, build: `from the checkout root, under JDK 17: rm -f ${RN_APK_PATH} && cd fixtures/apps/rn && npm ci && cd android && ./gradlew ${RN_GRADLE_ARGS.join(' ')}` },
};
/** The bound of each call, on the device and on the host. */
const CALL_MS = 60_000;

export interface AppsAsked {
  serial: string;
  /** The checkout whose builds and catalog count: this one unless said. */
  repo?: string;
  exec?: Exec;
  /** Only an app that is not there refuses, all else warns: for the baseline, where two checkouts share one installed app. */
  onlyMissingRefuses?: boolean;
}
/** One line for each app that is refused or not proven; none for one that is the build. */
export interface AppsTold {
  refusals: string[];
  warnings: string[];
}
/** What is wrong with one app: not there; another app, or not readable at all; not proven to be the build. */
interface Wrong {
  what: 'missing' | 'other' | 'unproven';
  said: string;
}

/** The cells of a catalog's text, or undefined when it holds none. */
function cellsIn(text: string): unknown[] | undefined {
  try {
    const { cells } = JSON.parse(text) as { cells?: unknown };
    return Array.isArray(cells) ? cells : undefined;
  } catch {
    return undefined;
  }
}

const RN_SOURCE = 'fixtures/apps/rn';
/** No source of the Android build: what is installed or built there, the iOS half, and where this machine keeps its SDK. */
const NO_SOURCE = new Set(['node_modules', 'build', 'ios', 'local.properties']);
/** Whether the React Native APK is older than the catalog or a source of the app; its notes and dot files are none. */
function rnBuildOld(repo: string, apk: string): boolean {
  const built = statSync(apk).mtimeMs;
  const newer = (path: string): boolean => statSync(path).mtimeMs > built;
  const anyNewer = (dir: string): boolean =>
    readdirSync(dir, { withFileTypes: true }).some((f) => {
      if (f.name.startsWith('.') || f.name.endsWith('.md') || NO_SOURCE.has(f.name)) return false;
      return f.isDirectory() ? anyNewer(join(dir, f.name)) : f.isFile() && newer(join(dir, f.name));
    });
  return newer(join(repo, CATALOG_PATH)) || anyNewer(join(repo, RN_SOURCE));
}

type Build = 'none' | 'old' | 'current' | { unread: string };

async function wrongWith(app: LabApp, o: { serial: string; repo: string; exec: Exec }): Promise<Wrong | undefined> {
  const { name, package: pkg } = LAB_APP[app];
  const apk = join(o.repo, APPS[app].apk);
  const install = adbLine(o.serial, ['install', '-r', apk]);
  const rebuild = `build it (${APPS[app].build}), then ${install}`;
  /** A call's output, or why there is none. */
  const asked = (file: string, args: string[]): Promise<{ out: string } | { why: string; error: unknown }> =>
    o.exec(file, args).then((r) => ({ out: r.stdout }), (error: unknown) => ({ why: adbSaid(error), error }));
  const shell = (...words: string[]) => asked('adb', ['-s', o.serial, 'shell', ...words]);
  const unproven = (why: string): Wrong => ({ what: 'unproven', said: `whether the ${name} installed is this checkout's is not known: ${why}` });

  const wanted = (JSON.parse(await readFile(join(o.repo, CATALOG_PATH), 'utf8')) as { cells: unknown[] }).cells;
  const buildOf = async (): Promise<Build> => {
    if (!existsSync(apk)) return 'none';
    if (app === 'react-native') {
      try {
        return rnBuildOld(o.repo, apk) ? 'old' : 'current';
      } catch (error) {
        return { unread: `the age of its build here was not read (${(error as Error).message})` };
      }
    }
    const read = await asked('unzip', ['-p', apk, CELLS_ENTRY]);
    const cells = 'out' in read ? cellsIn(read.out) : undefined;
    if (cells === undefined) return { unread: `the cells of its build here were not read${'why' in read ? ` (${read.why})` : ''}` };
    return isDeepStrictEqual(cells, wanted) ? 'current' : 'old';
  };
  const build = await buildOf();
  const oldBuild = `its build here is older than ${app === 'native' ? CATALOG_PATH : `its sources or ${CATALOG_PATH}`}`;

  const listed = await shell('pm', 'path', pkg);
  if ('error' in listed) {
    // `pm path` exits 1 and says nothing of a package that is not there; whatever else failed says something.
    const { code, stderr } = listed.error as { code?: unknown; stderr?: unknown };
    if (code !== 1 || stderr !== '') return { what: 'other', said: `whether ${name} is installed is not known: ${listed.why}` };
    if (build === 'none') return { what: 'missing', said: `${name} is not installed: ${adbLine(o.serial, ['install', '-r', APPS[app].apk])} (not built in this checkout: run it in the one that built it)` };
    const unfit = build === 'old' ? oldBuild : build === 'current' ? undefined : build.unread;
    return { what: 'missing', said: `${name} is not installed: ${unfit === undefined ? install : `${unfit}: ${rebuild}`}` };
  }
  const paths = [...listed.out.matchAll(/^package:(.+?)\r?$/gm)].map((m) => m[1]);
  if (paths.length !== 1 || !paths[0].endsWith('/base.apk')) return unproven(`pm path names ${paths.length === 1 ? 'no base.apk' : `${paths.length} files, not one base.apk`}`);
  const onDevice = shellQuote(paths[0]);

  if (typeof build === 'object') return unproven(build.unread);
  if (build === 'current') {
    const said = await shell('sha256sum', onDevice);
    if ('why' in said) return unproven(said.why);
    const sum = /^([0-9a-f]{64})\s/.exec(said.out)?.[1];
    if (sum === undefined) return unproven('sha256sum printed no sum');
    if (sum === createHash('sha256').update(await readFile(apk)).digest('hex')) return undefined;
    return { what: 'other', said: `the ${name} installed is not the one built in this checkout: ${install}` };
  }
  if (app === 'react-native') return unproven(build === 'old' ? `${oldBuild}: ${rebuild}` : 'it is not built here');
  const read = await shell('unzip', '-p', onDevice, CELLS_ENTRY);
  if ('why' in read) return unproven(read.why);
  const cells = cellsIn(read.out);
  if (cells === undefined) return unproven(`no cells read from its ${CELLS_ENTRY}`);
  if (!isDeepStrictEqual(cells, wanted)) return { what: 'other', said: `the ${name} installed holds other cells than this checkout's ${CATALOG_PATH}: ${rebuild}` };
  return { what: 'unproven', said: `the ${name} installed holds this checkout's cells, and no more of it was compared: ${build === 'old' ? oldBuild : 'it is not built here'}` };
}

export async function installedApps(apps: readonly LabApp[], o: AppsAsked): Promise<AppsTold> {
  const repo = o.repo ?? fileURLToPath(new URL('../..', import.meta.url));
  const exec = o.exec ?? boundedExec(promisify(execFile), CALL_MS);
  const told: AppsTold = { refusals: [], warnings: [] };
  for (const app of apps) {
    const wrong = await wrongWith(app, { serial: o.serial, repo, exec });
    if (wrong === undefined) continue;
    const refuses = wrong.what === 'missing' || (wrong.what === 'other' && o.onlyMissingRefuses !== true);
    (refuses ? told.refusals : told.warnings).push(wrong.said);
  }
  return told;
}

/** `installedApps` for a runner that refuses: the warnings said, and why it refuses, or undefined. */
export async function whyRefused(apps: readonly LabApp[], o: AppsAsked, say: (line: string) => void = console.error): Promise<string | undefined> {
  const { refusals, warnings } = await installedApps(apps, o);
  for (const w of warnings) say(`warning: ${w}`);
  return refusals.length === 0 ? undefined : refusals.join('; ');
}

/** `whyRefused` for a runner that ends on a throw. */
export async function refuseStaleApps(apps: readonly LabApp[], o: AppsAsked, say?: (line: string) => void): Promise<void> {
  const why = await whyRefused(apps, o, say);
  if (why !== undefined) throw new Error(`refused, nothing was measured: ${why}`);
}
