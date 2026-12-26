import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import * as nodePath from 'node:path';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { monotonicNow } from '../../src/util/clock.js';
import { isMain } from '../is-main.js';
import { acquireLock, LOCK_FILE, lockRoot, releaseOnExit, type Lock } from './lock.js';
import {
  filesOf, GROUP_ENV, GROUP_WORDS, GROUPS, groupScope, isGroup, readScopeFile, scopeErrors, type Group, type Scope,
} from './group.mjs';

export type { Scope };

export interface MutationReport {
  files: Record<string, { mutants: readonly { status: string }[] }>;
}

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const STRYKER = join(ROOT, 'node_modules', '.bin', 'stryker');
export const GROUP_BOUND_MS = 600_000;
export const KILL_GRACE_MS = 10_000;
const DETECTED = new Set(['Killed', 'Timeout']);
/** The score's denominator: not Ignored, nor a compile or runtime error. */
const VALID = new Set([...DETECTED, 'Survived', 'NoCoverage']);

export const readScope = (): Scope => readScopeFile();

export function scoreOf(mutants: readonly { status: string }[]): number {
  const valid = mutants.filter((m) => VALID.has(m.status));
  return valid.length === 0 ? 100 : (100 * valid.filter((m) => DETECTED.has(m.status)).length) / valid.length;
}

const floorText = (floor: number | undefined): string => (floor === undefined ? 'no floor' : `floor ${floor} %`);

const scoreLine = (file: string, report: MutationReport, scope: Scope): string =>
  `${file}: ${scoreOf(report.files[file].mutants).toFixed(2)} % (${floorText(scope[file]?.floor)})`;

export function checkFloors(report: MutationReport, scope: Scope): string[] {
  const failures: string[] = [];
  for (const file of Object.keys(report.files).sort()) {
    const floor = scope[file]?.floor;
    if (floor === undefined) failures.push(`${file}: mutated, but has no floor in scripts/mutation/scope.json`);
    else if (scoreOf(report.files[file].mutants) < floor) {
      const below = 'below its floor: a weakened test, or new code no test checks';
      failures.push(`${scoreLine(file, report, scope)} — ${below}`);
    }
  }
  for (const file of Object.keys(scope)) {
    if (!(file in report.files)) failures.push(`${file}: has a floor, but Stryker did not mutate it`);
  }
  return failures;
}

export interface GroupRun {
  group: Group;
  args: string[];
  incremental: string;
  force: boolean;
}

const OPTIONS = {
  '--group': { slot: 'group', needs: `a group (${GROUP_WORDS})` },
  '--tempDirName': { slot: 'tempDir', needs: 'a name' },
  '--incrementalFile': { slot: 'incremental', needs: 'a file' },
  '--mutate': { slot: 'mutate', needs: 'a file' },
  '-m': { slot: 'mutate', needs: 'a file' },
} as const;
type Option = keyof typeof OPTIONS;
const isOption = (arg: string): arg is Option => Object.hasOwn(OPTIONS, arg);

/** Absent before node 20.17, which the package's engines still allow. */
export type GlobMatch = (path: string, glob: string) => boolean;
const nodeGlob = (nodePath as { matchesGlob?: GlobMatch }).matchesGlob;
const GLOB_CHARS = /[*?[\]{}!]/;

const beforeExtension = (file: string, text: string): string => {
  const ext = extname(file);
  return `${file.slice(0, file.length - ext.length)}${text}${ext}`;
};

export function planRuns(
  args: readonly string[],
  scope: Scope,
  glob: GlobMatch | null = nodeGlob ?? null,
): { runs: GroupRun[] } | { refusal: string } {
  const refuse = (why: string) => ({ refusal: `npm run mutate: ${why}` });
  const given: { group?: string; tempDir?: string; incremental?: string; mutate?: string } = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const [name, inline] = args[i].includes('=') ? args[i].split(/=(.*)/s, 2) : [args[i], undefined];
    if (!isOption(name)) {
      rest.push(args[i]);
      continue;
    }
    const { slot, needs } = OPTIONS[name];
    const value = inline ?? (args[i + 1]?.startsWith('-') === false ? args[++i] : undefined);
    if (value === undefined || value === '') return refuse(`${name === '-m' ? '--mutate' : name} needs ${needs}`);
    if (slot === 'group' && given.group !== undefined) return refuse('--group given twice: give one, or none for all');
    given[slot] = value;
  }
  const { group, tempDir, incremental, mutate } = given;
  if (group !== undefined && !isGroup(group)) return refuse(`--group ${group}: not a group (${GROUP_WORDS})`);
  const force = rest.some((arg) => arg === '--force' || arg === '--force=true');
  const runOf = (g: Group, files: string | undefined): GroupRun => {
    const ownIncremental = incremental === undefined ? undefined : beforeExtension(incremental, `-${g}`);
    const args = [
      ...(files === undefined ? [] : ['--mutate', files]),
      ...rest,
      ...(tempDir === undefined ? [] : ['--tempDirName', `${tempDir}-${g}`]),
      ...(ownIncremental === undefined ? [] : ['--incrementalFile', ownIncremental]),
    ];
    return { group: g, args, incremental: ownIncremental ?? filesOf(g).incremental, force };
  };
  if (group !== undefined) return { runs: [runOf(group, mutate)] };
  if (mutate === undefined) return { runs: GROUPS.map((g) => runOf(g, undefined)) };
  const byGroup = new Map<Group, string[]>();
  for (const pattern of mutate.split(',')) {
    const path = pattern.replace(/:\d.*$/s, '');
    const isGlob = !(path in scope) && GLOB_CHARS.test(path);
    if (isGlob && glob === null) {
      return refuse(`--mutate ${pattern}: a glob needs Node 20.17 or later (path.matchesGlob); give scripts/mutation/scope.json paths, or --group`);
    }
    const matched = Object.entries(scope).filter(([file]) => (isGlob && glob !== null ? glob(file, path) : file === path));
    if (matched.length === 0) return refuse(`--mutate ${pattern}: matches no scripts/mutation/scope.json module (give --group to mutate it)`);
    // A glob becomes the modules it matched: in another group it would mutate modules whose tests that group does not
    // run.
    for (const [file, m] of matched) byGroup.set(m.group, [...(byGroup.get(m.group) ?? []), file === path ? pattern : file]);
  }
  return { runs: GROUPS.filter((g) => byGroup.has(g)).map((g) => runOf(g, byGroup.get(g)?.join(','))) };
}

export interface Spawned {
  status: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  interrupted: boolean;
  error?: string;
}

export type Spawner = (args: readonly string[], env: Readonly<Record<string, string>>, boundMs: number) => Promise<Spawned>;

export interface SignalSource {
  on(signal: 'SIGINT' | 'SIGTERM', listener: (signal: NodeJS.Signals) => void): unknown;
  off(signal: 'SIGINT' | 'SIGTERM', listener: (signal: NodeJS.Signals) => void): unknown;
}

/** A process group of its own, killed once the command ends: no Stryker worker outlives its run. */
export function spawnBounded(command: string, cwd: string, signals: SignalSource = process): Spawner {
  return (args, env, boundMs) =>
    new Promise((resolve) => {
      let timedOut = false;
      let interrupted = false;
      let kill: NodeJS.Timeout | undefined;
      const child = spawn(command, args, { cwd, stdio: 'inherit', detached: true, env: { ...process.env, ...env } });
      const signalGroup = (signal: NodeJS.Signals): void => {
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, signal);
        } catch {
          // The group has gone.
        }
      };
      const onInterrupt = (signal: NodeJS.Signals): void => {
        interrupted = true;
        signalGroup(signal);
      };
      signals.on('SIGINT', onInterrupt);
      signals.on('SIGTERM', onInterrupt);
      const bound = setTimeout(() => {
        timedOut = true;
        signalGroup('SIGTERM');
        kill = setTimeout(() => signalGroup('SIGKILL'), KILL_GRACE_MS);
      }, boundMs);
      const end = (ended: Omit<Spawned, 'timedOut' | 'interrupted'>): void => {
        clearTimeout(bound);
        clearTimeout(kill);
        signals.off('SIGINT', onInterrupt);
        signals.off('SIGTERM', onInterrupt);
        signalGroup('SIGKILL');
        resolve({ ...ended, timedOut, interrupted });
      };
      child.on('error', (e) => end({ status: null, signal: null, error: e.message }));
      child.on('exit', (status, signal) => end({ status, signal }));
    });
}

export interface MutateDeps {
  readScope(): Scope;
  spawn: Spawner;
  readJson(path: string): MutationReport | undefined;
  removeFile(path: string): void;
  now(): number;
  log(line: string): void;
  error(line: string): void;
  lock(groups: readonly Group[]): { lock: Lock } | { refusal: string };
}

const textOrNone = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
};

const realDeps: MutateDeps = {
  readScope,
  spawn: spawnBounded(STRYKER, ROOT),
  readJson: (path) => {
    try {
      return JSON.parse(readFileSync(resolve(ROOT, path), 'utf8')) as MutationReport;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  },
  removeFile: (path) => rmSync(resolve(ROOT, path), { force: true }),
  now: monotonicNow,
  log: (line) => console.log(line),
  error: (line) => console.error(line),
  lock: (groups) => {
    const held = acquireLock(join(lockRoot(resolve(ROOT), textOrNone), LOCK_FILE), { checkout: resolve(ROOT), groups }, {
      // The wall clock: the heartbeat is a date another process reads.
      wallNow: () => Date.now(),
      pid: process.pid,
      every: (ms, beat) => {
        // A throw here would end the process with a Stryker group still running detached: warned, and beaten again.
        const timer = setInterval(() => {
          try {
            beat();
          } catch (e) {
            console.error(`npm run mutate: the lock's heartbeat failed: ${e instanceof Error ? e.message : String(e)}`);
          }
        }, ms);
        timer.unref();
        return () => clearInterval(timer);
      },
      warn: (line) => console.error(line),
    });
    return 'refusal' in held ? held : { lock: releaseOnExit(held.lock, process) };
  },
};

function staleIncremental(incremental: string, own: Scope, deps: MutateDeps): string | undefined {
  let read: MutationReport | undefined;
  try {
    read = deps.readJson(incremental);
  } catch (e) {
    return `is unreadable (${e instanceof Error ? e.message : String(e)})`;
  }
  const outside = Object.keys(read?.files ?? {}).filter((file) => !(file in own));
  return outside.length === 0 ? undefined : `names ${outside.join(', ')}, not in the group`;
}

async function runGroup(run: GroupRun, scope: Scope, deps: MutateDeps): Promise<{ code: number; interrupted: boolean }> {
  const { group, incremental } = run;
  const fail = (why: string, code = 1) => {
    deps.error(`npm run mutate: ${group}: ${why}`);
    return code;
  };
  const report = filesOf(group).json;
  const own = groupScope(scope, group);
  // A report left by an earlier run must not be read as this one's.
  deps.removeFile(report);
  // Stryker carries the incremental file's other modules into the report, --force or not (docs/adr/0038).
  const stale = run.force ? undefined : staleIncremental(incremental, own, deps);
  if (run.force || stale !== undefined) deps.removeFile(incremental);
  if (stale !== undefined) deps.log(`npm run mutate: ${group}: ${incremental} ${stale}: removed, the run is cold`);
  const stryker = await deps.spawn(['run', ...run.args], { [GROUP_ENV]: group }, GROUP_BOUND_MS);
  const { interrupted } = stryker;
  if (stryker.timedOut) return { code: fail(`Stryker passed its ${GROUP_BOUND_MS / 1000} s bound and was stopped`), interrupted };
  if (stryker.error !== undefined || stryker.status === null) {
    const why = stryker.error ?? (interrupted ? `interrupted (${stryker.signal})` : `killed by ${stryker.signal}`);
    return { code: fail(`Stryker did not run to an end: ${why}`, interrupted ? 130 : 1), interrupted };
  }
  if (stryker.status !== 0) return { code: stryker.status, interrupted };
  const read = deps.readJson(report);
  if (read === undefined) return { code: fail(`Stryker wrote no report at ${report}: did it crash?`), interrupted };
  for (const file of Object.keys(read.files).sort()) deps.log(scoreLine(file, read, own));
  const failures = checkFloors(read, own);
  if (failures.length === 0) return { code: 0, interrupted };
  deps.error(`\nnpm run mutate (${group}) failed:\n${failures.map((f) => `  ${f}`).join('\n')}`);
  return { code: 1, interrupted };
}

export const LOCK_LOST = 3;

export async function main(args: readonly string[], deps: MutateDeps = realDeps): Promise<number> {
  const scope = deps.readScope();
  const errors = scopeErrors(scope);
  if (errors.length > 0) {
    for (const e of errors) deps.error(`npm run mutate: ${e}`);
    return 2;
  }
  const plan = planRuns(args, scope);
  if ('refusal' in plan) {
    deps.error(plan.refusal);
    return 2;
  }
  const held = deps.lock(plan.runs.map((run) => run.group));
  if ('refusal' in held) {
    deps.error(held.refusal);
    return 2;
  }
  const summary: string[] = [];
  let exit = 0;
  let stopped = false;
  try {
    for (const run of plan.runs) {
      if (stopped) {
        summary.push(`npm run mutate: ${run.group} not run: the run was interrupted`);
        continue;
      }
      if (held.lock.lost() === undefined) held.lock.update(run.group);
      const lost = held.lock.lost();
      if (lost !== undefined) {
        if (exit !== LOCK_LOST) deps.error(`${lost}: the groups left are not run, as another run now measures this host`);
        summary.push(`npm run mutate: ${run.group} not run: the lock was lost`);
        exit = LOCK_LOST;
        continue;
      }
      const started = deps.now();
      const { code, interrupted } = await runGroup(run, scope, deps);
      const secs = Math.round((deps.now() - started) / 1000);
      summary.push(`npm run mutate: ${run.group} ${code === 0 ? 'passed' : `failed (exit ${code})`} in ${secs} s`);
      if (exit === 0) exit = code;
      stopped = interrupted;
    }
  } finally {
    held.lock.release();
  }
  for (const line of summary) deps.log(line);
  return exit;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(`npm run mutate: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}
