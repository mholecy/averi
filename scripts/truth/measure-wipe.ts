import { AndroidAdapter } from '../../src/adapters/android.js';
import { drawnOverStrip } from '../../src/ui-tree/draw-order.js';
import { median } from '../perf/stats.js';
import { refused, runAndroidLeg } from './android-leg.js';
import { firstLineOf, messageOf } from './batch/words.js';
import { pause, type AndroidLab } from './lab-device.js';
import type { Judged, Reading } from './measure-reader.js';
import { LAB_APPS, type LabApp } from './schema.js';

/** Exit 0: safe and worth it; 1 a batched wipe lost a key; 2 refused; 3 it could not tell, or safe and not worth it. */
export const WIPE_REPEAT = 20;
/** In seconds, at WIPE_REPEAT. */
const WIPE_SECS = 1200;
export const GO = { trials: 60, savedMs: 200 } as const;
export const CHUNK = 64;

const [MOVE_END, DEL, FORWARD_DEL] = ['123', '67', '112'];

export function batchedWipe(count: number): string[][] {
  if (count <= 0) return [];
  const chunked = (keys: string[]) => Array.from({ length: Math.ceil(keys.length / CHUNK) }, (_, i) => keys.slice(i * CHUNK, (i + 1) * CHUNK));
  return [...chunked([MOVE_END, ...Array<string>(count).fill(DEL)]), ...chunked(Array<string>(count).fill(FORWARD_DEL))];
}

export const TYPED = '42';
/** No text holds a character of TYPED, so that what a wipe leaves is told from what was typed after it. */
export const FIELDS: readonly { field: string; app: LabApp; cell: string; tag: string; text: string }[] = [
  { field: 'Compose name', app: 'native', cell: 'form-basic', tag: 'name', text: 'JanNovak' },
  { field: 'amount', app: 'native', cell: 'form-format', tag: 'amount', text: '1357986' },
  { field: 'IBAN', app: 'native', cell: 'form-format', tag: 'iban', text: 'SK3111000000198765537551' },
  { field: 'masked PIN', app: 'native', cell: 'form-basic', tag: 'pin', text: '7391' },
  { field: 'React Native', app: 'react-native', cell: 'rn-field', tag: 'N', text: 'Payment' },
];
export type Way = 'per call' | 'batched';

export interface WipeTrial {
  field: string;
  way: Way;
  typed: boolean;
  count: number;
  setups: number;
  ms: number;
  held: string;
  /** Characters of the text still there: deletes lost. */
  left: number;
  /** Characters of TYPED not there: taken by a late delete. */
  eaten: number;
}

export const compact = (s: string): string => s.replace(/[\s\u00A0\u202F]/g, '');
export function toldBy(held: string, typed: boolean): { left: number; eaten: number } {
  const all = [...compact(held)];
  const ours = all.filter((c) => TYPED.includes(c)).length;
  return { left: all.length - ours, eaten: typed ? Math.max(0, TYPED.length - ours) : 0 };
}

export interface WipeGround {
  labs: Record<LabApp, Pick<AndroidLab, 'adb' | 'launch' | 'state' | 'tap'>>;
  adapter: Pick<AndroidAdapter, 'clearText' | 'typeText'>;
  repeat: number;
  over(): boolean;
  pause(ms: number): Promise<unknown>;
  now(): number;
}

const POLL_MS = 100;
/** Unchanged this long, a value is final: a late key comes within it. */
const QUIET_MS = 500;
const VALUE_MS = 4000;
const FOCUS_MS = 1500;
const GIVE_UP = 3;
const SETUPS = 3;

export type WipeReading = Reading & { notes: string[] };

export async function wipe(g: WipeGround): Promise<WipeReading> {
  const readings: WipeTrial[] = [];
  const notes: string[] = [];
  const missing: string[] = [];
  for (const { field, app, cell, tag, text } of FIELDS) {
    const lab = g.labs[app];
    const now = async () => (await lab.state())?.fields?.[tag];
    const settled = async (): Promise<string> => {
      const from = g.now();
      let value = (await now())?.value;
      for (let since = g.now(); g.now() - since < QUIET_MS; ) {
        if (g.now() - from > VALUE_MS) throw new Error('the value does not come to rest');
        await g.pause(POLL_MS);
        const next = (await now())?.value;
        if (next !== value) [value, since] = [next, g.now()];
      }
      if (value === undefined) throw new Error('the app reports no value');
      return value;
    };
    const reached = async (wanted: (value: string) => boolean): Promise<string> => {
      for (const from = g.now(); ; await g.pause(POLL_MS)) {
        const value = (await now())?.value;
        if (value !== undefined && (wanted(value) || g.now() - from > VALUE_MS)) return value;
        if (g.now() - from > VALUE_MS) throw new Error('the app reports no value');
      }
    };
    const fresh = async () => {
      const frame = (await lab.launch(cell)).frames[tag];
      if (frame === undefined) throw new Error('the app reports no frame');
      await lab.tap(frame.x + frame.width / 2, frame.y + frame.height / 2);
      await g.pause(FOCUS_MS);
      if ((await now())?.focused !== true) throw new Error('the tap did not focus it');
    };
    const emptied = async (held: string): Promise<boolean> => {
      if (held === '') return true;
      await g.adapter.clearText(held.length);
      return (await reached((value) => value === '')) === '';
    };
    /** A character lost here is the typing's, not a wipe's. */
    const put = async (): Promise<{ count: number; setups: number }> => {
      let held = '';
      for (let setups = 1; setups <= SETUPS; setups++) {
        await g.adapter.typeText(text);
        held = await reached((value) => compact(value) === text);
        if (compact(held) === text) return { count: held.length, setups };
        if (!(await emptied(held))) throw new Error('the field does not empty');
      }
      throw new Error(`the field holds ${held.length} characters after ${SETUPS} tries, not the text typed`);
    };
    const trial = async (way: Way, typed: boolean, { count, setups }: { count: number; setups: number }): Promise<WipeTrial> => {
      const from = g.now();
      if (way === 'per call') await g.adapter.clearText(count);
      else for (const keys of batchedWipe(count)) await lab.adb('shell', 'input', 'keyevent', ...keys);
      const ms = Math.round(g.now() - from);
      if (typed) await g.adapter.typeText(TYPED);
      const held = await settled();
      return { field, way, typed, count, setups, ms, held, ...toldBy(held, typed) };
    };
    let ready = false;
    let broken = 0;
    for (let i = 0; i < 2 * g.repeat; ) {
      const left = 2 * g.repeat - i;
      if (g.over()) {
        missing.push(`${field}: ${left} trials past the leg's bound`);
        break;
      }
      // Pairs, each way first in turn; every other pair types after the wipe.
      const pair = i >> 1;
      const way: Way = (i % 2 === 0) === (pair % 4 < 2) ? 'per call' : 'batched';
      let wiping = false;
      try {
        if (!ready) await fresh();
        ready = false;
        const setup = await put();
        wiping = true;
        const told = await trial(way, pair % 2 === 1, setup);
        readings.push(told);
        broken = 0;
        i++;
        ready = await emptied(told.held).catch(() => false);
      } catch (e) {
        const said = firstLineOf(messageOf(e));
        ready = false;
        // Before the wipe nothing was measured, so the trial is made again; after it, the wipe may be what broke it.
        if (wiping) i++;
        (wiping ? missing : notes).push(`${field}, ${way}: ${said}`);
        if (++broken < GIVE_UP) continue;
        if (i < 2 * g.repeat) missing.push(`${field}: given up with ${2 * g.repeat - i} trials to go: ${said}`);
        break;
      }
    }
  }
  return { readings, missing, notes };
}

export function judgeWipe({ readings, missing }: Reading, repeat: number): Judged {
  const all = readings as WipeTrial[];
  const of = (field: string, way: Way) => all.filter((t) => t.field === field && t.way === way);
  const bad = (ts: readonly WipeTrial[]) => ts.filter((t) => t.left > 0 || t.eaten > 0);
  const lines = FIELDS.map(({ field }) => {
    const [one, two] = [of(field, 'per call'), of(field, 'batched')];
    const ms = (ts: WipeTrial[]) => (ts.length === 0 ? undefined : Math.round(median(ts.map((t) => t.ms))));
    return { field, bad: bad(two).length, badPerCall: bad(one).length, n: two.length, saved: (ms(one) ?? NaN) - (ms(two) ?? NaN), said: `${field} ${ms(one) ?? '-'} ms per call, ${ms(two) ?? '-'} batched` };
  });
  const lost = lines.filter((l) => l.bad > 0);
  const own = lines.filter((l) => l.badPerCall > 0).map((l) => `${l.field} ${l.badPerCall}`);
  const again = all.filter((t) => t.setups > 1).length;
  const said = `${lines.map((l) => l.said).join('; ')}${own.length === 0 ? '' : `; averi's own way lost or ate keys too: ${own.join(', ')}`}${again === 0 ? '' : `; the text typed again before ${again} trials`}`;
  if (lost.length > 0) return { verdict: 'FAIL', why: `LEAVE it, a batched wipe lost or ate keys: ${lost.map((l) => `${l.field} in ${l.bad} of ${l.n}`).join(', ')}; ${said}` };
  const wanted = 2 * FIELDS.length * repeat;
  if (all.length < wanted || missing.length > 0) return { verdict: 'INCONCLUSIVE', why: `no key lost, ${all.length} of ${wanted} trials read${missing.length === 0 ? '' : `, first missing: ${missing[0]}`}; ${said}` };
  if (repeat < GO.trials) return { verdict: 'INCONCLUSIVE', why: `no key lost in ${repeat} a field and way; the go wants ${GO.trials}: run it again with REPEAT=${GO.trials}; ${said}` };
  const saved = lines.find((l) => l.field === 'IBAN')!.saved;
  if (saved < GO.savedMs) return { verdict: 'WARN', why: `LEAVE it, safe but the IBAN's wipe saves ${saved} ms, under ${GO.savedMs}; ${said}` };
  return { verdict: 'PASS', why: `CHANGE averi, no key lost in ${repeat} a field and way, the IBAN's wipe ${saved} ms shorter; ${said}` };
}

/** One folder for each repeat count, so that keepBetter never sets a longer run against a shorter. */
export const recordOf = (api: string, repeat: number): string => `a253-api${api}-r${repeat}`;

export function repeatOf(given: string | undefined): number | undefined {
  if (given === undefined || given === '') return WIPE_REPEAT;
  return /^[1-9]\d{0,2}$/.test(given) ? Number(given) : undefined;
}

export async function wipeMain(o: { serial?: string; out?: string; repeat?: string }): Promise<number> {
  const repeat = repeatOf(o.repeat);
  if (repeat === undefined) return refused(`REPEAT=${o.repeat} is no whole number from 1 to 999`);
  return runAndroidLeg(
    {
      leg: 'a253',
      label: 'a253 clearText',
      apps: LAB_APPS,
      secs: (WIPE_SECS * repeat) / WIPE_REPEAT,
      size: `${repeat} trials a field and way`,
      record: (api) => recordOf(api, repeat),
      async run({ serial, labs, over }) {
        const reading = await wipe({ labs, adapter: new AndroidAdapter({ serial, drawnOverStrip }), repeat, over, pause, now: () => performance.now() });
        return { judged: judgeWipe(reading, repeat), answer: { repeat, ...reading } };
      },
    },
    o,
  );
}
