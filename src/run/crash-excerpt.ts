import type { Platform } from '../adapters/types.js';
import { androidCrashBlocks } from './android-crash-blocks.js';
import { EXCERPT_LINES, type CrashBlock, type Whose } from './crash-block.js';
import { iosCrashBlocks } from './ios-crash-blocks.js';

type Crash = CrashBlock[];
type PidOrLoneBlock = string | CrashBlock;

function latestCauseThenAftermath(crash: Crash): Crash {
  const latestFirst = [...crash].reverse();
  return [...latestFirst.filter((b) => !b.isAftermath), ...latestFirst.filter((b) => b.isAftermath)];
}

function reportedThenLastCrashFirst(blocks: CrashBlock[]): CrashBlock[] {
  const crashes = new Map<PidOrLoneBlock, Crash>();
  let latest: PidOrLoneBlock | undefined;
  for (const block of blocks) {
    if (!block.isAftermath || latest === undefined) latest = block.crashedPid ?? block;
    const crash = crashes.get(latest) ?? [];
    crash.push(block);
    crashes.delete(latest);
    crashes.set(latest, crash);
  }
  const lastFirst = [...crashes.values()].reverse();
  const isReported = (crash: Crash): boolean => crash.some((b) => b.isLaunchdsReport);
  return [...lastFirst.filter(isReported), ...lastFirst.filter((crash) => !isReported(crash))].flatMap(latestCauseThenAftermath);
}

export interface CrashExcerpt {
  heading: string;
  lines: string[];
}

export function crashExcerpt(lines: string[], platform: Platform, appId: string): CrashExcerpt {
  const blocks = platform === 'ios' ? iosCrashBlocks(lines, appId) : androidCrashBlocks(lines, appId);
  if (blocks.length === 0) return { heading: '(no crash signature in the last 60s of logs)', lines: [] };
  const linesOf = (whose: Whose): number[] =>
    reportedThenLastCrashFirst(blocks.filter((block) => block.whose === whose)).flatMap((block) => block.lineIndices);
  const fittedInLogOrder = (preferred: Set<number>): string[] =>
    [...preferred].slice(0, EXCERPT_LINES).sort((a, b) => a - b).map((i) => lines[i]);
  const own = new Set(linesOf('app'));
  const unnamed = linesOf('unnamed');
  if (own.size === 0) {
    return {
      heading: `Crash lines from the device log (none says it is ${appId}'s, may be another process):`,
      lines: fittedInLogOrder(new Set([...unnamed, ...linesOf('another')])),
    };
  }
  const isHedged = unnamed.length > 0 && own.size < EXCERPT_LINES;
  const heading = isHedged ? "Crash excerpt (part of it does not name the app, so may be another's):" : 'Crash excerpt:';
  return { heading, lines: fittedInLogOrder(new Set([...own, ...unnamed])) };
}
