import { writeSync } from 'node:fs';
import { monotonicNow } from '../../../src/util/clock.js';
import { isEexist, type BatchFs } from './io.js';
import { oneLine, stepLine, timeOf, type StepWord } from './words.js';

/** The runner writes its files itself, never through tee: a tee dies with the Ctrl-C and takes the output with it. */

export type Terminal = (text: string) => 'gone' | undefined;

const sleepMs = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The reader's end closed, no such fd, its tty hung up. */
const GONE = new Set(['EPIPE', 'EBADF', 'EIO']);

/**
 * Synchronous: process.stdout.write into a closed pipe reports EPIPE later, as an 'error' event that could end a
 * restore half-way. A full non-blocking pipe (EAGAIN) is retried until `deadlineMs` pass with no byte taken; a paused
 * tty (Ctrl-S) blocks inside writeSync, past any deadline.
 */
export function terminalOf(
  fd = 1,
  write: (fd: number, buf: Buffer) => number = writeSync,
  { waitMs = 2, deadlineMs = 1500, now = monotonicNow }: { waitMs?: number; deadlineMs?: number; now?: () => number } = {},
): Terminal {
  return (text) => {
    let buf = Buffer.from(text);
    let since = now();
    while (buf.length > 0) {
      let taken = 0;
      try {
        taken = write(fd, buf);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? '';
        if (GONE.has(code)) return 'gone';
        if (code !== 'EAGAIN') throw e;
      }
      if (taken > 0) {
        buf = buf.subarray(taken);
        since = now();
      } else if (now() - since >= deadlineMs) return 'gone';
      else sleepMs(waitMs);
    }
    return undefined;
  };
}

export const LIVE_GOLDEN_HEADER = '# Live golden:';

export const holdsGoldenHeader = (text: string): boolean => text.split('\n').some((l) => l.startsWith(LIVE_GOLDEN_HEADER));

/** Exit 1 is DONE only when the log holds the golden header: without it live.ts died before judging. */
export function stepWordOf(code: number, judged?: { judged: boolean; log: string }): 'OK' | 'DONE' | 'FAIL' {
  if (code === 0) return 'OK';
  if (code !== 1 || judged?.judged !== true) return 'FAIL';
  return holdsGoldenHeader(judged.log) ? 'DONE' : 'FAIL';
}

export interface StepLogOptions {
  name: string;
  runId: string;
  blocks: readonly string[];
  outFile: string;
  stepsFile: string;
  latestOut?: string;
  terminal: Terminal | ((text: string) => void);
  summaryFile?: string;
  clock?: () => Date;
}


export class StepLog {
  private readonly errorLines: string[] = [];
  private terminalUp = true;

  private constructor(
    private readonly fs: BatchFs,
    private readonly options: StepLogOptions,
  ) {}

  static open(fs: BatchFs, options: StepLogOptions): StepLog {
    const log = new StepLog(fs, options);
    const header = `${log.time()} ---- ${options.name} run ${options.runId}, blocks ${options.blocks.join(',')}`;
    try {
      fs.createExclusive(options.outFile, `${header}\n`);
    } catch (e) {
      if (isEexist(e)) throw new Error(`${options.outFile} already exists: a run's output is never overwritten`);
      throw e;
    }
    fs.append(options.stepsFile, `${header}\n`);
    const notLinked = options.latestOut === undefined ? undefined : fs.linkLatest(options.latestOut, options.outFile);
    if (notLinked !== undefined) log.note(stepLine('WARN', `${options.latestOut} not pointed at this run: ${notLinked}`));
    const also = options.latestOut !== undefined && notLinked === undefined ? ` (also ${options.latestOut})` : '';
    log.toTerminal(`${options.name} run ${options.runId}: blocks ${options.blocks.join(',')} — writing ${options.outFile}${also}; tail -f it; the SUMMARY follows here at the end.\n`);
    return log;
  }

  private time(): string {
    return timeOf((this.options.clock ?? (() => new Date()))());
  }

  private toTerminal(text: string): void {
    if (!this.terminalUp) return;
    let why: string | undefined;
    try {
      why = this.options.terminal(text) === 'gone' ? 'closed' : undefined;
    } catch (e) {
      why = (e as Error).message;
    }
    if (why === undefined) return;
    this.terminalUp = false;
    this.note(stepLine('NOTE', `the terminal is gone (${why}): this run writes only to ${this.options.outFile} and ${this.options.stepsFile} now`));
  }

  print(line: string): void {
    this.fs.append(this.options.outFile, `${oneLine(line)}\n`);
  }

  note(line: string): void {
    const timed = `${this.time()} ${oneLine(line)}`;
    if (line.startsWith('ERROR')) this.errorLines.push(timed);
    this.fs.append(this.options.outFile, `${timed}\n`);
    this.fs.append(this.options.stepsFile, `${timed}\n`);
  }

  step(word: StepWord, text: string): void {
    this.note(stepLine(word, text));
  }

  error(text: string): void {
    this.step('ERROR', text);
  }

  errors(): readonly string[] {
    return [...this.errorLines];
  }

  summary(lines: readonly string[]): void {
    const text = `${lines.join('\n')}\n`;
    this.fs.append(this.options.outFile, text);
    if (this.options.summaryFile !== undefined) this.fs.append(this.options.summaryFile, text);
    this.toTerminal(text);
  }
}
