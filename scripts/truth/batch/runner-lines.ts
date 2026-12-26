import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CallResult } from './bounded.js';
import { incompleteLine, type Asked } from './cases.js';
import { DEFAULT_GROUPS } from './live-table.js';
import { shortSha, type CheckoutPrecondition } from './preconditions.js';
import { canonicalJson, failedCall, firstLineOf, nameInLine, refusedLine, verdictLine } from './words.js';

export const MODULE_REPO = fileURLToPath(new URL('../../..', import.meta.url)).replace(/\/$/, '');

export type Env = Readonly<Record<string, string | undefined>>;

export interface BatchConfig {
  out: string;
  repo: string;
  udid?: string;
  serial?: string;
  env: Env;
  androidHome?: string;
}

export type ConfigRead = { ok: true; config: BatchConfig } | { ok: false; errors: string[] };

const FLAGS: Readonly<Record<string, 'out' | 'repo' | 'udid' | 'serial'>> = { '--out': 'out', '--repo': 'repo', '--udid': 'udid', '--serial': 'serial' };
const FALLBACK = { out: 'AVERI_BATCH_OUT', udid: 'AVERI_LAB_UDID', serial: 'AVERI_LAB_SERIAL' } as const;

export function configOf(argv: readonly string[], env: Env, repo = MODULE_REPO, home = homedir()): ConfigRead {
  const errors: string[] = [];
  const given: Partial<Record<'out' | 'repo' | 'udid' | 'serial', string>> = {};
  for (let i = 0; i < argv.length; i++) {
    const key = FLAGS[argv[i]];
    if (key === undefined) {
      errors.push(refusedLine(`${nameInLine(argv[i])} is no option of a batch (${Object.keys(FLAGS).join(', ')})`));
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      errors.push(refusedLine(`${argv[i]} needs a value`));
      continue;
    }
    i++;
    if (given[key] !== undefined) errors.push(refusedLine(`${argv[i - 1]} is given twice`));
    else given[key] = value;
  }
  const valueOf = (key: keyof typeof FALLBACK): string | undefined => given[key] ?? (env[FALLBACK[key]] === '' ? undefined : env[FALLBACK[key]]);
  const out = valueOf('out');
  const theRepo = given.repo ?? repo;
  if (out === undefined) errors.push(refusedLine(`no out folder: pass --out <dir> or set ${FALLBACK.out}`));
  else if (!isAbsolute(out)) errors.push(refusedLine(`the out folder ${nameInLine(out)} is not an absolute path`));
  if (!isAbsolute(theRepo)) errors.push(refusedLine(`the repo ${nameInLine(theRepo)} is not an absolute path`));
  if (errors.length > 0) return { ok: false, errors };
  const [udid, serial] = [valueOf('udid'), valueOf('serial')];
  const androidHome = env.ANDROID_HOME === undefined || env.ANDROID_HOME === '' ? join(home, 'Library', 'Android', 'sdk') : env.ANDROID_HOME;
  return { ok: true, config: { out: out as string, repo: theRepo, ...(udid === undefined ? {} : { udid }), ...(serial === undefined ? {} : { serial }), env, androidHome } };
}

export const LAB = 'lab';

export function checkoutLine(r: CheckoutPrecondition): string {
  return r.ok ? `OK checkout: main's HEAD ${shortSha(r.head)}, clean` : `ERROR checkout: ${r.why} — every block INCONCLUSIVE, none run`;
}

export const checkoutLostLine = (head: string, why: string): string => verdictLine('checkout', 'INCONCLUSIVE', `main's HEAD ${shortSha(head)}, clean, at the start; then: ${firstLineOf(why)}`);

export const NOT_READ_CHECKOUT = 'NOTE checkout: not read before the interrupt';

export type NeedResult = { ok: true; how: string; warning?: string } | { ok: false; why: string };

export function labLine(need: string, r: NeedResult): string {
  const label = `LAB ${need}`;
  if (!r.ok) return verdictLine(label, 'ERROR', firstLineOf(r.why));
  return r.warning === undefined ? verdictLine(label, 'OK', firstLineOf(r.how)) : verdictLine(label, 'WARN', firstLineOf(`${r.warning}: ${r.how}`));
}

export const needsLine = (label: string, failed: readonly { need: string; why: string }[]): string =>
  verdictLine(label, 'INCONCLUSIVE', failed.map((f) => `${f.need}: ${firstLineOf(f.why)}`).join('; '));

export const NEED_CALLS_MAX = 500;
export const NEED_CALL_CHARS = 200;

export interface NeedCall {
  need: string;
  phase: 'check' | 'alive' | 'end';
  at: string;
  cmd: string;
  args: readonly string[];
  secs?: number;
  result: CallResult;
}

export const needCallsFile = (labDir: string, need: string): string => join(labDir, `${need}-calls.jsonl`);

const cut = (text: string): string => {
  const c = [...text];
  return c.length > NEED_CALL_CHARS ? `${c.slice(0, NEED_CALL_CHARS).join('')}…` : text;
};

/** The host paths in the arguments stay on purpose: the file lives in the run's lab folder, outside the checkout. */
export function needCallLine(c: NeedCall): string {
  const { result: r } = c;
  const said = failedCall(r) ? { said: cut(firstLineOf(r.err + r.out)) } : {};
  return `${canonicalJson({ need: c.need, phase: c.phase, at: c.at, cmd: basename(c.cmd), args: c.args.map(cut), secs: c.secs, code: r.code, timedOut: r.timedOut, ...said })}\n`;
}

export const needCallsCutLine = (need: string): string => `${canonicalJson({ need, dropped: `the calls past the first ${NEED_CALLS_MAX} not recorded` })}\n`;

export const endLateWhy = (secs: number): string => `its end did not finish within ${secs} s`;
export const endThrewWhy = (message: string): string => `its end threw: ${firstLineOf(message)}`;
export const ABORT_UNREAD = 'not read at its end: the run was interrupted (the abort reads nothing)';
export const needEndError = (need: string, why: string): string => `LAB ${need}: ${why}`;
export const lateLineNote = (need: string, line: string): string => `LAB ${need}: a protected-key line after its end's bound, kept if its end finishes before the SUMMARY: ${line}`;
export const callsNotRecordedNote = (need: string, message: string): string => `LAB ${need}: its calls not recorded (${firstLineOf(message)})`;

export const NOT_RUN = 'not run (see the ERROR lines)';

export interface AskedRun {
  name: string;
  result: { ok: true } | { ok: false; why: string };
}

export function backstopLine(label: string, runs: readonly AskedRun[]): string {
  return incompleteLine(label, runs, NOT_RUN) ?? verdictLine(label, 'INCONCLUSIVE', `its ${runs.length} run(s) are complete, but no verdict line was written (see the ERROR lines)`);
}

export const hasVerdictOf = (lines: readonly string[], label: string): boolean => lines.some((l) => l.startsWith(`${label}:`));

/** A lone CR splits too: a progress line holds them, and the SUMMARY refuses a line with a break. */
export const linesOf = (text: string): string[] => text.split(/\r\n|\n|\r/);

export const linesIn = (texts: readonly string[]): string[] => texts.flatMap(linesOf).filter((l) => l !== '');

export const errorLinesIn = (text: string): string[] => linesOf(text).filter((l) => l.startsWith('ERROR'));

export const ERROR_LINES_SHOWN = 20;

export const WHERE_SHOWN = 3;

const cutTo = (line: string, max: number): string => {
  const points = [...line];
  return points.length <= max ? line : `${points.slice(0, max - 1).join('')}…`;
};

const whereOf = (names: readonly string[]): string => [...names.slice(0, WHERE_SHOWN), ...(names.length > WHERE_SHOWN ? [`+${names.length - WHERE_SHOWN} more`] : [])].join(', ');

export interface RunLog {
  name: string;
  path: string;
  text: string | undefined;
  why?: string;
  timed?: boolean;
}

const STEP_TIME = /^\d\d:\d\d:\d\d /;

export function logErrors(logs: readonly RunLog[]): string[] {
  const seen = new Map<string, { first: string; n: number; in: string[] }>();
  for (const log of logs) {
    if (log.text === undefined) continue;
    for (const line of linesOf(log.text)) {
      const said = log.timed === true ? line.replace(STEP_TIME, '') : line;
      if (!said.startsWith('ERROR')) continue;
      const e = seen.get(said) ?? { first: line, n: 0, in: [] };
      e.n++;
      if (!e.in.includes(log.name)) e.in.push(log.name);
      seen.set(said, e);
    }
  }
  const all = [...seen.values()].map((e) => [e.first, e] as const);
  const shown = all.slice(0, ERROR_LINES_SHOWN).map(([l, e]) => {
    const tail = e.n > 1 ? ` (×${e.n}, in ${whereOf(e.in)})` : '';
    return `${cutTo(l, DETAIL_CHARS - tail.length)}${tail}`;
  });
  const hidden = all.slice(ERROR_LINES_SHOWN);
  const where = [...new Set(hidden.flatMap(([, e]) => e.in))];
  const more = hidden.length > 0 ? [`… ${hidden.length} more distinct ERROR lines (in ${whereOf(where)})`] : [];
  const unread = logs.filter((l) => l.text === undefined).map((l) => `NOTE ${nameInLine(l.path)} not read: unreadable${l.why === undefined ? '' : `: ${l.why}`}`);
  return [...shown, ...more, ...unread];
}

export const judgedNothingLine = (label: string): string => verdictLine(label, 'INCONCLUSIVE', 'interrupted: its judge wrote no verdict');

export function stepsOfRun(steps: string, name: string, runId: string): string[] {
  const lines = steps.split('\n');
  const from = lines.findIndex((l) => l.includes(` ---- ${name} run ${runId}, blocks `));
  return from < 0 ? [] : lines.slice(from).filter((l) => l !== '');
}

export const DETAIL_CHARS = 700;

export interface DetailSpec {
  file: string;
  match?: RegExp;
  cut?: number;
}

/** String#search, so a g flag holds no state between lines. */
export function detailLines(spec: DetailSpec, text: string): string[] {
  const keep = (l: string): boolean => (spec.match === undefined ? !l.startsWith('==') : l.search(spec.match) >= 0);
  return linesOf(text)
    .filter((l) => l !== '' && keep(l))
    .map((l) => `   ${[...l].slice(0, spec.cut ?? DETAIL_CHARS).join('')}`);
}

export function detailsLines(d: { checkout: string; runId: string; stepsFile: string; steps: readonly string[]; blocks: readonly { id: string; dir: string; lines: readonly string[] }[]; out: string }): string[] {
  return [
    '',
    '================================ details ================================',
    d.checkout,
    `-- steps of this run (${d.runId}; the whole log: ${d.stepsFile})`,
    ...d.steps,
    ...d.blocks.flatMap((b) => [`-- ${b.id} (${b.dir}/)`, ...b.lines]),
    `== DONE — all outputs in ${d.out}/<block>/run-${d.runId} ==`,
  ];
}

export const LIVE_TS = 'scripts/truth/live.ts';

export interface DeviceIds {
  udid?: string;
  serial?: string;
}

export interface LiveBounds {
  secs: number;
  rejudgeSecs?: number;
}

export interface LiveRunSpec {
  repo: string;
  asked: Asked;
  record: string;
}

export const UDID_FLAGS = '--udid or AVERI_LAB_UDID';
export const SERIAL_FLAGS = '--serial or AVERI_LAB_SERIAL';
export const NO_UDID = `no lab simulator udid given (${UDID_FLAGS})`;
export const NO_SERIAL = `no lab emulator serial given (${SERIAL_FLAGS})`;

export function deviceArgs(asked: Asked, ids: DeviceIds): { args: string[] } | { why: string } {
  if (asked.platform === 'android') return ids.serial === undefined ? { why: NO_SERIAL } : { args: ['--serial', ids.serial] };
  return ids.udid === undefined ? { why: NO_UDID } : { args: ['--udid', ids.udid, '--sources', asked.sources.join(',')] };
}

const groupsOf = (asked: Asked): string => (asked.groups ?? DEFAULT_GROUPS).join(',');

const liveTs = (repo: string): string[] => ['--import', 'tsx', join(repo, LIVE_TS)];

export const liveArgs = ({ repo, asked, device, record }: LiveRunSpec & { device: readonly string[] }): string[] => [
  ...liveTs(repo),
  ...device,
  ...(asked.app === 'native' ? [] : ['--app', asked.app]),
  '--groups',
  groupsOf(asked),
  ...(asked.cases.length > 0 ? ['--cases', asked.cases.join(',')] : []),
  '--record',
  record,
];

export const REJUDGE_SECS = 120;

export const liveCalls = ({ repo, secs, rejudgeSecs, files }: LiveBounds & { repo: string; files: { log: string; summary: string } }) => ({
  live: { secs, cwd: repo, log: files.log },
  rejudge: { secs: rejudgeSecs ?? REJUDGE_SECS, cwd: repo, log: files.summary },
});

export const rejudgeArgs = ({ repo, asked, record, failures }: LiveRunSpec & { failures: string }): string[] => [
  ...liveTs(repo),
  '--rejudge',
  record,
  '--groups',
  groupsOf(asked),
  '--failures',
  failures,
];

export const liveStepText = (what: string, outcome: { word: 'OK' | 'DONE' | 'FAIL'; why: string }, log: string): string => (outcome.word === 'OK' ? what : `${what} (${outcome.why}) — see ${log}`);
