import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  acquireLock, HEARTBEAT_MS, holderText, lockRoot, lockState, parseHolder, refusalText, releaseOnExit, STALE_MS,
  unreadableText, type ExitSource, type LockDeps, type LockFs, type LockHolder,
} from '../../scripts/mutation/lock.js';

// scripts/mutation/lock.ts: one `npm run mutate` at a time on the repository (ADR 0038's A193 amendment). The lock's
// judgement is pure; acquireLock runs on a real temp dir, its clock and heartbeat timer faked.

const holder = (o: Partial<LockHolder> = {}): LockHolder => ({
  pid: 4242, token: 't-1', checkout: '/repo/.claude/worktrees/w1', groups: ['core', 'interact'], group: 'interact',
  startedAt: 1_000_000, heartbeatAt: 1_100_000, ...o,
});

describe('parseHolder — the lock file read as a holder', () => {
  it('a holder this script wrote', () => {
    expect(parseHolder(JSON.stringify(holder()))).toEqual(holder());
  });

  it('a torn, foreign or partial file is no holder', () => {
    for (const text of ['', '{"pid": 4', 'null', '42', '"lock"', JSON.stringify({ ...holder(), pid: 'x' }), JSON.stringify({ ...holder(), groups: [1] }), JSON.stringify({ ...holder(), token: undefined })]) {
      expect(parseHolder(text)).toBeUndefined();
    }
  });
});

describe('lockState — free, held, unreadable, or stale', () => {
  const now = 1_100_000;
  const file = (text: string, writtenAt = now) => ({ text, writtenAt });

  it('no file: free', () => {
    expect(lockState(undefined, now)).toEqual({ kind: 'free' });
  });

  it('a heartbeat up to STALE_MS old, or ahead: held', () => {
    expect(STALE_MS).toBe(60_000);
    for (const at of [now, now - STALE_MS, now + STALE_MS]) {
      expect(lockState(file(JSON.stringify(holder({ heartbeatAt: at }))), now)).toEqual({ kind: 'held', holder: holder({ heartbeatAt: at }) });
    }
  });

  it('a heartbeat older than STALE_MS: stale, saying how old', () => {
    const old = holder({ heartbeatAt: now - STALE_MS - 1_000 });
    expect(lockState(file(JSON.stringify(old)), now)).toEqual({ kind: 'stale', why: 'its heartbeat is 61 s old (stale past 60 s)', holder: old });
  });

  it('a heartbeat ahead by more than STALE_MS (the wall clock set back since): stale', () => {
    const ahead = holder({ heartbeatAt: now + 3_600_000 });
    expect(lockState(file(JSON.stringify(ahead)), now)).toEqual({ kind: 'stale', why: 'its heartbeat is 3600 s ahead of this host\'s clock (stale past 60 s)', holder: ahead });
  });

  it('a file that is no holder (empty, torn, foreign), written up to STALE_MS ago: unreadable — refused, never taken over', () => {
    for (const text of ['', '{"pid":', 'x']) {
      expect(lockState(file(text, now - STALE_MS), now)).toEqual({ kind: 'unreadable', ageMs: STALE_MS });
      expect(lockState(file(text), now)).toEqual({ kind: 'unreadable', ageMs: 0 });
    }
  });

  it('a file that is no holder, written more than STALE_MS ago or ahead: stale, with no holder to name', () => {
    expect(lockState(file('{"pid":', now - STALE_MS - 1_000), now)).toEqual({ kind: 'stale', why: 'it is not a lock this script wrote, and was written 61 s ago' });
    expect(lockState(file('', now + 120_000), now)).toEqual({ kind: 'stale', why: 'it is not a lock this script wrote, and was written 120 s ahead of this host\'s clock' });
  });

  it('a custom stale bound', () => {
    expect(lockState(file(JSON.stringify(holder({ heartbeatAt: now - 5_000 }))), now, 4_000).kind).toBe('stale');
  });
});

describe('the words: holder and refusal', () => {
  it('name the pid, the group (and the run\'s others), the checkout, the start and the heartbeat\'s age', () => {
    expect(holderText(holder(), 1_105_000)).toBe('pid 4242, group interact (of core, interact), started 105 s ago in /repo/.claude/worktrees/w1, heartbeat 5 s ago');
    expect(holderText(holder({ groups: ['lab'], group: 'lab' }), 1_100_000)).toBe('pid 4242, group lab, started 100 s ago in /repo/.claude/worktrees/w1, heartbeat 0 s ago');
    const refusal = refusalText('/repo/reports/mutation/.lock', holder(), 1_105_000);
    expect(refusal).toMatch(/^npm run mutate: another mutation run holds \/repo\/reports\/mutation\/\.lock \(pid 4242, group interact/);
    expect(refusal).toContain('wait for it to end');
    expect(refusal).toContain('60 s after its last heartbeat the next run takes the lock over');
    expect(unreadableText('/l', 2_000)).toBe('npm run mutate: /l holds no lock this script wrote, written 2 s ago: a foreign or damaged file, not taken over while it is younger than 60 s. If no mutation run is going, remove it.');
    expect(unreadableText('/l', -2_000)).toContain('written 2 s ahead of this host\'s clock');
  });
});

describe('lockRoot — every worktree of a repository shares the main checkout\'s lock', () => {
  const files = (map: Record<string, string>) => (path: string) => map[path];

  it('the main checkout (.git a directory, read as no text): itself', () => {
    expect(lockRoot('/repo', files({}))).toBe('/repo');
  });

  it('a worktree: its .git file\'s gitdir, then that dir\'s commondir, names the main checkout', () => {
    const read = files({
      '/repo/.claude/worktrees/w1/.git': 'gitdir: /repo/.git/worktrees/w1\n',
      '/repo/.git/worktrees/w1/commondir': '../..\n',
    });
    expect(lockRoot('/repo/.claude/worktrees/w1', read)).toBe('/repo');
  });

  it('a relative gitdir is read from the worktree', () => {
    const read = files({ '/a/w/.git': 'gitdir: ../repo/.git/worktrees/w', '/a/repo/.git/worktrees/w/commondir': '../..' });
    expect(lockRoot('/a/w', read)).toBe('/a/repo');
  });

  it('no commondir, an empty one, or a common dir not named .git (a bare repository): the checkout itself', () => {
    expect(lockRoot('/w', files({ '/w/.git': 'gitdir: /repo/.git/worktrees/w' }))).toBe('/w');
    expect(lockRoot('/w', files({ '/w/.git': 'gitdir: /repo/.git/worktrees/w', '/repo/.git/worktrees/w/commondir': ' ' }))).toBe('/w');
    expect(lockRoot('/w', files({ '/w/.git': 'gitdir: /bare.git/worktrees/w', '/bare.git/worktrees/w/commondir': '../..' }))).toBe('/w');
    expect(lockRoot('/w', files({ '/w/.git': 'not a pointer' }))).toBe('/w');
  });
});

describe('acquireLock — on a real file', () => {
  let dir: string;
  let path: string;
  let wall: number;
  let beats: (() => void)[];
  let stopped: number;
  let warned: string[];
  const deps = (pid: number, fs?: Partial<LockFs>): LockDeps => ({
    wallNow: () => wall,
    pid,
    every: (ms, beat) => {
      expect(ms).toBe(HEARTBEAT_MS);
      beats.push(beat);
      return () => {
        stopped++;
      };
    },
    warn: (line) => warned.push(line),
    ...(fs !== undefined && { fs }),
  });
  const onDisk = (): LockHolder | undefined => (existsSync(path) ? parseHolder(readFileSync(path, 'utf8')) : undefined);
  const take = (pid: number, groups = ['core'], fs?: Partial<LockFs>) => acquireLock(path, { checkout: `/w${pid}`, groups }, deps(pid, fs));
  const stale = (pid = 1) => writeFileSync(path, JSON.stringify(holder({ pid, token: `stale-${pid}`, heartbeatAt: wall - STALE_MS - 1_000 })));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mutate-lock-'));
    // The reports dir need not exist yet.
    path = join(dir, 'reports', 'mutation', '.lock');
    wall = 5_000_000;
    beats = [];
    stopped = 0;
    warned = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('free: taken, the file naming the run; released: gone', () => {
    const got = take(1, ['core', 'interact']);
    if (!('lock' in got)) throw new Error(got.refusal);
    expect(onDisk()).toMatchObject({ pid: 1, checkout: '/w1', groups: ['core', 'interact'], group: 'core', startedAt: wall, heartbeatAt: wall });
    got.lock.release();
    expect(existsSync(path)).toBe(false);
    expect(stopped).toBe(1);
    got.lock.release();
    expect(stopped).toBe(1);
    expect(warned).toEqual([]);
  });

  it('held: a second run refuses, naming the holder, and the holder\'s file stays', () => {
    const first = take(1);
    if (!('lock' in first)) throw new Error(first.refusal);
    wall += 30_000;
    const second = take(2);
    expect(second).toEqual({ refusal: expect.stringContaining('another mutation run holds') });
    expect('refusal' in second && second.refusal).toContain('pid 1, group core, started 30 s ago in /w1, heartbeat 30 s ago');
    expect(onDisk()?.pid).toBe(1);
  });

  it('the heartbeat keeps a long run held; update names the running group at once', () => {
    const first = take(1, ['core', 'interact']);
    if (!('lock' in first)) throw new Error(first.refusal);
    for (let i = 0; i < 12; i++) {
      wall += HEARTBEAT_MS;
      beats[0]();
    }
    expect(onDisk()).toMatchObject({ startedAt: 5_000_000, heartbeatAt: wall });
    expect('refusal' in take(2)).toBe(true);
    wall += 1_000;
    first.lock.update('interact');
    expect(onDisk()).toMatchObject({ group: 'interact', heartbeatAt: wall });
  });

  it('stale (no beat for over STALE_MS): the next run takes it over and says so; the old run, beating again, finds it lost', () => {
    const first = take(1);
    if (!('lock' in first)) throw new Error(first.refusal);
    wall += STALE_MS + 1_000;
    const second = take(2);
    if (!('lock' in second)) throw new Error(second.refusal);
    expect(onDisk()?.pid).toBe(2);
    expect(warned).toEqual([expect.stringMatching(/^npm run mutate: took over .*\.lock \(pid 1, group core, .*\): its heartbeat is 61 s old \(stale past 60 s\)$/)]);
    expect(first.lock.lost()).toBeUndefined();
    beats[0]();
    beats[0]();
    expect(warned.slice(1)).toEqual([expect.stringMatching(/^npm run mutate: this run \(pid 1\) lost .*\.lock: it now names pid 2, group core, started 0 s ago in \/w2, heartbeat 0 s ago; no further group starts$/)]);
    expect(first.lock.lost()).toMatch(/lost .*: it now names pid 2/);
    expect(stopped).toBe(1);
    expect(onDisk()?.pid).toBe(2);
    first.lock.release();
    expect(onDisk()?.pid).toBe(2);
    second.lock.release();
    expect(existsSync(path)).toBe(false);
  });

  it('an empty lock file, as a run whose create is not yet written would have left it: refused, never taken over', () => {
    // The mtime is the host's: judge it on the host's wall clock.
    wall = Date.now();
    mkdirSync(join(dir, 'reports', 'mutation'), { recursive: true });
    writeFileSync(path, '');
    const got = take(3);
    expect(got).toEqual({ refusal: expect.stringContaining('holds no lock this script wrote, written 0 s ago') });
    expect(warned).toEqual([]);
    expect(readFileSync(path, 'utf8')).toBe('');
  });

  it('a file that is no lock (torn), written more than STALE_MS ago: taken over, saying so', () => {
    wall = Date.now();
    mkdirSync(join(dir, 'reports', 'mutation'), { recursive: true });
    writeFileSync(path, '{"pid": 4');
    const old = (wall - STALE_MS - 5_000) / 1000;
    utimesSync(path, old, old);
    const got = take(3);
    expect('lock' in got).toBe(true);
    expect(warned).toEqual([expect.stringContaining('it is not a lock this script wrote, and was written 65 s ago')]);
    expect(onDisk()?.pid).toBe(3);
  });

  it('two runs taking a stale lock over together, the other one moving it aside first: this one finds it gone, then held — refused', () => {
    take(9);
    stale(1);
    let other: ReturnType<typeof take> | undefined;
    const got = take(3, ['core'], {
      rename: (from, to) => {
        // The other run, judging the same stale lock, takes it over just before this run's move.
        other ??= take(4);
        renameSync(from, to);
      },
    });
    expect(other !== undefined && 'lock' in other).toBe(true);
    expect(got).toEqual({ refusal: expect.stringContaining('another mutation run holds') });
    expect(onDisk()?.pid).toBe(4);
    expect(readdirSync(join(dir, 'reports', 'mutation'))).toEqual(['.lock']);
  });

  it('two runs taking a stale lock over together, the other one moving it aside between this run\'s move and its check: put back, then refused', () => {
    take(9);
    stale(1);
    let other: ReturnType<typeof take> | undefined;
    const got = take(3, ['core'], {
      read: (at) => {
        // Before this run's judgement, the other run has already replaced the stale lock with its own: this run moves
        // the other's fresh lock aside, sees it is not the file it judged, and links it back.
        if (at === path && other === undefined) {
          const judged = existsSync(at) ? { text: readFileSync(at, 'utf8'), writtenAt: wall } : undefined;
          other = take(4);
          return judged;
        }
        return existsSync(at) ? { text: readFileSync(at, 'utf8'), writtenAt: wall } : undefined;
      },
    });
    expect(other !== undefined && 'lock' in other).toBe(true);
    expect(got).toEqual({ refusal: expect.stringContaining('(pid 4, group core') });
    expect(onDisk()?.pid).toBe(4);
    expect(readdirSync(join(dir, 'reports', 'mutation'))).toEqual(['.lock']);
  });

  it('a lock that comes and goes three times (created by another run, gone before it is read, each time): refused', () => {
    let links = 0;
    const got = take(3, ['core'], {
      link: (from, to) => {
        links++;
        linkSync(from, to);
        // Another run removes it at once: this run's create fails as if it had been there, its read finds nothing.
        rmSync(to);
        throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      },
    });
    expect(got).toEqual({ refusal: expect.stringContaining('came and went three times') });
    expect(links).toBe(3);
    expect(readdirSync(join(dir, 'reports', 'mutation'))).toEqual([]);
  });

  it('a lock removed under a run: lost at the next beat, naming no holder', () => {
    const got = take(1);
    if (!('lock' in got)) throw new Error(got.refusal);
    rmSync(path);
    got.lock.update('core');
    expect(got.lock.lost()).toMatch(/lost .*\.lock: it is gone or names no run$/);
    expect(existsSync(path)).toBe(false);
  });

  it('a heartbeat that cannot be written warns and is tried again; a lock directory that cannot be written is a refusal (exit 2), not an errno', () => {
    const got = take(1);
    if (!('lock' in got)) throw new Error(got.refusal);
    const reports = join(dir, 'reports', 'mutation');
    chmodSync(reports, 0o555);
    try {
      wall += HEARTBEAT_MS;
      beats[0]();
      expect(warned).toEqual([expect.stringMatching(/^npm run mutate: the heartbeat of .*\.lock was not written \(EACCES.*\); trying again in 10 s$/)]);
      expect(got.lock.lost()).toBeUndefined();
    } finally {
      chmodSync(reports, 0o755);
    }
    beats[0]();
    expect(onDisk()?.heartbeatAt).toBe(wall);
    got.lock.release();
    chmodSync(reports, 0o555);
    try {
      expect(take(2)).toEqual({ refusal: expect.stringMatching(/^npm run mutate: cannot write the mutation lock at .*\.lock \(EACCES\)/) });
    } finally {
      chmodSync(reports, 0o755);
    }
  });

  it('no temp file is left beside the lock', () => {
    const got = take(1);
    if (!('lock' in got)) throw new Error(got.refusal);
    beats[0]();
    got.lock.update('core');
    got.lock.release();
    expect(readdirSync(join(dir, 'reports', 'mutation'))).toEqual([]);
  });
});

describe('acquireLock — two real processes starting together (A193 review)', () => {
  const ROOT = fileURLToPath(new URL('../..', import.meta.url));
  const TRIALS = 20;

  it('of two runs asking in the same millisecond, exactly one holds the lock, on a free lock and on a stale one, every trial', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mutate-lock-race-'));
    try {
      // Odd trials start on a dead run's stale lock: a take-over race.
      for (let i = 1; i < TRIALS; i += 2) writeFileSync(join(dir, `lock-${i}`), JSON.stringify(holder({ token: `dead-${i}`, heartbeatAt: Date.now() - 10 * STALE_MS })));
      // Both processes past node's and tsx's start before the first trial.
      const first = Date.now() + 4_000;
      const race = () => promisify(execFile)(process.execPath, ['--import', 'tsx', 'tests/helpers/lock-racer.ts', dir, String(first), String(TRIALS), '150', '60'], { cwd: ROOT });
      const [a, b] = await Promise.all([race(), race()]);
      const ra = JSON.parse(a.stdout) as string[];
      const rb = JSON.parse(b.stdout) as string[];
      const holders = ra.map((r, i) => [r, rb[i]].filter((x) => x === 'held').length);
      expect(holders).toEqual(Array.from({ length: TRIALS }, () => 1));
      expect(readdirSync(dir).filter((f) => f.endsWith('.tmp') || f.endsWith('.stale'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('releaseOnExit — the lock goes with the process', () => {
  const fake = () => {
    const emitter = new EventEmitter();
    const exits: number[] = [];
    const calls: string[] = [];
    const source: ExitSource = {
      on: (event, listener) => emitter.on(event, listener),
      off: (event, listener) => emitter.off(event, listener),
      listenerCount: (event) => emitter.listenerCount(event),
      exit: (code) => {
        exits.push(code);
      },
    };
    const lock = releaseOnExit({ update: (g) => calls.push(`update ${g}`), lost: () => 'taken', release: () => calls.push('release') }, source);
    return { emitter, exits, calls, lock };
  };

  it('the process exiting releases it', () => {
    const { emitter, calls } = fake();
    emitter.emit('exit');
    expect(calls).toEqual(['release']);
  });

  it('a signal no one else hears (between groups): released, and the process exits as the signal would', () => {
    const int = fake();
    int.emitter.emit('SIGINT', 'SIGINT');
    expect(int.calls).toEqual(['release']);
    expect(int.exits).toEqual([130]);
    const term = fake();
    term.emitter.emit('SIGTERM', 'SIGTERM');
    expect(term.exits).toEqual([143]);
  });

  it('a signal a running group hears (spawnBounded listens): left to the run, which ends through main', () => {
    const { emitter, calls, exits } = fake();
    emitter.on('SIGINT', () => {});
    emitter.emit('SIGINT', 'SIGINT');
    expect(calls).toEqual([]);
    expect(exits).toEqual([]);
  });

  it('update and lost pass through; release drops the listeners', () => {
    const { emitter, calls, lock } = fake();
    expect(lock.lost()).toBe('taken');
    lock.update('lab');
    lock.release();
    expect(calls).toEqual(['update lab', 'release']);
    expect(['exit', 'SIGINT', 'SIGTERM'].map((e) => emitter.listenerCount(e))).toEqual([0, 0, 0]);
  });
});
