import {
  adbLine,
  defaultHand,
  entryText,
  HAND_PREFIX,
  handlersArgv,
  handlersIn,
  handlersUnread,
  isChooser,
  LAB_PACKAGE,
  lastChosenOf,
  leaksOf,
  PREFERRED_ARGV,
  preferredIn,
  preferredUnread,
  unflaggedOf,
  type HandBase,
  type LabEntry,
  type PreferredRead,
} from './chooser-readers.js';
import { shellQuote } from './batch/shell.js';
import { adbSaid, APK_PATH, HOME_COMMAND, type FocusRead } from './lab-device.js';
import { frontOf, homeOf } from './live-chooser.js';

/**
 * What the chooser cases rest on: a lab default answers the link and one handler alone needs no choice, so no chooser
 * rises.
 */
export type PremiseFactName = 'default' | 'handlers' | 'stack' | 'home';
export type PremiseState = 'fresh' | 'stale' | 'unread';
export type PremiseFact = { fact: PremiseFactName; why: string } & (
  | { state: 'fresh' | 'unread' }
  | { state: 'stale'; hand: string }
);

/** `lines` as the run printed them: a rejudge prints them again and reads no device. */
export interface ChooserPremise {
  state: PremiseState;
  facts: PremiseFact[];
  lines: string[];
}

export const SHARED_LINK = 'averilab://shared/open';
export const SHARED_HANDLERS = 2;
export const APK_BUILD = 'from the checkout root, under JDK 17: cd fixtures/apps/android && ./gradlew assembleDebug';
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export interface PremiseLab {
  readonly serial: string;
  guard(): Promise<void>;
  adb(...args: string[]): Promise<{ stdout: string }>;
  focus(): Promise<FocusRead>;
}

/** Quoted for the host's shell, not the device's. */
export const rerunLine = (serial: string): string =>
  `node --import tsx scripts/truth/live.ts --serial ${shellQuote(serial)} --groups chooser`;

export const handlersHand = (b: HandBase, n: number): string =>
  `${HAND_PREFIX}${SHARED_LINK} has ${plural(n, 'handler', 'handlers')}, not the lab's ${SHARED_HANDLERS} ` +
  `(.MainActivity and .Twin): ${adbLine(b.serial, ['shell', ...handlersArgv(SHARED_LINK)])} lists them; another app ` +
  `among them: uninstall it; the lab's .Twin missing: build the APK (${APK_BUILD}), then ` +
  `${adbLine(b.serial, ['install', '-r', b.apk])}; then: ${b.then}`;

export const stackHand = (b: HandBase): string =>
  `${HAND_PREFIX}a chooser on the stack before the cases: ` +
  `${adbLine(b.serial, ['shell', 'input', 'keyevent', 'KEYCODE_BACK'])} until ` +
  `${adbLine(b.serial, ['shell', 'dumpsys', 'activity', 'activities'])} lists no ResolverActivity or ChooserActivity ` +
  `record; then: ${b.then}`;

export const homeHand = (b: HandBase): string =>
  `${HAND_PREFIX}HOME is not a launcher: choose the launcher as the Home app on the emulator (Settings, Apps, ` +
  `Default apps, Home app), then ${adbLine(b.serial, ['shell', ...HOME_COMMAND.split(' ')])} must name it; ` +
  `then: ${b.then}`;

function defaultFact(p: PreferredRead, b: HandBase): PremiseFact {
  const fact = 'default';
  if (p.state === 'unread') return { fact, state: 'unread', why: `the preferred activities unread (${p.why})` };
  const leaks = leaksOf(p);
  if (leaks.length > 0) {
    const defaults = plural(leaks.length, 'lab default', 'lab defaults');
    const why = `${defaults} (mAlways=true) for ${LAB_PACKAGE}, first: ${entryText(leaks[0])}`;
    return { fact, state: 'stale', why, hand: defaultHand(b, { predates: 'this run', build: APK_BUILD }) };
  }
  const unflagged = unflaggedOf(p);
  if (unflagged.length > 0) {
    const entries = plural(unflagged.length, 'lab entry', 'lab entries');
    const first = entryText(unflagged[0]);
    const why = `the preferred activities not proven: ${entries} with no mAlways line, first: ${first}`;
    return { fact, state: 'unread', why };
  }
  return { fact, state: 'fresh', why: `no lab default (mAlways=true) for ${LAB_PACKAGE}` };
}

function handlersFact(n: number | { why: string }, b: HandBase): PremiseFact {
  const fact = 'handlers';
  if (typeof n !== 'number') return { fact, state: 'unread', why: `the handlers of ${SHARED_LINK} unread (${n.why})` };
  if (n === SHARED_HANDLERS) return { fact, state: 'fresh', why: `${n} handlers for ${SHARED_LINK}` };
  const why = `${plural(n, 'handler', 'handlers')} for ${SHARED_LINK}, not ${SHARED_HANDLERS}`;
  return { fact, state: 'stale', why, hand: handlersHand(b, n) };
}

function stackFact(read: FocusRead, b: HandBase): PremiseFact {
  const fact = 'stack';
  const front = frontOf(read);
  if ('why' in front) return { fact, state: 'unread', why: `the stack unread (${front.why})` };
  const up = front.records.filter(isChooser);
  if (up.length === 0) return { fact, state: 'fresh', why: 'no chooser on the stack' };
  return { fact, state: 'stale', why: `a chooser on the stack (${up.join(', ')})`, hand: stackHand(b) };
}

/**
 * Stale only for what live-chooser.ts#launcherPremise skips on, so the premise never disagrees with the cases.
 * Settings' FallbackHome (HOME while the device is still locked after a boot) reads fresh, wrongly, in both.
 */
function homeFact(resolved: string | { why: string }, b: HandBase): PremiseFact {
  const fact = 'home';
  if (typeof resolved !== 'string') return { fact, state: 'unread', why: `HOME unread (${resolved.why})` };
  const stale = (what: string): PremiseFact => ({
    fact,
    state: 'stale',
    why: `HOME is ${resolved}, ${what}, not a launcher`,
    hand: homeHand(b),
  });
  if (isChooser(resolved)) return stale("the platform's chooser");
  if (resolved.startsWith(`${LAB_PACKAGE}/`)) return stale('the lab');
  return { fact, state: 'fresh', why: `HOME ${resolved}` };
}

function premiseLines(state: PremiseState, facts: readonly PremiseFact[], last: readonly LabEntry[]): string[] {
  const whys = facts.map((f) => f.why).join('; ');
  const head =
    state === 'stale' ? `CHOOSER PREMISE: stale — ${whys} — the run fails` : `Chooser premise: ${state} — ${whys}`;
  const hands = facts.flatMap((f) => (f.state === 'stale' ? [f.hand] : []));
  const lastChosen = plural(last.length, 'last-chosen lab entry', 'last-chosen lab entries');
  const said = `Chooser premise: WARN — ${lastChosen} (mAlways=false: no default; no reinstall clears it), first: `;
  const warn = last.slice(0, 1).map((e) => said + entryText(e));
  return [head, ...hands, ...warn];
}

/** The one guard on the reads: one that fails makes its fact unread, never a throw. */
export async function readChooserPremise(
  lab: PremiseLab | undefined,
  selected: readonly { group: string }[],
  { note }: { note?: (line: string) => void } = {},
): Promise<ChooserPremise | undefined> {
  if (lab === undefined || !selected.some((c) => c.group === 'chooser')) return undefined;
  note?.('chooser premise: reading it before the cases');
  await lab.guard();
  type Read<T> = (out: string) => T;
  const shell = async <T>(args: readonly string[], read: Read<T>, unread: (why: string) => T): Promise<T> => {
    try {
      return read((await lab.adb('shell', ...args)).stdout);
    } catch (e) {
      return unread(adbSaid(e));
    }
  };
  const base: HandBase = { serial: lab.serial, apk: APK_PATH, then: rerunLine(lab.serial) };
  const preferred = await shell(PREFERRED_ARGV, preferredIn, preferredUnread);
  const handlers = await shell<number | { why: string }>(handlersArgv(SHARED_LINK), handlersIn, handlersUnread);
  const stack = stackFact(await lab.focus(), base);
  const home = await shell([HOME_COMMAND], (resolved) => homeOf({ resolved }), (error) => homeOf({ error }));
  const facts = [defaultFact(preferred, base), handlersFact(handlers, base), stack, homeFact(home, base)];
  const any = (state: PremiseState): boolean => facts.some((f) => f.state === state);
  const state: PremiseState = any('stale') ? 'stale' : any('unread') ? 'unread' : 'fresh';
  return { state, facts, lines: premiseLines(state, facts, preferred.state === 'read' ? lastChosenOf(preferred) : []) };
}

export async function readPremiseInto(
  record: { chooserPremise?: ChooserPremise },
  lab: PremiseLab | undefined,
  selected: readonly { group: string }[],
  { note }: { note?: (line: string) => void } = {},
): Promise<void> {
  const premise = await readChooserPremise(lab, selected, { note });
  if (premise === undefined) return;
  record.chooserPremise = premise;
  for (const line of premise.lines) note?.(line);
}
