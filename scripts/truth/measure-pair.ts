import { createHash } from 'node:crypto';
import { iosAdapterFor } from '../../src/mcp/registry.js';
import { AndroidAdapter } from '../../src/adapters/android.js';
import { DISPLAYS_ARGV, parseStatusBand } from '../../src/adapters/android-wm.js';
import type { Point, RawImage, Rect, ScreenCapture } from '../../src/adapters/types.js';
import { drawnOverStrip } from '../../src/ui-tree/draw-order.js';
import { pngRegion } from '../../src/verify/capture.js';
import { decodePng } from '../../src/verify/png.js';
import { runAndroidLeg } from './android-leg.js';
import { firstLineOf, messageOf } from './batch/words.js';
import { LAB_APP, pause, type AndroidLab, type IosLab } from './lab-device.js';
import type { Reading } from './measure-reader.js';
import { GO, informativeOf, judgePair, seenOf, type Frame, type PairTrial } from './pair-replay.js';
import type { LabState } from './schema.js';

/**
 * iOS is tapped by idb's helper: the `idb` command returns too long after its tap, and the motion's first part would be
 * missed.
 */
export const PAIR_LEG = 'a253-pair';
export const PAIR_SECS = 1200;
const PROOF_MS = 400;
const PROOFS = 3;
const TRIALS = 15;
const EXTRA = 3;
const GIVE_UP = 3;

export interface Hands {
  launch(cell: string): Promise<LabState>;
  state(): Promise<LabState | undefined>;
  stop(): Promise<unknown>;
  start(cell: string): Promise<unknown>;
  tap(at: Point): Promise<unknown>;
  swipe(from: Point, to: Point, ms: number): Promise<unknown>;
  back(): Promise<unknown>;
}
export interface PairGround {
  hands: Hands;
  capture(): Promise<ScreenCapture>;
  /** In the tree's units. */
  statusBand: number;
  motions: readonly Motion[];
  over(): boolean;
  pause(ms: number): Promise<unknown>;
  now(): number;
}

type Doing = Pick<PairGround, 'hands' | 'pause' | 'now'>;
export interface Motion {
  motion: string;
  cell: string;
  /** Its own length and a rest over pair-replay.ts#REST_MS. */
  ms: number;
  /** `step` counts the motions on one screen, 0 the first after a launch. */
  start(d: Doing, s: LabState, step: number): Promise<unknown>;
  element(s: LabState, step: number): Rect;
  /** Its targets move, so the app is asked for them again after each trial. */
  moves?: true;
}

const frameOf = (s: LabState, tag: string): Rect => {
  const f = s.frames[tag];
  if (f === undefined) throw new Error(`the app reports no frame of ${tag}`);
  return f;
};
const centre = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const middle = (r: Rect): Rect => ({ x: r.x + r.width * 0.3, y: r.y + r.height * 0.4, width: r.width * 0.4, height: r.height * 0.2 });
const tapOn = (tag: string) => (d: Doing, s: LabState) => d.hands.tap(centre(frameOf(s, tag)));
const inTurn = <T>(first: T, then: T, step: number): T => (step % 2 === 0 ? first : then);

const START_MS = 10_000;
async function until(d: Doing, what: string, there: (s: LabState) => boolean): Promise<void> {
  for (const from = d.now(); d.now() - from < START_MS; await d.pause(20)) {
    const s = await d.hands.state();
    if (s !== undefined && there(s)) return;
  }
  throw new Error(`no ${what} within ${START_MS / 1000} s`);
}

function fling(motion: string, cell: string, view: string, axis: 'x' | 'y', o: { from: number; to: number; ms: number }): Motion {
  const clip = (s: LabState): Rect => {
    const v = s.scrollViews?.[view];
    if (v === undefined) throw new Error(`the app reports no scroll view ${view}`);
    return v;
  };
  return {
    motion,
    cell,
    ms: 4000,
    start(d, s, step) {
      const v = clip(s);
      const at = (share: number): Point => (axis === 'y' ? { x: v.x + v.width / 2, y: v.y + v.height * share } : { x: v.x + v.width * share, y: v.y + v.height / 2 });
      return d.hands.swipe(at(inTurn(o.from, o.to, step)), at(inTurn(o.to, o.from, step)), o.ms);
    },
    element: (s) => middle(clip(s)),
  };
}

const HOME_MS = 1000;
const LAUNCH: Motion = {
  motion: 'launch',
  cell: 'open',
  ms: 4000,
  async start(d) {
    await d.hands.stop();
    await d.pause(HOME_MS);
    await d.hands.start('open');
  },
  element: (s) => frameOf(s, 'A'),
};
const SHEET: Motion = {
  motion: 'sheet',
  // Launched with its sheet up: a row takes it down, the field raises it again.
  cell: 'form-picker',
  ms: 3000,
  start: (d, s, step) => inTurn(tapOn('row.AT'), tapOn('country'), step)(d, s),
  element: (s, step) => frameOf(s, inTurn('country', 'row.AT', step)),
};
const SPINNER: Motion = {
  motion: 'spinner',
  cell: 'held-no-spinner',
  // The spinner's own 4 s (fixtures/apps/cells/held.json), then its text at rest.
  ms: 6000,
  async start(d) {
    await d.hands.launch('held-no-spinner');
    await until(d, 'spinner', (s) => s.events.some((e) => e.kind === 'phase' && e.tag === 'spinner'));
  },
  element: (s) => middle(s.screen),
};

/** The keyboard is up when the cell is launched. */
const keyboard = (cell: string, lower: Motion['start']): Motion => ({
  motion: 'keyboard',
  cell,
  ms: 3000,
  start: (d, s, step) => inTurn(lower, tapOn('postcode'), step)(d, s, step),
  // A field the keyboard lies on.
  element: (s) => frameOf(s, 'ks'),
});

export const ANDROID_MOTIONS: readonly Motion[] = [
  LAUNCH,
  SHEET,
  keyboard('form-keyboard', (d) => d.hands.back()),
  { motion: 'slide', cell: 'keypad-slide', ms: 2500, start: tapOn('5'), element: (s) => frameOf(s, '5'), moves: true },
  fling('list', 'scroll-collapsing', 'list', 'y', { from: 0.7, to: 0.4, ms: 120 }),
  fling('carousel', 'carousel-in-list', 'carousel', 'x', { from: 0.85, to: 0.15, ms: 150 }),
  SPINNER,
];

export const IOS_MOTIONS: readonly Motion[] = [
  LAUNCH,
  SHEET,
  keyboard('toolbar-dismiss', tapOn('title')),
  fling('list', 'scroll-bounded', 'upper', 'y', { from: 0.9, to: 0.1, ms: 100 }),
  fling('carousel', 'carousel-in-list', 'carousel', 'x', { from: 0.85, to: 0.15, ms: 150 }),
  SPINNER,
];

const digest = (...parts: (Buffer | Uint8Array)[]): string => {
  const h = createHash('sha1');
  for (const p of parts) h.update(p);
  return h.digest('hex').slice(0, 10);
};

export function digestsOf(capture: ScreenCapture, screenWidth: number, statusBand: number, element: Rect): Pick<Frame, 'screen' | 'body' | 'region'> {
  const image: RawImage = capture.kind === 'png' ? decodePng(capture.bytes) : capture.image;
  const scale = image.width / screenWidth;
  const stride = image.width * 4;
  const band = Math.round(statusBand * scale) * stride;
  const at = pngRegion(element, scale, image);
  if (at === undefined) throw new Error(`the element lies off the screen: ${JSON.stringify(element)}`);
  const rows = Array.from({ length: at.y1 - at.y0 }, (_, i) => image.data.subarray((at.y0 + i) * stride + at.x0 * 4, (at.y0 + i) * stride + at.x1 * 4));
  const body = digest(image.data.subarray(band));
  return { screen: capture.kind === 'png' ? digest(capture.bytes) : `${digest(image.data.subarray(0, band))}${body}`, body, region: digest(...rows) };
}

async function record(g: PairGround, m: Motion, s: LabState, element: Rect): Promise<PairTrial> {
  const digests = (c: ScreenCapture) => digestsOf(c, s.screen.width, g.statusBand, element);
  /** Raw pixels are digested at once, about 10 MB each; a PNG is small, and decoded only after the recording. */
  const shoot = async () => {
    const start = g.now();
    const c = await g.capture();
    const end = g.now();
    const now = c.kind === 'png' ? undefined : digests(c);
    return { start, end, told: () => now ?? digests(c) };
  };
  const from = g.now();
  const shots: Awaited<ReturnType<typeof shoot>>[] = [];
  while (g.now() - from < m.ms) shots.push(await shoot());
  await g.pause(PROOF_MS);
  const proof: typeof shots = [];
  for (let i = 0; i < PROOFS; i++) proof.push(await shoot());
  return {
    motion: m.motion,
    frames: shots.map(({ start, end, told }) => ({ start: Math.round(start - from), end: Math.round(end - from), ...told() })),
    proof: proof.map(({ told }) => told()).map(({ body, region }) => ({ body, region })),
  };
}

export async function pair(g: PairGround): Promise<{ trials: PairTrial[]; thin: string[]; notes: string[] }> {
  const trials: PairTrial[] = [];
  const thin: string[] = [];
  const notes: string[] = [];
  for (const m of g.motions) {
    let s: LabState | undefined;
    let [step, moved, broken] = [0, 0, 0];
    for (let i = 0; i < TRIALS + EXTRA && moved < TRIALS && broken < GIVE_UP; i++) {
      if (g.over()) {
        notes.push(`${m.motion}: ${TRIALS - moved} trials past the leg's bound`);
        break;
      }
      try {
        if (s === undefined) [s, step] = [await g.hands.launch(m.cell), 0];
        const element = m.element(s, step);
        await m.start(g, s, step);
        const trial = await record(g, m, s, element);
        trials.push(trial);
        const seen = seenOf(trial);
        broken = 0;
        if (seen === 'moved') moved++;
        else notes.push(`${m.motion}, trial ${i + 1}: ${seen === 'still' ? 'no capture met the motion' : 'still moving at its end'}`);
        // After a second half that met nothing the screen may be another one: a keyboard not raised again would let the
        // next `back` leave the app.
        const lost = seen === 'unrested' || (seen === 'still' && step % 2 === 1);
        step++;
        s = lost ? undefined : m.moves === true ? ((await g.hands.state()) ?? s) : s;
      } catch (e) {
        notes.push(`${m.motion}, trial ${i + 1}: ${firstLineOf(messageOf(e))}`);
        broken++;
        s = undefined;
      }
    }
    if (moved < GO.each) thin.push(`${m.motion}: ${moved} trials seen moving, at least ${GO.each} wanted${notes.length === 0 ? '' : ` (${notes.at(-1)})`}`);
  }
  return { trials, thin, notes };
}

const kept = (trials: readonly PairTrial[]) => trials.map((t) => ({ motion: t.motion, seen: seenOf(t), captures: t.frames.map((f) => `${f.start} ${f.end} ${f.screen} ${f.body} ${f.region}`), proof: t.proof.map((f) => `${f.body} ${f.region}`) }));

/** `readings` holds the informative trials alone, for measure-records.ts#keepBetter counts them. */
export async function pairAnswer(g: PairGround) {
  const { trials, thin, notes } = await pair(g);
  const { tallies, ...judged } = judgePair(trials, thin);
  const informative = informativeOf(trials, tallies);
  const missing = judged.verdict === 'INCONCLUSIVE' ? [judged.why.split(';')[0]] : [];
  return { judged, answer: { tallies, missing, thin, notes, readings: kept(informative), uninformative: kept(trials.filter((t) => !informative.includes(t))) } satisfies Reading & Record<string, unknown> };
}

export const androidHands = (lab: Pick<AndroidLab, 'launch' | 'state' | 'adb' | 'tap' | 'swipe'>): Hands => ({
  launch: (cell) => lab.launch(cell),
  state: () => lab.state(),
  stop: () => lab.adb('shell', 'am', 'force-stop', LAB_APP.native.package),
  start: (cell) => lab.adb('shell', 'am', 'start', '-n', `${LAB_APP.native.package}/.MainActivity`, '--es', 'cell', cell),
  tap: ({ x, y }) => lab.tap(x, y),
  swipe: (from, to, ms) => lab.swipe(from, to, ms),
  back: () => lab.adb('shell', 'input', 'keyevent', '4'),
});

export const pairMain = (o: { serial?: string; out?: string }): Promise<number> =>
  runAndroidLeg(
    {
      leg: PAIR_LEG,
      label: 'a253 capture pair',
      apps: ['native'],
      secs: PAIR_SECS,
      size: `${TRIALS} trials of each of ${ANDROID_MOTIONS.length} motions`,
      record: (api) => `${PAIR_LEG}-api${api}`,
      async run({ serial, labs, over }) {
        const adapter = new AndroidAdapter({ serial, drawnOverStrip });
        const statusBand = parseStatusBand((await labs.native.adb('shell', ...DISPLAYS_ARGV)).stdout) ?? 0;
        return pairAnswer({ hands: androidHands(labs.native), capture: () => adapter.capture(), statusBand, motions: ANDROID_MOTIONS, over, pause, now: () => performance.now() });
      },
    },
    o,
  );

export const iosHands = (lab: Pick<IosLab, 'launch' | 'state' | 'simctl' | 'udid'>, by: { tap(x: number, y: number): Promise<void>; swipe(from: Point, to: Point, ms?: number): Promise<void> }): Hands => ({
  launch: (cell) => lab.launch(cell),
  state: () => lab.state(),
  stop: () => lab.simctl('terminate', lab.udid, LAB_APP.native.bundle).catch(() => undefined),
  start: (cell) => lab.simctl('launch', lab.udid, LAB_APP.native.bundle, '-cell', cell),
  tap: ({ x, y }) => by.tap(Math.round(x), Math.round(y)),
  swipe: (from, to, ms) => by.swipe({ x: Math.round(from.x), y: Math.round(from.y) }, { x: Math.round(to.x), y: Math.round(to.y) }, ms),
  back: () => Promise.reject(new Error('iOS has no back')),
});

/** Until the helper is up each call pays the start of the `idb` command. */
export const HELPER_MS = 5000;

export async function iosPair(lab: IosLab): Promise<{ leg: string; question: string; missing: string[]; said: string }> {
  const adapter = iosAdapterFor(lab.udid, 'idb');
  try {
    const from = performance.now();
    await lab.launch('open');
    await adapter.uiTree();
    await pause(HELPER_MS);
    const { statusBand = 0 } = await adapter.viewport();
    const { judged, answer } = await pairAnswer({ hands: iosHands(lab, adapter), capture: async () => ({ kind: 'png', bytes: await adapter.screenshot() }), statusBand, motions: IOS_MOTIONS, over: () => performance.now() - from > PAIR_SECS * 1000, pause, now: () => performance.now() });
    return { leg: PAIR_LEG, question: "How short may the pause between averi's two captures be with no more wrong stills than at 300 ms?", said: judged.why, ...answer };
  } finally {
    await adapter.dispose();
    await lab.close();
  }
}
