import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import { shellQuote } from '../../src/adapters/adb-shell.js';
import { boundedExec } from './android-reader.js';
import { RN_DEV, RN_RELEASE, type RnBuild } from './batch/android-rn.js';
import { CELLS_ENTRY } from './batch/lab-emu.js';
import { CATALOG_PATH } from './batch/lab-lines.js';
import { APK_BUILD } from './chooser-premise.js';
import { adbLine } from './chooser-readers.js';
import { adbSaid, APK_PATH, LAB_APP, type Exec } from './lab-device.js';
import type { LabApp } from './schema.js';

/**
 * An older app lacks the newer cells, and a run would report each as never ready. The hash of the installed APK stands
 * for the build: `adb install` keeps the file's bytes. Not noticed: a native build older than the app's Kotlin sources,
 * its cells the same.
 */

interface AppBuild {
  apk: string;
  build: string;
}
const rnApp = ({ apk, gradleArgs }: RnBuild): AppBuild => ({ apk, build: `from the checkout root, under JDK 17: rm -f ${apk} && cd fixtures/apps/rn && npm ci && cd android && ./gradlew ${gradleArgs.join(' ')}` });
const appBuild = (app: LabApp, dev: boolean): AppBuild => (app === 'native' ? { apk: APK_PATH, build: APK_BUILD } : rnApp(dev ? RN_DEV : RN_RELEASE));
const CALL_MS = 60_000;

export interface AppsAsked {
  serial: string;
  repo?: string;
  exec?: Exec;
  /** For the baseline, where two checkouts share one installed app. */
  onlyMissingRefuses?: boolean;
  /** React Native's development build is the one asked for. */
  devBuild?: boolean;
}
export interface AppsTold {
  refusals: string[];
  warnings: string[];
}
interface Wrong {
  what: 'missing' | 'other' | 'unproven';
  said: string;
}

function cellsIn(text: string): unknown[] | undefined {
  try {
    const { cells } = JSON.parse(text) as { cells?: unknown };
    return Array.isArray(cells) ? cells : undefined;
  } catch {
    return undefined;
  }
}

const RN_SOURCE = 'fixtures/apps/rn';
/** What is installed or built there, the iOS half, and where this machine keeps its SDK. */
const NO_SOURCE = new Set(['node_modules', 'build', 'ios', 'local.properties']);
/**
 * By file time: the catalog in this APK is in the compiled bundle, where nothing reads it. A fresh clone's sources are
 * new, so it errs towards a warning. Gradle keeps an APK whose contents are the same, so the build line removes it
 * first.
 */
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

async function wrongWith(app: LabApp, o: { serial: string; repo: string; exec: Exec; devBuild: boolean }): Promise<Wrong | undefined> {
  const { name, package: pkg } = LAB_APP[app];
  const built = appBuild(app, o.devBuild);
  const apk = join(o.repo, built.apk);
  const install = adbLine(o.serial, ['install', '-r', apk]);
  const rebuild = `build it (${built.build}), then ${install}`;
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
    if (build === 'none') return { what: 'missing', said: `${name} is not installed: ${adbLine(o.serial, ['install', '-r', built.apk])} (not built in this checkout: run it in the one that built it)` };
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
    const wrong = await wrongWith(app, { serial: o.serial, repo, exec, devBuild: o.devBuild === true });
    if (wrong === undefined) continue;
    const refuses = wrong.what === 'missing' || (wrong.what === 'other' && o.onlyMissingRefuses !== true);
    (refuses ? told.refusals : told.warnings).push(wrong.said);
  }
  return told;
}

export async function whyRefused(apps: readonly LabApp[], o: AppsAsked, say: (line: string) => void = console.error): Promise<string | undefined> {
  const { refusals, warnings } = await installedApps(apps, o);
  for (const w of warnings) say(`warning: ${w}`);
  return refusals.length === 0 ? undefined : refusals.join('; ');
}

export async function refuseStaleApps(apps: readonly LabApp[], o: AppsAsked, say?: (line: string) => void): Promise<void> {
  const why = await whyRefused(apps, o, say);
  if (why !== undefined) throw new Error(`refused, nothing was measured: ${why}`);
}
