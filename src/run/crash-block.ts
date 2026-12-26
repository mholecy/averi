import { escapeRegExp } from '../util/regex.js';

export type Whose = 'app' | 'unnamed' | 'another';

export interface CrashBlock {
  /** Indices into the log, ascending. */
  readonly at: number[];
  readonly whose: Whose;
  readonly crashedPid: string | undefined;
  /** What the system did after a crash: the crash before it is its cause. */
  readonly isAftermath: boolean;
}

export const SIGNATURE_CONTEXT_LINES = 8;
export const EXCERPT_LINES = 24;

/** `longerId`: what after the app's id makes it another app's. */
export function mentionOf(appId: string, longerId: string): RegExp {
  return new RegExp(`(?<![\\w.-])${escapeRegExp(appId)}(?![\\w-]|${longerId})`);
}
