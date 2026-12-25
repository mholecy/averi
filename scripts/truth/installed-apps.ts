import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { shellQuote } from '../../src/adapters/adb-shell.js';
import { boundedExec } from './android-reader.js';
import { RN_APK_PATH } from './batch/android-rn.js';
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
 * android-rn.ts relies on too (it pulls the APK and compares it with `cmp`). With no build here, or one older than the
 * catalog, the native app is compared by the catalog inside it; the React Native app's is in its compiled bundle, where
 * nothing reads it, so an old build of that app is not noticed. What could not be compared is a warning, never "the
 * same". Nothing is installed, and the caller has guarded the device (lab-device.ts#AndroidLab.guard).
 */

const APKS: Record<LabApp, string> = { native: APK_PATH, 'react-native': RN_APK_PATH };

export interface AppsAsked {
  serial: string;
  /** The checkout whose builds and catalog count: this one unless said. */
  repo?: string;
  exec?: Exec;
  /**
   * What a native app holding other cells than the catalog is, where no build can be compared: refused unless said. A
   * warning for the baseline, which one installed app serves in two checkouts.
   */
  otherCells?: 'refuse' | 'warn';
}
/** One line for each app that is refused or not proven; none for one that is the build. */
export interface AppsTold {
  refusals: string[];
  warnings: string[];
}

export async function installedApps(apps: readonly LabApp[], o: AppsAsked): Promise<AppsTold> {
  const repo = o.repo ?? fileURLToPath(new URL('../..', import.meta.url));
  const exec = o.exec ?? boundedExec(promisify(execFile), 60_000);
  const shell = async (...words: string[]) => (await exec('adb', ['-s', o.serial, 'shell', ...words])).stdout;
  const refusals: string[] = [];
  const warnings: string[] = [];
  for (const app of apps) {
    const { name, package: pkg } = LAB_APP[app];
    const apk = join(repo, APKS[app]);
    const built = existsSync(apk);
    const install = adbLine(o.serial, ['install', '-r', apk]);

    let paths: string[];
    try {
      paths = [...(await shell('pm', 'path', pkg)).matchAll(/^package:(.+?)\r?$/gm)].map((m) => m[1]);
    } catch (e) {
      // `pm path` exits 1 and says nothing of a package that is not there; whatever else failed says something.
      const { code, stderr } = e as { code?: unknown; stderr?: unknown };
      if (code !== 1 || stderr !== '') {
        refusals.push(`whether ${name} is installed is not known: ${adbSaid(e)}`);
        continue;
      }
      paths = [];
    }
    if (paths.length === 0) {
      refusals.push(`${name} is not installed: ${built ? install : `${adbLine(o.serial, ['install', '-r', APKS[app]])} (not built in this checkout: run it in the one that built it)`}`);
      continue;
    }

    const catalog = app === 'native' ? await readFile(join(repo, CATALOG_PATH), 'utf8') : undefined;
    const builtCells = built && catalog !== undefined ? await exec('unzip', ['-p', apk, CELLS_ENTRY]).then((r) => r.stdout, () => undefined) : undefined;
    const old = builtCells !== undefined && builtCells !== '' && builtCells !== catalog;
    const comparable = built && !old;
    try {
      if (paths.length > 1) throw new Error(`pm path names ${paths.length} files, not one base.apk`);
      if (!paths[0].endsWith('/base.apk')) throw new Error('pm path names no base.apk');
      const onDevice = shellQuote(paths[0]);
      if (comparable) {
        const said = await shell('sha256sum', onDevice);
        const sum = /^([0-9a-f]{64})\s/.exec(said)?.[1];
        if (sum === undefined) throw new Error('sha256sum printed no sum');
        if (sum !== createHash('sha256').update(await readFile(apk)).digest('hex')) refusals.push(`the ${name} installed is not the one built in this checkout: ${install}`);
        continue;
      }
      if (catalog === undefined) throw new Error('it is not built here');
      const cells = await shell('unzip', '-p', onDevice, CELLS_ENTRY);
      if (cells === '') throw new Error(`no ${CELLS_ENTRY} read from it`);
      if (cells === catalog) {
        warnings.push(`the ${name} installed holds this checkout's cells, and no more of it was compared: ${old ? `its build here is older than ${CATALOG_PATH}` : 'it is not built here'}`);
        continue;
      }
      (o.otherCells === 'warn' ? warnings : refusals).push(`the ${name} installed holds other cells than this checkout's ${CATALOG_PATH}: build it (${APK_BUILD}), then ${install}`);
    } catch (e) {
      warnings.push(`whether the ${name} installed is ${comparable ? 'the one built in this checkout' : "this checkout's"} is not known: ${adbSaid(e)}`);
    }
  }
  return { refusals, warnings };
}

/** `installedApps` for a runner that ends on a throw: the warnings said, a refusal thrown. */
export async function refuseStaleApps(apps: readonly LabApp[], o: AppsAsked, say: (line: string) => void = console.error): Promise<void> {
  const { refusals, warnings } = await installedApps(apps, o);
  for (const w of warnings) say(`warning: ${w}`);
  if (refusals.length > 0) throw new Error(`refused, nothing was measured: ${refusals.join('; ')}`);
}
