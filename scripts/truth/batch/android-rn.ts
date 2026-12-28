import { dirname, join } from 'node:path';
import { LAB_APP, LAB_AVD, LAB_AVD37 } from '../lab-device.js';
import type { AndroidLab } from './android-lab.js';
import { freshIn } from './io.js';
import { failedText, gradleProject, staleCatalog } from './lab-build.js';
import { labInstalled, SETTLE_MS, type LabEmu } from './lab-emu.js';
import type { LastStep, NeedCtx, NeedSpec } from './runner.js';
import type { NeedResult } from './runner-lines.js';
import { exitText, failedCall, nameInLine } from './words.js';

/**
 * The app keeps the cell catalog in its compiled JS bundle, where no read of the device can compare it with main's:
 * hence a whole build each time, never the app already installed.
 */

export const ANDROID_RN_NEED = 'android-rn';
export const RN_APK_PATH = 'fixtures/apps/rn/android/app/build/outputs/apk/release/app-release.apk';
export const NPM_CI_SECS = 600;
export const CMP_SECS = 60;
export const NPM_CI_ARGS: readonly string[] = ['ci', '--prefer-offline', '--no-audit', '--no-fund'];
/**
 * React Native's bundle task does not take the catalog as an input, so Gradle would keep the old bundle: hence
 * `--rerun`, which applies to the task before it.
 */
export const RN_GRADLE_ARGS: readonly string[] = [':app:createBundleReleaseJsAndAssets', '--rerun', ':app:assembleRelease'];

export interface RnBuild {
  need: string;
  what: string;
  avd: string;
  gradleArgs: readonly string[];
  apk: string;
  log: string;
  pulled: string;
  proof?: (emu: LabEmu) => Promise<NeedResult>;
}

export const RN_RELEASE: RnBuild = {
  need: ANDROID_RN_NEED,
  what: 'the React Native app',
  avd: LAB_AVD,
  gradleArgs: RN_GRADLE_ARGS,
  apk: RN_APK_PATH,
  log: 'rn-build.log',
  pulled: 'installed-rn.apk',
};

export const RN_DEV: RnBuild = {
  need: 'android-rn-dev',
  what: "the React Native app's development build",
  avd: LAB_AVD37,
  // Port 9, which nothing serves: the app would take its JS from a Metro on the default 8081, not its own bundle.
  gradleArgs: ['-PlabDev', '-PreactNativeDevServerPort=9', ':app:createBundleDebugJsAndAssets', '--rerun', ':app:assembleDebug'],
  apk: 'fixtures/apps/rn/android/app/build/outputs/apk/debug/app-debug.apk',
  log: 'rn-dev-build.log',
  pulled: 'installed-rn-dev.apk',
  proof: provenOverlay,
};

/** The `engines` of the React Native locked in fixtures/apps/rn/package-lock.json. */
const NODE_FLOOR = { major: 22, minor: 13 };
const PACKAGE = LAB_APP['react-native'].package;

export function oldNode(version: string): string | undefined {
  const [major, minor] = version.split('.').map(Number);
  const { major: M, minor: m } = NODE_FLOOR;
  return major > M || (major === M && minor >= m) ? undefined : `node ${version}: the React Native app builds under node ${M}.${m} or newer — put one first on PATH`;
}

export interface AndroidRn {
  need: NeedSpec;
  lastly: LastStep;
}

const PROOF_CELL = 'rn-wrapper';
const PROOF_TARGET = `lab.${PROOF_CELL}.P`;
export const PROOF_READS = 20;

interface DumpNode {
  attributes: string;
  children: DumpNode[];
}

function rootOf(dump: string): DumpNode {
  const top: DumpNode = { attributes: '', children: [] };
  const open = [top];
  for (const [tag, attributes, leaf] of dump.matchAll(/<node( [^>]*?)(\/?)>|<\/node>/g)) {
    if (tag === '</node>') {
      open.pop();
      continue;
    }
    const node: DumpNode = { attributes, children: [] };
    open.at(-1)?.children.push(node);
    if (leaf === '') open.push(node);
  }
  return top.children[0] ?? top;
}

const attributeOf = (n: DumpNode, name: string): string => new RegExp(` ${name}="([^"]*)"`).exec(n.attributes)?.[1] ?? '';
const orderOf = (n: DumpNode): number => Number(attributeOf(n, 'drawing-order'));
const holds = (n: DumpNode, id: string): boolean => attributeOf(n, 'resource-id') === id || n.children.some((c) => holds(c, id));

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function boxOf(n: DumpNode): Box | undefined {
  const sides = attributeOf(n, 'bounds').match(/-?\d+/g);
  if (sides === null) return undefined;
  const [left, top, right, bottom] = sides.map(Number);
  return { left, top, right, bottom };
}
const areaOf = (b: Box): number => (b.right - b.left) * (b.bottom - b.top);
const covers = (over: Box | undefined, under: Box): boolean =>
  over !== undefined && over.left <= under.left && over.top <= under.top && over.right >= under.right && over.bottom >= under.bottom;

const isBlankOver = (n: DumpNode, under: Box): boolean =>
  attributeOf(n, 'class') === 'android.view.View' && covers(boxOf(n), under) && ['text', 'content-desc', 'resource-id'].every((a) => attributeOf(n, a) === '');
const holdsOnlyBlank = (layer: DumpNode, under: Box): boolean =>
  layer.children.length > 0 && layer.children.every((c) => (c.children.length > 0 ? holdsOnlyBlank(c, under) : isBlankOver(c, under)));

const NO_ORDER = 'its dump tells no drawing order';
const NO_OVERLAY = "its dump shows no DebuggingOverlay drawn over the cell: not React Native's development build";
/** Of the screen: a layer inset below the status bar is still the screen's, a target's own box is not. */
const LAYER_SHARE = 0.9;

function missingWithin(n: DumpNode, screen: Box): string | undefined {
  const content = n.children.find((c) => holds(c, PROOF_TARGET));
  const under = content && boxOf(content);
  if (content === undefined || under === undefined) return NO_OVERLAY;
  const orders = n.children.map(orderOf);
  if (orders.includes(0) || new Set(orders).size < orders.length) return NO_ORDER;
  if (areaOf(under) < LAYER_SHARE * areaOf(screen)) return NO_OVERLAY;
  const overlaid = n.children.some((layer) => orderOf(layer) > orderOf(content) && holdsOnlyBlank(layer, under));
  return overlaid ? undefined : missingWithin(content, screen);
}

/** Read apart from src/ui-tree, whose misreading of this very layer the block is there to catch. */
export function overlayMissing(dump: string): string | undefined {
  const root = rootOf(dump);
  const screen = boxOf(root);
  return screen === undefined ? NO_ORDER : missingWithin(root, screen);
}

async function provenOverlay(emu: LabEmu): Promise<NeedResult> {
  await emu.shell(['am', 'force-stop', PACKAGE]);
  const start = await emu.shell(['am', 'start', '-W', '-n', `${PACKAGE}/.MainActivity`, '--es', 'cell', PROOF_CELL]);
  if (failedCall(start)) return { ok: false, why: `not started (am start: ${exitText(start)})` };
  for (let i = 0; i < PROOF_READS; i++) {
    await emu.settle(SETTLE_MS);
    const dump = await emu.adb(['exec-out', 'uiautomator', 'dump', '/dev/tty']);
    if (failedCall(dump) || !dump.out.includes(`"${PROOF_TARGET}"`)) continue;
    const why = overlayMissing(dump.out);
    return why === undefined ? { ok: true, how: 'its DebuggingOverlay in the dump, drawn over the cell' } : { ok: false, why };
  }
  return { ok: false, why: `${PROOF_CELL} not in its dump in ${PROOF_READS} reads` };
}

export function androidRn(o: { build?: RnBuild; open: AndroidLab['open']; secs: number; jvms: readonly string[] }): AndroidRn {
  const app = o.build ?? RN_RELEASE;
  const gradle = gradleProject({
    name: `lab ${app.need}`,
    dir: 'fixtures/apps/rn/android',
    args: app.gradleArgs,
    log: app.log,
    failed: `${app.what}: the build failed`,
    secs: o.secs,
    jvms: o.jvms,
  });

  const check = async (c: NeedCtx): Promise<NeedResult> => {
    const no = (why: string): NeedResult => ({ ok: false, why });
    const opened = await o.open(c);
    if (!opened.ok) return opened;
    const emu = opened.value;
    const stale = await staleCatalog(c);
    if (stale !== undefined) return no(stale);
    // This node first: React Native's build finds its own on PATH.
    const env = { PATH: `${dirname(process.execPath)}:${c.config.env.PATH ?? ''}` };
    const log = join(c.labDir, app.log);
    const ci = await c.bounded('npm', NPM_CI_ARGS, { secs: NPM_CI_SECS, cwd: join(c.config.repo, 'fixtures/apps/rn'), env: { ...c.config.env, ...env }, log });
    if (failedCall(ci)) return no(failedText('npm ci failed', ci, log));
    const build = await gradle.build(c, env);
    if (!build.ok) return build;
    const apk = join(c.config.repo, app.apk);
    if (!c.fs.exists(apk)) return no(`${app.what}: the build exited 0 but left no APK at ${nameInLine(apk)}`);

    const install = await emu.adb(['install', '-r', apk]);
    if (failedCall(install)) return no(`${app.what} not installed (adb install -r: ${exitText(install)})`);
    const installed = await labInstalled(emu, PACKAGE);
    if (installed.state !== 'installed') return no(notInstalled(app.what, installed));
    const pulled = freshIn(c.fs, c.labDir, app.pulled);
    const pull = await emu.adb(['pull', installed.path, pulled]);
    if (failedCall(pull) || !c.fs.exists(pulled)) return no(`${app.what}: the APK not pulled (${failedCall(pull) ? exitText(pull) : 'exit 0 but no file'})`);
    const same = await c.bounded('cmp', ['-s', apk, pulled], { secs: CMP_SECS });
    if (same.code === 1 && !same.timedOut) return no(`the APK on the device is not the one built (pulled: ${pulled})`);
    if (failedCall(same)) return no(`the APK on the device not compared (cmp: ${exitText(same)})`);
    const proof = await app.proof?.(emu);
    if (proof?.ok === false) return no(`${app.what}: ${proof.why}`);
    const proven = proof === undefined ? '' : `; ${proof.how}`;
    const how = `${app.avd} emulator ${nameInLine(emu.serial)}; ${app.what} built from the checkout under test under ${build.jdk} and installed; the APK on the device is the one built (pulled: ${pulled})${proven}`;
    return { ok: true, how, ...(build.warning !== undefined && { warning: build.warning }) };
  };

  const alive = async (c: NeedCtx): Promise<NeedResult> => {
    const opened = await o.open(c);
    if (!opened.ok) return opened;
    const installed = await labInstalled(opened.value, PACKAGE);
    return installed.state === 'installed' ? { ok: true, how: `adb answers; ${app.what} installed` } : { ok: false, why: notInstalled(app.what, installed) };
  };

  return { need: { check, alive }, lastly: gradle.lastly };
}

const notInstalled = (what: string, i: { state: 'missing' } | { state: 'unknown'; why: string }): string =>
  i.state === 'missing' ? `${what} is not installed (pm path)` : `whether ${what} is installed is unknown (${i.why})`;
