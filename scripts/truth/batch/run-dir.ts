import { join, relative, sep } from 'node:path';
import { isEexist, type BatchFs } from './io.js';
import { singleQuoted } from './shell.js';
import { firstLineOf, messageOf, NOTHING_DONE, oneLine, refusedLine, stepLine, twoDigits } from './words.js';

/** Nothing here empties, reuses or removes a run folder: an earlier run's evidence is only read. */

export type DirtyState = 'dirty' | 'clean' | 'unreadable';

export const RESTORE_FILE = 'RESTORE.txt';

export const STATE_FILE = 'state.json';

/** Clean only when `dirty` is exactly false: a file cut short is not proven clean. */
export function stateOf(fs: BatchFs, file: string): DirtyState {
  let state: unknown;
  try {
    state = JSON.parse(fs.read(file) ?? '');
  } catch {
    // missing or no JSON: unreadable, below
  }
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return 'unreadable';
  return (state as { dirty?: unknown }).dirty === false ? 'clean' : 'dirty';
}

export interface Stateful {
  block: string;
  what: string;
  hand: (stateFile: string) => string[];
}

export interface Layout {
  restoreFile: string;
  stepsFile: string;
  latestOut: string;
  outFile: string;
  summaryFile: string;
}

export const layoutOf = (out: string, name: string, metaDir: string): Layout => ({
  restoreFile: join(out, RESTORE_FILE),
  stepsFile: join(out, 'steps.log'),
  latestOut: join(out, `${name}.out`),
  outFile: join(metaDir, `${name}.out`),
  summaryFile: join(metaDir, 'summary.txt'),
});

function within(fs: BatchFs, inner: string, outer: string): boolean {
  const rel = relative(fs.real(outer), fs.real(inner));
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

/**
 * An out folder inside the checkout is refused: the clean-checkout check reads tracked files only and would not see the
 * run's files.
 */
export function refusals(
  fs: BatchFs,
  { out, repo, stateful, batchReasons = [] }: { out: string; repo?: string; stateful: readonly Stateful[]; batchReasons?: readonly string[] },
): string[] {
  const lines: string[] = [];
  if (repo !== undefined && within(fs, out, repo)) lines.push(`the out folder ${out} lies inside the checkout ${repo}: pass an \`out\` outside it`);
  const restore = join(out, RESTORE_FILE);
  if (fs.exists(restore)) {
    const text = fs.read(restore) ?? '(unreadable)';
    lines.push(`${restore} exists (an earlier run left state not provably put back):`);
    lines.push(...text.split('\n').filter((l) => l !== ''));
    // Each path single-quoted; only the date is left to the shell.
    const done = `${singleQuoted(join(out, 'RESTORE.done-'))}"$(date +%Y%m%d-%H%M%S)"'.txt'`;
    lines.push(`  → run its hand commands, then: mv ${singleQuoted(restore)} ${done}`);
  }
  for (const s of stateful) {
    for (const run of fs.list(join(out, s.block)).filter((n) => n.startsWith('run-'))) {
      const file = join(out, s.block, run, STATE_FILE);
      if (!fs.exists(file)) continue;
      const state = stateOf(fs, file);
      if (state === 'clean') continue;
      lines.push(`${file} ${state === 'dirty' ? 'is dirty' : 'is unreadable, so not provably clean'} (${s.what}):`, ...s.hand(file));
    }
  }
  return [...lines, ...batchReasons];
}

export const refusalLines = (name: string, reasons: readonly string[]): string[] => [`${stepLine('ERROR', `${name} refuses to start`)}${NOTHING_DONE}:`, ...reasons];

/** `YYYYMMDD-HHMMSS-<pid>`, local time. */
export const newRunId = (now: Date, pid: number): string =>
  `${now.getFullYear()}${twoDigits(now.getMonth() + 1)}${twoDigits(now.getDate())}-${twoDigits(now.getHours())}${twoDigits(now.getMinutes())}${twoDigits(now.getSeconds())}-${pid}`;

export const PLAIN_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export function plainSegment(what: string, name: string): string {
  if (!PLAIN_SEGMENT.test(name)) throw new Error(`${what} ${JSON.stringify(name)}: one plain path segment is needed`);
  return name;
}

export const META = 'meta';

export function blockName(name: string): string {
  if (!PLAIN_SEGMENT.test(name) || name === META) throw new Error(`block name ${JSON.stringify(name)}: one plain path segment, not "${META}", is needed`);
  return name;
}

export type OpenedRun = { ok: true; dirs: Readonly<Record<string, string>> } | { ok: false; error: string };

/** Each mkdir is exclusive too: a folder made between the check and the mkdir refuses as well. */
export function openRun(fs: BatchFs, { out, runId, blocks, wanted }: { out: string; runId: string; blocks: readonly string[]; wanted: readonly string[] }): OpenedRun {
  plainSegment('RUN_ID', runId);
  for (const b of blocks) {
    blockName(b);
    if (blocks.indexOf(b) !== blocks.lastIndexOf(b)) throw new Error(`block ${b} is named twice`);
  }
  for (const w of wanted) if (!blocks.includes(w)) throw new Error(`wanted block ${w} is not a block of the batch`);
  const dirOf = (b: string) => join(out, b, `run-${runId}`);
  const refused = (d: string): OpenedRun => ({ ok: false, error: refusedLine(`the run folder ${d} already exists`) });
  const taken = [META, ...blocks].map(dirOf).find((d) => fs.exists(d));
  if (taken !== undefined) return refused(taken);
  const dirs: Record<string, string> = {};
  for (const b of [META, ...blocks.filter((x) => wanted.includes(x))]) {
    try {
      fs.mkdirExclusive(dirOf(b));
    } catch (e) {
      if (isEexist(e)) return refused(dirOf(b));
      const made = Object.values(dirs);
      const why = (e as NodeJS.ErrnoException).code ?? firstLineOf(messageOf(e));
      return { ok: false, error: refusedLine(`the run folder ${dirOf(b)} cannot be made (${why}); made before it: ${made.length === 0 ? 'none' : made.join(', ')}`) };
    }
    dirs[b] = dirOf(b);
  }
  return { ok: true, dirs };
}

/** Appended: a second write in the same run keeps the first's lines. */
export function writeRestore(fs: BatchFs, file: string, { header, hand }: { header: string; hand: readonly string[] }): string[] {
  if (hand.length === 0) return [];
  const lines = [`${header}; state to put back by hand:`, ...hand].map((l) => oneLine(l, 'a RESTORE line'));
  fs.append(file, `${lines.join('\n')}\n`);
  return lines;
}
