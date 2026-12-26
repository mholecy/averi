import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureFrame, STABILITY_DELAY_MS } from '../../src/verify/capture.js';
import { sleep } from '../../src/util/sleep.js';
import { constantOf, GO, informativeOf, judgePair, NOW, PAUSES, restOf, seenOf, shortestOf, tallies, waitFrom, type Frame, type PairTrial } from '../../scripts/truth/pair-replay.js';

vi.mock('../../src/util/sleep.js', () => ({ sleep: vi.fn() }));
afterEach(() => vi.mocked(sleep).mockReset());

// A253's capture pair, off the device: what averi's wait would have answered over captures recorded through a motion.

const CAPTURE_MS = 80;
/** A trial of captures back to back, each `every` ms, of a screen that shows `at(ms)`. */
function trial(at: (ms: number) => string, o: { every?: number; ms?: number; motion?: string; region?: (ms: number) => string; clock?: (ms: number) => string } = {}): PairTrial {
  const every = o.every ?? CAPTURE_MS + 5;
  const frame = (start: number): Frame => ({ start, end: start + CAPTURE_MS, screen: `${o.clock?.(start) ?? ''}${at(start)}`, body: at(start), region: (o.region ?? at)(start) });
  const frames = Array.from({ length: Math.floor((o.ms ?? 3000) / every) }, (_, i) => frame(i * every));
  return { motion: o.motion ?? 'slide', frames, proof: [0, 1, 2].map((i) => frame((o.ms ?? 3000) + 400 + i * every)) };
}
/** Moves until `end`, a new picture each `step` ms. */
const moving = (end: number, step = 1) => (ms: number) => (ms >= end ? 'rest' : `m${Math.floor(ms / step)}`);
/** Still for `gap` ms, then another picture. */
const late = (gap: number) => (ms: number) => (ms < gap ? 'before' : 'rest');

describe('what is at rest', () => {
  it('the last picture; a trial that still moves after its end has none', () => {
    expect([...restOf(trial(moving(700)), 'screen')!]).toEqual(['rest']);
    expect(seenOf(trial(moving(700)))).toBe('moved');
    expect(seenOf(trial(() => 'rest'))).toBe('still');
    expect(seenOf(trial(moving(9000)))).toBe('unrested');
  });

  it("a caret's two phases are both at rest, what it blinked over is not", () => {
    const caret = (ms: number) => (ms < 500 ? `m${ms}` : ms % 600 >= 300 ? 'on' : 'off');
    // The last capture and those that prove the rest meet the one phase only.
    expect([trial(caret).frames.at(-1)!, ...trial(caret).proof].map((f) => f.body)).toEqual(['on', 'on', 'on', 'on']);
    expect(restOf(trial(caret), 'screen')).toEqual(new Set(['on', 'off']));
    expect(seenOf(trial(caret))).toBe('moved');
    expect(seenOf(trial((ms) => (ms % 1000 < 500 ? 'on' : 'off')))).toBe('still');
  });

  it("a clock's minute under way is no motion, though the wait sees it", () => {
    const t = trial(() => 'rest', { clock: (ms) => (ms < 1000 ? '9:41' : '9:42') });
    expect(seenOf(t)).toBe('still');
    expect(waitFrom(t, 11, 0, 'screen', restOf(t, 'screen')!)).toEqual({ end: 'still', captures: 3, gaps: [5, 5] });
  });

  it('a last slow step inside the end of the recording is motion still', () => {
    const t = trial((ms) => (ms < 2200 ? `m${Math.floor(ms / 400)}` : 'rest'));
    expect(restOf(t, 'screen')).toEqual(new Set(['rest']));
    expect(tallies([t]).find((x) => x.pause === 0 && x.compared === 'screen')).toMatchObject({ wrong: { slide: 6 }, wrongTrials: { slide: 1 } });
  });
});

describe('the wait', () => {
  it('picks the first capture at or after the pause, and tells the real gap', () => {
    const t = trial(() => 'rest');
    const rest = restOf(t, 'screen')!;
    expect(PAUSES.map((p) => waitFrom(t, 0, p, 'screen', rest).gaps[0])).toEqual([5, 90, 175, 175, 260, 260, 345]);
  });

  it('a screen still for a while and then another: wrong at each pause it outlasts', () => {
    const wrongAt = (gap: number) => tallies([trial(late(gap))]).filter((t) => t.compared === 'screen' && t.wrong.slide > 0).map((t) => t.pause);
    expect(wrongAt(80)).toEqual([]);
    expect(wrongAt(250)).toEqual([0, 50]);
    expect(wrongAt(2000)).toEqual([...PAUSES]);
  });

  it('gives up after six captures, and is cut where the recording ends', () => {
    const t = trial(moving(2000));
    expect(waitFrom(t, 0, 0, 'screen', restOf(t, 'screen')!)).toEqual({ end: 'moving', captures: 6, gaps: [5, 5, 5, 5, 5] });
    expect(waitFrom(t, t.frames.length - 1, 300, 'screen', restOf(t, 'screen')!)).toMatchObject({ end: 'cut', captures: 1 });
  });

  it("by region: the element's own pixels, whatever else moves", () => {
    const t = trial(moving(1500), { region: late(250) });
    const at = (compared: 'screen' | 'region') => tallies([t]).find((x) => x.pause === 0 && x.compared === compared)!.wrong.slide;
    expect([at('screen'), at('region')]).toEqual([0, 1]);
    const quiet = tallies([trial(moving(1500), { region: () => 'rest' })]).find((x) => x.pause === 0 && x.compared === 'region')!;
    expect(quiet).toMatchObject({ wrong: { slide: 0 }, starts: 0 });
  });

  it("is averi's own: the same end and as many captures as captureFrame over the same recording", async () => {
    const traces = [moving(900), late(500), moving(1500, 130), moving(2200), (ms: number) => (ms < 1500 ? `s${Math.floor(ms / 125) % 8}` : 'rest')].map((at) => trial(at, { ms: 5000 }));
    const ends = new Set<string>();
    for (const t of traces) for (let k = 0; k < 14; k++) {
      let clock = t.frames[k].start;
      vi.mocked(sleep).mockImplementation(async (ms) => void (clock += ms));
      const screenshot = async () => {
        const f = t.frames.find((x) => x.start >= clock)!;
        clock = f.end;
        return Buffer.from(f.screen);
      };
      const real = await captureFrame({ screenshot } as unknown as Parameters<typeof captureFrame>[0]);
      const ours = waitFrom(t, k, STABILITY_DELAY_MS, 'screen', restOf(t, 'screen')!);
      expect([ours.end === 'still' ? 'settled' : ours.end, ours.captures], `start ${k}`).toEqual([real.stability, real.captures]);
      ends.add(ours.end);
    }
    expect(ends).toEqual(new Set(['still', 'moving']));
    expect(NOW).toBe(STABILITY_DELAY_MS);
  });
});

describe('the verdict', () => {
  const many = (n: number, at: (ms: number) => string, motion = 'slide') => Array.from({ length: n }, () => trial(at, { motion }));

  it('motion with no gap: the shortest pause is 0, and the constant its real gaps', () => {
    const judged = judgePair(many(GO.trials, moving(800)), []);
    expect(judged).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^the pause can be 10 ms: .*300 is 0, .*0 ms: 0 \(0 of 600 starts\) by screen/) });
  });

  it('a gap some pauses see through: the shortest that does not; one motion is not weighed against another', () => {
    const all = tallies([...many(5, moving(800)), ...many(1, late(250), 'late')]);
    expect(shortestOf(all)).toBe(100);
    expect(constantOf(all, 100)).toBe(180);
    const two = tallies([...many(2, moving(800)), ...many(2, moving(800), 'late')]);
    for (const t of two) t.more = { slide: 0, late: t.pause === 200 ? 1 : 0 };
    expect(shortestOf(two)).toBe(250);
  });

  it('the constant is the long end of the real gaps, not their middle', () => {
    const t = trial(moving(800), { ms: 4000 });
    let late = 0;
    // Every fifth capture comes 60 ms late.
    t.frames = t.frames.map((f, i) => ((late += i % 5 === 4 ? 60 : 0), { ...f, start: f.start + late, end: f.end + late }));
    const all = tallies([t]);
    expect(all.find((x) => x.pause === 0)!.gap).toEqual({ median: 5, p90: 65 });
    expect(constantOf(all, 0)).toBe(70);
  });

  it('a motion never seen moving is not told as one with nothing wrong', () => {
    expect(tallies([trial(moving(800)), trial(() => 'rest', { motion: 'dead' })])[0].wrong).toEqual({ slide: 0 });
  });

  it('a longer pause that is wrong stops the search, however lucky a shorter one was', () => {
    const all = tallies(many(1, moving(800)));
    all.find((t) => t.pause === 200 && t.compared === 'region')!.more.slide = 1;
    expect(shortestOf(all)).toBe(250);
  });

  it('LEAVE it where the next one down is worse, or its captures come so far apart that its real gaps are as long as 300', () => {
    expect(judgePair(many(GO.trials, late(400)), [])).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(/^LEAVE it at 300 ms: every shorter/) });
    const coarse = Array.from({ length: GO.trials }, () => trial(late(390), { every: 200 }));
    expect(judgePair(coarse, [])).toMatchObject({ verdict: 'WARN', why: expect.stringMatching(/^LEAVE it at 300 ms: 150 .*speak for 320/) });
  });

  /** Still for about 700 ms (eight captures), which misleads every pause, then a picture that stays 230 ms. */
  const masked = (ms: number) => (ms < 680 ? 'before' : ms < 910 ? 'plateau' : 'rest');

  it('a trial wrong at 300 hides nothing: what a shorter pause calls still in it besides is counted', () => {
    const clean = many(GO.trials, moving(800));
    expect(judgePair(many(GO.trials, late(230)), [])).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^the pause can be 180 ms: /) });
    expect(judgePair([...clean, ...many(5, masked, 'launch')], [])).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^the pause can be 180 ms: /) });
    const at = (pause: number) => tallies(many(2, masked)).find((t) => t.pause === pause && t.compared === 'screen')!;
    // Each still once a trial, however many starts meet it.
    expect([at(0), at(300)].map((t) => [t.wrong, t.wrongTrials])).toEqual([[{ slide: 4 }, { slide: 2 }], [{ slide: 2 }, { slide: 2 }]]);
    expect(at(0).wrongStarts).toBeGreaterThan(4);
  });

  it("300's own wrong stills excuse none of a shorter pause: not the same picture later, nor another in its stead", () => {
    const clean = many(GO.trials, moving(800));
    // The long still's picture comes back for 230 ms after a motion.
    const twice = (ms: number) => (ms < 700 ? 'white' : ms < 1270 ? `m${ms}` : ms < 1500 ? 'white' : ms < 1600 ? `m${ms}` : 'rest');
    // Five pictures in turn, in step with the capture 300 picks; then four stills of 230 ms, which it sees through.
    const inStep = (ms: number) => (ms < 1400 ? `s${Math.floor((ms % 425) / 85)}` : ms < 1500 ? `m${ms}` : ms < 2420 ? `p${Math.floor((ms - 1500) / 230)}` : 'rest');
    for (const at of [twice, inStep]) {
      const odd = Array.from({ length: 15 }, () => trial(at, { motion: 'odd', ms: 5000 }));
      expect(judgePair([...clean, ...odd], [])).toMatchObject({ verdict: 'PASS', why: expect.stringMatching(/^the pause can be 180 ms: /) });
    }
  });

  it('a motion wrong at 300 in every trial tells nothing: named, and not among the 60', () => {
    for (const at of [masked, late(2000)]) {
      expect(judgePair(many(GO.trials, at), [])).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringMatching(/^0 informative trials of 60 wanted, 60 seen moving; .*telling nothing: slide/) });
      expect(judgePair([...many(GO.trials - 1, moving(800)), ...many(9, at, 'launch')], [])).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringMatching(/^59 informative .* 68 seen moving/) });
    }
    // By the element's region alone is enough; wrong in all trials but one is not.
    const region = Array.from({ length: 3 }, () => trial(moving(1500), { region: late(1000) }));
    expect(informativeOf(region, tallies(region))).toEqual([]);
    const most = [...many(3, late(2000)), ...many(1, moving(800))];
    expect(informativeOf(most, tallies(most))).toHaveLength(4);
  });

  it('INCONCLUSIVE under 60 informative trials, a still or an unrested one not counted', () => {
    expect(judgePair([...many(GO.trials - 1, moving(800)), ...many(9, () => 'rest'), ...many(9, moving(9000))], [])).toMatchObject({ verdict: 'INCONCLUSIVE', why: expect.stringMatching(/^59 informative trials of 60/) });
    expect(judgePair([], []).verdict).toBe('INCONCLUSIVE');
  });

  it('with 60 the motions met are judged, the missing ones named; a PASS says what its trials can bound', () => {
    const why = expect.stringContaining('not met enough: sheet: 0 trials, list: 2 trials;');
    const thin = ['sheet: 0 trials', 'list: 2 trials'];
    expect(judgePair(many(GO.trials, moving(800)), thin)).toMatchObject({ verdict: 'PASS', why });
    expect(judgePair(many(GO.trials, late(400)), thin)).toMatchObject({ verdict: 'WARN', why });
    expect(judgePair(many(75, moving(800)), []).why).toContain('none more wrong in 75 informative trials still allows about 3 in 75 (4 %)');
  });
});
