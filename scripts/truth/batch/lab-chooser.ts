import {
  adbLine,
  checkHand,
  defaultHand,
  entryText,
  focusedChooserOf,
  HAND_PREFIX,
  handlersIn,
  handlersUnread,
  LAB_PACKAGE,
  lastChosenOf,
  leaksOf,
  preferredIn,
  preferredUnread,
  unflaggedOf,
  type FocusedChooser,
  type HandBase,
  type LabEntry,
  type PreferredRead,
} from '../chooser-readers.js';
import type { CallResult } from './bounded.js';
import { shellQuote } from './shell.js';
import { exitText, failedCall, nameInLine, verdictLine, type Verdict } from './words.js';

/**
 * The focus is judged by chooser-readers.ts#focusedChooserOf, never by src's `chooserInFocus`: a check must not judge
 * with the code under test (docs/adr/0020).
 */

export const CHECK_LABEL = 'D55 check';
export const CLEANUP_LABEL = 'D55 cleanup';

export function preferredOf(r: CallResult): PreferredRead {
  return failedCall(r) ? preferredUnread(exitText(r)) : preferredIn(r.out);
}

export interface AcceptedEntry {
  authority: string;
  component: RegExp;
  why: string;
}
export const acceptedOf = (e: LabEntry, accepted: readonly AcceptedEntry[]): AcceptedEntry | undefined =>
  accepted.find((a) => a.authority === e.authority && a.component.test(e.component));

export type FocusRead = FocusedChooser;

export const chooserOf = (f: FocusRead): string | undefined => (f.state === 'read' ? f.chooser : undefined);

/** Fail closed: the read's grep exits 1 when nothing matched. */
export function focusOf(r: CallResult): FocusRead {
  return failedCall(r) ? { state: 'unread', why: `the focus read: ${exitText(r)}` } : focusedChooserOf(r.out);
}

export const CHECK_EXIT = { clean: 0, leak: 1, unproven: 3, chooser: 4, accepted: 5, lastChosen: 6 } as const;
export type CheckExit = (typeof CHECK_EXIT)[keyof typeof CHECK_EXIT];

export function checkExit(focus: FocusRead, preferred: PreferredRead, accepted: readonly AcceptedEntry[]): CheckExit {
  if (preferred.state === 'read' && leaksOf(preferred).length > 0) return CHECK_EXIT.leak;
  if (chooserOf(focus) !== undefined) return CHECK_EXIT.chooser;
  if (focus.state === 'unread' || preferred.state === 'unread' || unflaggedOf(preferred).length > 0) return CHECK_EXIT.unproven;
  const last = lastChosenOf(preferred);
  if (last.length === 0) return CHECK_EXIT.clean;
  return last.every((e) => acceptedOf(e, accepted) !== undefined) ? CHECK_EXIT.accepted : CHECK_EXIT.lastChosen;
}

export interface CheckOutcome {
  word: Verdict;
  proven: boolean;
  words(why: string): string;
  hand(b: HandBase): string[];
}
const said = (why: string): string => why;
const none = (): string[] => [];
export const CHECK_OUTCOME: Readonly<Record<CheckExit, CheckOutcome>> = {
  0: { word: 'OK', proven: true, words: said, hand: none },
  5: { word: 'OK', proven: true, words: said, hand: none },
  6: {
    word: 'WARN',
    proven: true,
    words: (why) => `a last-chosen entry not accepted (mAlways=false: no default; no reinstall clears it, so none is tried — no RESTORE): ${why}`,
    hand: none,
  },
  1: { word: 'FAIL', proven: false, words: (why) => `a lab default (mAlways=true) is set — "Always" is never tapped, so it predates the batch or is a defect: ${why}`, hand: (b) => [defaultHand(b)] },
  3: { word: 'ERROR', proven: false, words: (why) => `the preferred activities or the focus not proven clean: ${why}`, hand: (b) => [checkHand(b.serial)] },
  4: { word: 'ERROR', proven: false, words: (why) => `the chooser is still in front after BACK and HOME: ${why}`, hand: (b) => [checkHand(b.serial)] },
};
export const checkWordOf = (exit: CheckExit): Verdict => CHECK_OUTCOME[exit].word;

const focusText = (f: FocusRead): string =>
  f.state === 'unread' ? `chooser unread (${f.why})` : f.chooser === undefined ? 'chooser no' : `chooser yes (${f.chooser})`;

export function checkWhy(focus: FocusRead, preferred: PreferredRead, accepted: readonly AcceptedEntry[]): string {
  if (preferred.state === 'unread') return `${focusText(focus)}; preferred unread (${preferred.why})`;
  const last = lastChosenOf(preferred);
  const ok = last.filter((e) => acceptedOf(e, accepted) !== undefined).length;
  const unflagged = unflaggedOf(preferred).length;
  const counts = `defaults ${leaksOf(preferred).length}, last-chosen ${last.length}${last.length > 0 ? `, accepted ${ok}` : ''}${unflagged > 0 ? `, no mAlways ${unflagged}` : ''}`;
  const first = preferred.lab.length > 0 ? `; first: ${entryText(preferred.lab[0])}` : '';
  const users = `${preferred.users} user${preferred.users === 1 ? '' : 's'}`;
  return `${focusText(focus)}; preferred read (${users}); lab entries ${preferred.lab.length} (${counts})${first}`;
}

export const checkLine = (focus: FocusRead, preferred: PreferredRead, accepted: readonly AcceptedEntry[]): string =>
  verdictLine(CHECK_LABEL, checkWordOf(checkExit(focus, preferred, accepted)), checkWhy(focus, preferred, accepted));

export function handlersOf(r: CallResult): number | { why: string } {
  return failedCall(r) ? handlersUnread(exitText(r)) : handlersIn(r.out);
}

export function unreachableOf(getState: CallResult): string | undefined {
  if (failedCall(getState)) return `adb get-state: ${exitText(getState)}`;
  const state = getState.out.trim();
  return state === 'device' ? undefined : `adb get-state: ${nameInLine(state)}, not device`;
}

export type Installed = { state: 'installed'; path: string } | { state: 'missing' } | { state: 'unknown'; why: string };

/** Ask only once `adb get-state` said `device`: an unreachable device is never `missing`. */
export function installedOf(pmPath: CallResult): Installed {
  if (pmPath.timedOut) return { state: 'unknown', why: `pm path: ${exitText(pmPath)}` };
  if (pmPath.code === 1 && `${pmPath.out}${pmPath.err}`.trim() === '') return { state: 'missing' };
  if (failedCall(pmPath)) return { state: 'unknown', why: `pm path: ${exitText(pmPath)}` };
  const path = /^package:(\S+)/m.exec(pmPath.out)?.[1];
  return path === undefined ? { state: 'unknown', why: 'pm path: exit 0 but no package: line' } : { state: 'installed', path };
}

export const unknownInstallHand = (b: HandBase): string =>
  `${HAND_PREFIX}whether the lab is installed is unknown (interrupted during its reinstall, adb unreachable): once adb ` +
  `answers, ${adbLine(b.serial, ['get-state'])} (device), then ${adbLine(b.serial, ['shell', 'pm', 'path', LAB_PACKAGE])}; if it ` +
  `prints nothing, ${adbLine(b.serial, ['install', b.apk])}; then: ${b.then}`;

export const missingHand = (b: HandBase): string => `${HAND_PREFIX}the lab APK is NOT installed: ${adbLine(b.serial, ['install', b.apk])}; then: ${b.then}`;

export const cellsHand = (b: HandBase, catalog: string, why: string): string =>
  `${HAND_PREFIX}the installed lab not proven the pulled APK (${why}): ${adbLine(b.serial, ['shell', 'pm', 'path', LAB_PACKAGE])}, ` +
  `${adbLine(b.serial, ['pull'])} <that path> <a file>, unzip -p <that file> assets/cells.json must equal ${shellQuote(catalog)}; if not, ` +
  `${adbLine(b.serial, ['uninstall', LAB_PACKAGE])} && ${adbLine(b.serial, ['install', b.apk])}; then: ${b.then}`;

/** A `--restore` with no state file does nothing, so the line names the probe's `--state` run. */
export const stateFileHand = (b: HandBase, stateFile: string, why: string): string =>
  `${HAND_PREFIX}no reinstall was done: the probe's state file ${shellQuote(stateFile)} was not marked dirty (${why}); run ` +
  `the probe's --state first, then clear the default by hand: ${adbLine(b.serial, ['uninstall', LAB_PACKAGE])} && ${adbLine(b.serial, ['install', b.apk])}`;

export const stateHand = (command: string): string => `${HAND_PREFIX}the lab's state not put back: ${command}`;
