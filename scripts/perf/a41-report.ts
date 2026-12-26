import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { isMain } from '../is-main.js';
import { A41_CHILD_NAMES, A41_CHILDREN, CADENCES, childLog, reportOf, summaryLines, WDA_BUILD_LINE, type A41Parts, type CadencePass, type Trial } from './a41.js';
import { installReplayClock, replaySettles } from './a41-settle.js';

/** Exit 0 once both files are written: whoever runs it must judge `missing` and `unproven`. */

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

export function a41Json(report: object, trials: readonly Trial[] | undefined): string {
  const body = JSON.stringify(report, null, 1);
  if (trials === undefined) return `${body}\n`;
  return `${body.slice(0, body.lastIndexOf('}')).trimEnd()},\n "cadenceTrace": [\n${trials.map((t) => JSON.stringify(t)).join(',\n')}\n ]\n}\n`;
}

export async function main(argv: readonly string[]): Promise<number> {
  const { values } = parseArgs({ args: [...argv], options: { idb: { type: 'string' }, wda: { type: 'string' }, out: { type: 'string' } } });
  if (values.idb === undefined || values.wda === undefined || values.out === undefined) throw new Error('usage: a41-report.ts --idb <dir> --wda <dir> --out <dir>');
  const dirs = { idb: values.idb, wda: values.wda };
  const parts: Record<string, unknown> = {};
  const missing: string[] = [];
  let wdaBuilt: boolean | undefined;
  for (const name of A41_CHILD_NAMES) {
    const c = A41_CHILDREN[name];
    const text = await readText(join(dirs[c.block], c.file));
    try {
      parts[c.part] = JSON.parse(text ?? '') as unknown;
    } catch {
      missing.push(c.file);
    }
    if (c.block !== 'wda') continue;
    const log = await readText(join(dirs.wda, childLog(name)));
    if (log !== undefined) wdaBuilt = wdaBuilt === true || WDA_BUILD_LINE.test(log);
  }
  let trials: Trial[] | undefined;
  const trace = parts.cadence as { meta?: unknown; motions?: unknown; trials?: Trial[] } | undefined;
  if (trace !== undefined) {
    trials = trace.trials ?? [];
    const passes: CadencePass[] = [];
    const clock = installReplayClock();
    try {
      for (const pollMs of CADENCES) passes.push(await replaySettles(trials, { pollMs }, clock));
    } finally {
      clock.uninstall();
    }
    parts.cadence = { meta: trace.meta, motions: trace.motions, trials, passes };
  }
  const report = reportOf(parts as A41Parts, missing, new Date().toISOString(), wdaBuilt);
  const lines = summaryLines(report);
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, 'a41.json'), a41Json(report, trials));
  await writeFile(join(values.out, 'summary.txt'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
  return 0;
}

if (isMain(import.meta.url)) process.exit(await main(process.argv.slice(2)));
