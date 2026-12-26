import { join } from 'node:path';
import { isEexist, type BatchFs } from './io.js';
import { plainSegment } from './run-dir.js';

export interface RunsRecord {
  kind: 'runs';
  runs: number;
}
export type BlockRecord = RunsRecord;

export function recordOf(v: unknown): BlockRecord | undefined {
  const r = (v ?? {}) as Record<string, unknown>;
  return r.kind === 'runs' && Number.isSafeInteger(r.runs) && (r.runs as number) >= 0 ? { kind: 'runs', runs: r.runs as number } : undefined;
}

const ASKED = '.asked.json';

export const recordFiles = (dir: string, name: string) => ({ asked: join(dir, `${name}${ASKED}`), done: join(dir, `${name}.done.json`) });

const NO_RECORD = 'is no record of runs (kind "runs", runs: a whole number)';

function parsedRecord(text: string): BlockRecord | undefined {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    // no JSON: no record
  }
  return recordOf(v);
}

export function recordGap(name: string, askedText: string | undefined, doneText: string | undefined): string | undefined {
  if (askedText === undefined) return `${name}.asked.json is unreadable: what it was asked is unknown`;
  const asked = parsedRecord(askedText);
  if (asked === undefined) return `${name}.asked.json ${NO_RECORD}`;
  if (doneText === undefined) return `asked ${asked.runs} run(s), nothing recorded (no ${name}.done.json)`;
  const done = parsedRecord(doneText);
  if (done === undefined) return `${name}.done.json ${NO_RECORD}`;
  return done.runs === asked.runs ? undefined : `asked ${asked.runs} run(s), recorded ${done.runs}`;
}

export const recordsIn = (fs: BatchFs, dir: string): string[] =>
  fs
    .list(dir)
    .filter((n) => n.endsWith(ASKED))
    .map((n) => n.slice(0, -ASKED.length));

export function recordGapIn(fs: BatchFs, dir: string, name: string): string | undefined {
  const f = recordFiles(dir, name);
  return recordGap(name, fs.read(f.asked), fs.read(f.done));
}

function recordText(name: string, record: BlockRecord): string {
  plainSegment('run name', name);
  if (recordOf(record) === undefined) throw new Error(`${name}: ${JSON.stringify(record)} is no record of runs`);
  return `${JSON.stringify(record)}\n`;
}

function writeOnce(fs: BatchFs, path: string, text: string, what: string): void {
  try {
    fs.createExclusive(path, text);
  } catch (e) {
    if (isEexist(e)) throw new Error(`${path} already exists: what a run ${what} is never overwritten`);
    throw e;
  }
}

export function writeAsked(fs: BatchFs, dir: string, name: string, record: BlockRecord): void {
  writeOnce(fs, recordFiles(dir, name).asked, recordText(name, record), 'was asked');
}

export function writeDone(fs: BatchFs, dir: string, name: string, record: BlockRecord): void {
  const f = recordFiles(dir, name);
  const text = recordText(name, record);
  if (!fs.exists(f.asked)) throw new Error(`${name}: recorded before it was asked (asks first)`);
  writeOnce(fs, f.done, text, 'recorded');
}
