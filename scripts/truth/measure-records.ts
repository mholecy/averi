import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isMain } from '../is-main.js';
import { hostPaths, scrub, type Sub } from '../release/clean-log.js';

export const MEASURE_RECORDS = 'docs/truth/live-records/ios-measure';

const BINARY = new Set(['.png']);

/** A log is renamed `.log.txt`: git ignores `*.log`. */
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

/** Renamed into place: a leg killed while it writes leaves the answer before. */
export function writeAnswer(dir: string, answer: object): void {
  const file = join(dir, 'answer.json');
  writeFileSync(`${file}.part`, `${JSON.stringify(answer, null, 1)}\n`);
  renameSync(`${file}.part`, file);
}

interface Measured {
  missing: number;
  readings: number;
  taps: number;
  verdict?: unknown;
}

function measuredIn(dir: string): Measured {
  const said = (file: string) => {
    try {
      return JSON.parse(readFileSync(join(dir, file), 'utf8')) as { judged?: { verdict?: unknown } } & Partial<Record<'missing' | 'readings' | 'captures' | 'failed', unknown[]>>;
    } catch {
      return undefined; // Not written: the leg was cut short, or it is the other kind.
    }
  };
  const answer = said('answer.json');
  if (answer !== undefined) {
    const taps = ((answer.readings ?? []) as { taps?: { took?: string }[] }[]).flatMap((r) => r.taps ?? []).filter((t) => t.took !== undefined).length;
    return { missing: answer.missing?.length ?? 0, readings: answer.readings?.length ?? 0, taps, verdict: answer.judged?.verdict };
  }
  const manifest = said('manifest.json');
  if (manifest !== undefined) return { missing: manifest.failed?.length ?? 0, readings: manifest.captures?.length ?? 0, taps: 0 };
  return { missing: Infinity, readings: 0, taps: 0 };
}

export const LEFT = 'the earlier record left';

export function keepBetter(from: string, to: string, subs: readonly Sub[]): { files: number } | { left: string } {
  const [now, had] = [measuredIn(from), measuredIn(to)];
  const overturns = (now.verdict === 'FAIL' && had.verdict !== 'FAIL') || (now.verdict === 'PASS' && had.verdict === 'FAIL');
  const poorer = now.taps !== had.taps ? now.taps < had.taps : now.missing === had.missing ? now.readings < had.readings : now.missing > had.missing;
  if (overturns || !poorer) return { files: keep(from, to, subs) };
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
