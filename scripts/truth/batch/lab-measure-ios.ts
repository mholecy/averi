import { dirname, join } from 'node:path';
import { isMain } from '../../is-main.js';
import { LAB_APP } from '../lab-device.js';
import { MEASURE_RECORDS } from '../measure-records.js';
import { endWda, MEASURE_WDA_PORT, registryUdids, ScratchSims, SCRATCH_PREFIX, listedSims } from '../scratch-sims.js';
import type { LabApp } from '../schema.js';
import type { Run } from './bounded.js';
import { siblingDir } from './lab-a41-ios.js';
import { IOS_APP_PATH } from './lab-build.js';
import { CATALOG_PATH, cellsWhy } from './lab-lines.js';
import { runBatch, type Block, type NeedCtx, type NeedSpec } from './runner.js';
import { configOf, type NeedResult } from './runner-lines.js';
import { selectBlocks } from './select.js';
import { standingExitOf, type StandingExit, type StandingOptions } from './standing.js';
import { exitText, failedCall, parseVerdictLine } from './words.js';

/**
 * The owner's iOS measurement: one command, run once outside the agent's sandbox (which refuses the unix sockets idb
 * and WebDriverAgent need), for four open backlog rows (docs/plans/2026-10-30-performance-backlog.md). Each leg is a
 * block of its own, and one that fails stops no other:
 *
 * - `a188`, `a192`: scripts/truth/measure-ios.ts's legs on a fresh iPhone 17, native and React Native cells;
 * - `a219-…`: its leg on a fresh simulator of each device (MEASURED_DEVICES), a block a device;
 * - `a230`: scripts/truth/capture.ts over the React Native cells rn-wrapper and rn-row — SKIP while the checkout's
 *   catalog has none (their branch not merged);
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
 * `ONLY=a188,records` runs those blocks, `ONLY=a219` every device's, `ONLY=a219-iphone-air` one's; `ONLY=builds` leaves
 * all built for a later run, its one simulator deleted. On main as committed (the checkout precondition). Exit 0: every
 * block PASSed, or SKIPped for its reason; 1 a FAIL; 2 refused; 3 unproven; 130 interrupted.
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
const typeId = (type: string): string => `com.apple.CoreSimulator.SimDeviceType.${type}`;

export const RN_CELLS = ['rn-wrapper', 'rn-row'] as const;
export const RN_APP_PATH = 'fixtures/apps/rn/ios/build/dd/Build/Products/Release-iphonesimulator/AveriLabRN.app';
export const LEGS: readonly string[] = ['a188', 'a192', ...MEASURED_DEVICES.map((d) => d.leg), 'a230'];
export const MEASURE_BLOCK_IDS: readonly string[] = ['builds', ...LEGS, 'records'];
/**
 * Bounds in seconds: about three times a leg's expected length, and the builds' as lab-build.ts bounds one; `drivers`
 * holds WebDriverAgent's first build too (src/adapters/wda.ts gives it 10 minutes).
 */
const LEG_SECS = { drivers: 1500, a188: 600, a192: 900, a219: 900, a230: 900 } as const;
const BUILD_SECS = 2400;
const NODE_MAJOR = 22;

const IPHONE = 'iphone';
const BUILD_NEED: Record<LabApp, string> = { native: 'native-build', 'react-native': 'rn-build' };

const tsx = (repo: string, script: string): string[] => ['--import', 'tsx', join(repo, 'scripts/truth', script)];

/**
 * The steps that build an app, in order, each a command and its folder in the checkout. npm's and CocoaPods' installs
 * are left out when what they install is there.
 */
export function buildSteps(app: LabApp, has: (path: string) => boolean, same: (a: string, b: string) => boolean): { cmd: string; args: string[]; cwd: string }[] {
  const generic = ['-destination', 'generic/platform=iOS Simulator'];
  if (app === 'native') {
    const cwd = 'fixtures/apps/ios';
    return [
      { cmd: 'xcodegen', args: ['generate'], cwd },
      { cmd: 'xcodebuild', args: ['-scheme', 'AveriLab', ...generic, '-derivedDataPath', 'build', 'build'], cwd },
    ];
  }
  const cwd = 'fixtures/apps/rn';
  const ios = `${cwd}/ios`;
  const release = ['-workspace', 'AveriLabRN.xcworkspace', '-scheme', 'AveriLabRN', '-configuration', 'Release', '-sdk', 'iphonesimulator', ...generic];
  return [
    ...(has(`${cwd}/node_modules/react-native/package.json`) ? [] : [{ cmd: 'npm', args: ['ci'], cwd }]),
    ...(same(`${ios}/Podfile.lock`, `${ios}/Pods/Manifest.lock`) ? [] : [{ cmd: 'pod', args: ['install'], cwd: ios }]),
    { cmd: 'xcodebuild', args: [...release, '-derivedDataPath', 'build/dd', 'CODE_SIGNING_ALLOWED=NO', 'build'], cwd: ios },
  ];
}

const appPath = (app: LabApp): string => (app === 'native' ? IOS_APP_PATH : RN_APP_PATH);

/** One app's build, run once for the run, whoever asks first. */
function buildOnce(app: LabApp): (c: NeedCtx) => Promise<NeedResult> {
  let run: Promise<NeedResult> | undefined;
  const build = async (c: NeedCtx): Promise<NeedResult> => {
    const { repo } = c.config;
    const read = (p: string) => c.fs.read(join(repo, p));
    if (app === 'react-native' && Number(process.versions.node.split('.')[0]) < NODE_MAJOR) return { ok: false, why: `node ${process.versions.node}: the React Native app builds under node ${NODE_MAJOR} or newer — put one first on PATH` };
    const log = join(c.labDir, `${BUILD_NEED[app]}.log`);
    // This node first: React Native's build phases find theirs on PATH; and CocoaPods needs a UTF-8 locale.
    const env = { ...c.config.env, PATH: `${dirname(process.execPath)}:${c.config.env.PATH ?? ''}`, LANG: 'en_US.UTF-8' };
    for (const s of buildSteps(app, (p) => c.fs.exists(join(repo, p)), (a, b) => read(a) !== undefined && read(a) === read(b))) {
      c.step('NOTE', `${BUILD_NEED[app]}: ${s.cmd} ${s.args[0]}`);
      const r = await c.bounded(s.cmd, s.args, { secs: BUILD_SECS, cwd: join(repo, s.cwd), env, log });
      if (failedCall(r)) return { ok: false, why: `${s.cmd} ${s.args[0]}: ${exitText(r)} (${log})` };
    }
    const built = join(repo, appPath(app));
    if (!c.fs.exists(built)) return { ok: false, why: `the build left no ${appPath(app)} (${log})` };
    const stale = app === 'native' ? cellsWhy(c.fs.read(join(built, 'cells.json')), read(CATALOG_PATH), 'the built app') : undefined;
    return stale === undefined ? { ok: true, how: `built from the checkout (${appPath(app)})` } : { ok: false, why: stale };
  };
  return (c) => (run ??= build(c));
}

/** A leg's readings, apart from the block's own files. */
const legDir = (blockDir: string): string => join(blockDir, 'readings');

export async function labMeasureIos(o: StandingOptions): Promise<StandingExit> {
  // The row's name stands for each of its devices' blocks.
  const only = o.env.ONLY?.split(/[\s,]+/).flatMap((n) => (n === 'a219' ? MEASURED_DEVICES.map((d) => d.leg) : [n])).join(',');
  const config = configOf(o.argv, only === undefined ? o.env : { ...o.env, ONLY: only }, o.repo);
  const selected = selectBlocks(MEASURE_BLOCK_IDS, only);
  const wanted = selected.ok ? selected.wanted : [];
  const sims = new ScratchSims(`${(o.io?.clock ?? (() => new Date()))().toISOString().replace(/\D/g, '')}-${o.io?.pid ?? process.pid}`, o.wait);
  const registry = registryUdids();
  const builds: Record<LabApp, (c: NeedCtx) => Promise<NeedResult>> = { native: buildOnce('native'), 'react-native': buildOnce('react-native') };
  let iphone: string | undefined;

  /** The app of this run's build put on `udid`; why not. */
  const install = async (c: NeedCtx, udid: string, app: LabApp): Promise<string | undefined> => {
    const built = await builds[app](c);
    if (!built.ok) return built.why;
    const r = await c.bounded('xcrun', ['simctl', 'install', udid, join(c.config.repo, appPath(app))]);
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

  /** measure-ios.ts run for one leg: why it is not whole, or undefined. */
  const probe = async (c: NeedCtx, dir: string, leg: keyof typeof LEG_SECS, udid: string, extra: readonly string[] = []): Promise<string | undefined> => {
    const out = legDir(dir);
    const why = await script(c, udid, [...tsx(c.config.repo, 'measure-ios.ts'), '--leg', leg, '--udid', udid, '--out', out, ...extra], LEG_SECS[leg], join(dir, `${leg}.log`));
    if (why === undefined) return undefined;
    let missing: string[] = [];
    try {
      missing = (JSON.parse(c.fs.read(join(out, 'answer.json')) ?? '{}') as { missing?: string[] }).missing ?? [];
    } catch {
      // Cut short in its writing: the exit says the rest.
    }
    return `${missing.length > 0 ? `missing ${missing.length}, first: ${missing[0].replace(/[\r\n]+/g, ' ')}; ` : ''}${why}`;
  };

  const needs: Record<string, NeedSpec> = {
    [BUILD_NEED.native]: { check: builds.native, alive: builds.native },
    [IPHONE]: {
      async check(c) {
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
    needs: [BUILD_NEED.native, IPHONE],
    noRecords: true,
    async run(ctx) {
      const whys: string[] = [];
      const apps: LabApp[] = [];
      for (const app of ['native', 'react-native'] as const) {
        const why = await install(ctx, iphone!, app);
        if (why === undefined) apps.push(app);
        else whys.push(`${app}: ${why}`);
      }
      if (apps.length > 0) {
        const why = await probe(ctx, ctx.dir, id, iphone!, ['--apps', apps.join(',')]);
        if (why !== undefined) whys.push(why);
      }
      ctx.verdict(whys.length === 0 ? 'PASS' : 'FAIL', whys.length === 0 ? `${what}: ${join(legDir(ctx.dir), 'answer.json')}` : whys.join('; '));
    },
  });

  const a219 = MEASURED_DEVICES.map((d): Block => ({
    id: d.leg,
    label: `${d.leg} verdict`,
    needs: [BUILD_NEED.native, IPHONE],
    noRecords: true,
    async run(ctx) {
      const made = await make(ctx.bounded, d.model, d.type);
      const why = made.ok ? ((await install(ctx, made.udid, 'native')) ?? (await probe(ctx, ctx.dir, 'a219', made.udid, d.drags ? [] : ['--no-drags']))) : made.why;
      ctx.verdict(why === undefined ? 'PASS' : 'FAIL', why ?? `${d.model} measured: ${join(legDir(ctx.dir), 'answer.json')}`);
      if (made.ok) await sims.end(ctx.bounded, made.udid);
    },
  }));

  const a230: Block = {
    id: 'a230',
    label: 'a230 verdict',
    needs: [BUILD_NEED.native, IPHONE],
    noRecords: true,
    async run(ctx) {
      const catalog = JSON.parse(ctx.fs.read(join(ctx.config.repo, CATALOG_PATH)) ?? '{"cells":[]}') as { cells: { id: string }[] };
      const absent = RN_CELLS.filter((id) => !catalog.cells.some((c) => c.id === id));
      if (absent.length > 0) return ctx.verdict('SKIP', `the catalog has no ${absent.join(', ')}: merge backlog A230's branch, then run ONLY=a230,records`);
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
      ctx.verdict(failedCall(r) ? 'FAIL' : 'PASS', failedCall(r) ? exitText(r) : `${MEASURE_RECORDS} (${r.out.trim().split('\n').join(', ') || 'no leg left a reading'})`);
    },
  };

  const buildsBlock: Block = {
    id: 'builds',
    label: 'builds verdict',
    needs: [BUILD_NEED.native, IPHONE],
    noRecords: true,
    // The long build last, inside the run: a need after a failed one is asked all the same.
    async run(ctx) {
      const rn = await builds['react-native'](ctx);
      ctx.verdict(rn.ok ? 'PASS' : 'INCONCLUSIVE', rn.ok ? 'both lab apps built, idb and WebDriverAgent tried' : `React Native: ${rn.why}`);
    },
  };

  const blocks: Block[] = [buildsBlock, appsLeg('a188', 'the bare lists read'), appsLeg('a192', 'the secure fields read'), ...a219, a230, records];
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
        step(whys.length === 0 ? 'NOTE' : 'WARN', `${ended} simulator(s) of this run deleted${whys.length === 0 ? '' : `; left: ${whys.join('; ')}`}`);
        const left = (await listedSims(run)).filter((d) => d.name.startsWith(SCRATCH_PREFIX));
        if (left.length > 0) step('WARN', `another measurement's simulators are listed — one may be running now; one left by a run that was killed is deleted by: ${left.map((d) => `xcrun simctl delete ${d.udid}`).join('; ')}`);
        const now = registryUdids();
        const lost = (registry ?? []).filter((u) => !(now ?? []).includes(u));
        if (lost.length > 0) step('WARN', `idb's registry no longer names ${lost.join(', ')}, which it did at the start (not this run's; idb starts a companion again at the next call)`);
      },
    ],
  });
  if (!('summary' in r)) return r.exit;
  const skipped = new Set(r.summary.blocks.flatMap((b) => b.lines).map(parseVerdictLine).filter((v) => v?.verdict === 'SKIP').map((v) => v?.label));
  return standingExitOf(r.summary, blocks.filter((b) => wanted.includes(b.id) && !skipped.has(b.label)).map((b) => b.label));
}

if (isMain(import.meta.url)) process.exit(await labMeasureIos({ argv: process.argv.slice(2), env: process.env }));
