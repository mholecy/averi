import { join } from 'node:path';
import { FAILURES_SUFFIX } from '../rejudge-failures.js';
import { NOT_STARTED, TIMED_OUT } from './bounded.js';
import { isEexist, nodeFs, type BatchFs } from './io.js';
import { DEFAULT_GROUPS, unreadLive, type LiveSelection, type LiveTable } from './live-table.js';
import { PLAIN_SEGMENT, plainSegment } from './run-dir.js';
import { holdsGoldenHeader, LIVE_GOLDEN_HEADER, stepWordOf } from './steps.js';
import { nameInLine, verdictLine } from './words.js';

/**
 * A run's `.cases` is written before anything of the run is done: one that never ran is then seen as asked and not
 * complete, never missing.
 */

export interface Asked {
  platform: LiveSelection['platform'];
  app: string;
  sources: readonly string[];
  cases: readonly string[];
  groups?: readonly string[];
  /** React Native's development build, on the API 37 lab emulator. */
  devBuild?: true;
}

export const runFiles = (dir: string, name: string) => ({
  cases: join(dir, `${name}.cases`),
  record: join(dir, `${name}.json`),
  log: join(dir, `${name}.log`),
  summary: join(dir, `${name}.rejudge.txt`),
  failures: join(dir, `${name}${FAILURES_SUFFIX}`),
});

const CASES_EXT = '.cases';

const LIVE_SHAPE = 'is not what a live run is asked (platform ios or android, app, sources: one at least, cases: ids)';

export function writeCases(fs: BatchFs, dir: string, name: string, asked: Asked): string {
  plainSegment('run name', name);
  if (askedOf(asked) === undefined) throw new Error(`${name}${CASES_EXT}: ${JSON.stringify(asked)} ${LIVE_SHAPE}`);
  const path = runFiles(dir, name).cases;
  try {
    fs.createExclusive(path, `${JSON.stringify(asked)}\n`);
  } catch (e) {
    if (isEexist(e)) throw new Error(`${path} already exists: what a run was asked is never overwritten`);
    throw e;
  }
  return path;
}

export const runsIn = (fs: BatchFs, dir: string): string[] => fs.list(dir).filter((n) => n.endsWith(CASES_EXT)).map((n) => n.slice(0, -CASES_EXT.length));

export function stepOutcome(code: number, log: string): { word: 'OK' | 'DONE' | 'FAIL'; why: string } {
  const word = stepWordOf(code, { judged: true, log });
  if (word === 'DONE') return { word, why: 'exit 1: a MISMATCH or a known case off, judged by the analyzer' };
  if (code === 1) return { word, why: `exit 1 with no \`${LIVE_GOLDEN_HEADER}\` line in its log: live.ts did not finish` };
  if (code === TIMED_OUT) return { word, why: `timed out (exit ${TIMED_OUT}: past its bound)` };
  if (code === NOT_STARTED) return { word, why: `not started (exit ${NOT_STARTED})` };
  return { word, why: `exit ${code}` };
}

export type Selector = (asked: Asked, source: string) => Promise<readonly string[]>;

export const selectorOf =
  (table: LiveTable): Selector =>
  async (asked, source) =>
    (await (await table()).selectCases({ platform: asked.platform, app: asked.app, groups: asked.groups ?? DEFAULT_GROUPS, ...(asked.cases.length > 0 && { only: asked.cases }) }))
      .filter((c) => c.sources === undefined || c.sources.includes(source))
      .map((c) => c.id);

export type Completeness = { ok: true; asked: Asked } | { ok: false; why: string };

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function askedOf(v: unknown): Asked | undefined {
  const a = (v ?? {}) as Record<string, unknown>;
  const shaped = (a.platform === 'ios' || a.platform === 'android') && typeof a.app === 'string' && isStrings(a.sources) && a.sources.length > 0 && isStrings(a.cases) && (a.groups === undefined || isStrings(a.groups)) && (a.devBuild === undefined || a.devBuild === true);
  return shaped ? (a as unknown as Asked) : undefined;
}

/** `- <outcome>[ (<cls>)] <id> <cell>: …`, as live-cases.ts#summarize prints it. */
const CASE_LINE = /^- (?:ok|LOUD|MISMATCH|SKIP)(?: \([^)]+\))? (\S+) \S+: /;

function idsBySource(summary: string): Map<string, Set<string>> {
  const by = new Map<string, Set<string>>();
  let ids: Set<string> | undefined;
  for (const line of summary.split('\n')) {
    const source = /^## (\S+)/.exec(line)?.[1];
    if (source !== undefined) by.set(source, (ids = by.get(source) ?? new Set()));
    else {
      const m = CASE_LINE.exec(line);
      if (m !== null) ids?.add(m[1]);
    }
  }
  return by;
}

function readOr(fs: BatchFs, path: string, file: string, missing: string): { text: string } | { gap: string } {
  const text = fs.read(path);
  if (text !== undefined) return { text };
  return { gap: fs.exists(path) ? `${file} is unreadable` : missing };
}

const listed = (ids: readonly string[]): string => ids.map(nameInLine).join(', ');

async function selectionGaps(asked: Asked, select: Selector, summary: string | undefined): Promise<string[]> {
  const gaps: string[] = [];
  const picked = new Map<string, readonly string[]>();
  for (const source of asked.sources) picked.set(source, await select(asked, source));
  const any = new Set([...picked.values()].flat());
  const sources = asked.sources.map(nameInLine).join(' or ');
  for (const id of new Set(asked.cases)) if (!any.has(id)) gaps.push(`${nameInLine(id)}: no case main runs on ${asked.platform} under ${sources}`);
  if (any.size === 0) gaps.push(`main picks no case for what was asked (${asked.platform}, ${nameInLine(asked.app)} app, under ${sources}): the run proves nothing`);
  if (summary === undefined) return gaps;
  const shown = idsBySource(summary);
  for (const [source, ids] of picked) {
    const have = shown.get(source) ?? new Set<string>();
    const missing = ids.filter((id) => !have.has(id));
    if (missing.length > 0) gaps.push(`${nameInLine(source)}: ${listed(missing)} missing from the summary`);
  }
  return gaps;
}

/** Every gap is said at once, so that one rerun fixes it. */
export async function completeness({ fs = nodeFs, dir, name, select }: { fs?: BatchFs; dir: string; name: string; select: Selector }): Promise<Completeness> {
  if (!PLAIN_SEGMENT.test(name)) return { ok: false, why: `${nameInLine(`${name}${CASES_EXT}`)}: its name is no plain path segment (a letter or digit, then letters, digits, _ and -), not read as a run` };
  const f = runFiles(dir, name);
  const ran = [f.record, f.log, f.summary].some((p) => fs.exists(p));
  if (!ran) return { ok: false, why: fs.exists(f.cases) ? 'asked but never ran (no record, log or summary beside its .cases)' : 'never ran (no .cases, record, log or summary)' };
  const gaps: string[] = [];
  let asked: Asked | undefined;
  const cases = readOr(fs, f.cases, `${name}.cases`, `no ${name}.cases: what it was asked is unknown`);
  if ('gap' in cases) gaps.push(cases.gap);
  else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(cases.text);
    } catch {
      gaps.push(`${name}.cases is no JSON`);
    }
    if (parsed !== undefined) {
      asked = askedOf(parsed);
      if (asked === undefined) gaps.push(`${name}.cases ${LIVE_SHAPE}`);
    }
  }
  const record = readOr(fs, f.record, `its record (${name}.json)`, `no record (${name}.json)`);
  if ('gap' in record) gaps.push(record.gap);
  else {
    try {
      JSON.parse(record.text);
    } catch {
      gaps.push(`its record (${name}.json) is no JSON`);
    }
  }
  const log = readOr(fs, f.log, `${name}.log`, `no live run log (${name}.log)`);
  if ('gap' in log) gaps.push(log.gap);
  else if (!holdsGoldenHeader(log.text)) gaps.push(`${name}.log has no \`${LIVE_GOLDEN_HEADER}\` line (live.ts did not finish)`);
  const summary = readOr(fs, f.summary, `${name}.rejudge.txt`, `no rejudge summary (${name}.rejudge.txt)`);
  if ('gap' in summary) gaps.push(summary.gap);
  else if (!holdsGoldenHeader(summary.text)) gaps.push(`${name}.rejudge.txt has no \`${LIVE_GOLDEN_HEADER}\` line (the rejudge did not finish)`);
  if (asked !== undefined) {
    try {
      gaps.push(...(await selectionGaps(asked, select, 'text' in summary ? summary.text : undefined)));
    } catch (e) {
      gaps.push(unreadLive(e));
    }
  }
  return gaps.length === 0 && asked !== undefined ? { ok: true, asked } : { ok: false, why: gaps.join('; ') };
}

export function incompleteLine(
  label: string,
  runs: readonly { name: string; result: { ok: true; asked?: Asked } | { ok: false; why: string } }[],
  none = 'not run: no .cases in its folder (nothing was asked)',
): string | undefined {
  if (runs.length === 0) return verdictLine(label, 'INCONCLUSIVE', none);
  const bad = runs.flatMap((r) => (r.result.ok ? [] : [`${nameInLine(r.name)} — ${r.result.why}`]));
  return bad.length === 0 ? undefined : verdictLine(label, 'INCONCLUSIVE', `${bad.length} of ${runs.length} run(s) incomplete: ${bad.join(' | ')}`);
}
