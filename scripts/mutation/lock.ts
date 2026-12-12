import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * `npm run mutate`'s lock: one mutation run at a time on the repository, every worktree of it included. Two Stryker
 * runs share the CPU, and one checkout's reports/, and either measures the other's load as its own time (ADR 0038's
 * A193 amendment). The holder writes LOCK_FILE in the main checkout (lockRoot), then refreshes its heartbeat every
 * HEARTBEAT_MS; a second run refuses, naming the holder, until that heartbeat is STALE_MS old — a run killed without
 * its exit handlers (SIGKILL, a closed terminal) — and then takes the lock over, saying so. No process table is read:
 * the agents' sandbox hides other processes, so the heartbeat is the only sign of life.
 *
 * The heartbeat is a wall-clock date, the one clock two processes share: a wall clock stepped by more than STALE_MS
 * makes a live holder's lock look stale until its next beat (lockState).
 */

/** Where the lock lives, under lockRoot. */
export const LOCK_FILE = 'reports/mutation/.lock';
/** How often the holder rewrites its heartbeat. */
export const HEARTBEAT_MS = 10_000;
/** A heartbeat older than this is a dead holder's: the next run takes the lock over. */
export const STALE_MS = 60_000;

/** What the lock file holds. Times are wall-clock milliseconds. */
export interface LockHolder {
  pid: number;
  /** This holder's own mark: a pid can be reused, a token is not. */
  token: string;
  /** The checkout the run mutates. */
  checkout: string;
  /** The groups the run planned, in order, and the one running now. */
  groups: readonly string[];
  group: string;
  startedAt: number;
  heartbeatAt: number;
}

/** The lock file's text read as a holder; undefined when it is not one (a torn or foreign file). Pure. */
export function parseHolder(text: string): LockHolder | undefined {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof read !== 'object' || read === null) return undefined;
  const h = read as Record<string, unknown>;
  const numbers = [h.pid, h.startedAt, h.heartbeatAt].every((n) => typeof n === 'number' && Number.isFinite(n));
  const strings = [h.token, h.checkout, h.group].every((s) => typeof s === 'string');
  const groups = Array.isArray(h.groups) && h.groups.every((g) => typeof g === 'string');
  return numbers && strings && groups ? (read as LockHolder) : undefined;
}

/** What a run finds at the lock: no file, a live holder, or a lock it may take over (and why). */
export type LockState =
  | { kind: 'free' }
  | { kind: 'held'; holder: LockHolder }
  | { kind: 'stale'; why: string; holder?: LockHolder };

/**
 * The lock file's text (undefined: no file) judged at wall time `now`. A heartbeat more than `staleMs` away from now,
 * in either direction, is stale: a live holder beats every HEARTBEAT_MS, so a heartbeat ahead of now by more than that
 * is a dead holder's from before the wall clock was set back. Pure.
 */
export function lockState(text: string | undefined, now: number, staleMs = STALE_MS): LockState {
  if (text === undefined) return { kind: 'free' };
  const holder = parseHolder(text);
  if (holder === undefined) return { kind: 'stale', why: 'it is not a lock this script wrote' };
  const age = now - holder.heartbeatAt;
  if (Math.abs(age) <= staleMs) return { kind: 'held', holder };
  const words = age > 0 ? `${secs(age)} s old` : `${secs(-age)} s ahead of this host's clock`;
  return { kind: 'stale', why: `its heartbeat is ${words} (stale past ${secs(staleMs)} s)`, holder };
}

const secs = (ms: number): number => Math.round(ms / 1000);

/** A holder in words, at wall time `now`. Pure. */
export function holderText(h: LockHolder, now: number): string {
  const others = h.groups.length > 1 ? ` (of ${h.groups.join(', ')})` : '';
  return `pid ${h.pid}, group ${h.group}${others}, started ${secs(now - h.startedAt)} s ago in ${h.checkout}, `
    + `heartbeat ${secs(now - h.heartbeatAt)} s ago`;
}

/** The refusal of a second run. Pure. */
export function refusalText(path: string, h: LockHolder, now: number): string {
  return `npm run mutate: another mutation run holds ${path} (${holderText(h, now)}). Two Stryker runs share the CPU `
    + 'and reports/, and each would time the other\'s load as its own: wait for it to end. A run that died without '
    + `removing its lock stops beating; ${secs(STALE_MS)} s after its last heartbeat the next run takes the lock over.`;
}

/** The note of a take-over. Pure. */
export function takeoverText(path: string, state: { why: string; holder?: LockHolder }, now: number): string {
  const whose = state.holder === undefined ? '' : ` (${holderText(state.holder, now)})`;
  return `npm run mutate: took over ${path}${whose}: ${state.why}`;
}

/**
 * The checkout whose reports/ holds the lock: the main checkout of `root`'s repository, so that every worktree of it
 * shares one lock. `root` itself when it is the main checkout, or when its `.git` file or its commondir cannot be read.
 * `read` answers a file's text, undefined when there is none (or it is a directory). Pure over `read`.
 */
export function lockRoot(root: string, read: (path: string) => string | undefined): string {
  const pointer = /^gitdir:\s*(.+)$/m.exec(read(join(root, '.git')) ?? '')?.[1]?.trim();
  if (pointer === undefined) return root;
  const gitDir = resolve(root, pointer);
  const common = read(join(gitDir, 'commondir'))?.trim();
  if (common === undefined || common === '') return root;
  const commonDir = resolve(gitDir, common);
  return basename(commonDir) === '.git' ? dirname(commonDir) : root;
}

/** A held lock. */
export interface Lock {
  /** The run's next group: written at once, with a fresh heartbeat. */
  update(group: string): void;
  /** Stops the heartbeat and removes the file if it is still this run's. Idempotent. */
  release(): void;
}

/** What acquireLock reads of the world besides the file. */
export interface LockDeps {
  wallNow(): number;
  pid: number;
  /** Calls `beat` every `ms` until the answer is called; the timer must not keep the process alive. */
  every(ms: number, beat: () => void): () => void;
  /** A line about the lock that is no refusal: a take-over, a lock lost. */
  warn(line: string): void;
}

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
};

/** Writes `text` to `path` whole: a reader sees the old file or the new one, never half of one. */
const replaceFile = (path: string, text: string, token: string): void => {
  const temp = `${path}.${token}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
};

/**
 * Takes the lock at `path` for a run of `groups` over `checkout`, or answers why not. A free lock is created
 * exclusively (O_EXCL): of two runs starting together one wins. A stale one is replaced whole and read back: of two
 * runs taking it over together, the one whose token is read back holds it, and the other refuses. Once held, the
 * heartbeat rewrites the file every HEARTBEAT_MS while it still names this run; found naming another (this run was
 * stale and taken over), it stops and warns once.
 */
export function acquireLock(
  path: string,
  run: { checkout: string; groups: readonly string[] },
  deps: LockDeps,
): { lock: Lock } | { refusal: string } {
  mkdirSync(dirname(path), { recursive: true });
  const token = randomUUID();
  const startedAt = deps.wallNow();
  let group = run.groups[0] ?? '';
  const holderNow = (): LockHolder => ({
    pid: deps.pid, token, checkout: run.checkout, groups: run.groups, group, startedAt, heartbeatAt: deps.wallNow(),
  });
  const ours = (): boolean => parseHolder(readText(path) ?? '')?.token === token;
  let taken = false;
  for (let attempt = 0; attempt < 3 && !taken; attempt++) {
    try {
      writeFileSync(path, JSON.stringify(holderNow()), { flag: 'wx' });
      taken = true;
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const state = lockState(readText(path), deps.wallNow());
    // Gone between the create and the read: try the create again.
    if (state.kind === 'free') continue;
    if (state.kind === 'held') return { refusal: refusalText(path, state.holder, deps.wallNow()) };
    replaceFile(path, JSON.stringify(holderNow()), token);
    const after = lockState(readText(path), deps.wallNow());
    if (after.kind === 'held' && after.holder.token !== token) return { refusal: refusalText(path, after.holder, deps.wallNow()) };
    deps.warn(takeoverText(path, state, deps.wallNow()));
    taken = true;
  }
  if (!taken) return { refusal: `npm run mutate: could not take ${path}: it came and went three times` };
  let lost = false;
  const beat = (): void => {
    if (lost) return;
    if (!ours()) {
      lost = true;
      stop();
      deps.warn(`npm run mutate: ${path} no longer names this run (pid ${deps.pid}): another run took it over`);
      return;
    }
    replaceFile(path, JSON.stringify(holderNow()), token);
  };
  const stop = deps.every(HEARTBEAT_MS, beat);
  let released = false;
  return {
    lock: {
      update(next) {
        group = next;
        beat();
      },
      release() {
        if (released) return;
        released = true;
        stop();
        if (!lost && ours()) rmSync(path, { force: true });
      },
    },
  };
}

/** The process events releaseOnExit listens to: `process`, or a test's fake. */
export interface ExitSource {
  on(event: 'exit' | 'SIGINT' | 'SIGTERM', listener: (signal?: NodeJS.Signals) => void): unknown;
  off(event: 'exit' | 'SIGINT' | 'SIGTERM', listener: (signal?: NodeJS.Signals) => void): unknown;
  listenerCount(event: 'SIGINT' | 'SIGTERM'): number;
  exit(code: number): void;
}

const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143 } as const;

/**
 * Releases `lock` when the process exits. While a group runs, mutate.ts#spawnBounded listens to SIGINT and SIGTERM and
 * the run ends through main, which releases; between groups no one else listens, and a listener of ours would keep
 * node from dying of the signal, so it releases and exits as the signal would have (130, 143). Answers the lock,
 * whose release also drops these listeners.
 */
export function releaseOnExit(lock: Lock, source: ExitSource): Lock {
  const onExit = (): void => lock.release();
  const onSignal = (signal?: NodeJS.Signals): void => {
    const name = signal === 'SIGTERM' ? 'SIGTERM' : 'SIGINT';
    if (source.listenerCount(name) > 1) return;
    lock.release();
    source.exit(SIGNAL_EXIT[name]);
  };
  source.on('exit', onExit);
  source.on('SIGINT', onSignal);
  source.on('SIGTERM', onSignal);
  return {
    update: (group) => lock.update(group),
    release() {
      source.off('exit', onExit);
      source.off('SIGINT', onSignal);
      source.off('SIGTERM', onSignal);
      lock.release();
    },
  };
}
