import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMain } from '../is-main.js';
import { hostPaths, scrub, type Sub } from '../release/clean-log.js';

/**
 * The owner's iOS measurement kept in the repo (batch/lab-measure-ios.ts's last block): each leg's folder of the run
 * copied to MEASURE_RECORDS/<leg>, every text scrubbed of host paths (release/clean-log.ts), in place of an earlier
 * run's unless that one measured more (keepBetter) — a leg with no folder keeps what an earlier run left. An agent reads `answer.json` first.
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

/** `answer` as `dir`'s answer.json, renamed into place: killed while it writes, a leg leaves the answer before. */
export function writeAnswer(dir: string, answer: object): void {
  const file = join(dir, 'answer.json');
  writeFileSync(`${file}.part`, `${JSON.stringify(answer, null, 1)}\n`);
  renameSync(`${file}.part`, file);
}

/**
 * How much a leg's folder holds: what its answer, or its capture's manifest, says is missing, how many it read, and how
 * many of the taps in its readings were told whose they were (`measure-ios.ts#a243`: a reading is a whole cell of them).
 */
function measuredIn(dir: string): { missing: number; readings: number; taps: number } {
  const said = (file: string) => {
    try {
      return JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown[] | undefined>;
    } catch {
      return undefined; // Not written: the leg was cut short, or it is the other kind.
    }
  };
  const answer = said('answer.json');
  if (answer !== undefined) {
    const taps = ((answer.readings ?? []) as { taps?: { took?: string }[] }[]).flatMap((r) => r.taps ?? []).filter((t) => t.took !== undefined).length;
    return { missing: answer.missing?.length ?? 0, readings: answer.readings?.length ?? 0, taps };
  }
  const manifest = said('manifest.json');
  if (manifest !== undefined) return { missing: manifest.failed?.length ?? 0, readings: manifest.captures?.length ?? 0, taps: 0 };
  return { missing: Infinity, readings: 0, taps: 0 };
}

/** How the line of a leg whose earlier record was left in place begins, after its name. */
export const LEFT = 'the earlier record left';

/**
 * `keep`, unless `to` holds a richer record: more taps told or, as many told, less missing or, as much missing, more
 * read. That one is left, and why.
 */
export function keepBetter(from: string, to: string, subs: readonly Sub[]): { files: number } | { left: string } {
  const [now, had] = [measuredIn(from), measuredIn(to)];
  const poorer = now.taps !== had.taps ? now.taps < had.taps : now.missing === had.missing ? now.readings < had.readings : now.missing > had.missing;
  if (!poorer) return { files: keep(from, to, subs) };
  const said = (m: typeof now) => (m.missing === Infinity ? 'cut short' : `${m.missing} missing, ${m.readings} read${m.taps > 0 ? `, ${m.taps} taps told` : ''}`);
  return { left: `${LEFT} (${said(had)}), this run's being poorer (${said(now)})` };
}

if (isMain(import.meta.url)) {
  const { values, positionals: legs } = parseArgs({ options: { to: { type: 'string' } }, allowPositionals: true });
  const { to } = values;
  if (to === undefined) throw new Error('usage: measure-records.ts --to <records dir> <leg>=<dir> …');
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
  const pairs = legs.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as const).filter(([, dir]) => existsSync(dir) && readdirSync(dir).length > 0);
  const subs = hostPaths({ repo: fileURLToPath(new URL('../..', import.meta.url)), tmp: tmpdir(), home: homedir(), real }, pairs.map(([leg, dir]) => [dir, `<${leg}>`] as const));
  for (const [leg, dir] of pairs) {
    const r = keepBetter(dir, join(to, leg), subs);
    console.log(`${leg}: ${'files' in r ? `${r.files} files` : r.left}`);
  }
}
