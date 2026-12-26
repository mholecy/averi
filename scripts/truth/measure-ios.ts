import { execFile } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { iosGestureBand, iosSidewaysStatusBand, iosStatusBand } from '../../src/adapters/ios-screen-bands.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { WdaServer } from '../../src/adapters/wda.js';
import { tapElement, type TapAdapter } from '../../src/interact/tap.js';
import { tapText } from '../../src/mcp/tool-text.js';
import { emptyFrame, framesOnly } from '../../src/ui-tree/placed.js';
import { clipsOf } from '../../src/ui-tree/scroll-clips.js';
import { errorMessage } from '../../src/util/error-message.js';
import { eyesOn } from '../../src/verify/eyes.js';
import { isMain } from '../is-main.js';
import { IosLab, LAB_APP, LAB_WDA_DERIVED_DATA, pause, runtimeName, simulatorsOf, type RawTree } from './lab-device.js';
import { FOCUS_LEG, iosFocus } from './measure-focus.js';
import { iosPair, PAIR_LEG } from './measure-pair.js';
import { isWdaLeg, measureWda, wdaGround } from './measure-wda.js';
import { labId, type Insets, type LabApp, type LabState, type ProbeEvent, type Rect } from './schema.js';
import { MEASURE_WDA_PORT, notScratch } from './scratch-sims.js';

/**
 * One leg of the owner's iOS measurement on one fresh simulator (batch/lab-measure-ios.ts creates it, installs the lab
 * apps and calls this). Raw readings go beside `answer.json`, which says what they hold in the question's own terms:
 *
 * - `drivers`: one cell launched and read by both, so that a WebDriverAgent or idb that does not work here is known
 *   before the long builds and legs; it builds the lab's WebDriverAgent when there is none.
 * - `a188`: the WDA and idb trees of the lists of bare rows (native bare-rows, bare-rows-uikit; rn-bare-rows), and
 *   whether src/ui-tree/scroll-clips.ts#Clips.mainScrollViews leaves each list out as empty; not whole when no list
 *   held a bare row, the thing the question is about.
 * - `a192`: every secure field's raw idb and WDA node empty, focused, typed and 3 s later (native secure-fields,
 *   rn-secure), and the attributes whose value tells empty from typed, focused or not.
 * - `a219`: the window's safe area upright and on its side, beside what src/adapters/ios-screen-bands.ts tables, and
 *   what became of drags that touch down in the bottom inset, by idb and by WebDriverAgent (DragOutcome).
 * - `a245`: nested-controls — a raw tap at the centre of each target that has a second control there, which of the two
 *   logged it, both nodes as WDA and idb list them, and averi's own reply to a tap on the target over each tree.
 * - `a243`: top-control and top-control-landscape — whether raw taps at the heights of BAND_YS reach a control that
 *   lies there or the status bar (BandTaker), and the safe area beside them.
 *
 * - `a252-actions`, `a252-idle`: measure-wda.ts's, what a WebDriverAgent read costs; `--work` is the folder the first
 *   copies and builds WebDriverAgent in, removed at the end.
 * - `a253-pair`: measure-pair.ts's, how short the pause between averi's two captures may be; no WebDriverAgent.
 * - `a259`: measure-focus.ts's, how short a fill's wait between its focus tap and its first key may be; none either.
 *
 * In `a245` and `a243` what nothing logged is missing: it is never read as the other one's. The first UNTOLD_SHOTS of them in
 * a cell are shown, `<cell>.untold.<which>.png`.
 *
 * A tree counts only when it shows the cell: one of another screen is missing, never a reading. `treesOf` reads both
 * together and asks again; `keepHeld` reads each by itself and asks again, so that one failing leaves the other.
 *
 *   node --import tsx scripts/truth/measure-ios.ts --leg drivers|a188|a192|a219|a245|a243|a252-actions|a252-idle|a253-pair|a259
 *        --udid <scratch simulator> --out <dir> [--apps native,react-native] [--unbuilt react-native] [--no-drags] [--no-upright]
 *        [--work <dir>]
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
export type MeasureLab = Pick<IosLab, 'launch' | 'state' | 'trees' | 'describeAll' | 'tap' | 'idb' | 'screenshot' | 'close'>;

export interface Leg {
  lab(app: LabApp): MeasureLab;
  wda: MeasureWda;
  write(file: string, data: string | Buffer): void;
  wait(ms: number): Promise<unknown>;
}

/** A simulator's model (its simctl device type) and OS, as simctl lists it. */
export interface MeasuredDevice {
  model: string;
  runtime: string;
}

/** What a leg found: `missing` empty when it measured all it was asked. */
export interface Answer {
  leg: string;
  /** The simulator measured. */
  device?: MeasuredDevice;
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

const RETRY_MS = 2000;
/** `f`, asked once more when it throws: a simulator's first launch and first WebDriverAgent start can fail cold. */
const retryOnce = <T>(leg: Leg, f: () => Promise<T>): Promise<T> => f().catch(async () => (await leg.wait(RETRY_MS), f()));

/** Whether a raw tree lists a node named `text` whole. */
const listsText = (tree: unknown, text: string): boolean => [...rawNodes(tree)].some((n) => [n.AXLabel, n.label, n.name, n.value].includes(text));
/** Whether a raw tree lists a node the lab identifies as `cell`'s. */
const listsNodeOf = (tree: unknown, cell: string): boolean => [...rawNodes(tree)].some((n) => [n.AXUniqueId, n.rawIdentifier, n.name].some((id) => typeof id === 'string' && id.startsWith(labId(cell, ''))));

/**
 * Both trees of the screen, and which of them do not show it (`shows`), read a second time when one does not: idb's
 * list can come empty, and WebDriverAgent's be SpringBoard's, with the app up.
 */
async function treesOf(leg: Leg, lab: MeasureLab, shows: (tree: unknown) => boolean): Promise<{ trees: RawTree[]; off: string | undefined }> {
  const read = async () => {
    const trees = await lab.trees();
    const off = trees.filter((t) => !shows(JSON.parse(t.payload))).map((t) => t.source);
    return { trees, off: off.length === 0 ? undefined : `the ${off.join(' and ')} tree${off.length > 1 ? 's do' : ' does'} not show the cell` };
  };
  const first = await retryOnce(leg, read);
  if (first.off === undefined) return first;
  await leg.wait(RETRY_MS);
  return read();
}

async function drivers(leg: Leg): Promise<Answer> {
  const answer: Answer = { leg: 'drivers', question: 'Do idb and WebDriverAgent both read the lab app on this simulator?', missing: [], readings: [] };
  const lab = leg.lab('native');
  const cell = 'insets';
  await attempt(answer, cell, async () => {
    await retryOnce(leg, () => lab.launch(cell));
    const { trees, off } = await treesOf(leg, lab, (t) => listsText(t, cell));
    for (const t of trees) leg.write(`${cell}${t.suffix}`, t.payload);
    if (off !== undefined) throw new Error(off);
    answer.readings.push({ cell, trees: trees.map((t) => t.source) });
  });
  await lab.close();
  return answer;
}

// ------------------------------------------------------------------------------------------------ A188

export const BARE_CELLS: Record<LabApp, readonly string[]> = { native: ['bare-rows', 'bare-rows-uikit'], 'react-native': ['rn-bare-rows'] };
/** The one text of each of those cells, over its list. */
const BARE_TITLE = 'Bare rows';
/** How far a scroll view's edge may lie from where the app says its list's is. */
const SAME_EDGE = 4;
/** A bare row's height in each of those cells. */
const BARE_ROW = 88;
const near = (a: number, b: number, slop: number): boolean => Math.abs(a - b) <= slop;
/** A row as the question means it: an unnamed container of a row's height, with nothing but such frames in it. */
const isBareRow = (n: UiNode): boolean => emptyFrame(n) && framesOnly(n) && n.rect !== undefined && near(n.rect.height, BARE_ROW, SAME_EDGE);

/** What averi makes of a WDA tree's scroll views: each as listed, what lies under it, and the ones its rule keeps. */
export function scrollViewsIn(source: unknown, screen: Rect) {
  const tree = parseWdaSourceValue(source);
  const clips = clipsOf(tree, { ancestry: true, unclipped: true });
  const main = clips.mainScrollViews(screen, () => false);
  const kept = main.kind === 'drawn' ? [...main.views, ...main.bare.map((v) => v.node)] : [];
  return clips.scrollViewsOn(screen, () => false).map(({ node }) => {
    const under = [...everyNode(node)].filter((n) => n !== node);
    const roles: Record<string, number> = {};
    for (const n of under) roles[n.role] = (roles[n.role] ?? 0) + 1;
    const named = under.filter((n: UiNode) => Boolean(n.label) || Boolean(n.identifier) || Boolean(n.value)).length;
    return { rect: node.rect, nodesUnder: under.length, namedUnder: named, rolesUnder: roles, bareRows: under.filter(isBareRow).length, leftOutAsEmpty: !kept.includes(node) };
  });
}

/** What averi makes of the app's own list, WDA's scroll view in its place, and how many bare rows WDA lists in it. */
function listAnswer(list: Rect, views: ReturnType<typeof scrollViewsIn>): { list: string; bareRows: number } {
  const same = (r: Rect | undefined) =>
    r !== undefined && near(r.x, list.x, SAME_EDGE) && near(r.y, list.y, SAME_EDGE) && near(r.x + r.width, list.x + list.width, SAME_EDGE) && near(r.y + r.height, list.y + list.height, SAME_EDGE);
  const at = views.filter((v) => same(v.rect));
  const bareRows = Math.max(0, ...at.map((v) => v.bareRows));
  if (at.length === 0) return { list: 'no scroll view matches', bareRows };
  if (at.every((v) => v.nodesUnder === 0)) return { list: 'listed with nothing under it', bareRows };
  return { list: at.every((v) => v.leftOutAsEmpty) ? 'left out as empty' : 'kept', bareRows };
}

async function a188(leg: Leg, apps: readonly LabApp[]): Promise<Answer> {
  const answer: Answer = { leg: 'a188', question: 'Does WDA list a list of bare unnamed rows so that Clips.mainScrollViews leaves it out as empty?', missing: [], readings: [] };
  for (const app of apps) {
    const lab = leg.lab(app);
    for (const cell of BARE_CELLS[app]) {
      await attempt(answer, cell, async () => {
        const state = await retryOnce(leg, () => lab.launch(cell));
        const { trees, off } = await treesOf(leg, lab, (t) => listsText(t, BARE_TITLE));
        for (const t of trees) leg.write(`${cell}${t.suffix}`, t.payload);
        leg.write(`${cell}.state.json`, json(state));
        leg.write(`${cell}.png`, await lab.screenshot());
        if (off !== undefined) throw new Error(off);
        const list = state.scrollViews?.list;
        if (list === undefined) throw new Error('the app reports no list');
        const wdaScrollViews = scrollViewsIn(payloadOf(trees, 'wda'), state.screen);
        answer.readings.push({ app, cell, ...listAnswer(list, wdaScrollViews), appSaysListAt: list, wdaScrollViews });
      });
    }
    await lab.close();
  }
  const read = answer.readings as { bareRows: number }[];
  if (read.length > 0 && read.every((x) => x.bareRows === 0)) answer.missing.push("no cell's list held a bare row (an unnamed container of a row's height): what the question asks about was not listed");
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
      const state = await retryOnce(leg, () => lab.launch(cell));
      const read = async (keep?: string) => {
        const { trees, off } = await treesOf(leg, lab, (t) => listsNodeOf(t, cell));
        if (keep !== undefined) for (const t of trees) leg.write(`${cell}.${keep}${t.suffix}`, t.payload);
        if (off !== undefined) throw new Error(off);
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
            // The typed field has the focus: what also sets it apart from the empty one that has it is the text's doing.
            const apart = toldApartBy(nodes.empty ?? {}, nodes.settled ?? {});
            const apartFocused = toldApartBy(nodes.focused ?? {}, nodes.settled ?? {});
            return { ...nodes, emptyFromTypedBy: apart.filter((k) => apartFocused.includes(k)), byFocusAlone: apart.filter((k) => !apartFocused.includes(k)) };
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

/** How far from where a touch was sent the app may see it. */
const TOUCH_SLOP = 2;
const touchesAt = (a: XY, b: XY): boolean => near(a[0], b[0], TOUCH_SLOP) && near(a[1], b[1], TOUCH_SLOP);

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
  return ways.find((k) => touchesAt(k.seenAt(sent), seen))?.sentFor;
}

/** What an injected drag did, by the app in front after it and the touch the app logged, if any. */
export type DragOutcome = 'left the app' | 'stayed, touch seen' | 'stayed, touch seen elsewhere' | 'stayed, no touch';

/** Where each touch the app logged began, in order (a `touch` event's tag is `x,y`). */
const touchesOf = (s: LabState | undefined): XY[] => pointsOf(s?.events ?? [], 'touch');

/** The points the events of `kind` name, in order: each one's tag is `x,y`. */
const pointsOf = (events: readonly ProbeEvent[], kind: ProbeEvent['kind']): XY[] =>
  events.filter((e) => e.kind === kind).map((e) => {
    const [x, y] = e.tag.split(',').map(Number);
    return [x, y];
  });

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

/** `cell` launched and turned on its side when `sideways`: its state as it is then held, and what turned it. */
async function launchHeld(leg: Leg, lab: MeasureLab, cell: string, sideways: boolean): Promise<{ state: LabState; turnedBy: string }> {
  const s = await retryOnce(leg, () => lab.launch(cell));
  if (!sideways || s.screen.width > s.screen.height) return { state: s, turnedBy: 'the app' };
  // An iPad may not turn for an app alone: WebDriverAgent turns the device.
  await leg.wda.post('/orientation', { orientation: 'LANDSCAPE' });
  await leg.wait(2000);
  return { state: (await lab.state()) ?? s, turnedBy: 'WebDriverAgent' };
}

const heldOf = (screen: Rect): 'sideways' | 'upright' => (screen.width > screen.height ? 'sideways' : 'upright');

/** `cell` launched again to go on with: throws when it is not held as it was asked to be. */
async function relaunchHeld(leg: Leg, lab: MeasureLab, cell: string, sideways: boolean): Promise<void> {
  const held = heldOf((await launchHeld(leg, lab, cell, sideways)).state.screen);
  if (held !== (sideways ? 'sideways' : 'upright')) throw new Error(`launched again, the screen is held ${held}`);
}

/** Both trees and the screenshot of a held cell, each by itself: one that fails is missing and leaves the others. */
async function keepHeld(answer: Answer, leg: Leg, lab: MeasureLab, cell: string): Promise<void> {
  const dump = (source: 'wda' | 'idb', read: () => Promise<string>) =>
    attempt(answer, `${cell} ${source} tree`, () =>
      // Another screen's tree is read again too, as in `treesOf`.
      retryOnce(leg, async () => {
        const payload = await read();
        leg.write(`${cell}.${source}.json`, payload);
        if (!listsText(JSON.parse(payload), cell)) throw new Error('does not show the cell');
      }),
    );
  await dump('wda', async () => json(await retryOnce(leg, () => leg.wda.source())));
  await dump('idb', () => lab.describeAll());
  await attempt(answer, `${cell} screenshot`, async () => leg.write(`${cell}.png`, await lab.screenshot()));
}

async function a219(leg: Leg, withDrags: boolean): Promise<Answer> {
  const answer: Answer = { leg: 'a219', question: "What is this device's bottom safe-area inset upright and on its side, and does an injected drag that starts in it leave the app?", missing: [], readings: [] };
  const lab = leg.lab('native');
  const bundle = LAB_APP.native.bundle;
  for (const cell of ['insets', 'insets-landscape']) {
    await attempt(answer, cell, async () => {
      const sideways = cell === 'insets-landscape';
      const relaunch = () => relaunchHeld(leg, lab, cell, sideways);
      const { state, turnedBy } = await launchHeld(leg, lab, cell, sideways);
      const { screen, safeArea } = state;
      const held = heldOf(screen);
      const band = iosGestureBand(screen);
      const reading = { cell, held, turnedBy, screen, safeArea: safeArea ?? null, tabledPortraitBottom: band === undefined ? 0 : Math.max(screen.width, screen.height) - band.upright, tabledSidewaysBottom: band === undefined ? 0 : Math.min(screen.width, screen.height) - band.sideways, drags: [] as unknown[] };
      // The insets are the app's own word: kept before the device is asked anything more.
      answer.readings.push(reading);
      await keepHeld(answer, leg, lab, cell);
      if (held !== (sideways ? 'sideways' : 'upright')) throw new Error(`the screen is held ${held}`);
      if (safeArea === undefined) throw new Error('the app reports no safe area');
      if (!withDrags) return;
      const probe: XY = [100, 150];
      // Its failure loses idb's drags alone.
      const { logged, sends } = await loggedOf(leg, lab, probe).catch(() => ({ logged: [], sends: TAP_SENDS }));
      if (sends > 1) await relaunch();
      const seen = pointsOf(logged, 'touch').at(0);
      const forIdb = seen === undefined ? undefined : idbPointOf(screen, probe, seen);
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
            const at = touches[0] as XY | undefined;
            const delivered = at !== undefined && touchesAt(at, d.from);
            const outcome: DragOutcome = leftApp ? 'left the app' : at === undefined ? 'stayed, no touch' : delivered ? 'stayed, touch seen' : 'stayed, touch seen elsewhere';
            reading.drags.push({ driver, ...d, outcome, front, leftApp, touches });
            const control = d.name.endsWith('-above');
            const what = `${cell} ${driver} ${d.name}`;
            // Without its control a drag from the inset says nothing: it may never have been injected, or elsewhere.
            if (at !== undefined && !delivered) answer.missing.push(`${what}: sent from ${d.from.join(',')}, seen at ${at.join(',')}`);
            else if (control && at === undefined) answer.missing.push(`${what}: the app saw no touch of the control drag sent from ${d.from.join(',')}`);
            try {
              if (leftApp || !control) leg.write(`${cell}.${driver}.${d.name}.png`, await lab.screenshot());
            } finally {
              // What a drag the app saw nothing of, or one upwards, left over the app (an iPad's Dock) is not the next one's.
              if (leftApp || at === undefined || d.name.startsWith('up-')) await relaunch();
            }
          });
        }
      }
    });
  }
  await lab.close();
  return answer;
}

// ------------------------------------------------------------------------------------------------ A245

export const NESTED_CELL = 'nested-controls';
/** The cell's rows (Nested.swift): each a target, and `<row>.over`, the second control over its centre. */
export const NESTED_TAGS: readonly string[] = ['swiftui', 'uikit'].flatMap((kit) => ['inside', 'beside', 'handler', 'beneath'].map((row) => `${kit}.${row}`));
const TAP_SETTLE_MS = 500;
/** How far in from the target's left edge its own part is tapped, clear of the control. */
const CLEAR_OF_CONTROL = 30;

/** How often a tap is sent while the app logs nothing: one may be lost. */
const TAP_SENDS = 3;

/**
 * What the app logged of a raw tap sent to idb as `sent`, sent again while it logged nothing, `most` times in all, and
 * how many were sent; throws when its state cannot be read. A send that logged nothing in time may yet log: after more
 * than one, or none logged, only a cell launched again keeps that line out of the next tap's.
 */
async function loggedOf(leg: Leg, lab: MeasureLab, sent: XY, most = TAP_SENDS): Promise<{ logged: ProbeEvent[]; sends: number }> {
  const events = async () => {
    const s = await lab.state();
    if (s === undefined) throw new Error("the app's state could not be read");
    return s.events;
  };
  const had = (await events()).length;
  for (let sends = 1; ; sends++) {
    await lab.tap(...sent);
    await leg.wait(TAP_SETTLE_MS);
    const logged = (await events()).slice(had);
    if (logged.length > 0 || sends >= most) return { logged, sends };
  }
}
const saidOf = (logged: readonly ProbeEvent[]): string => logged.map((e) => `${e.kind} ${e.tag}`.trim()).join('; ') || 'nothing';

/** How many of a cell's untold taps are shown. */
const UNTOLD_SHOTS = 6;

/** The screenshots of a cell's untold taps: `take` one while it may be needed, `keep` it as `which`'s. One that fails costs no reading. */
function untoldShots(leg: Leg, lab: MeasureLab, cell: string) {
  let kept = 0;
  return {
    take: async (): Promise<Buffer | undefined> => (kept < UNTOLD_SHOTS ? lab.screenshot().catch(() => undefined) : undefined),
    keep(which: string, shot: Buffer | undefined): void {
      if (shot === undefined) return;
      kept++;
      leg.write(`${cell}.untold.${which}.png`, shot);
    },
  };
}

/** Which of row `tag`'s two logged a tap; undefined when neither did. */
export function tookTap(logged: readonly ProbeEvent[], tag: string): 'the control' | 'the target' | 'both' | undefined {
  const fired = (t: string) => logged.some((e) => e.kind === 'tap' && e.tag === t);
  const [target, control] = [fired(tag), fired(`${tag}.over`)];
  if (target && control) return 'both';
  return control ? 'the control' : target ? 'the target' : undefined;
}

/** averi's reply to `tap id:"<id>"` with `tree` on the screen and `shot` its screenshot: its own verb over a recording, nothing sent to the device. */
async function averisReply(tree: UiNode, id: string, screen: Rect, shot: Buffer): Promise<string> {
  const { width, height } = screen;
  const adapter = { uiTree: async () => tree, tap: async () => {}, screenshot: async () => shot, viewport: async () => ({ width, height, statusBand: iosStatusBand(screen), sidewaysStatusBand: iosSidewaysStatusBand(screen) }), settleCadenceMs: 1 };
  const selector = `id:"${id}"`;
  try {
    return tapText(selector, await tapElement(adapter satisfies Partial<TapAdapter> as unknown as TapAdapter, selector, { eyes: eyesOn(adapter), ambiguous: 'refuse', timeoutMs: 2000 }));
  } catch (e) {
    return `ERROR ${errorMessage(e)}`;
  }
}

async function a245(leg: Leg): Promise<Answer> {
  const answer: Answer = { leg: 'a245', question: 'Of two overlapping controls, which takes a tap at the centre of the target, what do WDA and idb list of the two, and what does averi reply?', missing: [], readings: [] };
  const lab = leg.lab('native');
  const cell = NESTED_CELL;
  let shown: { wda: unknown; idb: unknown; shot: Buffer; screen: Rect } | undefined;
  await attempt(answer, `${cell} trees`, async () => {
    const { screen } = await retryOnce(leg, () => lab.launch(cell));
    const { trees, off } = await treesOf(leg, lab, (t) => listsNodeOf(t, cell));
    for (const t of trees) leg.write(`${cell}${t.suffix}`, t.payload);
    const shot = await lab.screenshot();
    leg.write(`${cell}.png`, shot);
    if (off !== undefined) throw new Error(off);
    shown = { wda: payloadOf(trees, 'wda'), idb: payloadOf(trees, 'idb'), shot, screen };
  });
  const shots = untoldShots(leg, lab, cell);
  for (const tag of NESTED_TAGS) {
    await attempt(answer, `${cell} ${tag}`, async () => {
      const launch = () => retryOnce(leg, () => lab.launch(cell));
      const { frames } = await launch();
      const [target, over] = [frames[tag], frames[`${tag}.over`]];
      if (target === undefined || over === undefined) throw new Error('the app reports no frame');
      const untold = async (why: string): Promise<never> => {
        shots.keep(tag, await shots.take());
        throw new Error(why);
      };
      const y = Math.round(target.y + target.height / 2);
      const { logged: clear } = await loggedOf(leg, lab, [Math.round(target.x) + CLEAR_OF_CONTROL, y]);
      if (tookTap(clear, tag) !== 'the target') await untold(`a tap on the target clear of the control was not the target's: the app logged ${saidOf(clear)}`);
      const at: XY = [Math.round(target.x + target.width / 2), y];
      // Launched again: what a clear tap logs late is not the centre tap's.
      await launch();
      const { logged } = await loggedOf(leg, lab, at);
      const took = tookTap(logged, tag);
      if (took === undefined) await untold(`neither took the tap at ${at.join(',')}: the app logged ${saidOf(logged)}`);
      const id = labId(cell, tag);
      const listed = async (raw: unknown, tree: () => UiNode) => ({ target: rawNode(raw, id) ?? null, over: rawNode(raw, `${id}.over`) ?? null, averi: await averisReply(tree(), id, shown!.screen, shown!.shot) });
      answer.readings.push({
        tag,
        tappedAt: at,
        took,
        logged: logged.map(({ kind, tag: t }) => ({ kind, tag: t })),
        frames: { target, over },
        ...(shown !== undefined && { wda: await listed(shown.wda, () => parseWdaSourceValue(shown!.wda)), idb: await listed(shown.idb, () => parseIdbDescribeAll(JSON.stringify(shown!.idb))) }),
      });
    });
  }
  await lab.close();
  return answer;
}

// ------------------------------------------------------------------------------------------------ A243

/** The heights tapped, in points from the screen's top: across the iPad's 32-pt top inset and just past it. */
export const BAND_YS = [4, 10, 16, 22, 28, 32, 36] as const;
/** Where the iPad mini's record draws its clock, from the left edge, and its battery, from the right one. */
const CLOCK_IN = 36;
const BATTERY_IN = 31;

export interface BandPoint {
  under: 'clock' | 'middle' | 'battery';
  at: XY;
}

/** The points tapped on a screen as it is held: BAND_YS at three places across it, clear of its side insets. */
export function bandPoints({ width }: Pick<Rect, 'width' | 'height'>, { left, right }: Pick<Insets, 'left' | 'right'>): BandPoint[] {
  const xs = { clock: left + CLOCK_IN, middle: Math.round(width / 2), battery: width - right - BATTERY_IN };
  return BAND_YS.flatMap((y) => (['clock', 'middle', 'battery'] as const).map((under) => ({ under, at: [Math.round(xs[under]), y] as const })));
}

/** Whose a tap at the screen's top was, by what logged it: TopControl's own tap, or its scroll view asked to go to the top. */
export type BandTaker = "the app's control" | 'the status bar' | 'both' | 'left the app';

/** `BandTaker` of a tap at `at`, the app still `inFront` after it or not; undefined when nothing tells it, a touch the control did not act on included. */
export function bandTaker(logged: readonly ProbeEvent[], at: XY, inFront: boolean): BandTaker | undefined {
  const control = pointsOf(logged, 'tap').some((p) => touchesAt(p, at));
  const bar = logged.some((e) => e.kind === 'statusbar');
  if (control) return bar ? 'both' : "the app's control";
  if (bar) return 'the status bar';
  return inFront ? undefined : 'left the app';
}

/** A point of the control far below any bar: a tap there tells idb's points, and that the control still takes taps. */
const FAR_BELOW: XY = [100, 150];

async function a243(leg: Leg, upright: boolean): Promise<Answer> {
  const answer: Answer = { leg: 'a243', question: "Does a tap at the screen's top reach a control of the app lying there, or the status bar?", missing: [], readings: [] };
  const lab = leg.lab('native');
  for (const cell of [...(upright ? ['top-control'] : []), 'top-control-landscape']) {
    await attempt(answer, cell, async () => {
      const sideways = cell === 'top-control-landscape';
      const { state, turnedBy } = await launchHeld(leg, lab, cell, sideways);
      const { screen, safeArea, frames } = state;
      const held = heldOf(screen);
      const reading = { cell, held, turnedBy, screen, safeArea: safeArea ?? null, control: frames.control ?? null, taps: [] as unknown[] };
      answer.readings.push(reading);
      await keepHeld(answer, leg, lab, cell);
      if (held !== (sideways ? 'sideways' : 'upright')) throw new Error(`the screen is held ${held}`);
      if (safeArea === undefined) throw new Error('the app reports no safe area');
      const c = frames.control;
      if (c === undefined || c.x > 0 || c.y > 0 || c.x + c.width < screen.width) throw new Error(`the control does not lie across the screen's top: ${JSON.stringify(c)}`);
      const { logged: first, sends } = await loggedOf(leg, lab, FAR_BELOW);
      const seen = pointsOf(first, 'tap').at(0);
      const forIdb = seen === undefined ? undefined : idbPointOf(screen, FAR_BELOW, seen);
      if (forIdb === undefined) throw new Error(`a tap at ${FAR_BELOW.join(',')} was not the control's, or elsewhere than any rotation puts it: the app logged ${saidOf(first)}`);
      const shots = untoldShots(leg, lab, cell);
      /** Whether every tap sent is accounted for and the control takes them: if not, the cell is launched again before the next one. */
      let clean = sends === 1;
      const ask = async (at: XY) => {
        if (!clean) await relaunchHeld(leg, lab, cell, sideways);
        clean = false;
        const { logged } = await loggedOf(leg, lab, forIdb(at), 1);
        const told = bandTaker(logged, at, true);
        const said = { logged: logged.map(({ kind, tag }) => ({ kind, tag })) };
        if (told === "the app's control") {
          clean = true;
          return { took: told, said };
        }
        const shot = told === undefined ? await shots.take() : undefined;
        const front = told === undefined ? await leg.wda.front().catch(() => undefined) : undefined;
        const after = await loggedOf(leg, lab, forIdb(FAR_BELOW)).catch(() => undefined);
        const next = after && pointsOf(after.logged, 'tap').some((p) => touchesAt(p, FAR_BELOW));
        clean = told !== undefined && next === true && after?.sends === 1;
        // WebDriverAgent can name SpringBoard with the app up: its word holds only where the app logs no more either.
        const left = front !== undefined && front !== LAB_APP.native.bundle && after?.logged.length === 0;
        return { took: bandTaker(logged, at, !left), shot, said: { ...said, ...(front !== undefined && { front }), ...(next !== undefined && { controlTakesTheNext: next }) } };
      };
      for (const { under, at } of bandPoints(screen, safeArea)) {
        await attempt(answer, `${cell} ${under} ${at.join(',')}`, async () => {
          const first = await ask(at);
          // Asked once more when nothing was logged to tell it: one tap may be lost, and an app left once is not yet a rule.
          const again = first.took === undefined || first.took === 'left the app' ? await ask(at) : undefined;
          const last = again ?? first;
          const differ = again !== undefined && again.took !== first.took && [first.took, again.took].includes('left the app');
          const took = differ ? undefined : last.took;
          reading.taps.push({ under, at, ...(took !== undefined && { took }), ...last.said, ...(again !== undefined && { askedBefore: first.said }) });
          if (took !== undefined) return;
          shots.keep(`${under}-${at[1]}`, last.shot ?? first.shot);
          throw new Error(`neither of two asks tells whose it was, or they differ: ${JSON.stringify([first.said, last.said])}`);
        });
      }
    });
  }
  await lab.close();
  return answer;
}

/** What each leg reads of an app: a leg run without that app misses every one of them. */
const READ_OF: Record<string, ((app: LabApp) => readonly string[]) | undefined> = {
  a188: (app) => BARE_CELLS[app],
  a192: (app) => SECURE_CELLS[app].tags.map((tag) => `${SECURE_CELLS[app].cell} ${tag}`),
};

export interface MeasureOptions {
  apps: readonly LabApp[];
  /** Apps the leg reads that could not be built or installed: what they would have shown is missing. */
  unbuilt?: readonly LabApp[];
  drags: boolean;
  /** `a243`: false leaves the upright cell out. */
  upright?: boolean;
  device?: MeasuredDevice;
}

/** The leg `name` run whole: its answer, written as `answer.json` too. */
export async function measure(name: string, leg: Leg, o: MeasureOptions): Promise<Answer> {
  const legs: Record<string, () => Promise<Answer>> = { drivers: () => drivers(leg), a188: () => a188(leg, o.apps), a192: () => a192(leg, o.apps), a219: () => a219(leg, o.drags), a245: () => a245(leg), a243: () => a243(leg, o.upright ?? true) };
  const run = legs[name];
  if (run === undefined) throw new Error(`no leg ${name} (${Object.keys(legs).join(', ')})`);
  const answer: Answer = { ...(o.device !== undefined && { device: o.device }), ...(await run()) };
  for (const app of o.unbuilt ?? []) answer.missing.push(...(READ_OF[name]?.(app) ?? []).map((what) => `${what}: the ${app} app was not built and installed`));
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
  const { values } = parseArgs({ options: { leg: { type: 'string' }, udid: { type: 'string' }, out: { type: 'string' }, apps: { type: 'string', default: 'native' }, unbuilt: { type: 'string' }, work: { type: 'string' }, 'no-drags': { type: 'boolean', default: false }, 'no-upright': { type: 'boolean', default: false } } });
  const { leg, udid, out } = values;
  if (leg === undefined || udid === undefined || out === undefined) throw new Error('usage: measure-ios.ts --leg drivers|a188|a192|a219|a245|a243|a252-actions|a252-idle|a253-pair|a259 --udid <scratch simulator> --out <dir> [--apps native,react-native] [--unbuilt react-native] [--no-drags] [--no-upright] [--work <dir>]');
  const sim = simulatorsOf((await promisify(execFile)('xcrun', ['simctl', 'list', 'devices', '-j'], { maxBuffer: 64 << 20 })).stdout).find((d) => d.udid === udid);
  const refused = notScratch(udid, sim?.name);
  if (refused !== undefined || sim === undefined) throw new Error(`refused: ${refused}`);
  const device = { model: sim.deviceTypeIdentifier?.split('.').at(-1) ?? sim.name, runtime: runtimeName(sim.runtime) };
  mkdirSync(out, { recursive: true });
  const write = (file: string, data: string | Buffer) => writeFileSync(join(out, file), data);
  if (leg === PAIR_LEG || leg === FOCUS_LEG) {
    // Renamed into place: killed while it writes, the leg leaves the answer before.
    const keep = (so: object) => {
      write('answer.json.part', json({ device, ...so }));
      renameSync(join(out, 'answer.json.part'), join(out, 'answer.json'));
    };
    const answer = { device, ...(await (leg === PAIR_LEG ? iosPair(new IosLab(udid)) : iosFocus(udid, keep))) };
    write('answer.json', json(answer));
    for (const m of answer.missing) console.error(`missing: ${m}`);
    return answer.missing.length === 0 ? 0 : 1;
  }
  if (isWdaLeg(leg)) {
    if (values.work === undefined) throw new Error(`--leg ${leg} needs --work <dir>`);
    const ground = wdaGround({ lab: new IosLab(udid), work: values.work, write, wait: pause });
    try {
      const answer = { device, ...(await measureWda(leg, ground)) };
      write('answer.json', json(answer));
      for (const m of answer.missing) console.error(`missing: ${m}`);
      return answer.missing.length === 0 && answer.wrong === undefined ? 0 : 1;
    } finally {
      await ground.shutdown();
    }
  }
  const wda = realWda(udid);
  try {
    const answer = await measure(
      leg,
      { lab: (app) => new IosLab(udid, { app, wdaPort: MEASURE_WDA_PORT }), wda, wait: pause, write },
      { apps: values.apps.split(',') as LabApp[], unbuilt: values.unbuilt?.split(',') as LabApp[] | undefined, drags: !values['no-drags'], upright: !values['no-upright'], device },
    );
    for (const m of answer.missing) console.error(`missing: ${m}`);
    return answer.missing.length === 0 ? 0 : 1;
  } finally {
    await wda.shutdown();
  }
}

if (isMain(import.meta.url)) process.exit(await main());
