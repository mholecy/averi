import { join } from 'node:path';
import { AbortGuard, within, type AbortBlock, type WindowSpec } from './abort.js';
import type { Call, Run } from './bounded.js';
import { completeness, incompleteLine, runFiles, runsIn, selectorOf, stepOutcome, writeCases, type Asked } from './cases.js';
import { nodeFs, type BatchFs } from './io.js';
import { liveTableOf, type LiveSelection, type LiveTable } from './live-table.js';
import { ancestor, casesOnMain, cellsOnMain, checkout, heldCheckout, preconditionLine, type Git, type Precondition } from './preconditions.js';
import { nodeProcess, type ProcessSeam } from './proc.js';
import { recordGapIn, recordsIn, writeAsked, writeDone, type BlockRecord } from './records.js';
import { blockName, layoutOf, META, newRunId, openRun, plainSegment, refusalLines, refusals, type Stateful } from './run-dir.js';
import {
  backstopLine,
  checkoutLine,
  checkoutLostLine,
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

/** The order of a run's steps, and why: docs/adr/0038, its T2 amendment. */

export type Need = 'ios' | 'android' | (string & {});

export interface NeedCtx {
  bounded: Run;
  head: string;
  labDir: string;
  config: BatchConfig;
  fs: BatchFs;
  step(word: StepWord, text: string): void;
}
export type NeedCheck = (c: NeedCtx) => Promise<NeedResult>;
export interface NeedEndCtx extends NeedCtx {
  protectedLine(line: string): void;
}
export type NeedEnd = (c: NeedEndCtx) => Promise<void>;
export const NEED_END_SECS = 60;
/**
 * `check` runs for the first block naming the need, `alive` (or `check` again) before each later one. `end` runs once
 * after the last block, for a need met at least once; an abort does not run it, and its SUMMARY gets `endUnread`'s
 * line.
 */
export type NeedSpec = NeedCheck | ({ check: NeedCheck; alive?: NeedCheck } & NeedEnding);
export interface NeedEnding {
  end?: NeedEnd;
  endSecs?: number;
  endUnread?: (why: string) => string;
}
type NeedObject = Exclude<NeedSpec, NeedCheck>;
const needObjectOf = (spec: NeedSpec): NeedObject => (typeof spec === 'function' ? { check: spec } : spec);

export interface PreconditionKit {
  git: Git;
  table: LiveTable;
  ancestor(sha: string, what?: string): Promise<Precondition>;
  casesOnMain(q: { ids: readonly string[] } & Pick<LiveSelection, 'platform'> & Partial<Pick<LiveSelection, 'app' | 'groups'>>): Promise<Precondition>;
  cellsOnMain(ids: readonly string[]): Promise<Precondition>;
}
export type PreconditionCheck = (k: PreconditionKit) => Promise<Precondition>;

export interface BlockFiles {
  dir: string;
  fs: BatchFs;
}

export interface LiveOutcome {
  live: ReturnType<typeof stepOutcome>;
  rejudge?: ReturnType<typeof stepOutcome>;
}

export interface BlockCtx<K = unknown> {
  readonly id: string;
  readonly dir: string;
  readonly labDir: string;
  readonly head: string;
  readonly config: BatchConfig;
  readonly fs: BatchFs;
  readonly knobs: K;
  readonly bounded: Run;
  step(word: StepWord, text: string): void;
  note(line: string): void;
  err(text: string): void;
  print(line: string): void;
  open(name: string, spec: WindowSpec): void;
  close(name: string): void;
  stopKept(): Promise<void>;
  verdict(verdict: Verdict, why?: string, label?: string): void;
  verdictLines(lines: readonly string[]): void;
  /** Hand lines to RESTORE now: the run exits 1 and the next one refuses to start. */
  restoreHand(hand: readonly string[]): void;
  verdictAndHand(r: { line: string; hand: readonly string[] }): void;
  protectedLine(line: string): void;
  liveRun(name: string, asked: Asked, o: { secs: number; rejudgeSecs?: number }): Promise<LiveOutcome>;
  /**
   * Written ahead of a stretch that may never reach its liveRun. A later liveRun of that name must be asked the same.
   */
  asksLive(name: string, asked: Asked): void;
  asks(name: string, record: BlockRecord): void;
  record(name: string, record: BlockRecord): void;
}

export interface Block<K = unknown> {
  id: string;
  label: string;
  needs: readonly Need[];
  preconditions?: readonly PreconditionCheck[];
  stateful?: Omit<Stateful, 'block'>;
  run(ctx: BlockCtx<K>): Promise<void>;
  judge?(j: BlockFiles & { run: Run }): Promise<readonly string[]>;
  /** Only adds a requirement to its runs' own completeness: it never hides a gap. */
  complete?(j: BlockFiles): boolean;
  /** It asks and records no run: complete once its run returned. */
  noRecords?: boolean;
  details?: readonly DetailSpec[];
}

export interface LastCtx {
  run: Run;
  step(word: StepWord, text: string): void;
}
export type LastStep = (l: LastCtx) => Promise<void>;

export interface RunIo {
  fs: BatchFs;
  seam: ProcessSeam;
  terminal: Terminal | ((text: string) => void);
  clock: () => Date;
  pid: number;
  table: LiveTable;
  graceMs?: number;
  installSecs?: number;
  judgeBudgetSecs?: number;
}

export interface RunBatchOptions<S extends KnobSpec> {
  name: string;
  blocks: readonly Block<KnobValues<S>>[];
  knobs?: S;
  needs?: Readonly<Record<string, NeedSpec>>;
  config: ConfigRead;
  batchReasons?: readonly string[];
  /** Run on both ends, the normal one and the abort. */
  lastly?: readonly LastStep[];
  /**
   * For a gate: the checkout is read again before each block and at the end, and a change makes the run unproven.
   * Off by default, for a measurement may rewrite its committed records.
   */
  holdCheckout?: boolean;
  io?: Partial<RunIo>;
}

function assertLabel(label: string): void {
  verdictLine(label, 'INCONCLUSIVE');
}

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

export type BatchResult =
  | { exit: typeof EXIT.nothingDone; refused: readonly string[] }
  | { exit: typeof EXIT.interrupted; runId: string }
  | { exit: ReturnType<typeof exitCodeOf>; runId: string; summary: Summary };

/**
 * Exit the process with the result at once, with no await between: a signal after the SUMMARY would start the abort's
 * own. A caller with a code of its own must exit with that one: the code set here is the runner's.
 */
export async function runBatch<S extends KnobSpec>(o: RunBatchOptions<S>): Promise<BatchResult> {
  const needs = o.needs ?? {};
  assertBlocks(o.blocks, needs);
  const base = { fs: nodeFs, seam: nodeProcess, terminal: terminalOf(), clock: () => new Date(), pid: process.pid, ...o.io };
  const r = await runOn(o, needs, base);
  base.seam.setExitCode(r.exit);
  return r;
}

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
  const run = new BatchRun(o.name, runId, config, knobs.values, blocks, needs, opened.dirs, io, o.lastly ?? [], o.holdCheckout === true);
  for (const w of selection.warnings) run.log.note(w);
  return run.go();
}

class BatchRun<K> {
  readonly log: StepLog;
  private readonly guard: AbortGuard;
  private readonly lines = new Map<string, string[]>();
  private readonly labs: string[] = [];
  private readonly protectedLines: string[] = [];
  private readonly needResults = new Map<string, NeedResult>();
  private readonly metOnce = new Set<string>();
  private readonly endsSaid = new Set<string>();
  private readonly lateEnds: { unread: string | undefined; lines: string[]; settled: () => boolean }[] = [];
  private anyRan = false;
  private readonly needCalls = new Map<string, number>();
  private readonly unrecorded = new Set<string>();
  private readonly finished = new Set<string>();
  private checkout: string | undefined;
  private startedOn = '';
  private checkoutLost: string | undefined;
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
    private readonly holdCheckout: boolean,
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

  async go(): Promise<BatchResult> {
    const interrupted: BatchResult = { exit: EXIT.interrupted, runId: this.runId };
    try {
      return await this.guard.run(async () => {
        const pre = await this.preconditions();
        for (const b of this.blocks) {
          if (this.guard.interrupted) return interrupted;
          await this.runBlock(b, pre.get(b.id));
        }
        await this.endNeeds();
        if (this.guard.interrupted) return interrupted;
        const restore = await this.guard.finish();
        for (const b of this.blocks) await this.settle(b);
        await this.readCheckoutAgain();
        if (this.guard.interrupted) return interrupted;
        return this.end(restore);
      });
    } catch {
      // guard.run rejects only once the abort has printed its SUMMARY and asked for the exit.
      return interrupted;
    }
  }

  /** Interrupted, the checkout line stays unset: git's answer to a stopped call is no checkout's. */
  private async preconditions(): Promise<Map<string, string | undefined>> {
    const lines = new Map<string, string | undefined>();
    const ck = await checkout(this.git);
    if (this.guard.interrupted) return lines;
    this.checkout = checkoutLine(ck);
    if (ck.ok) this.startedOn = ck.head;
    // Said once, as the checkout line: a NOTE here, or the SUMMARY would repeat it as an ERROR.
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

  /** A change once seen stands, though it is put back: a block may have run on it. */
  private async readCheckoutAgain(): Promise<string | undefined> {
    if (!this.holdCheckout || this.startedOn === '' || this.checkoutLost !== undefined) return this.checkoutLost;
    const held = await heldCheckout({ ...this.git, head: this.startedOn });
    if (held.ok || this.guard.interrupted) return undefined;
    this.checkoutLost = held.why;
    this.checkout = checkoutLostLine(this.startedOn, held.why);
    this.log.note(this.checkout);
    return held.why;
  }

  private async runBlock(b: Block<K>, precondition: string | undefined): Promise<void> {
    if (precondition !== undefined) return this.notRun(b, precondition);
    const lost = await this.readCheckoutAgain();
    if (this.guard.interrupted) return;
    if (lost !== undefined) return this.notRun(b, verdictLine(b.label, 'INCONCLUSIVE', lost));
    const failed: { need: string; why: string }[] = [];
    for (const need of b.needs) {
      if (this.guard.interrupted) break;
      const r = await this.needOf(need, b.id);
      if (!r.ok) failed.push({ need, why: r.why });
    }
    if (failed.length > 0) return this.notRun(b, needsLine(b.label, failed));
    if (this.guard.interrupted) return;
    this.log.print(`== ${b.id} (${this.dirs[b.id]}/) ==`);
    this.anyRan = true;
    await b.run(this.ctxOf(b));
    // A run that returns once the abort began had its probe stopped: it did not finish.
    if (!this.guard.interrupted) this.finished.add(b.id);
  }

  private notRun(b: Block<K>, line: string): void {
    this.verdict(b, line);
    this.log.step('SKIP', `${b.id} not run: ${parseVerdictLine(line)!.why}`);
  }

  /** A need that failed stays down for the run. An answer after the interrupt is not kept: its probe was stopped. */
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
    if (r.ok) this.metOnce.add(need);
    const line = labLine(need, known === undefined || r.ok ? r : { ok: false, why: `${r.why} (rechecked before ${id})` });
    this.labs.push(line);
    this.log.note(line);
    return r;
  }

  private async asked(need: string, check: NeedCheck, phase: Exclude<NeedCall['phase'], 'end'>): Promise<NeedResult> {
    try {
      return await check(this.needCtx(need, phase));
    } catch (e) {
      const why = `its check threw: ${firstLineOf(messageOf(e))}`;
      if (!this.guard.interrupted) this.log.error(`LAB ${need}: ${why}`);
      return { ok: false, why };
    }
  }

  private async endNeeds(): Promise<void> {
    for (const need of this.metOnce) {
      const spec = this.specOf(need);
      if (this.guard.interrupted || spec.end === undefined) continue;
      await this.runEnd(need, spec.end, spec);
    }
  }

  /**
   * An end past its bound may still settle before the SUMMARY: takeLateEnds then takes its lines in place of the unread
   * one.
   */
  private async runEnd(need: string, end: NeedEnd, { endSecs = NEED_END_SECS, endUnread }: NeedEnding): Promise<void> {
    let open = true;
    let settled = false;
    const late: string[] = [];
    const say = (l: string): void => {
      this.keepProtected(l);
      if (!this.guard.interrupted) this.endsSaid.add(need);
    };
    const protectedLine = (l: string): void => {
      if (open) return say(l);
      // The step first: it refuses a line break before the line is kept.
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

  private takeLateEnds(): void {
    for (const l of this.lateEnds) {
      if (!l.settled() || l.lines.length === 0) continue;
      const at = this.protectedLines.findIndex((p) => p === l.unread);
      if (at < 0) this.protectedLines.push(...l.lines);
      else this.protectedLines.splice(at, 1, ...l.lines);
    }
  }

  private abortUnread(): string[] {
    return [...this.metOnce].flatMap((need) => {
      const { endUnread } = this.specOf(need);
      return this.endsSaid.has(need) || endUnread === undefined ? [] : [endUnread(ABORT_UNREAD)];
    });
  }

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

  private keepProtected(l: string): void {
    oneLine(l, 'a protected-key line');
    if (this.guard.interrupted) this.log.step('NOTE', `a protected-key line after the interrupt not kept: ${l}`);
    else this.protectedLines.push(l);
  }

  /**
   * Checked before it is kept: a line break would make every later SUMMARY throw, the abort's too. After an interrupt
   * it is only noted: the block's probe was stopped.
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
    const recording = (call: string): void => {
      if (b.noRecords === true) throw new Error(`${b.id} declared noRecords, yet called ${call}: a block that asks or records runs declares none`);
    };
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

  private async assess(b: Block<K>): Promise<{ complete: boolean; gap: string | undefined }> {
    const dir = this.dirs[b.id];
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
    // Nothing asked is complete only on its own complete()'s word, never by default.
    return { complete: own && gap === undefined && (runs.length > 0 || b.complete !== undefined), gap };
  }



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

  private abortBlock(b: Block<K>): AbortBlock {
    const dir = this.dirs[b.id];
    const files = { dir, fs: this.io.fs };
    const own = () => hasVerdictOf(this.lines.get(b.id)!, b.label);
    return {
      block: b.id,
      // A run cut short (started, not returned) stays INTERRUPTED, its gap the why.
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
        return hasVerdictOf(lines, b.label) ? lines : [...lines, judgedNothingLine(b.label)];
      },
      linesSoFar: () => this.lines.get(b.id)!,
    };
  }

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
    if (!own()) this.verdict(b, backstopLine(b.label, await this.askedRuns(b)));
  }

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

async function shown(check: PreconditionCheck, kit: PreconditionKit): Promise<Precondition> {
  try {
    const r = await check(kit);
    return r.ok ? r : { ok: false, why: firstLineOf(r.why) };
  } catch (e) {
    return { ok: false, why: `its check threw: ${firstLineOf(messageOf(e))}` };
  }
}
