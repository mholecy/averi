import { execFile } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AndroidAdapter } from '../../src/adapters/android.js';
import { drawnOverStrip } from '../../src/ui-tree/draw-order.js';
import { median } from '../perf/stats.js';
import { hostPaths } from '../release/clean-log.js';
import { boundedExec, detachedExec } from './android-reader.js';
import { STANDING_EXIT } from './batch/standing.js';
import { firstLineOf, messageOf, SUMMARY_MARKER, verdictLine } from './batch/words.js';
import { installedApps } from './installed-apps.js';
import { AndroidLab, LAB_AVDS, pause, type Exec } from './lab-device.js';
import { exitOf, onInterrupt, serialOf, type Judged, type Reading } from './measure-reader.js';
import { keepBetter } from './measure-records.js';
import { LAB_APPS, type LabApp } from './schema.js';

/**
 * Backlog A253's question of `clearText`: may the deletes go in two batched calls? One leg of measure-android.ts:
 *
 *   npm run truth:measure:android -- --leg a253 --serial <lab emulator> [--out <dir>]
 *
 * Per field (FIELDS) and way, REPEAT trials (20 unless set; the go wants 60): the text typed by averi's own
 * AndroidAdapter.typeText, and again when it did not land whole; wiped by its clearText or by batchedWipe's calls; and
 * what the app then holds. Every other pair of trials types
 * TYPED right after the wipe with no read between: a delete that was lost leaves a character before it, a late one
 * takes a character of it. The app's own state is the oracle, never a tree. About 14 minutes at 20 and bounded at 20,
 * both in proportion to REPEAT (60: about 42, at most 60); half of it is the typing.
 *
 * `answer.json` is left in `--out` and kept, scrubbed, in WIPE_RECORDS, a folder for each API level and REPEAT (recordOf).
 *
 * It starts, restarts and wipes no device and installs no app; keys go to the lab apps' fields alone, by averi's
 * adapter and lab-device.ts#AndroidLab. On a Ctrl-C it stops the lab apps and exits 130.
 *
 * Exit 0: safe and worth it (GO); 1 a batched wipe lost a key; 2 refused; 3 it could not tell, or safe and not worth it.
 */
export const WIPE_RECORDS = 'docs/truth/live-records/android-measure';
export const WIPE_REPEAT = 20;
/** The leg's bound at WIPE_REPEAT, in seconds. */
const WIPE_SECS = 1200;
/** The go: trials a field and way with nothing lost, and what the longest wipe (the IBAN) must save. */
export const GO = { trials: 60, savedMs: 200 } as const;
/** The most key codes in one `input keyevent`. */
export const CHUNK = 64;

const [MOVE_END, DEL, FORWARD_DEL] = ['123', '67', '112'];

/** `clearText(count)`'s keys in as few calls as CHUNK allows: MOVE_END and the deletes, then the forward deletes. */
export function batchedWipe(count: number): string[][] {
  if (count <= 0) return [];
  const chunked = (keys: string[]) => Array.from({ length: Math.ceil(keys.length / CHUNK) }, (_, i) => keys.slice(i * CHUNK, (i + 1) * CHUNK));
  return [...chunked([MOVE_END, ...Array<string>(count).fill(DEL)]), ...chunked(Array<string>(count).fill(FORWARD_DEL))];
}

export const TYPED = '42';
/** No text holds a character of TYPED, so that what is left of a wipe is told from what was typed after it. */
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
  /** Whether TYPED followed with no read between. */
  typed: boolean;
  /** The deletes sent, one for each character the field showed. */
  count: number;
  /** How often the text was typed until it stood whole. */
  setups: number;
  ms: number;
  /** What the app held at the end. */
  held: string;
  /** Characters of the text still there: deletes lost. */
  left: number;
  /** Characters of TYPED not there: taken by a late delete. */
  eaten: number;
}

const compact = (s: string): string => s.replace(/[\s\u00A0\u202F]/g, '');
/** What a wipe left of the text, and took of what was typed after it. */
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
/** Unchanged this long, a field's value is its last: a late key comes within it. */
const QUIET_MS = 500;
const VALUE_MS = 4000;
const FOCUS_MS = 1500;
/** Trials that broke off in a row before a field is given up. */
const GIVE_UP = 3;
/** The most times a trial types its text. */
const SETUPS = 3;

/** The trials; `notes` holds what broke off before a wipe and was tried again. */
export type WipeReading = Reading & { notes: string[] };

export async function wipe(g: WipeGround): Promise<WipeReading> {
  const readings: WipeTrial[] = [];
  const notes: string[] = [];
  const missing: string[] = [];
  for (const { field, app, cell, tag, text } of FIELDS) {
    const lab = g.labs[app];
    const now = async () => (await lab.state())?.fields?.[tag];
    /** The field's value once it has not changed for QUIET_MS. */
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
    /** The field's value once it is what was asked for; what it holds instead after VALUE_MS. */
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
    /** The field emptied, by averi's own way. */
    const emptied = async (held: string): Promise<boolean> => {
      if (held === '') return true;
      await g.adapter.clearText(held.length);
      return (await reached((value) => value === '')) === '';
    };
    /** The text typed until the field holds it whole: a character lost here is the typing's, not a wipe's. */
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

/** A run's folder in WIPE_RECORDS: one for each repeat count, so that keepBetter never sets a longer run against a shorter. */
export const recordOf = (device: string, repeat: number): string => `a253-api${/API (\d+)/.exec(device)?.[1] ?? '-unknown'}-r${repeat}`;

/** REPEAT as given: a whole number from 1, WIPE_REPEAT when unset; undefined for anything else. */
export function repeatOf(given: string | undefined): number | undefined {
  if (given === undefined || given === '') return WIPE_REPEAT;
  return /^[1-9]\d{0,2}$/.test(given) ? Number(given) : undefined;
}

export async function wipeMain(o: { serial?: string; out?: string; repeat?: string }): Promise<number> {
  const refused = (said: string): number => {
    console.error(`ERROR ${said} — nothing was done`);
    return STANDING_EXIT.nothingDone;
  };
  if (o.out !== undefined && !isAbsolute(o.out)) return refused(`--out ${o.out} is not an absolute path`);
  const repeat = repeatOf(o.repeat);
  if (repeat === undefined) return refused(`REPEAT=${o.repeat} is no whole number from 1 to 999`);
  let ending = false;
  const [during, atEnd] = [boundedExec(promisify(execFile), 60_000), detachedExec(20_000)];
  const exec: Exec = (file, args) => (ending ? atEnd : during)(file, args);
  const taken = serialOf(o.serial, o.serial === undefined ? (await exec('adb', ['devices'])).stdout : '');
  if ('why' in taken) return refused(taken.why);
  const { serial } = taken;
  const lab = (app: LabApp) => new AndroidLab(serial, { avds: LAB_AVDS, app, exec });
  const labs = { native: lab('native'), 'react-native': lab('react-native') };
  let device: string;
  try {
    device = await labs.native.describe();
    await labs['react-native'].guard();
  } catch (e) {
    return refused(firstLineOf(messageOf(e)));
  }
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const { refusals, warnings } = await installedApps(LAB_APPS, { serial, repo, exec });
  for (const w of warnings) console.error(`WARN ${w}`);
  if (refusals.length > 0) return refused(refusals.join('; '));
  // A folder of its own: all that is in it is kept as the record.
  const out = join(o.out ?? join(tmpdir(), `averi-wipe-${process.pid}`), 'a253');
  mkdirSync(out, { recursive: true });
  const bound = (WIPE_SECS * repeat) / WIPE_REPEAT;
  console.log(`${device}, ${serial}; ${out}; ${repeat} trials a field and way, at most ${Math.ceil(bound / 60)} minutes`);
  const cleanUp = async () => {
    ending = true;
    for (const l of Object.values(labs)) await l.close().catch((e: unknown) => console.error(`WARN the lab app not stopped: ${firstLineOf(messageOf(e))}`));
  };
  onInterrupt(process, cleanUp, (code) => process.exit(code), (line) => console.error(line), 'stopping the lab apps');
  const from = performance.now();
  let line: string;
  try {
    const adapter = new AndroidAdapter({ serial, drawnOverStrip });
    const reading = await wipe({ labs, adapter, repeat, over: () => ending || performance.now() - from > bound * 1000, pause, now: () => performance.now() });
    // Cut short by an interrupt: no record, and the exit is the interrupt's.
    if (ending) return await new Promise<never>(() => undefined);
    const judged = judgeWipe(reading, repeat);
    const answer = { leg: 'a253', device, repeat, secs: Math.round((performance.now() - from) / 1000), judged, ...reading };
    writeFileSync(join(out, 'answer.json'), `${JSON.stringify(answer, null, 1)}\n`);
    const subs = hostPaths({ repo, tmp: tmpdir(), home: homedir(), real: realpathSync }, [[out, '<out>']]);
    const record = join(WIPE_RECORDS, recordOf(device, repeat));
    const kept = keepBetter(out, join(repo, record), subs);
    console.log(`a253: this run's answer is ${join(out, 'answer.json')}; ${'left' in kept ? `${kept.left} in ${record}` : `kept, not committed, as ${join(record, 'answer.json')}`}`);
    line = verdictLine('a253 clearText', judged.verdict, judged.why);
  } catch (e) {
    line = verdictLine('a253 clearText', 'INCONCLUSIVE', `the leg broke off: ${firstLineOf(messageOf(e))}`);
  }
  await cleanUp();
  console.log([SUMMARY_MARKER, device, line, `${SUMMARY_MARKER} end`].join('\n'));
  return exitOf([line]);
}
