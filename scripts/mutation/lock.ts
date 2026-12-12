import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * `npm run mutate`'s lock: one mutation run at a time on the repository, every worktree of it included. Two Stryker
 * runs share the CPU, and one checkout's reports/, and either measures the other's load as its own time (ADR 0038's
 * A193 amendment). The holder writes LOCK_FILE in the main checkout (lockRoot), then refreshes its heartbeat every
 * HEARTBEAT_MS; a second run refuses, naming the holder, until that heartbeat is STALE_MS old — a run killed without
 * its exit handlers (SIGKILL, a closed terminal) — and then takes the lock over, saying so. A run that finds its lock
 * taken over stops before its next group (`Lock.lost`, mutate.ts#LOCK_LOST). No process table is read: the agents'
 * sandbox hides other processes, so the heartbeat is the only sign of life.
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

/** The lock file as read: its text and when it was last written (its mtime, wall-clock milliseconds). */
export interface LockFile {
  text: string;
  writtenAt: number;
}

/**
 * What a run finds at the lock: no file, a live holder, a young file no run of this script could have left, or a lock
 * it may take over (and why).
 */
export type LockState =
  | { kind: 'free' }
  | { kind: 'held'; holder: LockHolder }
  | { kind: 'unreadable'; ageMs: number }
  | { kind: 'stale'; why: string; holder?: LockHolder };

/**
 * The lock file (undefined: no file) judged at wall time `now`. A heartbeat more than `staleMs` away from now, in
 * either direction, is stale: a live holder beats every HEARTBEAT_MS, so a heartbeat ahead of now by more than that is
 * a dead holder's from before the wall clock was set back. A file that is no holder (empty, torn, foreign) is judged
 * by its own write time the same way: this script never shows a half-written lock (acquireLock), so a young one is
 * something it cannot name — refused, never taken over — and an old one is stale. Pure.
 */
export function lockState(file: LockFile | undefined, now: number, staleMs = STALE_MS): LockState {
  if (file === undefined) return { kind: 'free' };
  const holder = parseHolder(file.text);
  if (holder === undefined) {
    const age = now - file.writtenAt;
    if (Math.abs(age) <= staleMs) return { kind: 'unreadable', ageMs: age };
    return { kind: 'stale', why: `it is not a lock this script wrote, and was written ${secs(Math.abs(age))} s ${age > 0 ? 'ago' : 'ahead of this host\'s clock'}` };
  }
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

/** The refusal at a lock file that names no holder and was written less than STALE_MS ago. Pure. */
export function unreadableText(path: string, ageMs: number): string {
  return `npm run mutate: ${path} holds no lock this script wrote, written ${secs(Math.abs(ageMs))} s `
    + `${secs(-ageMs) > 0 ? 'ahead of this host\'s clock' : 'ago'}: a foreign or damaged file, not taken over while it is `
    + `younger than ${secs(STALE_MS)} s. If no mutation run is going, remove it.`;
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
  /**
   * Why this run no longer holds the lock — another run took it over, or removed it — naming the new holder;
   * undefined while it holds it. mutate.ts#main starts no group once it is set.
   */
  lost(): string | undefined;
  /** Stops the heartbeat and removes the file if it is still this run's. Idempotent. */
  release(): void;
}

/** The file operations acquireLock makes on the lock, each one atomic: the real ones, or a test's wrapping of them. */
export interface LockFs {
  /** The file's text and write time; undefined when there is none. */
  read(path: string): LockFile | undefined;
  /** `from` linked at `to`: throws EEXIST when `to` exists. */
  link(from: string, to: string): void;
  /** `from` renamed over `to`: throws ENOENT when `from` is gone. */
  rename(from: string, to: string): void;
}

/** What acquireLock reads of the world besides the file. */
export interface LockDeps {
  wallNow(): number;
  pid: number;
  /** Calls `beat` every `ms` until the answer is called; the timer must not keep the process alive. */
  every(ms: number, beat: () => void): () => void;
  /** A line about the lock that is no refusal: a take-over, a lock lost, a heartbeat not written. */
  warn(line: string): void;
  /** The lock's file operations; the real ones when absent. */
  fs?: Partial<LockFs>;
}

const readLockFile = (path: string): LockFile | undefined => {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return undefined;
  }
  try {
    return { text: readFileSync(fd, 'utf8'), writtenAt: fstatSync(fd).mtimeMs };
  } finally {
    closeSync(fd);
  }
};

const REAL_FS: LockFs = { read: readLockFile, link: linkSync, rename: renameSync };

const codeOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | undefined)?.code;

/** The errors that say the lock's directory cannot be written: a refusal with exit 2, not a crash. */
const UNWRITABLE = new Set(['EACCES', 'EPERM', 'EROFS']);

/**
 * Takes the lock at `path` for a run of `groups` over `checkout`, or answers why not. The lock file only ever appears
 * whole: the holder is written to a temp file of this run's own, which is then linked at `path` — a link that fails
 * when `path` exists, so of two runs starting together exactly one creates it, and no reader sees it half-written.
 * A stale lock is first moved aside by rename (of two runs only one moves it); the mover checks that what it moved is
 * the file it judged stale — else it was another run's fresh lock, which it links back — and then creates its own
 * the same exclusive way. A file that names no holder is refused while it is younger than STALE_MS (lockState).
 * Once held, the heartbeat rewrites the file whole (temp file, rename) every HEARTBEAT_MS while it still names this
 * run; found naming another, or gone, the lock is lost (`Lock.lost`) and the heartbeat stops. A heartbeat that cannot
 * be written warns and is tried again at the next beat. A directory that cannot be written is a refusal.
 */
export function acquireLock(
  path: string,
  run: { checkout: string; groups: readonly string[] },
  deps: LockDeps,
): { lock: Lock } | { refusal: string } {
  try {
    return takeLock(path, run, deps);
  } catch (e) {
    const code = codeOf(e);
    if (code === undefined || !UNWRITABLE.has(code)) throw e;
    return {
      refusal: `npm run mutate: cannot write the mutation lock at ${path} (${code}): the run needs to write `
        + `${dirname(path)} in the repository's main checkout, which every worktree's run shares.`,
    };
  }
}

function takeLock(
  path: string,
  run: { checkout: string; groups: readonly string[] },
  deps: LockDeps,
): { lock: Lock } | { refusal: string } {
  const fs: LockFs = { ...REAL_FS, ...deps.fs };
  mkdirSync(dirname(path), { recursive: true });
  const token = randomUUID();
  const temp = `${path}.${token}.tmp`;
  const aside = `${path}.${token}.stale`;
  const startedAt = deps.wallNow();
  let group = run.groups[0] ?? '';
  const holderNow = (): string => JSON.stringify({
    pid: deps.pid, token, checkout: run.checkout, groups: run.groups, group, startedAt, heartbeatAt: deps.wallNow(),
  } satisfies LockHolder);
  /** The holder linked at `path`; false when a lock is there already. */
  const create = (): boolean => {
    writeFileSync(temp, holderNow());
    try {
      fs.link(temp, path);
      return true;
    } catch (e) {
      if (codeOf(e) === 'EEXIST') return false;
      throw e;
    } finally {
      rmSync(temp, { force: true });
    }
  };
  /** The stale lock `judged` moved aside and replaced by this run's; false when another run moved or replaced it. */
  const takeOver = (judged: LockFile): boolean => {
    try {
      fs.rename(path, aside);
    } catch (e) {
      if (codeOf(e) === 'ENOENT') return false;
      throw e;
    }
    const moved = fs.read(aside);
    if (moved?.text !== judged.text) {
      // Another run's lock, made after the judgement: put it back (unless a third run has made one since).
      try {
        fs.link(aside, path);
      } catch (e) {
        if (codeOf(e) !== 'EEXIST') throw e;
      }
      rmSync(aside, { force: true });
      return false;
    }
    rmSync(aside, { force: true });
    return create();
  };
  let taken = false;
  for (let attempt = 0; attempt < 3 && !taken; attempt++) {
    if (create()) {
      taken = true;
      break;
    }
    const file = fs.read(path);
    const state = lockState(file, deps.wallNow());
    // Gone between the create and the read: try the create again.
    if (state.kind === 'free' || file === undefined) continue;
    if (state.kind === 'held') return { refusal: refusalText(path, state.holder, deps.wallNow()) };
    if (state.kind === 'unreadable') return { refusal: unreadableText(path, state.ageMs) };
    if (takeOver(file)) {
      deps.warn(takeoverText(path, state, deps.wallNow()));
      taken = true;
    }
  }
  if (!taken) return { refusal: `npm run mutate: could not take ${path}: it came and went three times` };
  let lostWhy: string | undefined;
  const beat = (): void => {
    if (lostWhy !== undefined) return;
    try {
      const now = fs.read(path);
      const holder = parseHolder(now?.text ?? '');
      if (holder?.token !== token) {
        const whom = holder === undefined ? 'it is gone or names no run' : `it now names ${holderText(holder, deps.wallNow())}`;
        lostWhy = `npm run mutate: this run (pid ${deps.pid}) lost ${path}: ${whom}`;
        stop();
        deps.warn(`${lostWhy}; no further group starts`);
        return;
      }
      writeFileSync(temp, holderNow());
      renameSync(temp, path);
    } catch (e) {
      rmSync(temp, { force: true });
      deps.warn(`npm run mutate: the heartbeat of ${path} was not written (${e instanceof Error ? e.message : String(e)}); trying again in ${secs(HEARTBEAT_MS)} s`);
    }
  };
  const stop = deps.every(HEARTBEAT_MS, beat);
  let released = false;
  return {
    lock: {
      update(next) {
        group = next;
        beat();
      },
      lost: () => lostWhy,
      release() {
        if (released) return;
        released = true;
        stop();
        if (lostWhy === undefined && parseHolder(fs.read(path)?.text ?? '')?.token === token) rmSync(path, { force: true });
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
    lost: () => lock.lost(),
    release() {
      source.off('exit', onExit);
      source.off('SIGINT', onSignal);
      source.off('SIGTERM', onSignal);
      lock.release();
    },
  };
}
