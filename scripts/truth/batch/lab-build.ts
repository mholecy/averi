import { homedir } from 'node:os';
import { join } from 'node:path';
import { APK_PATH, isDeviceCheckSimulator } from '../lab-device.js';
import type { CallResult, Run } from './bounded.js';
import { CELLS_ENTRY, UNZIP_SECS } from './lab-emu.js';
import { CATALOG_PATH, cellsWhy, jdk17Of, jdkLine, jvmDirs, NOT_REBUILT, REBUILT, RERUN_HINT, type Opened } from './lab-lines.js';
import type { Block, LastStep, Need, NeedCtx, NeedSpec } from './runner.js';
import { NO_UDID, type NeedResult } from './runner-lines.js';
import { exitText, failedCall, nameInLine } from './words.js';

export const BUILD_SECS = 2400;
export const CATALOG_SECS = 120;
export const JAVA_HOME_SECS = 10;
export const GRADLE_STOP_SECS = 120;
export const JAVA_HOME = '/usr/libexec/java_home';
export const IOS_APP_PATH = 'fixtures/apps/ios/build/Build/Products/Debug-iphonesimulator/AveriLab.app';
export { APK_PATH } from '../lab-device.js';
export const IOS_BUILD_NEED = 'ios-build';
export const ANDROID_BUILD_NEED = 'android-build';
export const LAB_BLOCK = 'lab';

export interface BuildRef {
  ensure(c: NeedCtx): Promise<NeedResult>;
  built(): string | undefined;
  builtUnder?(): string | undefined;
}

export interface LabBuild {
  needs: Readonly<Record<typeof IOS_BUILD_NEED | typeof ANDROID_BUILD_NEED, NeedSpec>>;
  ios: BuildRef;
  android: BuildRef;
  failures(): string[];
  lastly: LastStep;
}

export type BuildAnswer = { built?: string; builtUnder?: string; warning?: string } | { why: string };

export async function askBuild(c: NeedCtx, o: { build?: BuildRef; requireBuild?: boolean }): Promise<BuildAnswer> {
  if (o.build === undefined) return {};
  const r = await o.build.ensure(c);
  if (r.ok) {
    const builtUnder = o.build.builtUnder?.();
    return { built: o.build.built(), ...(builtUnder !== undefined && { builtUnder }), ...(r.warning !== undefined && { warning: r.warning }) };
  }
  if (o.requireBuild === true) return { why: `this run's build failed, and the batch requires it: ${r.why}` };
  return { warning: `${r.why}; the app already installed is used` };
}

export interface DeviceCheck<T> {
  open(): Promise<Opened<T> & { warning?: string | undefined }>;
  installWord: string;
  install(device: T, built: string): Promise<CallResult>;
  cells(device: T): Promise<{ how: string } | { why: string }>;
  describe(device: T): string;
}

export async function checkDevice<T>(c: NeedCtx, o: { build?: BuildRef; requireBuild?: boolean }, d: DeviceCheck<T>): Promise<NeedResult> {
  const opened = await d.open();
  if (!opened.ok) return opened;
  const device = opened.value;
  const asked = await askBuild(c, o);
  if ('why' in asked) return { ok: false, why: asked.why };
  if (asked.built !== undefined) {
    const r = await d.install(device, asked.built);
    if (failedCall(r)) return { ok: false, why: `this run's build not installed (${d.installWord}: ${exitText(r)})` };
  }
  const cells = await d.cells(device);
  if ('why' in cells) return { ok: false, why: `${cells.why} ${RERUN_HINT}` };
  const how = `${d.describe(device)}; ${installedText(asked)}; ${cells.how}`;
  const warnings = [opened.warning, asked.warning].filter((w) => w !== undefined);
  return warnings.length === 0 ? { ok: true, how } : { ok: true, how, warning: warnings.join('; ') };
}

const installedText = (a: { built?: string; builtUnder?: string }): string => {
  if (a.built === undefined) return NOT_REBUILT;
  return a.builtUnder === undefined ? REBUILT : `${REBUILT} under ${a.builtUnder}`;
};

export interface GradleCall {
  gradlew: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  log: string;
}

const gradleStop = (run: Run, g: GradleCall): Promise<CallResult> => run(g.gradlew, ['--stop'], { secs: GRADLE_STOP_SECS, cwd: g.cwd, env: g.env, log: g.log });

export const failedText = (what: string, r: CallResult, log: string): string => `${what} (${r.timedOut ? `past its bound, exit ${r.code} — its process group ended` : exitText(r)}; ${log})`;

export type GradleBuilt = { ok: true; jdk: string; warning?: string } | { ok: false; why: string };

export interface GradleProject {
  build(c: NeedCtx, env?: NodeJS.ProcessEnv): Promise<GradleBuilt>;
  lastly: LastStep;
}

/** Each project stops its own daemon: `--stop` reaches only its Gradle's version. */
export function gradleProject(o: { name: string; dir: string; args: readonly string[]; log: string; failed: string; secs: number; jvms: readonly string[] }): GradleProject {
  let gradle: { call: GradleCall; why: string } | undefined;
  return {
    async build(c, env = {}) {
      // java_home finds no JDK inside the agent's sandbox, hence `jvms`.
      const checked = await jdk17Of({
        javaHomeEnv: c.config.env.JAVA_HOME,
        javaHome: () => c.bounded(JAVA_HOME, ['-v', '17'], { secs: JAVA_HOME_SECS }),
        jvms: o.jvms,
        list: (d) => c.fs.list(d),
        release: (home) => c.fs.read(join(home, 'release')),
        javac: (home) => c.fs.exists(join(home, 'bin', 'javac')),
      });
      if ('why' in checked) return { ok: false, why: checked.why };
      const cwd = join(c.config.repo, o.dir);
      const log = join(c.labDir, o.log);
      const call: GradleCall = {
        gradlew: join(cwd, 'gradlew'),
        cwd,
        env: { ...c.config.env, ...env, JAVA_HOME: checked.home, ...(c.config.androidHome !== undefined && { ANDROID_HOME: c.config.androidHome }) },
        log,
      };
      gradle = { call, why: 'its build was cut short' };
      const build = await c.bounded(call.gradlew, ['--console=plain', ...o.args], { secs: o.secs, cwd, env: call.env, log });
      // The Gradle daemon leaves the call's group by design, so ending the group does not end it.
      const stop = await gradleStop(c.bounded, call);
      // Only a stop that succeeded clears it: else the daemon is left to the last step.
      gradle = failedCall(stop) ? { call, why: `its --stop failed: ${exitText(stop)}` } : undefined;
      if (failedCall(stop)) c.step('WARN', `${o.name}: gradlew --stop: ${exitText(stop)} — the Gradle daemon may still be running`);
      if (failedCall(build)) return { ok: false, why: failedText(o.failed, build, log) };
      return { ok: true, jdk: jdkLine(checked), ...(checked.warning !== undefined && { warning: checked.warning }) };
    },
    async lastly({ run, step }) {
      if (gradle === undefined) return;
      const stop = await gradleStop(run, gradle.call);
      if (failedCall(stop)) step('WARN', `${o.name}: gradlew --stop at the run's end: ${exitText(stop)} — the Gradle daemon may still be running`);
      else step('NOTE', `${o.name}: the Gradle daemon stopped at the run's end (${gradle.why})`);
    },
  };
}

export async function staleCatalog(c: NeedCtx): Promise<string | undefined> {
  const log = join(c.labDir, 'catalog-check.log');
  const r = await c.bounded(process.execPath, ['--import', 'tsx', join(c.config.repo, 'scripts/truth/catalog.ts'), '--check'], { secs: CATALOG_SECS, cwd: c.config.repo, log });
  return failedCall(r) ? `${failedText(`main's cells.json is stale or unchecked (catalog --check)`, r, log)} — nothing built` : undefined;
}

const catalogText = (c: NeedCtx): string | undefined => c.fs.read(join(c.config.repo, CATALOG_PATH));

export async function buildIosApp(c: NeedCtx, o: { destination: string; secs: number }): Promise<Opened<string>> {
  const cwd = join(c.config.repo, 'fixtures/apps/ios');
  const log = join(c.labDir, 'ios-build.log');
  const gen = await c.bounded('xcodegen', ['generate'], { secs: CATALOG_SECS, cwd, log });
  if (gen.code === 127) return { ok: false, why: 'xcodegen not found (brew install xcodegen)' };
  if (failedCall(gen)) return { ok: false, why: failedText('xcodegen generate failed', gen, log) };
  const build = await c.bounded('xcodebuild', ['-scheme', 'AveriLab', '-destination', o.destination, '-derivedDataPath', 'build', 'build'], { secs: o.secs, cwd, log });
  if (failedCall(build)) return { ok: false, why: failedText('the iOS build failed', build, log) };
  const app = join(c.config.repo, IOS_APP_PATH);
  const why = cellsWhy(c.fs.read(join(app, 'cells.json')), catalogText(c), 'the built app');
  return why === undefined ? { ok: true, value: app } : { ok: false, why };
}

export const iosBuiltText = (app: string): string => `built from the checkout under test (${nameInLine(app)}); its cells.json main's`;

export function labBuild(o: { secs?: number; jvms?: readonly string[] } = {}): LabBuild {
  const secs = o.secs ?? BUILD_SECS;
  const jvms = o.jvms ?? jvmDirs(homedir());
  let catalog: Promise<string | undefined> | undefined;
  const built: { ios?: string; android?: string } = {};
  const failed = new Map<string, string>();
  const gradle = gradleProject({ name: 'lab android', dir: 'fixtures/apps/android', args: ['assembleDebug'], log: 'android-build.log', failed: 'the Android build failed', secs, jvms });
  let jdk: string | undefined;
  const catalogFresh = (c: NeedCtx): Promise<string | undefined> => (catalog ??= staleCatalog(c));

  const ios = async (c: NeedCtx): Promise<NeedResult> => {
    const stale = await catalogFresh(c);
    if (stale !== undefined) return { ok: false, why: stale };
    const udid = c.config.udid;
    if (udid === undefined) return { ok: false, why: `${NO_UDID}: the iOS build names its destination` };
    if (isDeviceCheckSimulator(udid)) return { ok: false, why: `${udid} is the device-check simulator: never a build's destination` };
    const app = await buildIosApp(c, { destination: `id=${udid}`, secs });
    if (!app.ok) return app;
    built.ios = app.value;
    return { ok: true, how: iosBuiltText(app.value) };
  };

  const android = async (c: NeedCtx): Promise<NeedResult> => {
    const stale = await catalogFresh(c);
    if (stale !== undefined) return { ok: false, why: stale };
    const build = await gradle.build(c);
    if (!build.ok) return build;
    const apk = join(c.config.repo, APK_PATH);
    if (!c.fs.exists(apk)) return { ok: false, why: `the Android build exited 0 but left no APK at ${nameInLine(apk)}` };
    const cells = await c.bounded('unzip', ['-p', apk, CELLS_ENTRY], { secs: UNZIP_SECS });
    const why = cellsWhy(failedCall(cells) ? undefined : cells.out, catalogText(c), 'the built APK');
    if (why !== undefined) return { ok: false, why };
    built.android = apk;
    jdk = build.jdk;
    const how = `built from the checkout under test (${nameInLine(apk)}) under ${jdk}; its ${CELLS_ENTRY} main's; the Gradle daemon stopped`;
    return build.warning === undefined ? { ok: true, how } : { ok: true, how, warning: build.warning };
  };

  const stillThere = (product: () => string | undefined) => async (c: NeedCtx): Promise<NeedResult> => {
    const p = product();
    if (p === undefined) return { ok: false, why: "this run's build is gone (none)" };
    return c.fs.exists(p) ? { ok: true, how: `${nameInLine(p)} still there` } : { ok: false, why: `this run's build is gone (${nameInLine(p)})` };
  };
  /** A met build's warning goes to its first asker only, so that the SUMMARY never says it twice. */
  const once = (need: string, build: (c: NeedCtx) => Promise<NeedResult>) => {
    let run: Promise<NeedResult> | undefined;
    let said = false;
    return async (c: NeedCtx): Promise<NeedResult> => {
      const r = await (run ??= build(c).then((r) => {
        if (!r.ok) failed.set(need, r.why);
        return r;
      }));
      if (!r.ok) return r;
      const first = !said;
      said = true;
      return first ? r : { ok: true, how: r.how };
    };
  };
  const iosOnce = once(IOS_BUILD_NEED, ios);
  const androidOnce = once(ANDROID_BUILD_NEED, android);
  return {
    needs: {
      [IOS_BUILD_NEED]: { check: iosOnce, alive: stillThere(() => built.ios) },
      [ANDROID_BUILD_NEED]: { check: androidOnce, alive: stillThere(() => built.android) },
    },
    ios: { ensure: iosOnce, built: () => built.ios },
    android: { ensure: androidOnce, built: () => built.android, builtUnder: () => jdk },
    failures: () => [...failed].map(([need, why]) => `${need}: ${why}`),
    lastly: gradle.lastly,
  };
}

export function labBlock(needs: readonly Need[], o: { build?: Pick<LabBuild, 'failures'> } = {}): Block {
  return {
    id: LAB_BLOCK,
    label: 'lab check',
    needs,
    noRecords: true,
    run: async (ctx) => {
      // A device need is met on the app already installed when its build failed: never "every lab need met".
      const failed = o.build?.failures() ?? [];
      if (failed.length > 0) return ctx.verdict('WARN', `the lab devices checked, but this run's build failed (${failed.join('; ')}): the app already installed is used`);
      ctx.verdict('PASS', `every lab need met: ${needs.join(', ')} (each one's LAB line above)`);
    },
  };
}
