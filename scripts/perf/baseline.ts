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

/**
 * The performance baseline (docs/plans/2026-10-30-performance-backlog.md, D0): averi driven the way an agent drives it —
 * its MCP tools, called through a real MCP client over the SDK's in-memory transport, on a server built by
 * src/mcp/tools.ts#createAveriServer over a real AdapterRegistry (real discovery, real adapters) — on the lab apps, and
 * per scenario what the call cost: wall clock, device calls (adb, simctl, idb, WebDriverAgent HTTP) and the time in
 * them, host processes (the OCR recognizer), averi's sleeps, and the process's CPU. It is what the D rows are chosen by,
 * and each D row's before and after is this run again.
 *
 *   node --import tsx scripts/perf/baseline.ts --platform android --device emulator-5554 [--app native|react-native]
 *     [--repeat 5] [--scenarios tap,fill] [--out <file.json>]
 *   node --import tsx scripts/perf/baseline.ts --platform ios --device <lab simulator udid> [--tree-source auto|idb|wda]
 *     [--wda-port 8120] [--app native|react-native] [--repeat 5] [--scenarios …] [--out <file.json>]
 *
 * `adb` (and on iOS `idb`, `xcrun`) must be on PATH, as for averi itself. The device must be the lab's — the
 * `averi_lab` or `averi_lab37` AVD, a simulator named `averi-lab …` — or the run refuses before touching it
 * (scripts/truth/lab-device.ts guards); the lab app must be installed. On Android one that is not there is
 * refused, and one that is not proven to be this checkout's build gets one warning line and is measured, since a before
 * and after from two checkouts shares one installed app (scripts/truth/installed-apps.ts). iOS's tree source is the
 * product's own default, `auto` (src/adapters/ios-node.ts#DEFAULT_IOS_TREE_SOURCE), unless `--tree-source` says; WDA runs on `--wda-port` (8120,
 * never device-check's 8100/8101) and builds into the lab's derived data, as scripts/truth/live.ts does.
 *
 * Under iOS `auto` one assert on a launched cell runs first, outside every measured window (scenarios.ts#autoFellBack):
 * its tree read makes the choice of source. Where WebDriverAgent did not come up and idb is read instead, the run stops
 * there with a non-zero exit and a JSON whose `meta.autoFallback` is true, for its numbers would be idb's under another
 * name; else `meta.autoFallback` is false. This warms WebDriverAgent: under `auto` no scenario carries its start.
 *
 * What is measured, and how (instrument.ts): the process boundary is wrapped for the length of each tool call —
 * `child_process.execFile` (every adb/simctl/idb), the global `fetch` (WDA) and `setTimeout` from src/util/sleep.ts —
 * so nothing in src/ is changed or injected and the numbers include everything the agent pays: the registry's device
 * probe on every call, config load, the tool's reads, settles and polls, and the MCP round trip (not the stdio pipe).
 * The harness's own setup — a fresh launch of the scenario's cell through lab-device.ts, waiting for the app to report
 * ready — runs between the windows and is not counted.
 *
 * Scenarios: scenarios.ts, `--scenarios` narrows them. A scenario that cannot run on this host — the OCR assert where
 * the macOS Vision recognizer does not work — is recorded `unavailable` and the run goes on; one whose reply is an error or
 * does not claim what it was asked is `failed`, and its numbers stay out of the medians (they measure another path).
 *
 * Every scenario runs once per repeat, the repeats interleaved (scenario 1..k, then again), so a burst of load on the
 * host lands on every scenario rather than all on one; the summary is the median and the range over the ok runs. The
 * first repeat carries the one-time costs of a fresh server (the OCR recognizer's compile check; the Xcode environment
 * probe and WDA's start, but for iOS `auto`, whose preflight paid them): the per-run rows in the JSON show them. The
 * host's load average is recorded at every repeat — the machine is shared, and a baseline taken under load says so.
 *
 * Output: the JSON (`--out`; default `$TMPDIR/averi-perf-<platform>-<app>-<time>.json`) holds the meta (commit, device,
 * load), and per scenario the summary, the breakdown (which commands and which sleep callers the time went to, per run)
 * and every run's window (each call and sleep with its times) and reply; a table goes to stdout. D26:
 * `simctl io screenshot` stalls ~+1 000 ms in ~10 % of calls, which makes a median of a few runs noisy — so the JSON
 * always carries `stalls`: per scenario (after its `runs`) its screenshots, stalls and wall clock over the stall-free
 * ok runs, and at the root the whole run's (stats.ts#SCREENSHOT_STALL_MS says what a stall is). iOS captures with
 * `idb screenshot` on every tree source (D26b, D44): both captures are counted (stats.ts#SCREENSHOT_LABELS), and the
 * root's `stalls.byLabel` gives each apart. Only the table depends on screenshots: when the run took any, two more
 * columns and a stall line per capture under it (report.ts). scripts/perf/stalls.ts recomputes the same from a JSON
 * written before; scripts/perf/compare.ts compares the JSONs of two builds. Not a vitest test: it needs the device. Its
 * arithmetic, wrappers and scenarios are tested in tests/perf/.
 */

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

/** The environment that changes what averi runs on a device: kept in the meta, so compare.ts tells two settings apart. */
const MEASURED_ENV = ['AVERI_ANDROID_READER', 'AVERI_IDB_HELPER', 'AVERI_IOS_SCREENSHOT'] as const;

// --- the device and the config ---

const lab = platform === 'android' ? new AndroidLab(device, { app, avds: LAB_AVDS }) : new IosLab(device, { app, wdaPort });
const described = await lab.describe();
console.error(`lab: ${described}`);
// Before the recorder and any window: none of its device calls is measured.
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

// --- the server, and the recorder in the process boundary ---

const recorder = new Recorder();
installRecorder(recorder);

// The server (session.ts#averiServer): Android's own adapter; iOS's registry wiring, WDA (when asked) on the lab's port
// and derived data. The idb helper (D7a) comes with the registry's iOS wiring; its calls reach the recorder through
// instrument.ts#recordHelperCalls, and `AVERI_IDB_HELPER=off` measures the CLI.
const server = await averiServer({ treeSource, driver: 'perf-baseline', wdaPort });
const close = server.close;

/** A tool call's reply as the judges read it (scripts/truth/replies.ts#callReply), the platform and config added. */
const call = (tool: string, args: Record<string, unknown>) => server.call(tool, toolArgs(platform, configPath, tool, args));

// --- the runs ---

interface Run extends Measured {
  repeat: number;
  status: Status;
  reply: string;
  window: Window;
}

const runs = new Map<string, Run[]>(scenarios.map((s) => [s.id, []]));
const loads: { repeat: number; load: number[] }[] = [];
const started = new Date();
/** iOS `auto`: whether idb is read in WebDriverAgent's place; undefined on any other source, and before it is known. */
let autoFallback: boolean | undefined;

/**
 * One scenario once: its setup outside the window, then the call inside it. A setup that throws (the cell did not
 * report ready, adb refused) is a failed run with the error as its reply and nothing measured — the run goes on.
 */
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

// Whatever ends the runs, what was measured is written first (D82: a close that hangs or throws on a device gone cannot
// cost it), the temp config removed, then the connection closed — the registry's shutdown stops a WebDriverAgent it
// started on the lab's port; a close that fails is one stderr line.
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


// --- the report ---

interface ScenarioReport {
  id: string;
  says: string;
  tool: string;
  args: Record<string, unknown>;
  summary: Summary;
  breakdown: Breakdown;
  runs: Run[];
  /** D26: the scenario's screenshots, stalls and stall-free wall clock — after `runs`, so older fields keep their order. */
  stalls: ScenarioStalls;
}

/** The JSON, and the table on stdout: of the runs there are, however the run ended. */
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
