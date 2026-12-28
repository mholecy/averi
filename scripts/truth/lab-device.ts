import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DISPLAYS_ARGV, INPUT_SHOWN_COMMAND, TOUCHABLE_COMMAND } from '../../src/adapters/android-wm.js';
import type { Point } from '../../src/adapters/types.js';
import { WdaServer } from '../../src/adapters/wda.js';
import type { Platform, SourceKind } from '../differential/corpus.js';
import { appOf, type CatalogCell, type ImeCapture, type ImeWitness, type LabApp, type LabState, type NavigationMode, WINDOW_MANAGER_WORD } from './schema.js';

/**
 * Raw tools only (simctl, idb, WDA's own /source, adb), never averi's verbs: the oracle must not depend on the code it
 * judges. Units are the tree's: points on iOS, pixels on Android.
 */

const run = promisify(execFile);
export type Exec = (file: string, args: string[]) => Promise<{ stdout: string }>;
const exec: Exec = (file, args) => run(file, args, { maxBuffer: 64 << 20 });
export interface LabAppIdentity {
  name: string;
  bundle: string;
  package: string;
  source: Record<Platform, string>;
  /** The native app's are Lab.kt#SUPPORTED_LAYERS. */
  androidLayers: ReadonlySet<string> | 'any';
}

export const LAB_APP: Record<LabApp, LabAppIdentity> = {
  native: {
    name: 'AveriLab',
    bundle: 'dev.averi.lab',
    package: 'dev.averi.lab',
    source: { ios: 'fixtures/apps/ios', android: 'fixtures/apps/android' },
    androidLayers: new Set(['none', 'sheet-medium', 'alert', 'dialog-fullscreen', 'bottom-sheet-dialog', 'dialog-views-fullscreen', 'dialog-carousel', 'dialog-carousel-lazy']),
  },
  'react-native': { name: 'AveriLabRN', bundle: 'dev.averi.lab.rn', package: 'dev.averi.lab.rn', source: { ios: 'fixtures/apps/rn', android: 'fixtures/apps/rn' }, androidLayers: 'any' },
};

export function otherApp(cell: Pick<CatalogCell, 'family'>, app: LabApp): string | undefined {
  const builder = appOf(cell.family);
  return builder === app ? undefined : `a cell of the ${builder} lab app (${LAB_APP[builder].name}), not of ${LAB_APP[app].name}`;
}
export const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface RawTree {
  source: SourceKind;
  suffix: string;
  payload: string;
}

export interface LabDevice {
  readonly platform: Platform;
  readonly app: LabApp;
  describe(): Promise<string>;
  unsupported(cell: CatalogCell): string | undefined;
  launch(cell: string): Promise<LabState>;
  state(): Promise<LabState | undefined>;
  tap(x: number, y: number): Promise<void>;
  screenshot(): Promise<Buffer>;
  trees(): Promise<RawTree[]>;
  close(): Promise<void>;
  navigation?(): Promise<NavigationMode | undefined>;
  /** Leaves the keyboard hidden. */
  ime?(): Promise<ImeCapture>;
  imeTouchable?(): Promise<string>;
  gboardMode?(): Promise<string>;
  displays?(): Promise<string>;
  windows?(): Promise<string>;
  /** One back, as averi's tap guard hides it (src/interact/tap.ts). */
  hideKeyboard?(): Promise<void>;
}

/** After ready, 300 ms for the app's last write to land. */
async function settled(lab: Pick<LabDevice, 'state'>, cell: string): Promise<LabState> {
  for (let waited = 0; waited < 10_000; waited += 200) {
    await pause(200);
    const s = await lab.state();
    if (s?.cell === cell && s.ready) {
      await pause(300);
      return (await lab.state())!;
    }
  }
  throw new Error(`cell ${cell}: the app did not report ready within 10 s`);
}

export const LAB_SIMULATOR_PREFIX = 'averi-lab ';
/** Refused whatever it is named: its settings and WebDriverAgent are device-check's. */
export const DEVICE_CHECK_SIMULATOR = '37956039-94EA-4F51-93E5-94F7723A4578';
export const isDeviceCheckSimulator = (udid: string): boolean => udid.toUpperCase() === DEVICE_CHECK_SIMULATOR;
export const LAB_AVD = 'averi_lab';
export const LAB_AVD37 = 'averi_lab37';
export const LAB_AVDS: readonly string[] = [LAB_AVD, LAB_AVD37];
export const DEV_BUILD_ONLY = '--dev-build: React Native\'s development build, on Android only; pass --serial and --app react-native';
export const APK_PATH = 'fixtures/apps/android/build/outputs/apk/debug/AveriLab-debug.apk';
/** averi gives the first simulator 8100, the next 8101. */
export const DEVICE_CHECK_WDA_PORTS: readonly number[] = [8100, 8101];

export const LAB_WDA_PORT = 8120;

/** Never the default averi-wda, which device-check builds into. */
export const LAB_WDA_DERIVED_DATA = join(homedir(), 'Library', 'Developer', 'Xcode', 'DerivedData', 'averi-wda-lab');

export interface Simulator {
  udid: string;
  name: string;
  /** The runtime's identifier (`com.apple.CoreSimulator.SimRuntime.iOS-27-0`). */
  runtime: string;
  state?: string;
  deviceTypeIdentifier?: string;
}

export function simulatorsOf(listed: string): Simulator[] {
  const { devices } = JSON.parse(listed) as { devices: Record<string, Omit<Simulator, 'runtime'>[]> };
  return Object.entries(devices).flatMap(([runtime, list]) => list.map((d) => ({ ...d, runtime })));
}

export function runtimeName(runtime: string): string {
  const os = /SimRuntime\.(\w+)-(\d+)-(\d+)$/.exec(runtime);
  return os === null ? runtime : `${os[1]} ${os[2]}.${os[3]}`;
}

export class IosLab implements LabDevice {
  readonly platform = 'ios';
  readonly app: LabApp;
  private readonly bundle: string;
  private stateFile: string | undefined;
  private wdaServer: WdaServer | undefined;

  private guarded: Promise<string> | undefined;
  /** Until guard() has resolved, close() runs nothing: a refused simulator is left as it was. */
  private cleared = false;

  constructor(
    readonly udid: string,
    private readonly opts: { wdaPort?: number; exec?: Exec; app?: LabApp } = {},
  ) {
    this.app = opts.app ?? 'native';
    this.bundle = LAB_APP[this.app].bundle;
    if (opts.wdaPort !== undefined && DEVICE_CHECK_WDA_PORTS.includes(opts.wdaPort)) {
      throw new Error(`WDA port ${opts.wdaPort} is the device-check simulator's (${DEVICE_CHECK_WDA_PORTS.join(', ')}): the lab runs WDA on a port of its own (${LAB_WDA_PORT})`);
    }
  }

  simctl(...args: string[]) {
    return (this.opts.exec ?? exec)('xcrun', ['simctl', ...args]);
  }

  idb(...args: string[]) {
    return (this.opts.exec ?? exec)('idb', [...args, '--udid', this.udid]);
  }

  guard(): Promise<string> {
    this.guarded ??= (async () => {
      if (isDeviceCheckSimulator(this.udid)) throw new Error(`${this.udid} is the device-check simulator — the lab runs on its own (averi-lab …) only`);
      const d = simulatorsOf((await this.simctl('list', 'devices', '-j')).stdout).find((x) => x.udid === this.udid);
      if (d === undefined) throw new Error(`no simulator ${this.udid} in simctl's list: refused`);
      if (!d.name.startsWith(LAB_SIMULATOR_PREFIX)) throw new Error(`simulator ${this.udid} is "${d.name}", not the lab's (${LAB_SIMULATOR_PREFIX}…): refused`);
      this.cleared = true;
      return `${d.name} simulator, ${runtimeName(d.runtime)}`;
    })();
    return this.guarded;
  }

  describe(): Promise<string> {
    return this.guard();
  }

  unsupported(cell: CatalogCell): string | undefined {
    return otherApp(cell, this.app);
  }

  async state(): Promise<LabState | undefined> {
    this.stateFile ??= join((await this.simctl('get_app_container', this.udid, this.bundle, 'data')).stdout.trim(), 'Documents', 'lab-state.json');
    try {
      return JSON.parse(await readFile(this.stateFile, 'utf8')) as LabState;
    } catch {
      return undefined;
    }
  }

  /** The last process's state file is removed first: it names the same cell, ready, and would be read as this one's. */
  async launch(cell: string): Promise<LabState> {
    await this.guard();
    await this.simctl('terminate', this.udid, this.bundle).catch(() => undefined);
    // As averi's own launch does (src/adapters/ios.ts#prepareForOpen): after a WebDriverAgent session an app launched
    // without these reads as an empty idb tree (docs/bugs/2026-10-07-one-wda-session-makes-idb-stick-until-reboot.md).
    for (const key of ['AutomationEnabled', 'ApplicationAccessibilityEnabled']) {
      await this.simctl('spawn', this.udid, 'defaults', 'write', 'com.apple.Accessibility', key, '-bool', 'true');
    }
    // HID typing (idb ui text) makes the simulator set these two, and it then shows no soft keyboard, reboot or not;
    // written off, the next launch shows it again.
    for (const key of ['AutomaticMinimizationEnabled', 'HardwareKeyboardLastSeen']) {
      await this.simctl('spawn', this.udid, 'defaults', 'write', 'com.apple.keyboard.preferences', key, '-bool', 'false');
    }
    await this.state();
    await rm(this.stateFile!, { force: true });
    await this.simctl('launch', this.udid, this.bundle, '-cell', cell);
    return settled(this, cell);
  }

  async tap(x: number, y: number): Promise<void> {
    await this.idb('ui', 'tap', String(Math.round(x)), String(Math.round(y)));
  }

  async screenshot(): Promise<Buffer> {
    const file = join(process.env.TMPDIR ?? '/tmp', `averi-lab-${this.udid}-${process.pid}.png`);
    await this.simctl('io', this.udid, 'screenshot', file);
    try {
      return await readFile(file);
    } finally {
      await rm(file, { force: true });
    }
  }

  /** The first read on a freshly booted simulator can fail ("No translation object returned"): one retry. */
  async describeAll(): Promise<string> {
    const read = () => this.idb('ui', 'describe-all', '--json');
    return (await read().catch(async () => (await pause(2_000), read()))).stdout;
  }

  async trees(): Promise<RawTree[]> {
    this.wdaServer ??= this.wda();
    const source = await this.wdaServer.source();
    const idb = await this.describeAll();
    return [
      { source: 'wda', suffix: '.wda.json', payload: JSON.stringify(source, null, 1) + '\n' },
      { source: 'idb', suffix: '.idb.json', payload: idb },
    ];
  }

  private wda(): WdaServer {
    const port = this.opts.wdaPort ?? LAB_WDA_PORT;
    console.error(`WDA: port ${port}, derived data ${LAB_WDA_DERIVED_DATA}`);
    return new WdaServer({ udid: this.udid, port, derivedDataPath: LAB_WDA_DERIVED_DATA });
  }

  async close(): Promise<void> {
    if (!this.cleared) return;
    await this.wdaServer?.shutdown();
    await this.simctl('terminate', this.udid, this.bundle).catch(() => undefined);
  }
}

/** A device the guard refuses stops the run; a read that fails past the guard is kept as the state's error. */
export async function withMeasuredPanel(
  launched: LabState,
  lab: { guard(): Promise<unknown>; imeTouchable(): Promise<string> },
  log: (line: string) => void = console.error,
): Promise<LabState> {
  await lab.guard();
  try {
    return { ...launched, imeTouchable: await lab.imeTouchable() };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    log(`the IME region read failed: ${error}`);
    return { ...launched, imeTouchable: { error } };
  }
}

/**
 * `settle`: set when the window was read mid-transition; `firstWindow` is what the device showed when averi had
 * replied.
 */
export type FocusRead = { window: string; activities: string; settle?: { waitedMs: number; firstWindow: string } } | { error: string };

export const windowInTransition = (window: string): boolean => /mCurrentFocus=null\b/.test(window);

export type HomeRead = { resolved: string } | { error: string };

/** Not src/adapters/android-wm.ts#CHOOSER_FOCUS_COMMAND: the oracle does not share the code it judges. */
export const FOCUS_WINDOW_COMMAND = "dumpsys window displays | grep -E 'mCurrentFocus=|mFocusedApp='";
export const ACTIVITIES_COMMAND = "dumpsys activity activities | grep -E 'Hist +#'";
export const HOME_COMMAND = 'cmd package resolve-activity --brief -c android.intent.category.HOME -a android.intent.action.MAIN';
/** Filtered on the device: the whole dump is about 950 KB. grep finding none exits 1: the mode is unread. */
export const GBOARD_MODE_COMMAND = "dumpsys activity service com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME | grep -F 'keyboard_mode: '";
const KEY_SETTLE_MS = 1_000;
/**
 * After monkey started the lab over the chooser, mCurrentFocus read null and the chooser's record stayed on the stack
 * for about 1.3 s (API 33).
 */
const FOCUS_POLL_MS = 300;
const FOCUS_SETTLE_MS = 5_000;

const firstSaid = (text: string): string => text.split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? '';

export function adbSaid(e: unknown): string {
  const stderr = typeof e === 'object' && e !== null && 'stderr' in e && typeof e.stderr === 'string' ? firstSaid(e.stderr) : '';
  return stderr !== '' ? stderr : firstSaid(e instanceof Error ? e.message : String(e));
}

export class AndroidLab implements LabDevice {
  readonly platform = 'android';
  readonly app: LabApp;
  private readonly package: string;

  private guarded: Promise<void> | undefined;
  private cleared = false;
  private avd: string | undefined;

  constructor(
    readonly serial: string,
    private readonly opts: { exec?: Exec; app?: LabApp; avds?: readonly string[] } = {},
  ) {
    this.app = opts.app ?? 'native';
    this.package = LAB_APP[this.app].package;
  }

  adb(...args: string[]) {
    return (this.opts.exec ?? exec)('adb', ['-s', this.serial, ...args]);
  }

  guard(): Promise<void> {
    this.guarded ??= (async () => {
      const { stdout, said } = await this.adb('emu', 'avd', 'name').then(
        (r) => ({ stdout: r.stdout, said: '' }),
        (e: unknown) => ({ stdout: '', said: adbSaid(e) }),
      );
      const avd = firstSaid(stdout);
      const none = `no emulator adb can name${said === '' ? '' : ` (adb: ${said})`}`;
      const taken = this.opts.avds ?? [LAB_AVD];
      if (!taken.includes(avd)) throw new Error(`${this.serial} is ${avd === '' ? none : `AVD "${avd}"`}, not the lab's ${taken.join(' or ')}: refused`);
      this.cleared = true;
      this.avd = avd;
    })();
    return this.guarded;
  }

  async describe(): Promise<string> {
    await this.guard();
    const sdk = (await this.adb('shell', 'getprop', 'ro.build.version.sdk')).stdout.trim();
    const release = (await this.adb('shell', 'getprop', 'ro.build.version.release')).stdout.trim();
    return `${this.avd} emulator, Android ${release} (API ${sdk})`;
  }

  unsupported(cell: CatalogCell): string | undefined {
    const other = otherApp(cell, this.app);
    if (other !== undefined) return other;
    const layers = LAB_APP[this.app].androidLayers;
    if (layers === 'any') return undefined;
    // A form cell builds its own picker sheet: its sheet-large is the form's, not a presented layer's.
    if (cell.form !== undefined && cell.layer === 'sheet-large') return undefined;
    if (!layers.has(cell.layer)) return `layer ${cell.layer} is not one the Android app builds`;
    return undefined;
  }

  async state(): Promise<LabState | undefined> {
    try {
      return JSON.parse((await this.adb('exec-out', 'run-as', this.package, 'cat', 'files/lab-state.json')).stdout) as LabState;
    } catch {
      return undefined;
    }
  }

  async launch(cell: string): Promise<LabState> {
    await this.guard();
    await this.adb('shell', 'am', 'force-stop', this.package);
    await this.adb('shell', 'run-as', this.package, 'rm', '-f', 'files/lab-state.json');
    await this.adb('shell', 'am', 'start', '-W', '-n', `${this.package}/.MainActivity`, '--es', 'cell', cell);
    return settled(this, cell);
  }

  async tap(x: number, y: number): Promise<void> {
    await this.adb('shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y)));
  }

  /** A read that fails is kept as adb's words: unread, never nothing in front. */
  async focus(): Promise<FocusRead> {
    await this.guard();
    try {
      const windowRead = async () => (await this.adb('shell', FOCUS_WINDOW_COMMAND)).stdout;
      const firstWindow = await windowRead();
      let window = firstWindow;
      let waitedMs = 0;
      while (windowInTransition(window) && waitedMs < FOCUS_SETTLE_MS) {
        const step = Math.min(FOCUS_POLL_MS, FOCUS_SETTLE_MS - waitedMs);
        await pause(step);
        waitedMs += step;
        window = await windowRead();
      }
      const activities = (await this.adb('shell', ACTIVITIES_COMMAND)).stdout;
      return { window, activities, ...(waitedMs > 0 && { settle: { waitedMs, firstWindow } }) };
    } catch (e) {
      return { error: adbSaid(e) };
    }
  }

  async toLauncher(): Promise<HomeRead> {
    await this.guard();
    await this.adb('shell', 'am', 'force-stop', this.package);
    await this.adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    await pause(KEY_SETTLE_MS);
    try {
      return { resolved: (await this.adb('shell', HOME_COMMAND)).stdout };
    } catch (e) {
      return { error: adbSaid(e) };
    }
  }

  async back(): Promise<void> {
    await this.guard();
    await this.adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await pause(KEY_SETTLE_MS);
  }

  async swipe(from: Point, to: Point, durationMs: number): Promise<void> {
    await this.guard();
    await this.adb('shell', 'input', 'swipe', ...[from.x, from.y, to.x, to.y, durationMs].map((n) => String(Math.round(n))));
  }

  async navigation(): Promise<NavigationMode | undefined> {
    await this.guard();
    const mode = (await this.adb('shell', 'settings', 'get', 'secure', 'navigation_mode')).stdout.trim();
    return ({ '0': 'three-button', '1': 'two-button', '2': 'gesture' } as const)[mode as '0' | '1' | '2'];
  }

  /** averi's own queries, imported on purpose: the capture asks the device what averi asks it. */
  async ime(): Promise<ImeCapture> {
    await this.guard();
    const witness = async (): Promise<ImeWitness> => ({
      inputShown: (await this.adb('shell', INPUT_SHOWN_COMMAND).catch(() => ({ stdout: '' }))).stdout,
      touchable: (await this.adb('shell', TOUCHABLE_COMMAND)).stdout,
    });
    const shown = { displays: (await this.adb('shell', ...DISPLAYS_ARGV)).stdout, ...(await witness()) };
    await this.hideKeyboard();
    return { shown, hidden: await witness() };
  }

  async imeTouchable(): Promise<string> {
    await this.guard();
    return (await this.adb('shell', TOUCHABLE_COMMAND)).stdout;
  }

  async gboardMode(): Promise<string> {
    await this.guard();
    return (await this.adb('shell', GBOARD_MODE_COMMAND)).stdout;
  }

  async displays(): Promise<string> {
    await this.guard();
    return (await this.adb('shell', ...DISPLAYS_ARGV)).stdout;
  }

  async windows(): Promise<string> {
    await this.guard();
    return (await this.adb('shell', WINDOW_MANAGER_WORD)).stdout;
  }

  async hideKeyboard(): Promise<void> {
    await this.adb('shell', 'input', 'keyevent', '4');
    await pause(1_500);
  }

  async screenshot(): Promise<Buffer> {
    return (await run('adb', ['-s', this.serial, 'exec-out', 'screencap', '-p'], { maxBuffer: 64 << 20, encoding: 'buffer' })).stdout;
  }

  async trees(): Promise<RawTree[]> {
    return [{ source: 'uiautomator', suffix: '.xml', payload: (await this.adb('exec-out', 'uiautomator', 'dump', '/dev/tty')).stdout }];
  }

  async close(): Promise<void> {
    if (!this.cleared) return;
    await this.adb('shell', 'am', 'force-stop', this.package);
  }
}
