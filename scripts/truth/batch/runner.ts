import { join } from 'node:path';
import { AbortGuard, within, type AbortBlock, type WindowSpec } from './abort.js';
import type { Call, Run } from './bounded.js';
import { completeness, incompleteLine, runFiles, runsIn, selectorOf, stepOutcome, writeCases, type Asked } from './cases.js';
import { nodeFs, type BatchFs } from './io.js';
import { liveTableOf, type LiveSelection, type LiveTable } from './live-table.js';
import { ancestor, casesOnMain, cellsOnMain, checkout, preconditionLine, type Git, type Precondition } from './preconditions.js';
import { nodeProcess, type ProcessSeam } from './proc.js';
import { recordGapIn, recordsIn, writeAsked, writeDone, type BlockRecord } from './records.js';
import { blockName, layoutOf, META, newRunId, openRun, plainSegment, refusalLines, refusals, type Stateful } from './run-dir.js';
import {
  backstopLine,
  checkoutLine,
  detailLines,
  detailsLines,
  deviceArgs,
  hasVerdictOf,
  judgedNothingLine,
  LAB,
  labLine,
  liveArgs,
  liveCalls,
  liveStepText,
  NOT_READ_CHECKOUT,
  ABORT_UNREAD,
  callsNotRecordedNote,
  endLateWhy,
  endThrewWhy,
  lateLineNote,
  needEndError,
  NEED_CALLS_MAX,
  needCallLine,
  needCallsCutLine,
  needCallsFile,
  needsLine,
  rejudgeArgs,
  linesIn,
  logErrors,
  stepsOfRun,
  type AskedRun,
  type BatchConfig,
  type ConfigRead,
  type DetailSpec,
  type LiveBounds,
  type NeedCall,
  type NeedResult,
} from './runner-lines.js';
import { knobs as readKnobs, selectBlocks, type KnobSpec, type KnobValues } from './select.js';
import { StepLog, terminalOf, type Terminal } from './steps.js';
import { canonicalJson, EXIT, exitCodeOf, firstLineOf, messageOf, oneLine, parseVerdictLine, summaryLines, timeOf, verdictLine, type StepWord, type Summary, type Verdict } from './words.js';

/**
 * runBatch: a device batch's run, start to end, composed of the module's parts — a batch, kept outside the repo, gives
 * only its blocks, knobs, needs and probes. In this order:
 *
 * 1. the config (runner-lines.ts#configOf: `--out`, `--udid`, `--serial`, or their env), ONLY= and the knobs
 *    (select.ts), each error a refusal;
 * 2. the refusals (run-dir.ts): a RESTORE left, an earlier run's state file not clean, an out folder inside the
 *    checkout, the batch's own reasons — every refusal exits 2 with nothing done: no folder, no call;
 * 3. the run opened: one fresh `run-<id>` folder per wanted block, meta's, and the lab folder on every run; its own
 *    `.out` and steps.log (steps.ts, no tee);
 * 4. the AbortGuard armed (abort.ts): a signal, a throw out of a block or an uncaught error from here on puts the dirty
 *    windows back and prints the abort SUMMARY, exit 130;
 * 5. the preconditions (preconditions.ts): the checkout, then each wanted block's own, all before the first block runs.
 *    One not shown makes its block INCONCLUSIVE naming why, never a refusal (the S3 choice); a failed checkout does so
 *    for every block, and the SUMMARY is still written;
 * 6. each wanted block, in the batch's order: its needs (each checked in full by the first block that names it, then
 *    rechecked before each later one — NeedSpec; S6b supplies the checks — the lab simulator, the lab emulator), a
 *    failed one making it INCONCLUSIVE, not run; then its `run(ctx)`;
 * 7. the normal end: each need met that has an `end`, once (NeedSpec: the ios need's finportal read, its protected-key
 *    line); every window still open to RESTORE (finish); each block that ran with no verdict of its own judged
 *    (`judge`, device-free); the backstop for a wanted block still without one; the details; the SUMMARY; the exit code
 *    (words.ts#exitCodeOf), returned with the SUMMARY's parts (BatchResult) — the process's exit is the caller's.
 *
 * A block gets, through its ctx: the steps (`step`, `note`, `err`), bounded probes (its `bounded`), dirty windows
 * (`open`, `close`), its folder, its verdict lines (several allowed), `restoreHand` (RESTORE now, exit 1),
 * `verdictAndHand` (S4's compare and S5's cleanup: a line and its hand lines), the protected-key line slot, `liveRun`
 * (S3: `.cases` first, live.ts with its record, then its rejudge) and a non-live block's records (`asks`, `record`).
 * The SUMMARY's ERROR lines are this run's steps' and every ERROR line of this run's logs (`*.log`, analyze.txt).
 *
 * A batch, outside the repo (`node --import tsx batch-13.ts --out <dir> --udid <sim> --serial <emu>`), composes the
 * lab plumbing's needs, blocks and windows (T2 S6b: lab-build.ts, android-lab.ts, ios-lab.ts) — nothing here learns
 * about a device:
 *
 *     const at = (f) => pathToFileURL(join(repo, 'scripts/truth/batch', f)).href;
 *     const mods = ['runner', 'runner-lines', 'lab-build', 'android-lab', 'ios-lab'];
 *     const [{ runBatch }, { configOf }, { labBuild, labBlock }, { androidLab }, { iosLab, iosCheck, wdaWindow }] =
 *       await Promise.all(mods.map((f) => import(at(`${f}.ts`))));
 *     const build = labBuild();
 *     const android = androidLab({ build: build.android });
 *     const ios = iosLab({ build: build.ios });
 *     const D43 = { id: 'D43', label: 'D43 verdict', needs: ['ios'], async run(ctx) {
 *       const sim = await ios.open(ctx);                              // the guard again, over the block's own calls
 *       if (!sim.ok) return ctx.verdict('INCONCLUSIVE', sim.why);
 *       const said = [];                                              // the work's checks' warnings
 *       const w = await wdaWindow(ctx, sim.value, { runs: [{ name: 'ios-wda-1', asked }], // its .cases first, then the backup
 *         work: async () => {
 *           const fit = await iosCheck(ctx, sim.value, 'wda 1');      // { ok, warning? } or { ok: false, why }
 *           if (!fit.ok) return ctx.verdict('INCONCLUSIVE', `${fit.why} — no wda run`);
 *           if (fit.warning !== undefined) said.push(fit.warning);
 *           await ctx.liveRun('ios-wda-1', asked, { secs });
 *         } });
 *       const warnings = [...w.warnings, ...said];                   // the window's two checks', then the work's
 *       if (warnings.length > 0) ctx.step('WARN', `D43: ${warnings.join('; ')}`);
 *     }, judge };                                                     // the finportal key: the ios need's end reads it
 *     const r = await runBatch({ name: 'batch-13', knobs, blocks: [labBlock(['android', 'ios'], { build }), kf, D43],
 *       needs: { ...build.needs, android: android.need, ios: ios.need }, lastly: [ios.lastly, build.lastly],
 *       config: configOf(process.argv.slice(2), process.env, repo) });
 *     process.exit(r.exit);                                           // at once: runBatch leaves the exit to its
 *                                                                     // caller
 *
 * The rejudge is asked for its failure reasons (`--failures`, A21): a batch pointed at a checkout from before A21,
 * whose live.ts knows no such flag, sees every rejudge refused, so every live block INCONCLUSIVE — fail closed.
 *
 * A need is checked by the first block naming it and rechecked (its `alive`) before each later one, and its `end` runs
 * once the last block is done (the ios need's: the finportal key's second read, its line in the SUMMARY — a CHANGED key
 * fails the run, no block need judge it; T2b). The WDA window is a dirty window, so the abort puts it back the same way;
 * a check's warning (a companion entry that may be stale, batch-13) is the block's to say, in its own words — batch-13
 * put them on its verdict line. `lastly` ends what S2's kept groups cannot own.
 */

/** A need a block names: the lab devices (`ios`, `android`), or any other the batch gives a check for. */
export type Need = 'ios' | 'android' | (string & {});

/**
 * What a need's check gets: bounded calls — each recorded in the lab folder's `<need>-calls.jsonl` (T2b, batch-13 gap 6;
 * runner-lines.ts#needCallLine) — the commit the run started on (its checkout line's), the lab folder, the config, the
 * run's fs, the steps.
 */
export interface NeedCtx {
  bounded: Run;
  head: string;
  labDir: string;
  config: BatchConfig;
  fs: BatchFs;
  step(word: StepWord, text: string): void;
}
export type NeedCheck = (c: NeedCtx) => Promise<NeedResult>;
/** What a need's end gets: a need's ctx and the protected-key line slot (BlockCtx#protectedLine's). */
export interface NeedEndCtx extends NeedCtx {
  protectedLine(line: string): void;
}
export type NeedEnd = (c: NeedEndCtx) => Promise<void>;
/** A need's end's bound when its spec names none: a few bounded reads, each with its own bound. */
export const NEED_END_SECS = 60;
/**
 * A need's checks (S6b supplies them): `check` in full, by the first block naming it; then before each later block
 * naming it, `alive` — a cheap one (the emulator still answers) — or, with none, `check` again: a need met once is
 * never trusted blindly for a later block. A bare NeedCheck is `{ check }`. Its `end` (T2b, batch-13 gap 4: the ios
 * need's second read of the finportal key, which no block need remember): once the last block is done, before the
 * windows still open go to RESTORE, once per need met at least once in the run — a need down later too; never one never
 * met or never asked — within `endSecs` (NEED_END_SECS unless given; a need whose end makes bounded calls derives it
 * from their bounds, so it cannot pass it first). A throw or its bound passed is an ERROR line and, with `endUnread`,
 * the protected-key line that says its key unread and why; an end past its bound that settles before the SUMMARY is
 * assembled has its lines taken in place of that one (a late FAIL exits 1). Not at the abort: it exits 130 whatever a
 * read says; its SUMMARY gets `endUnread`'s line for each need met whose end had not had its say, so the slot is never
 * silent about a key not read.
 */
export type NeedSpec = NeedCheck | ({ check: NeedCheck; alive?: NeedCheck } & NeedEnding);
/** A need's end, its bound and the line for a key it could not say (NeedSpec). */
export interface NeedEnding {
  end?: NeedEnd;
  endSecs?: number;
  endUnread?: (why: string) => string;
}
/** A NeedSpec as an object: a bare NeedCheck is `{ check }`. */
type NeedObject = Exclude<NeedSpec, NeedCheck>;
const needObjectOf = (spec: NeedSpec): NeedObject => (typeof spec === 'function' ? { check: spec } : spec);

/** What a block's preconditions are asked through: S3's checks over this run's git and main's table. */
export interface PreconditionKit {
  git: Git;
  table: LiveTable;
  ancestor(sha: string, what?: string): Promise<Precondition>;
  casesOnMain(q: { ids: readonly string[] } & Pick<LiveSelection, 'platform'> & Partial<Pick<LiveSelection, 'app' | 'groups'>>): Promise<Precondition>;
  cellsOnMain(ids: readonly string[]): Promise<Precondition>;
}
export type PreconditionCheck = (k: PreconditionKit) => Promise<Precondition>;

/** What a judge or a block's own completeness rule reads: its folder, through the run's fs. */
export interface BlockFiles {
  dir: string;
  fs: BatchFs;
}

/** What a live run did: live.ts's step, and its rejudge's when a record was written. */
export interface LiveOutcome {
  live: ReturnType<typeof stepOutcome>;
  rejudge?: ReturnType<typeof stepOutcome>;
}

/** What a block's run is given. */
export interface BlockCtx<K = unknown> {
  readonly id: string;
  /** Its own `run-<id>` folder. */
  readonly dir: string;
  /** The lab folder of this run. */
  readonly labDir: string;
  /** The commit the run started on (NeedCtx's). */
  readonly head: string;
  readonly config: BatchConfig;
  /** The run's fs (io.ts): the lab plumbing reads and writes through it. */
  readonly fs: BatchFs;
  readonly knobs: K;
  /** A probe, bounded in a group of its own (owner: this block); the abort stops it. */
  readonly bounded: Run;
  step(word: StepWord, text: string): void;
  note(line: string): void;
  err(text: string): void;
  /** A line to the .out only. */
  print(line: string): void;
  /** A dirty window (abort.ts), this block's unless the spec names one. */
  open(name: string, spec: WindowSpec): void;
  close(name: string): void;
  /** End this block's kept groups (idb_companion). */
  stopKept(): Promise<void>;
  /** A verdict line, `<label>: <verdict> — <why>`, the block's own label unless one is given. */
  verdict(verdict: Verdict, why?: string, label?: string): void;
  /** Lines an analyzer wrote, as they are (each one line). */
  verdictLines(lines: readonly string[]): void;
  /** Hand lines to RESTORE now (abort.ts#leave): the run exits 1, the next run refuses to start. */
  restoreHand(hand: readonly string[]): void;
  /** A line with its hand lines (S4's compare, S5's cleanUp): the line a verdict, the hand lines to RESTORE. */
  verdictAndHand(r: { line: string; hand: readonly string[] }): void;
  /** A protected key's line (the schemeapproval key), after the blocks' lines in the SUMMARY. */
  protectedLine(line: string): void;
  /** A live run (S3): its `.cases` first, then live.ts with its record, then the rejudge, each a bounded step. */
  liveRun(name: string, asked: Asked, o: { secs: number; rejudgeSecs?: number }): Promise<LiveOutcome>;
  /**
   * A live run's `.cases` now, before a stretch that may never reach it (a WDA window writes its runs' before its
   * backup): a later liveRun of that name, asked the same, writes none again; asked otherwise, it throws.
   */
  asksLive(name: string, asked: Asked): void;
  /** What a non-live run is asked, written before it runs (never overwritten). */
  asks(name: string, record: BlockRecord): void;
  /** What it did, once it is done: the block is complete only when this matches what it was asked. */
  record(name: string, record: BlockRecord): void;
}

export interface Block<K = unknown> {
  /** Its folder's name and ONLY='s: one plain path segment. */
  id: string;
  /** Its verdict line's label (`kf live verdict`): its INCONCLUSIVE lines and the backstop use it. */
  label: string;
  needs: readonly Need[];
  /** Asked before any block runs; one not shown makes it INCONCLUSIVE. The clean checkout is every block's. */
  preconditions?: readonly PreconditionCheck[];
  /** Its run folders may hold a state file: a dirty one refuses the next run (run-dir.ts#refusals). */
  stateful?: Omit<Stateful, 'block'>;
  run(ctx: BlockCtx<K>): Promise<void>;
  /**
   * Its analyzer, device-free: its verdict lines from its folder. Run only for a complete block (`complete`) with no
   * verdict of its label, at the normal end and by the abort; an incomplete block gets the backstop's line instead.
   */
  judge?(j: BlockFiles & { run: Run }): Promise<readonly string[]>;
  /**
   * Whether it is complete — judged only then, at the normal end and by the abort; none: every live run's completeness
   * and every record's gap (assess), or for a `noRecords` block, its run returned.
   */
  complete?(j: BlockFiles): boolean;
  /** It asks no run and records none (a probe judged from its own files): complete once its run returned. */
  noRecords?: boolean;
  /** What the details print of its files. */
  details?: readonly DetailSpec[];
}

/** What a last step gets: detached calls (they run while the run is being stopped too) and the steps. */
export interface LastCtx {
  run: Run;
  step(word: StepWord, text: string): void;
}
/** One of the run's last steps (`lastly`): the lab's processes S2 cannot own, ended by their exact pattern (S6b). */
export type LastStep = (l: LastCtx) => Promise<void>;

/** The runner's io: every file and process through the module's seams; the clock and pid for the run's id. */
export interface RunIo {
  fs: BatchFs;
  seam: ProcessSeam;
  terminal: Terminal | ((text: string) => void);
  clock: () => Date;
  pid: number;
  /** Main's live-cases table (the checkout's own, by default). */
  table: LiveTable;
  /** abort.ts's options: the grace between SIGTERM and SIGKILL, the install bound, the judges' budget. */
  graceMs?: number;
  installSecs?: number;
  judgeBudgetSecs?: number;
}

export interface RunBatchOptions<S extends KnobSpec> {
  name: string;
  blocks: readonly Block<KnobValues<S>>[];
  knobs?: S;
  /** A check for every need a block names. */
  needs?: Readonly<Record<string, NeedSpec>>;
  config: ConfigRead;
  /** The batch's own refusals (run-dir.ts#refusals' batchReasons). */
  batchReasons?: readonly string[];
  /**
   * The run's last steps, in order, on both ends (abort.ts#lastly): after the windows went to RESTORE and the kept
   * groups ended — at the normal end before the judges, at the abort before its SUMMARY. A throw is an ERROR line, and
   * the next step still runs.
   */
  lastly?: readonly LastStep[];
  io?: Partial<RunIo>;
}

/** A label a verdict line can carry (words.ts#verdictLine's rule), or a throw. */
function assertLabel(label: string): void {
  verdictLine(label, 'INCONCLUSIVE');
}

/**
 * The batch's own mistakes, thrown before anything is done: a block's name, its label, a need without a check, a need's
 * name that is no plain path segment (its calls' file is named by it).
 */
function assertBlocks(blocks: readonly Block<never>[], needs: Readonly<Record<string, NeedSpec>>): void {
  for (const n of Object.keys(needs)) plainSegment('need', n);
  const ids = blocks.map((b) => b.id);
  for (const b of blocks) {
    blockName(b.id);
    if (ids.indexOf(b.id) !== ids.lastIndexOf(b.id)) throw new Error(`block ${b.id} is named twice`);
    assertLabel(b.label);
    for (const n of b.needs) if (needs[n] === undefined) throw new Error(`${b.id} needs ${n}, which has no check (needs: ${Object.keys(needs).join(', ')})`);
  }
}

/**
 * What a run of runBatch came to (A21: its caller's data, not a folder to find and a SUMMARY to read again): refused
 * before anything was done, its lines printed; interrupted, the abort's SUMMARY printed (and on the real seam the
 * process already ended, 130); or ended, its exit code exitCodeOf's over the SUMMARY it printed, given whole.
 */
export type BatchResult =
  | { exit: typeof EXIT.nothingDone; refused: readonly string[] }
  | { exit: typeof EXIT.interrupted; runId: string }
  | { exit: ReturnType<typeof exitCodeOf>; runId: string; summary: Summary };

/**
 * The run's whole: the order above. Resolves to what it came to; the process's exit is its caller's — call it with
 * `exit` at once, no await of anything else between (a signal arriving after the SUMMARY would start the abort's own).
 * Only the abort exits by itself (130), through the seam: a signal has no caller to return to. The seam's exit code is
 * set to `exit` too (ProcessSeam.setExitCode: the real one's `process.exitCode`), a backstop behind the caller's own
 * exit, not in place of it: a caller whose code is its own (the standing batches' standingExitOf) must still
 * `process.exit(await …)` it, or the process ends with the runner's.
 */
export async function runBatch<S extends KnobSpec>(o: RunBatchOptions<S>): Promise<BatchResult> {
  const needs = o.needs ?? {};
  assertBlocks(o.blocks, needs);
  const base = { fs: nodeFs, seam: nodeProcess, terminal: terminalOf(), clock: () => new Date(), pid: process.pid, ...o.io };
  const r = await runOn(o, needs, base);
  base.seam.setExitCode(r.exit);
  return r;
}

/** runBatch's run over its io: the steps above, from the config on. */
async function runOn<S extends KnobSpec>(o: RunBatchOptions<S>, needs: Readonly<Record<string, NeedSpec>>, base: Omit<RunIo, 'table'> & Partial<Pick<RunIo, 'table'>>): Promise<BatchResult> {
  const refused = (lines: readonly string[]): BatchResult => {
    for (const l of lines) base.terminal(`${l}\n`);
    return { exit: EXIT.nothingDone, refused: lines };
  };
  if (!o.config.ok) return refused(o.config.errors);
  const config = o.config.config;
  const io: RunIo = { ...base, table: base.table ?? liveTableOf(config.repo) };
  const ids = o.blocks.map((b) => b.id);
  const selection = selectBlocks(ids, config.env.ONLY);
  if (!selection.ok) return refused(selection.errors);
  const knobs = readKnobs(o.knobs ?? {}, config.env);
  if (!knobs.ok) return refused([...selection.warnings, ...knobs.errors]);
  const stateful = o.blocks.flatMap((b) => (b.stateful === undefined ? [] : [{ block: b.id, ...b.stateful }]));
  const reasons = refusals(io.fs, { out: config.out, repo: config.repo, stateful, batchReasons: o.batchReasons });
  if (reasons.length > 0) return refused(refusalLines(o.name, reasons));
  const runId = newRunId(io.clock(), io.pid);
  const all = ids.includes(LAB) ? ids : [LAB, ...ids];
  const wanted = selection.wanted.includes(LAB) ? selection.wanted : [LAB, ...selection.wanted];
  const opened = openRun(io.fs, { out: config.out, runId, blocks: all, wanted });
  if (!opened.ok) return refused([opened.error]);
  const blocks = o.blocks.filter((b) => selection.wanted.includes(b.id));
  const run = new BatchRun(o.name, runId, config, knobs.values, blocks, needs, opened.dirs, io, o.lastly ?? []);
  for (const w of selection.warnings) run.log.note(w);
  return run.go();
}

/** One run of a batch: its log, its guard, what each block said. */
class BatchRun<K> {
  readonly log: StepLog;
  private readonly guard: AbortGuard;
  private readonly lines = new Map<string, string[]>();
  private readonly labs: string[] = [];
  private readonly protectedLines: string[] = [];
  /** Each need's answer so far: its first check's, then a failed recheck's (a need down stays down). */
  private readonly needResults = new Map<string, NeedResult>();
  /** The needs met at least once, in the order first met: each one's end is asked (NeedSpec). */
  private readonly metOnce = new Set<string>();
  /** The needs whose end has had its say before any interrupt: a line within its bound, or its unread line. */
  private readonly endsSaid = new Set<string>();
  /** The ends past their bound: their unread line, the lines they wrote since, whether they have settled. */
  private readonly lateEnds: { unread: string | undefined; lines: string[]; settled: () => boolean }[] = [];
  /** Whether any wanted block ran: none, and the exit is 2. */
  private anyRan = false;
  /** How many calls of each need were recorded so far, and the needs whose record could not be written (noted once). */
  private readonly needCalls = new Map<string, number>();
  private readonly unrecorded = new Set<string>();
  /** The blocks whose run returned: a `noRecords` block is complete only then. */
  private readonly finished = new Set<string>();
  private checkout: string | undefined;
  /** The commit the checkout was shown at; empty until then, and no need is asked before. */
  private startedOn = '';
  private readonly restoreFile: string;
  private readonly stepsFile: string;

  constructor(
    private readonly name: string,
    private readonly runId: string,
    private readonly config: BatchConfig,
    private readonly knobs: K,
    private readonly blocks: readonly Block<K>[],
    private readonly needs: Readonly<Record<string, NeedSpec>>,
    private readonly dirs: Readonly<Record<string, string>>,
    private readonly io: RunIo,
    lastly: readonly LastStep[],
  ) {
    const layout = layoutOf(config.out, name, dirs[META]);
    this.restoreFile = layout.restoreFile;
    this.stepsFile = layout.stepsFile;
    this.log = StepLog.open(io.fs, { name, runId, blocks: blocks.map((b) => b.id), outFile: layout.outFile, stepsFile: layout.stepsFile, latestOut: layout.latestOut, terminal: io.terminal, summaryFile: layout.summaryFile, clock: io.clock });
    this.guard = new AbortGuard({
      name,
      runId,
      fs: io.fs,
      log: this.log,
      seam: io.seam,
      restoreFile: layout.restoreFile,
      clock: io.clock,
      graceMs: io.graceMs,
      installSecs: io.installSecs,
      judgeBudgetSecs: io.judgeBudgetSecs,
      // None given, none run: lastSteps over no step does nothing.
      lastly: (run: Run) => this.lastSteps(lastly, run),
      head: () => ({ checkout: this.checkout ?? NOT_READ_CHECKOUT, labs: this.labs, protectedLines: [...this.protectedLines, ...this.abortUnread()], errors: this.runErrors() }),
      blocks: blocks.map((b) => this.abortBlock(b)),
    });
    for (const b of blocks) this.lines.set(b.id, []);
  }

  private async lastSteps(steps: readonly LastStep[], run: Run): Promise<void> {
    for (const [i, step] of steps.entries()) {
      try {
        await step({ run, step: (w, t) => this.log.step(w, t) });
      } catch (e) {
        this.log.error(`the run's last step ${i + 1} failed: ${firstLineOf(messageOf(e))}`);
      }
    }
  }

  private get git(): Git {
    return { repo: this.config.repo, run: this.guard.bounded, fs: this.io.fs };
  }

  /** Steps 4 to 7. The abort, once begun, prints its own SUMMARY and exits: the body only stops then. */
  async go(): Promise<BatchResult> {
    const interrupted: BatchResult = { exit: EXIT.interrupted, runId: this.runId };
    try {
      return await this.guard.run(async () => {
        const pre = await this.preconditions();
        for (const b of this.blocks) {
          if (this.guard.interrupted) return interrupted;
          await this.runBlock(b, pre.get(b.id));
        }
        // Interrupted meanwhile, endNeeds calls no end, and the body stops right after it.
        await this.endNeeds();
        if (this.guard.interrupted) return interrupted;
        const restore = await this.guard.finish();
        // A block not run has its INCONCLUSIVE line already: only the blocks that ran are judged.
        for (const b of this.blocks) await this.settle(b);
        if (this.guard.interrupted) return interrupted;
        return this.end(restore);
      });
    } catch {
      // The abort ran (guard.run rejects only then): it printed its SUMMARY and called exit(130).
      return interrupted;
    }
  }

  /**
   * The checkout, then each block's own: its INCONCLUSIVE line when one is not shown. Interrupted meanwhile: none, and
   * the checkout line not set — git's answer to a stopped call is no checkout's.
   */
  private async preconditions(): Promise<Map<string, string | undefined>> {
    const lines = new Map<string, string | undefined>();
    const ck = await checkout(this.git);
    if (this.guard.interrupted) return lines;
    this.checkout = checkoutLine(ck);
    if (ck.ok) this.startedOn = ck.head;
    // Failed, it is said once, as the checkout line: a NOTE step here, no ERROR line besides it in the SUMMARY.
    if (ck.ok) this.log.note(this.checkout);
    else this.log.step('NOTE', this.checkout.slice('ERROR '.length));
    const kit = this.kit();
    for (const b of this.blocks) {
      if (!ck.ok) lines.set(b.id, preconditionLine(b.label, [ck]));
      else {
        const results: Precondition[] = [];
        for (const check of b.preconditions ?? []) results.push(await shown(check, kit));
        lines.set(b.id, preconditionLine(b.label, results));
      }
    }
    return lines;
  }

  private kit(): PreconditionKit {
    const { git } = this;
    const table = this.io.table;
    return {
      git,
      table,
      ancestor: (sha, what) => ancestor({ ...git, sha, what }),
      casesOnMain: (q) => casesOnMain({ ...q, table }),
      cellsOnMain: (ids) => cellsOnMain({ ids, table }),
    };
  }

  /** A block: not run for a precondition or a need, its INCONCLUSIVE written; else run. */
  private async runBlock(b: Block<K>, precondition: string | undefined): Promise<void> {
    if (precondition !== undefined) return this.notRun(b, precondition);
    const failed: { need: string; why: string }[] = [];
    for (const need of b.needs) {
      // The abort began during an earlier need's check: no further need is asked (its probe would be refused anyway).
      if (this.guard.interrupted) break;
      const r = await this.needOf(need, b.id);
      if (!r.ok) failed.push({ need, why: r.why });
    }
    if (failed.length > 0) return this.notRun(b, needsLine(b.label, failed));
    // A need checked while the abort began (its probe stopped): the block is not started.
    if (this.guard.interrupted) return;
    this.log.print(`== ${b.id} (${this.dirs[b.id]}/) ==`);
    this.anyRan = true;
    await b.run(this.ctxOf(b));
    // A run that returns once the abort began (its probe stopped) did not finish: it is not complete.
    if (!this.guard.interrupted) this.finished.add(b.id);
  }

  private notRun(b: Block<K>, line: string): void {
    this.verdict(b, line);
    // A line of verdictLine's own making, with a why: it parses.
    this.log.step('SKIP', `${b.id} not run: ${parseVerdictLine(line)!.why}`);
  }

  /**
   * A need's answer for block `id`: its full check by the first block naming it (its lab line, in the order checked);
   * then, while met, its recheck before each later block (NeedSpec) — failed, the need is down from then on, with a lab
   * line saying before which block; a need down is not asked again. An answer that comes after the interrupt (its probe
   * stopped) is only noted: the lab is not blamed for the interrupt.
   */
  private async needOf(need: string, id: string): Promise<NeedResult> {
    const { check, alive = check } = this.specOf(need);
    const known = this.needResults.get(need);
    if (known !== undefined && !known.ok) return known;
    const r = await (known === undefined ? this.asked(need, check, 'check') : this.asked(need, alive, 'alive'));
    if (this.guard.interrupted) {
      this.log.step('NOTE', `LAB ${need}: its answer after the interrupt not kept: ${r.ok ? r.how : r.why}`);
      return r;
    }
    if (known !== undefined && r.ok) return r;
    this.needResults.set(need, r);
    // Set here only by a first check or a failed recheck: met here is met for the first time.
    if (r.ok) this.metOnce.add(need);
    const line = labLine(need, known === undefined || r.ok ? r : { ok: false, why: `${r.why} (rechecked before ${id})` });
    this.labs.push(line);
    this.log.note(line);
    return r;
  }

  /** A need's check run: its answer, or, when it throws, a failed one (an ERROR line, unless the abort has begun). */
  private async asked(need: string, check: NeedCheck, phase: Exclude<NeedCall['phase'], 'end'>): Promise<NeedResult> {
    try {
      return await check(this.needCtx(need, phase));
    } catch (e) {
      const why = `its check threw: ${firstLineOf(messageOf(e))}`;
      if (!this.guard.interrupted) this.log.error(`LAB ${need}: ${why}`);
      return { ok: false, why };
    }
  }

  /** Each need met at least once, in the order first met, that has an end: its end, once (NeedSpec); none once interrupted. */
  private async endNeeds(): Promise<void> {
    for (const need of this.metOnce) {
      const spec = this.specOf(need);
      if (this.guard.interrupted || spec.end === undefined) continue;
      await this.runEnd(need, spec.end, spec);
    }
  }

  /**
   * One need's end, within its bound. A throw, or the bound passed: an ERROR line and its unread line (endUnread); past
   * its bound, the lines it writes later are kept aside, taken if it settles before the SUMMARY (takeLateEnds).
   */
  private async runEnd(need: string, end: NeedEnd, { endSecs = NEED_END_SECS, endUnread }: NeedEnding): Promise<void> {
    let open = true;
    let settled = false;
    const late: string[] = [];
    // A line kept before the interrupt is its say: the abort's SUMMARY then adds no unread line for it.
    const say = (l: string): void => {
      this.keepProtected(l);
      if (!this.guard.interrupted) this.endsSaid.add(need);
    };
    const protectedLine = (l: string): void => {
      if (open) return say(l);
      // The step first: one line, as its own rule asks.
      this.log.step('NOTE', lateLineNote(need, l));
      late.push(l);
    };
    const unread = (why: string): string | undefined => {
      this.log.error(needEndError(need, why));
      const line = endUnread?.(why);
      if (line !== undefined) say(line);
      return line;
    };
    const ending = end({ ...this.needCtx(need, 'end'), protectedLine });
    ending.then(() => void (settled = true), () => {});
    try {
      const r = await within(endSecs, ending);
      if (r.late) this.lateEnds.push({ unread: unread(endLateWhy(endSecs)), lines: late, settled: () => settled });
    } catch (e) {
      unread(endThrewWhy(messageOf(e)));
    } finally {
      open = false;
    }
  }

  /** Each end past its bound that has settled by now, with lines: those lines in place of its unread line. No wait. */
  private takeLateEnds(): void {
    for (const l of this.lateEnds) {
      if (!l.settled() || l.lines.length === 0) continue;
      // None (no endUnread): -1, as for a line not there.
      const at = this.protectedLines.findIndex((p) => p === l.unread);
      if (at < 0) this.protectedLines.push(...l.lines);
      else this.protectedLines.splice(at, 1, ...l.lines);
    }
  }

  /** The abort SUMMARY's line for each need met whose end had not had its say: its key unread (endUnread). */
  private abortUnread(): string[] {
    return [...this.metOnce].flatMap((need) => {
      const { endUnread } = this.specOf(need);
      return this.endsSaid.has(need) || endUnread === undefined ? [] : [endUnread(ABORT_UNREAD)];
    });
  }

  /** A need's spec as an object (needObjectOf). */
  private specOf(need: string): NeedObject {
    return needObjectOf(this.needs[need]);
  }

  private needCtx(need: string, phase: NeedCall['phase']): NeedCtx {
    const bounded: Run = async (cmd, args, call = {}) => {
      const result = await this.guard.bounded(cmd, args, call);
      this.recordCall({ need, phase, at: timeOf(this.io.clock()), cmd, args, secs: call.secs, result });
      return result;
    };
    return { bounded, head: this.startedOn, labDir: this.dirs[LAB], config: this.config, fs: this.io.fs, step: (w, t) => this.log.step(w, t) };
  }

  /** A need's call appended to its file — up to NEED_CALLS_MAX, then one line saying so; a write that fails, one NOTE. */
  private recordCall(c: NeedCall): void {
    const n = (this.needCalls.get(c.need) ?? 0) + 1;
    this.needCalls.set(c.need, n);
    if (n > NEED_CALLS_MAX + 1) return;
    try {
      this.io.fs.append(needCallsFile(this.dirs[LAB], c.need), n > NEED_CALLS_MAX ? needCallsCutLine(c.need) : needCallLine(c));
    } catch (e) {
      if (this.unrecorded.has(c.need)) return;
      this.unrecorded.add(c.need);
      this.log.step('NOTE', callsNotRecordedNote(c.need, messageOf(e)));
    }
  }

  /** A protected-key line kept for the SUMMARY — one line; once interrupted only noted, never in the abort SUMMARY. */
  private keepProtected(l: string): void {
    oneLine(l, 'a protected-key line');
    if (this.guard.interrupted) this.log.step('NOTE', `a protected-key line after the interrupt not kept: ${l}`);
    else this.protectedLines.push(l);
  }

  /**
   * A verdict line kept for the SUMMARY and in the block's verdict.txt — checked first: one holding a line break is the
   * batch's mistake, thrown before it is kept, so no SUMMARY (the abort's too) ever refuses it. Once interrupted, only
   * noted: a block whose probe the abort stopped goes on, and what it says then is not trusted.
   */
  private verdict(b: Block<K>, line: string): void {
    oneLine(line, `${b.id}'s verdict line`);
    if (this.guard.interrupted) return this.log.step('NOTE', `${b.id}: a verdict after the interrupt not kept: ${line}`);
    this.lines.get(b.id)!.push(line);
    this.io.fs.append(join(this.dirs[b.id], 'verdict.txt'), `${line}\n`);
    this.log.print(line);
  }

  private ctxOf(b: Block<K>): BlockCtx<K> {
    const dir = this.dirs[b.id];
    const { log, guard, io } = this;
    const bounded: Run = (cmd, args, call: Call = {}) => guard.bounded(cmd, args, { owner: b.id, ...call });
    // A noRecords block asks and records nothing: its completeness is its run's return, so a run of it is the batch's mistake.
    const recording = (call: string): void => {
      if (b.noRecords === true) throw new Error(`${b.id} declared noRecords, yet called ${call}: a block that asks or records runs declares none`);
    };
    // What asksLive wrote, by name: liveRun writes no .cases for it again.
    const preAsked = new Map<string, string>();
    return {
      id: b.id,
      dir,
      labDir: this.dirs[LAB],
      head: this.startedOn,
      config: this.config,
      fs: io.fs,
      knobs: this.knobs,
      bounded,
      step: (w, t) => log.step(w, t),
      note: (l) => log.note(l),
      err: (t) => log.error(t),
      print: (l) => log.print(l),
      open: (name, spec) => guard.open(name, { block: b.id, ...spec }),
      close: (name) => guard.close(name),
      stopKept: () => guard.stopKept(b.id),
      verdict: (v, why, label = b.label) => this.verdict(b, verdictLine(label, v, why)),
      verdictLines: (lines) => {
        for (const l of linesIn(lines)) this.verdict(b, l);
      },
      restoreHand: (hand) => void guard.leave(b.id, hand),
      verdictAndHand: (r) => {
        this.verdict(b, r.line);
        guard.leave(b.id, r.hand);
      },
      protectedLine: (l) => this.keepProtected(l),
      liveRun: (name, asked, o) => (recording('liveRun'), this.liveRun(b, bounded, name, asked, o, preAsked)),
      asksLive: (name, asked) => {
        recording('asksLive');
        writeCases(io.fs, dir, name, asked);
        preAsked.set(name, canonicalJson(asked));
      },
      asks: (name, record) => (recording('asks'), writeAsked(io.fs, dir, name, record)),
      record: (name, record) => (recording('record'), writeDone(io.fs, dir, name, record)),
    };
  }

  /** The `.cases` first, live.ts with its record, then its rejudge — each a bounded step. */
  private async liveRun(b: Block<K>, bounded: Run, name: string, asked: Asked, o: LiveBounds, preAsked: ReadonlyMap<string, string>): Promise<LiveOutcome> {
    const { fs } = this.io;
    const { repo } = this.config;
    const dir = this.dirs[b.id];
    const before = preAsked.get(name);
    if (before === undefined) writeCases(fs, dir, name, asked);
    else if (before !== canonicalJson(asked)) throw new Error(`${b.id}: the live run ${name} was asked otherwise before (asksLive): what a run was asked is never overwritten`);
    const f = runFiles(dir, name);
    const what = `${b.id} live ${name}`;
    const device = deviceArgs(asked, this.config);
    if ('why' in device) {
      this.log.step('FAIL', `${what}: ${device.why}`);
      return { live: { word: 'FAIL', why: device.why } };
    }
    this.log.print(`== ${what} (bound ${o.secs} s; log: ${f.log}) ==`);
    const calls = liveCalls({ ...o, repo, files: f });
    const r = await bounded(process.execPath, liveArgs({ repo, asked, device: device.args, record: f.record }), calls.live);
    const live = stepOutcome(r.code, fs.read(f.log) ?? '');
    this.log.step(live.word, liveStepText(what, live, f.log));
    if ((fs.read(f.record) ?? '') === '') {
      this.log.step('FAIL', `${b.id} ${name}: no record written (${f.record})`);
      return { live };
    }
    const rj = await bounded(process.execPath, rejudgeArgs({ repo, asked, record: f.record, failures: f.failures }), calls.rejudge);
    const rejudge = stepOutcome(rj.code, fs.read(f.summary) ?? '');
    this.log.step(rejudge.word, liveStepText(`${b.id} rejudge ${name}`, rejudge, f.summary));
    return { live, rejudge };
  }

  /**
   * The one completeness rule, both paths: S3's completeness over every live run and records.ts's gap of every record —
   * complete only when incompleteLine has nothing to say (else `gap`, its line), never by its files being there; a
   * block's own `complete()`, when it gives one, only adds a requirement (false or a throw: not complete); a
   * `noRecords` block, its run returned before any abort, and its complete() if given. Nothing asked: complete only
   * when its own complete() says so.
   */
  private async assess(b: Block<K>): Promise<{ complete: boolean; gap: string | undefined }> {
    const dir = this.dirs[b.id];
    // A block's own complete() only adds a requirement: it never hides a run's gap.
    let own = true;
    if (b.complete !== undefined) {
      try {
        own = b.complete({ dir, fs: this.io.fs });
      } catch {
        own = false;
      }
    }
    if (b.noRecords === true) return { complete: own && this.finished.has(b.id), gap: undefined };
    const runs = await this.askedRuns(b);
    const gap = runs.length === 0 ? undefined : incompleteLine(b.label, runs);
    // Nothing asked: complete only on its own complete()'s word (a premise verdict, a capture), never by default.
    return { complete: own && gap === undefined && (runs.length > 0 || b.complete !== undefined), gap };
  }



  /** Every run a block asked: each live run's completeness (S3), then each record's gap (records.ts). */
  private async askedRuns(b: Block<K>): Promise<AskedRun[]> {
    const { fs, table } = this.io;
    const dir = this.dirs[b.id];
    const runs: AskedRun[] = [];
    for (const name of runsIn(fs, dir)) runs.push({ name, result: await completeness({ fs, dir, name, select: selectorOf(table) }) });
    for (const name of recordsIn(fs, dir)) {
      const why = recordGapIn(fs, dir, name);
      runs.push({ name, result: why === undefined ? { ok: true } : { ok: false, why } });
    }
    return runs;
  }

  /** The block as the abort sees it: a verdict of its own kept already, or complete records and a judge for them. */
  private abortBlock(b: Block<K>): AbortBlock {
    const dir = this.dirs[b.id];
    const files = { dir, fs: this.io.fs };
    const own = () => hasVerdictOf(this.lines.get(b.id)!, b.label);
    return {
      block: b.id,
      // Reportable now: its own verdict; or incomplete once its run returned (its gap is the honest line); or complete
      // with a judge to read it. A run cut short (started, not returned) stays INTERRUPTED, its gap the why.
      complete: async () => {
        if (own()) return true;
        const a = await this.assess(b);
        if (a.gap !== undefined) return this.finished.has(b.id) || parseVerdictLine(a.gap)!.why!;
        return a.complete && b.judge !== undefined;
      },
      judge: async (run) => {
        if (own()) return this.lines.get(b.id)!;
        const a = await this.assess(b);
        if (a.gap !== undefined) return [a.gap];
        const lines = linesIn(await b.judge!({ ...files, run }));
        // No wanted block is ever missing from the abort SUMMARY: a judge that wrote no verdict of its label says so.
        return hasVerdictOf(lines, b.label) ? lines : [...lines, judgedNothingLine(b.label)];
      },
      linesSoFar: () => this.lines.get(b.id)!,
    };
  }

  /**
   * The normal end, per block with no verdict of its label: judged when complete (assess) and it has a judge — a throw
   * an ERROR line; then, still none, backstopLine over its runs (an incomplete block's incompleteLine).
   */
  private async settle(b: Block<K>): Promise<void> {
    const own = () => hasVerdictOf(this.lines.get(b.id)!, b.label);
    if (own()) return;
    const a = await this.assess(b);
    if (a.complete && b.judge !== undefined) {
      try {
        const lines = linesIn(await b.judge({ dir: this.dirs[b.id], fs: this.io.fs, run: this.guard.bounded }));
        this.log.step('OK', `${b.id} analyze`);
        for (const l of lines) this.verdict(b, l);
      } catch (e) {
        this.log.error(`${b.id} analyze: ${firstLineOf(messageOf(e))}`);
      }
    }
    // Still none: the backstop, which reads the same runs (an incomplete block's incompleteLine).
    if (!own()) this.verdict(b, backstopLine(b.label, await this.askedRuns(b)));
  }

  /**
   * This run's ERROR lines (runner-lines.ts#logErrors), counted together: its steps' (steps.log) first, then each run
   * folder's `*.log` and analyze.txt, in openRun's order, each named `<block>/<file>`; one listed but unreadable says
   * `a folder` when it lists entries. Both SUMMARYs' whole ERROR section.
   */
  private runErrors(): string[] {
    const { fs } = this.io;
    const steps = { name: 'steps.log', path: this.stepsFile, text: this.log.errors().join('\n'), timed: true };
    const logs = Object.entries(this.dirs).flatMap(([block, d]) =>
      fs
        .list(d)
        .filter((n) => n.endsWith('.log') || n === 'analyze.txt')
        .map((n) => {
          const path = join(d, n);
          return { name: `${block}/${n}`, path, text: fs.read(path), ...(fs.list(path).length > 0 ? { why: 'a folder' } : {}) };
        }),
    );
    return logErrors([steps, ...logs]);
  }

  /** The details, then the SUMMARY; what the run came to, for its caller. */
  private end(restore: readonly string[]): BatchResult {
    const { fs } = this.io;
    this.takeLateEnds();
    const checkout = this.checkout!;
    const details = detailsLines({
      checkout,
      runId: this.runId,
      stepsFile: this.stepsFile,
      steps: stepsOfRun(fs.read(this.stepsFile) ?? '', this.name, this.runId),
      blocks: this.blocks.map((b) => ({ id: b.id, dir: this.dirs[b.id], lines: (b.details ?? []).flatMap((d) => detailLines(d, fs.read(join(this.dirs[b.id], d.file)) ?? '')) })),
      out: this.config.out,
    });
    for (const l of details) this.log.print(l);
    const summary: Summary = {
      name: this.name,
      runId: this.runId,
      checkout,
      labs: this.labs,
      blocks: this.blocks.map((b) => ({ block: b.id, lines: this.lines.get(b.id)! })),
      protectedLines: this.protectedLines,
      restore: { file: this.restoreFile, written: restore },
      errors: this.runErrors(),
      noneRan: !this.anyRan,
    };
    this.log.summary(summaryLines(summary));
    return { exit: exitCodeOf(summary), runId: this.runId, summary };
  }
}

/**
 * A precondition check's answer, its why one line; a check that throws is a failed precondition (its why `its check
 * threw: …`), never the run's error.
 */
async function shown(check: PreconditionCheck, kit: PreconditionKit): Promise<Precondition> {
  try {
    const r = await check(kit);
    return r.ok ? r : { ok: false, why: firstLineOf(r.why) };
  } catch (e) {
    return { ok: false, why: `its check threw: ${firstLineOf(messageOf(e))}` };
  }
}
