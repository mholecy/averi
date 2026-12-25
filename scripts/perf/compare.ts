import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isMain } from '../is-main.js';
import { fmtMs } from './report.js';
import { scenarioStalls, summarize, type Measured, type TimedRun } from './stats.js';

/**
 * Two builds' performance baselines, scenario by scenario: what a change did to each call an agent makes.
 *
 *   node --import tsx scripts/perf/compare.ts --before a1.json [a2.json …] --after b1.json [b2.json …] [--json]
 *
 * Each file is one block: a results JSON of baseline.ts (`--out`), one session of one build. Run the blocks in the order
 * A, B, B, A — the build before, the one after twice, the one before again — on one device, with the same arguments and
 * nothing else on the host: a host that warms or slows steadily over the session then weighs on both builds alike,
 * where A, A, B, B would show it as the change.
 *
 * A scenario is `faster` or `slower` only where every block after lies on the same side of every block before (their
 * median walls) and the change of the pooled median is larger than the largest gap between two blocks of one build. All
 * else is `not shown`, one block on a side always: nothing then says how far one build's own blocks lie apart. With two
 * blocks a side the order alone falls out right by chance once in three, so a small `faster` is worth two more blocks.
 * There is no score over the scenarios: a mean hides the call that got slower.
 *
 * Walls are over the ok runs with no stalled screenshot where every block has some (D26, stats.ts#scenarioStalls; the
 * row is marked `*`), else over every ok run. Refused, for they measure something else: blocks of another platform,
 * device, app, tree source, harness setting or list of calls, one whose `auto` fell back to idb, one of a dirty commit,
 * and two builds on one side.
 *
 * Exit: 0, 1 on a `slower` scenario or a smaller share of ok runs than before, 2 on input it cannot compare.
 */

/** The part of a results JSON this reads. */
export interface BlockJson {
  meta: {
    platform: string;
    device: string;
    described: string;
    app: string;
    treeSource?: string;
    autoFallback?: boolean;
    repeat: number;
    env?: Record<string, string>;
    node: string;
    cpus: number;
    commit?: { head: string; dirty: boolean };
  };
  scenarios: { id: string; tool: string; args: Record<string, unknown>; runs: (Measured & TimedRun)[] }[];
}

export interface Block {
  file: string;
  json: BlockJson;
}

export type Verdict = 'faster' | 'slower' | 'not shown';

/** One scenario's runs of one build. */
export interface Side {
  ok: number;
  /** The runs asked for: a session that ended early made fewer. */
  planned: number;
  /** Each block's median wall, in the order given; undefined for a block with none to time. */
  blockWallMs: (number | undefined)[];
  /** The median wall over the blocks' runs together. */
  wallMs?: number;
}

/** One scenario, before and after; a change is after less before, undefined where a side measured nothing. */
export interface ScenarioComparison {
  id: string;
  before: Side;
  after: Side;
  /** The walls are over the runs with no stalled screenshot. */
  stallFree: boolean;
  wallMs?: number;
  wallPct?: number;
  deviceCalls?: number;
  sleptMs?: number;
  verdict: Verdict;
  /** A smaller share of the planned runs was ok after than before. */
  lostOk: boolean;
}

export interface Comparison {
  before: { head: string; files: string[] };
  after: { head: string; files: string[] };
  scenarios: ScenarioComparison[];
}

// --- what may be compared ---

/** What two blocks must share: the device, what was asked of it, and how. */
const SAME = ['platform', 'device', 'described', 'app', 'treeSource', 'repeat', 'env', 'node', 'cpus'] as const satisfies readonly (keyof BlockJson['meta'])[];

const callsOf = (b: Block) => JSON.stringify(b.json.scenarios.map(({ id, tool, args }) => ({ id, tool, args })));

/** Throws on blocks that measure different things, naming the file and what differs. */
function refuseUnlike(before: readonly Block[], after: readonly Block[]): void {
  const all = [...before, ...after];
  const [first] = all;
  for (const { file, json } of all) {
    const { meta } = json;
    if (meta.autoFallback === true || (meta.treeSource === 'auto' && meta.autoFallback !== false)) throw new Error(`${file}: its \`auto\` did not read through WebDriverAgent`);
    if (meta.commit?.dirty !== false) throw new Error(`${file}: not a clean commit, so no one can say what was measured`);
    for (const key of SAME) {
      const [its, others] = [JSON.stringify(meta[key]), JSON.stringify(first.json.meta[key])];
      if (its !== others) throw new Error(`${file}: its ${key} is ${its}, ${first.file}'s ${others}`);
    }
  }
  for (const b of all) if (callsOf(b) !== callsOf(first)) throw new Error(`${b.file}: its scenarios are not those of ${first.file}`);
  for (const [name, side] of [['before', before], ['after', after]] as const) {
    if (new Set(side.map((b) => b.json.meta.commit?.head)).size > 1) throw new Error(`two builds on the ${name} side`);
  }
}

// --- the comparison ---

type Runs = BlockJson['scenarios'][number]['runs'];

const wallOf = (runs: Runs, stallFree: boolean): number | undefined => (stallFree ? scenarioStalls(runs).stallFreeWallMs : summarize(runs).wallMs)?.median;
const change = (before: number | undefined, after: number | undefined) => (before === undefined || after === undefined ? undefined : after - before);

function sideOf(blocks: readonly Runs[], repeat: number, stallFree: boolean): Side {
  const pooled = blocks.flat();
  return {
    ok: pooled.filter((r) => r.status === 'ok').length,
    planned: repeat * blocks.length,
    blockWallMs: blocks.map((runs) => wallOf(runs, stallFree)),
    wallMs: wallOf(pooled, stallFree),
  };
}

/** Whether the blocks show a change (the module's comment has the rule). */
function verdictOf(before: Side, after: Side): Verdict {
  const [b, a] = [before, after].map((s) => s.blockWallMs.filter((ms) => ms !== undefined));
  if (b.length < 2 || a.length < 2 || b.length < before.blockWallMs.length || a.length < after.blockWallMs.length) return 'not shown';
  const gap = Math.max(Math.max(...b) - Math.min(...b), Math.max(...a) - Math.min(...a));
  const delta = after.wallMs! - before.wallMs!;
  if (Math.abs(delta) <= gap) return 'not shown';
  if (Math.max(...a) < Math.min(...b)) return 'faster';
  return Math.min(...a) > Math.max(...b) ? 'slower' : 'not shown';
}

function compareScenario(id: string, before: readonly Runs[], after: readonly Runs[], repeat: number): ScenarioComparison {
  const stalls = [...before, ...after].map(scenarioStalls);
  const stallFree = stalls.every((s) => s.stallFreeWallMs !== undefined) && stalls.some((s) => s.screenshots > 0);
  const [b, a] = [before, after].map((blocks) => sideOf(blocks, repeat, stallFree));
  const [was, is] = [before, after].map((blocks) => summarize(blocks.flat()));
  const wallMs = change(b.wallMs, a.wallMs);
  return {
    id,
    before: b,
    after: a,
    stallFree,
    wallMs,
    wallPct: wallMs === undefined ? undefined : (100 * wallMs) / b.wallMs!,
    deviceCalls: change(was.deviceCalls?.median, is.deviceCalls?.median),
    sleptMs: change(was.sleptMs?.median, is.sleptMs?.median),
    verdict: verdictOf(b, a),
    lostOk: a.ok / a.planned < b.ok / b.planned,
  };
}

/** The builds compared, a scenario each; throws on blocks that cannot be. */
export function compareBlocks(before: readonly Block[], after: readonly Block[]): Comparison {
  refuseUnlike(before, after);
  const build = (blocks: readonly Block[]) => ({ head: blocks[0].json.meta.commit!.head, files: blocks.map((b) => b.file) });
  const { meta, scenarios } = before[0].json;
  return {
    before: build(before),
    after: build(after),
    scenarios: scenarios.map(({ id }, i) => {
      const runsOf = (blocks: readonly Block[]) => blocks.map((b) => b.json.scenarios[i].runs);
      return compareScenario(id, runsOf(before), runsOf(after), meta.repeat);
    }),
  };
}

export const exitCodeOf = (c: Comparison): 0 | 1 => (c.scenarios.some((s) => s.verdict === 'slower' || s.lostOk) ? 1 : 0);

// --- the text ---

const signed = (x: number, digits = 0) => `${x > 0 ? '+' : ''}${x.toFixed(digits)}`;
const orDash = (x: number | undefined, text: (x: number) => string) => (x === undefined ? '—' : text(x));

export function comparisonTable({ scenarios }: Comparison): string[] {
  const head = ['scenario', 'ok before', 'ok after', 'wall ms before', 'wall ms after', 'Δ wall ms', 'Δ dev calls', 'Δ slept ms', 'verdict'];
  const rows = scenarios.map((s) => [
    `${s.id}${s.stallFree ? '*' : ''}`,
    `${s.before.ok}/${s.before.planned}`,
    `${s.after.ok}/${s.after.planned}`,
    s.before.blockWallMs.map((ms) => orDash(ms, fmtMs)).join(' '),
    s.after.blockWallMs.map((ms) => orDash(ms, fmtMs)).join(' '),
    orDash(s.wallMs, (ms) => `${signed(ms)} (${signed(s.wallPct!, 1)} %)`),
    orDash(s.deviceCalls, (calls) => signed(calls)),
    orDash(s.sleptMs, (ms) => signed(ms)),
    `${s.verdict}${s.lostOk ? ', ok runs lost' : ''}`,
  ]);
  const last = head.length - 1;
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : i === last ? c : c.padStart(widths[i]))).join('  ');
  return [line(head), ...rows.map(line), ...(scenarios.some((s) => s.stallFree) ? ['* walls over the runs with no stalled screenshot'] : [])];
}

// --- the command line ---

const USAGE = 'usage: compare.ts --before <a1.json> [<a2.json> …] --after <b1.json> [<b2.json> …] [--json]';

export function parseCompareArgs(argv: readonly string[]): { before: string[]; after: string[]; json: boolean } {
  const files: Record<'--before' | '--after', string[]> = { '--before': [], '--after': [] };
  let side: string[] | undefined;
  let json = false;
  for (const arg of argv) {
    if (arg === '--json') json = true;
    else if (arg === '--before' || arg === '--after') side = files[arg];
    else if (arg.startsWith('--') || side === undefined) throw new Error(USAGE);
    else side.push(arg);
  }
  const { '--before': before, '--after': after } = files;
  if (before.length === 0 || after.length === 0) throw new Error(USAGE);
  const paths = [...before, ...after].map((f) => resolve(f));
  const twice = paths.find((p, i) => paths.indexOf(p) !== i);
  if (twice !== undefined) throw new Error(`${twice} is given twice`);
  return { before, after, json };
}

async function readBlock(file: string): Promise<Block> {
  const json = JSON.parse(await readFile(file, 'utf8')) as Partial<BlockJson>;
  if (json.meta === undefined || !Array.isArray(json.scenarios)) throw new Error(`${file}: not a results JSON of baseline.ts`);
  return { file, json: json as BlockJson };
}

/** The exit code; what was compared goes to stdout, why it could not be to stderr. */
export async function main(argv: readonly string[]): Promise<0 | 1 | 2> {
  try {
    const args = parseCompareArgs(argv);
    const [before, after] = await Promise.all([args.before, args.after].map((files) => Promise.all(files.map(readBlock))));
    const c = compareBlocks(before, after);
    if (args.json) console.log(JSON.stringify(c, null, 1));
    else {
      const { described, app, treeSource } = before[0].json.meta;
      console.log(`${c.before.head.slice(0, 8)} → ${c.after.head.slice(0, 8)} · ${[described, app, treeSource].filter((x) => x !== undefined).join(' · ')}`);
      for (const l of comparisonTable(c)) console.log(l);
    }
    return exitCodeOf(c);
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
