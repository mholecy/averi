import { monotonicNow } from '../../../src/util/clock.js';
import { Calls, MAX_SECS, undeliveredText, type Run, type Undelivered } from './bounded.js';
import type { BatchFs } from './io.js';
import type { ProcessSeam } from './proc.js';
import { stateOf, writeRestore } from './run-dir.js';
import type { StepLog } from './steps.js';
import { EXIT, firstLineOf, messageOf, stepLine, summaryLines, timeOf, twoDigits, verdictLine, type BlockReport } from './words.js';

/**
 * Whatever stops a run inside a dirty window puts it back first; never on the `exit` event, which is synchronous. The
 * body goes on meanwhile, so close() and finish() are only noted once the abort began. Every restore must be safe to
 * run twice: the abort may stop a block's own part-way and run the window's again.
 */

export type Putback = { ok: true; how: string; verdict?: 'WARN' } | { ok: false; why: string; hand?: readonly string[]; verdict?: 'FAIL' | 'ERROR' };

export interface WindowSpec {
  restore(run: Run): Promise<Putback>;
  hand: readonly string[];
  secs?: number;
  block?: string;
  cleanup?: string;
  /** The window is put back only if this reads clean after the restore. */
  stateFile?: string;
}

export interface AbortBlock {
  block: string;
  /** A string says why not. */
  complete(): boolean | string | Promise<boolean | string>;
  judge(run: Run): Promise<readonly string[]>;
  linesSoFar(): readonly string[];
}

export interface AbortGuardOptions {
  name: string;
  runId: string;
  fs: BatchFs;
  log: StepLog;
  seam: ProcessSeam;
  restoreFile: string;
  head(): AbortHead;
  blocks: readonly AbortBlock[];
  clock?: () => Date;
  graceMs?: number;
  installSecs?: number;
  judgeBudgetSecs?: number;
  lastly?: (run: Run) => Promise<void>;
  lastlySecs?: number;
}

export interface AbortHead {
  checkout: string;
  labs: readonly string[];
  protectedLines: readonly string[];
  errors?: readonly string[];
}

export const RESTORE_SECS = 300;
export const JUDGE_BUDGET_SECS = 120;
export const LASTLY_SECS = 60;


export async function within<T>(secs: number, p: Promise<T>): Promise<{ late: false; value: T } | { late: true }> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<{ late: true }>((resolve) => (timer = setTimeout(() => resolve({ late: true }), secs * 1000)));
  try {
    return await Promise.race([p.then((value) => ({ late: false as const, value })), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** An unreadable file is left as it is: it is evidence, and run-dir.ts#stateOf never reads it as clean. */
export function markDirty(fs: BatchFs, file: string): 'marked' | 'missing' | 'unreadable' {
  if (!fs.exists(file)) return 'missing';
  let state: unknown;
  try {
    state = JSON.parse(fs.read(file) ?? '');
  } catch {
    // no JSON: no object, so unreadable
  }
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return 'unreadable';
  fs.replace(file, JSON.stringify({ ...state, dirty: true }));
  return 'marked';
}

const dateOf = (d: Date) => `${d.getFullYear()}-${twoDigits(d.getMonth() + 1)}-${twoDigits(d.getDate())}`;

interface PutBack {
  p: Putback;
  late?: true;
  /** A kill of what its restore started was not delivered: it may still be running. */
  running?: true;
}

function whoseState(names: readonly string[]): string {
  if (names.length === 0) return "the device's state";
  return names.length === 1 ? `${names[0]}'s state` : `the state of ${names.join(', ')}`;
}

export class AbortGuard {
  private readonly calls: Calls;
  private readonly windows = new Map<string, WindowSpec>();
  private readonly restoreLines: string[] = [];
  private undeliveredWritten = 0;
  private aborting: Promise<void> | undefined;
  private installed = false;

  constructor(private readonly options: AbortGuardOptions) {
    this.calls = new Calls(options.seam, {
      graceMs: options.graceMs,
      installSecs: options.installSecs,
      onUndelivered: (u) => this.say('ERROR', `a kill not delivered: ${undeliveredText(u)} — group ${u.pid} may still be running`),
    });
  }

  get interrupted(): boolean {
    return this.aborting !== undefined;
  }

  get bounded(): Run {
    return this.calls.bounded;
  }

  open(name: string, spec: WindowSpec): void {
    if (!this.installed) throw new Error(`${name}: the abort is not installed yet — open windows inside run()`);
    if (this.aborting !== undefined) throw new Error(`${name}: no window opens while the run is being stopped`);
    if (this.windows.has(name)) throw new Error(`${name} is open already`);
    if (spec.hand.length === 0) throw new Error(`${name}: a window needs its hand lines, for a RESTORE when it is not put back`);
    if (spec.secs !== undefined && !(spec.secs > 0 && spec.secs <= MAX_SECS)) throw new Error(`${name}: a restore bound of ${spec.secs} s: more than 0 and at most ${MAX_SECS} s is needed`);
    const wanted = this.options.blocks.map((b) => b.block);
    if (spec.cleanup !== undefined && !wanted.some((b) => b === spec.block)) {
      throw new Error(`${name}: a cleanup line needs a wanted block (${spec.block ?? 'none given'}; wanted: ${wanted.join(', ')})`);
    }
    if (spec.stateFile !== undefined) markDirty(this.options.fs, spec.stateFile);
    this.windows.set(name, spec);
  }

  close(name: string): void {
    if (this.aborting !== undefined) return this.say('NOTE', `close(${name}) ignored: the abort is putting the windows back`);
    if (!this.windows.delete(name)) throw new Error(`${name} is not open`);
  }

  /** Returns only when the body finished and no abort began; else it rejects once the abort is done. */
  async run<T>(body: () => Promise<T>): Promise<T> {
    this.install();
    let result: T;
    try {
      result = await body();
    } catch (e) {
      await this.abort(`by an error: ${messageOf(e)}`);
    }
    if (this.aborting !== undefined) {
      await this.aborting;
      throw new Error(`${this.options.name} run ${this.options.runId} was interrupted`);
    }
    return result!;
  }

  async finish(): Promise<string[]> {
    if (this.aborting !== undefined) {
      this.say('NOTE', 'finish() ignored: the abort is putting the windows back');
      return [...this.restoreLines];
    }
    const names = [...this.windows.keys()];
    const hand = [...this.undeliveredHand(names), ...[...this.windows.values()].flatMap((w) => w.hand)];
    this.windows.clear();
    const written = this.writeRestore('ended', hand);
    await this.calls.stopKept();
    await this.lastSteps();
    const late = this.writeRestore('ended', this.undeliveredHand(names));
    if (written.length + late.length > 0) this.options.log.error(`state not provably put back — the hand commands are in ${this.options.restoreFile}`);
    return [...this.restoreLines];
  }

  /** Works while the abort runs too: a hand line is never dropped. */
  leave(block: string, hand: readonly string[]): string[] {
    const written = this.writeRestore(`left by ${block}`, hand);
    if (written.length > 0) this.say('ERROR', `${block}: state not provably put back — the hand commands are in ${this.options.restoreFile}`);
    return written;
  }

  async stopKept(owner?: string): Promise<void> {
    await this.calls.stopKept(owner);
  }

  private install(): void {
    if (this.installed) return;
    this.installed = true;
    this.options.seam.install({
      signal: (name) => {
        if (this.aborting !== undefined) this.say('NOTE', `${name} ignored: the abort is putting state back`);
        else void this.abort(`by ${name}`);
      },
      fatal: (e) => {
        if (this.aborting !== undefined) this.say('ERROR', `an uncaught error while aborting: ${messageOf(e)}`);
        else void this.abort(`by an uncaught error: ${messageOf(e)}`);
      },
    });
  }

  private say(word: 'OK' | 'WARN' | 'NOTE' | 'ERROR', text: string): void {
    try {
      this.options.log.step(word, text);
    } catch {
      // The log cannot be written: the restores matter more than the line.
    }
  }

  private undeliveredHand(names: readonly string[]): string[] {
    const fresh = this.calls.unproven().slice(this.undeliveredWritten);
    this.undeliveredWritten += fresh.length;
    const byGroup = new Map<number, Undelivered>();
    for (const u of fresh) byGroup.set(u.pid, u);
    return [...byGroup.values()].map((u) => `group ${u.pid} may still be running: kill -9 -${u.pid}, then check ${u.owner ?? whoseState(names)}`);
  }

  /** Only `ended` throws when the file cannot be written. */
  private writeRestore(how: 'ended' | 'interrupted' | `left by ${string}`, hand: readonly string[]): string[] {
    const { name, runId, restoreFile, fs } = this.options;
    const now = this.now();
    const header = `${name} run ${runId} ${how} at ${dateOf(now)} ${timeOf(now)}`;
    try {
      const written = writeRestore(fs, restoreFile, { header, hand });
      this.restoreLines.push(...written);
      return written;
    } catch (e) {
      if (how === 'ended') throw e;
      const lines = [`${header}; state to put back by hand:`, ...hand];
      this.options.seam.stderr(`${name}: ${restoreFile} could not be written (${messageOf(e)}):\n${lines.join('\n')}\n`);
      this.restoreLines.push(...lines);
      return lines;
    }
  }

  private now(): Date {
    return (this.options.clock ?? (() => new Date()))();
  }

  private abort(why: string): Promise<void> {
    this.aborting ??= this.abortOnce(why);
    return this.aborting;
  }

  private async abortOnce(why: string): Promise<void> {
    // Before any await: the windows open now are the ones to put back, whatever the body does from here.
    const windows = [...this.windows];
    const at = this.now();
    const { log, seam } = this.options;
    try {
      this.say('ERROR', `${this.options.name} interrupted (run ${this.options.runId}) ${why}`);
      const cut = new Set(windows.map(([, w]) => w.block));
      // Its own try: the windows are put back even when the probes could not be stopped.
      try {
        const { stopped } = await this.calls.stopAll();
        if (stopped > 0) this.say('NOTE', `${stopped} running call(s) stopped, each its whole process group`);
      } catch (e) {
        this.say('ERROR', `the running calls could not be stopped: ${messageOf(e)}`);
      }
      const { hand, cleanups, late } = await this.putBackAll(windows);
      const names = windows.map(([name]) => name);
      // The groups that may still be running first: they are killed by hand before anything is put back by hand.
      if (this.writeRestore('interrupted', [...this.undeliveredHand(names), ...hand]).length > 0) this.say('ERROR', `state not provably put back — ${this.options.restoreFile}`);
      const blocks = await this.reports(cut, cleanups, late);
      // The kept groups last: a restore or a judge may have needed them.
      await this.calls.stopKept();
      await this.lastSteps();
      this.writeRestore('interrupted', this.undeliveredHand(names));
      const { errors = log.errors(), ...head } = this.headOf();
      log.summary(summaryLines({ ...head, name: this.options.name, runId: this.options.runId, blocks, restore: { file: this.options.restoreFile, written: this.restoreLines }, errors, interrupted: { at: timeOf(at) } }));
    } catch (e) {
      seam.stderr(`${this.options.name}: the abort failed: ${messageOf(e)}\n`);
    } finally {
      seam.exit(EXIT.interrupted);
    }
  }

  private async putBackAll(windows: readonly [string, WindowSpec][]): Promise<{ hand: string[]; cleanups: Map<string | undefined, string[]>; late: boolean }> {
    const hand: string[] = [];
    const cleanups = new Map<string | undefined, string[]>();
    let late = false;
    for (const [name, spec] of [...windows].reverse()) {
      let b: PutBack;
      try {
        b = await this.putBack(name, spec);
      } catch (e) {
        b = { p: { ok: false, why: `its put-back failed: ${messageOf(e)}` } };
      }
      const { p } = b;
      late ||= b.late === true;
      if (p.ok) this.say(p.verdict ?? 'OK', `${name} put back (verified by the abort): ${p.how}`);
      else {
        const own = p.hand !== undefined && p.hand.length > 0 ? p.hand : spec.hand;
        hand.push(...(b.late === true && b.running !== true ? [`${name}: its restore was stopped at its bound (${spec.secs ?? RESTORE_SECS} s), part-way — check the state it left before the hand commands below`] : []), ...own);
        this.say('ERROR', `${name} not provably put back: ${p.why}`);
      }
      if (spec.cleanup !== undefined) {
        const line = p.ok ? verdictLine(spec.cleanup, p.verdict ?? 'OK', `${p.how} (verified by the abort)`) : verdictLine(spec.cleanup, p.verdict ?? 'ERROR', `${p.why} (the abort)`);
        cleanups.set(spec.block, [...(cleanups.get(spec.block) ?? []), line]);
      }
    }
    return { hand, cleanups, late };
  }

  private async putBack(name: string, spec: WindowSpec): Promise<PutBack> {
    const secs = spec.secs ?? RESTORE_SECS;
    const scope = this.calls.scope(`${name}'s state`);
    let r: Awaited<ReturnType<typeof within<Putback>>>;
    try {
      r = await within(secs, spec.restore(scope.run));
    } catch (e) {
      return { p: { ok: false, why: `its restore threw: ${messageOf(e)}` } };
    }
    if (r.late) {
      if ((await scope.stop()).notSent.length > 0) return { p: { ok: false, why: `its restore passed its bound (${secs} s) and may still be running` }, late: true, running: true };
      return { p: { ok: false, why: `its restore passed its bound (${secs} s) and was stopped there` }, late: true };
    }
    const file = spec.stateFile;
    if (r.value.ok && file !== undefined && this.options.fs.exists(file)) {
      const state = stateOf(this.options.fs, file);
      if (state !== 'clean') return { p: { ok: false, why: `its restore said done, but ${file} is ${state}` } };
    }
    return { p: r.value };
  }

  private async reports(cut: ReadonlySet<string | undefined>, cleanups: ReadonlyMap<string | undefined, readonly string[]>, lateRestore: boolean): Promise<BlockReport[]> {
    const budget = this.options.judgeBudgetSecs ?? JUDGE_BUDGET_SECS;
    const until = monotonicNow() + budget * 1000;
    const spent = `the abort's judging budget of ${budget} s was spent`;
    const skip = lateRestore ? 'a restore passed its bound, so the abort judges nothing more' : undefined;
    const reports: BlockReport[] = [];
    for (const b of this.options.blocks) {
      let report: BlockReport;
      const left = (until - monotonicNow()) / 1000;
      const c = cut.has(b.block) ? {} : left <= 0 ? { why: spent } : await this.completeOf(b, left);
      if (c !== true) report = { block: b.block, lines: b.linesSoFar(), interrupted: true, why: c.why };
      else {
        const judged = skip === undefined ? await this.judged(b, (until - monotonicNow()) / 1000) : { why: skip };
        if (judged === 'late') report = { block: b.block, lines: b.linesSoFar(), interrupted: true, why: spent };
        else report = 'lines' in judged ? { block: b.block, lines: judged.lines } : { block: b.block, lines: b.linesSoFar(), interrupted: true, why: judged.why };
      }
      reports.push(report);
      const cleanup = cleanups.get(b.block);
      if (cleanup !== undefined) reports.push({ block: b.block, lines: cleanup });
    }
    return reports;
  }

  private async completeOf(b: AbortBlock, left: number): Promise<true | { why?: string }> {
    let r: Awaited<ReturnType<typeof within<boolean | string>>>;
    try {
      r = await within(left, Promise.resolve().then(() => b.complete()));
    } catch (e) {
      return { why: `completeness not read: ${firstLineOf(messageOf(e))}` };
    }
    if (r.late) return { why: 'completeness not read in time' };
    if (r.value === true) return true;
    return typeof r.value === 'string' ? { why: r.value } : {};
  }

  private async judged(b: AbortBlock, secs: number): Promise<{ lines: readonly string[] } | { why: string } | 'late'> {
    const scope = this.calls.scope(`the judge of ${b.block} (device-free)`);
    try {
      const r = await within(secs, b.judge(scope.run));
      if (!r.late) return { lines: r.value };
      await scope.stop();
      return 'late';
    } catch (e) {
      this.say('ERROR', `${b.block} not judged by the abort: ${messageOf(e)}`);
      return { why: `its judge failed: ${messageOf(e)}` };
    }
  }

  private async lastSteps(): Promise<void> {
    const { lastly } = this.options;
    if (lastly === undefined) return;
    const secs = this.options.lastlySecs ?? LASTLY_SECS;
    const scope = this.calls.scope("what the run's last steps end");
    try {
      const r = await within(secs, lastly(scope.run));
      if (!r.late) return;
      await scope.stop();
      this.say('ERROR', `the run's last steps passed their bound (${secs} s): stopped there`);
    } catch (e) {
      this.say('ERROR', `the run's last steps failed: ${firstLineOf(messageOf(e))}`);
    }
  }

  private headOf(): AbortHead {
    try {
      return this.options.head();
    } catch (e) {
      return { checkout: stepLine('ERROR', `the checkout line is not known (${messageOf(e)})`), labs: [], protectedLines: [] };
    }
  }
}
