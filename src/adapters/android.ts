import { exec as defaultExec, ExecError, execOptions, hostPathsOut, type ExecFn } from './exec.js';
import { adbShellArgv, shellCommandLine } from './adb-shell.js';
import { CONTROL_CHAR_RE, controlCharRemedy, inputTextControlFate } from './input-text.js';
import { NOT_PRINTABLE_ASCII, refusalOf, type Typeable } from './typeable.js';
import { causeOf, runStart, startSaid, type StartRefused } from './android-start.js';
import { BUSY_WAIT_MS, type AndroidReader, type TreeAnswer, type TreeOptions } from './android-reader.js';
import { chooserAlsoInFront, chooserInFocus, chooserSheet } from './android-chooser.js';
import { PressMemory } from './press-memory.js';
import { parseUiautomatorXml } from './android-tree-dialect.js';
import { CHOOSER_FOCUS_COMMAND, DISPLAYS_ARGV, FOCUSED_WINDOW_COMMAND, INPUT_SHOWN_COMMAND, TOUCHABLE_COMMAND, parseFocusedWindow, parseImeInsets, parseInputShown, panelsBeyond, mayBeBackGesture, parseNavigationBand, parseSideGestureInsets, parseStatusBand, regionNotice, touchableRead, type TouchableRead } from './android-wm.js';
import { encodePng } from './png-encode.js';
import { screencapRaw, screenshotPng, type ScreenshotSource } from './screenshot-bytes.js';
import { ViewportMemo } from './viewport-memo.js';
import { sleep } from '../util/sleep.js';
import { monotonicNow } from '../util/clock.js';
import { formatSeconds } from '../util/duration.js';
import { SWIPE_DEFAULT_MS, type DeviceAdapter, type DeviceScreen, type DrawnOverStrip, type FocusedWindow, type Key, type KeyboardOracle, type KeyboardPanels, type KeyboardWitness, type AppHolder, type LastPress, type LaunchIntent, type LaunchOptions, type Point, type Rect, type ChooserSheet, type LinkChooser, type ScreenCapture, type SideGestureInsets, type SoftKeyboard, type Stroke, type UiNode } from './types.js';

const KEYCODES: Record<Key, string> = { back: '4', home: '3', enter: '66' };

/**
 * `asks` marks a call that only reads the device. `typed` is `never`, so typed text cannot be passed where its mask
 * would be dropped.
 */
interface AdbCallOptions {
  timeoutMs?: number;
  typed?: never;
  asks?: true;
}

/** `typed`: the indexes in the DEVICE argv that are typed text (exec.ts#ExecOptions). */
interface ShellCallOptions {
  timeoutMs?: number;
  asks?: true;
  typed?: readonly number[];
}

const NULL_ROOT_RE = /null root node/i;
const NULL_ROOT_RETRY_MS = 1_000;
const DUMP_TIMEOUT_MS = 15_000;
/** Only one process may hold UiAutomation. */
const HELD_RE = /already registered/i;
const HIERARCHY_CLOSE = '</hierarchy>';
type DumpMiss = 'no-xml' | 'cut';
type DumpRetry = 'none' | 'null-root' | 'cut';
const RESTART_ADB = '`adb kill-server && adb start-server`';
/**
 * One exec-out word, run by the device's sh. screencap's stderr is dropped, or its words would land inside the gzip
 * stream.
 */
export const RAW_SCREENCAP = 'screencap 2>/dev/null | gzip -1';
/** mksh does arithmetic in 32 bits: a larger look back would wrap. */
export const LOGS_MAX_BACK_SECONDS = 1_000_000_000;
const GET_STATE_TIMEOUT_MS = 5_000;

/** Past it the answer is `unknown`: a tap must not wait long on a question that only makes it safer. */
export const KEYBOARD_QUERY_TIMEOUT_MS = 2_000;
export const KEYBOARD_WITNESS_TIMEOUT_MS = 2_000;
const STATUS_BAND_QUERY_TIMEOUT_MS = 2_000;
const FOCUSED_WINDOW_TIMEOUT_MS = 2_000;
const CHOOSER_FOCUS_TIMEOUT_MS = 2_000;
/** Twice the 2-2.5 s a uiautomator dump takes. */
const CHOOSER_TREE_TIMEOUT_MS = 5_000;

/**
 * Unpaced `input text` calls once dropped characters in Compose fields after hours of uptime; at this pace none was
 * lost.
 */
const TYPING_PACE_MS = 100;
const COMMIT_SETTLE_MS = 150;

const REFUSED_BY_ACTIVITY = "(not exported / permission — am's message below says which)";
const NAME_THE_ACTIVITY = '`activity:` on the launch step / launch_app';
const ACTIVITY_IN_CONFIG = 'app.android.activity in averi.yaml';

interface LaunchTarget {
  packageName: string;
  component?: string;
  intent?: LaunchIntent;
}

function describeIntent(intent: LaunchIntent): string {
  const parts = [
    intent.action !== undefined && `action ${intent.action}`,
    intent.data !== undefined && `data ${intent.data}`,
    intent.mimeType !== undefined && `mime type ${intent.mimeType}`,
    intent.categories?.length ? `categories ${intent.categories.join(', ')}` : false,
  ].filter((part): part is string => typeof part === 'string');
  return parts.length > 0 ? parts.join(', ') : 'no action, data or mime type given';
}

function launchRefused(refused: StartRefused, launch: LaunchTarget): Error {
  const { packageName, component, intent } = launch;
  const said = startSaid(refused);
  if (component !== undefined) {
    // The activity may be given as a full `other.pkg/Activity`, so its own package is named, not `packageName`.
    return new Error(
      `Could not start ${component} — check the activity name (the launch's \`activity\`, or ` +
        `${ACTIVITY_IN_CONFIG}), that the activity is exported, and that ` +
        `${component.split('/')[0]} is installed. ${said}`,
      causeOf(refused),
    );
  }
  return new Error(
    `Android started no activity in ${packageName} for this intent (${describeIntent(intent ?? {})}) — an ` +
      `intent without an activity is delivered within the app's package. Either no exported activity there ` +
      `declares a matching <intent-filter> (with category DEFAULT), or the one that does refused the launch ` +
      `${REFUSED_BY_ACTIVITY}. Fix the action/mime type or the manifest, ` +
      `or name the activity explicitly: ${NAME_THE_ACTIVITY}. ${said}`,
    causeOf(refused),
  );
}

type SystemBands = Pick<DeviceScreen, 'statusBand' | 'navigationBand'>;

export class AndroidAdapter implements DeviceAdapter {
  readonly platform = 'android' as const;
  readonly keyboard: KeyboardOracle = {
    state: () => this.keyboardState(),
    witness: () => this.keyboardWitness(),
    panels: (band) => this.keyboardPanels(band),
  };
  private readonly panelNotices = new Set<string>();
  private readonly exec: ExecFn;
  private readonly serial: string;
  private readonly drawnOverStrip: DrawnOverStrip;

  private readonly reader: AndroidReader | undefined;
  private readonly byReader = new WeakSet<UiNode>();
  private readonly presses = new PressMemory();

  constructor(opts: { serial: string; exec?: ExecFn; drawnOverStrip: DrawnOverStrip; reader?: AndroidReader }) {
    this.serial = opts.serial;
    this.exec = opts.exec ?? defaultExec;
    this.drawnOverStrip = opts.drawnOverStrip;
    this.reader = opts.reader;
  }

  /**
   * For adb's own subcommands. A device command goes through `shell`, `execOut` or `rawShell`, which differ in who
   * quotes it.
   */
  private adb(args: string[], opts: AdbCallOptions = {}) {
    return this.runAdb(['-s', this.serial, ...args], opts);
  }

  /**
   * A call counts as an action unless it says it only `asks`: a mark forgotten on a new read costs time, one set
   * wrongly on an action lets the next tree be read too early.
   */
  private runAdb(argv: string[], opts: ShellCallOptions) {
    const run = () => this.exec('adb', argv, execOptions(opts.timeoutMs, opts.typed));
    if (opts.asks === true) return run();
    this.presses.acted();
    return this.reader === undefined ? run() : this.reader.acting(run);
  }

  private shell(argv: readonly string[], opts: ShellCallOptions = {}) {
    const prefix = adbShellArgv(this.serial, []).length;
    return this.runAdb(adbShellArgv(this.serial, argv), { ...opts, typed: opts.typed?.map((i) => i + prefix) });
  }

  /** adb quotes every exec-out word but the first itself, so quoting here would put literal quotes in the arguments. */
  private execOut(argv: readonly string[], opts: AdbCallOptions = {}) {
    return this.adb(['exec-out', ...argv], opts);
  }

  /**
   * The line runs in the device's sh as written: any word not from this file must go through `shellCommandLine` first.
   */
  private rawShell(line: string, opts: AdbCallOptions = {}) {
    return this.adb(['shell', line], opts);
  }

  async install(appPath: string): Promise<void> {
    await this.adb(['install', '-r', appPath], { timeoutMs: 120_000 });
    this.presses.forget();
  }

  async launch(packageName: string, opts: LaunchOptions = {}): Promise<AppHolder> {
    // Dropped once the launch is over, so a read that started before or during it keeps nothing.
    try {
      return await this.launchApp(packageName, opts);
    } finally {
      this.dropStatusBand();
    }
  }

  private dropStatusBand(): void {
    this.#band = undefined;
    this.#bandRead = undefined;
    this.#bandFloor = this.#bandReads;
  }

  private async launchApp(packageName: string, opts: LaunchOptions): Promise<AppHolder> {
    if (opts.clearState) {
      await this.shell(['pm', 'clear', packageName]);
      opts.onWiped?.();
      this.presses.forget(); // A start alone does not forget: the app may still be running, with its request under way.
    }
    if (opts.activity === undefined && opts.intent === undefined) {
      // monkey picks an arbitrary launcher activity when the package declares several. The `--pct-… 0` flags: it aborts
      // on a key category that has a share of events and no key on the device.
      const outcome = await runStart(
        ['monkey', '-p', packageName, '--pct-syskeys', '0', '--pct-nav', '0', '--pct-majornav', '0', '-c', 'android.intent.category.LAUNCHER', '1'],
        (argv) => this.shell(argv),
      );
      if (outcome.kind === 'refused') {
        const chooser = await this.chooserInFront();
        const monkeyRefusal =
          `monkey started nothing in ${packageName} — check that ${packageName} is installed and has a launcher ` +
          `activity, or name the activity to start: ${NAME_THE_ACTIVITY}, or ` +
          `${ACTIVITY_IN_CONFIG} — or monkey itself could not run; its line says which. ` +
          startSaid(outcome);
        throw new Error(
          chooser === undefined ? monkeyRefusal : `${monkeyRefusal} ${chooserAlsoInFront(chooser)}`,
          causeOf(outcome),
        );
      }
      return { holder: 'none' };
    }
    const argv = ['am', 'start'];
    let component: string | undefined;
    if (opts.activity !== undefined) {
      component = opts.activity.includes('/') ? opts.activity : `${packageName}/${opts.activity}`;
      argv.push('-n', component);
    } else {
      // `-p` scopes the intent to this package, so no other app can answer it; it is missing from `am help` on some
      // versions. Never beside `-n`, whose component may name another package.
      argv.push('-p', packageName);
    }
    const intent = opts.intent ?? {};
    if (intent.action !== undefined) argv.push('-a', intent.action);
    if (intent.data !== undefined) argv.push('-d', intent.data);
    if (intent.mimeType !== undefined) argv.push('-t', intent.mimeType);
    for (const category of intent.categories ?? []) argv.push('-c', category);
    for (const [key, value] of Object.entries(intent.extras ?? {})) argv.push('--es', key, value);
    const outcome = await runStart(argv, (start) => this.shell(start));
    if (outcome.kind === 'refused') throw launchRefused(outcome, { packageName, component, intent: opts.intent });
    // A `-p` intent two activities handle raises the chooser, and am still reports a start; `-n` cannot raise it.
    if (component !== undefined) return { holder: 'none' };
    return this.chooserHolder();
  }

  async terminate(packageName: string): Promise<void> {
    await this.shell(['am', 'force-stop', packageName]);
    this.presses.forget();
  }

  async openDeepLink(url: string): Promise<AppHolder> {
    try {
      return await this.openLink(url);
    } finally {
      this.dropStatusBand();
    }
  }

  private async openLink(url: string): Promise<AppHolder> {
    const outcome = await runStart(
      ['am', 'start', '-a', 'android.intent.action.VIEW', '-d', url],
      (argv) => this.shell(argv),
    );
    if (outcome.kind === 'refused') {
      throw new Error(
        `Android opened nothing for ${url} — either no installed app has an activity whose intent filter ` +
          `matches it (action VIEW and the url's scheme / host / path), or the one that does refused it ` +
          `${REFUSED_BY_ACTIVITY}. Check the url, and that the app ` +
          `meant to handle it is installed. ${startSaid(outcome)}`,
        causeOf(outcome),
      );
    }
    return this.chooserHolder();
  }

  private async chooserHolder(): Promise<AppHolder> {
    const chooser = await this.linkChooserInFront();
    return chooser === undefined ? { holder: 'none' } : { holder: 'chooser', chooser };
  }

  private async linkChooserInFront(): Promise<LinkChooser | undefined> {
    const component = await this.chooserInFront();
    if (component === undefined) return undefined;
    const sheet = await this.chooserSheetInFront();
    return { component, ...(sheet !== undefined && { sheet }) };
  }

  private async chooserInFront(): Promise<string | undefined> {
    try {
      return chooserInFocus((await this.rawShell(CHOOSER_FOCUS_COMMAND, { timeoutMs: CHOOSER_FOCUS_TIMEOUT_MS, asks: true })).stdout.toString('utf8'));
    } catch {
      return undefined;
    }
  }

  /** Not uiTree(): its longer bound, retry and diagnosis are too dear for an optional detail. */
  private async chooserSheetInFront(): Promise<ChooserSheet | undefined> {
    try {
      const tree = this.dumpedTree((await this.dumped(CHOOSER_TREE_TIMEOUT_MS, { withinMs: CHOOSER_TREE_TIMEOUT_MS })).said);
      return typeof tree === 'string' ? undefined : chooserSheet(tree);
    } catch {
      return undefined;
    }
  }

  private async dumped(timeoutMs: number, opts: TreeOptions = {}): Promise<TreeAnswer> {
    const dump = (withinMs = timeoutMs) => this.dump(withinMs);
    return this.reader === undefined ? { said: await dump(), byReader: false } : this.reader.tree(dump, opts);
  }

  /** Another averi's idle reader lets go of UiAutomation within BUSY_WAIT_MS, so a refused dump is tried once more. */
  private async dump(withinMs: number): Promise<string> {
    const until = monotonicNow() + withinMs;
    const once = async (timeoutMs: number) => (await this.execOut(['uiautomator', 'dump', '/dev/tty'], { timeoutMs, asks: true })).stdout.toString('utf8');
    const retryMs = () => until - monotonicNow() - BUSY_WAIT_MS;
    try {
      const said = await once(withinMs);
      if (!HELD_RE.test(said) || said.includes('<hierarchy') || retryMs() <= 0) return said;
    } catch (e) {
      if (!(e instanceof ExecError) || !HELD_RE.test(`${e.stderr}${e.stdout.toString('utf8')}`) || retryMs() <= 0) throw e;
    }
    await sleep(BUSY_WAIT_MS);
    return once(Math.max(1, Math.round(until - monotonicNow())));
  }

  /**
   * The first close tag is the root's, as the dump escapes `<` in attributes; uiautomator prints a status line after
   * it. A cut dump is not read at all: its lost tail would look like a screen without those nodes.
   */
  private dumpedTree(raw: string): UiNode | DumpMiss {
    if (!raw.includes('<hierarchy')) return 'no-xml';
    const close = raw.indexOf(HIERARCHY_CLOSE);
    if (close === -1) return 'cut';
    return parseUiautomatorXml(raw.slice(0, close + HIERARCHY_CLOSE.length), this.drawnOverStrip);
  }

  /**
   * The raw frame gzipped on the device is faster than `screencap -p`, whose PNG encode is slow. Only a lasting refusal
   * of the raw path pins the adapter to `-p`. docs/adr/0035-android-captures-raw-pixels.md
   */
  async capture(): Promise<ScreenCapture> {
    if (!this.#rawPinned) {
      const { stdout } = await this.execOut([RAW_SCREENCAP], { asks: true });
      const raw = screencapRaw(stdout, this.screenshotSource(`'${RAW_SCREENCAP}'`));
      if ('image' in raw) return { kind: 'rgba', image: raw.image };
      const bytes = await this.pngScreenshot();
      // No await between check and set: of two captures refused at once, one pins and says so.
      if (raw.lasting && !this.#rawPinned) {
        this.#rawPinned = true;
        console.error(`averi: device ${this.serial}: ${raw.refused} — captures with \`screencap -p\` from now on (slower: the device encodes a PNG)`);
      }
      return { kind: 'png', bytes };
    }
    return { kind: 'png', bytes: await this.pngScreenshot() };
  }

  #rawPinned = false;

  async screenshot(): Promise<Buffer> {
    const shot = await this.capture();
    return shot.kind === 'png' ? shot.bytes : encodePng(shot.image);
  }

  private async pngScreenshot(): Promise<Buffer> {
    const { stdout } = await this.execOut(['screencap', '-p'], { asks: true });
    // exec-out exits 0 with whatever the guest wrote, even nothing or `Killed`, so the bytes are judged.
    return screenshotPng(stdout, this.screenshotSource('screencap -p'));
  }

  private screenshotSource(command: string): ScreenshotSource {
    return {
      device: `device ${this.serial}`,
      command: `adb -s ${this.serial} exec-out ${command}`,
      remedy: 'Re-check `adb devices` and retry; if it repeats, the emulator, not the app, needs attention.',
    };
  }

  async dispose(): Promise<void> {
    await this.reader?.dispose();
  }

  async uiTree(opts: { settle?: boolean; unhurried?: boolean } = {}): Promise<UiNode> {
    let retry: DumpRetry = 'none';
    for (let attempt = 0; ; attempt++) {
      let raw: string;
      let byReader: boolean;
      try {
        ({ said: raw, byReader } = await this.dumped(DUMP_TIMEOUT_MS, { byDump: opts.unhurried }));
      } catch (e) {
        if (e instanceof ExecError) {
          const last = hostPathsOut(e.stderr.trim().split('\n').pop() ?? '');
          throw new Error(await this.diagnoseDumpFailure(e.timedOut ? 'timeout' : 'exec-error', last, retry), { cause: e });
        }
        throw e;
      }
      const tree = this.dumpedTree(raw);
      if (typeof tree !== 'string') {
        if (byReader) this.byReader.add(tree);
        this.presses.read(tree);
        return tree;
      }
      const status = raw.trim().slice(0, 200);
      // Only a one-shot read retries: a poller's own interval is its retry, and a hidden extra dump would eat its
      // deadline.
      const nullRoot = tree === 'no-xml' && NULL_ROOT_RE.test(status);
      if (opts.settle && attempt === 0 && (nullRoot || tree === 'cut')) {
        if (nullRoot) await sleep(NULL_ROOT_RETRY_MS);
        retry = nullRoot ? 'null-root' : 'cut';
        continue;
      }
      throw new Error(await this.diagnoseDumpFailure(tree, status, retry));
    }
  }

  /**
   * On a dying emulator the dump exits 0 with `Killed`, nothing or `null root node`, so `adb get-state` is asked what
   * is wrong.
   */
  private async diagnoseDumpFailure(
    kind: DumpMiss | 'timeout' | 'exec-error',
    status: string,
    retry: DumpRetry,
  ): Promise<string> {
    const dump = kind === 'timeout'
      ? `uiautomator dump timed out after ${formatSeconds(DUMP_TIMEOUT_MS)}`
      : kind === 'exec-error'
        ? `adb could not run uiautomator dump: ${status}`
        : kind === 'cut'
          ? `uiautomator dump was cut short: no ${HIERARCHY_CLOSE}`
          : `uiautomator dump returned no XML: ${status}`;
    const notOurs = `Not an averi or uiautomator fault. (${dump})`;
    let state: string;
    try {
      state = (await this.adb(['get-state'], { timeoutMs: GET_STATE_TIMEOUT_MS, asks: true })).stdout.toString('utf8').trim();
    } catch (e) {
      // A get-state that did not answer has only node's `Command failed: …` for stderr, which must not be quoted as its
      // answer. The timeout is asked first: its kill is a signal too.
      if (e instanceof ExecError && e.didNotAnswer) {
        return e.timedOut
          ? `device ${this.serial} is not answering: adb get-state timed out after ${formatSeconds(GET_STATE_TIMEOUT_MS)} — ` +
              `the adb server or this device's transport is hung, not the app. Run \`adb devices\`: if it hangs too, ` +
              `${RESTART_ADB}; if only this device is stuck, restart the emulator (or reconnect the USB cable). ${notOurs}`
          : `device ${this.serial} did not answer: adb get-state was killed by ${e.signal} before it answered ` +
              `(from outside, or adb's own crash) — adb failed, not the app. Re-check \`adb devices\` and retry once; if adb ` +
              `keeps dying, ${RESTART_ADB}. ${notOurs}`;
      }
      state = e instanceof ExecError
        ? (hostPathsOut(e.stderr.trim().replace(/^(Command failed:.*\n)?\s*(error|adb):\s*/s, '')) || `exit ${e.exitCode}`)
        : String(e);
    }
    if (state !== 'device') {
      return `device ${this.serial} is not reachable: adb get-state says "${state || 'unknown'}" — ` +
        `recover the device (wait for \`adb devices\` to read \`device\`; ${RESTART_ADB} ` +
        `if it does not) before reading its tree. ${notOurs}`;
    }
    if (kind === 'exec-error') {
      return `${dump} — yet adb get-state says "device"; adb itself failed, not the app. Re-check \`adb devices\` and retry once.`;
    }
    if (kind === 'timeout') {
      return `device ${this.serial} is reachable but SLOW: ${dump} while adb get-state says "device" — the host or ` +
        `emulator is under load (measured 2026-09-17: an 11.4 s dump at load avg 28). Not a dead app and not a ` +
        `code defect; ease the load (builds, other emulators) and retry.`;
    }
    if (kind === 'cut') {
      return `${dump} (${retry === 'none' ? 'read once' : 'read twice'}) — adb get-state says "device", so the dump died ` +
        `on the guest before it finished (hung or memory-pressured emulator) or its output was lost on the way. ` +
        `Re-check \`adb devices\` and retry; if it repeats, the emulator, not the app, needs attention.`;
    }
    if (NULL_ROOT_RE.test(status)) {
      const reads = retry === 'null-root'
        ? `retried once after ${formatSeconds(NULL_ROOT_RETRY_MS)}`
        : retry === 'cut' ? 'read twice, the first dump cut short' : 'read once';
      return `device ${this.serial} is still settling: uiautomator has no window to dump yet ` +
        `(cold launch or animation; ${reads}). ` +
        `Wait for the screen (\`screenshot\` waits for stability) and retry. (${dump})`;
    }
    return `${dump} — adb get-state says "device", so the dump itself died on the guest ` +
      `(hung or memory-pressured emulator: "Killed" / empty output). Re-check \`adb devices\` and retry; ` +
      `if it repeats, the emulator, not the app, needs attention.`;
  }

  snapshotEndsRead(tree: UiNode): boolean {
    return this.byReader.has(tree);
  }

  lastPress(): LastPress | undefined {
    return this.presses.last;
  }

  async tap(x: number, y: number): Promise<void> {
    await this.presses.pressing({ x, y }, () => this.shell(['input', 'tap', String(x), String(y)]));
  }

  private readonly viewportMemo = new ViewportMemo(async () => {
    const { stdout } = await this.shell(['wm', 'size'], { asks: true });
    const raw = stdout.toString('utf8');
    const m = raw.match(/Override size:\s*(\d+)x(\d+)/) ?? raw.match(/Physical size:\s*(\d+)x(\d+)/);
    if (!m) throw new Error(`Cannot parse wm size output: ${raw.slice(0, 120)}`);
    return { width: Number(m[1]), height: Number(m[2]), windowsBesideSystemBars: true };
  });

  /**
   * The bands as last read, kept until a launch, a link or a fresh read. A timeout is kept as no band, so its 2 s are
   * not paid on every call; a fast failure is not kept, or one bad first read would hide the bar for the server's life.
   */
  #band: { band: SystemBands; sideGestures?: SideGestureInsets; timedOut?: true } | undefined;
  #bandRead: Promise<SystemBands> | undefined;
  #bandReads = 0;
  /**
   * The number a read must be above to keep its answer, so of two reads in flight the later-started one's stands, and a
   * launch or a link discards every read started before it.
   */
  #bandFloor = 0;

  private systemBands(fresh: boolean): Promise<SystemBands> {
    if (!fresh && this.#band !== undefined) return Promise.resolve(this.#band.band);
    if (!fresh && this.#bandRead !== undefined) return this.#bandRead;
    const seq = ++this.#bandReads;
    const keep = (kept: { band: SystemBands; sideGestures?: SideGestureInsets; timedOut?: true }): void => {
      if (seq <= this.#bandFloor) return;
      this.#band = kept;
      this.#bandFloor = seq;
    };
    const read = (async () => {
      try {
        const dump = (await this.shell(DISPLAYS_ARGV, { timeoutMs: STATUS_BAND_QUERY_TIMEOUT_MS, asks: true })).stdout.toString('utf8');
        const status = parseStatusBand(dump);
        const navigation = parseNavigationBand(dump);
        const band: SystemBands = { ...(status !== undefined && { statusBand: status }), ...(navigation !== undefined && { navigationBand: navigation }) };
        keep({ band, sideGestures: parseSideGestureInsets(dump) });
        return band;
      } catch (e) {
        if (e instanceof ExecError && e.timedOut) keep({ band: {}, timedOut: true });
        return {};
      }
    })().finally(() => {
      if (this.#bandRead === read) this.#bandRead = undefined;
    });
    this.#bandRead = read;
    return read;
  }

  async viewport(opts?: { fresh?: boolean }): Promise<DeviceScreen> {
    const size = await this.viewportMemo.get(opts);
    return { ...size, ...(await this.systemBands(opts?.fresh === true)) };
  }

  /** The insets read here are not kept: a raw swipe's note must not change the bands other judgements use. */
  async sideGestureInsets(stroke: Stroke): Promise<SideGestureInsets | undefined> {
    if (!mayBeBackGesture(stroke, await this.viewportMemo.get(), this.#band?.sideGestures)) return undefined;
    try {
      return parseSideGestureInsets((await this.shell(DISPLAYS_ARGV, { timeoutMs: STATUS_BAND_QUERY_TIMEOUT_MS, asks: true })).stdout.toString('utf8'));
    } catch {
      return undefined;
    }
  }

  async longPress(x: number, y: number, durationMs = 800): Promise<void> {
    await this.presses.pressing({ x, y }, () => this.shell(['input', 'swipe',
      String(x), String(y), String(x), String(y), String(durationMs)]));
  }

  /**
   * In screens per second. Slow enough that the fling after the lift stays under half a list row, so no row passes
   * unread between two reads. docs/bugs/2026-10-09-scroll-until-fling-skips-target-in-lazy-list.md
   */
  readonly dragSpeed = 0.45;
  /**
   * `uiautomator dump` snapshots only after 1 s without an accessibility event, and a scroll raises them while it
   * moves; the reader keeps the same rule (docs/adr/0021-scroll-until-turns-once-at-a-proven-end.md, decision 7).
   */
  readonly treeReadSettles = true as const;
  readonly typingDelivery = 'may-arrive-late' as const;
  /**
   * `input text` crashes on a character outside the virtual key map after typing the ones before it.
   * docs/adr/0037-a-value-the-adapter-cannot-type-is-refused-before-any-device-call.md
   */
  readonly typeable: Typeable = {
    refuses: NOT_PRINTABLE_ASCII,
    says: 'on Android averi types only printable ASCII (U+0020–U+007E): `input text` crashes on another character after typing the ones before it',
    otherPath: 'averi has no typing path for it on Android (no shell clipboard setter on API 33; ADR 0037): use a value without it, or enter it by hand.',
  };

  async swipe(from: Point, to: Point, durationMs = SWIPE_DEFAULT_MS): Promise<void> {
    await this.shell(['input', 'swipe',
      String(from.x), String(from.y), String(to.x), String(to.y), String(durationMs)]);
  }

  async typeText(text: string): Promise<void> {
    // The commit nudge below would still send two key events for an empty text.
    if (text === '') return;
    const control = text.match(CONTROL_CHAR_RE);
    if (control !== null) {
      const ch = control[0];
      throw new Error(
        `typeText cannot type ${JSON.stringify(ch)} on Android: \`input text\` ${inputTextControlFate(ch)}. ${controlCharRemedy(ch)}`,
      );
    }
    const refusal = refusalOf(text, this.typeable);
    if (refusal !== undefined) throw new Error(`typeText ${refusal}`);
    // One call per character: bulk `input text` races Compose's async text state and drops characters. It reads `%s` as
    // a space.
    for (const ch of text) {
      await this.shell(['input', 'text', ch === ' ' ? '%s' : ch], { typed: [2] });
      await sleep(TYPING_PACE_MS);
    }
    // Gboard holds the last character in a composition span that a back or a focus change discards, however long the
    // wait; moving the cursor left and right commits it.
    await this.shell(['input', 'keyevent', '21']); // DPAD_LEFT
    await this.shell(['input', 'keyevent', '22']); // DPAD_RIGHT
    await sleep(COMMIT_SETTLE_MS);
  }

  async pressKey(key: Key): Promise<void> {
    const press = () => this.shell(['input', 'keyevent', KEYCODES[key]]);
    await (key === 'enter' ? this.presses.pressing(undefined, press) : press());
  }

  /** Fails open: this question makes a tap safer and must never be the reason it did not happen. */
  private async keyboardState(): Promise<SoftKeyboard> {
    let dump: string;
    try {
      dump = (await this.shell(DISPLAYS_ARGV, { timeoutMs: KEYBOARD_QUERY_TIMEOUT_MS, asks: true })).stdout.toString('utf8');
    } catch {
      return { state: 'unknown' };
    }
    return parseImeInsets(dump);
  }

  /**
   * The window manager's insets stay `visible=true` for seconds after a navigation hid the keyboard; the input method's
   * own word does not. Not memoized: it changes with every focus.
   */
  private async keyboardWitness(): Promise<KeyboardWitness> {
    let out: string;
    try {
      out = (
        await this.rawShell(INPUT_SHOWN_COMMAND, { timeoutMs: KEYBOARD_WITNESS_TIMEOUT_MS, asks: true })
      ).stdout.toString('utf8');
    } catch {
      return 'unknown';
    }
    return parseInputShown(out);
  }

  /**
   * A floating Gboard's inset is only its collapse strip; its panel shows in the touchable region alone. Read in one
   * call with `mInputShown`, so both are of one moment. docs/bugs/2026-10-05-android-floating-gboard-keyboard.md
   */
  private async keyboardTouchable(): Promise<TouchableRead> {
    let out: string;
    try {
      out = (await this.rawShell(TOUCHABLE_COMMAND, { timeoutMs: KEYBOARD_QUERY_TIMEOUT_MS, asks: true })).stdout.toString('utf8');
    } catch {
      return { witness: 'unknown', region: undefined };
    }
    return touchableRead(out);
  }

  private async keyboardPanels(band: Rect): Promise<KeyboardPanels> {
    const read = await this.keyboardTouchable();
    const { panels, refused } = panelsBeyond(band, read);
    if (refused !== undefined) {
      const line = regionNotice(band, read, panels, refused);
      if (!this.panelNotices.has(line)) {
        this.panelNotices.add(line);
        console.error(line);
      }
    }
    return { panels, whole: refused === undefined, witness: read.witness };
  }

  /**
   * The dump's XML does not tell a full-screen dialog from an activity; the window manager's window type does (ADR
   * 0018).
   */
  async focusedWindow(): Promise<FocusedWindow> {
    try {
      return parseFocusedWindow((await this.rawShell(FOCUSED_WINDOW_COMMAND, { timeoutMs: FOCUSED_WINDOW_TIMEOUT_MS, asks: true })).stdout.toString('utf8'));
    } catch {
      return { of: 'unknown' };
    }
  }

  async clearText(count: number): Promise<void> {
    if (count <= 0) return;
    // One keyevent per call: a batch once lost a key. The forward deletes cover a cursor that did not move to the end.
    await this.shell(['input', 'keyevent', '123']); // MOVE_END
    for (let i = 0; i < count; i++) await this.shell(['input', 'keyevent', '67']); // DEL
    for (let i = 0; i < count; i++) await this.shell(['input', 'keyevent', '112']); // FORWARD_DEL
  }

  async isAppRunning(packageName: string): Promise<boolean> {
    // `|| true`: an empty stdout is the one "not running" signal, and any ExecError is adb failing, never a dead app.
    const { stdout } = await this.rawShell(`${shellCommandLine(['pidof', packageName])} || true`, { asks: true });
    return stdout.toString('utf8').trim() !== '';
  }

  /**
   * The device's clock, not the host's: the two drift. The `.000` is needed: logcat reads a bare number after `-T` as a
   * line count.
   */
  async logs(lastSeconds: number): Promise<string[]> {
    const back = Math.ceil(lastSeconds);
    if (!(back >= 0)) throw new RangeError(`logs: lastSeconds must be a count of seconds, 0 or more, not ${lastSeconds}`);
    const { stdout } = await this.rawShell(`logcat -d -T "$(($(date +%s) - ${Math.min(back, LOGS_MAX_BACK_SECONDS)})).000"`, { asks: true });
    return stdout.toString('utf8').split('\n').filter((l) => l.trim() !== '');
  }
}
