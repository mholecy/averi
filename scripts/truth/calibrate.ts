import { execFile, execFileSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import type { GoldenCheck } from '../differential/golden.js';
import { monotonicNow } from '../../src/util/clock.js';
import { runSide, runSides, type SideDeps } from './calibrate-run.js';
import { calibrationReport, verdictCell } from './calibration-report.js';
import { FAMILIES } from './schema.js';
import { decidedAsHost, goldenEnv, harnessDigest, sideCache, sideKeys, thisHost } from './side-cache.js';
import { WORKING_TREE, type SideRun } from './side-run.js';
import { isMain } from '../is-main.js';

/**
 * Golden must fail on the commit before a note's fix and pass after it (docs/plans/2026-10-15-ground-truth-lab-app.md).
 * node --import tsx scripts/truth/calibrate.ts --worktrees <dir> [--note <n>[,<n>…]] [--out docs/truth/calibration.md]
 * [--remove] [--cache <dir>] [--no-cache]
 */

export type Verdict =
  | 'CALIBRATED'
  | 'CALIBRATED-ON-DEFECT'
  | 'DOES-NOT-FAIL'
  | 'STILL-RED-AFTER'
  | 'OPEN-RED'
  | 'OPEN-NOT-REPRODUCED'
  | 'NOT-ASKED'
  | 'SIDE-DOES-NOT-LOAD';

export const VERDICTS: readonly Verdict[] = [
  'CALIBRATED',
  'CALIBRATED-ON-DEFECT',
  'DOES-NOT-FAIL',
  'STILL-RED-AFTER',
  'OPEN-RED',
  'OPEN-NOT-REPRODUCED',
  'NOT-ASKED',
  'SIDE-DOES-NOT-LOAD',
];

export const STATUSES = new RegExp(`^(calibrate|open|residual:.+|needs-cell:(${FAMILIES.join('|')})|needs-2b|needs-live|needs-ocr)$`);

export interface Regression {
  rows: string[];
  broke: string;
  fixed?: string;
  why: string;
}

export interface CalibrationEntry {
  n: string;
  note: string;
  status: string;
  fix?: string[];
  before?: string;
  after?: string;
  /**
   * Why `after` is none of the note's `fix` commits: the fix cured the device's tree, a later commit the lab cell's
   * shape.
   */
  afterNotFix?: string;
  verified?: 'golden' | 'merge-subject' | 'unverified';
  /** Golden rows, `<run>/<file> <target> <verb>`, as the ratchet keys them. */
  checks?: string[];
  /**
   * The note's own symptom, a pattern of a red row's mismatch or reply: the mismatch quotes only the reply's first
   * line.
   */
  defect?: string;
  expect?: Verdict;
  partial?: string;
  /** Rows of the part the note's fix leaves open, still red in KNOWN. Not judged by calibrate. */
  open?: string[];
  /** As `open`, for the live KNOWN entries: `<platform> <source> <case id>`. Not judged by calibrate. */
  openLive?: string[];
  needs?: string;
  regressions?: Regression[];
  remark?: string;
  pairs?: CalibrationPair[];
  live?: LiveCalibration[];
}

export interface CalibrationPair {
  before?: string;
  after: string;
  afterNotFix?: string;
  checks: string[];
  defect: string;
  expect?: Verdict;
  partial?: string;
  remark?: string;
}

/** Recorded by hand from runs on the lab device (live.ts `--side`): calibrate judges none of it. */
export interface LiveCalibration {
  platform: 'ios' | 'android';
  /** The before/after pair it calibrates, as pairsOf numbers them: 1, the default, is the note's own. */
  pair?: number;
  sources: string[];
  before: string;
  after: string;
  cases: string[];
  verdict: Verdict;
  /** Set when a side's runs differ: the verdict is then the one every run bears out. */
  intermittent?: string;
  remark: string;
  summary: string;
}

export interface Calibration {
  corpus: string;
  notes: CalibrationEntry[];
  excluded: { note: string; why: string }[];
}

/**
 * A further pair keeps the note's `regressions`, each counted only at the commit it names, but not its `needs`,
 * `partial` or `remark`: those are the first pair's.
 */
export function pairsOf(e: CalibrationEntry): CalibrationEntry[] {
  const { pairs, live, ...own } = e;
  const count = 1 + (pairs?.length ?? 0);
  for (const l of live ?? []) {
    const p = l.pair ?? 1;
    if (!Number.isInteger(p) || p < 1 || p > count) throw new Error(`calibration.json #${e.n}: a live calibration (${l.before} → ${l.after}) names pair ${p}; the note has ${count === 1 ? 'one pair' : `pairs 1–${count}`}`);
  }
  if (pairs === undefined || pairs.length === 0) return [live === undefined ? own : { ...own, live }];
  const liveOf = (i: number) => (live ?? []).filter((l) => (l.pair ?? 1) - 1 === i);
  const withLive = (entry: CalibrationEntry, ls: LiveCalibration[]): CalibrationEntry => (ls.length === 0 ? entry : { ...entry, live: ls });
  return [
    withLive({ ...own, n: `${e.n}.1` }, liveOf(0)),
    ...pairs.map((p, i): CalibrationEntry =>
      withLive(
        {
          n: `${e.n}.${i + 2}`,
          note: e.note,
          status: e.status,
          ...(e.fix !== undefined && { fix: e.fix }),
          ...(e.verified !== undefined && { verified: e.verified }),
          ...(e.regressions !== undefined && { regressions: e.regressions }),
          ...p,
        },
        liveOf(i + 1),
      ),
    ),
  ];
}

export type ParentOf = (commit: string) => string;

export const SHORT_SHA = 7;

/** A side the table gives overrides the one derived here. */
export function withSides(e: CalibrationEntry, parentOf: ParentOf): CalibrationEntry {
  const fix = e.fix ?? [];
  if (e.status !== 'calibrate' || fix.length === 0) return e;
  const pairs = e.pairs?.map((p): CalibrationPair => {
    if (p.before !== undefined) return p;
    if (p.afterNotFix !== undefined) throw new Error(`calibration.json #${e.n}: the pair ${p.after} is no fix (afterNotFix) and gives no before`);
    return { ...p, before: parentOf(p.after) };
  });
  return {
    ...e,
    before: e.before ?? parentOf(fix[0]),
    after: e.after ?? fix[fix.length - 1],
    ...(pairs !== undefined && { pairs }),
  };
}

export function gitParentOf(repo: string): ParentOf {
  const known = new Map<string, string>();
  return (commit) => {
    let parent = known.get(commit);
    if (parent !== undefined) return parent;
    try {
      parent = execFileSync('git', ['-C', repo, 'rev-parse', `--short=${SHORT_SHA}`, '--verify', `${commit}^1^{commit}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch {
      throw new Error(`calibrate: ${commit} is no commit with a first parent in ${repo} — calibrate needs the commits' history`);
    }
    known.set(commit, parent);
    return parent;
  };
}

export const gitCommitOf =
  (repo: string) =>
  (side: string): string | undefined => {
    try {
      return execFileSync('git', ['-C', repo, 'rev-parse', '--verify', `${side}^{commit}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch {
      return undefined;
    }
  };

export const entriesOf = (table: Pick<Calibration, 'notes'>, only: readonly string[] | undefined, parentOf: ParentOf): CalibrationEntry[] =>
  notesOf(table, only)
    .map((e) => withSides(e, parentOf))
    .flatMap(pairsOf);

export const expected = (e: CalibrationEntry): Verdict => e.expect ?? (e.status === 'open' ? 'OPEN-RED' : 'CALIBRATED');

/**
 * CALIBRATED-ON-DEFECT: after the fix the note's defect is gone, but a row is still red for another reason.
 * DOES-NOT-FAIL: a row was green before, or red without the defect.
 */
export function verdictOf(e: CalibrationEntry, before: SideRun, after?: SideRun): Verdict {
  const rows = e.checks ?? [];
  if ('error' in before || (after !== undefined && 'error' in after)) return 'SIDE-DOES-NOT-LOAD';
  const defect = e.defect === undefined ? undefined : new RegExp(e.defect);
  const red = (c: GoldenCheck) => c.mismatch !== undefined && (defect === undefined || defect.test(c.mismatch) || defect.test(c.reply));
  // A skipped row (no OCR on this host) was not asked.
  const at = (run: { checks: Map<string, GoldenCheck> }, k: string) => {
    const c = run.checks.get(k);
    return c?.skipped === undefined ? c : undefined;
  };
  if (rows.some((k) => at(before, k) === undefined || (after !== undefined && at(after, k) === undefined))) return 'NOT-ASKED';
  if (e.status === 'open') return rows.every((k) => red(at(before, k)!)) ? 'OPEN-RED' : 'OPEN-NOT-REPRODUCED';
  if (after === undefined) throw new Error(`calibrate: note ${e.n} has no after side`);
  if (!rows.every((k) => red(at(before, k)!))) return 'DOES-NOT-FAIL';
  if (rows.some((k) => red(at(after, k)!))) return 'STILL-RED-AFTER';
  return rows.every((k) => at(after, k)!.mismatch === undefined) ? 'CALIBRATED' : 'CALIBRATED-ON-DEFECT';
}

export function regressedElsewhere(e: CalibrationEntry, before: SideRun, after: SideRun): string[] {
  if ('error' in before || 'error' in after) return [];
  const own = new Set(e.checks ?? []);
  const greenBefore = (k: string) => {
    const c = before.checks.get(k);
    return c !== undefined && c.skipped === undefined && c.mismatch === undefined;
  };
  return [...after.checks].filter(([k, c]) => !own.has(k) && c.mismatch !== undefined && greenBefore(k)).map(([k]) => k);
}

export const unrecorded = (e: CalibrationEntry, rows: readonly string[]): string[] =>
  rows.filter((k) => !(e.regressions ?? []).some((r) => r.broke === e.after && r.rows.includes(k)));

export function plan(entries: readonly CalibrationEntry[]): string[] {
  const sides: string[] = [];
  const need = (side: string) => {
    if (!sides.includes(side)) sides.push(side);
  };
  for (const e of entries) {
    if (e.checks === undefined || e.checks.length === 0) continue;
    if (e.status === 'open') need(WORKING_TREE);
    else {
      if (e.before === undefined || e.after === undefined) throw new Error(`calibrate: note ${e.n} names rows but no before/after commit`);
      need(e.before);
      need(e.after);
    }
  }
  return sides;
}

export interface NoteResult {
  entry: CalibrationEntry;
  verdict?: Verdict;
  before?: SideRun;
  after?: SideRun;
  elsewhere?: string[];
}

export function results(entries: readonly CalibrationEntry[], runs: ReadonlyMap<string, SideRun>): NoteResult[] {
  return entries.map((entry) => {
    if (entry.checks === undefined || entry.checks.length === 0) return { entry };
    const open = entry.status === 'open';
    const before = runs.get(open ? WORKING_TREE : entry.before!);
    const after = open ? undefined : runs.get(entry.after!);
    if (before === undefined || (!open && after === undefined)) throw new Error(`calibrate: note ${entry.n}: a side it needs was not run`);
    const elsewhere = after === undefined ? [] : regressedElsewhere(entry, before, after);
    return { entry, before, after, verdict: verdictOf(entry, before, after), elsewhere };
  });
}

export const failing = (rs: readonly NoteResult[]): NoteResult[] =>
  rs.filter((r) => r.verdict !== undefined && (r.verdict !== expected(r.entry) || unrecorded(r.entry, r.elsewhere ?? []).length > 0));

export const unloaded = (rs: readonly NoteResult[]): NoteResult[] =>
  rs.filter((r) => r.verdict === 'SIDE-DOES-NOT-LOAD' && expected(r.entry) !== 'SIDE-DOES-NOT-LOAD');

/**
 * `out` stays as it is after a partial run or one with a side that did not load; `stale` is an `<out>.failed` to
 * delete.
 */
export function disposition(rs: readonly NoteResult[], out?: string, partial = false): { path?: string; stale?: string; code: 0 | 1 } {
  const code = failing(rs).length > 0 ? 1 : 0;
  if (out === undefined) return { code };
  if (partial) return { path: `${out}.partial`, code };
  if (unloaded(rs).length > 0) return { path: `${out}.failed`, code };
  return { path: out, stale: `${out}.failed`, code };
}

export function notesOf(table: Pick<Calibration, 'notes'>, only: readonly string[] | undefined): CalibrationEntry[] {
  const notes = table.notes.filter((e) => only === undefined || only.includes(e.n));
  const unknown = (only ?? []).filter((n) => !table.notes.some((e) => e.n === n));
  if (unknown.length > 0) throw new Error(`calibrate --note: ${unknown.join(', ')} is no note of the table`);
  return notes;
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      worktrees: { type: 'string' },
      note: { type: 'string' },
      out: { type: 'string' },
      remove: { type: 'boolean' },
      cache: { type: 'string' },
      'no-cache': { type: 'boolean' },
    },
  });
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const table = JSON.parse(await readFile(join(repo, 'scripts/truth/calibration.json'), 'utf8')) as Calibration;
  const only = values.note?.split(',').map((s) => s.trim());
  const entries = entriesOf(table, only, gitParentOf(repo));
  const { codeRoot } = await import('../differential/checkout.js');
  const worktrees = resolve(values.worktrees ?? join(tmpdir(), 'averi-calibration'));
  const run = promisify(execFile);
  const host = await thisHost();
  const deps: SideDeps = {
    golden: async (args) => (await run(process.execPath, args, { cwd: repo, env: goldenEnv(host, process.env), maxBuffer: 64 << 20 })).stdout,
    args: (root) => ['--import', 'tsx', join(repo, 'scripts/differential/golden.ts'), '--corpus', join(repo, table.corpus), '--side', root, '--json'],
    checkout: (sha) => codeRoot(repo, sha, 'cal', worktrees),
  };
  const cacheDir = resolve(values.cache ?? join(worktrees, 'side-cache'));
  const sides = plan(entries);
  const jobs = Math.max(1, Math.floor(availableParallelism() / 2));
  const started = monotonicNow();
  const commitOf = gitCommitOf(repo);
  const { runs, cleanups, cached } = await runSides(sides, {
    run: (side) => runSide(side, repo, deps),
    cache: sideCache(cacheDir),
    keys: () => sideKeys(repo, harnessDigest(repo, table.corpus, host), commitOf),
    fits: (run) => decidedAsHost(run, host),
    mode: values['no-cache'] === true ? 'refresh' : 'reuse',
    jobs,
    log: (line) => console.error(line),
  });
  console.error(`calibrate: ${sides.length} sides in ${((monotonicNow() - started) / 1000).toFixed(1)} s — ${cached.length} from the cache (${cacheDir}), ${sides.length - cached.length} run, ${jobs} at once`);
  const rs = results(entries, runs);
  const report = calibrationReport(rs);
  const out = values.out === undefined ? undefined : resolve(values.out);
  const { path, stale, code } = disposition(rs, out, only !== undefined);
  if (path === undefined) console.log(report);
  else await writeFile(path, report);
  if (only !== undefined && path !== undefined) console.error(`calibrate: --note runs some notes only — ${values.out} left as it is; the report is in ${path}`);
  else if (path !== out) console.error(`calibrate: ${unloaded(rs).length} note(s) on a side that did not load — ${values.out} left as it is; the report is in ${path}`);
  if (stale !== undefined) await rm(stale, { force: true });
  for (const r of rs) if (r.verdict !== undefined) console.error(`${r.entry.n.padEnd(4)} ${verdictCell(r).replace(/\*\*/g, '')}`);
  if (values.remove === true) for (const cleanup of cleanups) cleanup();
  process.exitCode = code;
}
