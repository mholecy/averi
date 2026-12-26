import { join } from 'node:path';
import { failuresOf } from '../rejudge-failures.js';
import { runFiles, type Asked } from './cases.js';
import { nodeProcess } from './proc.js';
import { runBatch, type Block, type BlockCtx, type BlockFiles, type LiveOutcome, type RunBatchOptions, type RunIo } from './runner.js';
import { configOf, NO_SERIAL, NO_UDID, SERIAL_FLAGS, UDID_FLAGS, type ConfigRead, type Env } from './runner-lines.js';
import { selectBlocks, type KnobValues, type Selection } from './select.js';
import { shellQuote } from './shell.js';
import { EXIT, exitCodeOf, parseVerdictLine, refusedLine, verdictLine, type Summary, type Verdict } from './words.js';

export const LAB_DEVICES = {
  serial: { what: 'the lab emulator', missing: NO_SERIAL, flags: SERIAL_FLAGS },
  udid: { what: 'the lab simulator', missing: NO_UDID, flags: UDID_FLAGS },
} as const;
export type LabDeviceId = keyof typeof LAB_DEVICES;

export interface Standing<G extends string = string> {
  batch: string;
  device: LabDeviceId;
  groups: readonly G[];
  hint: string;
  blockIds: readonly string[];
  blocksOf(group: G): readonly string[];
}

export const STANDING_EXIT = { ...EXIT, unproven: 3 } as const;
export type StandingExit = (typeof STANDING_EXIT)[keyof typeof STANDING_EXIT];

/**
 * Stricter than words.ts#exitCodeOf: an unread log's NOTE in the ERROR section is unproven too, since what it held is
 * not known.
 */
export function standingExitOf(s: Summary, wanted: readonly string[]): StandingExit {
  const code = exitCodeOf(s);
  if (code !== EXIT.ok) return code;
  const judged = [s.checkout, ...s.labs, ...s.blocks.flatMap((b) => b.lines), ...s.protectedLines].map(parseVerdictLine).filter((v) => v !== undefined);
  const proven =
    s.errors.length === 0 &&
    !judged.some((v) => v.verdict === 'INCONCLUSIVE' || v.verdict === 'ERROR') &&
    wanted.every((l) => judged.some((v) => v.label === l && v.verdict === 'PASS'));
  return proven ? STANDING_EXIT.ok : STANDING_EXIT.unproven;
}

export const KNOBS = {
  counts: {
    B_LIVE: { default: 1800, min: 300, max: 7200, unit: 'seconds' },
    B_BUILD: { default: 2400, min: 600, max: 7200, unit: 'seconds' },
    B_RESTORE: { default: 300, min: 60, max: 1800, unit: 'seconds' },
  },
} as const;
export type StandingKnobs = KnobValues<typeof KNOBS>;

export interface StandingOptions {
  argv: readonly string[];
  env: Env;
  repo?: string;
  io?: Partial<RunIo>;
  wait?: (ms: number) => Promise<unknown>;
  jvms?: readonly string[];
  node?: string;
}

export const cleanStateCommand = (file: string): string => `printf '%s\\n' '{"dirty":false}' > ${shellQuote(file)}`;

export const deviceInHand = (device: LabDeviceId, id: string | undefined): string => id ?? `<${LAB_DEVICES[device].what}: ${LAB_DEVICES[device].flags}>`;

export function windowStateHand(udid: string | undefined, file: string): string {
  const u = deviceInHand('udid', udid);
  return (
    `  → the WDA window's settings not put back: for each domain in ${shellQuote(file)}, ` +
    `xcrun simctl spawn ${u} defaults import <domain> <its backup beside the file>; compare them by hand; ` +
    `then: ${cleanStateCommand(file)}`
  );
}

export const noDeviceReason = (st: Pick<Standing, 'batch' | 'device'>): string => `${LAB_DEVICES[st.device].missing}: ${st.batch} runs on ${LAB_DEVICES[st.device].what} only`;

export function groupsOf<G extends string>(argv: readonly string[], st: Standing<G>): { named?: G[]; rest: string[]; errors: string[] } {
  const rest: string[] = [];
  const errors: string[] = [];
  let named: string[] | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--groups') {
      rest.push(argv[i]);
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      errors.push(refusedLine(`--groups needs a value (${st.hint})`));
      continue;
    }
    i++;
    if (named !== undefined) {
      errors.push(refusedLine('--groups is given twice'));
      continue;
    }
    named = value.split(',');
    for (const g of named) {
      if ((st.groups as readonly string[]).includes(g)) continue;
      errors.push(refusedLine(`--groups names '${g}', which is no group of ${st.batch} (${st.groups.join(', ')})`));
    }
  }
  return { ...(named !== undefined && { named: named as G[] }), rest, errors };
}

/** A name that is no block is kept, for the runner's WARN. */
export function onlyWith<G extends string>(
  named: readonly G[] | undefined,
  only: string | undefined,
  st: Standing<G>,
): { only?: string } | { why: string } {
  if (named === undefined) return only === undefined ? {} : { only };
  const allowed: readonly string[] = ['lab', ...named.flatMap((g) => st.blocksOf(g))];
  if (only === undefined || only === '') return { only: allowed.join(',') };
  const names = only.split(/[\s,]/).filter((n) => n !== '');
  const kept = names.filter((n) => allowed.includes(n) || !st.blockIds.includes(n));
  if (kept.some((n) => allowed.includes(n))) return { only: kept.join(',') };
  return { why: refusedLine(`ONLY=${only} and --groups ${named.join(',')} leave no block of ${st.batch} to run`) };
}

export function noLiveGroup<G extends string>(
  selected: Selection,
  only: string | undefined,
  named: readonly G[] | undefined,
  st: Standing<G>,
): string[] {
  const live = st.groups.flatMap((g) => st.blocksOf(g));
  if (!selected.ok || selected.wanted.some((b) => live.includes(b))) return [];
  const said = [`ONLY=${only}`, ...(named === undefined ? [] : [`--groups ${named.join(',')}`])].join(' ');
  const groups = st.groups.join(', ');
  return [refusedLine(`${said} selects no live group of ${st.batch} (${groups}): a standing run that runs none proves nothing`)];
}

export function standingSelection<G extends string>(o: Pick<StandingOptions, 'argv' | 'env' | 'repo'>, st: Standing<G>): { wanted: readonly string[]; config: ConfigRead } {
  const picked = groupsOf(o.argv, st);
  const only = onlyWith(picked.named, o.env.ONLY, st);
  const onlyValue = 'only' in only ? only.only : undefined;
  const selected = selectBlocks(st.blockIds, onlyValue);
  const read = configOf(picked.rest, { ...o.env, ONLY: onlyValue }, o.repo);
  const errors = [...picked.errors, ...('why' in only ? [only.why] : [])];
  if (errors.length === 0) errors.push(...noLiveGroup(selected, o.env.ONLY, picked.named, st));
  const config: ConfigRead = read.ok && errors.length === 0 ? read : { ok: false, errors: [...(read.ok ? [] : read.errors), ...errors] };
  return { wanted: selected.ok ? selected.wanted : [], config };
}

/** cases.ts#stepOutcome's word for a rejudge that exited 1 having judged. */
const REJUDGE_FAILED = 'DONE';

const NONE_OK = /^# Live golden: (\d+) cases, 0 ok\b(?:.*, (\d+) skipped\b)?/;

/** The cases judged where none came out ok, 0 where one did. */
function judgedNoneOk(header: string | undefined): number {
  const [, cases, skipped] = NONE_OK.exec(header ?? '') ?? [];
  return cases === undefined ? 0 : Number(cases) - Number(skipped ?? 0);
}

/** The reasons file and the exit code must agree: one missing or at odds is INCONCLUSIVE, never a PASS. */
export function liveVerdictLine(
  label: string,
  name: string,
  o: LiveOutcome | undefined,
  summary: string | undefined,
  failures: readonly string[] | undefined,
): string {
  const header = (summary ?? '').split('\n').find((l) => l.startsWith('# Live golden:'));
  const said = header === undefined ? '' : ` (${header})`;
  const line = (v: Verdict, why: string) => verdictLine(label, v, `${name}: ${why}`);
  if (o?.rejudge === undefined) {
    return line('INCONCLUSIVE', `no rejudge of its record (live.ts: ${o === undefined ? 'not run' : o.live.why})`);
  }
  const { word } = o.rejudge;
  if (word !== 'OK' && word !== REJUDGE_FAILED) return line('INCONCLUSIVE', `main's rejudge ${o.rejudge.why}`);
  const code = word === 'OK' ? 0 : 1;
  if (failures === undefined) return line('INCONCLUSIVE', `main's rejudge exit ${code}, its failure reasons unread (${name}.rejudge.json): read ${name}.rejudge.txt`);
  const noneOk = judgedNoneOk(header);
  if (word === 'OK' && failures.length === 0 && noneOk > 0) return line('INCONCLUSIVE', `main's rejudge exit 0, but none of its ${noneOk} judged case(s) is ok${said}`);
  if (word === 'OK' && failures.length === 0) return line('PASS', `main's rejudge exit 0${said}`);
  if (word === REJUDGE_FAILED && failures.length > 0) return line('FAIL', `main's rejudge exit 1 — ${failures.join('; ')}${said}`);
  const named = failures.length === 0 ? 'none' : failures.join('; ');
  return line('INCONCLUSIVE', `main's rejudge exit ${code}, but its failure reasons name ${named}: read ${name}.rejudge.txt`);
}

const outcomeFile = (dir: string, name: string): string => join(dir, `${name}.outcome.json`);

/** B_LIVE can raise a block's own bound, never lower it. */
export const liveSecsOf = (knobs: { B_LIVE: number }, own: number | undefined): number => (own === undefined ? knobs.B_LIVE : Math.max(knobs.B_LIVE, own));

export async function keptLiveRun(ctx: BlockCtx<{ B_LIVE: number }>, name: string, asked: Asked, own?: number): Promise<void> {
  const outcome = await ctx.liveRun(name, asked, { secs: liveSecsOf(ctx.knobs, own) });
  ctx.fs.createExclusive(outcomeFile(ctx.dir, name), `${JSON.stringify(outcome)}\n`);
}

export function liveJudge(label: string, name: string): (j: BlockFiles) => Promise<string[]> {
  return async ({ dir, fs }) => {
    const text = fs.read(outcomeFile(dir, name));
    let o: LiveOutcome | undefined;
    try {
      o = text === undefined ? undefined : (JSON.parse(text) as LiveOutcome);
    } catch {
      return [verdictLine(label, 'INCONCLUSIVE', `${name}: its outcome file ${name}.outcome.json is unreadable`)];
    }
    const f = runFiles(dir, name);
    return [liveVerdictLine(label, name, o, fs.read(f.summary), failuresOf(fs.read(f.failures)))];
  };
}

export async function standingRun<G extends string>(
  o: Pick<StandingOptions, 'io'>,
  st: Standing<G>,
  b: Pick<RunBatchOptions<typeof KNOBS>, 'needs' | 'lastly' | 'config' | 'holdCheckout'> & { blocks: readonly Block<StandingKnobs>[]; wanted: readonly string[]; reasons?: readonly string[] },
): Promise<StandingExit> {
  const given = b.config.ok && b.config.config[st.device] !== undefined;
  const batchReasons = [...(b.config.ok && !given ? [noDeviceReason(st)] : []), ...(b.reasons ?? [])];
  const r = await runBatch({ name: st.batch, blocks: b.blocks, needs: b.needs, lastly: b.lastly, config: b.config, batchReasons, knobs: KNOBS, holdCheckout: b.holdCheckout, io: o.io });
  if (!('summary' in r)) return r.exit;
  const exit = standingExitOf(r.summary, b.blocks.filter((x) => b.wanted.includes(x.id)).map((x) => x.label));
  // Over the code runBatch set: the runner's 0 does not mean proven.
  (o.io?.seam ?? nodeProcess).setExitCode(exit);
  return exit;
}
