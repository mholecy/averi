import { median } from '../perf/stats.js';
import type { Judged } from './measure-reader.js';

/**
 * averi's stability wait (src/verify/capture.ts) replayed over recorded captures. The capture picked comes up to one
 * capture late, so an answer speaks for the real gaps (`constantOf`), not the nominal pause.
 */

export const PAUSES = [0, 50, 100, 150, 200, 250, 300] as const;
/** The pause averi has. */
export const NOW = 300;
/** src/verify/capture.ts#STABILITY_ATTEMPTS; tests/truth/pair-replay.test.ts holds the replay to the real wait. */
const RECAPTURES = 5;
/** In ms: over a caret's whole blink, about 1 s. */
export const REST_MS = 1100;
export const GO = { trials: 60, each: 5 } as const;

/** `body` is the screen without its status bar, so that a clock's minute is no motion. */
export interface Frame {
  start: number;
  end: number;
  screen: string;
  body: string;
  region: string;
}
export interface PairTrial {
  motion: string;
  frames: Frame[];
  proof: Pick<Frame, 'body' | 'region'>[];
}
export type Compared = 'screen' | 'region';
const COMPARED: readonly Compared[] = ['screen', 'region'];
const truthOf = (f: Pick<Frame, 'body' | 'region'>, compared: Compared): string => (compared === 'screen' ? f.body : f.region);

export function restOf(t: PairTrial, compared: Compared): ReadonlySet<string> | undefined {
  const all = t.frames.map((f) => truthOf(f, compared));
  const from = t.frames.findIndex((f) => f.start >= (t.frames.at(-1)?.end ?? 0) - REST_MS);
  const tail = all.slice(from);
  const proof = t.proof.map((f) => truthOf(f, compared));
  if (all.length === 0 || !proof.some((p) => tail.includes(p))) return undefined;
  /** Seen before with another between, as a caret's two phases are. */
  const back = (h: string, i: number) => {
    const first = all.indexOf(h);
    return first < i && all.slice(first, i).some((x) => x !== h);
  };
  return new Set([...proof, all.at(-1)!, ...tail.filter((h, i) => back(h, from + i))]);
}

export function seenOf(t: PairTrial): 'moved' | 'still' | 'unrested' {
  const rest = restOf(t, 'screen');
  if (rest === undefined) return 'unrested';
  return t.frames.some((f) => !rest.has(f.body)) ? 'moved' : 'still';
}

export interface Wait {
  /** `cut`: the recording ended first. */
  end: 'still' | 'moving' | 'cut';
  captures: number;
  /** The capture where the picture wrongly called still began. */
  wrong?: number;
  gaps: number[];
}

export function waitFrom(t: PairTrial, from: number, pause: number, compared: Compared, rest: ReadonlySet<string>): Wait {
  const gaps: number[] = [];
  let at = from;
  for (let i = 0; i < RECAPTURES; i++) {
    const next = t.frames.findIndex((f, k) => k > at && f.start >= t.frames[at].end + pause);
    if (next === -1) return { end: 'cut', captures: i + 1, gaps };
    gaps.push(t.frames[next].start - t.frames[at].end);
    if (t.frames[next][compared] === t.frames[at][compared]) {
      const picture = truthOf(t.frames[next], compared);
      if (rest.has(picture)) return { end: 'still', captures: i + 2, gaps };
      let wrong = next;
      while (wrong > 0 && truthOf(t.frames[wrong - 1], compared) === picture) wrong--;
      return { end: 'still', captures: i + 2, wrong, gaps };
    }
    at = next;
  }
  return { end: 'moving', captures: RECAPTURES + 1, gaps };
}

export interface Tally {
  pause: number;
  compared: Compared;
  starts: number;
  wrongStarts: number;
  gaveUp: number;
  cut: number;
  wrong: Record<string, number>;
  more: Record<string, number>;
  wrongTrials: Record<string, number>;
  gap: { median: number; p90: number };
}

const sum = (ns: Iterable<number>): number => [...ns].reduce((a, b) => a + b, 0);

export function tallies(trials: readonly PairTrial[]): Tally[] {
  const moved = trials.filter((t) => seenOf(t) === 'moved');
  return COMPARED.flatMap((compared) =>
    PAUSES.map((pause) => {
      const none = () => Object.fromEntries(moved.map((t) => [t.motion, 0]));
      const tally: Tally = { pause, compared, starts: 0, wrongStarts: 0, gaveUp: 0, cut: 0, wrong: none(), more: none(), wrongTrials: none(), gap: { median: 0, p90: 0 } };
      const gaps: number[] = [];
      for (const t of moved) {
        // Known by region too: equal bodies have equal regions.
        const rest = restOf(t, compared)!;
        const last = t.frames.map((f) => !rest.has(truthOf(f, compared))).lastIndexOf(true);
        const waitsAt = (p: number) => t.frames.slice(0, last + 1).map((_, k) => waitFrom(t, k, p, compared, rest));
        const wrongOf = (ws: readonly Wait[]) => ws.flatMap((w) => (w.wrong === undefined ? [] : [w.wrong]));
        const waits = waitsAt(pause);
        const wrong = wrongOf(waits);
        const atNow = new Set(wrongOf(waitsAt(NOW)));
        tally.starts += waits.length;
        tally.wrongStarts += wrong.length;
        tally.gaveUp += waits.filter((w) => w.end === 'moving').length;
        tally.cut += waits.filter((w) => w.end === 'cut').length;
        tally.wrong[t.motion] += new Set(wrong).size;
        tally.more[t.motion] += [...new Set(wrong)].filter((w) => !atNow.has(w)).length;
        if (wrong.length > 0) tally.wrongTrials[t.motion]++;
        gaps.push(...waits.flatMap((w) => w.gaps));
      }
      gaps.sort((a, b) => a - b);
      if (gaps.length > 0) tally.gap = { median: Math.round(median(gaps)), p90: Math.round(gaps[Math.ceil(gaps.length * 0.9) - 1]) };
      return tally;
    }),
  );
}

/** No longer pause may fail either: one lucky pause is no answer. */
export function shortestOf(all: readonly Tally[]): number {
  const fine = (pause: number) => all.filter((t) => t.pause === pause).every((t) => sum(Object.values(t.more)) === 0);
  let shortest = NOW as number;
  for (const pause of [...PAUSES].reverse()) {
    if (!fine(pause)) break;
    shortest = pause;
  }
  return shortest;
}

export const constantOf = (all: readonly Tally[], pause: number): number => Math.ceil(Math.max(...all.filter((t) => t.pause === pause).map((t) => t.gap.p90)) / 10) * 10;

const movedOf = (trials: readonly PairTrial[]) => trials.filter((t) => seenOf(t) === 'moved');

const dumbOf = (moved: readonly PairTrial[], all: readonly Tally[]): string[] =>
  [...new Set(moved.map((t) => t.motion))].filter((m) => all.some((t) => t.pause === NOW && t.wrongTrials[m] === moved.filter((x) => x.motion === m).length));

export function informativeOf(trials: readonly PairTrial[], all: readonly Tally[]): PairTrial[] {
  const moved = movedOf(trials);
  const dumb = dumbOf(moved, all);
  return moved.filter((t) => !dumb.includes(t.motion));
}

export function judgePair(trials: readonly PairTrial[], thin: readonly string[]): Judged & { tallies: Tally[] } {
  const moved = movedOf(trials);
  const all = tallies(trials);
  const dumb = dumbOf(moved, all);
  const n = informativeOf(trials, all).length;
  const of = (pause: number, compared: Compared) => all.find((t) => t.pause === pause && t.compared === compared)!;
  const count = (t: Tally) => `${sum(Object.values(t.wrong))} (${t.wrongStarts} of ${t.starts} starts)`;
  const lines = PAUSES.map((p) => {
    const [screen, region] = COMPARED.map((compared) => of(p, compared));
    return `${p} ms: ${count(screen)} by screen, ${count(region)} by region, gave up ${screen.gaveUp}, real gap ${screen.gap.median} to ${screen.gap.p90}`;
  });
  const said = [
    ...(thin.length === 0 ? [] : [`not met enough: ${thin.join(', ')}`]),
    ...(dumb.length === 0 ? [] : [`wrong at ${NOW} in every trial, so telling nothing: ${dumb.join(', ')}`]),
    `wrong stills in ${moved.length} trials seen moving: ${lines.join('; ')}`,
  ].join('; ');
  if (n < GO.trials) return { verdict: 'INCONCLUSIVE', why: `${n} informative trials of ${GO.trials} wanted, ${moved.length} seen moving; ${said}`, tallies: all };
  const shortest = shortestOf(all);
  const constant = constantOf(all, shortest);
  if (shortest === NOW || constant >= NOW) return { verdict: 'WARN', why: `LEAVE it at ${NOW} ms: ${shortest === NOW ? 'every shorter pause, or the next one down, has more wrong stills' : `${shortest} ms has no more wrong stills, but its real gaps speak for ${constant}`}; ${said}`, tallies: all };
  // The rule of three: none seen in n trials leaves 3/n possible, at 95 %.
  const bound = `none more wrong in ${n} informative trials still allows about 3 in ${n} (${Math.round(300 / n)} %)`;
  return { verdict: 'PASS', why: `the pause can be ${constant} ms: the shortest replayed with no more wrong stills than ${NOW} is ${shortest}, whose real gaps speak for ${constant}; ${bound}; ${said}`, tallies: all };
}
