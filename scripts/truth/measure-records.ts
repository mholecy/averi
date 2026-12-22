import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMain } from '../is-main.js';
import { hostPaths, scrub, type Sub } from '../release/clean-log.js';

/**
 * The owner's iOS measurement kept in the repo (batch/lab-measure-ios.ts's last block): each leg's folder of the run
 * copied to MEASURE_RECORDS/<leg>, in place of an earlier run's, every text scrubbed of host paths
 * (release/clean-log.ts) — a leg with no folder keeps what an earlier run left. An agent reads `answer.json` first.
 *
 *   node --import tsx scripts/truth/measure-records.ts --to <records dir> <leg>=<dir> …
 */
export const MEASURE_RECORDS = 'docs/truth/live-records/ios-measure';

const BINARY = new Set(['.png']);

/** `from` copied over `to`, folders and all; a log is named `.log.txt` (git ignores `*.log`). */
export function keep(from: string, to: string, subs: readonly Sub[]): number {
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  let kept = 0;
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const at = join(from, e.name);
    if (e.isDirectory()) {
      kept += keep(at, join(to, e.name), subs);
      continue;
    }
    if (!e.isFile()) continue;
    kept++;
    if (BINARY.has(extname(e.name))) copyFileSync(at, join(to, e.name));
    else writeFileSync(join(to, e.name.replace(/\.log$/, '.log.txt')), scrub(readFileSync(at, 'utf8'), subs));
  }
  return kept;
}

if (isMain(import.meta.url)) {
  const { values, positionals: legs } = parseArgs({ options: { to: { type: 'string' } }, allowPositionals: true });
  const { to } = values;
  if (to === undefined) throw new Error('usage: measure-records.ts --to <records dir> <leg>=<dir> …');
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
  const pairs = legs.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as const).filter(([, dir]) => existsSync(dir) && readdirSync(dir).length > 0);
  const subs = hostPaths({ repo: fileURLToPath(new URL('../..', import.meta.url)), tmp: tmpdir(), home: homedir(), real }, pairs.map(([leg, dir]) => [dir, `<${leg}>`] as const));
  for (const [leg, dir] of pairs) console.log(`${leg}: ${keep(dir, join(to, leg), subs)} files`);
}
