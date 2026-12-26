import { captureOf, keyOf } from '../truth/side-run.js';
import type { GoldenCheck, GoldenResult } from './golden.js';
import { lineDiff, plural, REPIN_COMMAND, repinLines, repinsOf, type Pins, type Repin } from './ratchet.js';

export interface FamilyFile {
  family: string;
  known: Readonly<Record<string, unknown>>;
  counts: Readonly<Record<string, number>>;
}

export interface CheckChange {
  key: string;
  was?: GoldenCheck;
  now?: GoldenCheck;
}

export interface Tally {
  checks: number;
  mismatches: number;
  broken: number;
  skipped: number;
}

export interface GoldenDiff {
  tally: { was: Tally; now: Tally };
  changed: CheckChange[];
  unbased: string[];
  strike: { family: string; keys: string[] }[];
  counts: { family: string | undefined; recording: string; was: number | undefined; now: number }[];
  repin: Repin[];
}

const checkVerdictText = (c: GoldenCheck) => (c.skipped !== undefined ? `skipped (${c.skipped})` : c.mismatch === undefined ? 'ok' : `MISMATCH ${c.mismatch}`);

function byKey(results: readonly GoldenResult[]): Map<string, GoldenCheck> {
  const map = new Map<string, GoldenCheck>();
  for (const c of results.flatMap((r) => r.checks)) {
    let key = keyOf(c);
    for (let n = 2; map.has(key); n++) key = `${keyOf(c)} #${n}`;
    map.set(key, c);
  }
  return map;
}

const same = (a: GoldenCheck, b: GoldenCheck) =>
  checkVerdictText(a) === checkVerdictText(b) && a.reply === b.reply && JSON.stringify(a.calls) === JSON.stringify(b.calls) && JSON.stringify(a.faults ?? []) === JSON.stringify(b.faults ?? []);

const tallyOf = (results: readonly GoldenResult[]): Tally => {
  const checks = results.flatMap((r) => r.checks);
  return {
    checks: checks.length,
    mismatches: checks.filter((c) => c.mismatch !== undefined).length,
    broken: results.reduce((a, r) => a + r.broken.length, 0),
    skipped: checks.filter((c) => c.skipped !== undefined).length,
  };
};

/** `families` holds the known rows per file, `known` the same rows aggregated. */
export function goldenDiff(
  base: readonly GoldenResult[],
  now: readonly GoldenResult[],
  families: readonly FamilyFile[],
  known: Readonly<Record<string, unknown>>,
  pins: Pins,
): GoldenDiff {
  const ran = new Set(now.map((r) => r.recording));
  const based = new Set(base.map((r) => r.recording));
  const both = (r: GoldenResult) => ran.has(r.recording) && based.has(r.recording);
  const was = byKey(base.filter(both));
  const is = byKey(now.filter(both));
  const changed: CheckChange[] = [];
  for (const [key, c] of is) {
    const b = was.get(key);
    if (b === undefined || !same(b, c)) changed.push({ key, ...(b !== undefined && { was: b }), now: c });
  }
  for (const [key, b] of was) if (!is.has(key)) changed.push({ key, was: b });

  const red = new Set(now.flatMap((r) => r.checks).filter((c) => c.mismatch !== undefined || c.skipped !== undefined).map(keyOf));
  const strike = families
    .map((f) => ({ family: f.family, keys: Object.keys(f.known).filter((k) => ran.has(captureOf(k)) && !red.has(k)) }))
    .filter((f) => f.keys.length > 0);

  const counts: GoldenDiff['counts'] = now.flatMap((r) => {
    const file = families.find((f) => Object.hasOwn(f.counts, r.recording));
    const counted = file?.counts[r.recording];
    return counted === r.checks.length ? [] : [{ family: file?.family, recording: r.recording, was: counted, now: r.checks.length }];
  });
  const unbased = now.map((r) => r.recording).filter((r) => !based.has(r));
  const repin = repinsOf(now.flatMap((r) => r.checks), known, pins);
  return { tally: { was: tallyOf(base.filter(both)), now: tallyOf(now.filter(both)) }, changed, unbased, strike, counts, repin };
}

const fileOf = (family: string | undefined) => (family === undefined ? 'no family file counts it' : `tests/differential/golden/${family}.known.ts`);

const replyLines = (was: string, now: string): string[] => lineDiff(was.split('\n'), now.split('\n'));

function changeLines({ key, was, now }: CheckChange): string[] {
  if (was === undefined) return [`- NEW ${key}: ${checkVerdictText(now!)}`];
  if (now === undefined) return [`- GONE ${key}: was ${checkVerdictText(was)}`];
  const lines = [`- ${key}`];
  if (checkVerdictText(was) !== checkVerdictText(now)) lines.push(`  verdict: was ${checkVerdictText(was)}`, `           now ${checkVerdictText(now)}`);
  // A skipped row's reply is the harness's stub: its verdict says all.
  if (was.reply !== now.reply && was.skipped === undefined && now.skipped === undefined) lines.push('  reply:', ...replyLines(was.reply, now.reply));
  if (JSON.stringify(was.calls) !== JSON.stringify(now.calls)) lines.push(`  calls: was ${JSON.stringify(was.calls)}`, `         now ${JSON.stringify(now.calls)}`);
  if (JSON.stringify(was.faults ?? []) !== JSON.stringify(now.faults ?? [])) lines.push(`  faults: was ${JSON.stringify(was.faults ?? [])}`, `          now ${JSON.stringify(now.faults ?? [])}`);
  return lines;
}

export function diffReport(against: string, d: GoldenDiff): string {
  const { was: b, now: n } = d.tally;
  const lines = [
    `# Golden against ${against}: ${n.checks} checks (was ${b.checks}), ${n.mismatches} mismatches (was ${b.mismatches}), ${n.broken} broken targets (was ${b.broken}), ${n.skipped} skipped (was ${b.skipped})`,
    '',
    `## Changed: ${plural(d.changed.length, 'check')}`,
    ...d.changed.flatMap(changeLines),
    ...(d.unbased.length === 0 ? [] : ['', `## Not in the base, not compared: ${plural(d.unbased.length, 'capture')}`, ...d.unbased.map((r) => `  ${r}`)]),
    '',
    `## Strike from KNOWN: ${plural(d.strike.reduce((a, f) => a + f.keys.length, 0), 'row')}`,
    ...d.strike.flatMap((f) => [fileOf(f.family), ...f.keys.map((k) => `  ${k}`)]),
    '',
    `## COUNTS: ${plural(d.counts.length, 'capture')}`,
  ];
  for (const family of [...new Set(d.counts.map((c) => c.family))]) {
    lines.push(fileOf(family));
    for (const c of d.counts.filter((x) => x.family === family)) lines.push(`  ${c.recording}: ${c.now} (was ${c.was ?? 'none'})`);
  }
  lines.push('', `## Re-pin: ${plural(d.repin.length, 'row')}${d.repin.length === 0 ? '' : ` (${REPIN_COMMAND})`}`, ...d.repin.flatMap(repinLines).map((l) => `  ${l}`));
  lines.push('');
  return lines.join('\n');
}

export function baseOf(text: string, path: string): GoldenResult[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`golden --against: ${path} is no JSON (${(e as Error).message})`);
  }
  const results = (json as { results?: unknown } | null)?.results;
  const isResult = (r: unknown) =>
    typeof r === 'object' && r !== null && typeof (r as GoldenResult).recording === 'string' && Array.isArray((r as GoldenResult).checks) && Array.isArray((r as GoldenResult).broken);
  if (!Array.isArray(results) || !results.every(isResult)) throw new Error(`golden --against: ${path} is no golden --json output`);
  return results as GoldenResult[];
}
