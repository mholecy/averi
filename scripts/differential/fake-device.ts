import childProcess from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { PNG } from 'pngjs';
import type { Platform, Screen } from './corpus.js';
import { WINDOW_MANAGER_WORD, type ImeCapture } from '../truth/schema.js';
import { RAW_SCREENCAP } from '../../src/adapters/android.js';
import { decodePng } from '../../src/verify/png.js';

/**
 * Faked for the whole process, so that a run can reach no device. A command the fake does not model is logged as
 * UNMODELLED, never silently answered.
 */

export type KeyboardState = 'hidden' | 'shown' | 'floating';

export interface DeviceProfile {
  platform: Platform;
  /** undefined: the screen query fails. */
  screen: Screen | undefined;
  frame: Screen;
  idbPayload?: string;
  dumpXml?: string;
  keyboard?: KeyboardState;
  displays?: 'api33' | 'api36';
  app?: string;
  screenshot?: Buffer;
  ime?: ImeCapture;
  /**
   * Only the dump is swapped after a back: the screenshot stays the one with the IME up, so no colour row may rely on
   * the screen after back.
   */
  afterBackXml?: string;
  windowDisplays?: string;
  /** Without it the command fails, never a stock dump, which would type a capture's sheet as the app's screen. */
  windowManager?: string;
}

export interface Paint {
  rect: { x: number; y: number; width: number; height: number };
  rgb: readonly [number, number, number];
}

interface DeviceState {
  profile: DeviceProfile;
  keyboard: KeyboardState;
  dumpXml?: string;
  paint?: Paint;
  calls: string[];
}

let current: DeviceState | undefined;

/** Set before the side's first OCR read: src/verify/ocr.ts#swiftToolchain is memoized per process. */
export type Recognizer = 'none' | 'vision';
let recognizer: Recognizer = 'none';
export function useRecognizer(r: Recognizer): void {
  recognizer = r;
}
/** Where src/verify/ocr.ts#VisionOcr caches its compiled recognizer. */
const RECOGNIZER_DIR = join(tmpdir(), 'averi-ocr-bin') + sep;
export const isRecognizerBinary = (cmd: string) => cmd.startsWith(RECOGNIZER_DIR);
const isRecognizer = (cmd: string) => cmd === 'swiftc' || isRecognizerBinary(cmd);

export function useDevice(profile: DeviceProfile): void {
  if (profile.screenshot !== undefined) servedScreenshot(profile.frame, profile.screenshot);
  current = { profile, keyboard: profile.keyboard ?? (profile.ime !== undefined ? 'shown' : 'hidden'), calls: [], ...(profile.dumpXml !== undefined && { dumpXml: profile.dumpXml }) };
}

export function paintFrame(paint: Paint): void {
  if (current !== undefined) current.paint = paint;
}

export function deviceCalls(): string[] {
  const out: string[] = [];
  let last: string | undefined;
  let n = 0;
  for (const c of current?.calls ?? []) {
    if (c === last) {
      n++;
      continue;
    }
    if (last !== undefined) out.push(n > 1 ? `${last} ×${n}` : last);
    last = c;
    n = 1;
  }
  if (last !== undefined) out.push(n > 1 ? `${last} ×${n}` : last);
  return out;
}

export function logCall(line: string): void {
  current?.calls.push(line);
}

export function resetDevice(): void {
  if (current !== undefined) useDevice(current.profile);
}

const frames = new Map<string, Buffer>();
/** From the PNG's IHDR chunk. */
export const pngSize = (png: Buffer): Screen => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });
function servedScreenshot(screen: Screen, screenshot: Buffer): Buffer {
  const size = pngSize(screenshot);
  if (size.width !== screen.width || size.height !== screen.height) {
    throw new Error(`differential: the captured screenshot is ${size.width}x${size.height}, the profile's frame ${screen.width}x${screen.height}`);
  }
  return screenshot;
}
function frame(screen: Screen, paint: Paint | undefined, screenshot?: Buffer): Buffer {
  if (screenshot !== undefined) return servedScreenshot(screen, screenshot);
  const key = `${screen.width}x${screen.height} ${JSON.stringify(paint ?? null)}`;
  let png = frames.get(key);
  if (png === undefined) {
    const img = new PNG({ width: screen.width, height: screen.height });
    for (let i = 0; i < img.data.length; i += 4) img.data.set([0x80, 0x80, 0x80, 0xff], i);
    if (paint !== undefined) {
      const x0 = Math.max(0, Math.round(paint.rect.x)), y0 = Math.max(0, Math.round(paint.rect.y));
      const x1 = Math.min(screen.width, Math.round(paint.rect.x + paint.rect.width)), y1 = Math.min(screen.height, Math.round(paint.rect.y + paint.rect.height));
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) img.data.set([...paint.rgb, 0xff], (y * screen.width + x) * 4);
    }
    // 8-bit RGB (no alpha): a quarter less to inflate than RGBA, the same pixels once decoded.
    png = PNG.sync.write(img, { colorType: 2, inputColorType: 6 });
    frames.set(key, png);
  }
  return png;
}

/** Android's raw screencap since API 28: width, height, format (RGBA_8888), colour space (sRGB), then the pixels. */
function rawFrame(png: Buffer): Buffer {
  let raw = rawFrames.get(png);
  if (raw === undefined) {
    const { width, height, data } = decodePng(png);
    const head = Buffer.alloc(16);
    [width, height, 1, 1].forEach((v, i) => head.writeUInt32LE(v, i * 4));
    raw = gzipSync(Buffer.concat([head, data]), { level: 1 });
    rawFrames.set(png, raw);
  }
  return raw;
}
const rawFrames = new WeakMap<Buffer, Buffer>();

const FIXTURES = new URL('../../tests/fixtures/', import.meta.url);
const fixture = (name: string) => readFileSync(new URL(name, FIXTURES), 'utf8');
const API33 = { hidden: fixture('dumpsys-window-displays-api33-keyboard-hidden.txt'), shown: fixture('dumpsys-window-displays-api33-keyboard-shown.txt') };
/** Floating Gboard: the IME inset is only the 132-px collapse strip. */
const API33_FLOATING = API33.hidden
  .replaceAll(
    'InsetsSource type=ITYPE_IME frame=[0,0][0,0] visibleFrame=[0,2088][1080,2220] visible=false',
    'InsetsSource type=ITYPE_IME frame=[0,2088][1080,2220] visibleFrame=[0,2088][1080,2220] visible=true',
  )
  .replaceAll('mIsImeShowing=false', 'mIsImeShowing=true');
const API36 = fixture('dumpsys-window-displays-api36-no-ime-source.txt');
const inputShown = (shown: boolean) => `  mShowRequested=${shown} mShowExplicitlyRequested=false mShowForced=false mInputShown=${shown}\n`;
const TOUCHABLE: Record<KeyboardState, string> = {
  hidden: '  touchable region=SkRegion((0,2088,1080,2220))\n',
  shown: '  touchable region=SkRegion((0,1398,1080,2220))\n',
  floating: '  touchable region=SkRegion((359,1269,1040,1912)(0,2088,1080,2220))\n',
};

const captured = (profile: DeviceProfile, keyboard: KeyboardState) => profile.ime?.[keyboard === 'hidden' ? 'hidden' : 'shown'];

function displays(profile: DeviceProfile, keyboard: KeyboardState): string {
  if (profile.ime !== undefined && keyboard !== 'hidden') return profile.ime.shown.displays;
  if (profile.windowDisplays !== undefined && keyboard === 'hidden') return profile.windowDisplays;
  if (profile.displays === 'api36') return API36;
  return keyboard === 'hidden' ? API33.hidden : keyboard === 'shown' ? API33.shown : API33_FLOATING;
}

export const REPLAYED_APP = 'differential.app';

const appinfo = (name: string) => `{\n    CFBundleDisplayName = "${name}";\n    CFBundleIdentifier = "${REPLAYED_APP}";\n    CFBundleName = "${name}";\n}\n`;

class CommandError extends Error {
  constructor(message: string, readonly code: number | string) {
    super(message);
  }
}

type Answer = Buffer | string;

function answer(cmd: string, args: string[], stdin: string | undefined): Answer {
  if (cmd === 'swiftc') {
    if (args[0] === '--version') return 'differential fake swiftc\n';
    const out = args[args.indexOf('-o') + 1];
    writeFileSync(out, '');
    return '';
  }
  if (isRecognizerBinary(cmd)) {
    const regions = (JSON.parse(stdin ?? '{}') as { regions?: { id: string }[] }).regions ?? [];
    return JSON.stringify({ results: regions.map((r) => ({ id: r.id, lines: [] })) });
  }
  const device = current;
  if (device === undefined) throw new CommandError(`differential: no device for ${cmd} ${args.join(' ')}`, 1);
  const { profile } = device;
  const unmodelled = (line: string): string => {
    device.calls.push(`UNMODELLED ${line}`);
    return '';
  };
  if (cmd === 'xcrun') {
    if (args[0] === '--find') return '/fake/simctl\n';
    if (args[0] !== 'simctl') return unmodelled(`xcrun ${args.join(' ')}`);
    const [, verb, , ...rest] = args;
    if (verb === 'io' && rest[0] === 'screenshot') {
      device.calls.push('simctl screenshot');
      writeFileSync(rest[1], frame(profile.frame, device.paint, profile.screenshot));
      return '';
    }
    if (verb === 'spawn' && rest[0] === 'launchctl') return `PID\tStatus\tLabel\n1\t0\tUIKitApplication:${REPLAYED_APP}[1][rb-legacy]\n`;
    device.calls.push(`simctl ${verb} ${rest.join(' ')}`);
    if (verb === 'spawn' && rest[0] === 'log') return '';
    if (verb === 'spawn' && rest[0] === 'defaults') return '';
    if (verb === 'launch') return `${rest[0]}: 4242\n`;
    if (verb === 'terminate') return '';
    if (verb === 'appinfo') return appinfo(profile.app ?? 'Differential');
    return unmodelled(`simctl ${verb} ${rest.join(' ')}`);
  }
  if (cmd === 'idb') {
    // The `--` before a typed text is dropped: an older side sends none, and both sides' calls must read alike.
    const at = args.indexOf('--udid');
    const rest = at === -1 ? [] : args.slice(at + 2);
    const argv = at === -1 ? args : [...args.slice(0, at), ...(rest[0] === '--' ? rest.slice(1) : rest)];
    const line = argv.join(' ');
    if (line === 'describe --json') {
      device.calls.push(`idb ${line}`);
      if (profile.screen === undefined) throw new CommandError('differential: idb describe answered nothing', 1);
      return JSON.stringify({ screen_dimensions: { width_points: profile.screen.width, height_points: profile.screen.height } });
    }
    if (line === 'screenshot -') {
      device.calls.push('idb screenshot');
      return frame(profile.frame, device.paint, profile.screenshot);
    }
    if (line === 'ui describe-all --json') {
      device.calls.push(`idb ${line}`);
      if (profile.idbPayload === undefined) throw new CommandError('differential: no idb payload recorded', 1);
      return profile.idbPayload;
    }
    if (argv[0] === 'ui' && ['tap', 'swipe', 'text', 'key', 'key-sequence', 'button'].includes(argv[1])) {
      device.calls.push(`idb ${line}`);
      return '';
    }
    return unmodelled(`idb ${line}`);
  }
  if (cmd === 'adb') {
    const argv = args[0] === '-s' ? args.slice(2) : args;
    const line = argv.join(' ');
    if (argv[0] === 'exec-out' && argv[1] === 'uiautomator') {
      device.calls.push('adb uiautomator dump');
      if (device.dumpXml === undefined) throw new CommandError('differential: no uiautomator dump recorded', 1);
      return `${device.dumpXml}\nUI hierchary dumped to: /dev/tty\n`;
    }
    if (argv[0] === 'exec-out' && argv[1] === RAW_SCREENCAP) {
      device.calls.push('adb screencap');
      return rawFrame(frame(profile.frame, device.paint, profile.screenshot));
    }
    if (argv[0] === 'exec-out' && argv[1] === 'screencap') {
      device.calls.push('adb screencap');
      return frame(profile.frame, device.paint, profile.screenshot);
    }
    if (argv[0] === 'get-state') {
      device.calls.push(`adb ${line}`);
      return 'device\n';
    }
    if (argv[0] !== 'shell') return unmodelled(`adb ${line}`);
    const shell = argv.slice(1).join(' ');
    device.calls.push(`adb shell ${shell}`);
    const keyboard = device.keyboard;
    if (shell.includes('pidof')) return '4242\n';
    if (shell.startsWith('logcat -d -T ')) return '';
    if (shell === 'wm size') {
      if (profile.screen === undefined) throw new CommandError('differential: wm size answered nothing', 1);
      return `Physical size: ${profile.screen.width}x${profile.screen.height}\n`;
    }
    if (shell === 'dumpsys window displays') return displays(profile, keyboard);
    if (shell === WINDOW_MANAGER_WORD) {
      if (profile.windowManager === undefined) throw new CommandError('differential: no window manager dump recorded', 1);
      return profile.windowManager;
    }
    if (shell.startsWith('dumpsys input_method')) {
      const ime = captured(profile, keyboard);
      if (ime !== undefined) return shell.includes('touchable region') ? ime.touchable : ime.inputShown;
      const shown = keyboard !== 'hidden';
      return shell.includes('touchable region') ? inputShown(shown) + TOUCHABLE[keyboard] : inputShown(shown);
    }
    if (argv[1] === 'input') {
      if (shell === 'input keyevent 4') {
        device.keyboard = 'hidden';
        if (profile.afterBackXml !== undefined) device.dumpXml = profile.afterBackXml;
      }
      return '';
    }
    device.calls.pop();
    return unmodelled(`adb shell ${shell}`);
  }
  throw new CommandError(`spawn ${cmd} ENOENT`, 'ENOENT');
}

type ExecFileCallback = (err: (Error & { code?: number | string; killed?: boolean; signal?: string }) | null, stdout: Buffer, stderr: Buffer) => void;

function fakeExecFile(cmd: string, args: readonly string[] | undefined, opts: unknown, cb?: ExecFileCallback) {
  const callback = (typeof opts === 'function' ? opts : cb) as ExecFileCallback;
  // In the host's environment: the fake DEVELOPER_DIR would send swiftc nowhere.
  if (recognizer === 'vision' && isRecognizer(cmd) && realExecFile !== undefined) {
    const given = typeof opts === 'object' && opts !== null ? (opts as Record<string, unknown>) : {};
    const run = realExecFile as unknown as (file: string, args: string[], options: object, callback: ExecFileCallback) => unknown;
    return run(cmd, [...(args ?? [])], { ...given, env: hostEnv() }, callback);
  }
  let stdin: string | undefined;
  const child = {
    stdin: {
      /** exec's EPIPE guard listens for an 'error' no fake stream emits. */
      on() {
        return this;
      },
      end(data?: string) {
        stdin = data;
      },
    },
  };
  // Answered after the caller's synchronous `child.stdin.end(…)` (adapters/exec.ts), never on its stack.
  void Promise.resolve().then(() => {
    try {
      const out = answer(cmd, [...(args ?? [])], stdin);
      callback(null, Buffer.isBuffer(out) ? out : Buffer.from(out), Buffer.alloc(0));
    } catch (e) {
      const err = e as CommandError;
      callback(Object.assign(new Error(err.message), { code: err.code }), Buffer.alloc(0), Buffer.from(err.message));
    }
  });
  return child;
}

const refuse = (name: string) => () => {
  throw new Error(`differential: ${name} is not allowed — the harness runs no process and opens no connection`);
};

let installed = false;
let realExecFile: typeof childProcess.execFile | undefined;
let hostDeveloperDir: string | undefined;
const hostEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  if (hostDeveloperDir === undefined) delete env.DEVELOPER_DIR;
  else env.DEVELOPER_DIR = hostDeveloperDir;
  return env;
};

export function hostExec(cmd: string, args: string[], stdin?: string): Promise<{ stdout: Buffer; stderr: string }> {
  const run = realExecFile ?? childProcess.execFile;
  return new Promise((resolve, reject) => {
    const child = run(cmd, args, { encoding: 'buffer', maxBuffer: 64 << 20, timeout: 180_000, env: hostEnv() }, (err, stdout, stderr) =>
      err ? reject(Object.assign(new Error(`${cmd}: ${err.message} ${stderr.toString('utf8')}`.trim()), { code: (err as { code?: unknown }).code })) : resolve({ stdout, stderr: stderr.toString('utf8') }),
    );
    if (stdin !== undefined) child.stdin?.end(stdin);
  });
}

/**
 * Must run before either side is imported: syncBuiltinESMExports updates the ESM view that their `execFile` import
 * binds.
 */
export function installFakeDevice(): void {
  if (installed) return;
  installed = true;
  const cp = childProcess as unknown as Record<string, unknown>;
  realExecFile = childProcess.execFile;
  hostDeveloperDir = process.env.DEVELOPER_DIR;
  cp.execFile = fakeExecFile;
  for (const name of ['spawn', 'exec', 'execSync', 'execFileSync', 'spawnSync', 'fork']) cp[name] = refuse(name);
  syncBuiltinESMExports();
  globalThis.fetch = refuse('fetch') as unknown as typeof fetch;
  process.env.DEVELOPER_DIR = '/differential/fake/Developer';
  // The idb helper and the Android reader are spawned, which this fake refuses.
  process.env.AVERI_IDB_HELPER = 'off';
  process.env.AVERI_ANDROID_READER = 'off';
}
