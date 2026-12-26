import { dirname, join } from 'node:path';
import { isMain } from '../../is-main.js';
import { LAB_APP } from '../lab-device.js';
import { LEFT, MEASURE_RECORDS } from '../measure-records.js';
import { FOCUS_LEG, FOCUS_SECS } from '../measure-focus.js';
import { PAIR_LEG, PAIR_SECS } from '../measure-pair.js';
import { WDA_LEGS, type WdaLeg } from '../measure-wda.js';
import { endWda, MEASURE_WDA_PORT, registryUdids, ScratchSims, SCRATCH_PREFIX, listedSims } from '../scratch-sims.js';
import type { LabApp } from '../schema.js';
import type { Run } from './bounded.js';
import { siblingDir } from './lab-a41-ios.js';
import { BUILD_SECS, buildIosApp, IOS_APP_PATH, iosBuiltText, staleCatalog } from './lab-build.js';
import { CATALOG_PATH } from './lab-lines.js';
import { runBatch, type Block, type NeedCtx, type NeedSpec } from './runner.js';
import { configOf, type NeedResult } from './runner-lines.js';
import { selectBlocks } from './select.js';
import { standingExitOf, type StandingExit, type StandingOptions } from './standing.js';
import { exitText, failedCall, parseVerdictLine } from './words.js';

/**
 * The owner's iOS measurement: one command, run once outside the agent's sandbox (which refuses the unix sockets idb
 * and WebDriverAgent need), for rows of docs/plans/2026-10-30-performance-backlog.md. Each leg is a block of its own,
 * and one that fails stops no other:
 *
 * - `a188`, `a192`: scripts/truth/measure-ios.ts's legs on a fresh iPhone 17, native and React Native cells;
 * - `a219-…`: its leg on a fresh simulator of each device (MEASURED_DEVICES), a block a device;
 * - `a230`: scripts/truth/capture.ts over the React Native cells rn-wrapper and rn-row — SKIP while the checkout's
 *   catalog has none (their branch not merged);
 * - `a245`: its leg on that iPhone 17, the native app's nested-controls;
 * - `a243-…`: its leg on a fresh simulator of each device (TOP_DEVICES), a block a device;
 * - `a252-actions`, `a252-idle`: scripts/truth/measure-wda.ts's, on that iPhone 17 and the native app: about 5 and 7
 *   minutes, the second up to 14 when many places seem to wait; bounded at 8 and 15, the builds before them aside;
 * - `a253-pair`: scripts/truth/measure-pair.ts's, on that iPhone 17 and the native app: about 13 minutes, bounded at 20;
 * - `a259`: scripts/truth/measure-focus.ts's, on that iPhone 17 and the native app: about 21 minutes, bounded at 30;
 * - `records`: every leg's folder scrubbed into a folder of its own (scripts/truth/measure-records.ts#MEASURE_RECORDS).
 *
 * Before them, `builds`: the native lab app, then idb and WebDriverAgent tried with it on the first simulator (which
 * builds the lab's WebDriverAgent when there is none), then the long React Native build. Where the two do not work,
 * nothing more is built or measured. A leg that fails has its simulator's WebDriverAgent ended before the next one.
 *
 * It takes no simulator from its caller: scripts/truth/scratch-sims.ts creates each, named for this run, and the run's
 * last step deletes whatever carries that name, on a Ctrl-C too. WebDriverAgent runs on MEASURE_WDA_PORT, so neither
 * device-check's nor the lab's is met. Of idb it ends only its own simulators' companions and entries, and it says so
 * if another simulator's entry went missing meanwhile.
 *
 *     npm run truth:measure:ios -- --out <dir outside the checkout>
 *
 * `ONLY=a188` runs that leg and `records`, `ONLY=a219` or `ONLY=a243` every device's, `ONLY=a219-iphone-air` one's,
 * `ONLY=a252` both of A252's;
 * `ONLY=builds` leaves all built for a later run, its one simulator deleted. On main as committed (the checkout
 * precondition). Exit 0: every block PASSed, or SKIPped for its reason; 1 a FAIL; 2 refused; 3 unproven (`a243`,
 * `a245`, A252's, A253's and A259's when they cannot tell); 130 interrupted.
 */

/**
 * A219's devices: the block and its record's folder (`leg`), the simctl device type, and whether the drags run there or
 * its insets are read alone.
 */
export const MEASURED_DEVICES = [
  { leg: 'a219-iphone-17', model: 'iPhone 17', type: 'iPhone-17', drags: true },
  { leg: 'a219-iphone-air', model: 'iPhone Air', type: 'iPhone-Air', drags: true },
  { leg: 'a219-ipad-pro-11', model: 'iPad Pro 11-inch (M5)', type: 'iPad-Pro-11-inch-M5-12GB', drags: true },
  { leg: 'a219-ipad-mini', model: 'iPad mini (A17 Pro)', type: 'iPad-mini-A17-Pro', drags: false },
] as const;
/**
 * A243's devices: the two iPads whose insets A219 read, upright too, and an iPhone, which draws no status bar on its side
 * (upright its Dynamic Island takes the middle).
 */
export const TOP_DEVICES = [
  { leg: 'a243-ipad-mini', model: 'iPad mini (A17 Pro)', type: 'iPad-mini-A17-Pro', upright: true },
  { leg: 'a243-ipad-pro-11', model: 'iPad Pro 11-inch (M5)', type: 'iPad-Pro-11-inch-M5-12GB', upright: true },
  { leg: 'a243-iphone-17', model: 'iPhone 17', type: 'iPhone-17', upright: false },
] as const;
/** The rows of several blocks, a block a device or a question: the row's name in ONLY stands for them all. */
const ROWS = { a219: MEASURED_DEVICES.map((d) => d.leg), a243: TOP_DEVICES.map((d) => d.leg), a252: Object.keys(WDA_LEGS) as WdaLeg[] } as const;
const legsOf = (name: string): readonly string[] => (name in ROWS ? ROWS[name as keyof typeof ROWS] : [name]);
const typeId = (type: string): string => `com.apple.CoreSimulator.SimDeviceType.${type}`;

export const RN_CELLS = ['rn-wrapper', 'rn-row'] as const;
export const RN_APP_PATH = 'fixtures/apps/rn/ios/build/dd/Build/Products/Release-iphonesimulator/AveriLabRN.app';
export const LEGS: readonly string[] = ['a188', 'a192', ...ROWS.a219, 'a230', 'a245', ...ROWS.a243, ...ROWS.a252, PAIR_LEG, FOCUS_LEG];
export const MEASURE_BLOCK_IDS: readonly string[] = ['builds', ...LEGS, 'records'];
/**
 * Bounds in seconds: about three times a leg's expected length; `drivers` holds WebDriverAgent's first build too
 * (src/adapters/wda.ts gives it 10 minutes), and `a243` every point asked twice with the cell launched again each time:
 * a leg cut short leaves no answer, but for A259's, which leaves what its last trial made it. A252's, A253's and A259's end themselves at their own bound
 * (measure-wda.ts#WDA_LEGS, measure-pair.ts#PAIR_SECS, measure-focus.ts#FOCUS_SECS): A252's here is past it by one build
 * and one start, the others', which build nothing, by one start.
 */
const LEG_SECS = { drivers: 1500, a188: 600, a192: 900, a219: 900, a230: 900, a245: 600, a243: 1800, 'a252-actions': WDA_LEGS['a252-actions'].secs + 240, 'a252-idle': WDA_LEGS['a252-idle'].secs + 120, [PAIR_LEG]: PAIR_SECS + 120, [FOCUS_LEG]: FOCUS_SECS + 120 } as const;
const NODE_MAJOR = 22;

const IPHONE = 'iphone';
const NATIVE_BUILD = 'native-build';
/** Any simulator: the devices measured are not all there when the app is built. */
const ANY_SIMULATOR = 'generic/platform=iOS Simulator';

const tsx = (repo: string, script: string): string[] => ['--import', 'tsx', join(repo, 'scripts/truth', script)];

/**
 * The steps that build the React Native app, in order, each a command and its folder in the checkout. npm's and
 * CocoaPods' installs are left out when what they install is there.
 */
export function rnBuildSteps(has: (path: string) => boolean, same: (a: string, b: string) => boolean): { cmd: string; args: string[]; cwd: string }[] {
  const cwd = 'fixtures/apps/rn';
  const ios = `${cwd}/ios`;
  const release = ['-workspace', 'AveriLabRN.xcworkspace', '-scheme', 'AveriLabRN', '-configuration', 'Release', '-sdk', 'iphonesimulator', '-destination', ANY_SIMULATOR];
  return [
    ...(has(`${cwd}/node_modules/react-native/package.json`) ? [] : [{ cmd: 'npm', args: ['ci'], cwd }]),
    ...(same(`${ios}/Podfile.lock`, `${ios}/Pods/Manifest.lock`) ? [] : [{ cmd: 'pod', args: ['install'], cwd: ios }]),
    { cmd: 'xcodebuild', args: [...release, '-derivedDataPath', 'build/dd', 'CODE_SIGNING_ALLOWED=NO', 'build'], cwd: ios },
  ];
}

type Build = (c: NeedCtx) => Promise<NeedResult>;

const buildNative: Build = async (c) => {
  const stale = await staleCatalog(c);
  if (stale !== undefined) return { ok: false, why: stale };
  const app = await buildIosApp(c, { destination: ANY_SIMULATOR, secs: BUILD_SECS });
  return app.ok ? { ok: true, how: iosBuiltText(app.value) } : app;
};

const buildReactNative: Build = async (c) => {
  if (Number(process.versions.node.split('.')[0]) < NODE_MAJOR) return { ok: false, why: `node ${process.versions.node}: the React Native app builds under node ${NODE_MAJOR} or newer — put one first on PATH` };
  const at = (path: string) => join(c.config.repo, path);
  const read = (path: string) => c.fs.read(at(path));
  const log = join(c.labDir, 'rn-build.log');
  // This node first: React Native's build phases find theirs on PATH; and CocoaPods needs a UTF-8 locale.
  const env = { ...c.config.env, PATH: `${dirname(process.execPath)}:${c.config.env.PATH ?? ''}`, LANG: 'en_US.UTF-8' };
  for (const s of rnBuildSteps((p) => c.fs.exists(at(p)), (a, b) => read(a) !== undefined && read(a) === read(b))) {
    c.step('NOTE', `rn-build: ${s.cmd} ${s.args[0]}`);
    const r = await c.bounded(s.cmd, s.args, { secs: BUILD_SECS, cwd: at(s.cwd), env, log });
    if (failedCall(r)) return { ok: false, why: `${s.cmd} ${s.args[0]}: ${exitText(r)} (${log})` };
  }
  if (!c.fs.exists(at(RN_APP_PATH))) return { ok: false, why: `the build left no ${RN_APP_PATH} (${log})` };
  return { ok: true, how: `built from the checkout under test (${RN_APP_PATH})` };
};

/** Each lab app: its product in the checkout and what builds it. */
const APPS: Record<LabApp, { path: string; build: Build }> = {
  native: { path: IOS_APP_PATH, build: buildNative },
  'react-native': { path: RN_APP_PATH, build: buildReactNative },
};

/** A build run once for the run, whoever asks first. */
function once(build: Build): Build {
  let run: Promise<NeedResult> | undefined;
  return (c) => (run ??= build(c));
}

/** A leg's readings, apart from the block's own files. */
const legDir = (blockDir: string): string => join(blockDir, 'readings');

export async function labMeasureIos(o: StandingOptions): Promise<StandingExit> {
  const named = o.env.ONLY?.split(/[\s,]+/).flatMap(legsOf);
  // A leg asked for alone keeps its record too.
  const only = (named?.some((n) => LEGS.includes(n)) ? [...named, 'records'] : named)?.join(',');
  const config = configOf(o.argv, only === undefined ? o.env : { ...o.env, ONLY: only }, o.repo);
  const selected = selectBlocks(MEASURE_BLOCK_IDS, only);
  const wanted = selected.ok ? selected.wanted : [];
  const sims = new ScratchSims(`${(o.io?.clock ?? (() => new Date()))().toISOString().replace(/\D/g, '')}-${o.io?.pid ?? process.pid}`, o.wait);
  const registry = registryUdids();
  const builds: Record<LabApp, Build> = { native: once(APPS.native.build), 'react-native': once(APPS['react-native'].build) };
  let iphone: string | undefined;

  /** The app of this run's build put on `udid`; why not. */
  const install = async (c: NeedCtx, udid: string, app: LabApp): Promise<string | undefined> => {
    const built = await builds[app](c);
    if (!built.ok) return built.why;
    const r = await c.bounded('xcrun', ['simctl', 'install', udid, join(c.config.repo, APPS[app].path)]);
    return failedCall(r) ? `simctl install ${LAB_APP[app].name}: ${exitText(r)}` : undefined;
  };
  const make = async (run: Run, model: string, type: string) => {
    const made = await sims.make(run, model, typeId(type));
    // A fresh simulator's first keyboard comes under a one-time introduction to slide-typing: said as seen.
    if (made.ok) await run('xcrun', ['simctl', 'spawn', made.udid, 'defaults', 'write', 'com.apple.keyboard.preferences', 'DidShowContinuousPathIntroduction', '-bool', 'true']);
    return made;
  };

  /** A leg's script run on `udid`: why it is not whole, or undefined. Failed, its WebDriverAgent is ended. */
  const script = async (c: NeedCtx, udid: string, args: readonly string[], secs: number, log: string): Promise<string | undefined> => {
    const r = await c.bounded(process.execPath, args, { secs, cwd: c.config.repo, log });
    if (!failedCall(r)) return undefined;
    const held = await endWda(c.bounded, udid, o.wait);
    return `${exitText(r)} (${log})${held === undefined ? '' : `; ${held}`}`;
  };

  /** What a leg's answer.json says; nothing when it was cut short before or in its writing: the exit says the rest. */
  const answerIn = (c: Pick<NeedCtx, 'fs'>, dir: string): { missing?: string[]; said?: string; wrong?: string } => {
    try {
      return JSON.parse(c.fs.read(join(legDir(dir), 'answer.json')) ?? '{}') as ReturnType<typeof answerIn>;
    } catch {
      return {};
    }
  };

  /** measure-ios.ts run for one leg: why it is not whole, or undefined. */
  const probe = async (c: NeedCtx, dir: string, leg: keyof typeof LEG_SECS, udid: string, extra: readonly string[] = []): Promise<string | undefined> => {
    const out = legDir(dir);
    const why = await script(c, udid, [...tsx(c.config.repo, 'measure-ios.ts'), '--leg', leg, '--udid', udid, '--out', out, ...extra], LEG_SECS[leg], join(dir, `${leg}.log`));
    if (why === undefined) return undefined;
    const { missing = [] } = answerIn(c, dir);
    return `${missing.length > 0 ? `missing ${missing.length}, first: ${missing[0].replace(/[\r\n]+/g, ' ')}; ` : ''}${why}`;
  };

  const needs: Record<string, NeedSpec> = {
    [NATIVE_BUILD]: { check: builds.native, alive: builds.native },
    [IPHONE]: {
      async check(c) {
        // The runner asks every need of a block, a failed one before it or not: no simulator for an app that is not there.
        const app = await builds.native(c);
        if (!app.ok) return app;
        const made = await make(c.bounded, 'iPhone 17', 'iPhone-17');
        if (!made.ok) return made;
        iphone = made.udid;
        const why = (await install(c, iphone, 'native')) ?? (await probe(c, c.labDir, 'drivers', iphone));
        return why === undefined ? { ok: true, how: `${made.name} created and booted; idb and WebDriverAgent read the lab app` } : { ok: false, why: `idb and WebDriverAgent tried on ${made.name}: ${why}` };
      },
      async alive(c) {
        const r = await c.bounded('xcrun', ['simctl', 'bootstatus', iphone!]);
        return failedCall(r) ? { ok: false, why: `simctl bootstatus: ${exitText(r)}` } : { ok: true, how: 'booted' };
      },
    },
  };

  /** A leg over both apps: the native cells needed, React Native's as far as that app builds. */
  const appsLeg = (id: 'a188' | 'a192', what: string): Block => ({
    id,
    label: `${id} verdict`,
    needs: [NATIVE_BUILD, IPHONE],
    noRecords: true,
    async run(ctx) {
      const whys: string[] = [];
      const apps: LabApp[] = [];
      const unbuilt: LabApp[] = [];
      for (const app of ['native', 'react-native'] as const) {
        const why = await install(ctx, iphone!, app);
        if (why === undefined) apps.push(app);
        else {
          unbuilt.push(app);
          whys.push(`${app}: ${why}`);
        }
      }
      if (apps.length > 0) {
        const why = await probe(ctx, ctx.dir, id, iphone!, ['--apps', apps.join(','), ...(unbuilt.length > 0 ? ['--unbuilt', unbuilt.join(',')] : [])]);
        if (why !== undefined) whys.push(why);
      }
      ctx.verdict(whys.length === 0 ? 'PASS' : 'FAIL', whys.length === 0 ? `${what}: ${join(legDir(ctx.dir), 'answer.json')}` : whys.join('; '));
    },
  });

  /** A leg on a fresh simulator of `d`, deleted after it. `unmeasured`: the verdict when it is not whole. */
  const deviceLeg = (d: { leg: string; model: string; type: string }, leg: 'a219' | 'a243', extra: readonly string[], what: string, unmeasured: 'FAIL' | 'INCONCLUSIVE'): Block => ({
    id: d.leg,
    label: `${d.leg} verdict`,
    needs: [NATIVE_BUILD, IPHONE],
    noRecords: true,
    async run(ctx) {
      const made = await make(ctx.bounded, d.model, d.type);
      const why = made.ok ? ((await install(ctx, made.udid, 'native')) ?? (await probe(ctx, ctx.dir, leg, made.udid, extra))) : made.why;
      ctx.verdict(why === undefined ? 'PASS' : unmeasured, why ?? `${d.model} ${what}: ${join(legDir(ctx.dir), 'answer.json')}`);
      if (!made.ok) return;
      const { whys } = await sims.end(ctx.bounded, made.udid);
      if (whys.length > 0) ctx.step('WARN', `${d.leg}: its simulator's end: ${whys.join('; ')}`);
    },
  });
  const a219 = MEASURED_DEVICES.map((d) => deviceLeg(d, 'a219', d.drags ? [] : ['--no-drags'], `measured${d.drags ? '' : ', insets only, no drags'}`, 'FAIL'));
  const a243 = TOP_DEVICES.map((d) => deviceLeg(d, 'a243', d.upright ? [] : ['--no-upright'], `tapped at its top${d.upright ? ', upright and sideways' : ', sideways'}`, 'INCONCLUSIVE'));

  const a245: Block = {
    id: 'a245',
    label: 'a245 verdict',
    needs: [NATIVE_BUILD, IPHONE],
    noRecords: true,
    async run(ctx) {
      const why = (await install(ctx, iphone!, 'native')) ?? (await probe(ctx, ctx.dir, 'a245', iphone!));
      ctx.verdict(why === undefined ? 'PASS' : 'INCONCLUSIVE', why ?? `every nested row tapped: ${join(legDir(ctx.dir), 'answer.json')}`);
    },
  };

  /** Where A252's legs copy and build WebDriverAgent, a folder each: removed by the leg, and at the run's end if it was cut short. */
  const wdaWorks: string[] = [];
  const a252 = ROWS.a252.map((leg): Block => ({
    id: leg,
    label: `${leg} verdict`,
    needs: [NATIVE_BUILD, IPHONE],
    noRecords: true,
    async run(ctx) {
      const wdaWork = join(ctx.dir, 'wda-work');
      wdaWorks.push(wdaWork);
      const why = (await install(ctx, iphone!, 'native')) ?? (await probe(ctx, ctx.dir, leg, iphone!, ['--work', wdaWork]));
      const { said, wrong } = answerIn(ctx, ctx.dir);
      const at = `${said ?? 'nothing was told'} (${join(legDir(ctx.dir), 'answer.json')})`;
      if (wrong !== undefined) return ctx.verdict('FAIL', `${wrong}; ${at}`);
      ctx.verdict(why === undefined ? 'PASS' : 'INCONCLUSIVE', why === undefined ? at : `${why}${said === undefined ? '' : `; as far as read: ${said}`}`);
    },
  }));

  /** A leg on the native app that says its answer, whichever it is: PASS when it is whole. */
  const saidLeg = (leg: typeof PAIR_LEG | typeof FOCUS_LEG): Block => ({
    id: leg,
    label: `${leg} verdict`,
    needs: [NATIVE_BUILD, IPHONE],
    noRecords: true,
    async run(ctx) {
      const why = (await install(ctx, iphone!, 'native')) ?? (await probe(ctx, ctx.dir, leg, iphone!));
      const { said } = answerIn(ctx, ctx.dir);
      const at = `${said ?? 'nothing was told'} (${join(legDir(ctx.dir), 'answer.json')})`;
      ctx.verdict(why === undefined ? 'PASS' : 'INCONCLUSIVE', why === undefined ? at : `${why}${said === undefined ? '' : `; as far as read: ${said}`}`);
    },
  });

  const a230: Block = {
    id: 'a230',
    label: 'a230 verdict',
    needs: [NATIVE_BUILD, IPHONE],
    noRecords: true,
    async run(ctx) {
      const catalog = JSON.parse(ctx.fs.read(join(ctx.config.repo, CATALOG_PATH)) ?? '{"cells":[]}') as { cells: { id: string }[] };
      const absent = RN_CELLS.filter((id) => !catalog.cells.some((c) => c.id === id));
      if (absent.length > 0) return ctx.verdict('SKIP', `the catalog has no ${absent.join(', ')}: merge backlog A230's branch, then run ONLY=a230`);
      const unfit = await install(ctx, iphone!, 'react-native');
      if (unfit !== undefined) return ctx.verdict('FAIL', unfit);
      const dir = legDir(ctx.dir);
      const args = ['--udid', iphone!, '--app', 'react-native', '--cells', RN_CELLS.join(','), '--wda-port', String(MEASURE_WDA_PORT), '--out', dir];
      const why = await script(ctx, iphone!, [...tsx(ctx.config.repo, 'capture.ts'), ...args], LEG_SECS.a230, join(ctx.dir, 'capture.log'));
      if (why !== undefined) return ctx.verdict('FAIL', `capture.ts: ${why}`);
      // Each target of these cells is identified by its cell: a tree without one is of another screen.
      const off = RN_CELLS.flatMap((cell) => ['wda', 'idb'].map((t) => [cell, `${cell}.${t}.json`])).filter(([cell, file]) => !ctx.fs.read(join(dir, file))?.includes(`lab.${cell}.`)).map(([, file]) => file);
      ctx.verdict(off.length === 0 ? 'PASS' : 'FAIL', off.length === 0 ? `${RN_CELLS.join(' and ')} captured: ${dir}` : `the captured trees do not show their cell: ${off.join(', ')} (${dir})`);
    },
  };

  const records: Block = {
    id: 'records',
    label: 'records verdict',
    needs: [],
    noRecords: true,
    async run(ctx) {
      const legs = LEGS.filter((l) => wanted.includes(l)).map((l) => `${l}=${legDir(siblingDir(ctx.dir, l))}`);
      const r = await ctx.bounded(process.execPath, [...tsx(ctx.config.repo, 'measure-records.ts'), '--to', join(ctx.config.repo, MEASURE_RECORDS), ...legs], { secs: 60, cwd: ctx.config.repo });
      if (failedCall(r)) return ctx.verdict('FAIL', exitText(r));
      const said = r.out.split('\n').filter((l) => l !== '');
      const left = said.filter((l) => l.includes(LEFT));
      const kept = said.filter((l) => !left.includes(l)).join(', ') || 'none';
      if (left.length > 0) return ctx.verdict('WARN', `not replaced: ${left.join(', ')}; kept: ${kept} (${MEASURE_RECORDS})`);
      ctx.verdict('PASS', `${MEASURE_RECORDS} (${kept})`);
    },
  };

  const buildsBlock: Block = {
    id: 'builds',
    label: 'builds verdict',
    needs: [NATIVE_BUILD, IPHONE],
    noRecords: true,
    // The long build last, inside the run: a need after a failed one is asked all the same.
    async run(ctx) {
      const rn = await builds['react-native'](ctx);
      ctx.verdict(rn.ok ? 'PASS' : 'INCONCLUSIVE', rn.ok ? 'both lab apps built, idb and WebDriverAgent tried' : `React Native: ${rn.why}`);
    },
  };

  const blocks: Block[] = [buildsBlock, appsLeg('a188', 'the bare lists read'), appsLeg('a192', 'the secure fields read'), ...a219, a230, a245, ...a243, ...a252, saidLeg(PAIR_LEG), saidLeg(FOCUS_LEG), records];
  const r = await runBatch({
    name: 'lab-measure-ios',
    blocks,
    needs,
    config,
    batchReasons: config.ok && (config.config.udid ?? config.config.serial) !== undefined ? ['a device was given (--udid, --serial, or their environment variables): this batch runs on simulators it creates, and on no other'] : [],
    io: o.io,
    lastly: [
      async ({ run, step }) => {
        const { ended, whys } = await sims.end(run);
        step(whys.length === 0 ? 'NOTE' : 'WARN', `${ended} simulator(s) of this run deleted${whys.length === 0 ? '' : `; not all ended: ${whys.join('; ')}`}`);
        const left = (await listedSims(run)).filter((d) => d.name.startsWith(SCRATCH_PREFIX));
        if (left.length > 0) step('WARN', `another measurement's simulators are listed — one may be running now; one left by a run that was killed is deleted by: ${left.map((d) => `xcrun simctl delete ${d.udid}`).join('; ')}`);
        const now = registryUdids();
        const lost = (registry ?? []).filter((u) => !(now ?? []).includes(u));
        if (lost.length > 0) step('WARN', `idb's registry no longer names ${lost.join(', ')}, which it did at the start (not this run's; idb starts a companion again at the next call)`);
      },
      // After its simulator's end, which ends a build still writing there.
      async ({ run, step }) => {
        for (const work of wdaWorks) {
          const gone = await run('rm', ['-rf', work], { secs: 60 });
          if (failedCall(gone)) step('WARN', `the copies of WebDriverAgent are left: ${exitText(gone)} — by hand: rm -rf ${work}`);
        }
      },
    ],
  });
  if (!('summary' in r)) return r.exit;
  const skipped = new Set(r.summary.blocks.flatMap((b) => b.lines).map(parseVerdictLine).filter((v) => v?.verdict === 'SKIP').map((v) => v?.label));
  return standingExitOf(r.summary, blocks.filter((b) => wanted.includes(b.id) && !skipped.has(b.label)).map((b) => b.label));
}

if (isMain(import.meta.url)) process.exit(await labMeasureIos({ argv: process.argv.slice(2), env: process.env }));
