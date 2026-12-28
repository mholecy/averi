import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { CellFailure } from '../differential/corpus.js';
import { capture, type CaptureResult } from './capture-run.js';
import { loadCatalog, selectCells } from './catalog.js';
import { refuseStaleApps } from './installed-apps.js';
import { AndroidLab, LAB_AVDS, IosLab, DEV_BUILD_ONLY, LAB_APP, LAB_AVD37, LAB_WDA_PORT, type LabDevice } from './lab-device.js';
import { parseLabApp } from './schema.js';
import { isMain } from '../is-main.js';

export async function main(platform: 'ios' | 'android', argv: string[] = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      udid: { type: 'string' },
      serial: { type: 'string' },
      out: { type: 'string' },
      'wda-port': { type: 'string' },
      family: { type: 'string' },
      cells: { type: 'string' },
      app: { type: 'string' },
      'dev-build': { type: 'boolean', default: false },
    },
  });
  const id = platform === 'ios' ? values.udid : values.serial;
  if (id === undefined || values.out === undefined) {
    throw new Error(platform === 'ios' ? 'usage: capture.ts --udid <udid> --out <dir> [--wda-port N] [--app native|react-native] [--family f,g] [--cells a,b]' : 'usage: capture-android.ts --serial <serial> --out <dir> [--app native|react-native [--dev-build]] [--family f,g] [--cells a,b]');
  }
  const app = parseLabApp(values.app);
  const devBuild = values['dev-build'];
  if (devBuild && (platform !== 'android' || app !== 'react-native')) throw new Error(DEV_BUILD_ONLY);
  // The selection before the device: a name that matches nothing is refused without touching it.
  const catalog = await loadCatalog();
  const cells = selectCells(catalog, { families: values.family?.split(','), cells: values.cells?.split(',') });
  const lab: LabDevice = platform === 'ios' ? new IosLab(id, { wdaPort: Number(values['wda-port'] ?? LAB_WDA_PORT), app }) : new AndroidLab(id, { avds: devBuild ? [LAB_AVD37] : LAB_AVDS, app });
  const script = platform === 'ios' ? 'capture.ts' : 'capture-android.ts';
  const source = LAB_APP[app].source[platform];
  if (platform === 'android') {
    await lab.describe();
    await refuseStaleApps([app], { serial: id, devBuild });
  }
  let result;
  try {
    result = await capture(lab, cells, { out: resolve(values.out), note: `Ground truth: the ${platform === 'ios' ? 'iOS' : 'Android'} ${app === 'native' ? '' : `${app} `}lab app${devBuild ? "'s development build" : ''} (${source}), captured by scripts/truth/${script}`, catalog: catalog.cells });
  } finally {
    await lab.close();
  }
  const { lines, exitCode, rethrow } = outcome(result);
  for (const line of lines) console.error(line);
  if (exitCode !== 0) process.exitCode = exitCode;
  if (rethrow !== undefined) throw rethrow;
}

/** Failures carried from an earlier run are said, not counted. */
export function outcome(result: CaptureResult): { lines: string[]; exitCode: 0 | 1; rethrow?: Error } {
  const lines: string[] = [];
  const list = (xs: string[]) => xs.map((x) => `  ${x}`).join('\n');
  const said = (fs: readonly CellFailure[]) => fs.map((f) => `${f.cell}: ${f.reason}`);
  if (result.broken.length > 0) lines.push(`\nBROKEN CELLS — the truth's sources disagree:\n${list(result.broken)}`);
  if (result.failed.length > 0) lines.push(`\nFAILED CELLS — the capture threw; nothing of them written this run unless its reason names what was (an earlier capture, if any, kept; manifest.json lists them under \`failed\`):\n${list(said(result.failed))}`);
  if (result.halted !== undefined) lines.push(`\nHALTED at ${result.halted.cell} — ${result.halted.reason}; the cells after it were not captured`);
  const exitCode = lines.length > 0 ? 1 : 0;
  if (result.carried.length > 0) lines.push(`\nstill failed from an earlier run (manifest.json \`failed\`): ${said(result.carried).join('; ')}`);
  return { lines, exitCode, ...(result.halted?.bug !== undefined && { rethrow: result.halted.bug }) };
}

if (isMain(import.meta.url)) await main('ios');
