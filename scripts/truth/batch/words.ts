import type { CallResult } from './bounded.js';

export const STEP_WORDS = ['OK', 'DONE', 'FAIL', 'WARN', 'NOTE', 'SKIP', 'ERROR'] as const;
export type StepWord = (typeof STEP_WORDS)[number];

export const VERDICTS = ['PASS', 'FAIL', 'INCONCLUSIVE', 'REPRODUCED', 'OBSERVED', 'SKIP', 'INTERRUPTED', 'OK', 'WARN', 'ERROR'] as const;
export type Verdict = (typeof VERDICTS)[number];

/** The SUMMARY's end marker starts with it too. */
export const SUMMARY_MARKER = '======== SUMMARY';

/** `failed`: a FAIL or a RESTORE. `nothingDone`: refused to start, or no wanted block ran. */
export const EXIT = { ok: 0, failed: 1, nothingDone: 2, interrupted: 130 } as const;

const LINE_BREAK = /[\n\r]/;

export function oneLine(line: string, what = 'a line'): string {
  if (LINE_BREAK.test(line)) throw new Error(`${what} holds a line break: ${JSON.stringify(line)}`);
  return line;
}

export const stepLine = (word: StepWord, text: string): string => `${word.padEnd(4)} ${text}`;

export const NOTHING_DONE = ' — nothing was done';

export const refusedLine = (text: string): string => `${stepLine('ERROR', text)}${NOTHING_DONE}`;

export const twoDigits = (n: number): string => String(n).padStart(2, '0');

export const timeOf = (d: Date): string => `${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}:${twoDigits(d.getSeconds())}`;

/** JSON-quoted when it holds a line break or is empty: a line naming it never breaks, and never names nothing. */
export const nameInLine = (name: string): string => (name === '' || LINE_BREAK.test(name) ? JSON.stringify(name) : name);

export const firstLineOf = (text: string): string => text.split(LINE_BREAK, 1)[0].trim();

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const failedCall = (r: CallResult): boolean => r.code !== 0 || r.timedOut;

export const exitText = (r: CallResult): string => {
  const said = firstLineOf(r.err + r.out);
  return `${r.timedOut ? `past its bound (exit ${r.code})` : `exit ${r.code}`}${said === '' ? '' : ` ${said}`}`;
};

export function verdictLine(label: string, verdict: Verdict, why?: string): string {
  if (label === '') throw new Error('a verdict label "" is empty');
  if (/[:\n\r]/.test(label)) throw new Error(`a verdict label ${JSON.stringify(label)} holds a colon or a line break`);
  if (!(VERDICTS as readonly string[]).includes(verdict)) throw new Error(`${JSON.stringify(verdict)} is not a verdict word (${VERDICTS.join(', ')})`);
  const tail = why === undefined ? '' : ` — ${oneLine(why, `the reason of ${JSON.stringify(label)}`)}`;
  return `${label}: ${verdict}${tail}`;
}

const VERDICT_LINE = new RegExp(`^([^:\\n]+): (${VERDICTS.join('|')})(?: — (.*))?$`);

export function parseVerdictLine(line: string): { label: string; verdict: Verdict; why: string | undefined } | undefined {
  const m = VERDICT_LINE.exec(line);
  return m === null ? undefined : { label: m[1], verdict: m[2] as Verdict, why: m[3] };
}

/** Looser than parseVerdictLine on purpose: FAIL right after the first colon fails the run, whatever follows it. */
export const failsIn = (line: string): boolean => /^(?:[^:]+: )?FAIL(?: |$)/.test(line);

export interface BlockReport {
  block: string;
  lines: readonly string[];
  interrupted?: boolean;
  why?: string;
}

export interface Summary {
  name: string;
  runId: string;
  checkout: string;
  labs: readonly string[];
  blocks: readonly BlockReport[];
  protectedLines: readonly string[];
  restore: { file: string; written: readonly string[] };
  errors: readonly string[];
  interrupted?: { at: string };
  noneRan?: boolean;
}

export const interruptedBlock = (block: string, linesSoFar: readonly string[], why?: string): string[] => [
  ...linesSoFar.map((l) => `(before the interrupt) ${l}`),
  verdictLine(block, 'INTERRUPTED', why === undefined ? `its records are not complete, not judged (rerun ONLY=${block})` : `not judged (${why}; rerun ONLY=${block})`),
];

export const NONE_RAN_LINE = "NOTE no wanted block ran (each one's why above)";

function bodyOf(s: Summary): string[] {
  return [
    s.checkout,
    ...(s.interrupted === undefined ? [] : [`INTERRUPTED: ${s.name} run ${s.runId} was interrupted at ${s.interrupted.at}`]),
    ...s.labs,
    ...s.blocks.flatMap((b) => (b.interrupted === true ? interruptedBlock(b.block, b.lines, b.why) : b.lines)),
    ...(s.noneRan === true ? [NONE_RAN_LINE] : []),
    ...s.protectedLines,
    ...(s.restore.written.length === 0 ? ['RESTORE: none — everything dirty was put back and verified'] : [`RESTORE: state not provably put back — ${s.restore.file}:`, ...s.restore.written]),
    ...s.errors,
  ].map((l) => oneLine(l, 'a SUMMARY line'));
}

export function summaryLines(s: Summary): string[] {
  const end = `${SUMMARY_MARKER} end (run ${s.runId}${s.interrupted === undefined ? '' : ', INTERRUPTED'})`;
  return [SUMMARY_MARKER, ...new Set(bodyOf(s)), end];
}

/**
 * An ERROR line, an INCONCLUSIVE or a SKIP alone exits 0 when a block ran: standing.ts#standingExitOf is the stricter
 * rule.
 */
export function exitCodeOf(s: Summary): 0 | 1 | 2 | 130 {
  if (s.interrupted !== undefined) return EXIT.interrupted;
  if (s.restore.written.length > 0) return EXIT.failed;
  const judged = [s.checkout, ...s.labs, ...s.blocks.flatMap((b) => b.lines), ...s.protectedLines];
  if (judged.some(failsIn)) return EXIT.failed;
  return s.noneRan === true ? EXIT.nothingDone : EXIT.ok;
}

export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (typeof v !== 'object' || v === null) return JSON.stringify(v);
  const o = v as Record<string, unknown>;
  // A field set to undefined is no field, as in JSON.stringify.
  const keys = Object.keys(o).sort().filter((k) => o[k] !== undefined);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}
