import { ACTIVITY_RECORD, CHOOSER_PACKAGES, focusedAppOf, isChooser } from './chooser-readers.js';
import { LAB_APP, windowInTransition, type FocusRead, type HomeRead } from './lab-device.js';
import type { Call, Case, CaseReads, DeviceLog } from './live-cases.js';
import type { LiveVerdict } from './live-visibility.js';
import { chooserSaid, isError, launchedAs, linkHeldSaid, warnedSaid } from './replies.js';
import type { LabState } from './schema.js';

/**
 * The judges read the device's own lines, never averi's reply alone nor src/adapters/android-chooser.ts#chooserInFocus:
 * a second reading of the same lines catches a regression there.
 */

export interface FocusReads {
  home?: HomeRead;
  before: FocusRead;
  between: FocusRead[];
  after: FocusRead;
  teardown?: FocusRead;
}

/** `focusedFirst` was in front when averi replied, before any wait; `records` are top first. */
export interface Front {
  focusedFirst: string;
  focusedSettled: string;
  settle: 'settled' | 'ran-out' | 'not-waited';
  records: string[];
}

const HIST = new RegExp(String.raw`\* Hist +#\d+: ${ACTIVITY_RECORD}`, 'g');

/** Older committed records keep `waitedMs` and `firstWindow` at the read's top. */
function waitOf(read: Extract<FocusRead, { window: string }>): { waitedMs: number; firstWindow?: string } | undefined {
  if (read.settle !== undefined) return read.settle;
  const round1 = read as { waitedMs?: number; firstWindow?: string };
  return round1.waitedMs === undefined ? undefined : { waitedMs: round1.waitedMs, firstWindow: round1.firstWindow };
}

export function frontOf(read: FocusRead): Front | { why: string } {
  if ('error' in read) return { why: `the focus read failed: ${read.error}` };
  const focusedSettled = focusedAppOf(read.window);
  if (focusedSettled === undefined) return { why: 'the focus read holds no mFocusedApp line' };
  const wait = waitOf(read);
  const focusedFirst = wait?.firstWindow === undefined ? focusedSettled : focusedAppOf(wait.firstWindow);
  if (focusedFirst === undefined) return { why: 'the first focus read holds no mFocusedApp line' };
  const records = [...read.activities.matchAll(HIST)].map((m) => m[1]);
  if (records.length === 0) return { why: 'the activities read lists no record' };
  const settle = !windowInTransition(read.window) ? 'settled' : wait === undefined ? 'not-waited' : 'ran-out';
  return { focusedFirst, focusedSettled, settle, records };
}

export function chooserInFront(read: FocusRead): string | undefined {
  const front = frontOf(read);
  return 'why' in front || !isChooser(front.focusedSettled) ? undefined : front.focusedSettled;
}

/** The device prints both `pkg/.Cls` and `pkg/pkg.Cls`. */
const full = (component: string): string => component.replace(/^([^/]+)\/\./, '$1/$1.');

export function homeOf(read: HomeRead): string | { why: string } {
  if ('error' in read) return { why: `the HOME activity read failed: ${read.error}` };
  const last = read.resolved.trim().split('\n').pop()!.trim();
  return /^[\w.]+\/[\w.$]+$/.test(last) ? last : { why: `the HOME activity read names no component: ${last}` };
}

const LAB = LAB_APP.native.package;
const LAB_MAIN = `${LAB}/.MainActivity`;
const ofLab = (component: string): boolean => component.startsWith(`${LAB}/`);

const verdict = (outcome: LiveVerdict['outcome'], why: string): LiveVerdict => ({ outcome, why });
const said = (reply: string): string => `"${reply.split('\n')[0]}"`;
const cut = (reply: string): string => {
  const line = reply.split('\n')[0];
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
};

interface Fronts {
  home?: HomeRead;
  before: Front;
  between: Front[];
  after: Front;
}

function frontsOf(log: DeviceLog | undefined): Fronts | LiveVerdict {
  const reads = log?.focus;
  if (reads === undefined) return verdict('SKIP', 'no focus read recorded');
  const read = (when: string, r: FocusRead): Front | LiveVerdict => {
    const f = frontOf(r);
    return 'why' in f ? verdict('SKIP', `${when}: ${f.why}`) : f;
  };
  const before = read('before the calls', reads.before);
  if ('outcome' in before) return before;
  const between: Front[] = [];
  for (const [i, r] of reads.between.entries()) {
    const f = read(`after call ${i + 1}`, r);
    if ('outcome' in f) return f;
    between.push(f);
  }
  const after = read('after the calls', reads.after);
  return 'outcome' in after ? after : { ...(reads.home !== undefined && { home: reads.home }), before, between, after };
}

const RAN_OUT: LiveVerdict = verdict('SKIP', 'the read after the calls did not settle in the 5 s wait (mCurrentFocus=null), and lists no chooser: whether one is left is unread');
const NOT_WAITED: LiveVerdict = verdict('SKIP', 'the read after the calls was not waited (an old record) and is mid-transition (mCurrentFocus=null): whether a chooser is left on the stack is unread');

const choosers = (f: Front): string[] => f.records.filter(isChooser);
const labRecords = (f: Front): number => f.records.filter(ofLab).length;

type FrontJudge = (fronts: Fronts, replies: readonly string[], state: LabState) => LiveVerdict;
const onFronts =
  (judge: FrontJudge): Case['judge'] =>
  (state, replies, _source, _launched, _after, log) => {
    const fronts = frontsOf(log);
    return 'outcome' in fronts ? fronts : judge(fronts, replies, state);
  };

function headlineMismatch(reply: string, want: string, seen: string): LiveVerdict | undefined {
  const warned = warnedSaid(reply);
  return launchedAs(reply) === want && !warned ? undefined : verdict('MISMATCH', `averi says ${said(reply)}${warned ? ' with a ⚠ line' : ''} — ${seen}`);
}

function errorReply(reply: string, took: string | undefined, seen: string): LiveVerdict | undefined {
  if (!isError(reply)) return undefined;
  return took !== undefined ? verdict('MISMATCH', `averi says ${said(reply)} — ${took}`) : verdict('LOUD', `averi says ${said(reply)}; ${seen}`);
}

function unsettledStack(after: Front, reply: string): LiveVerdict | undefined {
  if (after.settle === 'settled') return undefined;
  if (after.settle === 'not-waited') return NOT_WAITED;
  const left = choosers(after);
  return left.length === 0 ? RAN_OUT : verdict('MISMATCH', `averi says ${said(reply)} — a chooser is still on the stack after the 5 s wait (${left.join(', ')}), well past the ~1.3 s measured`);
}

const noChooserBefore = (f: Front): LiveVerdict | undefined => {
  const up = choosers(f);
  return up.length === 0 ? undefined : verdict('SKIP', `a chooser was on the stack before the calls (${up.join(', ')})`);
};

/** Older records have no HOME read and get a weaker premise. */
function launcherPremise(f: Front, home: HomeRead | undefined): LiveVerdict | undefined {
  if (home === undefined) {
    if (CHOOSER_PACKAGES.has(f.focusedFirst.split('/')[0])) return verdict('SKIP', `not started from the launcher: ${f.focusedFirst} was in front before the calls (no HOME activity read: a package of the platform's chooser)`);
  } else {
    const resolved = homeOf(home);
    if (typeof resolved !== 'string') return verdict('SKIP', resolved.why);
    if (full(f.focusedFirst) !== full(resolved)) return verdict('SKIP', `not started from the launcher: ${f.focusedFirst} was in front before the calls, not the HOME activity ${resolved}`);
  }
  const held = f.records.filter((r) => ofLab(r) || isChooser(r));
  return held.length === 0 ? undefined : verdict('SKIP', `not started from the launcher: the stack holds ${held.join(', ')} before the calls`);
}

export const judgeChooserNamed: FrontJudge = ({ before, after }, [reply]) => {
  const front = after.focusedFirst;
  const up = isChooser(front);
  return noChooserBefore(before) ?? errorReply(reply, up ? `the start raised ${front}, in front` : undefined, `${front} is in front`) ?? chooserNamed(front, up, reply);
};

function chooserNamed(front: string, up: boolean, reply: string): LiveVerdict {
  const app = launchedAs(reply);
  if (app !== LAB) return verdict('MISMATCH', `averi's headline names ${app ?? 'no launch'}, not ${LAB}: ${said(reply)}`);
  const named = chooserSaid(reply);
  if (up && named === front) return verdict('ok', `Launched, the chooser named (${named}), and it is in front`);
  if (up && named === undefined) return verdict('MISMATCH', `averi says ${said(reply)} and names no chooser — ${front} is in front`);
  if (named !== undefined) return verdict('MISMATCH', `averi names the chooser (${named}) — ${front} is in front`);
  return verdict('SKIP', `no chooser raised and none named: ${front} is in front (a preferred activity? \`dumpsys package preferred\`)`);
}

export const judgeOneHandler =
  (cell: string): FrontJudge =>
  ({ after }, [reply], state) => {
    const front = after.focusedFirst;
    const chooserUp = isChooser(front) ? verdict('SKIP', `a chooser for a one-handler link: ${front} is in front`) : undefined;
    const opened = ofLab(front) && state.cell === cell;
    return (
      chooserUp ??
      errorReply(reply, opened ? `the app shows cell ${cell}, ${front} in front` : undefined, `the app shows cell ${state.cell}`) ??
      headlineMismatch(reply, LAB, `${front} is in front, the app shows cell ${state.cell}`) ??
      (!ofLab(front) ? verdict('MISMATCH', `averi says ${said(reply)} — ${front} is in front`)
      : state.cell !== cell ? verdict('MISMATCH', `averi says ${said(reply)} — the app shows cell ${state.cell}, not ${cell}`)
      : verdict('ok', `Launched, no note; ${front} in front, the app shows cell ${cell}`))
    );
  };

export const judgeNamedActivity: FrontJudge = ({ before, after }, [reply]) => {
  const front = after.focusedFirst;
  const up = choosers(after);
  return (
    noChooserBefore(before) ??
    errorReply(reply, ofLab(front) && up.length === 0 ? `${front} is in front, no chooser` : undefined, `${front} is in front`) ??
    unsettledStack(after, reply) ??
    (up.length > 0 ? verdict('MISMATCH', `averi says ${said(reply)} — a chooser is on the stack (${up.join(', ')}): .Twin was not started by name`) : undefined) ??
    headlineMismatch(reply, `${LAB}/.Twin`, `the launch named .Twin, ${front} is in front`) ??
    twinStarted(before, after, reply)
  );
};

/** The lab's main activity is singleTop, so its record count cannot grow here: the check guards a lab that changes. */
function twinStarted(before: Front, after: Front, reply: string): LiveVerdict {
  if (!ofLab(after.focusedFirst)) return verdict('MISMATCH', `averi says ${said(reply)} — ${after.focusedFirst} is in front`);
  const [was, is] = [labRecords(before), labRecords(after)];
  if (is > was + 1) return verdict('MISMATCH', `averi says ${said(reply)} — the lab has ${is} activity records, ${was} before the call: more than one start`);
  return verdict('ok', `Launched .Twin, no note, no chooser; ${after.focusedFirst} in front, the lab's records ${was} → ${is}`);
}

/** A refusal is a MISMATCH, not LOUD: monkey can start the app on this AVD (docs/adr/0041). */
function judgeMonkeyLaunch(after: Front, reply: string, state: LabState): LiveVerdict {
  const front = after.focusedFirst;
  if (isError(reply)) return verdict('MISMATCH', `averi refused the launch (${cut(reply)}) — monkey can start the app from the launcher on this AVD (D73); ${front} is in front`);
  const left = choosers(after);
  return (
    headlineMismatch(reply, LAB, `${front} is in front`) ??
    (front !== LAB_MAIN ? verdict('MISMATCH', `averi says ${said(reply)} — ${front} was mFocusedApp at the first read after it, not ${LAB_MAIN}`) : undefined) ??
    unsettledStack(after, reply) ??
    (left.length > 0 ? verdict('MISMATCH', `averi says ${said(reply)} — a chooser is still on the stack (${left.join(', ')})`) : undefined) ??
    verdict('ok', `Launched, no note; ${LAB_MAIN} in front, no chooser on the stack (the app's cell ${JSON.stringify(state.cell)})`)
  );
}

export const judgeFromLauncher: FrontJudge = ({ home, before, after }, [reply], state) => launcherPremise(before, home) ?? judgeMonkeyLaunch(after, reply, state);

export const judgeOverChooser: FrontJudge = ({ home, before, between: [link], after }, [linkReply, reply], state) => {
  const raised = link === undefined || !isChooser(link.focusedFirst) ? verdict('SKIP', `the link raised no chooser: ${link?.focusedFirst ?? 'nothing read'} was in front after it`) : undefined;
  const named = link !== undefined && (!linkHeldSaid(linkReply) || chooserSaid(linkReply) !== link.focusedFirst) ? verdict('MISMATCH', `the link: averi says ${said(linkReply)} — ${link.focusedFirst} was in front after it`) : undefined;
  return launcherPremise(before, home) ?? raised ?? named ?? judgeMonkeyLaunch(after, reply, state);
};

export interface ChooserCase {
  id: string;
  cell: string;
  says: string;
  platforms: readonly ['android'];
  reads: CaseReads;
  skipFails: true;
  fromLauncher?: true;
  calls: Call[];
  judge: Case['judge'];
}

const START_CELL = 'form-basic';
const LINKED_CELL = 'form-prefilled';
const VIEW = 'android.intent.action.VIEW';
const CHOOSER_READS: CaseReads = { focus: true, late: false };
const base = { platforms: ['android'] as const, reads: CHOOSER_READS, skipFails: true as const };
const monkey: Call = { tool: 'launch_app', args: { appId: LAB } };

export const CHOOSER_CASES: readonly ChooserCase[] = [
  {
    id: 'lc1',
    cell: START_CELL,
    says: 'launch_app with intent VIEW averilab://shared/x and no activity (am start -p): the chooser raised, named under Launched (D55b)',
    ...base,
    calls: [{ tool: 'launch_app', args: { appId: LAB, intent: { action: VIEW, data: 'averilab://shared/x' } } }],
    judge: onFronts(judgeChooserNamed),
  },
  {
    id: 'lc2',
    cell: START_CELL,
    says: `launch_app with intent VIEW averilab://cell/${LINKED_CELL}, one handler: Launched, no note, the cell open`,
    ...base,
    calls: [{ tool: 'launch_app', args: { appId: LAB, intent: { action: VIEW, data: `averilab://cell/${LINKED_CELL}` } } }],
    judge: onFronts(judgeOneHandler(LINKED_CELL)),
  },
  {
    id: 'lc3',
    cell: START_CELL,
    says: 'launch_app with activity .Twin and the two-handler intent (am start -n): no chooser on the stack, no note, the lab in front',
    ...base,
    calls: [{ tool: 'launch_app', args: { appId: LAB, activity: '.Twin', intent: { action: VIEW, data: 'averilab://shared/x' } } }],
    judge: onFronts(judgeNamedActivity),
  },
  {
    id: "lc4'",
    cell: START_CELL,
    says: 'launch_app with no activity (monkey) from the launcher: Launched, the app mFocusedApp (D73)',
    ...base,
    fromLauncher: true,
    calls: [monkey],
    judge: onFronts(judgeFromLauncher),
  },
  {
    id: "lc4''",
    cell: START_CELL,
    says: "open_deep_link averilab://shared/open from the launcher (its chooser), then launch_app with no activity: Launched, the app mFocusedApp, no ResolverActivity left (D73)",
    ...base,
    fromLauncher: true,
    calls: [{ tool: 'open_deep_link', args: { url: 'averilab://shared/open' } }, monkey],
    judge: onFronts(judgeOverChooser),
  },
];
