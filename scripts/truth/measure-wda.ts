import { createHash } from 'node:crypto';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { SOURCE_ROUTE, wdaProjectPath, WdaServer } from '../../src/adapters/wda.js';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { errorMessage } from '../../src/util/error-message.js';
import { median } from '../perf/stats.js';
import { LAB_APP, LAB_WDA_DERIVED_DATA, type IosLab } from './lab-device.js';
import { labId } from './schema.js';
import { MEASURE_WDA_PORT } from './scratch-sims.js';

/**
 * Backlog A252's two questions about WebDriverAgent's `/source`, as legs of measure-ios.ts on a measurement's own
 * simulator (batch/lab-measure-ios.ts: `ONLY=a252`):
 *
 * - `a252-actions` (about 5 minutes, its bound 8): WebDriverAgent asks `wdCustomActions` of every node, excluded or not.
 *   The package is copied twice into `--work`, one copy patched to leave it out when excluded (patchedSource), both built
 *   as averi builds it, and the same read timed under each, a start a block (BLOCKS), on a small and a big cell. The two
 *   trees must be equal once averi has parsed them. A source the patch does not fit leaves the leg with nothing measured.
 * - `a252-idle` (about 7 minutes, up to 14 when many places seem to wait, its bound 15): whether `waitForIdleTimeout` 10, what averi's session has, makes a read
 *   wait, against 0. The setting is switched live by `POST /session/:id/appium/settings` (FBSettingsHandler.m sets the
 *   same FBConfiguration value the capability does), so one WebDriverAgent serves both. Each trial launches a cell that
 *   moves by itself about 0.3 s after its screen appears (MOMENTS), reads once at an offset from the app's start, and
 *   again once all is still. Two screens at rest are read too: the keyboard up, and spinners that never end, which stand
 *   for a JS animation: the React Native lab app has none. Where a read seems to wait, or its times are too far apart to
 *   say, it is read again in pairs (PAIRS), and those fresh reads alone tell.
 */

// ------------------------------------------------------------------------------------------------ the ground

export type Build = 'lab' | 'unpatched' | 'patched';
/** A WebDriverAgent that is up, with its session. */
export interface WdaUp {
  /** One `GET` of a tree route: its time to the last byte, and the envelope. */
  read(route: string): Promise<{ ms: number; body: unknown }>;
  /** The session's settings, `set` changed first when given. */
  settings(set?: Record<string, unknown>): Promise<Record<string, unknown>>;
  end(): Promise<void>;
}
export interface WdaGround {
  lab: Pick<IosLab, 'launch' | 'state' | 'simctl' | 'udid' | 'close'>;
  /** The lab app's bundle identifier. */
  bundle: string;
  up(build: Build): Promise<WdaUp>;
  /** Makes the two copies of WebDriverAgent; why the patch does not fit, or undefined. */
  copies(): string | undefined;
  write(file: string, data: string): void;
  wait(ms: number): Promise<unknown>;
  now(): number;
}

/** What a leg found (measure-ios.ts#Answer): `said` its answer in a line, `wrong` what makes the change unsafe. */
export interface WdaAnswer {
  leg: string;
  question: string;
  missing: string[];
  readings: unknown[];
  /** What broke off and was read again. */
  notes?: string[];
  said?: string;
  wrong?: string;
}

/** A tree route that asks for no custom actions either. */
export const ACTIONS_ROUTE = `${SOURCE_ROUTE},customActions`;
const PATCHED_FILE = 'WebDriverAgentLib/Categories/XCUIApplication+FBHelpers.m';
const RECT_LINE = '  info[@"rect"] = wrappedSnapshot.wdRect;\n';
const ACTIONS_LINE = '  info[@"customActions"] = FBValueOrNull(wrappedSnapshot.wdCustomActions);\n';

/** FBHelpers.m with the custom actions left out when excluded; undefined when its text is not the one the patch knows. */
export function patchedSource(text: string): string | undefined {
  const parts = text.split(RECT_LINE + ACTIONS_LINE);
  if (parts.length !== 2 || text.split('wdCustomActions').length !== 2) return undefined;
  return `${parts[0]}${RECT_LINE}  if (![excludedAttributes containsObject:@"customActions"]) {\n  ${ACTIONS_LINE}  }\n${parts[1]}`;
}

/** The package copied under `work` as `unpatched` and `patched`; why the patch does not fit, nothing then copied twice. */
export function copyWda(from: string, work: string): string | undefined {
  const patched = patchedSource(readFileSync(join(from, PATCHED_FILE), 'utf8'));
  if (patched === undefined) return `the patch does not fit this WebDriverAgent (${PATCHED_FILE}): its customActions line is not where, or not as, the patch knows it`;
  for (const build of ['unpatched', 'patched']) cpSync(from, join(work, build, 'package'), { recursive: true, dereference: true });
  writeFileSync(join(work, 'patched', 'package', PATCHED_FILE), patched);
  return undefined;
}

/** The real ground: WebDriverAgent on the measurement's own port, each build in a derived data of its own. */
export function wdaGround(o: { lab: IosLab; work: string; write(file: string, data: string): void; wait(ms: number): Promise<unknown> }): WdaGround & { shutdown(): Promise<void> } {
  let running: WdaServer | undefined;
  const base = `http://127.0.0.1:${MEASURE_WDA_PORT}`;
  const shutdown = async () => {
    const server = running;
    running = undefined;
    await server?.shutdown();
  };
  return {
    lab: o.lab,
    bundle: LAB_APP.native.bundle,
    copies: () => copyWda(dirname(wdaProjectPath()), o.work),
    async up(build) {
      const own = build !== 'lab';
      const server = new WdaServer({
        udid: o.lab.udid,
        port: MEASURE_WDA_PORT,
        derivedDataPath: own ? join(o.work, build, 'derived-data') : LAB_WDA_DERIVED_DATA,
        ...(own && { resolvePackage: () => join(o.work, build, 'package', 'package.json') }),
      });
      running = server;
      const { sessionId } = (await server.source()) as { sessionId?: string };
      const ask = async (route: string, init?: RequestInit): Promise<{ sessionId?: string; value?: unknown }> => {
        const res = await fetch(`${base}${route}`, { ...init, signal: AbortSignal.timeout(45_000) });
        const body = (await res.json()) as { sessionId?: string; value?: unknown };
        if (!res.ok) throw new Error(`WDA ${route.split('?')[0]}: HTTP ${res.status}`);
        if (body.sessionId !== sessionId) throw new Error(`WDA ${route.split('?')[0]} was answered by another session`);
        return body;
      };
      return {
        async read(route) {
          const from = performance.now();
          const body = await ask(route);
          return { ms: performance.now() - from, body };
        },
        async settings(set) {
          const route = `/session/${sessionId}/appium/settings`;
          const body = await ask(route, set && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings: set }) });
          return body.value as Record<string, unknown>;
        },
        end: shutdown,
      };
    },
    write: o.write,
    wait: o.wait,
    now: () => performance.now(),
    async shutdown() {
      await shutdown();
      rmSync(o.work, { recursive: true, force: true });
    },
  };
}

// ------------------------------------------------------------------------------------------------ what a read holds

const tenth = (ms: number): number => Math.round(ms * 10) / 10;
const why = (e: unknown): string => errorMessage(e).split('\n')[0];
const shows = (tree: UiNode, cell: string): boolean => [...everyNode(tree)].some((n) => n.identifier?.startsWith(labId(cell, '')) === true);

/** The nodes one tree holds and the other does not, by role, texts and place, counted both ways. */
export function differing(a: UiNode, b: UiNode): number {
  const count = new Map<string, number>();
  const add = (tree: UiNode, by: number) => {
    for (const { role, label, identifier, value, rect } of everyNode(tree)) {
      const key = JSON.stringify([role, label, identifier, value, rect]);
      count.set(key, (count.get(key) ?? 0) + by);
    }
  };
  add(a, 1);
  add(b, -1);
  return [...count.values()].reduce((sum, n) => sum + Math.abs(n), 0);
}

// ------------------------------------------------------------------------------------------------ a252-actions

export const BLOCKS = ['unpatched', 'patched', 'patched', 'unpatched', 'unpatched', 'patched'] as const;
export const SCREENS = [{ size: 'small', cell: 'scroll-bounded' }, { size: 'big', cell: 'sheet-long-list' }] as const;
export const READS = 20;
/** Read before a block's own, not timed: the first ones after a start or a launch are dearer. */
const WARM = 2;
const STILL_MS = 1000;
/** The change is worth a patched WebDriverAgent from here: its share of the big screen's read, and in ms. */
export const ACTIONS_GO = { share: 0.2, ms: 10 } as const;

interface ActionsBlock {
  block: number;
  build: (typeof BLOCKS)[number];
  size: string;
  cell: string;
  nodes: number;
  medianMs: number;
  ms: number[];
  /** Whether a node of the raw tree still has the key. */
  asked: boolean;
  /** The parsed tree's digest. */
  tree: string;
}

export async function actions(g: WdaGround, over: () => boolean): Promise<WdaAnswer> {
  const answer: WdaAnswer = { leg: 'a252-actions', question: "What share of a /source read is WebDriverAgent's wdCustomActions of every node, and is averi's tree the same without it?", missing: [], readings: [] };
  const misfit = g.copies();
  if (misfit !== undefined) return { ...answer, missing: [misfit] };
  const kept = new Set<string>();
  // Both built, and one after the other started, before the first block: no block pays a build.
  for (const build of ['unpatched', 'patched'] as const) await (await g.up(build)).end();
  for (const [block, build] of BLOCKS.entries()) {
    if (over()) {
      answer.missing.push(`block ${block + 1} (${build}): past the leg's bound`);
      continue;
    }
    let wda: WdaUp | undefined;
    try {
      wda = await g.up(build);
      for (const { size, cell } of SCREENS) {
        await g.lab.launch(cell);
        await g.wait(STILL_MS);
        for (let i = 0; i < WARM; i++) await wda.read(ACTIONS_ROUTE);
        const ms: number[] = [];
        let body: unknown;
        for (let i = 0; i < READS; i++) {
          const read = await wda.read(ACTIONS_ROUTE);
          ms.push(tenth(read.ms));
          body = read.body;
        }
        const tree = parseWdaSourceValue(body);
        if (!shows(tree, cell)) throw new Error(`the tree does not show ${cell}`);
        const file = `${cell}.${build}.wda.json`;
        if (!kept.has(file)) g.write(file, `${JSON.stringify(body, null, 1)}\n`);
        kept.add(file);
        const reading: ActionsBlock = { block: block + 1, build, size, cell, nodes: [...everyNode(tree)].length, medianMs: tenth(median(ms)), ms, asked: JSON.stringify(body).includes('"customActions"'), tree: createHash('sha256').update(JSON.stringify(tree)).digest('hex').slice(0, 16) };
        answer.readings.push(reading);
      }
    } catch (e) {
      answer.missing.push(`block ${block + 1} (${build}): ${why(e)}`);
    } finally {
      await wda?.end();
    }
  }
  return judgeActions(answer);
}

/** The answer of the blocks read: unequal trees are wrong; a build that is not what it says, or unsteady trees, tell nothing. */
export function judgeActions(answer: WdaAnswer): WdaAnswer {
  const blocks = answer.readings as ActionsBlock[];
  const missing = [...answer.missing];
  for (const b of blocks) if (b.asked !== (b.build === 'unpatched')) missing.push(`block ${b.block} ${b.cell}: the ${b.build} build ${b.asked ? 'still sent' : 'did not send'} customActions`);
  const said: string[] = [];
  const unequal: string[] = [];
  let worth = false;
  for (const { size, cell } of SCREENS) {
    const of = (build: string) => blocks.filter((b) => b.cell === cell && b.build === build);
    const [with_, without] = [of('unpatched'), of('patched')];
    if (with_.length === 0 || without.length === 0) continue;
    const trees = (bs: ActionsBlock[]) => new Set(bs.map((b) => b.tree));
    if (trees(with_).size > 1 || trees(without).size > 1) missing.push(`${cell}: one build's own trees differ between blocks, so the two builds' cannot be compared`);
    else if (with_[0].tree !== without[0].tree) unequal.push(cell);
    const [a, b] = [with_, without].map((bs) => median(bs.map((x) => x.medianMs)));
    const share = (a - b) / a;
    // Every block of one build above every block of the other: else the blocks' own spread may be the difference.
    const apart = Math.min(...with_.map((x) => x.medianMs)) > Math.max(...without.map((x) => x.medianMs));
    if (size === 'big') worth = apart && share >= ACTIONS_GO.share && a - b >= ACTIONS_GO.ms;
    said.push(`${cell} (${with_[0].nodes} nodes) ${tenth(a)} ms with, ${tenth(b)} without: ${Math.round(share * 100)} %${apart ? '' : ', within the blocks\' spread'}`);
  }
  const bar = `${ACTIONS_GO.share * 100} % and ${ACTIONS_GO.ms} ms of the big read`;
  return {
    ...answer,
    missing,
    ...(said.length > 0 && { said: `${worth ? 'CHANGE averi' : 'LEAVE it'} (bar: ${bar}): ${said.join('; ')}` }),
    ...(unequal.length > 0 && { wrong: `averi's tree is another one without customActions: ${unequal.join(', ')}` }),
  };
}

// ------------------------------------------------------------------------------------------------ a252-idle

/** Each cell, read from its launch on; `moves`: a motion its screen starts by itself, which a trial has to catch. */
export const MOMENTS = [
  { moment: 'launch', cell: 'form-basic', moves: false },
  { moment: 'push', cell: 'tabbar-hidden-push', moves: true },
  { moment: 'sheet', cell: 'sheet-medium', moves: true },
  { moment: 'keyboard rising', cell: 'form-keyboard', moves: true },
] as const;
/** From the app's first word (Lab.swift#Lab.show): the launch itself, then where the push, the sheet and the keyboard move. */
export const OFFSETS_MS = [100, 500, 700, 900] as const;
export const REST = [{ moment: 'keyboard up', cell: 'form-keyboard' }, { moment: 'endless spinners', cell: 'held-spinners' }] as const;
/** What averi's session has (FBConfiguration.m's own value), and none. */
export const IDLES = [10, 0] as const;
export const IDLE_REPEAT = 3;
/**
 * The second pass's reads under each setting, at one place. With no wait, all of one setting's lie above all of the
 * other's once in 924 (12 choose 6): under 2 % for all 18 places together, were every one read again.
 */
export const PAIRS = 6;
/** Pairs tried for PAIRS that count. */
const PAIR_TRIES = 9;
/** The two reads of a pair began within this of each other, from the app's first word: else they met other screens. */
const TOGETHER_MS = 100;
const REST_READS = 5;
/** From the app's first word until a cell is still: past the `ready` of each. */
const SETTLED_MS = 2800;
const START_MS = 10_000;
const START_POLL_MS = 10;
/** A read waits when it takes this much longer under 10 than under 0. */
export const WAITS_MS = 100;

interface IdleReading {
  moment: string;
  cell: string;
  idle: number;
  /** Absent for a screen at rest. */
  offset?: number;
  /** When the read began, from the app's first word. */
  at?: number;
  ms: number;
  /** Nodes unlike the later settled read's; the whole tree when another screen was read. */
  differs?: number;
  /** 1: every place; 2: again, where the first left a doubt, `pair` the two read together. */
  pass: 1 | 2;
  pair?: number;
}

/** A moment and offset, or a screen at rest: what is compared under the two settings. */
interface Place {
  moment: string;
  cell: string;
  offset?: number;
}
const PLACES: readonly Place[] = [...MOMENTS.flatMap(({ moment, cell }) => OFFSETS_MS.map((offset) => ({ moment, cell, offset }))), ...REST];
const nameOf = ({ moment, offset }: Place): string => (offset === undefined ? moment : `${moment} at ${offset} ms`);
const spread = (ms: readonly number[]): number => Math.max(...ms) - Math.min(...ms);
const movingOf = (reads: readonly IdleReading[], seconds: number): number => reads.filter((r) => r.idle === seconds && (r.differs ?? 0) > 0).length;

interface Told {
  place: Place;
  /** `unread`: not under both settings; `unclear`: neither a wait nor none is shown. */
  is: 'waits' | 'still' | 'unclear' | 'unread';
  /** How much longer the median read under 10 took: the second pass's once it is whole. */
  lost: number;
  /** The first pass alone says that it waits. */
  candidate: boolean;
  /** The pairs that count. */
  pairs: number;
  /** More trees still moved under 0 than under 10, of as many reads. */
  unsafe: boolean;
}

/** What one place's reads tell. A wait is told by the second pass alone: the first one chose the place by its times. */
function toldAt(place: Place, all: readonly IdleReading[]): Told {
  const mine = all.filter((r) => r.moment === place.moment && r.offset === place.offset);
  const [ten, none] = IDLES.map((s) => mine.filter((r) => r.pass === 1 && r.idle === s));
  if (ten.length === 0 || none.length === 0) return { place, is: 'unread', lost: 0, candidate: false, pairs: 0, unsafe: false };
  const times = (reads: readonly IdleReading[]) => reads.map((r) => r.ms);
  const began = (reads: readonly IdleReading[]) => median(reads.map((r) => r.at ?? 0));
  const lost = median(times(ten)) - median(times(none));
  const candidate = lost >= WAITS_MS;
  const doubt = candidate || [ten, none].some((reads) => spread(times(reads)) >= WAITS_MS) || Math.abs(began(ten) - began(none)) > TOGETHER_MS;
  const more = (reads: readonly IdleReading[]) => movingOf(reads, 0) > movingOf(reads, 10);
  if (!doubt) return { place, is: 'still', lost, candidate, pairs: 0, unsafe: more([...ten, ...none]) };
  const pairs = pairsOf(mine).slice(0, PAIRS);
  if (pairs.length < PAIRS) return { place, is: 'unclear', lost, candidate, pairs: pairs.length, unsafe: more([...ten, ...none, ...pairs.flat()]) };
  const [ten2, none2] = [0, 1].map((i) => times(pairs.map((p) => p[i])));
  const again = median(ten2) - median(none2);
  /** Without the longest and the shortest: one stray read is no doubt. */
  const inner = (ms: readonly number[]) => spread([...ms].sort((a, b) => a - b).slice(1, -1));
  const waits = again >= WAITS_MS && Math.min(...ten2) > Math.max(...none2);
  const still = again < WAITS_MS && inner(ten2) < WAITS_MS && inner(none2) < WAITS_MS;
  return { place, is: waits ? 'waits' : still ? 'still' : 'unclear', lost: again, candidate, pairs: pairs.length, unsafe: more(pairs.flat()) };
}

/** The second pass's whole pairs, under 10 first, whose reads began together. */
function pairsOf(mine: readonly IdleReading[]): [IdleReading, IdleReading][] {
  const second = mine.filter((r) => r.pass === 2);
  return [...new Set(second.map((r) => r.pair))].flatMap((pair) => {
    const [ten, none] = IDLES.map((s) => second.find((r) => r.pair === pair && r.idle === s));
    return ten !== undefined && none !== undefined && Math.abs((ten.at ?? 0) - (none.at ?? 0)) <= TOGETHER_MS ? [[ten, none]] : [];
  });
}

export async function idle(g: WdaGround, over: () => boolean): Promise<WdaAnswer> {
  const answer: WdaAnswer = { leg: 'a252-idle', question: 'Does waitForIdleTimeout 10 make a /source read wait, how long, and does 0 give a tree that still moves?', missing: [], readings: [] };
  const wda = await g.up('lab');
  const kept = new Set<string>();
  const keep = (file: string, body: unknown) => {
    if (!kept.has(file)) g.write(file, `${JSON.stringify(body, null, 1)}\n`);
    kept.add(file);
  };
  const set = async (seconds: number) => {
    const now = (await wda.settings({ waitForIdleTimeout: seconds })).waitForIdleTimeout;
    if (now !== seconds) throw new Error(`WebDriverAgent keeps waitForIdleTimeout ${JSON.stringify(now)}, not ${seconds}`);
  };
  /** The cell started afresh, and when the new process first said so. */
  const start = async (cell: string): Promise<number> => {
    const { lab } = g;
    await lab.simctl('terminate', lab.udid, g.bundle).catch(() => undefined);
    let failed: unknown;
    const launched = lab.simctl('launch', lab.udid, g.bundle, '-cell', cell).catch((e: unknown) => void (failed = e ?? new Error('simctl launch failed')));
    // The last process left its file ready: only the new one says it is not.
    for (const from = g.now(); g.now() - from < START_MS; await g.wait(START_POLL_MS)) {
      if (failed !== undefined) throw failed;
      const s = await lab.state();
      if (s?.cell !== cell || s.ready) continue;
      const at = g.now();
      await launched;
      return at;
    }
    throw new Error(`${cell} did not start within ${START_MS / 1000} s`);
  };
  type Read = Omit<IdleReading, 'pass' | 'pair'>;
  const trial = async (moment: string, cell: string, seconds: number, offset: number): Promise<Read> => {
    await set(seconds);
    const from = await start(cell);
    await g.wait(Math.max(0, offset - (g.now() - from)));
    const at = g.now() - from;
    const first = await wda.read(SOURCE_ROUTE);
    await g.wait(Math.max(0, SETTLED_MS - (g.now() - from)));
    const last = await wda.read(SOURCE_ROUTE);
    const settled = parseWdaSourceValue(last.body);
    if (!shows(settled, cell)) throw new Error('the settled tree does not show the cell');
    const differs = differing(parseWdaSourceValue(first.body), settled);
    keep(`${cell}.settled.wda.json`, last.body);
    if (differs > 0) keep(`${cell}.moving-idle-${seconds}.wda.json`, first.body);
    return { moment, cell, idle: seconds, offset, at: Math.round(at), ms: tenth(first.ms), differs };
  };
  const rest = async (moment: string, cell: string, seconds: number): Promise<Read> => {
    await set(seconds);
    const { ms, body } = await wda.read(SOURCE_ROUTE);
    if (!shows(parseWdaSourceValue(body), cell)) throw new Error('the tree does not show the cell');
    return { moment, cell, idle: seconds, ms: tenth(ms) };
  };
  const read = ({ moment, cell, offset }: Place, seconds: number) => (offset === undefined ? rest(moment, cell, seconds) : trial(moment, cell, seconds, offset));
  const notes: string[] = [];
  /** The first pass's read, once more when it broke off. */
  const attempt = async (place: Place, seconds: number, r: number) => {
    const what = `${nameOf(place)}, idle ${seconds}, ${r + 1}`;
    let broke: string | undefined;
    for (let tries = 0; tries < 2; tries++) {
      if (over()) return void answer.missing.push(`${what}: past the leg's bound`);
      try {
        answer.readings.push({ ...(await read(place, seconds)), pass: 1 } satisfies IdleReading);
        if (broke !== undefined) notes.push(`${what}: ${broke}`);
        return;
      } catch (e) {
        broke = why(e);
      }
    }
    answer.missing.push(`${what}: ${broke}`);
  };
  /** The cell by the lab's own launch: it writes the simulator's accessibility and keyboard defaults, which stay. */
  const shown = async ({ cell, offset }: Place) => {
    await g.lab.launch(cell);
    if (offset === undefined) await g.wait(STILL_MS);
  };
  const told = (place: Place) => toldAt(place, answer.readings as IdleReading[]);
  const again = async (place: Place) => {
    await shown(place);
    for (let pair = 0; pair < PAIR_TRIES && told(place).pairs < PAIRS; pair++) {
      if (over()) return void notes.push(`${nameOf(place)}, again: past the leg's bound`);
      try {
        const two: IdleReading[] = [];
        for (const seconds of pair % 2 === 0 ? IDLES : [...IDLES].reverse()) two.push({ ...(await read(place, seconds)), pass: 2, pair });
        answer.readings.push(...two);
      } catch (e) {
        notes.push(`${nameOf(place)}, again, ${pair + 1}: ${why(e)}`);
      }
    }
  };
  try {
    const had = (await wda.settings()).waitForIdleTimeout;
    if (had !== IDLES[0]) answer.missing.push(`averi's session has waitForIdleTimeout ${JSON.stringify(had)}, not ${IDLES[0]}: what is compared is not what averi has`);
    for (const { moment } of [...MOMENTS, ...REST]) {
      const places = PLACES.filter((p) => p.moment === moment);
      await shown(places[0]);
      for (let r = 0; r < (places[0].offset === undefined ? REST_READS : IDLE_REPEAT); r++) {
        for (const [i, place] of places.entries()) for (const seconds of (r + i) % 2 === 0 ? IDLES : [...IDLES].reverse()) await attempt(place, seconds, r);
      }
    }
    // The longest wait first; the merely noisy last. One wait that 0 answers with a moving tree settles the question.
    const doubts = PLACES.map(told).filter((t) => t.is === 'unclear').sort((a, b) => b.lost - a.lost);
    for (const { place } of doubts) {
      if (over()) break;
      try {
        await again(place);
      } catch (e) {
        notes.push(`${nameOf(place)}, again: ${why(e)}`);
      }
      const t = told(place);
      if (t.is === 'waits' && t.unsafe) break;
    }
  } finally {
    await wda.end();
  }
  return judgeIdle({ ...answer, ...(notes.length > 0 && { notes }) });
}

/**
 * What the trials tell: where 10 waits, what it costs there, and whether 0 gives there a moving tree that 10 does not.
 * CHANGE wants a wait shown, as many trees at rest without it, and no place left open that could speak against it; no
 * wait anywhere wants every place told.
 */
export function judgeIdle(answer: WdaAnswer): WdaAnswer {
  const all = answer.readings as IdleReading[];
  const missing = [...answer.missing];
  const told = PLACES.map((place) => toldAt(place, all));
  const said: string[] = [];
  for (const { moment, moves } of [...MOMENTS, ...REST.map((r) => ({ ...r, moves: false }))]) {
    const mine = all.filter((r) => r.moment === moment);
    const here = told.filter((t) => t.place.moment === moment && t.is !== 'unread');
    if (here.length === 0) {
      missing.push(`${moment}: not read under both settings`);
      continue;
    }
    if (moves && movingOf(mine, 0) === 0) missing.push(`${moment}: no read under 0 met the motion, so nothing is told of it`);
    const waiting = here.filter((t) => t.is === 'waits');
    const worst = (waiting.length > 0 ? waiting : here).reduce((a, b) => (b.lost > a.lost ? b : a));
    const n = (seconds: number) => mine.filter((r) => r.idle === seconds).length;
    const moving = mine.some((r) => r.differs !== undefined) ? `, still moving ${movingOf(mine, 0)} of ${n(0)} under 0 and ${movingOf(mine, 10)} of ${n(10)} under 10` : '';
    const word = waiting.length > 0 ? 'waits' : here.some((t) => t.is === 'unclear') ? 'cannot be told' : 'does not wait';
    said.push(`${moment} ${word} (at most ${Math.round(worst.lost)} ms${worst.place.offset === undefined ? '' : ` at ${worst.place.offset}`}${moving})`);
  }
  const waits = told.filter((t) => t.is === 'waits');
  const unsafe = waits.filter((t) => t.unsafe);
  const moments = [...new Set(waits.map((t) => t.place.moment))].join(', ');
  let verdict: string;
  if (unsafe.length > 0) verdict = `LEAVE it until a settle trial (ADR 0040), 0 gives a moving tree where 10 waited: ${unsafe.map((t) => nameOf(t.place)).join(', ')}`;
  else {
    // Beside a wait that is shown, a place only too noisy to tell leaves the change as it is, unless 0 moved more there.
    const open = told.filter((t) => t.is === 'unclear' && (waits.length === 0 || t.unsafe || (t.candidate && t.pairs < PAIRS)));
    for (const t of open) missing.push(`${nameOf(t.place)}: ${t.pairs < PAIRS ? `${t.pairs} of ${PAIRS} pairs read again` : 'its times are too far apart'}, so a wait is neither shown nor excluded`);
    if (missing.length > 0) verdict = `CANNOT TELL${waits.length > 0 ? `, though ${moments} waited` : ''}`;
    else verdict = waits.length === 0 ? `LEAVE it, no wait of ${WAITS_MS} ms` : `CHANGE averi, ${moments} waited for nothing`;
  }
  return { ...answer, missing, ...(said.length > 0 && { said: `${verdict}: ${said.join('; ')}` }) };
}

/** Each leg and its own bound in seconds: past it what was not read is missing, and the answer is still written. */
export const WDA_LEGS = { 'a252-actions': { run: actions, secs: 480 }, 'a252-idle': { run: idle, secs: 900 } } as const;
export type WdaLeg = keyof typeof WDA_LEGS;
export const isWdaLeg = (leg: string): leg is WdaLeg => leg in WDA_LEGS;

export async function measureWda(leg: WdaLeg, g: WdaGround): Promise<WdaAnswer> {
  const from = g.now();
  try {
    return await WDA_LEGS[leg].run(g, () => g.now() - from > WDA_LEGS[leg].secs * 1000);
  } catch (e) {
    return { leg, question: 'not asked: the leg broke off', missing: [why(e)], readings: [] };
  } finally {
    await g.lab.close();
  }
}
