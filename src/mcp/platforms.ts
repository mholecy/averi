import type { Platform } from '../adapters/types.js';

/** Fixed whatever order the caller gives: reports and screenshots come android first, then ios. */
export const PLATFORM_ORDER: readonly Platform[] = ['android', 'ios'];

export function normalizePlatforms(input?: readonly Platform[]): Platform[] {
  if (input === undefined) return [...PLATFORM_ORDER];
  return PLATFORM_ORDER.filter((p) => input.includes(p));
}
