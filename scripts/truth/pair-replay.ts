import { median } from '../perf/stats.js';
import type { Judged } from './measure-reader.js';

/**
 * Backlog A253, the capture pair: averi's stability wait (two equal captures, src/verify/capture.ts#STABILITY_DELAY_MS
 * apart) replayed offline over captures taken back to back through a motion (measure-pair.ts), at each pause of PAUSES.
 * Pure; ADR 0040 measured the settle's cadence the same way.
 *
 * - The pick: the first recorded capture that starts at or after the earlier one's end plus the pause. It comes up to
 *   one capture's time late, so each replayed pause stands for longer real gaps, which are told beside it, and the
 *   constant an answer supports is the long end of those (`constantOf`), never the nominal pause. 300 is replayed late
 *   too, which favours 300.
 * - The start: the wait is begun at every capture of the trial until it is at rest, not at the first alone: an assert
 *   may come at any moment of a motion.
 * - Wrong: a pair called equal whose later capture is not the screen at rest. At rest are the last capture, the ones
 *   taken measure-pair.ts#PROOF_MS later, and what comes back at the end with something else between (a caret's two
 *   phases). The whole screen is judged without its status bar, so a clock's minute is no motion; it is compared with
 *   it, as averi does.
 * - Counted by still: the unbroken captures of one picture, once a trial, however many of its starts call it still. One
 *   that outlasts every pause misleads them all alike. A shorter pause is worse by each still that NOW does not call one
 *   in the same trial (`more`), whatever else NOW is wrong about there.
 * - Informative: a trial seen moving, of a motion that is not wrong at NOW in its every trial, by screen or by region.
 *   Such a motion is still compared, and only its trials are not among those that GO asks for.
 */

export const PAUSES = [0, 50, 100, 150, 200, 250, 300] as const;
/** The pause averi has, which the others are held against. */
export const NOW = 300;
/** src/verify/capture.ts#STABILITY_ATTEMPTS; tests/truth/pair-replay.test.ts holds the replay to the real wait. */
const RECAPTURES = 5;
/** The end of a recording that has to be at rest: over a caret's whole blink, about 1 s. */
export const REST_MS = 1100;
/** Informative trials the verdict needs, and the trials seen moving under which a motion is named as not met enough. */
export const GO = { trials: 60, each: 5 } as const;

/** One capture: its times from the trial's start in ms, and digests of its bytes, its pixels under the status bar and the element's region. */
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
  /** Captures taken measure-pair.ts#PROOF_MS after the last frame. */
  proof: Pick<Frame, 'body' | 'region'>[];
}
/** What the wait compares: whole captures, or the element's region (equal captures have equal regions). */
export type Compared = 'screen' | 'region';
const COMPARED: readonly Compared[] = ['screen', 'region'];
const truthOf = (f: Pick<Frame, 'body' | 'region'>, compared: Compared): string => (compared === 'screen' ? f.body : f.region);

/** What the screen shows at rest; undefined when it was still moving at the recording's end. */
export function restOf(t: PairTrial, compared: Compared): ReadonlySet<string> | undefined {
  const all = t.frames.map((f) => truthOf(f, compared));
  const from = t.frames.findIndex((f) => f.start >= (t.frames.at(-1)?.end ?? 0) - REST_MS);
  const tail = all.slice(from);
  const proof = t.proof.map((f) => truthOf(f, compared));
  if (all.length === 0 || !proof.some((p) => tail.includes(p))) return undefined;
  /** Seen before with another between: it comes back. */
  const back = (h: string, i: number) => {
    const first = all.indexOf(h);
    return first < i && all.slice(first, i).some((x) => x !== h);
  };
  return new Set([...proof, all.at(-1)!, ...tail.filter((h, i) => back(h, from + i))]);
}

/** Whether the captures met the motion; `unrested`: it outlasted them, so nothing can be judged. */
export function seenOf(t: PairTrial): 'moved' | 'still' | 'unrested' {
  const rest = restOf(t, 'screen');
  if (rest === undefined) return 'unrested';
  return t.frames.some((f) => !rest.has(f.body)) ? 'moved' : 'still';
}

export interface Wait {
  /** `cut`: the recording ended first. */
  end: 'still' | 'moving' | 'cut';
  captures: number;
  /** The capture where the picture called still began, when it is not the one at rest. */
  wrong?: number;
  /** From each capture's end to the next one's start. */
  gaps: number[];
}

/** averi's stability wait begun at capture `from`. */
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
  /** Waits begun before the screen was at rest, and those that called it still too early. */
  starts: number;
  wrongStarts: number;
  /** Waits that gave up: averi's "the screen did not settle". */
  gaveUp: number;
  cut: number;
  /** By motion: the wrong stills, those of them that NOW does not have in the same trial, and the trials with one. */
  wrong: Record<string, number>;
  more: Record<string, number>;
  wrongTrials: Record<string, number>;
  /** The real gaps picked: their median and the one 90 % lie under. */
  gap: { median: number; p90: number };
}

const sum = (ns: Iterable<number>): number => [...ns].reduce((a, b) => a + b, 0);

/** Every pause over the trials seen moving. */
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

/**
 * The shortest pause with no wrong still that NOW does not have, of any motion, by screen and by region, nor has any
 * pause between: one lucky pause is no answer.
 */
export function shortestOf(all: readonly Tally[]): number {
  const fine = (pause: number) => all.filter((t) => t.pause === pause).every((t) => sum(Object.values(t.more)) === 0);
  let shortest = NOW as number;
  for (const pause of [...PAUSES].reverse()) {
    if (!fine(pause)) break;
    shortest = pause;
  }
  return shortest;
}

/** The pause that answer speaks for: 90 % of the real gaps behind it were no longer. */
export const constantOf = (all: readonly Tally[], pause: number): number => Math.ceil(Math.max(...all.filter((t) => t.pause === pause).map((t) => t.gap.p90)) / 10) * 10;

const movedOf = (trials: readonly PairTrial[]) => trials.filter((t) => seenOf(t) === 'moved');

/** The motions wrong at NOW in every trial, by screen or by region. */
const dumbOf = (moved: readonly PairTrial[], all: readonly Tally[]): string[] =>
  [...new Set(moved.map((t) => t.motion))].filter((m) => all.some((t) => t.pause === NOW && t.wrongTrials[m] === moved.filter((x) => x.motion === m).length));

/** The trials that can tell a shorter pause from NOW (this file's header). */
export function informativeOf(trials: readonly PairTrial[], all: readonly Tally[]): PairTrial[] {
  const moved = movedOf(trials);
  const dumb = dumbOf(moved, all);
  return moved.filter((t) => !dumb.includes(t.motion));
}

/** The verdict, and in `why` each pause's numbers; `thin` names the motions not met enough, whose few trials are judged too. */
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
