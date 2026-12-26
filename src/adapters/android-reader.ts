import type { ChildProcess } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { MAX_WAIT_MS, QUIET_MS, READER_PROCESS, ReaderFailure, ReaderSession, spawnReader, type ReaderChild } from './android-reader-protocol.js';
import { READER_JAR_BASE64, READER_JAR_SHA256 } from './android-reader-jar.js';
import { exec as defaultExec, type ExecFn } from './exec.js';

export const androidReaderDisabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.AVERI_ANDROID_READER === 'off';

/**
 * Longer than the 500 ms between two reads of a poll, so a poll keeps one connection; short, since only one process may
 * hold UiAutomation and other tools need it.
 */
export const IDLE_MS = 1_000;
/**
 * With the quiet second after it, a read's snapshot is never sooner after an action than a `uiautomator dump`'s would
 * be.
 */
export const AFTER_ACTION_MS = 1_000;
export const BUSY_WAIT_MS = IDLE_MS + 200;
export const MAX_FAILURES_IN_A_ROW = 2;
const MIN_SDK = 33;
/**
 * Counted per device for the process, not per reader: a device selected again gets a new reader, and each hang costs a
 * read its whole bound.
 */
export const MAX_HANGS = 2;
const hangs = new Map<string, number>();
const RESTART_MS = 1_000;
const RESTART_MAX_MS = 60_000;
/** A dump takes about 2 s. */
const LEAST_DUMP_MS = 2_000;
const ACTION_LOOK_MS = 100;
const BOUNDED_WALK_MS = 500;

const PROBE_TIMEOUT_MS = 5_000;
const PUSH_TIMEOUT_MS = 20_000;
const END_MS = 1_000;
const KILL_TIMEOUT_MS = 2_000;

export const READER_PATH = `/data/local/tmp/averi-reader-${READER_JAR_SHA256.slice(0, 16)}.jar`;
const PROBE = `getprop ro.build.version.sdk; echo "$(getprop sys.boot_completed)"; [ "$(sha256sum ${READER_PATH} 2>/dev/null | cut -d ' ' -f 1)" = ${READER_JAR_SHA256} ] && echo there || echo absent`;
/** Renamed only once whole; read-only, as Android 14 loads no dex file its process could write. */
const PUSH =
  `t=${READER_PATH}.$$; base64 -d > $t && [ "$(sha256sum $t | cut -d ' ' -f 1)" = ${READER_JAR_SHA256} ] && ` +
  `chmod 444 $t && mv -f $t ${READER_PATH} || { rm -f $t; exit 1; }`;

/** The words of AOSP's DumpCommand, so the adapter reads the reader's and a dump's failures alike. */
const NULL_ROOT_SAID = 'ERROR: null root node returned by UiTestAutomationBridge.';
const NOT_IDLE_SAID = 'ERROR: could not get idle state.';

/** A read by the reader spawns no process, so scripts/perf/instrument.ts counts it by these. */
export const ANDROID_READER_CALL_START = channel('averi:android-reader:start');
export const ANDROID_READER_CALL_END = channel('averi:android-reader:end');
export interface AndroidReaderCall {
  ok?: boolean;
}

export type Dump = (withinMs?: number) => Promise<string>;

export interface TreeAnswer {
  said: string;
  byReader: boolean;
}

export interface TreeOptions {
  byDump?: boolean;
  withinMs?: number;
}

const liveChildren = new Set<ReaderChild>();
let exitHookInstalled = false;

export function killAndroidReadersOnExit(): void {
  for (const child of liveChildren) child.kill('SIGKILL');
  liveChildren.clear();
}

function unref(child: ReaderChild): void {
  const c = child as Partial<ChildProcess>;
  c.unref?.();
  for (const s of [c.stdin, c.stdout, c.stderr]) (s as unknown as { unref?: () => void } | null | undefined)?.unref?.();
}

/**
 * One device's tree reads through a process that holds UiAutomation, with `uiautomator dump` behind it (ADR 0050). No
 * dump can run while a reader holds UiAutomation, so the reader is ended or releases it first.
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

  tree(dump: Dump, opts: TreeOptions = {}): Promise<TreeAnswer> {
    const until = opts.withinMs === undefined ? undefined : monotonicNow() + opts.withinMs;
    const read = this.queue.then(() => this.read(dump, opts.byDump === true, until));
    this.queue = read.catch(() => undefined);
    return read;
  }

  async acting<T>(run: () => Promise<T>): Promise<T> {
    this.actionsUnderWay++;
    try {
      return await run();
    } finally {
      this.actionsUnderWay--;
      this.lastActionEnd = monotonicNow();
    }
  }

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
   * How long ago the quiet may start counting: AFTER_ACTION_MS past the end of the last action, -1 with no action so
   * far, 0 when it gave up waiting for one.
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
    if (booted !== '1') return; // Still booting is no failure: the next read asks again.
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
    const how = hung ? `${this.hung()} reads without an answer` : `${this.failures} failures in a row`;
    this.log(`averi: device ${this.serial}: android reader off ${hung ? 'for this process' : 'until the device is selected again'} (${how}, the last: ${why.split('\n')[0]}): \`uiautomator dump\` serves every tree read`);
  }

  private adb(line: string, timeoutMs: number, stdin?: string) {
    return this.exec('adb', ['-s', this.serial, 'shell', line], { timeoutMs, ...(stdin !== undefined && { stdin }) });
  }
}
