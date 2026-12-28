import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { IosTreeSourceKind } from '../../src/adapters/ios-node.js';
import { listIosDevices } from '../../src/adapters/discovery.js';
import { errorMessage } from '../../src/util/error-message.js';
import { processTempDir } from '../process-temp-dir.js';
import { connectInProcess, type InProcess } from '../differential/connection.js';
import type { Platform } from '../differential/corpus.js';
import { liveIosLine, loadSide } from '../differential/side.js';
import { readPremiseInto } from './chooser-premise.js';
import { deviceLabelling, type DeviceReadMode } from './device-state.js';
import { installedApps } from './installed-apps.js';
import { AndroidLab, IosLab, DEV_BUILD_ONLY, LAB_AVD, LAB_AVD37, LAB_WDA_DERIVED_DATA, LAB_WDA_PORT } from './lab-device.js';
import { SwipeHook } from './live-carousel.js';
import { liveFactory } from './live-factory.js';
import { finishRun } from './live-finish.js';
import {
  type Call,
  type Case,
  caseConfig,
  rejudge,
  type Result,
  ROOT,
  type RunRecord,
  selectCases,
  sideLabel,
  summarizeRecord,
  THIS_CHECKOUT,
} from './live-cases.js';
import type { Source } from './live-forms.js';
import { callReply } from './replies.js';
import { failuresJson } from './rejudge-failures.js';
import { type CaseRig, runCase } from './run-case.js';
import { parseLabApp, type LabApp } from './schema.js';

const { values } = parseArgs({
  options: {
    udid: { type: 'string' },
    serial: { type: 'string' },
    'wda-port': { type: 'string' },
    sources: { type: 'string' },
    cases: { type: 'string' },
    shots: { type: 'string' },
    groups: { type: 'string' },
    cells: { type: 'string' },
    side: { type: 'string' },
    record: { type: 'string' },
    rejudge: { type: 'string' },
    failures: { type: 'string' },
    app: { type: 'string' },
    'device-read': { type: 'string' },
    'dev-build': { type: 'boolean', default: false },
  },
});
const rejudging = values.rejudge === undefined ? undefined : (JSON.parse(await readFile(values.rejudge, 'utf8')) as RunRecord);
if (rejudging === undefined && (values.udid === undefined) === (values.serial === undefined)) {
  throw new Error('usage: live.ts --udid <lab simulator> [--wda-port 8120] [--sources idb,wda] [--groups forms,visibility,dismissal,ensure,carousel,chooser,pressed] [--cells …] [--cases …] [--side <checkout>] [--record <file>] | --serial <lab emulator> […] [--device-read none] [--app react-native --dev-build] | --rejudge <record> [--failures <file>]');
}
if (values.failures !== undefined && rejudging === undefined) throw new Error('--failures: only a rejudge writes its failure reasons; pass --rejudge <record>');
const deviceReadFlag = values['device-read'];
if (deviceReadFlag !== undefined && rejudging !== undefined) throw new Error('--device-read: a rejudge reads no device; leave it out');
if (deviceReadFlag !== undefined && deviceReadFlag !== 'none') throw new Error(`--device-read: none, or leave it out (the carousel group reads the device), not "${deviceReadFlag}"`);
const deviceReadMode: DeviceReadMode = deviceReadFlag === 'none' ? 'none' : 'read';
const platform: Platform = rejudging?.platform ?? (values.serial !== undefined ? 'android' : 'ios');
const app: LabApp = rejudging?.app ?? parseLabApp(values.app);
const devBuild = values['dev-build'];
if (devBuild && (values.serial === undefined || app !== 'react-native')) throw new Error(DEV_BUILD_ONLY);
const avd = devBuild ? LAB_AVD37 : LAB_AVD;
const device = (values.udid ?? values.serial ?? 'rejudged')!;
const port = Number(values['wda-port'] ?? LAB_WDA_PORT);
const sources: Source[] = rejudging !== undefined ? [...new Set(rejudging.results.map((r) => r.source))] : platform === 'android' ? ['uiautomator'] : ((values.sources ?? 'idb,wda').split(',') as IosTreeSourceKind[]);
const only = values.cases?.split(',');
const groups = (values.groups ?? 'forms').split(',');
const onlyCells = values.cells?.split(',');
const shots = values.shots;
if (shots !== undefined) await mkdir(shots, { recursive: true });
const ios = rejudging === undefined && platform === 'ios' ? new IosLab(device, { wdaPort: port, app }) : undefined;
const android = rejudging === undefined && platform === 'android' ? new AndroidLab(device, { app, avds: [avd] }) : undefined;
if (rejudging === undefined) console.error(`lab: ${ios !== undefined ? await ios.guard() : `${device}, ${await android!.describe()}`}`);
// Warned of, not refused: a run over an app another checkout built is allowed.
if (android !== undefined) {
  const { refusals, warnings } = await installedApps([app], { serial: device, devBuild });
  for (const line of [...refusals, ...warnings]) console.error(`warning: ${line}`);
}

const averi = rejudging === undefined ? await loadSide(values.side ?? ROOT) : undefined;
if (averi !== undefined) console.error(`averi: ${averi.root}`);
if (averi !== undefined && platform === 'ios') console.error(`ios: ${liveIosLine(averi.liveIos)}`);

const swipeHook = new SwipeHook();

function connect(): Promise<InProcess> {
  const registry = averi!.registry({
    factory: liveFactory(averi!, { wda: { port, derivedDataPath: LAB_WDA_DERIVED_DATA }, swipeHook }),
    // Android is listed without asking adb: averi's own listing runs getprop on every attached device.
    discovery: async (p) =>
      p !== platform ? []
      : p === 'ios' ? (await listIosDevices()).filter((d) => d.id === device)
      : [{ id: device, platform: 'android', name: avd, osVersion: 'lab', state: 'booted' }],
  });
  return connectInProcess(averi!, registry, 'live-golden');
}

const configDir = processTempDir('averi-live');
async function configFor(source: Source, c: Case): Promise<string> {
  const { dismiss, flows, states } = c;
  const path = join(configDir(), `averi-${source}${dismiss === undefined ? '' : '-dismiss'}${flows === undefined && states === undefined ? '' : `-${c.id}`}.yaml`);
  // JSON is YAML.
  await writeFile(path, JSON.stringify(caseConfig(source, c, app)));
  return path;
}

function callTool(client: Client, call: Call, configPath: string): Promise<string> {
  return callReply(client, call.tool, { platform, ...call.args, configPath });
}

if (rejudging !== undefined) {
  const { lines, failures, exitCode } = await rejudge(rejudging, values.rejudge!, { groups, only, onlyCells, app });
  // Written first: a summary with no file beside it must read as unproven, not as no failure.
  if (values.failures !== undefined) await writeFile(values.failures, failuresJson(failures));
  console.log(lines.join('\n'));
  process.exitCode = exitCode;
} else {
  const results: Result[] = [];
  const record: RunRecord = { platform, ...(app !== 'native' && { app }), side: sideLabel(values.side), results: [] };
  const selected = await selectCases({ platform, app, groups, only, onlyCells });
  const lab = (ios ?? android)!;
  if (platform === 'ios') console.error(`WDA: port ${port}, derived data ${LAB_WDA_DERIVED_DATA}`);
  const { client, close } = await connect();
  const rig: CaseRig = {
    lab,
    callTool: (call, config) => callTool(client, call, config),
    configFor,
    swipes: swipeHook,
    ...(shots !== undefined && { keepShot: (name: string, png: Buffer) => writeFile(join(shots, name), png) }),
    note: (line) => console.error(line),
  };
  const deviceReads = deviceLabelling(android, selected, deviceReadMode, { note: (line) => console.error(line) });
  try {
    await readPremiseInto(record, android, selected, { note: (line) => console.error(line) });
    await deviceReads?.read('before');
    // Sources inner: the keyboard's cases run on both before anything types.
    for (const c of selected) {
      for (const source of sources) {
        if (c.sources !== undefined && !c.sources.includes(source)) continue;
        const run = await runCase(c, source, rig);
        results.push({ source, c, verdict: run.verdict, replies: run.record.replies });
        record.results.push(run.record);
        console.error(`${source} ${c.id} ${run.verdict.outcome}: ${run.verdict.why}`);
      }
    }
    await deviceReads?.read('after');
  } catch (e) {
    // Said here: a record write that fails throws from the `finally` below and replaces this error.
    console.error(`run: threw — ${errorMessage(e)}`);
    throw e;
  } finally {
    await finishRun({
      record,
      recordPath: values.record,
      ...(deviceReads !== undefined && { deviceLabel: () => deviceReads.label() }),
      closers: [
        { name: 'mcp (client, server, registry)', close },
        { name: `lab (${platform === 'android' ? 'am force-stop' : 'WDA shutdown, simctl terminate'})`, close: () => lab.close() },
      ],
      note: (line) => console.error(line),
    });
  }
  const side = values.side ?? THIS_CHECKOUT;
  const { lines, exitCode } = summarizeRecord(record, results, { sources, side });
  console.log(lines.join('\n'));
  process.exitCode = exitCode;
}
