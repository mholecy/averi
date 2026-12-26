import { constants } from 'node:os';
import { basename } from 'node:path';
import { nodeFs, type BatchFs } from './io.js';
import type { Ended, KillResult, ProcessSeam, Started } from './proc.js';
import type { Exec } from '../lab-device.js';
import { exitText, messageOf } from './words.js';

/** As perl's alarm: 128 + SIGALRM. */
export const TIMED_OUT = 142;
export const NOT_STARTED = 127;
export const GRACE_MS = 2000;
export const CLOSE_GRACE_MS = 1000;
/** A day: setTimeout's delay overflows past 2^31 - 1 ms (24.8 days) and fires at once. */
export const MAX_SECS = 86_400;
/** Under load the system may refuse a group kill with EPERM. */
export const EPERM_RETRY_MS = 50;
export const GIT_SECS = 30;

export const KEEPS_GROUP: Readonly<Record<string, { keep: boolean; why: string }>> = {
  idb: {
    keep: true,
    why: 'kept on the safe side: fb-idb 1.1.7 spawns its local idb_companion in a group of its own (preexec_fn=os.setpgrp), so the companion leaves the call\'s group, and a group is kept only while it still exists once its leader ended (batch-13)',
  },
  adb: { keep: false, why: 'the adb server it starts calls setsid(), so it leaves the call\'s group and outlives the SIGKILL' },
  xcrun: { keep: false, why: 'simctl hands the simulator to launchd: nothing of the device is in the call\'s group' },
};

export const keepsGroup = (cmd: string): boolean => KEEPS_GROUP[basename(cmd)]?.keep === true;

export function boundFor(cmd: string, args: readonly string[], installSecs = 600): number | undefined {
  switch (basename(cmd)) {
    case 'xcrun':
      if (args[0] !== 'simctl') return 120;
      if (args[1] === 'boot' || args[1] === 'bootstatus') return 300;
      return args[1] === 'install' ? installSecs : 120;
    case 'idb':
      return 60;
    case 'adb':
      return args.includes('install') || args.includes('uninstall') ? installSecs : 120;
    case 'git':
      return GIT_SECS;
  }
  return undefined;
}

export function codeOf(ended: Ended, timedOut: boolean): number {
  if (timedOut) return TIMED_OUT;
  if (ended.error !== undefined) return NOT_STARTED;
  if (ended.code !== null) return ended.code;
  return ended.signal === null ? 1 : 128 + constants.signals[ended.signal];
}

export interface Call {
  secs?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Its stdout and stderr are appended to this file; `out` and `err` are then empty. */
  log?: string;
  /** Its group outlives its leader: for a daemon it starts on purpose. */
  keepGroup?: boolean;
  owner?: string;
}

export interface CallResult {
  code: number;
  timedOut: boolean;
  signal: NodeJS.Signals | null;
  out: string;
  err: string;
}

export type Run = (cmd: string, args: readonly string[], call?: Call) => Promise<CallResult>;

/** The error carries the call's stderr, as execFile's does: scripts/truth/lab-device.ts reads it there. */
export const execOf =
  (run: Run): Exec =>
  async (file, args) => {
    const r = await run(file, args);
    if (r.code !== 0) throw Object.assign(new Error(`${file} ${args.join(' ')}: ${exitText(r)}`), { stderr: r.err });
    return { stdout: r.out };
  };

async function untilOr(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([p, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

function whyOf(e: unknown): string {
  try {
    return (e as NodeJS.ErrnoException).code ?? messageOf(e);
  } catch {
    return 'an error that cannot be read';
  }
}

export interface Undelivered {
  pid: number;
  signal: NodeJS.Signals;
  why: string;
  owner?: string;
}

export const undeliveredText = (u: Undelivered): string => `${u.signal} to group ${u.pid}: ${u.why}`;

export interface Stopped {
  stopped: number;
  notSent: Undelivered[];
}

const STOPPING = 'the run is being stopped';

export interface Scope {
  run: Run;
  stop(): Promise<Stopped>;
}

class Tracked {
  readonly groups = new Map<number, Promise<Ended>>();
  refused: string | undefined;
  constructor(readonly owner?: string) {}
}

export class Calls {
  private readonly running = new Tracked();
  private readonly notDelivered: Undelivered[] = [];
  private readonly kept = new Tracked();
  private readonly keptOwners = new Map<number, string | undefined>();
  private readonly fs: BatchFs;
  private readonly graceMs: number;
  private readonly closeGraceMs: number;
  private readonly installSecs: number | undefined;
  private readonly onUndelivered: (u: Undelivered) => void;

  constructor(
    private readonly seam: ProcessSeam,
    {
      graceMs = GRACE_MS,
      closeGraceMs = CLOSE_GRACE_MS,
      installSecs,
      onUndelivered = () => {},
      fs = nodeFs,
    }: { graceMs?: number; closeGraceMs?: number; installSecs?: number; onUndelivered?: (u: Undelivered) => void; fs?: BatchFs } = {},
  ) {
    this.fs = fs;
    this.graceMs = graceMs;
    this.closeGraceMs = closeGraceMs;
    this.installSecs = installSecs;
    this.onUndelivered = onUndelivered;
  }

  readonly bounded: Run = (cmd, args, call = {}) => this.call(cmd, args, call, this.running);

  /** stopAll leaves these running, and they may start while it stops: a restore must finish. */
  readonly detached: Run = (cmd, args, call = {}) => this.call(cmd, args, call, undefined);

  scope(owner?: string): Scope {
    const mine = new Tracked(owner);
    return {
      run: (cmd, args, call = {}) => this.call(cmd, args, call, mine),
      stop: () => this.endAll(mine, 'its restore or judge was stopped at its bound'),
    };
  }

  stopAll(): Promise<Stopped> {
    return this.endAll(this.running, STOPPING);
  }

  async stopKept(owner?: string): Promise<Stopped> {
    const mine = new Tracked();
    for (const [pid, exited] of this.kept.groups) {
      if (owner !== undefined && this.keptOwners.get(pid) !== owner) continue;
      mine.groups.set(pid, exited);
      this.kept.groups.delete(pid);
    }
    return this.endAll(mine, STOPPING);
  }

  unproven(): Undelivered[] {
    return [...this.notDelivered];
  }

  private async endAll(tracked: Tracked, why: string): Promise<Stopped> {
    tracked.refused = why;
    const ending = [...tracked.groups].filter(([pid]) => this.tryKill(pid, 0) !== 'gone');
    const notSent = (await Promise.all(ending.map(([pid, exited]) => this.endGroup(pid, exited, tracked.owner)))).flat();
    return { stopped: ending.length, notSent };
  }

  /** SIGKILL even once the leader has ended: a grandchild may trap TERM. */
  private async endGroup(pid: number, exited: Promise<Ended>, owner: string | undefined): Promise<Undelivered[]> {
    const term = await this.signal(pid, 'SIGTERM', owner);
    if (term === 'gone') return [];
    await untilOr(exited, this.graceMs);
    const kill = await this.signal(pid, 'SIGKILL', owner);
    return [term, kill].filter((r): r is Undelivered => typeof r === 'object');
  }

  private async signal(pid: number, signal: NodeJS.Signals, owner: string | undefined): Promise<'sent' | 'gone' | Undelivered> {
    let r = this.tryKill(pid, signal);
    if (typeof r === 'object' && r.notSent === 'EPERM') {
      await untilOr(new Promise(() => {}), EPERM_RETRY_MS);
      r = this.tryKill(pid, signal);
    }
    if (typeof r !== 'object') return r;
    const u: Undelivered = { pid, signal, why: r.notSent, ...(owner === undefined ? {} : { owner }) };
    this.notDelivered.push(u);
    this.onUndelivered(u);
    return u;
  }

  /** A gone group's id may be another group's later: it must never be signalled. */
  private dropGoneKept(): void {
    for (const pid of this.kept.groups.keys()) {
      if (this.tryKill(pid, 0) !== 'gone') continue;
      this.kept.groups.delete(pid);
    }
  }

  private tryKill(pid: number, signal: NodeJS.Signals | 0): KillResult {
    try {
      return this.seam.killGroup(pid, signal);
    } catch (e) {
      return { notSent: whyOf(e) };
    }
  }

  private async call(cmd: string, args: readonly string[], { secs, cwd, env, log, keepGroup = keepsGroup(cmd), owner }: Call, tracked: Tracked | undefined): Promise<CallResult> {
    const bound = secs ?? boundFor(cmd, args, this.installSecs);
    if (bound === undefined || !(bound > 0)) throw new Error(`${cmd}: no bound — give its secs (only xcrun, idb and adb have one of their own)`);
    if (bound > MAX_SECS) throw new Error(`${cmd}: a bound of ${bound} s is above ${MAX_SECS} s, the longest taken`);
    if (tracked?.refused !== undefined) throw new Error(`${cmd} not started: ${tracked.refused}`);
    this.dropGoneKept();
    let started: Started;
    try {
      started = log === undefined ? this.seam.start(cmd, args, { cwd, env }) : this.fs.withAppend(log, (logFd) => this.seam.start(cmd, args, { cwd, env, logFd }));
    } catch (e) {
      return { code: NOT_STARTED, timedOut: false, signal: null, out: '', err: messageOf(e) };
    }
    const { pid, exited } = started;
    const resultOf = (end: Ended, timedOut: boolean): CallResult => ({ code: codeOf(end, timedOut), timedOut, signal: end.signal, out: started.out(), err: end.error ?? started.err() });
    if (pid === undefined) return resultOf(await exited, false);
    let timedOut = false;
    let ending: Promise<unknown> = Promise.resolve();
    const timer = setTimeout(() => {
      timedOut = true;
      ending = this.endGroup(pid, exited, tracked?.owner);
    }, bound * 1000);
    tracked?.groups.set(pid, exited);
    let end: Ended;
    try {
      // The leader's end, not its pipes': no 142 for a call that ended in time.
      end = await exited;
      clearTimeout(timer);
      // Past its bound, the result waits for the SIGKILL to have been sent: the grandchildren are gone with it.
      await ending;
    } finally {
      tracked?.groups.delete(pid);
    }
    if (!keepGroup) await this.signal(pid, 'SIGKILL', tracked?.owner);
    else if (this.tryKill(pid, 0) !== 'gone') {
      this.kept.groups.set(pid, exited);
      // Set even when undefined, to overwrite what an earlier group of this id left.
      this.keptOwners.set(pid, owner);
    }
    await untilOr(started.closed, this.closeGraceMs);
    started.release();
    return resultOf(end, timedOut);
  }
}
