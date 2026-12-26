import { execFile } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { promisify } from 'node:util';
import { IDB_HELPER_CALL_END, type IdbHelperCall } from '../../src/adapters/idb.js';
import type { DeviceAdapter, Point, Rect } from '../../src/adapters/types.js';
import { DEFAULT_FOCUS_DELAY_MS } from '../../src/interact/fill.js';
import { defaultFactory, iosAdapterFor } from '../../src/mcp/registry.js';
import { runAndroidLeg } from './android-leg.js';
import { boundedExec } from './android-reader.js';
import { firstLineOf, messageOf } from './batch/words.js';
import { IosLab, pause, type LabDevice } from './lab-device.js';
import { HELPER_MS } from './measure-pair.js';
import type { Judged, Reading } from './measure-reader.js';
import { compact } from './measure-wipe.js';
import type { LabApp, LabState } from './schema.js';

/**
 * iOS's React Native is left out: its field drops the end of some of idb's bursts
 * (src/adapters/ios.ts#FIRST_KEY_ALONE_MS).
 */
export const FOCUS_LEG = 'a259';
export const FOCUS_SECS = 1800;
export const CONTROL = DEFAULT_FOCUS_DELAY_MS;
const SHORTER = [100, 200] as const;
const RECOMMENDED = 200;
export const WAITS: readonly number[] = [...SHORTER, CONTROL];
export const WANTED: Readonly<Record<number, number>> = { 100: 100, 200: 100, [CONTROL]: 40 };
/** Wanted at each shorter wait of a leg its bound cut short. */
const CUT_LEAST = 60;
/** Trials of a shorter wait for a situation to count as met. */
export const SITUATION_LEAST = 15;
/** A longer overrun would excuse the wait asked for. */
const WAIT_SLACK_MS = 30;

/** The keyboard before the tap; `up`: another field has the focus. */
export type Situation = 'down' | 'up';
const SITUATIONS: readonly Situation[] = ['down', 'up'];
const KINDS = ['plain', 'secure', 'self-formatting'] as const;
export interface Field {
  field: string;
  kind: (typeof KINDS)[number];
  app: LabApp;
  cell: string;
  tag: string;
  /** No character twice, so that one lost is told from one doubled. */
  text: string;
  /** The field tapped to raise the keyboard. */
  from: string;
}
const formFields = (plain: string, formatting: string): Field[] => [
  { field: `${plain} name`, kind: 'plain', app: 'native', cell: 'form-basic', tag: 'name', text: 'Novak1', from: 'email' },
  { field: `${plain} PIN`, kind: 'secure', app: 'native', cell: 'form-basic', tag: 'pin', text: '7391', from: 'email' },
  { field: `${formatting} IBAN`, kind: 'self-formatting', app: 'native', cell: 'form-format', tag: 'iban', text: 'SK3142', from: 'ibanShown' },
  { field: `${formatting} amount`, kind: 'self-formatting', app: 'native', cell: 'form-format', tag: 'amount', text: '135798', from: 'ibanShown' },
];
export const ANDROID_FIELDS: readonly Field[] = [
  ...formFields('Compose', 'Compose'),
  { field: 'React Native', kind: 'plain', app: 'react-native', cell: 'rn-field', tag: 'N', text: 'Pays42', from: 'M' },
];
export const IOS_FIELDS: readonly Field[] = [
  ...formFields('SwiftUI', 'UIKit'),
  { field: 'UIKit password', kind: 'secure', app: 'native', cell: 'secure-fields', tag: 'uikit-word', text: 'Geh529', from: 'uikit-dots' },
];

type Group = { field: Field; situation: Situation };
export function groupsOf(fields: readonly Field[]): Group[] {
  return [...new Set(fields.map((f) => f.cell))].flatMap((cell) => {
    const own = fields.filter((f) => f.cell === cell);
    return own.flatMap((field, i): Group[] => [
      { field, situation: 'down' },
      { field: own[(i + 1) % own.length], situation: 'up' },
    ]);
  });
}

export interface FocusTrial {
  field: string;
  situation: Situation;
  wait: number;
  /** From the tap's return to the typing's call, in ms. */
  waited: number;
  held: string;
  late: boolean;
  /** The field had the focus, or a key. */
  took: boolean;
  touched: boolean;
  wrong?: string;
}
type At = Pick<FocusTrial, 'field' | 'situation' | 'wait'>;
export type Uncounted = At & Partial<FocusTrial> & { why: string };

export interface FocusGround {
  fields: readonly Field[];
  lab(app: LabApp): Pick<LabDevice, 'launch' | 'state'>;
  adapter: Pick<DeviceAdapter, 'uiTree' | 'tap' | 'typeText'>;
  keyboard(s: LabState): Promise<Rect | undefined>;
  /**
   * Android: `input text` ends the touch mode, and a window opened out of it focuses its first field and raises the
   * keyboard. A touch before the launch keeps the keyboard down.
   */
  keysEndTouch?: boolean;
  over(): boolean;
  pause(ms: number): Promise<unknown>;
  now(): number;
}

const STRAYS = 'keys in ';
export function wrongWith(text: string, held: string, strays: readonly string[]): string | undefined {
  const got = [...compact(held)];
  const times = (all: readonly string[], c: string) => all.filter((x) => x === c).length;
  const sum = (of: (c: string) => number) => [...new Set([...text])].reduce((n, c) => n + Math.max(0, of(c)), 0);
  const wrong = {
    lost: sum((c) => times([...text], c) - times(got, c)),
    doubled: sum((c) => times(got, c) - times([...text], c)),
    'not typed': got.filter((c) => !text.includes(c)).length,
  };
  const said = Object.entries(wrong).filter(([, n]) => n > 0).map(([what, n]) => `${n} ${what}`);
  if (strays.length > 0) said.push(`${STRAYS}${strays.join(', ')}`);
  if (said.length > 0) return said.join(', ');
  return got.join('') === text ? undefined : 'reordered';
}

const POLL_MS = 100;
/** Unchanged this long, a whole value is final. */
const QUIET_MS = 500;
/** Unchanged this long, a value that is not whole is final: a key that comes in it was late. */
const LATE_MS = 3000;
const VALUE_MS = 8000;
/** iOS announces the keyboard before it moves, hence the rest after it. */
const [RAISE_MS, REST_MS] = [5000, 600];
/** This many failures in a row spanning this long, so that an outage of seconds passes. */
const [GIVE_UP, GIVE_UP_MS] = [3, 60_000];
const RECOVER_MS = 5000;

const centreOf = (s: LabState, tag: string): Point => {
  const r = s.frames[tag];
  if (r === undefined) throw new Error(`the app reports no frame of ${tag}`);
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
};

function unfit({ field: { tag }, situation }: Group, { s, keyboard }: { s: LabState; keyboard: Rect | undefined }): string | undefined {
  const value = s.fields?.[tag]?.value;
  if (value === undefined) return 'the app reports no value';
  if (value !== '') return 'the field is not empty';
  const focused = Object.entries(s.fields!).filter(([, f]) => f.focused).map(([t]) => t);
  if (situation === 'down') return keyboard !== undefined ? 'the keyboard is up' : focused.length > 0 ? `${focused[0]} has the focus` : undefined;
  if (keyboard === undefined) return 'the keyboard is down';
  if (focused.length === 0 || focused.includes(tag)) return 'no other field has the focus';
  return centreOf(s, tag).y >= keyboard.y ? 'the keyboard lies over it' : undefined;
}
const WRONG_START = 'not the state wanted: ';
const NO_TOUCH = 'no touch arrived';

const lackingKinds = (groups: readonly Group[]): string[] =>
  SITUATIONS.flatMap((s) => KINDS.filter((k) => !groups.some((g) => g.field.kind === k && g.situation === s)).map((k) => `no ${k} field with the keyboard ${s}`));
const isOf = ({ field, situation }: Group, at: Pick<At, 'field' | 'situation'>): boolean => field.field === at.field && situation === at.situation;
const left = (fields: readonly Field[], givenUp: readonly At[]): Group[] => groupsOf(fields).filter((g) => !givenUp.some((u) => isOf(g, u)));

export interface FocusReading {
  trials: FocusTrial[];
  uncounted: Uncounted[];
  givenUp: (At & { why: string })[];
  cut: boolean;
}

export async function focus(g: FocusGround, kept: (r: FocusReading) => void = () => undefined): Promise<FocusReading> {
  const reading: FocusReading = { trials: [], uncounted: [], givenUp: [], cut: true };
  const { trials, uncounted, givenUp } = reading;
  const failed = new Map<Group, { times: number; since: number }>();
  const proven = new Set<Group>();
  let live = groupsOf(g.fields);
  let front: string | undefined;
  let typedAt: Point | undefined;

  const screen = async (field: Field) => {
    const s = await g.lab(field.app).state();
    if (s === undefined) throw new Error('the app reports no state');
    return { s, keyboard: await g.keyboard(s) };
  };
  const stand = async (group: Group): Promise<LabState> => {
    const { field, situation } = group;
    if (situation === 'down' || front !== field.cell || unfit(group, await screen(field)) !== undefined) {
      const launch = async () => {
        front = undefined;
        const s = await g.lab(field.app).launch(field.cell);
        front = field.cell;
        return s;
      };
      // The app is stopped next, so a touch there does no harm.
      if (g.keysEndTouch === true && front !== undefined && typedAt !== undefined) await g.adapter.tap(typedAt.x, typedAt.y);
      let launched = await launch();
      if (g.keysEndTouch === true && situation === 'down' && (await screen(field)).keyboard !== undefined) {
        const at = centreOf(launched, field.tag);
        await g.adapter.tap(at.x, at.y);
        launched = await launch();
      }
      if (situation === 'up') {
        const from = centreOf(launched, field.from);
        await g.adapter.tap(from.x, from.y);
        for (const since = g.now(); (await screen(field)).keyboard === undefined && g.now() - since < RAISE_MS; ) await g.pause(POLL_MS);
        await g.pause(REST_MS);
      }
    }
    // As a fill finds its field: the read may disturb the app the tap goes to.
    await g.adapter.uiTree();
    const found = await screen(field);
    const why = unfit(group, found);
    if (why !== undefined) throw new Error(`${WRONG_START}${why}`);
    return found.s;
  };
  const trial = async (group: Group, wait: number): Promise<{ read: FocusTrial; why?: string }> => {
    const { app, tag, text, field } = group.field;
    const before = await stand(group);
    const at = centreOf(before, tag);
    await g.adapter.tap(at.x, at.y);
    typedAt = at;
    const tapped = g.now();
    await g.pause(wait);
    const waited = Math.round(g.now() - tapped);
    if (waited > wait + WAIT_SLACK_MS) throw new Error(`waited ${waited} ms for ${wait}`);
    const failure = await g.adapter.typeText(text).then(() => undefined, (e: unknown) => firstLineOf(messageOf(e)));
    const touches = (s: LabState) => s.events.filter((e) => e.kind === 'touch').length;
    let [took, touched] = [false, false];
    const told = async () => {
      const s = await g.lab(app).state();
      if (s === undefined) return undefined;
      const held = s.fields?.[tag]?.value;
      const strays = Object.entries(s.fields ?? {}).filter(([t, f]) => t !== tag && f.value !== (before.fields?.[t]?.value ?? '')).map(([t]) => t);
      took ||= (held ?? '') !== '' || s.fields?.[tag]?.focused === true || s.events.slice(before.events.length).some((e) => e.kind === 'focus' && e.tag === tag);
      touched ||= touches(s) > touches(before);
      return { held: held ?? '', wrong: held === undefined && strays.length === 0 ? 'no value after the typing' : wrongWith(text, held ?? '', strays) };
    };
    const typed = g.now();
    let last = await told();
    let [first, seen] = [last, last];
    for (let since = typed; (last === undefined || g.now() - since < (last.wrong === undefined ? QUIET_MS : LATE_MS)) && g.now() - typed < VALUE_MS; ) {
      await g.pause(POLL_MS);
      const next = await told();
      if (next?.held !== last?.held || next?.wrong !== last?.wrong) since = g.now();
      last = next;
      first ??= next;
      seen = next ?? seen;
    }
    const { held, wrong } = seen ?? { held: '', wrong: undefined };
    const read = { field, situation: group.situation, wait, waited, held, late: seen !== undefined && first?.held !== held, took, touched, ...(wrong !== undefined && { wrong }) };
    // A focus or a key proves the tap, whatever the touch log says.
    const why = last !== undefined && !touched && !took ? NO_TOUCH : (failure ?? (last === undefined ? 'the app reports no state after the typing' : undefined));
    return { read, why };
  };
  const attempt = async (group: Group, wait: number): Promise<void> => {
    const at = { field: group.field.field, situation: group.situation, wait };
    let why: string | undefined;
    try {
      const { read, ...made } = await trial(group, wait);
      why = made.why;
      if (read.took) proven.add(group);
      if (!proven.has(group)) why ??= 'no tap focused it';
      if (why === undefined) trials.push(read);
      // Keys in another field are wrong, whatever else failed.
      else if (why !== NO_TOUCH && read.wrong?.includes(STRAYS) === true) trials.push({ ...read, wrong: `${read.wrong} (${why})` });
      else uncounted.push({ ...read, why });
    } catch (e) {
      why = firstLineOf(messageOf(e));
      uncounted.push({ ...at, why });
    }
    if (why === undefined) failed.delete(group);
    else {
      front = undefined;
      const { times, since } = failed.get(group) ?? { times: 0, since: g.now() };
      failed.set(group, { times: times + 1, since });
      if (times + 1 >= GIVE_UP && g.now() - since >= GIVE_UP_MS) {
        live = live.filter((l) => l !== group);
        givenUp.push({ ...at, why });
      }
    }
    kept(structuredClone(reading));
    if (why !== undefined) await g.pause(RECOVER_MS);
  };
  const ended = () => g.over() || lackingKinds(live).length > 0;

  for (const group of live) while (live.includes(group) && !proven.has(group) && !ended()) await attempt(group, CONTROL);
  const lacking = () => WAITS.filter((wait) => trials.filter((t) => t.wait === wait).length < WANTED[wait]);
  for (let round = 0, due = lacking(); !ended() && due.length > 0; round++, due = lacking()) {
    const waits = round % 2 === 1 && due.length > 1 ? due.filter((w) => w !== CONTROL) : due;
    for (let pass = 0; pass < waits.length; pass++) {
      for (const [i, group] of live.entries()) {
        if (ended()) return reading;
        await attempt(group, waits[(pass + round + i) % waits.length]);
      }
    }
  }
  return { ...reading, cut: lacking().length > 0 };
}

const nameOf = ({ field, situation }: Pick<FocusTrial, 'field' | 'situation'>): string => `${field}, keyboard ${situation}`;

export function judgeFocus({ trials, uncounted, givenUp, cut }: FocusReading, fields: readonly Field[]): Judged {
  const at = (wait: number, among: readonly FocusTrial[] = trials) => among.filter((t) => t.wait === wait);
  const wrong = (ts: readonly FocusTrial[]) => ts.filter((t) => t.wrong !== undefined);
  const share = (ts: readonly FocusTrial[]) => `${wrong(ts).length} of ${ts.length}`;
  const shares = (ts: readonly FocusTrial[]) => WAITS.map((w) => `${share(at(w, ts))} at ${w} ms`).join(', ');
  const byField = (us: readonly Uncounted[]) => [...new Set(us.map((u) => u.field))].map((f) => `${f} ${us.filter((u) => u.field === f).length}`).join(', ');
  const listed = (label: string, said: string) => (said === '' ? [] : [`${label}${said}`]);
  const typed = uncounted.filter((u) => u.waited !== undefined);
  const started = uncounted.filter((u) => u.waited === undefined);
  const said = [
    `wrong ${shares(trials)}`,
    `longest real wait ${WAITS.map((w) => Math.max(0, ...at(w).map((t) => t.waited))).join(', ').replace(/, (\d+)$/, ' and $1')} ms`,
    ...listed(`${CONTROL} ms goes wrong too: `, [...new Set(wrong(at(CONTROL)).map((t) => t.field))].map((f) => `${f} ${shares(trials.filter((t) => t.field === f))}`).join('; ')),
    ...listed('given up: ', givenUp.map((u) => `${nameOf(u)}: ${u.why}`).join('; ')),
    ...listed('not counted for a wrong start: ', byField(started.filter((u) => u.why.startsWith(WRONG_START)))),
    ...listed('not counted for another reason: ', byField(started.filter((u) => !u.why.startsWith(WRONG_START)))),
    ...[...new Set(typed.map((u) => u.why))].map((why) => `not counted, ${why}: ${WAITS.map((w) => `${typed.filter((u) => u.why === why && u.wait === w).length} at ${w} ms`).join(', ')}`),
    ...listed('late but whole: ', String(trials.filter((t) => t.late && t.wrong === undefined).length || '')),
  ].join('; ');

  const met = left(fields, givenUp)
    .map((group) => ({ ...group, trials: trials.filter((t) => isOf(group, t)) }))
    .filter((m) => SHORTER.every((w) => at(w, m.trials).length > 0));
  const names = [...new Set(met.map((m) => m.field))].map((f) => `${f.field} (${SITUATIONS.filter((s) => met.some((m) => m.field === f && m.situation === s)).join(', ')})`);
  const gone = lackingKinds(left(fields, givenUp));
  const partial = cut ? `PARTIAL, ${gone.length > 0 ? `stopped with ${gone.join(' and ')} left` : 'not every trial was made'}: ` : '';
  const verdict = (v: Judged['verdict'], why: string): Judged => ({ verdict: v, why: `${givenUp.length === 0 ? '' : `for ${names.join(', ') || 'no field'} only: `}${partial}${why}; ${said}` });

  const losses = SHORTER.flatMap((wait) =>
    [...new Set(wrong(at(wait)).map(nameOf))].map((name) => {
      const its = at(wait).filter((t) => nameOf(t) === name);
      return `${wait} ms in ${share(its)} (${name}: ${wrong(its)[0].wrong})`;
    }),
  );
  if (losses.length > 0) return verdict('WARN', `LEAVE it at ${CONTROL} ms, keys went wrong after ${losses.join('; ')}`);
  const wanted = (w: number) => (!cut ? WANTED[w] : w === CONTROL ? 0 : CUT_LEAST);
  const times = (w: number, s: Situation) => at(w).filter((t) => t.situation === s).length;
  const short = [
    ...WAITS.filter((w) => at(w).length < wanted(w)).map((w) => `${at(w).length} of ${wanted(w)} trials at ${w} ms`),
    ...SITUATIONS.flatMap((s) => SHORTER.filter((w) => times(w, s) < SITUATION_LEAST).map((w) => `${times(w, s)} of ${SITUATION_LEAST} with the keyboard ${s} at ${w} ms`)),
    ...lackingKinds(met),
  ];
  if (short.length > 0) return verdict('INCONCLUSIVE', `no key went wrong, but only ${short.join(', ')}`);
  // The rule of three: what none seen in `n` trials still leaves possible, at 95 %.
  const possible = (n: number) => `3 in ${n} (${(300 / n).toFixed(1)} %)`;
  const [all, fewest] = [at(RECOMMENDED).length, Math.min(...met.map((m) => at(RECOMMENDED, m.trials).length))];
  return verdict('PASS', `the wait can be ${RECOMMENDED} ms: no key went wrong after ${SHORTER.join(' or ')}; none in ${all} still allows ${possible(all)} over all, and ${possible(fewest)} for one field and situation`);
}

const answerOf = ({ trials, ...rest }: FocusReading, fields: readonly Field[]) => {
  const judged = judgeFocus({ trials, ...rest }, fields);
  const missing = judged.verdict === 'INCONCLUSIVE' ? [judged.why.split(';')[0]] : [];
  return { judged, answer: { missing, ...rest, readings: trials } satisfies Reading & Record<string, unknown> };
};
export const focusAnswer = async (g: FocusGround, kept: (a: ReturnType<typeof answerOf>) => void = () => undefined) =>
  answerOf(await focus(g, (r) => kept(answerOf(r, g.fields))), g.fields);

export const focusMain = (o: { serial?: string; out?: string }): Promise<number> =>
  runAndroidLeg(
    {
      leg: FOCUS_LEG,
      label: 'a259 focus delay',
      apps: ['native', 'react-native'],
      secs: FOCUS_SECS,
      size: `${WAITS.map((w) => `${WANTED[w]} trials at ${w} ms`).join(', ')}, about 22 minutes`,
      record: (api) => `${FOCUS_LEG}-api${api}`,
      async run({ serial, labs, over, kept }) {
        const adapter = defaultFactory('android', serial);
        const keyboard = async () => {
          const k = await adapter.keyboard!.state();
          if (k.state === 'unknown') throw new Error('whether the keyboard is up is not known');
          return k.state === 'shown' ? k.frame : undefined;
        };
        try {
          return await focusAnswer({ fields: ANDROID_FIELDS, lab: (app) => labs[app], adapter, keyboard, keysEndTouch: true, over, pause, now: () => performance.now() }, kept);
        } finally {
          await adapter.dispose?.();
        }
      },
    },
    o,
  );

/** The `idb` command starts slowly, which would lengthen the wait measured. */
export async function byHelper(act: () => Promise<void>): Promise<void> {
  let served = false;
  const heard = (call: unknown) => void (served ||= (call as IdbHelperCall).ok === true);
  subscribe(IDB_HELPER_CALL_END.name, heard);
  try {
    await act();
  } finally {
    unsubscribe(IDB_HELPER_CALL_END.name, heard);
  }
  if (!served) throw new Error("the `idb` command served it, not averi's helper");
}

export async function iosFocus(udid: string, kept: (answer: object) => void): Promise<{ leg: string; question: string; missing: string[]; said: string }> {
  // Bounded: a simctl call that hangs must not cost the trials after it.
  const lab = new IosLab(udid, { exec: boundedExec(promisify(execFile), 60_000) });
  const adapter = iosAdapterFor(udid, 'idb');
  const question = `May a fill wait less than ${CONTROL} ms between its focus tap and its first key? (idb's input; the values are the app's own, no tree's)`;
  const told = ({ judged, answer }: Awaited<ReturnType<typeof focusAnswer>>) => ({ leg: FOCUS_LEG, question, said: judged.why, ...answer });
  try {
    const from = performance.now();
    // Starts the helper.
    await adapter.uiTree().catch(() => undefined);
    await pause(HELPER_MS);
    const ground: FocusGround = {
      fields: IOS_FIELDS,
      lab: () => lab,
      adapter: { uiTree: () => adapter.uiTree(), tap: (x, y) => byHelper(() => adapter.tap(x, y)), typeText: (text) => byHelper(() => adapter.typeText(text)) },
      keyboard: async (s) => (s.keyboard?.visible === true ? s.keyboard.frame : undefined),
      over: () => performance.now() - from > FOCUS_SECS * 1000,
      pause,
      now: () => performance.now(),
    };
    return told(await focusAnswer(ground, (a) => kept(told(a))));
  } finally {
    await adapter.dispose();
    await lab.close();
  }
}
