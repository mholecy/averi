import { execFile } from 'node:child_process';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { promisify } from 'node:util';
import { AndroidAdapter } from '../../src/adapters/android.js';
import { IDB_HELPER_CALL_END, type IdbHelperCall } from '../../src/adapters/idb.js';
import type { Point, Rect } from '../../src/adapters/types.js';
import { DEFAULT_FOCUS_DELAY_MS } from '../../src/interact/fill.js';
import { iosAdapterFor } from '../../src/mcp/registry.js';
import { drawnOverStrip } from '../../src/ui-tree/draw-order.js';
import { runAndroidLeg } from './android-leg.js';
import { boundedExec } from './android-reader.js';
import { firstLineOf, messageOf } from './batch/words.js';
import { IosLab, pause, type LabDevice } from './lab-device.js';
import type { Judged, Reading } from './measure-reader.js';
import { compact } from './measure-wipe.js';
import type { LabApp, LabState } from './schema.js';

/**
 * Backlog A259: may a fill wait less than src/interact/fill.ts#DEFAULT_FOCUS_DELAY_MS between its focus tap and its
 * first key, with no key lost? Each trial taps an empty field by averi's own adapter, waits, types by it, and compares
 * what the field holds once it has settled. One leg of each platform's measurement:
 *
 *   npm run truth:measure:android -- --leg a259 --serial <lab emulator> [--out <dir>]
 *   ONLY=a259 npm run truth:measure:ios -- --out <dir outside the checkout>
 *
 * The value, the focus and iOS's keyboard are read from the app's own state (schema.ts#LabState), never from a tree;
 * Android's keyboard is averi's own question. On iOS the input is idb's, and only what averi's idb helper served counts:
 * the `idb` command starts slowly, which would lengthen the wait that is measured.
 *
 * A wait passes when no trial at it lost, doubled or reordered a key, or put one into another field; a key that came
 * late has come. 200 ms is recommended only when 100 passes too, for a margin. A field that goes wrong
 * at today's wait tells nothing about the wait: it is named, and none of its trials count. A trial that did not start
 * from the state wanted, or whose tap gave the field no focus at all, does not count and is named.
 *
 * iOS's React Native is left out: its field drops the end of idb's burst after any wait (src/adapters/ios.ts
 * #FIRST_KEY_ALONE_MS), and its app is a long build.
 *
 * On Android exit 0: it can be shorter; 2: refused; 3: leave it, or it could not tell.
 */
export const FOCUS_LEG = 'a259';
/** The leg's bound: past it no trial is begun, and what was read is judged. */
export const FOCUS_SECS = 1800;
export const NOW = DEFAULT_FOCUS_DELAY_MS;
export const SHORTER = [100, 200] as const;
const RECOMMENDED = 200;
export const WAITS: readonly number[] = [...SHORTER, NOW];
/** The trials that count, of a shorter wait and of today's, the control. */
export const WANTED = { shorter: 100, now: 40 } as const;
const wantedAt = (wait: number): number => (wait === NOW ? WANTED.now : WANTED.shorter);
/** The fewest trials of a shorter wait in which a situation counts as met. */
export const SITUATION_LEAST = 15;

/** The keyboard before the tap; `up`: another field has the focus. */
export type Situation = 'down' | 'up';
export interface Field {
  field: string;
  app: LabApp;
  cell: string;
  tag: string;
  /** No character twice, so that one lost is told from one doubled. */
  text: string;
  /** The field that raises the keyboard where no trial before has left it up. */
  from: string;
}
const formFields = (plain: string, formatting: string): Field[] => [
  { field: `${plain} name`, app: 'native', cell: 'form-basic', tag: 'name', text: 'Novak1', from: 'email' },
  { field: `${plain} PIN (secure)`, app: 'native', cell: 'form-basic', tag: 'pin', text: '7391', from: 'email' },
  { field: `${formatting} IBAN (formats itself)`, app: 'native', cell: 'form-format', tag: 'iban', text: 'SK3142', from: 'ibanShown' },
  { field: `${formatting} amount (formats itself)`, app: 'native', cell: 'form-format', tag: 'amount', text: '135798', from: 'ibanShown' },
];
export const ANDROID_FIELDS: readonly Field[] = [
  ...formFields('Compose', 'Compose'),
  { field: 'React Native', app: 'react-native', cell: 'rn-field', tag: 'N', text: 'Pays42', from: 'M' },
];
export const IOS_FIELDS: readonly Field[] = [
  ...formFields('SwiftUI', 'UIKit'),
  { field: 'UIKit password (secure)', app: 'native', cell: 'secure-fields', tag: 'uikit-word', text: 'Geh529', from: 'uikit-dots' },
];

interface Group {
  field: Field;
  situation: Situation;
}
/** Every field in both situations; `up` right after another field of its cell was typed into, which may leave it so. */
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
  /** Some of it came after the typing's return. */
  late: boolean;
  /** What went wrong with the keys; absent when they landed whole. */
  wrong?: string;
}
/** A trial that does not count, and why. */
export interface Uncounted extends Pick<FocusTrial, 'field' | 'situation' | 'wait'> {
  why: string;
}

export interface FocusGround {
  fields: readonly Field[];
  lab(app: LabApp): Pick<LabDevice, 'launch' | 'state'>;
  adapter: { tap(x: number, y: number): Promise<void>; typeText(text: string): Promise<void> };
  /** The keyboard's frame while it is on the screen. */
  keyboard(s: LabState): Promise<Rect | undefined>;
  over(): boolean;
  pause(ms: number): Promise<unknown>;
  now(): number;
}

/** What is wrong with `held` after `text` was typed into an empty field, `strays` the other fields it changed. */
export function wrongWith(text: string, held: string, strays: readonly string[]): string | undefined {
  const got = [...compact(held)];
  const times = (all: readonly string[], c: string) => all.filter((x) => x === c).length;
  const sum = (of: (c: string) => number) => [...new Set([...text])].reduce((n, c) => n + Math.max(0, of(c)), 0);
  const lost = sum((c) => times([...text], c) - times(got, c));
  const doubled = sum((c) => times(got, c) - times([...text], c));
  const other = got.filter((c) => !text.includes(c)).length;
  const said = [
    ...(lost > 0 ? [`${lost} lost`] : []),
    ...(doubled > 0 ? [`${doubled} doubled`] : []),
    ...(other > 0 ? [`${other} not typed`] : []),
    ...(strays.length > 0 ? [`keys in ${strays.join(', ')}`] : []),
  ];
  if (said.length > 0) return said.join(', ');
  return got.join('') === text ? undefined : 'reordered';
}

const POLL_MS = 100;
/** Unchanged this long, a whole value is its last (measure-wipe.ts waits as long). */
const QUIET_MS = 500;
/** A value that is not whole is given this long without a change: a key that comes in it was late. */
const LATE_MS = 3000;
/** The longest a value is waited for, whatever it does. */
const VALUE_MS = 8000;
const RAISE_MS = 5000;
/** After the keyboard is said to be up: its slide, which iOS announces before it begins. */
const REST_MS = 600;
/** Trials of a field and situation in a row that did not count before it is given up. */
const GIVE_UP = 3;

const centre = (r: Rect): Point => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
const within = (p: Point, r: Rect): boolean => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
const frameOf = (s: LabState, tag: string): Rect => {
  const f = s.frames[tag];
  if (f === undefined) throw new Error(`the app reports no frame of ${tag}`);
  return f;
};

interface Screen {
  s: LabState;
  keyboard: Rect | undefined;
}
/** Why the screen is not the one a trial starts from. */
function unfit({ field: { tag }, situation }: Group, { s, keyboard }: Screen): string | undefined {
  const value = s.fields?.[tag]?.value;
  if (value === undefined) return 'the app reports no value';
  if (value !== '') return 'the field is not empty';
  const focused = Object.entries(s.fields!).filter(([, f]) => f.focused).map(([t]) => t);
  if (situation === 'down') return keyboard !== undefined ? 'the keyboard is up' : focused.length > 0 ? `${focused[0]} has the focus` : undefined;
  if (keyboard === undefined) return 'the keyboard is down';
  if (focused.length === 0 || focused.includes(tag)) return 'no other field has the focus';
  return within(centre(frameOf(s, tag)), keyboard) ? 'the keyboard lies over it' : undefined;
}

export interface FocusReading {
  trials: FocusTrial[];
  uncounted: Uncounted[];
  /** The fields and situations given up, each with why. */
  givenUp: string[];
  /** The bound came first. */
  cut: boolean;
}

const nameOf = ({ field, situation }: { field: string; situation: Situation }): string => `${field}, keyboard ${situation}`;
/** The fields that go wrong at today's wait: whatever they do at a shorter one, it is not the wait's. */
const faultyOf = (trials: readonly FocusTrial[]): Set<string> => new Set(trials.filter((t) => t.wait === NOW && t.wrong !== undefined).map((t) => t.field));

/**
 * Rounds over every field and situation, each at every wait that still lacks trials, the waits in turn, until each has
 * those it wants: what is given up is made up for by the others, and a run cut short holds as much of each.
 */
export async function focus(g: FocusGround): Promise<FocusReading> {
  const trials: FocusTrial[] = [];
  const uncounted: Uncounted[] = [];
  const givenUp: string[] = [];
  const failed = new Map<Group, number>();
  let live = groupsOf(g.fields);
  /** The cell in front, when a trial left it so. */
  let front: string | undefined;

  const screen = async (field: Field): Promise<Screen> => {
    const s = await g.lab(field.app).state();
    if (s === undefined) throw new Error('the app reports no state');
    return { s, keyboard: await g.keyboard(s) };
  };
  const stand = async (group: Group): Promise<LabState> => {
    const { field, situation } = group;
    if (situation === 'up' && front === field.cell) {
      const left = await screen(field);
      if (unfit(group, left) === undefined) return left.s;
    }
    front = undefined;
    const launched = await g.lab(field.app).launch(field.cell);
    front = field.cell;
    if (situation === 'up') {
      const from = centre(frameOf(launched, field.from));
      await g.adapter.tap(from.x, from.y);
      for (const since = g.now(); (await screen(field)).keyboard === undefined && g.now() - since < RAISE_MS; ) await g.pause(POLL_MS);
      await g.pause(REST_MS);
    }
    const found = await screen(field);
    const why = unfit(group, found);
    if (why !== undefined) throw new Error(`not the state wanted: ${why}`);
    return found.s;
  };
  const trial = async (group: Group, wait: number): Promise<FocusTrial> => {
    const { app, tag, text, field } = group.field;
    const before = await stand(group);
    const at = centre(frameOf(before, tag));
    await g.adapter.tap(at.x, at.y);
    const tapped = g.now();
    await g.pause(wait);
    const waited = Math.round(g.now() - tapped);
    await g.adapter.typeText(text);
    const told = async () => {
      const s = await g.lab(app).state();
      const held = s?.fields?.[tag]?.value;
      if (s === undefined || held === undefined) throw new Error('the app reports no value after the typing');
      const strays = Object.entries(s.fields!).filter(([t, f]) => t !== tag && f.value !== (before.fields?.[t]?.value ?? '')).map(([t]) => t);
      return { s, held, strays, wrong: wrongWith(text, held, strays), all: JSON.stringify(Object.values(s.fields!).map((f) => f.value)) };
    };
    const typed = g.now();
    const first = await told();
    let last = first;
    for (let since = typed; g.now() - since < (last.wrong === undefined ? QUIET_MS : LATE_MS) && g.now() - typed < VALUE_MS; ) {
      await g.pause(POLL_MS);
      const next = await told();
      if (next.all !== last.all) since = g.now();
      last = next;
    }
    const { s, held, wrong } = last;
    // A touch the app never took: the keys had nowhere to go after any wait.
    const took = held !== '' || s.fields?.[tag]?.focused === true || s.events.slice(before.events.length).some((e) => e.kind === 'focus' && e.tag === tag);
    if (!took) throw new Error('the tap did not focus it');
    return { field, situation: group.situation, wait, waited, held, late: first.all !== last.all, ...(wrong !== undefined && { wrong }) };
  };

  const lacking = (): number[] => {
    const faulty = faultyOf(trials);
    return WAITS.filter((wait) => trials.filter((t) => t.wait === wait && !faulty.has(t.field)).length < wantedAt(wait));
  };
  for (let round = 0, due = lacking(); live.length > 0 && due.length > 0; round++, due = lacking()) {
    // The control wants fewer: every other round.
    const waits = round % 2 === 1 && due.length > 1 ? due.filter((w) => w !== NOW) : due;
    for (let pass = 0; pass < waits.length; pass++) {
      for (const [i, group] of [...live].entries()) {
        if (!live.includes(group)) continue;
        if (g.over()) return { trials, uncounted, givenUp, cut: true };
        const { field, situation } = { field: group.field.field, situation: group.situation };
        const wait = waits[(pass + round + i) % waits.length];
        try {
          const read = await trial(group, wait);
          trials.push(read);
          failed.delete(group);
          if (faultyOf([read]).size > 0) live = live.filter((l) => l.field !== group.field);
        } catch (e) {
          front = undefined;
          const why = firstLineOf(messageOf(e));
          uncounted.push({ field, situation, wait, why });
          const times = (failed.get(group) ?? 0) + 1;
          failed.set(group, times);
          if (times < GIVE_UP) continue;
          live = live.filter((l) => l !== group);
          givenUp.push(`${nameOf({ field, situation })}: ${why}`);
        }
      }
    }
  }
  return { trials, uncounted, givenUp, cut: false };
}

const SITUATIONS: readonly Situation[] = ['down', 'up'];
/** `3/n` as a share: what none seen in `n` trials still leaves possible, at 95 %. */
const possible = (n: number): string => `3 in ${n} (${(300 / n).toFixed(1)} %)`;

/** The verdict, and the trials it rests on. */
export function judgeFocus({ trials, uncounted, givenUp, cut }: FocusReading): Judged & { counted: FocusTrial[] } {
  const faulty = faultyOf(trials);
  const controlled = new Set(trials.filter((t) => t.wait === NOW).map((t) => t.field));
  const counted = trials.filter((t) => controlled.has(t.field) && !faulty.has(t.field));
  const at = (wait: number) => counted.filter((t) => t.wait === wait);
  const wrong = (ts: readonly FocusTrial[]) => ts.filter((t) => t.wrong !== undefined);
  const own = [...faulty].map((field) => {
    const now = trials.filter((t) => t.field === field && t.wait === NOW);
    return `${field} in ${wrong(now).length} of ${now.length} (${wrong(now)[0].wrong})`;
  });
  const uncontrolled = [...new Set(trials.map((t) => t.field))].filter((f) => !controlled.has(f));
  const late = counted.filter((t) => t.late).length;
  const said = [
    ...(cut ? [`PARTIAL, cut at ${FOCUS_SECS / 60} minutes`] : []),
    `wrong ${WAITS.map((w) => `${wrong(at(w)).length} of ${at(w).length} at ${w} ms`).join(', ')}`,
    ...(own.length === 0 ? [] : [`${NOW} ms itself goes wrong, a finding of its own that tells nothing about the wait: ${own.join('; ')}`]),
    ...(uncontrolled.length === 0 ? [] : [`no trial at ${NOW} ms, so not judged: ${uncontrolled.join(', ')}`]),
    ...(givenUp.length === 0 ? [] : [`given up: ${givenUp.join('; ')}`]),
    ...(uncounted.length === 0 ? [] : [`not counted: ${WAITS.map((w) => `${uncounted.filter((u) => u.wait === w).length} at ${w} ms`).join(', ')}`]),
    ...(late === 0 ? [] : [`late but whole: ${late}`]),
  ].join('; ');

  const losses = SHORTER.flatMap((wait) =>
    [...new Set(wrong(at(wait)).map(nameOf))].map((name) => {
      const own = at(wait).filter((t) => nameOf(t) === name);
      return `${wait} ms in ${wrong(own).length} of ${own.length} (${name}: ${wrong(own)[0].wrong})`;
    }),
  );
  if (losses.length > 0) return { verdict: 'WARN', why: `LEAVE it at ${NOW} ms, keys went wrong after ${losses.join('; ')}; ${said}`, counted };
  const short = [
    ...WAITS.filter((w) => at(w).length < wantedAt(w)).map((w) => `${at(w).length} of ${wantedAt(w)} trials at ${w} ms`),
    ...SITUATIONS.flatMap((s) => SHORTER.map((w) => [s, w, at(w).filter((t) => t.situation === s).length] as const))
      .filter(([, , n]) => n < SITUATION_LEAST)
      .map(([s, w, n]) => `${n} of ${SITUATION_LEAST} with the keyboard ${s} at ${w} ms`),
  ];
  if (short.length > 0) return { verdict: 'INCONCLUSIVE', why: `no key went wrong, but only ${short.join(', ')}; ${said}`, counted };
  const chosen = at(RECOMMENDED);
  const fewest = Math.min(...[...new Set(chosen.map(nameOf))].map((name) => chosen.filter((t) => nameOf(t) === name).length));
  const bound = `none in ${chosen.length} still allows ${possible(chosen.length)} over all, and ${possible(fewest)} for one field and situation`;
  return { verdict: 'PASS', why: `the wait can be ${RECOMMENDED} ms: no key went wrong after ${SHORTER.join(' or ')}; ${bound}; ${said}`, counted };
}

/** The verdict and the answer.json: `readings` holds what counts alone, for measure-records.ts#keepBetter counts them. */
export async function focusAnswer(g: FocusGround) {
  const reading = await focus(g);
  const { counted, ...judged } = judgeFocus(reading);
  const { trials, ...rest } = reading;
  const missing = judged.verdict === 'INCONCLUSIVE' ? [judged.why.split(';')[0]] : [];
  return { judged, answer: { missing, ...rest, readings: counted, notJudged: trials.filter((t) => !counted.includes(t)) } satisfies Reading & Record<string, unknown> };
}

export const focusMain = (o: { serial?: string; out?: string }): Promise<number> =>
  runAndroidLeg(
    {
      leg: FOCUS_LEG,
      label: 'a259 focus delay',
      apps: ['native', 'react-native'],
      secs: FOCUS_SECS,
      size: `${WANTED.shorter} trials at each of ${SHORTER.join(' and ')} ms and ${WANTED.now} at ${NOW}, about 17 minutes`,
      record: (api) => `${FOCUS_LEG}-api${api}`,
      run({ serial, labs, over }) {
        const adapter = new AndroidAdapter({ serial, drawnOverStrip });
        const keyboard = async () => {
          const k = await adapter.keyboard.state();
          if (k.state === 'unknown') throw new Error('whether the keyboard is up is not known');
          return k.state === 'shown' ? k.frame : undefined;
        };
        return focusAnswer({ fields: ANDROID_FIELDS, lab: (app) => labs[app], adapter, keyboard, over, pause, now: () => performance.now() });
      },
    },
    o,
  );

/** `act`, which throws unless averi's idb helper served it. */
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

/** The time idb's helper is given to come up. */
const HELPER_MS = 5000;

/** The leg on a simulator (measure-ios.ts): `said` its answer, `missing` why it is not whole. */
export async function iosFocus(udid: string): Promise<{ leg: string; question: string; missing: string[]; said: string }> {
  // Bounded, or one simctl call that hangs would cost every trial read.
  const lab = new IosLab(udid, { exec: boundedExec(promisify(execFile), 60_000) });
  const adapter = iosAdapterFor(udid, 'idb');
  try {
    const from = performance.now();
    // Starts the helper; a first read that fails costs nothing, each trial says who served it.
    await adapter.uiTree().catch(() => undefined);
    await pause(HELPER_MS);
    const { judged, answer } = await focusAnswer({
      fields: IOS_FIELDS,
      lab: () => lab,
      adapter: { tap: (x, y) => byHelper(() => adapter.tap(x, y)), typeText: (text) => byHelper(() => adapter.typeText(text)) },
      keyboard: async (s) => (s.keyboard?.visible === true ? s.keyboard.frame : undefined),
      over: () => performance.now() - from > FOCUS_SECS * 1000,
      pause,
      now: () => performance.now(),
    });
    return { leg: FOCUS_LEG, question: "May a fill wait less than 350 ms between its focus tap and its first key? (idb's input; the values are the app's own, no tree is read)", said: judged.why, ...answer };
  } finally {
    await adapter.dispose();
    await lab.close();
  }
}
