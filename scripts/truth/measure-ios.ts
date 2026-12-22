import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { iosGestureBand } from '../../src/adapters/ios-screen-bands.js';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { WdaServer } from '../../src/adapters/wda.js';
import { clipsOf } from '../../src/ui-tree/scroll-clips.js';
import { errorMessage } from '../../src/util/error-message.js';
import { isMain } from '../is-main.js';
import { IosLab, LAB_APP, LAB_WDA_DERIVED_DATA, pause, type RawTree } from './lab-device.js';
import { labId, type LabApp, type LabState, type Rect } from './schema.js';
import { MEASURE_WDA_PORT, notScratch } from './scratch-sims.js';

/**
 * One leg of the owner's iOS measurement on one fresh simulator (batch/lab-measure-ios.ts creates it, installs the lab
 * apps and calls this). Raw readings go beside `answer.json`, which says what they hold in the question's own terms:
 *
 * - `a188`: the WDA and idb trees of the lists of bare rows (native bare-rows, bare-rows-uikit; rn-bare-rows), and
 *   whether src/ui-tree/scroll-clips.ts#Clips.mainScrollViews leaves each list out as empty.
 * - `a192`: every secure field's raw idb and WDA node empty, focused, typed and 3 s later (native secure-fields,
 *   rn-secure), and the attributes whose value tells empty from typed.
 * - `a219`: the window's safe area upright and on its side, beside what src/adapters/ios-screen-bands.ts tables, and
 *   where drags that touch down in the bottom inset go, by idb and by WebDriverAgent.
 *
 *   node --import tsx scripts/truth/measure-ios.ts --leg a188 --udid <scratch simulator> --out <dir>
 *        [--apps native,react-native] [--no-drags]
 *
 * Exit 0: the leg measured everything it was asked (its answer may be any); 1: something is missing (`missing`).
 */

/** The WebDriverAgent calls a leg makes beside its trees. */
export interface MeasureWda {
  source(): Promise<unknown>;
  front(): Promise<string>;
  /** `POST /session/<ours><route>`: its status. */
  post(route: string, body: unknown): Promise<number>;
}
export type MeasureLab = Pick<IosLab, 'launch' | 'state' | 'trees' | 'tap' | 'idb' | 'screenshot' | 'close'>;

export interface Leg {
  lab(app: LabApp): MeasureLab;
  wda: MeasureWda;
  write(file: string, data: string | Buffer): void;
  wait(ms: number): Promise<unknown>;
}

/** What a leg found: `missing` empty when it measured all it was asked. */
export interface Answer {
  leg: string;
  question: string;
  missing: string[];
  readings: unknown[];
}

const json = (v: unknown): string => `${JSON.stringify(v, null, 1)}\n`;
const payloadOf = (trees: readonly RawTree[], source: RawTree['source']): unknown => JSON.parse(trees.find((t) => t.source === source)?.payload ?? 'null');

/** Every object of a raw tree, WDA's nested or idb's flat, in order. */
function* rawNodes(v: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(v)) for (const x of v) yield* rawNodes(x);
  else if (typeof v === 'object' && v !== null) {
    yield v as Record<string, unknown>;
    for (const x of Object.values(v)) if (typeof x === 'object') yield* rawNodes(x);
  }
}

/** The raw node identified `id`, its children left out. */
export function rawNode(tree: unknown, id: string): Record<string, unknown> | undefined {
  for (const n of rawNodes(tree)) if (n.AXUniqueId === id || n.rawIdentifier === id || n.name === id) return Object.fromEntries(Object.entries(n).filter(([k]) => k !== 'children'));
  return undefined;
}

// ------------------------------------------------------------------------------------------------ A188

export const BARE_CELLS: Record<LabApp, readonly string[]> = { native: ['bare-rows', 'bare-rows-uikit'], 'react-native': ['rn-bare-rows'] };

/** What averi makes of a WDA tree's scroll views: each as listed, what lies under it, and the ones its rule keeps. */
export function scrollViewsIn(source: unknown, screen: Rect) {
  const tree = parseWdaSourceValue(source);
  const clips = clipsOf(tree, { ancestry: true, unclipped: true });
  const main = clips.mainScrollViews(screen, () => false);
  const kept = main.kind === 'drawn' ? main.views : [];
  return clips.scrollViewsOn(screen, () => false).map(({ node }) => {
    const under = [...everyNode(node)].filter((n) => n !== node);
    const roles: Record<string, number> = {};
    for (const n of under) roles[n.role] = (roles[n.role] ?? 0) + 1;
    const named = under.filter((n: UiNode) => Boolean(n.label) || Boolean(n.identifier) || Boolean(n.value)).length;
    return { rect: node.rect, nodesUnder: under.length, namedUnder: named, rolesUnder: roles, leftOutAsEmpty: !kept.includes(node) };
  });
}

async function a188(leg: Leg, apps: readonly LabApp[]): Promise<Answer> {
  const answer: Answer = { leg: 'a188', question: 'Does WDA list a list of bare unnamed rows so that Clips.mainScrollViews leaves it out as empty?', missing: [], readings: [] };
  for (const app of apps) {
    const lab = leg.lab(app);
    for (const cell of BARE_CELLS[app]) {
      await attempt(answer, cell, async () => {
        const state = await lab.launch(cell);
        const trees = await lab.trees();
        for (const t of trees) leg.write(`${cell}${t.suffix}`, t.payload);
        leg.write(`${cell}.state.json`, json(state));
        leg.write(`${cell}.png`, await lab.screenshot());
        answer.readings.push({ app, cell, appSaysListAt: state.scrollViews?.list ?? null, wdaScrollViews: scrollViewsIn(payloadOf(trees, 'wda'), state.screen) });
      });
    }
    await lab.close();
  }
  return answer;
}

/** One reading; a throw is what is missing, and the leg goes on. */
async function attempt(answer: Answer, what: string, f: () => Promise<void>): Promise<void> {
  try {
    await f();
  } catch (e) {
    answer.missing.push(`${what}: ${errorMessage(e).split('\n')[0]}`);
  }
}

// ------------------------------------------------------------------------------------------------ A192

export const SECURE_CELLS: Record<LabApp, { cell: string; tags: readonly string[] }> = {
  native: { cell: 'secure-fields', tags: ['swiftui-word', 'swiftui-dots', 'swiftui-none', 'uikit-word', 'uikit-dots', 'uikit-none'] },
  'react-native': { cell: 'rn-secure', tags: ['rn-word', 'rn-dots', 'rn-none'] },
};
/** Four characters: as many bullets as the `dots` placeholder. */
export const SECRET = '7391';
const FOCUS_MS = 1200;
/** Past the moment iOS shows the last typed character. */
const UNMASKED_MS = 3000;

/** The attributes whose value differs between two raw nodes, geometry and focus aside: what could tell the states apart. */
export function toldApartBy(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const aside = new Set(['frame', 'AXFrame', 'nativeFrame', 'rect', 'pid', 'isFocused']);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !aside.has(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();
}

async function a192(leg: Leg, apps: readonly LabApp[]): Promise<Answer> {
  const answer: Answer = { leg: 'a192', question: 'Which attribute of the raw idb (and WDA) node tells an empty secure field from a typed one, a placeholder of four bullets included?', missing: [], readings: [] };
  for (const app of apps) {
    const lab = leg.lab(app);
    const { cell, tags } = SECURE_CELLS[app];
    await attempt(answer, cell, async () => {
      const state = await lab.launch(cell);
      const read = async (keep?: string) => {
        const trees = await lab.trees();
        if (keep !== undefined) for (const t of trees) leg.write(`${cell}.${keep}${t.suffix}`, t.payload);
        return { idb: payloadOf(trees, 'idb'), wda: payloadOf(trees, 'wda') };
      };
      const empty = await read('empty');
      leg.write(`${cell}.empty.idb-nested.json`, (await lab.idb('ui', 'describe-all', '--json', '--nested')).stdout);
      for (const tag of tags) {
        await attempt(answer, `${cell} ${tag}`, async () => {
          const id = labId(cell, tag);
          const f = state.frames[tag];
          if (f === undefined) throw new Error('the app reports no frame');
          const [x, y] = [f.x + f.width / 2, f.y + f.height / 2];
          await lab.tap(x, y);
          await leg.wait(FOCUS_MS);
          if ((await lab.state())?.fields?.[tag]?.focused !== true) throw new Error('the tap did not focus it');
          const focused = await read();
          await lab.idb('ui', 'text', SECRET);
          // The point read first: it is one quick call, taken while the last character may still show.
          leg.write(`${cell}.${tag}.typed.idb-point.json`, (await lab.idb('ui', 'describe-point', '--json', String(Math.round(x)), String(Math.round(y)))).stdout);
          const typed = await read();
          await leg.wait(UNMASKED_MS);
          const settled = await read();
          const model = (await lab.state())?.fields?.[tag]?.value ?? null;
          const of = (tree: 'idb' | 'wda') => {
            const nodes = { empty: rawNode(empty[tree], id), focused: rawNode(focused[tree], id), typed: rawNode(typed[tree], id), settled: rawNode(settled[tree], id) };
            const lost = Object.entries(nodes).filter(([, n]) => n === undefined).map(([when]) => when);
            if (lost.length > 0) answer.missing.push(`${cell} ${tag}: no ${tree} node when ${lost.join(', ')}`);
            return { ...nodes, emptyFromTypedBy: toldApartBy(nodes.empty ?? {}, nodes.settled ?? {}) };
          };
          answer.readings.push({ app, cell, tag, typedText: SECRET, model, idb: of('idb'), wda: of('wda') });
          if (model !== SECRET) answer.missing.push(`${cell} ${tag}: the model holds ${JSON.stringify(model)}, not the text typed`);
        });
      }
      await read('typed-in');
    });
    await lab.close();
  }
  return answer;
}

// ------------------------------------------------------------------------------------------------ A219

type XY = readonly [number, number];
export interface Drag {
  name: string;
  from: XY;
  to: XY;
}
const DRAG_MS = 300;
const DRAG_SETTLE_MS = 1200;

/**
 * The drags over a screen as it is held: up and sideways from above the bottom inset (the control), its middle, and 3 pt
 * off the screen's edge. None where there is no inset.
 */
export function dragsOver(screen: Pick<Rect, 'width' | 'height'>, inset: number): Drag[] {
  if (inset <= 0) return [];
  const { width: w, height: h } = screen;
  const up = Math.round(Math.min(250, h * 0.5));
  const ys = { above: h - inset - 12, middle: h - Math.round(inset / 2), edge: h - 3 };
  return Object.entries(ys).flatMap(([at, y]) => [
    { name: `up-${at}`, from: [Math.round(w / 2), y] as XY, to: [Math.round(w / 2), y - up] as XY },
    { name: `sideways-${at}`, from: [Math.round(w * 0.8), y] as XY, to: [Math.round(w * 0.2), y] as XY },
  ]);
}

/**
 * How a point of the screen as held is said to idb, read from one tap: `sent` went to idb, the app saw it at `seen`.
 * idb may count from the upright screen whatever the app's orientation; undefined when no rotation explains the pair.
 */
export function idbPointOf(screen: Pick<Rect, 'width' | 'height'>, sent: XY, seen: XY): ((p: XY) => XY) | undefined {
  const { width: w, height: h } = screen;
  const ways: { seenAt(p: XY): XY; sentFor(p: XY): XY }[] = [
    { seenAt: ([x, y]) => [x, y], sentFor: ([x, y]) => [x, y] },
    { seenAt: ([x, y]) => [y, h - x], sentFor: ([x, y]) => [h - y, x] },
    { seenAt: ([x, y]) => [w - y, x], sentFor: ([x, y]) => [y, w - x] },
    { seenAt: ([x, y]) => [w - x, h - y], sentFor: ([x, y]) => [w - x, h - y] },
  ];
  const near = (a: XY, b: XY) => Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2;
  return ways.find((k) => near(k.seenAt(sent), seen))?.sentFor;
}

const touchesOf = (s: LabState | undefined): string[] => (s?.events ?? []).filter((e) => e.kind === 'touch').map((e) => e.tag);

const wdaDrag = (d: Drag) => ({
  actions: [
    {
      type: 'pointer',
      id: 'finger1',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: d.from[0], y: d.from[1] },
        { type: 'pointerDown', button: 0 },
        { type: 'pointerMove', duration: DRAG_MS, x: d.to[0], y: d.to[1] },
        { type: 'pointerUp', button: 0 },
      ],
    },
  ],
});

async function a219(leg: Leg, withDrags: boolean): Promise<Answer> {
  const answer: Answer = { leg: 'a219', question: "What is this device's bottom safe-area inset upright and on its side, and does an injected drag that starts in it leave the app?", missing: [], readings: [] };
  const lab = leg.lab('native');
  const bundle = LAB_APP.native.bundle;
  for (const cell of ['insets', 'insets-landscape']) {
    await attempt(answer, cell, async () => {
      const sideways = cell === 'insets-landscape';
      let turnedBy = 'the app';
      const launch = async (): Promise<LabState> => {
        const s = await lab.launch(cell);
        if (!sideways || s.screen.width > s.screen.height) return s;
        // An iPad may not turn for an app alone: WebDriverAgent turns the device.
        turnedBy = 'WebDriverAgent';
        await leg.wda.post('/orientation', { orientation: 'LANDSCAPE' });
        await leg.wait(2000);
        return (await lab.state()) ?? s;
      };
      const state = await launch();
      const { screen, safeArea } = state;
      const held = screen.width > screen.height ? 'sideways' : 'upright';
      leg.write(`${cell}.wda.json`, json(await leg.wda.source()));
      leg.write(`${cell}.idb.json`, (await lab.idb('ui', 'describe-all', '--json')).stdout);
      leg.write(`${cell}.png`, await lab.screenshot());
      const band = iosGestureBand(screen);
      const reading = { cell, held, turnedBy, screen, safeArea: safeArea ?? null, tabledPortraitBottom: band === undefined ? 0 : Math.max(screen.width, screen.height) - band, drags: [] as unknown[] };
      answer.readings.push(reading);
      if (held !== (sideways ? 'sideways' : 'upright')) throw new Error(`the screen is held ${held}`);
      if (safeArea === undefined) throw new Error('the app reports no safe area');
      if (!withDrags) return;
      const probe: XY = [100, 150];
      const before = touchesOf(state).length;
      await lab.tap(...probe);
      await leg.wait(500);
      const seen = touchesOf(await lab.state()).slice(before)[0]?.split(',').map(Number);
      const forIdb = seen === undefined ? undefined : idbPointOf(screen, probe, [seen[0], seen[1]]);
      if (forIdb === undefined) answer.missing.push(`${cell}: idb's drags — its tap at ${probe.join(',')} was seen at ${seen?.join(',') ?? 'no point'}`);
      for (const driver of forIdb === undefined ? (['wda'] as const) : (['idb', 'wda'] as const)) {
        for (const d of dragsOver(screen, safeArea.bottom)) {
          await attempt(answer, `${cell} ${driver} ${d.name}`, async () => {
            const had = touchesOf(await lab.state()).length;
            if (driver === 'wda') {
              const status = await leg.wda.post('/actions', wdaDrag(d));
              if (status !== 200) throw new Error(`WebDriverAgent answered ${status}`);
            } else await lab.idb('ui', 'swipe', ...[...forIdb!(d.from), ...forIdb!(d.to)].map((n) => String(Math.round(n))), '--duration', String(DRAG_MS / 1000));
            await leg.wait(DRAG_SETTLE_MS);
            const front = await leg.wda.front();
            const touches = touchesOf(await lab.state()).slice(had);
            const leftApp = front !== bundle;
            reading.drags.push({ driver, ...d, front, leftApp, touches });
            if (leftApp) leg.write(`${cell}.${driver}.${d.name}.png`, await lab.screenshot());
            if (leftApp) await launch();
          });
        }
      }
    });
  }
  await lab.close();
  return answer;
}

/** The leg `name` run whole: its answer, written as `answer.json` too. */
export async function measure(name: string, leg: Leg, o: { apps: readonly LabApp[]; drags: boolean }): Promise<Answer> {
  const legs: Record<string, () => Promise<Answer>> = { a188: () => a188(leg, o.apps), a192: () => a192(leg, o.apps), a219: () => a219(leg, o.drags) };
  const run = legs[name];
  if (run === undefined) throw new Error(`no leg ${name} (${Object.keys(legs).join(', ')})`);
  const answer = await run();
  leg.write('answer.json', json(answer));
  return answer;
}

/** The real WebDriverAgent on the measurement's own port, started at its first call. */
function realWda(udid: string): MeasureWda & { shutdown(): Promise<void> } {
  const server = new WdaServer({ udid, port: MEASURE_WDA_PORT, derivedDataPath: LAB_WDA_DERIVED_DATA });
  return {
    source: () => server.source(),
    async front() {
      await server.ensureRunning();
      return String(((await server.activeAppInfo()) as { value?: { bundleId?: unknown } }).value?.bundleId);
    },
    async post(route, body) {
      await server.ensureRunning();
      const { sessionId } = (await server.source()) as { sessionId?: string };
      const res = await fetch(`http://127.0.0.1:${MEASURE_WDA_PORT}/session/${sessionId}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
      return res.status;
    },
    shutdown: () => server.shutdown(),
  };
}

async function main(): Promise<number> {
  const { values } = parseArgs({ options: { leg: { type: 'string' }, udid: { type: 'string' }, out: { type: 'string' }, apps: { type: 'string', default: 'native' }, 'no-drags': { type: 'boolean', default: false } } });
  const { leg, udid, out } = values;
  if (leg === undefined || udid === undefined || out === undefined) throw new Error('usage: measure-ios.ts --leg a188|a192|a219 --udid <scratch simulator> --out <dir> [--apps native,react-native] [--no-drags]');
  const list = JSON.parse((await promisify(execFile)('xcrun', ['simctl', 'list', 'devices', '-j'], { maxBuffer: 64 << 20 })).stdout) as { devices: Record<string, { udid: string; name: string }[]> };
  const refused = notScratch(udid, Object.values(list.devices).flat().find((d) => d.udid === udid)?.name);
  if (refused !== undefined) throw new Error(`refused: ${refused}`);
  mkdirSync(out, { recursive: true });
  const wda = realWda(udid);
  try {
    const answer = await measure(
      leg,
      { lab: (app) => new IosLab(udid, { app, wdaPort: MEASURE_WDA_PORT }), wda, wait: pause, write: (file, data) => writeFileSync(join(out, file), data) },
      { apps: values.apps.split(',') as LabApp[], drags: !values['no-drags'] },
    );
    for (const m of answer.missing) console.error(`missing: ${m}`);
    return answer.missing.length === 0 ? 0 : 1;
  } finally {
    await wda.shutdown();
  }
}

if (isMain(import.meta.url)) process.exit(await main());
