import { escapeRegExp } from '../util/regex.js';

export type Whose = 'app' | 'unnamed' | 'another';

export interface CrashBlock {
  readonly lineIndices: number[];
  readonly whose: Whose;
  readonly crashedPid: string | undefined;
  readonly isAftermath?: boolean;
  readonly isLaunchdsReport?: boolean;
}

export const SIGNATURE_CONTEXT_LINES = 8;
export const EXCERPT_LINES = 24;

export function mentionOf(appId: string, longerIdSuffix: string): RegExp {
  return new RegExp(`(?<![\\w.-])${escapeRegExp(appId)}(?![\\w-]|${longerIdSuffix})`);
}
