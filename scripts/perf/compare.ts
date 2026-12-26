import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isMain } from '../is-main.js';
import { fmtMs } from './report.js';
import { scenarioStalls, summarize, type Measured, type TimedRun } from './stats.js';

/**
 * Run the blocks in the order A, B, B, A, A, B: a host that warms or slows then weighs on both builds nearly alike,
 * where A, A, A, B, B, B would show it as the change.
 */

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

/** Two blocks of each build fall apart by chance once in three, three once in ten. */
const MIN_BLOCKS = 3;
const MIN_CHANGE_PCT = 5;

export type Verdict = 'faster' | 'slower' | 'not shown' | 'withheld';

export interface Side {
  ok: number;
  short: boolean;
  planned: number;
  blockWallMs: (number | undefined)[];
  wallMs?: number;
}

export interface ScenarioComparison {
  id: string;
  before: Side;
  after: Side;
  stallFree: boolean;
  wallMs?: number;
  wallPct?: number;
  deviceCalls?: number;
  sleptMs?: number;
  verdict: Verdict;
  lostOk: boolean;
}

export interface Comparison {
  before: { head: string; files: string[] };
  after: { head: string; files: string[] };
  scenarios: ScenarioComparison[];
}

const SAME = ['platform', 'device', 'described', 'app', 'treeSource', 'repeat', 'env', 'node', 'cpus'] as const satisfies readonly (keyof BlockJson['meta'])[];

const callsOf = (b: Block) => JSON.stringify(b.json.scenarios.map(({ id, tool, args }) => ({ id, tool, args })));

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

type Runs = BlockJson['scenarios'][number]['runs'];

const wallOf = (runs: Runs, stallFree: boolean): number | undefined => (stallFree ? scenarioStalls(runs).stallFreeWallMs : summarize(runs).wallMs)?.median;
const change = (before: number | undefined, after: number | undefined) => (before === undefined || after === undefined ? undefined : after - before);

const timedRuns = (runs: Runs, stallFree: boolean) => (stallFree ? scenarioStalls(runs).stallFreeRuns : runs.length);

function sideOf(blocks: readonly Runs[], repeat: number, stallFree: boolean): Side {
  const pooled = blocks.flat();
  const okRuns = (runs: Runs) => runs.filter((r) => r.status === 'ok').length;
  return {
    ok: okRuns(pooled),
    short: blocks.some((runs) => okRuns(runs) < repeat || timedRuns(runs, stallFree) < repeat / 2),
    planned: repeat * blocks.length,
    blockWallMs: blocks.map((runs) => wallOf(runs, stallFree)),
    wallMs: wallOf(pooled, stallFree),
  };
}

/** `withheld`: a slowdown must not pass beside a flake. */
function verdictOf(before: Side, after: Side): Verdict {
  if (before.ok === 0 && after.ok === 0) return 'not shown';
  if (before.short || after.short) return 'withheld';
  // No block is short, so each has a wall and the pool has one.
  const [b, a] = [before, after].map((s) => s.blockWallMs as number[]);
  if (b.length < MIN_BLOCKS || a.length < MIN_BLOCKS) return 'not shown';
  const gap = Math.max(Math.max(...b) - Math.min(...b), Math.max(...a) - Math.min(...a));
  const delta = Math.abs(after.wallMs! - before.wallMs!);
  if (delta <= gap || delta < (MIN_CHANGE_PCT / 100) * before.wallMs!) return 'not shown';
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

export const exitCodeOf = (c: Comparison): 0 | 1 => (c.scenarios.some((s) => s.verdict === 'slower' || s.verdict === 'withheld') ? 1 : 0);

const signed = (x: number, digits = 0) => `${x > 0 ? '+' : ''}${x.toFixed(digits)}`;
const orDash = (x: number | undefined, text: (x: number) => string) => (x === undefined ? '—' : text(x));

export function comparisonTable({ before, after, scenarios }: Comparison): string[] {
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
  return [
    line(head),
    ...rows.map(line),
    ...(scenarios.some((s) => s.stallFree) ? ['* walls over the runs with no stalled screenshot'] : []),
    ...(Math.min(before.files.length, after.files.length) < MIN_BLOCKS ? [`no verdict: faster and slower need ${MIN_BLOCKS} blocks a side, in the order A, B, B, A, A, B`] : []),
  ];
}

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
