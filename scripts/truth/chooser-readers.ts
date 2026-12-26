import { shellQuote } from '../../src/adapters/adb-shell.js';
import { LAB_APP } from './lab-device.js';

/** Imports nothing of batch/ and no live module: a batch would load it through here. */

export const LAB_PACKAGE = LAB_APP.native.package;

export const HAND_PREFIX = 'D55 (Android): ';

export const PREFERRED_ARGV = ['dumpsys', 'package', 'preferred'] as const;

export interface LabEntry {
  text: string;
  component: string;
  always: boolean | undefined;
  authority?: string;
}

export type PreferredRead = { state: 'read'; users: number; lab: LabEntry[] } | { state: 'unread'; why: string };

const BLOCK_HEADER = /^Preferred Activities User \d+:\s*$/;
const ENTRY_LINE = /^(\s+)[0-9a-f]+ ([\w.$]+\/[\w.$]+)\s*$/;
const indentOf = (line: string): number => line.length - line.trimStart().length;

const isLab = (component: string, lines: readonly string[]): boolean =>
  component.startsWith(`${LAB_PACKAGE}/`) || lines.some((l) => l.trim() === 'Scheme: "averilab"');

interface OpenEntry {
  indent: number;
  component: string;
  lines: string[];
}

function labEntryOf(e: OpenEntry): LabEntry | undefined {
  if (!isLab(e.component, e.lines)) return undefined;
  const text = e.lines
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .join(' | ');
  // Only the first line after the entry's own: an mAlways further down is not its flag. String: an entry of one line
  // has none.
  const flag = /\bmAlways=(true|false)\b/.exec(String(e.lines.slice(1).find((l) => l.trim() !== '')))?.[1];
  const authority = /Authority: "([^"]+)"/.exec(text)?.[1];
  const always = flag === undefined ? undefined : flag === 'true';
  return { text, component: e.component, always, ...(authority !== undefined && { authority }) };
}

/** A dump with no `Preferred Activities User N:` block is unread, never no lab entry. */
export function preferredIn(out: string): PreferredRead {
  let users = 0;
  let inBlock = false;
  let open: OpenEntry | undefined;
  const lab: LabEntry[] = [];
  const close = (): void => {
    const e = open === undefined ? undefined : labEntryOf(open);
    if (e !== undefined) lab.push(e);
    open = undefined;
  };
  for (const line of out.replace(/\r/g, '').split('\n')) {
    if (open !== undefined && (line.trim() === '' || indentOf(line) > open.indent)) {
      open.lines.push(line);
      continue;
    }
    close();
    if (BLOCK_HEADER.test(line)) {
      users++;
      inBlock = true;
    } else if (/^\S/.test(line)) inBlock = false;
    else {
      const m = inBlock ? ENTRY_LINE.exec(line) : null;
      if (m !== null) open = { indent: m[1].length, component: m[2], lines: [line] };
    }
  }
  close();
  if (users === 0) return { state: 'unread', why: 'no `Preferred Activities User N:` block in the dump' };
  return { state: 'read', users, lab };
}

export const preferredUnread = (why: string): PreferredRead => ({
  state: 'unread',
  why: `${PREFERRED_ARGV.join(' ')}: ${why}`,
});

export const ENTRY_CHARS = 200;
export const entryText = (e: LabEntry): string =>
  e.text.length > ENTRY_CHARS ? `${e.text.slice(0, ENTRY_CHARS)}…` : e.text;

export const leaksOf = (p: { lab: readonly LabEntry[] }): LabEntry[] => p.lab.filter((e) => e.always === true);
export const unflaggedOf = (p: { lab: readonly LabEntry[] }): LabEntry[] => p.lab.filter((e) => e.always === undefined);
/** What "Just once" writes: no default, and AOSP 13's uninstall does not clear it. */
export const lastChosenOf = (p: { lab: readonly LabEntry[] }): LabEntry[] => p.lab.filter((e) => e.always === false);

export const handlersArgv = (url: string): string[] => [
  ...['cmd', 'package', 'query-activities', '--brief'],
  ...['-a', 'android.intent.action.VIEW', '-d', url],
];

export const handlersUnread = (why: string): { why: string } => ({ why: `query-activities: ${why}` });

export function handlersIn(text: string): number | { why: string } {
  const out = text.replace(/\r/g, '');
  if (/^No activities found\s*$/m.test(out)) return 0;
  const said = /^(\d+) activit(?:y|ies) found:\s*$/m.exec(out);
  const first = out.split('\n', 1)[0].trim();
  if (said === null) return { why: `query-activities printed no \`N activities found:\` line: ${first}` };
  const listed = out.split('\n').filter((l) => /^\s*[\w.]+\/[\w.$]+\s*$/.test(l)).length;
  if (listed === Number(said[1])) return listed;
  return { why: `query-activities said ${said[1]} activities but listed ${listed}` };
}

/**
 * The harness's own reading, never src's android-chooser.ts#chooserInFocus: an oracle does not share the code it judges
 * (docs/adr/0020). The component ends at a space on API 36, at a brace on API 33.
 */
export const ACTIVITY_RECORD = String.raw`ActivityRecord\{[0-9a-f]+ u\d+ ([^\s}/]+\/[^\s}]+)[\s}]`;
const FOCUSED_APP = new RegExp(String.raw`mFocusedApp=[^\n]*?${ACTIVITY_RECORD}`);

/** The first mFocusedApp line across all displays, not display 0's: the lab emulator has one display. */
export const focusedAppOf = (text: string): string | undefined => FOCUSED_APP.exec(text)?.[1];

/** AOSP runs it in the framework's package, later releases in the IntentResolver module's. */
export const CHOOSER_PACKAGES: ReadonlySet<string> = new Set(['android', 'com.android.intentresolver']);

export function isChooser(component: string | undefined): boolean {
  if (component === undefined) return false;
  const [pkg, cls] = component.split('/');
  return CHOOSER_PACKAGES.has(pkg) && /\.(?:Resolver|Chooser)Activity$/.test(cls);
}

export type FocusedChooser = { state: 'read'; chooser: string | undefined } | { state: 'unread'; why: string };

/** Exactly one mFocusedApp line, or unread: none does not prove no chooser, and a second is another display's. */
export function focusedChooserOf(text: string): FocusedChooser {
  const lines = text.split('\n').filter((l) => l.includes('mFocusedApp='));
  if (lines.length === 0) return { state: 'unread', why: 'the focus read holds no mFocusedApp= line' };
  if (lines.length > 1) return { state: 'unread', why: `the focus read holds ${lines.length} mFocusedApp= lines, not one (one display's expected)` };
  const focused = focusedAppOf(lines[0]);
  if (focused !== undefined) return { state: 'read', chooser: isChooser(focused) ? focused : undefined };
  if (/mFocusedApp=null[ \t\r]*$/.test(lines[0])) return { state: 'read', chooser: undefined };
  return { state: 'unread', why: "the focus read's mFocusedApp= line names no activity the reader can parse" };
}

export interface HandBase {
  serial: string;
  apk: string;
  then: string;
}

export const adbLine = (serial: string, words: readonly string[]): string =>
  ['adb', '-s', serial, ...words].map(shellQuote).join(' ');

export interface DefaultCause {
  predates?: 'the batch' | 'this run';
  build?: string;
}

export const defaultHand = (b: HandBase, { predates = 'the batch', build }: DefaultCause = {}): string =>
  `${HAND_PREFIX}a lab default (mAlways=true) is set — "Always" is never tapped, so it predates ${predates} or is a ` +
  `defect: ${build === undefined ? '' : `build the APK first (${build}), then `}` +
  `${adbLine(b.serial, ['uninstall', LAB_PACKAGE])} && ${adbLine(b.serial, ['install', b.apk])} ` +
  `(clears it; wipes the lab's data); then: ${b.then}`;

export const checkHand = (serial: string): string =>
  `${HAND_PREFIX}the chooser and the preferred activities not proven put back: ` +
  `${adbLine(serial, ['shell', ...PREFERRED_ARGV])} (no lab entry with mAlways=true may be left); ` +
  'a chooser in front: ' +
  adbLine(serial, ['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
