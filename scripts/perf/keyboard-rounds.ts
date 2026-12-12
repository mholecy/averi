import { readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { adbShellArgv } from '../../src/adapters/adb-shell.js';
import { KEYBOARD_QUERY_TIMEOUT_MS, KEYBOARD_WITNESS_TIMEOUT_MS } from '../../src/adapters/android.js';
import { DISPLAYS_ARGV, INPUT_SHOWN_COMMAND, TOUCHABLE_COMMAND, parseImeInsets, parseInputShown, touchableRead } from '../../src/adapters/android-wm.js';
import { exec, type ExecFn } from '../../src/adapters/exec.js';
import type { KeyboardWitness } from '../../src/adapters/types.js';
import { errorMessage } from '../../src/util/error-message.js';
import { isMain } from '../is-main.js';
import { median } from './stats.js';
import { commitOf } from './session.js';

/**
 * The keyboard reading's three Android calls, sampled in rounds (backlog A225): the sampler behind ADR 0027's A169 and
 * A215 amendments, kept so the next measurement is reproducible. Each round asks, back to back and in the reading's
 * order, each as one adb call through execFile as the adapter makes it (src/adapters/android.ts): the state
 * (`dumpsys window displays`, android-wm.ts#DISPLAYS_ARGV, read by parseImeInsets), the panels call
 * (android-wm.ts#TOUCHABLE_COMMAND, its `mInputShown` read by touchableRead), then the separate witness
 * (android-wm.ts#INPUT_SHOWN_COMMAND, parseInputShown). The commands and their budgets are the adapter's, imported. Read
 * only: nothing is typed, tapped or set.
 *
 *   node --import tsx scripts/perf/keyboard-rounds.ts --serial emulator-5554 --leg idle --seconds 8 --out <fixture.json>
 *   node --import tsx scripts/perf/keyboard-rounds.ts --serial emulator-5554 --leg live --seconds 180 --out <fixture.json>
 *
 * One leg per run (`--seconds` or `--rounds` bound it; Ctrl-C ends it early, the rounds done kept): `idle` on the
 * launcher with the keyboard down, `live` while scripts/truth/live.ts runs keyboard cases in another terminal, so the
 * keyboard goes up and down under the cases' own calls. A leg is written into `--out`, beside the other leg if the file
 * holds one from the same commit and device; else the file is refused, and so is a leg the file already holds unless
 * `--replace` is given. A checkout with uncommitted changes to tracked files is refused: a fixture names the commit
 * that took it. The fixture's shape is that of tests/fixtures/touchable-witness-api33-docked-a215.json (A169's fixture
 * is the same but for its band, kept there as the string "x,y wxh"): `note`, `commit`, `device`, `columns` and a leg
 * `{ panelsOutputs, rounds }` each, a round `[atMs, state, band, stateMs, panelsMs, panelsWitness, panelsOutput,
 * witnessMs, witness]` (ROUND_COLUMNS): band `[x, y, width, height]` when the state is shown, else null; panelsOutput
 * an index into the leg's distinct TOUCHABLE_COMMAND outputs, null when the call failed; times the wall ms of the whole
 * adb call, in tenths. A failed call is a leg's `failures` entry `[round, call, message]`, present only when one
 * failed. Ctrl-C drops the round under way: its adb call is killed with the sampler, no failed call of the device's.
 * Printed at the end: the leg's medians and 90th percentiles by band up and down, and the rounds whose two words
 * disagree (legTable).
 *
 * Every adb call names `--serial`; one naming another, or none, is refused before it runs (boundExec), and the device
 * must answer `adb get-state` with `device` before the first round.
 */

export const ROUND_COLUMNS = ['atMs', 'state', 'band', 'stateMs', 'panelsMs', 'panelsWitness', 'panelsOutput', 'witnessMs', 'witness'] as const;
export const LEGS = ['idle', 'live'] as const;
export type LegName = (typeof LEGS)[number];
type State = 'shown' | 'hidden' | 'unknown';
type Band = [number, number, number, number];
export type Round = [number, State, Band | null, number, number, KeyboardWitness, number | null, number, KeyboardWitness];
export type CallName = 'state' | 'panels' | 'witness';
export interface Leg {
  panelsOutputs: string[];
  rounds: Round[];
  failures?: [number, CallName, string][];
}
export interface Fixture {
  note: string;
  commit: string;
  device: string;
  columns: readonly string[];
  idle?: Leg;
  live?: Leg;
}

export interface Options {
  serial: string;
  leg: LegName;
  out: string;
  /** Ends the leg: whichever is reached first. At least one is given. */
  seconds?: number;
  rounds?: number;
  device?: string;
  note?: string;
  /** Write the leg over one the fixture already holds. */
  replace?: boolean;
}

const USAGE = 'usage: keyboard-rounds.ts --serial <serial> --leg idle|live (--seconds N | --rounds N) --out <fixture.json> [--device <label>] [--note <text>] [--replace]';

/** The command line read, or the reason it is refused (thrown, USAGE beside it). */
export function parseOptions(argv: readonly string[]): Options {
  const { values } = parseArgs({
    args: [...argv],
    options: { serial: { type: 'string' }, leg: { type: 'string' }, out: { type: 'string' }, seconds: { type: 'string' }, rounds: { type: 'string' }, device: { type: 'string' }, note: { type: 'string' }, replace: { type: 'boolean' } },
    strict: true,
  });
  const refuse = (why: string): never => {
    throw new Error(`${why}\n${USAGE}`);
  };
  const { serial, leg, out } = values;
  if (serial === undefined || serial.trim() === '') return refuse('--serial is required: the one device every call names');
  if (leg === undefined || !(LEGS as readonly string[]).includes(leg)) return refuse(`--leg must be ${LEGS.join(' or ')}`);
  if (out === undefined) return refuse('--out is required: the fixture the leg is written into');
  const positive = (flag: string, text: string | undefined): number | undefined => {
    if (text === undefined) return undefined;
    const n = Number(text);
    return Number.isFinite(n) && n > 0 ? n : refuse(`--${flag} must be a positive number, not ${JSON.stringify(text)}`);
  };
  const seconds = positive('seconds', values.seconds);
  const rounds = positive('rounds', values.rounds);
  if (rounds !== undefined && !Number.isInteger(rounds)) refuse(`--rounds must be a whole number, not ${rounds}`);
  if (seconds === undefined && rounds === undefined) refuse('--seconds or --rounds is required: what ends the leg');
  return {
    serial,
    leg: leg as LegName,
    out,
    ...(seconds !== undefined && { seconds }),
    ...(rounds !== undefined && { rounds }),
    ...(values.device !== undefined && { device: values.device }),
    ...(values.note !== undefined && { note: values.note }),
    ...(values.replace === true && { replace: true }),
  };
}

/** `exec` for adb calls on `serial` alone: any other command, or an adb argv not starting `-s <serial>`, is refused unrun. */
export function boundExec(serial: string, run: ExecFn): ExecFn {
  return (cmd, args, opts) => {
    if (cmd !== 'adb' || args[0] !== '-s' || args[1] !== serial) {
      return Promise.reject(new Error(`refused: ${[cmd, ...args].join(' ')} — this sampler calls adb on ${serial} only`));
    }
    return run(cmd, args, opts);
  };
}

/** The three calls of a round, as argv for `adb`, with the adapter's budgets. */
export function roundCalls(serial: string): Record<CallName, { args: string[]; timeoutMs: number }> {
  return {
    state: { args: adbShellArgv(serial, DISPLAYS_ARGV), timeoutMs: KEYBOARD_QUERY_TIMEOUT_MS },
    panels: { args: ['-s', serial, 'shell', TOUCHABLE_COMMAND], timeoutMs: KEYBOARD_QUERY_TIMEOUT_MS },
    witness: { args: ['-s', serial, 'shell', INPUT_SHOWN_COMMAND], timeoutMs: KEYBOARD_WITNESS_TIMEOUT_MS },
  };
}

/** One call's answer: its output, or the message it failed with, and its wall ms. */
export type Answer = { ms: number; out: string } | { ms: number; error: string };

/** Wall ms in tenths, as the fixtures keep them. */
export const tenths = (ms: number): number => Math.round(ms * 10) / 10;

/**
 * One round's answers added to `leg`: read by the adapter's own readers (a failed state call `unknown`, as
 * keyboardState answers; a failed panels or witness call `unknown`, as keyboardTouchable and keyboardWitness answer).
 */
export function addRound(leg: Leg, atMs: number, answers: Record<CallName, Answer>): Round {
  const index = leg.rounds.length;
  const failed = (call: CallName, a: Answer) => {
    if ('error' in a) (leg.failures ??= []).push([index, call, a.error]);
  };
  const { state: s, panels: p, witness: w } = answers;
  (['state', 'panels', 'witness'] as const).forEach((call) => failed(call, answers[call]));
  const keyboard = 'out' in s ? parseImeInsets(s.out) : { state: 'unknown' as const };
  const band: Band | null = keyboard.state === 'shown' ? [keyboard.frame.x, keyboard.frame.y, keyboard.frame.width, keyboard.frame.height] : null;
  let output: number | null = null;
  if ('out' in p) {
    output = leg.panelsOutputs.indexOf(p.out);
    if (output < 0) output = leg.panelsOutputs.push(p.out) - 1;
  }
  const round: Round = [
    Math.round(atMs),
    keyboard.state,
    band,
    tenths(s.ms),
    tenths(p.ms),
    'out' in p ? touchableRead(p.out).witness : 'unknown',
    output,
    tenths(w.ms),
    'out' in w ? parseInputShown(w.out) : 'unknown',
  ];
  leg.rounds.push(round);
  return round;
}

/** The note a fixture carries when `--note` gives none: how it was made. */
export const defaultNote = (serial: string): string =>
  `scripts/perf/keyboard-rounds.ts: the keyboard reading's three Android oracle calls in its own order, back to back, each one adb call through Node's execFile as the adapter makes it (adb -s ${serial} shell <line>), read only: state (dumpsys window displays, parsed by parseImeInsets), panels (TOUCHABLE_COMMAND, its mInputShown parsed by touchableRead), then the separate witness (INPUT_SHOWN_COMMAND, parseInputShown). Leg idle: on the launcher, keyboard down. Leg live: the same loop while live.ts ran keyboard cases. A round is [atMs, state, band, stateMs, panelsMs, panelsWitness, panelsOutputs index, witnessMs, witness]; band is [x, y, width, height] when state is shown; times are wall ms of the whole adb call.`;

/**
 * `leg` written into the fixture `existing` (undefined: a new one). Refused: a file of another commit, device or
 * columns, so one fixture is one checkout on one device, and a leg already there unless `replace`.
 */
export function withLeg(existing: Fixture | undefined, name: LegName, leg: Leg, meta: { commit: string; device: string; note: string }, replace = false): Fixture {
  if (existing !== undefined) {
    if (existing[name] !== undefined && !replace) throw new Error(`refused: the fixture already holds a ${name} leg (${existing[name].rounds.length} rounds); --replace writes over it`);
    if (existing.commit !== meta.commit) throw new Error(`refused: the fixture is of commit ${existing.commit}, this checkout is ${meta.commit}`);
    if (existing.device !== meta.device) throw new Error(`refused: the fixture is of device ${JSON.stringify(existing.device)}, this run of ${JSON.stringify(meta.device)}`);
    if (JSON.stringify(existing.columns) !== JSON.stringify(ROUND_COLUMNS)) throw new Error('refused: the fixture\'s columns are not this sampler\'s');
  }
  const base = existing ?? { note: meta.note, commit: meta.commit, device: meta.device, columns: [...ROUND_COLUMNS] };
  const legs = { idle: base.idle, live: base.live, [name]: leg };
  return { note: base.note, commit: base.commit, device: base.device, columns: base.columns, ...(legs.idle && { idle: legs.idle }), ...(legs.live && { live: legs.live }) };
}

/** The 90th percentile, linear between the two nearest ranks (the ADR's tables). */
export function p90(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const at = 0.9 * (s.length - 1);
  const lo = Math.floor(at);
  return s[lo] + (s[Math.ceil(at)] - s[lo]) * (at - lo);
}

export interface TableRow {
  rows: string;
  rounds: number;
  panels: { median: number; p90: number };
  witness: { median: number; p90: number };
}

/** A leg's rows of ADR 0027's tables: band up (state shown) and keyboard down; each median and p90 in tenths. */
export function legTable(leg: Leg): TableRow[] {
  const row = (rows: string, rounds: Round[]): TableRow => {
    const spread = (col: 4 | 7) => {
      const xs = rounds.map((r) => r[col]);
      return { median: tenths(median(xs)), p90: tenths(p90(xs)) };
    };
    return { rows, rounds: rounds.length, panels: spread(4), witness: spread(7) };
  };
  const up = leg.rounds.filter((r) => r[1] === 'shown');
  const down = leg.rounds.filter((r) => r[1] !== 'shown');
  return [...(up.length > 0 ? [row('band up (state shown)', up)] : []), ...(down.length > 0 ? [row('keyboard down', down)] : [])];
}

/** The indices of the rounds whose panels call and separate witness said different words. */
export const disagreements = (leg: Leg): number[] => leg.rounds.flatMap((r, i) => (r[5] === r[8] ? [] : [i]));

/** What the run prints once the leg is written. */
export function summaryLines(name: LegName, leg: Leg, out: string): string[] {
  return [
    `${name}: ${leg.rounds.length} rounds into ${out}, ${leg.failures?.length ?? 0} failed call(s)`,
    '| | rounds | TOUCHABLE_COMMAND median / p90 | INPUT_SHOWN_COMMAND median / p90 |',
    '|---|---|---|---|',
    ...legTable(leg).map((r) => `| ${r.rows} | ${r.rounds} | ${r.panels.median} / ${r.panels.p90} ms | ${r.witness.median} / ${r.witness.p90} ms |`),
    `words disagreeing: ${disagreements(leg).join(', ') || 'none'}`,
  ];
}

/**
 * The leg's rounds, until `done` says so (asked before each round, with the rounds taken and the ms since the first):
 * each round's three calls through `run`, in order, back to back. `stopped` (Ctrl-C) is asked once a round's calls are
 * back: set, that round is dropped, not added, and the leg ends — the signal killed the adb call in flight, so a
 * failure in it is the sampler's own, not the device's.
 */
export async function sampleLeg(
  serial: string,
  run: ExecFn,
  done: (rounds: number, elapsedMs: number) => boolean,
  now: () => number = () => performance.now(),
  stopped: () => boolean = () => false,
): Promise<Leg> {
  const calls = roundCalls(serial);
  const leg: Leg = { panelsOutputs: [], rounds: [] };
  const ask = async (call: CallName): Promise<Answer> => {
    const start = now();
    try {
      const { stdout } = await run('adb', calls[call].args, { timeoutMs: calls[call].timeoutMs });
      return { ms: now() - start, out: stdout.toString('utf8') };
    } catch (e) {
      return { ms: now() - start, error: errorMessage(e).split('\n')[0] };
    }
  };
  const first = now();
  while (!stopped() && !done(leg.rounds.length, now() - first)) {
    const atMs = now() - first;
    const state = await ask('state');
    const panels = await ask('panels');
    const witness = await ask('witness');
    if (stopped()) break;
    addRound(leg, atMs, { state, panels, witness });
  }
  return leg;
}

async function main(): Promise<void> {
  const opts = parseOptions(process.argv.slice(2));
  const run = boundExec(opts.serial, exec);
  const said = (await run('adb', ['-s', opts.serial, 'get-state'])).stdout.toString('utf8').trim();
  if (said !== 'device') throw new Error(`${opts.serial} is ${JSON.stringify(said)}, not an attached device: nothing sampled`);
  const commit = commitOf();
  if (commit === undefined) throw new Error('no commit read (git rev-parse HEAD failed): a fixture names the checkout it was taken on');
  const head = commit.head.slice(0, 8);
  if (commit.dirty) throw new Error(`refused: tracked files have uncommitted changes on ${head}; a fixture names the commit that took it`);
  const existing = await readFile(opts.out, 'utf8').then(
    (text) => JSON.parse(text) as Fixture,
    (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? undefined : Promise.reject(e)),
  );
  const device = opts.device ?? opts.serial;
  // Refused before a round is taken, not after the leg.
  withLeg(existing, opts.leg, { panelsOutputs: [], rounds: [] }, { commit: head, device, note: '' }, opts.replace);
  let stopped = false;
  process.once('SIGINT', () => {
    stopped = true;
    console.error('SIGINT: the round under way is dropped, the rounds before it written');
  });
  console.error(`${opts.leg}: sampling ${opts.serial}${opts.seconds !== undefined ? ` for ${opts.seconds} s` : ''}${opts.rounds !== undefined ? ` up to ${opts.rounds} rounds` : ''}`);
  const leg = await sampleLeg(
    opts.serial,
    run,
    (n, ms) => (opts.rounds !== undefined && n >= opts.rounds) || (opts.seconds !== undefined && ms >= opts.seconds * 1000),
    undefined,
    () => stopped,
  );
  const fixture = withLeg(existing, opts.leg, leg, { commit: head, device, note: opts.note ?? defaultNote(opts.serial) }, opts.replace);
  await writeFile(opts.out, `${JSON.stringify(fixture)}\n`);
  console.log(summaryLines(opts.leg, leg, opts.out).join('\n'));
}

if (isMain(import.meta.url)) {
  main().catch((e: unknown) => {
    console.error(errorMessage(e));
    process.exitCode = 1;
  });
}
