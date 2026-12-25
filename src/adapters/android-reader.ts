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
/** After another process was found holding UiAutomation: long enough for another averi's reader to have let go of it. */
const BUSY_WAIT_MS = IDLE_MS + 200;
/** After this many failures in a row the reader is off for the process; any answer resets the count. */
export const MAX_FAILURES_IN_A_ROW = 2;
/** The oldest API level the reader was built for and measured on; an older device is read by the dump alone. */
const MIN_SDK = 33;

const PROBE_TIMEOUT_MS = 5_000;
const PUSH_TIMEOUT_MS = 20_000;
/** How long a reader that failed has to end by itself, and then its process on the device to be killed. */
const END_MS = 1_000;
const KILL_TIMEOUT_MS = 2_000;

/** The reader's file on the device, named by its content: one that is there is the right one. */
export const READER_PATH = `/data/local/tmp/averi-reader-${READER_JAR_SHA256.slice(0, 16)}.jar`;
const PROBE = `getprop ro.build.version.sdk; [ -f ${READER_PATH} ] && echo there || echo absent`;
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

/** The dump a read falls back to: its output, as `uiautomator dump /dev/tty` printed it. */
export type Dump = () => Promise<string>;

export interface TreeOptions {
  /** Read by the dump, the reader having let UiAutomation go first. */
  byDump?: boolean;
  /** The longest wait for a quiet screen: MAX_WAIT_MS unless the caller has less time. */
  waitMs?: number;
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
 *   of the last event and the END of averi's last action (`acting`), and waits MAX_WAIT_MS at most. What it cannot read
 *   it says in the dump's own words, so the adapter has one path for both.
 * - The dump behind it. Until the reader is up (it starts at the first read, in the background, and delays none), when it
 *   dies, fails or gives no answer, and when another process holds UiAutomation, that same read is a dump. A dump cannot
 *   run while a reader holds UiAutomation, so the reader is ended first.
 * - One read at a time: a second one waits for the first, whichever way it goes.
 * - Off for the process after MAX_FAILURES_IN_A_ROW, said once on stderr. No failure: a holder that may let go, a device
 *   that does not answer (the dump says so), an API level below MIN_SDK (the dump alone, silently).
 *
 * The longest read, a reader that hangs and a dump that times out: 15 s, 3 s to end it, 15 s; twice in a process at most.
 */
export class AndroidReader {
  private readonly serial: string;
  private readonly exec: ExecFn;
  private readonly spawn: () => ReaderChild;
  private readonly log: (line: string) => void;
  private session: ReaderSession | undefined;
  private starting: Promise<void> | undefined;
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
  tree(dump: Dump, opts: TreeOptions = {}): Promise<string> {
    const read = this.queue.then(() => this.read(dump, opts));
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

  private async read(dump: Dump, { byDump, waitMs }: TreeOptions): Promise<string> {
    if (this.off || androidReaderDisabled()) {
      await this.end();
      return dump();
    }
    const { session } = this;
    if (session === undefined) {
      this.starting ??= this.start().finally(() => (this.starting = undefined));
      return dump();
    }
    try {
      if (byDump) await session.release();
      else return await this.ask(session, waitMs);
    } catch (e) {
      const { kind, message } = e instanceof ReaderFailure ? e : { kind: 'failed', message: String(e) };
      await this.end();
      if (kind === 'busy') await sleep(BUSY_WAIT_MS);
      else this.failed(message);
    }
    return dump();
  }

  private async ask(session: ReaderSession, waitMs = MAX_WAIT_MS): Promise<string> {
    const call: AndroidReaderCall = { ok: false };
    ANDROID_READER_CALL_START.publish(call);
    try {
      const { xml } = await session.read(QUIET_MS, this.sinceAction(), waitMs);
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

  private sinceAction(): number {
    if (this.actionsUnderWay > 0) return 0;
    return this.lastActionEnd === undefined ? -1 : monotonicNow() - this.lastActionEnd;
  }

  /** The file on the device, the process started, its hello heard. It takes UiAutomation at its first read, not here. */
  private async start(): Promise<void> {
    let probed: string;
    try {
      probed = (await this.adb(PROBE, PROBE_TIMEOUT_MS)).stdout.toString('utf8');
    } catch {
      return; // The device does not answer: the dump says so, and the next read asks again.
    }
    const sdk = Number.parseInt(probed, 10);
    if (Number.isNaN(sdk)) return;
    if (sdk < MIN_SDK) {
      this.off = true;
      return;
    }
    try {
      if (!probed.includes('there')) await this.adb(PUSH, PUSH_TIMEOUT_MS, READER_JAR_BASE64);
      if (this.off) return;
      const session = await ReaderSession.over(this.child());
      this.session = session;
      if (this.off) await this.end();
    } catch (e) {
      if (!this.off) this.failed(e instanceof Error ? e.message : String(e));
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

  private failed(why: string): void {
    this.failures++;
    if (this.failures < MAX_FAILURES_IN_A_ROW || this.off) return;
    this.off = true;
    this.log(`averi: device ${this.serial}: android reader off for this process (${this.failures} failures in a row, the last: ${why.split('\n')[0]}): \`uiautomator dump\` serves every tree read`);
  }

  private adb(line: string, timeoutMs: number, stdin?: string) {
    return this.exec('adb', ['-s', this.serial, 'shell', line], { timeoutMs, ...(stdin !== undefined && { stdin }) });
  }
}
