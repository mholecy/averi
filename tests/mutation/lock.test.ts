import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  acquireLock, HEARTBEAT_MS, holderText, lockRoot, lockState, parseHolder, refusalText, releaseOnExit, STALE_MS,
  type ExitSource, type LockDeps, type LockHolder,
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

describe('lockState — free, held, or stale', () => {
  const now = 1_100_000;

  it('no file: free', () => {
    expect(lockState(undefined, now)).toEqual({ kind: 'free' });
  });

  it('a heartbeat up to STALE_MS old, or ahead: held', () => {
    expect(STALE_MS).toBe(60_000);
    for (const at of [now, now - STALE_MS, now + STALE_MS]) {
      expect(lockState(JSON.stringify(holder({ heartbeatAt: at })), now)).toEqual({ kind: 'held', holder: holder({ heartbeatAt: at }) });
    }
  });

  it('a heartbeat older than STALE_MS: stale, saying how old', () => {
    const old = holder({ heartbeatAt: now - STALE_MS - 1_000 });
    expect(lockState(JSON.stringify(old), now)).toEqual({ kind: 'stale', why: 'its heartbeat is 61 s old (stale past 60 s)', holder: old });
  });

  it('a heartbeat ahead by more than STALE_MS (the wall clock set back since): stale', () => {
    const ahead = holder({ heartbeatAt: now + 3_600_000 });
    expect(lockState(JSON.stringify(ahead), now)).toEqual({ kind: 'stale', why: 'its heartbeat is 3600 s ahead of this host\'s clock (stale past 60 s)', holder: ahead });
  });

  it('a file that is no holder: stale, with no holder to name', () => {
    expect(lockState('{"pid":', now)).toEqual({ kind: 'stale', why: 'it is not a lock this script wrote' });
  });

  it('a custom stale bound', () => {
    expect(lockState(JSON.stringify(holder({ heartbeatAt: now - 5_000 })), now, 4_000).kind).toBe('stale');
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
  const deps = (pid: number): LockDeps => ({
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
  });
  const onDisk = (): LockHolder | undefined => (existsSync(path) ? parseHolder(readFileSync(path, 'utf8')) : undefined);
  const take = (pid: number, groups = ['core']) => acquireLock(path, { checkout: `/w${pid}`, groups }, deps(pid));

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
    beats[0]();
    beats[0]();
    expect(warned.slice(1)).toEqual([expect.stringContaining('no longer names this run (pid 1): another run took it over')]);
    expect(onDisk()?.pid).toBe(2);
    first.lock.release();
    expect(onDisk()?.pid).toBe(2);
    second.lock.release();
    expect(existsSync(path)).toBe(false);
  });

  it('a file that is no lock (torn): taken over, saying so', () => {
    take(9);
    writeFileSync(path, '{"pid": 4');
    const got = take(3);
    expect('lock' in got).toBe(true);
    expect(warned).toEqual([expect.stringContaining('it is not a lock this script wrote')]);
    expect(onDisk()?.pid).toBe(3);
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
    const lock = releaseOnExit({ update: (g) => calls.push(`update ${g}`), release: () => calls.push('release') }, source);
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

  it('update passes through; release drops the listeners', () => {
    const { emitter, calls, lock } = fake();
    lock.update('lab');
    lock.release();
    expect(calls).toEqual(['update lab', 'release']);
    expect(['exit', 'SIGINT', 'SIGTERM'].map((e) => emitter.listenerCount(e))).toEqual([0, 0, 0]);
  });
});
