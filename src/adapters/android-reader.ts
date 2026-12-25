import type { ChildProcess } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { MAX_WAIT_MS, QUIET_MS, READER_PROCESS, ReaderFailure, ReaderSession, spawnReader, type ReaderChild } from './android-reader-protocol.js';
import { READER_JAR_BASE64, READER_JAR_SHA256 } from './android-reader-jar.js';
import { exec as defaultExec, type ExecFn } from './exec.js';

/** `AVERI_ANDROID_READER=off`: no reader, every tree read is a `uiautomator dump` (SETUP.md, troubleshooting). */
export const androidReaderDisabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.AVERI_ANDROID_READER === 'off';

/**
 * How long the reader keeps UiAutomation without a read. Longer than the 500 ms between two reads of a poll, so a poll
 * keeps one connection; short, since only one process may hold UiAutomation, and a `uiautomator dump`, Maestro or Appium
 * started after averi's answer takes most of a second before it asks for it.
 */
export const IDLE_MS = 1_000;
/**
 * How long after averi's last action a read's quiet second may start, so that its snapshot is never sooner after the
 * action than a dump's would be. A dump asked for as the action ends starts, waits its second, snapshots and ends; what
 * is recorded is the whole, at most 1 987 ms after a tap (docs/truth/live-records/android-reader), not where in it the
 * snapshot falls. So this is all of it but the second: no recorded dump snapshot later. The app's own events add nothing.
 */
export const AFTER_ACTION_MS = 1_000;
/** After another process was found holding UiAutomation: long enough for another averi's reader to have let go of it. */
export const BUSY_WAIT_MS = IDLE_MS + 200;
/** After this many failures in a row the reader is off; any answer resets the count. */
export const MAX_FAILURES_IN_A_ROW = 2;
/** The oldest API level the reader was built for and measured on; an older device is read by the dump alone. */
const MIN_SDK = 33;
/**
 * Reads of one device a reader may leave without an answer in a process, whatever it answers between them: each costs its
 * whole bound. Counted per device beside its adapters, as a device selected again gets a new one.
 */
export const MAX_HANGS = 2;
const hangs = new Map<string, number>();
/**
 * How long after a reader was found gone between two reads (the adb server or the emulator restarted) the next may
 * start: doubled each time up to the longest, and from the shortest again once one has lived that long.
 */
const RESTART_MS = 1_000;
const RESTART_MAX_MS = 60_000;
/** The least time worth giving a dump that a bounded read falls back to: one takes about 2 s. */
const LEAST_DUMP_MS = 2_000;
/** How often a read that waits for an action under way looks whether it has ended. */
const ACTION_LOOK_MS = 100;
/** What a bounded read keeps of its time for the walk and the way back. */
const BOUNDED_WALK_MS = 500;

const PROBE_TIMEOUT_MS = 5_000;
const PUSH_TIMEOUT_MS = 20_000;
/** How long a reader that failed has to end by itself, and then its process on the device to be killed. */
const END_MS = 1_000;
const KILL_TIMEOUT_MS = 2_000;

/** The reader's file on the device, named by its content and checked against it before each start. */
export const READER_PATH = `/data/local/tmp/averi-reader-${READER_JAR_SHA256.slice(0, 16)}.jar`;
/** Three lines: the API level, `1` once Android is up, and whether the file is there. */
const PROBE = `getprop ro.build.version.sdk; echo "$(getprop sys.boot_completed)"; [ "$(sha256sum ${READER_PATH} 2>/dev/null | cut -d ' ' -f 1)" = ${READER_JAR_SHA256} ] && echo there || echo absent`;
/** The jar from stdin, under its name only once it is whole; read-only, as Android 14 loads no dex file its process could write. */
const PUSH =
  `t=${READER_PATH}.$$; base64 -d > $t && [ "$(sha256sum $t | cut -d ' ' -f 1)" = ${READER_JAR_SHA256} ] && ` +
  `chmod 444 $t && mv -f $t ${READER_PATH} || { rm -f $t; exit 1; }`;

/** What `uiautomator dump` prints for a screen with no window yet, and for one that never went quiet (AOSP's DumpCommand). */
const NULL_ROOT_SAID = 'ERROR: null root node returned by UiTestAutomationBridge.';
const NOT_IDLE_SAID = 'ERROR: could not get idle state.';

/**
 * Published around each read the reader serves: `start` when it is asked, `end` with the same object and `ok` set when
 * it answered. Such a read is no process, so scripts/perf/instrument.ts counts it by these.
 */
export const ANDROID_READER_CALL_START = channel('averi:android-reader:start');
export const ANDROID_READER_CALL_END = channel('averi:android-reader:end');
export interface AndroidReaderCall {
  ok?: boolean;
}

/** The dump a read falls back to: its output, as `uiautomator dump /dev/tty` printed it; within its own bound, or `withinMs`. */
export type Dump = (withinMs?: number) => Promise<string>;

/** A read's answer: what a dump would have printed, and whether the reader said it, its snapshot the end of the read. */
export interface TreeAnswer {
  said: string;
  byReader: boolean;
}

export interface TreeOptions {
  /** Read by the dump, the reader having let UiAutomation go first. */
  byDump?: boolean;
  /** All the time the caller has, reader and dump together; a read that would take longer rejects. */
  withinMs?: number;
}

/** Every live child, for the one `process.once('exit')` backstop all readers share. */
const liveChildren = new Set<ReaderChild>();
let exitHookInstalled = false;

/** The backstop: kill every reader's child dispose did not reach. Exported for its test. */
export function killAndroidReadersOnExit(): void {
  for (const child of liveChildren) child.kill('SIGKILL');
  liveChildren.clear();
}

/** The server stays free to exit while a reader waits: neither the child nor its pipes hold the process. */
function unref(child: ReaderChild): void {
  const c = child as Partial<ChildProcess>;
  c.unref?.();
  for (const s of [c.stdin, c.stdout, c.stderr]) (s as unknown as { unref?: () => void } | null | undefined)?.unref?.();
}

/**
 * One device's tree reads through a process on it that holds UiAutomation (ADR 0050), in the place of a
 * `uiautomator dump` each. Its whole contract is that a read is never worse than the dump's:
 *
 * - The same meaning. A read answers once the screen raised no accessibility event for QUIET_MS, counted from the later
 *   of the last event and AFTER_ACTION_MS past the END of averi's last action (`acting`), and waits MAX_WAIT_MS at most.
 *   What it cannot read it says in the dump's own words, so the adapter has one path for both.
 * - The dump behind it. Until the reader is up (it starts at the first read, in the background, and delays none), when it
 *   dies, fails or gives no answer, and when another process holds UiAutomation, that same read is a dump. A dump cannot
 *   run while a reader holds UiAutomation, so the reader is ended first.
 * - One found gone before it was asked is no failure: the read is a dump and another is started, not sooner than
 *   RESTART_MS after, then twice that, and so on.
 * - One read at a time: a second one waits for the first, whichever way it goes.
 * - Off after MAX_FAILURES_IN_A_ROW, or MAX_HANGS reads without an answer in the process, said once on stderr. No
 *   failure: a holder that may let go, a device that does not answer (the dump says so) or is still booting, an API level
 *   below MIN_SDK (the dump alone, silently).
 *
 * The longest read, a reader that hangs right after an action and a dump that times out: 1 s, 15 s, 3 s to end it, 15 s,
 * and up to MAX_WAIT_MS before it for an action another call keeps running; MAX_HANGS times a device in a process at most.
 */
export class AndroidReader {
  private readonly serial: string;
  private readonly exec: ExecFn;
  private readonly spawn: () => ReaderChild;
  private readonly log: (line: string) => void;
  private session: ReaderSession | undefined;
  private starting: Promise<void> | undefined;
  private startedAt = 0;
  private restartMs = RESTART_MS;
  private startsFrom = -Infinity;
  /** A reader being ended for a read that had no time to wait for it. */
  private ending: Promise<void> | undefined;
  private off = false;
  private failures = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private actionsUnderWay = 0;
  private lastActionEnd: number | undefined;

  constructor(opts: { serial: string; exec?: ExecFn; spawn?: () => ReaderChild; log?: (line: string) => void }) {
    this.serial = opts.serial;
    this.exec = opts.exec ?? defaultExec;
    this.spawn = opts.spawn ?? (() => spawnReader(this.serial, READER_PATH, IDLE_MS));
    this.log = opts.log ?? ((line) => void process.stderr.write(`${line}\n`));
  }

  /** What `uiautomator dump` would print for the screen now: the XML, or its words for a screen it cannot read. */
  tree(dump: Dump, opts: TreeOptions = {}): Promise<TreeAnswer> {
    const until = opts.withinMs === undefined ? undefined : monotonicNow() + opts.withinMs;
    const read = this.queue.then(() => this.read(dump, opts.byDump === true, until));
    this.queue = read.catch(() => undefined);
    return read;
  }

  /** An input or a change of the device under way: reads count their quiet from its end, however it ends. */
  async acting<T>(run: () => Promise<T>): Promise<T> {
    this.actionsUnderWay++;
    try {
      return await run();
    } finally {
      this.actionsUnderWay--;
      this.lastActionEnd = monotonicNow();
    }
  }

  /** The reader ended and none started again. */
  async dispose(): Promise<void> {
    this.off = true;
    await this.end();
  }

  private async read(dump: Dump, byDump: boolean, until: number | undefined): Promise<TreeAnswer> {
    const dumped = async (): Promise<TreeAnswer> => ({ said: await dump(until === undefined ? undefined : Math.max(1, Math.round(until - monotonicNow()))), byReader: false });
    await this.ending;
    if (this.off || androidReaderDisabled() || this.hung() >= MAX_HANGS) {
      await this.end();
      return dumped();
    }
    if (this.session?.isGone === true) this.lost();
    const { session } = this;
    if (session === undefined) {
      if (monotonicNow() >= this.startsFrom) this.starting ??= this.start().finally(() => (this.starting = undefined));
      return dumped();
    }
    try {
      if (byDump) await session.release();
      else return { said: await this.ask(session, until), byReader: true };
    } catch (e) {
      const { kind, message } = e instanceof ReaderFailure ? e : { kind: 'failed', message: String(e) };
      if (kind !== 'busy') this.failed(kind, message);
      const ended = this.end();
      if (until !== undefined && until - monotonicNow() < LEAST_DUMP_MS) {
        this.ending = ended;
        throw e;
      }
      await ended;
      if (kind === 'busy') await sleep(BUSY_WAIT_MS);
    }
    return dumped();
  }

  private hung(): number {
    return hangs.get(this.serial) ?? 0;
  }

  /** The reader was gone before it was asked anything: the next starts after a pause, longer each time it happens soon. */
  private lost(): void {
    this.session = undefined;
    const now = monotonicNow();
    this.restartMs = now - this.startedAt >= RESTART_MAX_MS ? RESTART_MS : this.restartMs;
    this.startsFrom = now + this.restartMs;
    this.restartMs = Math.min(RESTART_MAX_MS, this.restartMs * 2);
  }

  private async ask(session: ReaderSession, until: number | undefined): Promise<string> {
    const call: AndroidReaderCall = { ok: false };
    ANDROID_READER_CALL_START.publish(call);
    try {
      const quietSince = await this.pastAction(until);
      const boundMs = until === undefined ? undefined : Math.max(1, Math.round(until - monotonicNow()));
      const waitMs = boundMs === undefined ? MAX_WAIT_MS : Math.max(0, boundMs - BOUNDED_WALK_MS);
      const { xml } = await session.read(QUIET_MS, quietSince, waitMs, boundMs);
      call.ok = true;
      this.failures = 0;
      return xml;
    } catch (e) {
      const said = !(e instanceof ReaderFailure) ? undefined : e.kind === 'null-root' ? NULL_ROOT_SAID : e.kind === 'not-quiet' ? NOT_IDLE_SAID : undefined;
      if (said === undefined) throw e;
      call.ok = true;
      this.failures = 0;
      return said;
    } finally {
      ANDROID_READER_CALL_END.publish(call);
    }
  }

  /**
   * Waits until AFTER_ACTION_MS past the END of the last action, one under way or begun meanwhile included; answers how
   * long ago that was, -1 with no action so far. An action another call keeps running is waited for MAX_WAIT_MS at most (an
   * install takes minutes), as a screen that never goes quiet, and never into the time `until` leaves for the read.
   */
  private async pastAction(until: number | undefined): Promise<number> {
    const giveUp = Math.min(monotonicNow() + MAX_WAIT_MS, until === undefined ? Infinity : until - QUIET_MS - BOUNDED_WALK_MS);
    while (this.actionsUnderWay > 0 || this.lastActionEnd !== undefined) {
      const now = monotonicNow();
      const past = this.actionsUnderWay > 0 ? undefined : now - this.lastActionEnd! - AFTER_ACTION_MS;
      if (past !== undefined && past >= 0) return past;
      if (now >= giveUp) return 0;
      await sleep(Math.min(past === undefined ? ACTION_LOOK_MS : -past, giveUp - now));
    }
    return -1;
  }

  /** The file on the device, the process started, its hello heard. It takes UiAutomation at its first read, not here. */
  private async start(): Promise<void> {
    let probed: string;
    try {
      probed = (await this.adb(PROBE, PROBE_TIMEOUT_MS)).stdout.toString('utf8');
    } catch {
      return; // The device does not answer: the dump says so, and the next read asks again.
    }
    const [level, booted, file] = probed.split('\n').map((line) => line.trim());
    const sdk = Number.parseInt(level ?? '', 10);
    if (Number.isNaN(sdk)) return;
    if (sdk < MIN_SDK) {
      this.off = true;
      return;
    }
    if (booted !== '1') return; // Nothing it needs may be up yet: no failure, and the next read asks again.
    try {
      if (file !== 'there') await this.adb(PUSH, PUSH_TIMEOUT_MS, READER_JAR_BASE64);
      if (this.off) return;
      const session = await ReaderSession.over(this.child());
      this.session = session;
      this.startedAt = monotonicNow();
      if (this.off) await this.end();
    } catch (e) {
      if (!this.off) this.failed('start', e instanceof Error ? e.message : String(e));
    }
  }

  private child(): ReaderChild {
    const child = this.spawn();
    liveChildren.add(child);
    child.on('close', () => void liveChildren.delete(child));
    if (!exitHookInstalled) {
      exitHookInstalled = true;
      process.once('exit', killAndroidReadersOnExit);
    }
    unref(child);
    return child;
  }

  /** The reader gone from the device, and UiAutomation with it. */
  private async end(): Promise<void> {
    const { session } = this;
    if (session === undefined) return;
    this.session = undefined;
    if ((await session.close(END_MS)) === 'ended') return;
    const pid = session.devicePid;
    await this.adb(`grep -q ${READER_PROCESS} /proc/${pid}/cmdline && kill -9 ${pid}`, KILL_TIMEOUT_MS).catch(() => undefined);
  }

  private failed(kind: string, why: string): void {
    this.failures++;
    if (kind === 'no-answer') hangs.set(this.serial, this.hung() + 1);
    const hung = this.hung() >= MAX_HANGS;
    if (this.off || (this.failures < MAX_FAILURES_IN_A_ROW && !hung)) return;
    this.off = true;
    // The hangs count for the device in this process, the failures for this reader alone.
    const how = hung ? `${this.hung()} reads without an answer` : `${this.failures} failures in a row`;
    this.log(`averi: device ${this.serial}: android reader off ${hung ? 'for this process' : 'until the device is selected again'} (${how}, the last: ${why.split('\n')[0]}): \`uiautomator dump\` serves every tree read`);
  }

  private adb(line: string, timeoutMs: number, stdin?: string) {
    return this.exec('adb', ['-s', this.serial, 'shell', line], { timeoutMs, ...(stdin !== undefined && { stdin }) });
  }
}
