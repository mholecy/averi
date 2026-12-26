import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { GoldenCheck, GoldenResult } from './golden.js';
import type { Known } from '../../tests/differential/golden/known.js';
import { captureOf, keyOf } from '../truth/side-run.js';

/** docs/adr/0020. A skipped row is neither a mismatch nor fixed: it is not compared, and its pin is kept. */

export type Pins = Readonly<Record<string, readonly string[]>>;

export const PINS_PATH = 'tests/differential/golden/pins.json';
export const PINS_FILE = fileURLToPath(new URL(`../../${PINS_PATH}`, import.meta.url));
export const REPIN_COMMAND = `golden.ts --pin ${PINS_PATH}`;

export const pinOf = (reply: string): string[] => reply.split('\n');

export interface Repin {
  key: string;
  pin?: readonly string[];
  now: string[];
}

export interface RatchetVerdict {
  standing: number;
  unknown: string[];
  drifted: string[];
  repin: Repin[];
  fixed: string[];
  faults: string[];
  broken: string[];
  stalePins: string[];
}

const red = (c: GoldenCheck) => c.mismatch !== undefined;
export const isKnownRed = (known: Readonly<Record<string, unknown>>) => (c: GoldenCheck) => red(c) && Object.hasOwn(known, keyOf(c));

export function repinsOf(checks: readonly GoldenCheck[], known: Readonly<Record<string, unknown>>, pins: Pins): Repin[] {
  return checks
    .filter(isKnownRed(known))
    .flatMap((c) => {
      const pin = Object.hasOwn(pins, keyOf(c)) ? pins[keyOf(c)] : undefined;
      const now = pinOf(c.reply);
      return pin !== undefined && JSON.stringify(pin) === JSON.stringify(now) ? [] : [{ key: keyOf(c), ...(pin !== undefined && { pin }), now }];
    });
}

/**
 * `replayed` holds a known row of a capture not replayed; without it such a row is fixed, its capture having left the
 * corpus.
 */
export function ratchet(results: readonly GoldenResult[], known: Readonly<Record<string, Known>>, pins: Pins, options: { scope?: 'replayed' } = {}): RatchetVerdict {
  const checks = results.flatMap((r) => r.checks);
  const standing = checks.filter(isKnownRed(known));
  const drifted = standing.flatMap((c) => {
    const k = known[keyOf(c)];
    return [
      ...(c.mismatch!.startsWith(`${k.cls}: `) ? [] : [`${keyOf(c)} — noted ${k.cls} — judged: ${c.mismatch}`]),
      ...(c.kind === k.kind ? [] : [`${keyOf(c)} — noted a ${k.kind} reply — got ${c.kind}: ${c.reply.split('\n')[0]}`]),
      ...(JSON.stringify(c.calls) === JSON.stringify(k.calls) ? [] : [`${keyOf(c)} — noted ${JSON.stringify(k.calls)} — sent ${JSON.stringify(c.calls)}`]),
    ];
  });
  const held = new Set(checks.filter((c) => red(c) || c.skipped !== undefined).map(keyOf));
  const ran = new Set(results.map((r) => r.recording));
  const fixed = Object.keys(known).filter((k) => !held.has(k) && (options.scope !== 'replayed' || ran.has(captureOf(k))));
  return {
    standing: standing.length,
    unknown: checks.filter((c) => red(c) && !Object.hasOwn(known, keyOf(c))).map((c) => `${keyOf(c)} — expected ${c.says} — ${c.mismatch}`),
    drifted,
    repin: repinsOf(checks, known, pins),
    fixed,
    faults: checks.flatMap((c) => (c.faults ?? []).map((f) => `${keyOf(c)}: ${f}`)),
    broken: results.flatMap((r) => r.broken.map((b) => `${r.recording} ${b}`)),
    stalePins: Object.keys(pins).filter((k) => !Object.hasOwn(known, k)),
  };
}

export const exitCode = (v: RatchetVerdict): 0 | 1 => (v.unknown.length + v.drifted.length + v.repin.length + v.faults.length + v.broken.length > 0 ? 1 : 0);

export function lineDiff(was: readonly string[], now: readonly string[]): string[] {
  return Array.from({ length: Math.max(was.length, now.length) }, (_, i) => i).flatMap((i) =>
    was[i] === now[i] ? [] : [...(was[i] === undefined ? [] : [`    - ${was[i]}`]), ...(now[i] === undefined ? [] : [`    + ${now[i]}`])],
  );
}

export const repinLines = (r: Repin): string[] => (r.pin === undefined ? [`- ${r.key}: no pin`] : [`- ${r.key}`, ...lineDiff(r.pin, r.now)]);

export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function ratchetLines(v: RatchetVerdict, options: { repin?: boolean } = {}): string[] {
  if (exitCode(v) === 0 && v.fixed.length === 0 && v.stalePins.length === 0) return [];
  const section = (title: string, lines: readonly string[]) => (lines.length === 0 ? [] : [`### ${title}`, ...lines]);
  return [
    `## Ratchet: exit ${exitCode(v)} — ${v.unknown.length} new, ${v.drifted.length} drifted, ${v.repin.length} to re-pin, ${v.faults.length} with a fault, ${v.broken.length} broken; ${v.fixed.length} to strike, ${plural(v.stalePins.length, 'stale pin')}`,
    ...section('New: not in KNOWN', v.unknown.map((l) => `- ${l}`)),
    ...section('Drifted from KNOWN: class, reply kind or calls', v.drifted.map((l) => `- ${l}`)),
    ...(options.repin === false ? [] : section(`Re-pin: the reply is not ${PINS_PATH}'s (${REPIN_COMMAND})`, v.repin.flatMap(repinLines))),
    ...section('Faults', v.faults.map((l) => `- ${l}`)),
    ...section('Broken', v.broken.map((l) => `- ${l}`)),
    ...section('Strike from KNOWN: fixed', v.fixed.map((l) => `- ${l}`)),
    ...section('Stale pins: no KNOWN row', v.stalePins.map((l) => `- ${l}`)),
    '',
  ];
}

/** The pin of a row skipped here, or of a capture not replayed, is kept: a sandbox run without OCR must not drop it. */
export function repinned(results: readonly GoldenResult[], known: Readonly<Record<string, unknown>>, old: Pins): Record<string, string[]> {
  const checks = results.flatMap((r) => r.checks);
  const now = new Map(checks.filter(isKnownRed(known)).map((c) => [keyOf(c), pinOf(c.reply)]));
  const skipped = new Set(checks.filter((c) => c.skipped !== undefined).map(keyOf));
  const ran = new Set(results.map((r) => r.recording));
  const out: Record<string, string[]> = {};
  for (const k of Object.keys(known).sort()) {
    const pin = now.get(k) ?? (Object.hasOwn(old, k) && (skipped.has(k) || !ran.has(captureOf(k))) ? [...old[k]] : undefined);
    if (pin !== undefined) out[k] = pin;
  }
  return out;
}

export async function readPins(file: string): Promise<Pins> {
  const text = await readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  });
  return text === undefined ? {} : (JSON.parse(text) as Pins);
}

export const writePins = (file: string, pins: Pins) => writeFile(file, `${JSON.stringify(pins, null, 2)}\n`);

/** Judged before anything is written, so a run that rewords a reply exits 1 even as it re-pins. */
export async function judgeThenPin(
  results: readonly GoldenResult[],
  known: Readonly<Record<string, Known>>,
  committed: Pins,
  pinFile?: string,
): Promise<{ verdict: RatchetVerdict; written?: Record<string, string[]> }> {
  const verdict = ratchet(results, known, committed, { scope: 'replayed' });
  if (pinFile === undefined) return { verdict };
  const written = repinned(results, known, await readPins(pinFile));
  await writePins(pinFile, written);
  return { verdict, written };
}
