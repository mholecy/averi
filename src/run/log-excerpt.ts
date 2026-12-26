import { userRegex } from '../util/user-regex.js';

/** Never `g` or `y`: their `lastIndex` would carry from one line into the next and drop matches. */
export const LOG_GREP_FLAGS = 'i';

export const LOG_MAX_LINES = 400;

/** The header says what the grep and the cut left out: a grep that matched nothing reads like a quiet device. */
export function formatLogExcerpt(all: string[], grep: string | undefined, maxLines = LOG_MAX_LINES): string {
  // Throws when it runs past its time budget rather than claim it matched nothing.
  const kept = grep === undefined ? undefined : userRegex(grep, LOG_GREP_FLAGS).filter(all);
  const lines = kept === undefined ? all : all.filter((_, i) => kept[i]);
  const tail = lines.slice(-maxLines);
  const header: string[] = [];
  if (grep !== undefined) header.push(`[grep /${grep}/${LOG_GREP_FLAGS} matched ${lines.length} of ${all.length} lines]`);
  if (lines.length > tail.length) {
    header.push(`[truncated: showing last ${maxLines} of ${lines.length} lines]`);
  }
  return [...header, ...tail].join('\n');
}
