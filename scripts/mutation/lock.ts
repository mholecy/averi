import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * One mutation run at a time per repository, every worktree included (docs/adr/0038). No process table is read: the
 * agents' sandbox hides other processes, so the heartbeat is the only sign of life.
 */

export const LOCK_FILE = 'reports/mutation/.lock';
export const HEARTBEAT_MS = 10_000;
export const STALE_MS = 60_000;

/** Times are wall-clock milliseconds: the one clock two processes share. */
export interface LockHolder {
  pid: number;
  /** A pid can be reused, a token is not. */
  token: string;
  checkout: string;
  groups: readonly string[];
  group: string;
  startedAt: number;
  heartbeatAt: number;
}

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

export interface LockFile {
  text: string;
  writtenAt: number;
}

export type LockState =
  | { kind: 'free' }
  | { kind: 'held'; holder: LockHolder }
  | { kind: 'unreadable'; ageMs: number }
  | { kind: 'stale'; why: string; holder?: LockHolder };

/**
 * Stale in either direction: a heartbeat well ahead of now is a dead holder's from before the wall clock was set back.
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

export function holderText(h: LockHolder, now: number): string {
  const others = h.groups.length > 1 ? ` (of ${h.groups.join(', ')})` : '';
  return `pid ${h.pid}, group ${h.group}${others}, started ${secs(now - h.startedAt)} s ago in ${h.checkout}, `
    + `heartbeat ${secs(now - h.heartbeatAt)} s ago`;
}

export function refusalText(path: string, h: LockHolder, now: number): string {
  return `npm run mutate: another mutation run holds ${path} (${holderText(h, now)}). Two Stryker runs share the CPU `
    + 'and reports/, and each would time the other\'s load as its own: wait for it to end. A run that died without '
    + `removing its lock stops beating; ${secs(STALE_MS)} s after its last heartbeat the next run takes the lock over.`;
}

export function unreadableText(path: string, ageMs: number): string {
  return `npm run mutate: ${path} holds no lock this script wrote, written ${secs(Math.abs(ageMs))} s `
    + `${secs(-ageMs) > 0 ? 'ahead of this host\'s clock' : 'ago'}: a foreign or damaged file, not taken over while it is `
    + `younger than ${secs(STALE_MS)} s. If no mutation run is going, remove it.`;
}

export function takeoverText(path: string, state: { why: string; holder?: LockHolder }, now: number): string {
  const whose = state.holder === undefined ? '' : ` (${holderText(state.holder, now)})`;
  return `npm run mutate: took over ${path}${whose}: ${state.why}`;
}

export function lockRoot(root: string, read: (path: string) => string | undefined): string {
  const pointer = /^gitdir:\s*(.+)$/m.exec(read(join(root, '.git')) ?? '')?.[1]?.trim();
  if (pointer === undefined) return root;
  const gitDir = resolve(root, pointer);
  const common = read(join(gitDir, 'commondir'))?.trim();
  if (common === undefined || common === '') return root;
  const commonDir = resolve(gitDir, common);
  return basename(commonDir) === '.git' ? dirname(commonDir) : root;
}

export interface Lock {
  update(group: string): void;
  lost(): string | undefined;
  release(): void;
}

export interface LockFs {
  read(path: string): LockFile | undefined;
  link(from: string, to: string): void;
  rename(from: string, to: string): void;
}

export interface LockDeps {
  wallNow(): number;
  pid: number;
  /** The timer must not keep the process alive. */
  every(ms: number, beat: () => void): () => void;
  warn(line: string): void;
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

const UNWRITABLE = new Set(['EACCES', 'EPERM', 'EROFS']);

/**
 * The file only ever appears whole: a temp file linked at `path`, which fails when `path` exists, so of two runs
 * exactly one creates it. A stale lock is moved aside first, and checked to be the one judged stale.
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

export interface ExitSource {
  on(event: 'exit' | 'SIGINT' | 'SIGTERM', listener: (signal?: NodeJS.Signals) => void): unknown;
  off(event: 'exit' | 'SIGINT' | 'SIGTERM', listener: (signal?: NodeJS.Signals) => void): unknown;
  listenerCount(event: 'SIGINT' | 'SIGTERM'): number;
  exit(code: number): void;
}

const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143 } as const;

/**
 * While a group runs, mutate.ts#spawnBounded takes the signal and main releases; between groups our own listener would
 * keep node from dying of it.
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
