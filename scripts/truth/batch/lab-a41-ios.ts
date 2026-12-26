import { basename, dirname, join } from 'node:path';
import { isMain } from '../../is-main.js';
import { A41_CHILD_NAMES, A41_CHILDREN, A41B_SCENARIOS, type A41ChildName, type A41Report, type ChildSpec } from '../../perf/a41.js';
import { iosCheck, iosLab, wdaWindow, type IosSim } from './ios-lab.js';
import { labBlock, labBuild } from './lab-build.js';
import type { Block, BlockCtx } from './runner.js';
import { knobs as readKnobs } from './select.js';
import { KNOBS, standingRun, standingSelection, windowStateHand, type Standing, type StandingExit, type StandingKnobs, type StandingOptions } from './standing.js';
import { exitText, failedCall } from './words.js';

export const A41_GROUPS = ['idb', 'wda'] as const;
export type A41Group = (typeof A41_GROUPS)[number];

export const A41_REPORT = 'a41-report';
export const a41BlockId = (g: A41Group): string => `a41-${g}`;
export const A41_BLOCK_IDS: readonly string[] = ['lab', ...A41_GROUPS.map(a41BlockId), A41_REPORT];

export const A41_STANDING: Standing<A41Group> = {
  batch: 'lab-a41-ios',
  device: 'udid',
  groups: A41_GROUPS,
  hint: `${A41_GROUPS.join(', ')}, or both joined by a comma`,
  blockIds: A41_BLOCK_IDS,
  blocksOf: (g) => [a41BlockId(g), A41_REPORT],
};

export type A41Step = A41ChildName | 'golden' | 'report';

/** In seconds, about three times a step's expected length or more; baseline-wda may pay a WebDriverAgent build. */
export const A41_SECS: Readonly<Record<A41Step, number>> = {
  golden: 300,
  'baseline-idb': 900,
  'hit-test': 600,
  'baseline-wda': 1800,
  'wda-cold': 900,
  'auto-tap': 900,
  cadence: 1500,
  report: 120,
};

/**
 * In seconds, on the lab with WebDriverAgent already built. EXPECTED_OVERHEAD_SECS: the lab block, 8 health checks, and
 * the window's backup and restore.
 */
export const EXPECTED_SECS: Readonly<Record<A41Step, number>> = {
  golden: 20,
  'baseline-idb': 200,
  'hit-test': 100,
  'baseline-wda': 240,
  'wda-cold': 90,
  'auto-tap': 200,
  cadence: 480,
  report: 5,
};
export const EXPECTED_OVERHEAD_SECS = 26 + 8 * 4 + 15;

const tsx = (repo: string, script: string): string[] => ['--import', 'tsx', join(repo, script)];

export const goldenArgs = (repo: string): string[] => [...tsx(repo, 'scripts/differential/golden.ts'), '--corpus', join(repo, 'tests/fixtures/truth'), '--json'];

export function childArgs(repo: string, udid: string, name: A41ChildName, out: string, golden?: string): string[] {
  const c: ChildSpec = A41_CHILDREN[name];
  const repeat = ['--repeat', String(c.repeat)];
  if (c.mode === undefined) {
    const scenarios = ['--scenarios', A41B_SCENARIOS.join(',')];
    return [...tsx(repo, 'scripts/perf/baseline.ts'), '--platform', 'ios', '--device', udid, '--tree-source', c.block, ...repeat, ...scenarios, '--out', out];
  }
  const extra = c.mode === 'hit-test' ? ['--golden', golden ?? ''] : [];
  return [...tsx(repo, 'scripts/perf/a41-probe.ts'), '--mode', c.mode, '--device', udid, '--out', out, ...repeat, ...extra];
}

export const reportArgs = (repo: string, idb: string, wda: string, out: string): string[] => [...tsx(repo, 'scripts/perf/a41-report.ts'), '--idb', idb, '--wda', wda, '--out', out];

export const siblingDir = (dir: string, block: string): string => join(dirname(dirname(dir)), block, basename(dir));

export const childrenOf = (block: ChildSpec['block']): A41ChildName[] => A41_CHILD_NAMES.filter((n) => A41_CHILDREN[n].block === block);

/** The golden's exit is not judged: a mismatch exits 1 with its JSON whole. */
async function child(ctx: BlockCtx<StandingKnobs>, name: A41Step, args: readonly string[], file: string, o: { stdout?: true } = {}): Promise<string | undefined> {
  const log = join(ctx.dir, `${name}.log`);
  ctx.print(`== ${ctx.id} ${name} (bound ${A41_SECS[name]} s; log: ${log}) ==`);
  const r = await ctx.bounded(process.execPath, args, { secs: A41_SECS[name], cwd: ctx.config.repo, ...(o.stdout === true ? {} : { log }) });
  let why: string | undefined;
  if (o.stdout === true) {
    ctx.fs.createExclusive(log, r.err);
    try {
      JSON.parse(r.out);
      ctx.fs.createExclusive(file, r.out);
    } catch {
      why = `${name}: no JSON (${r.timedOut ? `past its ${A41_SECS[name]} s bound` : `exit ${r.code}`}) — see ${log}`;
    }
  } else if (failedCall(r)) why = `${name}: ${exitText(r)} — see ${log}`;
  else if (ctx.fs.read(file) === undefined) why = `${name}: wrote no ${basename(file)} — see ${log}`;
  ctx.step(why === undefined ? 'OK' : 'FAIL', why === undefined ? `${ctx.id} ${name}${o.stdout === true ? ` (exit ${r.code})` : ''}` : `${ctx.id} ${why}`);
  return why;
}

/** iosCheck ends the lab's WebDriverAgent, so each child starts from a stopped one. */
async function fit(ctx: BlockCtx<StandingKnobs>, sim: IosSim, name: string, warnings: string[]): Promise<string | undefined> {
  const done = await iosCheck(ctx, sim, name);
  if (!done.ok) return `${done.why} — no ${name}`;
  if (done.warning !== undefined) warnings.push(done.warning);
  return undefined;
}

/** A check whose reset failed ends the children: no more resets on the shared simulator. */
async function children(
  ctx: BlockCtx<StandingKnobs>,
  sim: IosSim,
  names: readonly A41ChildName[],
  o: { warnings: string[]; golden?: string; skip?: (name: A41ChildName) => string | undefined },
): Promise<string[]> {
  const whys: string[] = [];
  for (const [i, name] of names.entries()) {
    const skipped = o.skip?.(name);
    if (skipped !== undefined) {
      whys.push(skipped);
      continue;
    }
    const unfit = await fit(ctx, sim, `a41 ${name}`, o.warnings);
    if (unfit !== undefined) {
      whys.push(unfit, `not run: ${names.slice(i).join(', ')}`);
      ctx.step('ERROR', `${ctx.id}: ${unfit}`);
      break;
    }
    const file = join(ctx.dir, A41_CHILDREN[name].file);
    const why = await child(ctx, name, childArgs(ctx.config.repo, sim.udid, name, file, o.golden), file);
    if (why !== undefined) whys.push(why);
  }
  return whys;
}

type ReportRead = Partial<Pick<A41Report, 'missing' | 'unproven'>>;

function verdictOf(ctx: BlockCtx<StandingKnobs>, whys: readonly string[], whole: string): void {
  if (whys.length === 0) ctx.verdict('PASS', whole);
  else ctx.verdict('INCONCLUSIVE', whys.join('; '));
}

export async function labA41Ios(o: StandingOptions): Promise<StandingExit> {
  const { wanted, config } = standingSelection(o, A41_STANDING);
  const udid = config.ok ? config.config.udid : undefined;
  const pre = readKnobs(KNOBS, o.env);
  const build = labBuild({ ...(pre.ok ? { secs: pre.values.B_BUILD } : {}) });
  const ios = iosLab({ build: build.ios, wait: o.wait });

  const idbBlock: Block<StandingKnobs> = {
    id: a41BlockId('idb'),
    label: 'a41 idb probe verdict',
    needs: ['ios'],
    noRecords: true,
    async run(ctx) {
      const sim = await ios.open(ctx);
      if (!sim.ok) return ctx.verdict('INCONCLUSIVE', sim.why);
      const warnings: string[] = [];
      const golden = join(ctx.dir, 'golden.json');
      const g = await child(ctx, 'golden', goldenArgs(ctx.config.repo), golden, { stdout: true });
      const names = childrenOf('idb');
      const skip = (n: A41ChildName) => (n === 'hit-test' && g !== undefined ? `${g} — no hit-test` : undefined);
      const whys = await children(ctx, sim.value, names, { warnings, golden, skip });
      if (warnings.length > 0) ctx.step('WARN', `${ctx.id}: ${warnings.join('; ')}`);
      verdictOf(ctx, whys, `${names.join(' and ')} measured`);
    },
  };

  const wdaBlock: Block<StandingKnobs> = {
    id: a41BlockId('wda'),
    label: 'a41 wda probe verdict',
    needs: ['ios'],
    noRecords: true,
    stateful: { what: 'the WDA window not put back', hand: (file) => [windowStateHand(udid, file)] },
    async run(ctx) {
      const sim = await ios.open(ctx);
      if (!sim.ok) return ctx.verdict('INCONCLUSIVE', sim.why);
      const said: string[] = [];
      const names = childrenOf('wda');
      let whys: string[] = [];
      const w = await wdaWindow(ctx, sim.value, {
        secs: ctx.knobs.B_RESTORE,
        work: async () => void (whys = await children(ctx, sim.value, names, { warnings: said })),
      });
      const warnings = [...w.warnings, ...said];
      if (warnings.length > 0) ctx.step('WARN', `${ctx.id}: ${warnings.join('; ')}`);
      // Else the window's own INCONCLUSIVE stands.
      if (w.ran && w.putBack) verdictOf(ctx, whys, `${names.slice(0, -1).join(', ')} and ${names.at(-1)} measured`);
    },
  };

  const reportBlock: Block<StandingKnobs> = {
    id: A41_REPORT,
    label: 'a41 report verdict',
    needs: [],
    noRecords: true,
    async run(ctx) {
      const out = join(ctx.dir, 'a41.json');
      const why = await child(ctx, 'report', reportArgs(ctx.config.repo, siblingDir(ctx.dir, a41BlockId('idb')), siblingDir(ctx.dir, a41BlockId('wda')), ctx.dir), out);
      if (why !== undefined) return ctx.verdict('INCONCLUSIVE', why);
      let read: ReportRead;
      try {
        read = JSON.parse(ctx.fs.read(out) ?? '{}') as ReportRead;
      } catch {
        return ctx.verdict('INCONCLUSIVE', `a41.json unreadable (${out})`);
      }
      ctx.note(`A41 summary: ${join(ctx.dir, 'summary.txt')}`);
      const whys: string[] = [];
      if (read.missing !== undefined && read.missing.length > 0) whys.push(`${read.missing.join(', ')} missing`);
      if (read.unproven !== undefined && read.unproven.length > 0) whys.push(`unproven: ${read.unproven.join('; ')}`);
      if (whys.length === 0) ctx.verdict('PASS', `every part measured: ${out}`);
      else ctx.verdict('INCONCLUSIVE', `${whys.join('; ')}: ${out}`);
    },
  };

  return standingRun(o, A41_STANDING, {
    blocks: [labBlock(['ios'], { build }), idbBlock, wdaBlock, reportBlock],
    wanted,
    needs: { ...build.needs, ios: ios.need },
    lastly: [ios.lastly, build.lastly],
    config,
  });
}

if (isMain(import.meta.url)) process.exit(await labA41Ios({ argv: process.argv.slice(2), env: process.env }));
