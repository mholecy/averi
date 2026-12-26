import { mkdir, rm, writeFile } from 'node:fs/promises';
import { cpus, loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_IOS_TREE_SOURCE, IOS_TREE_SOURCE_SETTINGS, type IosTreeSourceSetting } from '../../src/adapters/ios-node.js';
import type { Platform } from '../../src/adapters/types.js';
import { errorMessage } from '../../src/util/error-message.js';
import { refuseStaleApps } from '../truth/installed-apps.js';
import { AndroidLab, IosLab, LAB_APP, LAB_AVDS, LAB_WDA_PORT } from '../truth/lab-device.js';
import { firstLine, isError } from '../truth/replies.js';
import { parseLabApp, type LabApp } from '../truth/schema.js';
import { installRecorder, Recorder } from './instrument.js';
import { averiServer, commitOf, uncleanWarning } from './session.js';
import { fmtMs, reportTable } from './report.js';
import { autoFellBack, configOf, selectScenarios, toolArgs, type Scenario, type Setup, type Target } from './scenarios.js';
import {
  breakdown,
  measure,
  overallStalls,
  scenarioStalls,
  summarize,
  type Breakdown,
  type Measured,
  type ScenarioStalls,
  type Status,
  type Summary,
  type Window,
} from './stats.js';

const { values } = parseArgs({
  options: {
    platform: { type: 'string' },
    device: { type: 'string' },
    app: { type: 'string' },
    repeat: { type: 'string' },
    scenarios: { type: 'string' },
    out: { type: 'string' },
    'tree-source': { type: 'string' },
    'wda-port': { type: 'string' },
  },
});
const USAGE =
  'usage: baseline.ts --platform android|ios --device <serial|udid> [--app native|react-native] [--repeat N] [--scenarios a,b] [--out <file>] [--tree-source auto|idb|wda] [--wda-port 8120]';
if (values.platform !== 'android' && values.platform !== 'ios') throw new Error(USAGE);
if (values.device === undefined) throw new Error(USAGE);
const platform: Platform = values.platform;
const device = values.device;
const app: LabApp = parseLabApp(values.app);
const repeat = Number(values.repeat ?? 5);
if (!Number.isInteger(repeat) || repeat < 1) throw new Error(`--repeat ${values.repeat}: a whole number ≥ 1`);
const treeSource = (values['tree-source'] ?? DEFAULT_IOS_TREE_SOURCE) as IosTreeSourceSetting;
if (!IOS_TREE_SOURCE_SETTINGS.includes(treeSource)) throw new Error(`--tree-source ${treeSource}: ${IOS_TREE_SOURCE_SETTINGS.join(', ')}`);
const wdaPort = Number(values['wda-port'] ?? LAB_WDA_PORT);
if (!Number.isInteger(wdaPort) || wdaPort < 1024 || wdaPort > 65535) throw new Error(`--wda-port ${values['wda-port']}: a whole port number, 1024–65535`);

const target: Target = { platform, app, treeSource };
const scenarios = selectScenarios(target, values.scenarios?.split(','));

const commit = commitOf();
const unclean = uncleanWarning(commit);
if (unclean !== undefined) console.error(unclean);

/** What changes how averi runs on a device: compare.ts refuses two blocks that differ in it. */
const MEASURED_ENV = ['AVERI_ANDROID_READER', 'AVERI_IDB_HELPER', 'AVERI_IOS_SCREENSHOT'] as const;

const lab = platform === 'android' ? new AndroidLab(device, { app, avds: LAB_AVDS }) : new IosLab(device, { app, wdaPort });
const described = await lab.describe();
console.error(`lab: ${described}`);
// Before installRecorder, so that its device calls are not measured.
if (platform === 'android') await refuseStaleApps([app], { serial: device, onlyMissingRefuses: true });

const configDir = join(tmpdir(), `averi-perf-${process.pid}`);
await mkdir(configDir, { recursive: true });
const configPath = join(configDir, 'averi.yaml');
// JSON is YAML.
await writeFile(configPath, JSON.stringify(configOf(target, scenarios)));

async function setUp(setup: Setup): Promise<void> {
  if (typeof setup === 'object') return 'cell' in setup ? void (await lab.launch(setup.cell)) : undefined;
  if (lab instanceof AndroidLab) await lab.adb('shell', 'am', 'force-stop', LAB_APP[app].package);
  else await lab.simctl('terminate', device, LAB_APP[app].bundle).catch(() => undefined);
}

const recorder = new Recorder();
installRecorder(recorder);

const server = await averiServer({ treeSource, driver: 'perf-baseline', wdaPort });
const close = server.close;

const call = (tool: string, args: Record<string, unknown>) => server.call(tool, toolArgs(platform, configPath, tool, args));

interface Run extends Measured {
  repeat: number;
  status: Status;
  reply: string;
  window: Window;
}

const runs = new Map<string, Run[]>(scenarios.map((s) => [s.id, []]));
const loads: { repeat: number; load: number[] }[] = [];
const started = new Date();
let autoFallback: boolean | undefined;

async function runOnce(s: Scenario, r: number): Promise<Run> {
  try {
    await setUp(s.setup);
  } catch (e) {
    const reply = `SETUP FAILED ${(e as Error).message}`;
    return { repeat: r, status: 'failed', ...measure({ calls: [], sleeps: [] }, 0, 0), reply, window: { calls: [], sleeps: [] } };
  }
  const cpu = process.cpuUsage();
  const { value: reply, window, wallMs } = await recorder.timed(() => call(s.tool, s.args));
  const used = process.cpuUsage(cpu);
  const status: Status = s.ok(reply) ? 'ok' : s.unavailable?.test(reply) === true ? 'unavailable' : 'failed';
  return { repeat: r, status, ...measure(window, wallMs, (used.user + used.system) / 1000), reply: reply.slice(0, 2_000), window };
}

// The report is written first, however the runs ended: a close can hang or throw on a device that is gone.
try {
  const selected = await call('select_device', { device });
  if (isError(selected)) throw new Error(`select_device ${device}: ${selected}`);
  if (platform === 'ios' && treeSource === 'auto') {
    autoFallback = await autoFellBack(app, (cell) => lab.launch(cell), call);
    if (autoFallback) throw new Error('--tree-source auto reads through idb: WebDriverAgent did not come up (the reason is above), so nothing was measured: get it up, or ask for --tree-source idb');
  }
  for (let r = 1; r <= repeat; r++) {
    loads.push({ repeat: r, load: loadavg() });
    console.error(`repeat ${r}/${repeat} (load ${loadavg().map((l) => l.toFixed(2)).join(' ')})`);
    for (const s of scenarios) {
      const run = await runOnce(s, r);
      runs.get(s.id)!.push(run);
      console.error(
        `  ${s.id.padEnd(12)} ${run.status.padEnd(11)} ${fmtMs(run.wallMs).padStart(7)} ms, ${run.deviceCalls} device calls, slept ${fmtMs(run.sleptMs)} ms` +
          (run.status === 'ok' ? '' : ` — ${firstLine(run.reply)}`),
      );
    }
  }
  const all = [...runs.values()].flat();
  if (all.some((r) => r.deviceCalls > 0) && all.every((r) => r.sleeps === 0)) {
    console.error('no sleep recorded in any scenario: has src/util/sleep.ts moved? instrument.ts tells its timers by the stack');
  }
} finally {
  try {
    await report();
  } finally {
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined);
    await close().catch((e: unknown) => console.error(`close: mcp (client, server, registry) failed — ${errorMessage(e)}`));
  }
}


interface ScenarioReport {
  id: string;
  says: string;
  tool: string;
  args: Record<string, unknown>;
  summary: Summary;
  breakdown: Breakdown;
  runs: Run[];
  stalls: ScenarioStalls;
}

async function report(): Promise<void> {
  const reports: ScenarioReport[] = scenarios.map((s) => {
    const rs = runs.get(s.id)!;
    return {
      id: s.id,
      says: s.says,
      tool: s.tool,
      args: s.args,
      summary: summarize(rs),
      breakdown: breakdown(rs.filter((r) => r.status === 'ok').map((r) => r.window)),
      runs: rs,
      stalls: scenarioStalls(rs),
    };
  });
  const stalls = overallStalls(reports.flatMap((r) => r.runs.map((run) => run.window)));

  const out = values.out ?? join(tmpdir(), `averi-perf-${platform}-${app}-${started.toISOString().replace(/[:.]/g, '-')}.json`);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(
    out,
    JSON.stringify(
      {
        meta: {
          platform,
          device,
          described,
          app,
          treeSource: platform === 'ios' ? treeSource : undefined,
          autoFallback,
          repeat,
          env: Object.fromEntries(MEASURED_ENV.map((name) => [name, process.env[name]])),
          started: started.toISOString(),
          finished: new Date().toISOString(),
          commit,
          node: process.version,
          cpus: cpus().length,
          loads,
        },
        scenarios: reports,
        stalls,
      },
      null,
      1,
    ) + '\n',
  );

  console.log(`\n${described} · ${app}${platform === 'ios' ? ` · ${treeSource}` : ''} · ${repeat} repeats · ${commit?.head.slice(0, 8) ?? '?'}${commit?.dirty === true ? '+dirty' : ''}`);
  for (const l of reportTable(reports, stalls)) console.log(l);
  console.log('\nwhere the time goes (per ok run):');
  for (const r of reports) {
    const top = [
      ...r.breakdown.calls.slice(0, 4).map((c) => `${c.label} ×${+c.count.toFixed(1)} ${fmtMs(c.ms)} ms`),
      ...r.breakdown.sleeps.slice(0, 3).map((s) => `sleep ${s.caller} ×${+s.count.toFixed(1)} ${fmtMs(s.ms)} ms`),
    ];
    console.log(`  ${r.id}: ${top.join(' · ') || '—'}`);
  }
  console.log(`\n${out}`);
}
