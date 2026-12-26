import type { Platform } from '../adapters/types.js';
import { androidCrashBlocks } from './android-crash-blocks.js';
import { EXCERPT_LINES, type CrashBlock, type Whose } from './crash-block.js';
import { iosCrashBlocks } from './ios-crash-blocks.js';

/** The last crash first; of one crash the latest block first, and what the system did after it last. */
function lastCrashFirst(blocks: CrashBlock[]): CrashBlock[] {
  const crashes = new Map<unknown, CrashBlock[]>();
  let latest: unknown;
  for (const block of blocks) {
    if (!block.isAftermath || latest === undefined) latest = block.crashedPid ?? block;
    const crash = crashes.get(latest) ?? [];
    crashes.delete(latest);
    crashes.set(latest, [block, ...crash]);
  }
  return [...crashes.values()]
    .reverse()
    .flatMap((crash) => [...crash.filter((b) => !b.isAftermath), ...crash.filter((b) => b.isAftermath)]);
}

export interface CrashExcerpt {
  heading: string;
  lines: string[];
}

export function crashExcerpt(lines: string[], platform: Platform, appId: string): CrashExcerpt {
  const blocks = platform === 'ios' ? iosCrashBlocks(lines, appId) : androidCrashBlocks(lines, appId);
  if (blocks.length === 0) return { heading: '(no crash signature in the last 60s of logs)', lines: [] };
  const linesOf = (whose: Whose): number[] =>
    lastCrashFirst(blocks.filter((block) => block.whose === whose)).flatMap((block) => block.at);
  const fittedInLogOrder = (preferred: number[]): string[] =>
    preferred.slice(0, EXCERPT_LINES).sort((a, b) => a - b).map((i) => lines[i]);
  const own = linesOf('app');
  const unnamed = linesOf('unnamed');
  if (own.length === 0) {
    return {
      heading: `Crash lines from the device log (none says it is ${appId}'s, may be another process):`,
      lines: fittedInLogOrder([...unnamed, ...linesOf('another')]),
    };
  }
  const isHedged = unnamed.length > 0 && own.length < EXCERPT_LINES;
  const heading = isHedged ? "Crash excerpt (part of it does not name the app, so may be another's):" : 'Crash excerpt:';
  return { heading, lines: fittedInLogOrder([...own, ...unnamed]) };
}
