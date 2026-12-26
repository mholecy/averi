import { median } from '../perf/stats.js';
import type { Judged } from './measure-reader.js';

/**
 * Backlog A253, the capture pair: averi's stability wait (src/verify/capture.ts, two equal captures
 * STABILITY_DELAY_MS apart) replayed offline over captures taken back to back through a motion (measure-pair.ts), at
 * each pause of PAUSES. Pure; ADR 0040 measured the settle's cadence the same way.
 *
 * - The pick: the first recorded capture that starts at or after the earlier one's end plus the pause. It comes up to
 *   one capture's time late, so each replayed pause stands for longer real gaps, which are told beside it, and the
 *   constant an answer supports is the long end of those (`constantOf`), never the nominal pause. 300 is replayed late too, which favours 300.
 * - The start: the wait is begun at every capture of the trial until it is at rest, not at the first alone: an assert
 *   may come at any moment of a motion.
 * - Wrong: a pair called equal whose later capture is not the screen at rest. At rest are the last capture, the ones
 *   taken PROOF_MS later, and what comes back at the end with something else between (a caret's two phases). The whole
 *   screen is judged without its status bar, so a clock's minute is no motion; it is compared with it, as averi does.
 * - Counted by trial: a trial is wrong at a pause when any of its starts is. A screen still for longer than every pause
 *   misleads them all alike, though from more starts under a shorter one; the starts are told too.
 */

export const PAUSES = [0, 50, 100, 150, 200, 250, 300] as const;
/** The pause averi has, which the others are held against. */
export const NOW = 300;
/** src/verify/capture.ts's STABILITY_ATTEMPTS; tests/truth/pair-replay.test.ts holds the replay to the real wait. */
const RECAPTURES = 5;
/** The end of a recording that has to be at rest: over a caret's whole blink, about 1 s. */
export const REST_MS = 1100;
/** The go: trials seen moving, in all and of each motion. */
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
  /** Captures taken PROOF_MS after the last frame. */
  proof: Pick<Frame, 'body' | 'region'>[];
}
/** What the wait compares: whole captures, or the element's region (equal captures have equal regions). */
export type Over = 'screen' | 'region';
const OVERS: readonly Over[] = ['screen', 'region'];
const truthOf = (f: Pick<Frame, 'body' | 'region'>, over: Over): string => (over === 'screen' ? f.body : f.region);

/** What the screen shows at rest; undefined when it was still moving at the recording's end. */
export function restOf(t: PairTrial, over: Over): ReadonlySet<string> | undefined {
  const all = t.frames.map((f) => truthOf(f, over));
  const from = t.frames.findIndex((f) => f.start >= (t.frames.at(-1)?.end ?? 0) - REST_MS);
  const tail = all.slice(from);
  const proof = t.proof.map((f) => truthOf(f, over));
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
  wrong: boolean;
  /** From each capture's end to the next one's start. */
  gaps: number[];
}

/** averi's stability wait begun at capture `from`. */
export function waitFrom(t: PairTrial, from: number, pause: number, over: Over, rest: ReadonlySet<string>): Wait {
  const gaps: number[] = [];
  let at = from;
  for (let i = 0; i < RECAPTURES; i++) {
    const next = t.frames.findIndex((f, k) => k > at && f.start >= t.frames[at].end + pause);
    if (next === -1) return { end: 'cut', captures: i + 1, wrong: false, gaps };
    gaps.push(t.frames[next].start - t.frames[at].end);
    if (t.frames[next][over] === t.frames[at][over]) return { end: 'still', captures: i + 2, wrong: !rest.has(truthOf(t.frames[next], over)), gaps };
    at = next;
  }
  return { end: 'moving', captures: RECAPTURES + 1, wrong: false, gaps };
}

export interface Tally {
  pause: number;
  over: Over;
  /** Waits begun before the screen was at rest, and those that called it still too early. */
  starts: number;
  wrongStarts: number;
  /** Waits that gave up: averi's "the screen did not settle". */
  gaveUp: number;
  cut: number;
  /** Trials with a wrong start, by motion. */
  wrong: Record<string, number>;
  /** The real gaps picked: their median and the one 90 % lie under. */
  gap: { median: number; p90: number };
}

const sum = (ns: Iterable<number>): number => [...ns].reduce((a, b) => a + b, 0);

/** Every pause over the trials seen moving. */
export function tallies(trials: readonly PairTrial[]): Tally[] {
  const moved = trials.filter((t) => seenOf(t) === 'moved');
  return OVERS.flatMap((over) =>
    PAUSES.map((pause) => {
      const tally: Tally = { pause, over, starts: 0, wrongStarts: 0, gaveUp: 0, cut: 0, wrong: Object.fromEntries(moved.map((t) => [t.motion, 0])), gap: { median: 0, p90: 0 } };
      const gaps: number[] = [];
      for (const t of moved) {
        const rest = restOf(t, over);
        // Region alone still moving at the end: its rest is not known.
        if (rest === undefined) continue;
        const last = t.frames.map((f) => !rest.has(truthOf(f, over))).lastIndexOf(true);
        const waits = t.frames.slice(0, last + 1).map((_, k) => waitFrom(t, k, pause, over, rest));
        const wrong = waits.filter((w) => w.wrong).length;
        tally.starts += waits.length;
        tally.wrongStarts += wrong;
        tally.gaveUp += waits.filter((w) => w.end === 'moving').length;
        tally.cut += waits.filter((w) => w.end === 'cut').length;
        if (wrong > 0) tally.wrong[t.motion]++;
        gaps.push(...waits.flatMap((w) => w.gaps));
      }
      gaps.sort((a, b) => a - b);
      if (gaps.length > 0) tally.gap = { median: Math.round(median(gaps)), p90: Math.round(gaps[Math.ceil(gaps.length * 0.9) - 1]) };
      return tally;
    }),
  );
}

/** The shortest pause that is wrong in no more trials than NOW, of any motion, by screen and by region, nor is any pause between: one lucky pause is no answer. */
export function shortestOf(all: readonly Tally[]): number {
  const fine = (pause: number) =>
    OVERS.every((over) => {
      const [mine, now] = [pause, NOW].map((p) => all.find((t) => t.pause === p && t.over === over)!);
      return Object.keys(now.wrong).every((m) => mine.wrong[m] <= now.wrong[m]);
    });
  let shortest = NOW as number;
  for (const pause of [...PAUSES].reverse()) {
    if (!fine(pause)) break;
    shortest = pause;
  }
  return shortest;
}

/** The pause that answer speaks for: 90 % of the real gaps behind it were no longer. */
export const constantOf = (all: readonly Tally[], pause: number): number => Math.ceil(Math.max(...all.filter((t) => t.pause === pause).map((t) => t.gap.p90)) / 10) * 10;

/** The verdict, and in `why` each pause's numbers. */
export function judgePair(trials: readonly PairTrial[], missing: readonly string[]): Judged & { tallies: Tally[] } {
  const moved = trials.filter((t) => seenOf(t) === 'moved').length;
  const all = tallies(trials);
  const of = (pause: number, over: Over) => all.find((t) => t.pause === pause && t.over === over)!;
  const count = (t: Tally) => `${sum(Object.values(t.wrong))} (${t.wrongStarts} of ${t.starts} starts)`;
  const lines = PAUSES.map((p) => {
    const [screen, region] = OVERS.map((over) => of(p, over));
    return `${p} ms: ${count(screen)} by screen, ${count(region)} by region, gave up ${screen.gaveUp}, real gap ${screen.gap.median} to ${screen.gap.p90}`;
  });
  const alike = moved === 0 ? [] : Object.entries(of(NOW, 'screen').wrong).filter(([m, n]) => n === trials.filter((t) => t.motion === m && seenOf(t) === 'moved').length).map(([m]) => m);
  const said = `wrong stills in ${moved} trials seen moving: ${lines.join('; ')}${alike.length === 0 ? '' : `; wrong in every trial at ${NOW} too, so telling nothing: ${alike.join(', ')}`}`;
  if (moved < GO.trials || missing.length > 0) return { verdict: 'INCONCLUSIVE', why: `${moved} trials seen moving of ${GO.trials} wanted${missing.length === 0 ? '' : `, first missing: ${missing[0]}`}; ${said}`, tallies: all };
  const shortest = shortestOf(all);
  const constant = constantOf(all, shortest);
  if (shortest === NOW || constant >= NOW) return { verdict: 'WARN', why: `LEAVE it at ${NOW} ms: ${shortest === NOW ? 'every shorter pause, or the next one down, is wrong in more trials' : `${shortest} ms is wrong in no more trials, but its real gaps speak for ${constant}`}; ${said}`, tallies: all };
  return { verdict: 'PASS', why: `the pause can be ${constant} ms: the shortest replayed with no more wrong stills than ${NOW} is ${shortest}, whose real gaps speak for ${constant}; ${said}`, tallies: all };
}
