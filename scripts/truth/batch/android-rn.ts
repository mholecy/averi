import { dirname, join } from 'node:path';
import { LAB_APP } from '../lab-device.js';
import { LAB_EMULATOR, type AndroidLab } from './android-lab.js';
import { freshIn } from './io.js';
import { failedText, gradleProject, staleCatalog } from './lab-build.js';
import { labInstalled } from './lab-emu.js';
import { checkout, shortSha } from './preconditions.js';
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

export function androidRn(o: { open: AndroidLab['open']; secs: number; jvms: readonly string[] }): AndroidRn {
  const gradle = gradleProject({
    name: `lab ${ANDROID_RN_NEED}`,
    dir: 'fixtures/apps/rn/android',
    args: RN_GRADLE_ARGS,
    log: 'rn-build.log',
    failed: 'the React Native build failed',
    secs: o.secs,
    jvms: o.jvms,
  });

  const check = async (c: NeedCtx): Promise<NeedResult> => {
    const no = (why: string): NeedResult => ({ ok: false, why });
    const opened = await o.open(c);
    if (!opened.ok) return opened;
    const emu = opened.value;
    // Asked again: the blocks before this one take most of an hour, and HEAD and main may have moved together.
    const main = await checkout({ repo: c.config.repo, run: c.bounded, fs: c.fs });
    if (!main.ok) return no(main.why);
    if (main.head !== c.head) return no(`the checkout's HEAD (${shortSha(main.head)}) is not the commit the run started on (${shortSha(c.head)}) — rerun`);
    const stale = await staleCatalog(c);
    if (stale !== undefined) return no(stale);
    // This node first: React Native's build finds its own on PATH.
    const env = { PATH: `${dirname(process.execPath)}:${c.config.env.PATH ?? ''}` };
    const log = join(c.labDir, 'rn-build.log');
    const ci = await c.bounded('npm', NPM_CI_ARGS, { secs: NPM_CI_SECS, cwd: join(c.config.repo, 'fixtures/apps/rn'), env: { ...c.config.env, ...env }, log });
    if (failedCall(ci)) return no(failedText('npm ci failed', ci, log));
    const build = await gradle.build(c, env);
    if (!build.ok) return build;
    const apk = join(c.config.repo, RN_APK_PATH);
    if (!c.fs.exists(apk)) return no(`the React Native build exited 0 but left no APK at ${nameInLine(apk)}`);

    const install = await emu.adb(['install', '-r', apk]);
    if (failedCall(install)) return no(`the React Native app not installed (adb install -r: ${exitText(install)})`);
    const installed = await labInstalled(emu, PACKAGE);
    if (installed.state !== 'installed') return no(notInstalled(installed));
    const pulled = freshIn(c.fs, c.labDir, 'installed-rn.apk');
    const pull = await emu.adb(['pull', installed.path, pulled]);
    if (failedCall(pull) || !c.fs.exists(pulled)) return no(`the React Native APK not pulled (${failedCall(pull) ? exitText(pull) : 'exit 0 but no file'})`);
    const same = await c.bounded('cmp', ['-s', apk, pulled], { secs: CMP_SECS });
    if (same.code === 1 && !same.timedOut) return no(`the APK on the device is not the one built (pulled: ${pulled})`);
    if (failedCall(same)) return no(`the APK on the device not compared (cmp: ${exitText(same)})`);
    const how = `${LAB_EMULATOR} ${nameInLine(emu.serial)}; the React Native app built from the checkout under test under ${build.jdk} and installed; the APK on the device is the one built (pulled: ${pulled})`;
    return { ok: true, how, ...(build.warning !== undefined && { warning: build.warning }) };
  };

  const alive = async (c: NeedCtx): Promise<NeedResult> => {
    const opened = await o.open(c);
    if (!opened.ok) return opened;
    const installed = await labInstalled(opened.value, PACKAGE);
    return installed.state === 'installed' ? { ok: true, how: 'adb answers; the React Native app installed' } : { ok: false, why: notInstalled(installed) };
  };

  return { need: { check, alive }, lastly: gradle.lastly };
}

const notInstalled = (i: { state: 'missing' } | { state: 'unknown'; why: string }): string =>
  i.state === 'missing' ? 'the React Native app is not installed (pm path)' : `whether the React Native app is installed is unknown (${i.why})`;
