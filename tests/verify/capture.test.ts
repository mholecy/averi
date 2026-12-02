import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { PersistentReadError, type UiNode } from '../../src/adapters/types.js';
import {
  BASELINE_CONFIRMATION_DELAYS_MS,
  captureBaselineFrame,
  captureFrame,
  type Frame,
  measuredFrameFor,
  pngRegion,
  STABILITY_DELAY_MS,
  type TreeFrame,
  unconfirmedReason,
  unsettledNote,
  unsettledReason,
} from '../../src/verify/capture.js';
import { FakeAdapter, node } from '../helpers/fake.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { Shot } from '../../src/verify/shot.js';

/**
 * verify/capture.ts is the one owner of frame stability and of the png
 * scale (ARCHITECTURE.md §2 and §8). What is worth pinning is the CONTRACT every
 * consumer relies on: the frame that comes back is a settled one, the budget
 * is the `screenshot` tool's, a tree or device read that fails lands on the
 * frame as a reason rather than as an exception, and the scale is derived
 * from the device first.
 */

// The one sleep owner (util/sleep.ts) is recorded, not waited on: the two
// budgets here are sequences of delays, and the sequence is what to pin —
// a wall clock is a flake, and the real tree-retry budget cost this file
// 1.5 s. Yields a macrotask so nothing spins.
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
beforeEach(() => {
  resetSleeps();
});
afterEach(() => {
  vi.useRealTimers();
});

const SCREEN: UiNode = node({
  role: 'container',
  rect: { x: 0, y: 0, width: 1000, height: 2000 },
  children: [node({ identifier: 'card', rect: { x: 100, y: 200, width: 800, height: 100 } })],
});

function png(width: number, height: number): Buffer {
  const image = new PNG({ width, height });
  image.data.fill(255);
  return PNG.sync.write(image);
}

/** Frames that are not pngs at all — the stability wait compares bytes, nothing else. */
const frame = (tag: string): Buffer => Buffer.from(`frame:${tag}`);

/** A device whose successive screenshots come from a queue; the last one repeats. */
function device(frames: Buffer[]): FakeAdapter {
  const fake = new FakeAdapter({ s: SCREEN }, 's');
  let i = 0;
  fake.screenshot = async () => {
    const shot = frames[Math.min(i++, frames.length - 1)];
    fake.screenshots.push(shot);
    return shot;
  };
  return fake;
}

/**
 * A frame whose tree was read here (`readTree: true`) always carries its measured half, though it may say the read
 * failed; `captureFrame`'s one signature for every arm without a supplied tree leaves `measured` optional, so a test
 * asserts it is there before reading it.
 */
function expectMeasured(got: Frame): asserts got is Frame & { measured: NonNullable<Frame['measured']> } {
  expect(got.measured).toBeDefined();
}

describe('captureFrame — the stability wait', () => {
  it('returns the first frame that repeats, and nothing captured before it', async () => {
    const fake = device([frame('a'), frame('b'), frame('b'), frame('c')]);
    const { shot } = await captureFrame(fake);
    expect(shot.equals(Shot.ofPng(frame('b')))).toBe(true);
    // a, b, b — the capture that confirmed stability is the one returned.
    expect(fake.screenshots).toHaveLength(3);
  });

  it('a screen that never settles: 5 re-captures 300 ms apart, the LAST frame as the best available, and `stability: moving` saying so', async () => {
    const fake = device(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(frame));
    const got = await captureFrame(fake);
    expect(fake.screenshots).toHaveLength(6);
    expect(got.shot.equals(Shot.ofPng(frame('f')))).toBe(true);
    expect(sleeps).toEqual(Array(5).fill(STABILITY_DELAY_MS));
    expect(got.stability).toBe('moving');
    expect(got.captures).toBe(6);
    expect(unsettledReason(got)).toBe(
      'the screen did not settle: 6 captures, each different from the last, before the stability budget or the deadline ran out — an animation or live content; wait for it to finish or hide the live content and re-run',
    );
    expect(unsettledNote(got)).toBe(`⚠ frame: ${unsettledReason(got)} — the last capture is returned as the best available`);
  });

  it('a screen that is already still costs exactly one 300 ms wait and one extra capture, and is settled', async () => {
    const fake = device([frame('a'), frame('a')]);
    const got = await captureFrame(fake);
    expect(fake.screenshots).toHaveLength(2);
    expect(sleeps).toEqual([300]);
    expect(got).toMatchObject({ stability: 'settled', captures: 2 });
    expect(unsettledNote(got)).toBeUndefined();
  });

  /**
   * The budget has no knobs: a `delayMs` "so tests stay fast" would let the
   * Verifier forward its poll interval as the stability delay, and asserts
   * inside flows would wait 500 ms where the tool waits 300. The budget is
   * the two constants, whoever calls.
   */
  it('takes no budget options — the delay sequence is the module\'s, whoever calls', async () => {
    const fake = device(['a', 'b', 'b'].map(frame));
    // @ts-expect-error — delayMs/attempts are not options
    await captureFrame(fake, { delayMs: 5, attempts: 1 });
    expect(sleeps).toEqual([300, 300]);
  });

  it('a `deadline` bounds the wait: a re-capture that would end after it (judged by what the last one cost) is not taken, and the frame says it was still moving', async () => {
    useVirtualTime();
    const fake = device(['a', 'b', 'c', 'd', 'e', 'f'].map(frame));
    // Room for one 300 ms re-capture, not two: the first re-capture is taken
    // (nothing measured yet), costs 300 ms on the clock, and the next would
    // end at 600 — past a deadline at 450.
    const got = await captureFrame(fake, { deadline: performance.now() + 450 });
    expect(fake.screenshots).toHaveLength(2);
    expect(sleeps).toEqual([300]);
    expect(got.shot.equals(Shot.ofPng(frame('b')))).toBe(true);
    expect(got).toMatchObject({ stability: 'moving', captures: 2 });
  });

  it('an expired deadline still gets one honest look — the first capture is never skipped', async () => {
    useVirtualTime();
    const fake = device(['a', 'a'].map(frame));
    const got = await captureFrame(fake, { deadline: performance.now() - 1 });
    expect(fake.screenshots).toHaveLength(1);
    expect(sleeps).toEqual([]);
    // One capture says nothing about stability — decided here, once: no note for a tool that returns it.
    expect(got).toMatchObject({ stability: 'unjudged', captures: 1 });
    expect(unsettledNote(got)).toBeUndefined();
  });

  it('a deadline that still allows the stable pair returns `stability: settled` as usual', async () => {
    const fake = device(['a', 'a'].map(frame));
    const got = await captureFrame(fake, { deadline: performance.now() + 10_000 });
    expect(got).toMatchObject({ stability: 'settled', captures: 2 });
    expect(sleeps).toEqual([300]);
  });
});

/**
 * Element-region stability: beside a supplied tree, a caller may name the
 * rect it will measure, and two captures that differ only OUTSIDE it are
 * settled. The device here reports the SCREEN's 1000x2000 points and the
 * pngs are 100x200, so the scale is 0.1 and the card (x 100..900, y 200..300
 * in points) lands on png x 10..90, y 20..30 — the region check scales
 * exactly as the measured frame will.
 */
describe('captureFrame — stability over the caller\'s region', () => {
  const CARD = SCREEN.children[0].rect;
  /** A 100x200 png (or as tall as asked) with one pixel painted: (0, 0) is off the card, (50, 25) is inside it. */
  const painted = (x: number, y: number, value: number, height = 200): Buffer => {
    const image = new PNG({ width: 100, height });
    image.data.fill(255);
    image.data[(y * 100 + x) << 2] = value;
    return PNG.sync.write(image);
  };
  const clock = (tick: number) => painted(0, 0, tick);
  const spinner = (tick: number) => painted(50, 25, tick);
  /** Seven captures, each changing the one pixel at (x, y). */
  const ticking = (x: number, y: number) => device([1, 2, 3, 4, 5, 6, 7].map((t) => painted(x, y, t)));

  it('a clock ticking OUTSIDE the region does not keep the frame moving: settled on the first pair, the later capture returned', async () => {
    const fake = device([clock(1), clock(2), clock(3)]);
    const got = await captureFrame(fake, { tree: SCREEN, region: CARD });
    expect(got).toMatchObject({ stability: 'settled', settledOver: 'region', captures: 2 });
    expect(sleeps).toEqual([STABILITY_DELAY_MS]);
    // The capture that confirmed stability — the later of the pair — is the frame, and it is what gets measured.
    expect(got.shot.equals(Shot.ofPng(clock(2)))).toBe(true);
    expect(got.measured.image?.data[0]).toBe(2);
    expect(got.measured.scale).toMatchObject({ scale: 0.1 });
  });

  it('a change INSIDE the region still moves the frame, through the whole budget', async () => {
    const fake = device([1, 2, 3, 4, 5, 6, 7].map(spinner));
    const got = await captureFrame(fake, { tree: SCREEN, region: CARD });
    expect(got).toMatchObject({ stability: 'moving', captures: 6 });
    expect(fake.screenshots).toHaveLength(6);
    expect(sleeps).toEqual(Array(5).fill(STABILITY_DELAY_MS));
    expect(got.shot.equals(Shot.ofPng(spinner(6)))).toBe(true);
    // Only a settled frame says how it settled.
    expect(got.settledOver).toBeUndefined();
  });

  it('the deadline counts the region check as part of a re-capture\'s cost: it is measured AFTER the check, not before', async () => {
    useVirtualTime();
    const fake = ticking(50, 25); // inside the card: every region pair differs
    // The region check's device read stands in for its decode cost: 200 ms of virtual time per pair.
    fake.viewport = async () => {
      vi.advanceTimersByTime(200);
      return { width: 1000, height: 2000 };
    };
    // The first re-capture costs 300 (sleep) + 200 (region check) = 500 and
    // ends at 500; the next would end at 1000, past a deadline at 900. Timed
    // before the check (300 ms), it would look like it ends at 800 and be taken.
    const got = await captureFrame(fake, { tree: SCREEN, region: CARD, deadline: performance.now() + 900 });
    expect(got).toMatchObject({ stability: 'moving', captures: 2 });
    expect(sleeps).toEqual([STABILITY_DELAY_MS]);
  });

  /**
   * The compare covers EXACTLY the crop the measurement will read, no inset
   * and no missing edge: the card lands on png x 10..90, y 20..30, half-open,
   * so (10, 20) is its first pixel, (89, 29) its last, and (90, 29) the first
   * one past it.
   */
  it('the region\'s edges: a change on its first or last pixel moves the frame, one pixel past the last does not', async () => {
    const first = await captureFrame(ticking(10, 20), { tree: SCREEN, region: CARD });
    expect(first).toMatchObject({ stability: 'moving', captures: 6 });
    const last = await captureFrame(ticking(89, 29), { tree: SCREEN, region: CARD });
    expect(last).toMatchObject({ stability: 'moving', captures: 6 });
    const past = await captureFrame(ticking(90, 29), { tree: SCREEN, region: CARD });
    expect(past).toMatchObject({ stability: 'settled', settledOver: 'region', captures: 2 });
  });

  it('the region is scaled from the DEVICE screen first, as the measured frame is — not from the tree', async () => {
    // The device says 500x1000 points; the tree's root says 1000x2000. The
    // png scale is 0.2 (device), so the card lands on png x 20..100, y 40..60;
    // from the tree (0.1) it would land on y 20..30.
    const insideByDevice = ticking(50, 45);
    insideByDevice.viewportSize = { width: 500, height: 1000 };
    expect(await captureFrame(insideByDevice, { tree: SCREEN, region: CARD })).toMatchObject({ stability: 'moving', captures: 6 });
    const insideByTreeOnly = ticking(50, 25);
    insideByTreeOnly.viewportSize = { width: 500, height: 1000 };
    expect(await captureFrame(insideByTreeOnly, { tree: SCREEN, region: CARD })).toMatchObject({ stability: 'settled', settledOver: 'region', captures: 2 });
  });

  it('whole buffers that match are the fast path: the same count and sleeps as without a region, and no decode or device read in the wait', async () => {
    const fake = device([Buffer.from('not a png'), Buffer.from('not a png')]);
    let viewportReads = 0;
    fake.viewport = async () => {
      viewportReads += 1;
      throw new Error('the stability wait must not read the device for identical captures');
    };
    const got = await captureFrame(fake, { tree: SCREEN, region: CARD });
    expect(got).toMatchObject({ stability: 'settled', settledOver: 'screen', captures: 2 });
    expect(sleeps).toEqual([STABILITY_DELAY_MS]);
    // One read, and it is not the wait's: the frame reads the device screen
    // once AFTER the wait and BEFORE the decode, so a png that does not decode
    // still carries its window width, witnessed (here the read fails, and the
    // width is the tree's, saying so). A wait that read the device too would
    // make this 2 or more.
    expect(viewportReads).toBe(1);
    // The capture's own decode, after the wait, is the one that words the failure.
    expect(got.measured.error).toMatch(/^screenshot PNG decode failed: /);
    expect(got.measured).toMatchObject({ window: { width: 1000, note: expect.stringMatching(/^window width from the UI tree alone/) } });
  });

  it('a frame whose scale cannot be derived falls back to whole-screen stability: an off-element change is still moving', async () => {
    const fake = device([1, 2, 3, 4, 5, 6, 7].map(clock));
    fake.viewport = async () => {
      throw new Error('no idb');
    };
    // No device screen and a 0-wide root: the scale error the capture already carries (see "the one scale").
    const unscalable = node({ rect: { x: 0, y: 0, width: 0, height: 0 } });
    // A region that is on the png and clear of (0, 0) at ANY plausible scale,
    // so only the scale error — not an off-png landing — can keep this moving.
    const got = await captureFrame(fake, { tree: unscalable, region: { x: 10, y: 20, width: 10, height: 5 } });
    expect(got).toMatchObject({ stability: 'moving', captures: 6 });
    expect(sleeps).toEqual(Array(5).fill(STABILITY_DELAY_MS));
    expect(got.measured.scale?.error).toMatch(/screen width could not be inferred/);
  });

  it('a region that lands nowhere on the png falls back to whole-screen stability: an off-element change is still moving', async () => {
    const fake = device([1, 2, 3, 4, 5, 6, 7].map(clock));
    const got = await captureFrame(fake, { tree: SCREEN, region: { x: 0, y: 5000, width: 100, height: 100 } });
    expect(got).toMatchObject({ stability: 'moving', captures: 6 });
    expect(sleeps).toEqual(Array(5).fill(STABILITY_DELAY_MS));
  });

  it('a capture that does not decode falls back to whole-screen stability: every pair with one in it is moving', async () => {
    const garbage = (n: number) => Buffer.from(`not a png ${n}`);
    const fake = device([garbage(1), clock(1), garbage(2), clock(2), garbage(3), clock(3), garbage(4)]);
    const got = await captureFrame(fake, { tree: SCREEN, region: CARD });
    expect(got).toMatchObject({ stability: 'moving', captures: 6 });
    expect(sleeps).toEqual(Array(5).fill(STABILITY_DELAY_MS));
  });

  it('two captures of different sizes fall back to whole-screen stability, even when the region\'s bytes agree', async () => {
    // White everywhere: inside the card's rows (y 20..30) the two sizes hold the same bytes.
    const short = painted(0, 0, 255);
    const tall = painted(0, 0, 255, 300);
    const fake = device([short, tall, short, tall, short, tall, short]);
    const got = await captureFrame(fake, { tree: SCREEN, region: CARD });
    expect(got).toMatchObject({ stability: 'moving', captures: 6 });
  });

  it('a region is accepted only beside a supplied tree — the readTree and png-only arms reject it by type', async () => {
    const fake = device([clock(1), clock(1)]);
    // @ts-expect-error — the readTree arm has no tree until after the wait
    await captureFrame(fake, { readTree: true, region: CARD });
    // @ts-expect-error — the png-only arm has no tree at all
    await captureFrame(fake, { region: CARD });
    // Options built elsewhere get no excess-property check: the `region?: never`
    // fields are what refuse these two, not the literal's freshness.
    const readTreeOpts = { readTree: true as const, region: CARD };
    const pngOnlyOpts = { readTree: false as const, region: CARD };
    // @ts-expect-error — `region?: never` on the readTree arm
    await captureFrame(fake, readTreeOpts);
    // @ts-expect-error — `region?: never` on the png-only arm
    await captureFrame(fake, pngOnlyOpts);
  });
});

/**
 * The frame's types hold only the states `stableScreenshot` can produce, so a
 * consumer reading `settledOver` or `measured` has no impossible state to pick
 * a default for. The `@ts-expect-error` lines fail `npm run lint`
 * (tsconfig.test.json) as soon as a type admits the state.
 */
describe('Frame — the types admit only producible states', () => {
  it('`settledOver` is present exactly when the frame settled', () => {
    const shot = Shot.ofPng(frame('a'));
    const screen: Frame = { shot, stability: 'settled', settledOver: 'screen', captures: 2 };
    const moving: Frame = { shot, stability: 'moving', captures: 6 };
    // @ts-expect-error — a frame that never settled did not settle over anything
    const movingOverRegion: Frame = { shot, stability: 'moving', settledOver: 'region', captures: 6 };
    // @ts-expect-error — a settled frame says what it settled over
    const settledOverNothing: Frame = { shot, stability: 'settled', captures: 2 };
    void [screen, moving, movingOverRegion, settledOverNothing];
  });

  it('a supplied tree comes back on the frame: the `{tree}` arm has no treeless frame', async () => {
    const got = await captureFrame(device([frame('a'), frame('a')]), { tree: SCREEN });
    const treeFrame: TreeFrame = got;
    // @ts-expect-error — the frame `captureFrame(…, { tree })` returns has no measured arm without a tree
    const treeless: Extract<typeof got.measured, { tree?: undefined }> = { error: 'the tree read failed' };
    expect(treeFrame.measured.tree).toBe(SCREEN);
    void treeless;
  });
});

/**
 * Baseline creation's confirmation window: the settled pair is not enough
 * to STORE a frame, because a pair ≈0.95 s apart lands in phase with a ≈1 s
 * caret blink. The criterion the schedule meets is the simulation in
 * baseline-confirmation.test.ts; what is pinned here is the sequence and the
 * frame's report, with the recorded sleeps.
 */
describe('captureBaselineFrame — the confirmation window a baseline must hold still across', () => {
  it('a still screen: the pair, then four confirmations — six captures, and the only waits are the pair\'s 300 ms and the window\'s 300 ms', async () => {
    const fake = device([frame('a')]);
    const got = await captureBaselineFrame(fake);
    expect(got).toMatchObject({ stability: 'settled', settledOver: 'screen', confirmed: true, captures: 6 });
    expect(got.shot.equals(Shot.ofPng(frame('a')))).toBe(true);
    expect(fake.screenshots).toHaveLength(6);
    // A zero in the schedule is no sleep at all, not a recorded sleep(0).
    expect(BASELINE_CONFIRMATION_DELAYS_MS).toEqual([300, 0, 0, 0]);
    expect(sleeps).toEqual([STABILITY_DELAY_MS, 300]);
  });

  it('a change inside the window refuses the frame at that capture, keeps the settled shot, and words it as a periodic change — not as "each different from the last"', async () => {
    // a, a settle; the window sees a, a, then b — the blink's other phase.
    const fake = device(['a', 'a', 'a', 'a', 'b', 'a'].map(frame));
    const got = await captureBaselineFrame(fake);
    expect(got).toMatchObject({ stability: 'settled', confirmed: false, captures: 5 });
    // Stops at the differing capture: nothing taken after it.
    expect(fake.screenshots).toHaveLength(5);
    expect(sleeps).toEqual([STABILITY_DELAY_MS, 300]);
    expect(got.shot.equals(Shot.ofPng(frame('a')))).toBe(true);
    expect(unconfirmedReason(got)).toBe(
      'the screen did not settle: 5 captures — two consecutive ones matched, then a later confirming capture differed from them — a periodic change such as a blinking caret or a ticking clock, which a matching pair can land in phase with; hide or stop it (unfocus the field, freeze the clock) and re-run',
    );
  });

  it('the LAST confirmation counts too: a change on the fourth refuses', async () => {
    const fake = device(['a', 'a', 'a', 'a', 'a', 'b'].map(frame));
    const got = await captureBaselineFrame(fake);
    expect(got).toMatchObject({ confirmed: false, captures: 6 });
  });

  it('a frame that never settled gets no confirmation: the plain budget, `moving`, and no `confirmed` at all', async () => {
    const fake = device(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(frame));
    const got = await captureBaselineFrame(fake);
    expect(got).toMatchObject({ stability: 'moving', captures: 6 });
    expect(got.confirmed).toBeUndefined();
    expect(fake.screenshots).toHaveLength(6);
    expect(sleeps).toEqual(Array(5).fill(STABILITY_DELAY_MS));
  });

  it('confirms against the pair that SETTLED, after earlier motion: the window compares with the settled shot, not the first capture', async () => {
    const fake = device(['x', 'y', 'a', 'a'].map(frame));
    const got = await captureBaselineFrame(fake);
    expect(got).toMatchObject({ stability: 'settled', confirmed: true, captures: 8 });
    expect(got.shot.equals(Shot.ofPng(frame('a')))).toBe(true);
    expect(sleeps).toEqual([STABILITY_DELAY_MS, STABILITY_DELAY_MS, STABILITY_DELAY_MS, 300]);
  });
});

describe('captureFrame — the tree beside the png', () => {
  it('without a tree in play, the frame is the png alone: no tree read, no device read, no decode', async () => {
    const fake = device([Buffer.from('not a png'), Buffer.from('not a png')]);
    fake.uiTree = async () => {
      throw new Error('the capture must not read the tree unasked');
    };
    fake.viewport = async () => {
      throw new Error('the capture must not read the device unasked');
    };
    const got = await captureFrame(fake);
    expect(got.shot.equals(Shot.ofPng(Buffer.from('not a png')))).toBe(true);
    // A png-only frame reports nothing about a tree — not even a reason: it
    // asked for nothing more. It still says whether it settled.
    expect(got.measured).toBeUndefined();
    // It says HOW it settled — over the whole screen, the only answer without a region.
    expect(Object.keys(got)).toEqual(['shot', 'stability', 'settledOver', 'captures']);
    expect(got).toMatchObject({ stability: 'settled', settledOver: 'screen', captures: 2 });
  });

  it('readTree reads the tree with retry — a transient failure (uiautomator null root) is absorbed, 300 ms later', async () => {
    const fake = device([png(1000, 2000)]);
    const orig = fake.uiTree.bind(fake);
    let failures = 1;
    fake.uiTree = async () => {
      if (failures-- > 0) throw new Error('null root node returned by UiTestAutomationBridge');
      return orig();
    };
    const got = await captureFrame(fake, { readTree: true });
    expectMeasured(got);
    expect(got.measured.tree?.children[0]?.identifier).toBe('card');
    expect(failures).toBe(-1); // succeeded on the 2nd attempt
    // The stability wait, then one retry at the tree-read budget's 300 ms —
    // its own budget, named separately even though the numbers coincide.
    expect(sleeps).toEqual([300, 300]);
    expect(got.measured.error).toBeUndefined();
    expect(got.measured.scale).toMatchObject({ scale: 1, width: 1000 });
  });

  // D21: a read error no wait cures (idb's wedged accessibility service) is not retried — four more
  // reads 300 ms apart would only say it again. The frame carries it as any read failure, after the one attempt.
  it('a PersistentReadError is not retried: one attempt, its message on the frame, the png still returned', async () => {
    const fake = device([png(1000, 2000)]);
    let reads = 0;
    fake.uiTree = async () => {
      reads++;
      throw new PersistentReadError('wedged until a reboot\nthe cure');
    };
    const got = await captureFrame(fake, { readTree: true });
    expectMeasured(got);
    expect(reads).toBe(1);
    expect(got.shot.equals(Shot.ofPng(png(1000, 2000)))).toBe(true);
    expect(got.measured.error).toBe('UI tree read failed: wedged until a reboot\nthe cure');
    expect(sleeps).toEqual([300]); // the stability wait alone
  });

  it('a tree read that keeps failing lands on the frame as a reason naming the attempt count and the error — the png is still returned, nothing throws', async () => {
    const fake = device([png(1000, 2000)]);
    fake.uiTree = async () => {
      throw new Error('null root node');
    };
    const got = await captureFrame(fake, { readTree: true });
    expectMeasured(got);
    expect(got.shot.equals(Shot.ofPng(png(1000, 2000)))).toBe(true);
    expect(got.measured.tree).toBeUndefined();
    expect(got.measured.error).toMatch(/^UI tree read failed after 5 attempts: null root node$/);
    expect(got.measured.image).toBeUndefined();
    // One stability wait, then five attempts with four waits between them, each the tree-read budget's 300 ms.
    expect(sleeps).toEqual([300, 300, 300, 300, 300]);
  });

  it('tree: <node> measures the caller\'s own tree against the frame without reading one', async () => {
    const fake = device([png(1000, 2000)]);
    fake.uiTree = async () => {
      throw new Error('the poll owns the tree read');
    };
    const got = await captureFrame(fake, { tree: SCREEN });
    expect(got.measured.tree).toBe(SCREEN);
    expect(got.measured.image).toMatchObject({ width: 1000, height: 2000 });
    expect(got.measured.scale).toMatchObject({ scale: 1, width: 1000 });
  });

  it('an undecodable png keeps the tree and reports the reason; nothing is measured', async () => {
    const fake = device([Buffer.from('not a png')]);
    const got = await captureFrame(fake, { readTree: true });
    expectMeasured(got);
    expect(got.measured.tree).toBeDefined();
    expect(got.measured.image).toBeUndefined();
    // The frame's one sentence: pngjs's own words, then how to recover.
    expect(got.measured.error).toMatch(/^screenshot PNG decode failed: unrecognised content at end of stream — re-run; if it repeats/);
    // No adb or simctl here: a non-PNG is the adapter's refusal to word.
    expect(got.measured.error).toContain('a damaged PNG (it starts like one but does not decode)');
    expect(got.measured.error).not.toMatch(/adb|simctl/);
  });
});

describe('captureFrame — the one scale', () => {
  it('derives the scale from the DEVICE screen first, and says so when the tree disagrees', async () => {
    const fake = device([png(1000, 2000)]);
    fake.viewportSize = { width: 500, height: 1000 }; // the tree reads 1000 wide
    const got = await captureFrame(fake, { readTree: true });
    expectMeasured(got);
    expect(got.measured.scale).toMatchObject({ scale: 2, width: 500 });
    expect(got.measured.scale?.note).toMatch(/500x1000 DEVICE screen; the tree reads 1000/);
  });

  it('a device that will not say its size degrades the scale to the tree — it never fails the frame', async () => {
    const fake = device([png(1000, 2000)]);
    fake.viewport = async () => {
      throw new Error('idb describe returned no screen_dimensions');
    };
    const got = await captureFrame(fake, { readTree: true });
    expectMeasured(got);
    expect(got.measured.scale).toMatchObject({ scale: 1, width: 1000 });
    expect(got.measured.scale?.note).toMatch(/scaled from the UI tree/);
  });

  it('a scale that cannot be derived is carried as the frame\'s one failure reason, not thrown', async () => {
    const fake = device([png(1000, 2000)]);
    // No device screen, and a tree with a 0-wide root: nothing can answer.
    fake.viewport = async () => {
      throw new Error('no idb');
    };
    const got = await captureFrame(fake, { tree: node({ rect: { x: 0, y: 0, width: 0, height: 0 } }) });
    expect(got.measured.scale?.error).toMatch(/screen width could not be inferred/);
  });

  it('a tree the geometry walk cannot traverse fails the SCALE, not the frame — the png and the tree survive', async () => {
    const fake = device([png(1000, 2000)]);
    // A rect-less root — one that is not itself the window, so windowRect
    // (ui-tree/geometry.ts) scans its children for one — with no `children`
    // array to scan. The throw comes from that child scan inside
    // inferScreenSize, before any rect walk. Inside the capture it must stay
    // contained.
    const malformed = { ...node({ rect: { x: 0, y: 0, width: 0, height: 0 } }), children: undefined as unknown as UiNode[] };
    const got = await captureFrame(fake, { tree: malformed });
    expect(got.shot.equals(Shot.ofPng(png(1000, 2000)))).toBe(true);
    expect(got.measured.tree).toBe(malformed);
    expect(got.measured.scale?.error).toMatch(/^the png scale could not be derived from this tree: .* — the tree is not well-formed; dump it with ui_snapshot and re-run/);
  });
});

describe('measuredFrameFor — the pure tail captureFrame and the comparator fixtures share', () => {
  const decode = (buf: Buffer) => PNG.sync.read(buf);

  it('is exactly what captureFrame measures for the same tree, png and device screen', async () => {
    const fake = device([png(1000, 2000)]);
    fake.viewportSize = { width: 500, height: 1000 };
    const got = await captureFrame(fake, { tree: SCREEN });
    const direct = measuredFrameFor(SCREEN, decode(png(1000, 2000)), { width: 500, height: 1000 });
    // Same tree by identity, same scale (value AND wording), same pixels —
    // compared field by field: a deep-equal over two pngjs objects is slow
    // and compares decoder internals nobody reads.
    expect(got.measured.tree).toBe(SCREEN);
    expect(got.measured.scale).toEqual(direct.scale);
    expect(got.measured.scale).toMatchObject({ scale: 2, width: 500 });
    expect(got.measured.image?.width).toBe(direct.image.width);
    expect(got.measured.image?.height).toBe(direct.image.height);
    expect(Buffer.from(got.measured.image!.data).equals(Buffer.from(direct.image.data))).toBe(true);
  });

  it('without a device screen it scales from the tree — the comparator fixtures\' default', () => {
    const measured = measuredFrameFor(SCREEN, decode(png(1000, 2000)));
    expect(measured.scale).toMatchObject({ scale: 1, width: 1000 });
    expect(measured.scale.note).toMatch(/scaled from the UI tree/);
  });

  it('carries the window width beside the scale, judged by the same device screen', () => {
    const measured = measuredFrameFor(SCREEN, decode(png(1000, 2000)), { width: 2000, height: 4000 });
    expect(measured.window).toEqual({
      width: 1000,
      note: expect.stringMatching(/^window 1000 wide on a 2000x4000 DEVICE screen/),
    });
  });

  // A screen changed since the memoized read
  // is re-read once before a wider-than-screen refusal, and the frame's
  // scale and window both use what the device says now.
  it('re-reads the device screen once before a wider-than-screen refusal, and measures the frame by the fresh screen', async () => {
    const fake = new FakeAdapter({ s: node({ rect: { x: 0, y: 0, width: 1000, height: 2000 } }) }, 's');
    fake.nextScreenshot = png(1000, 2000);
    const reads: (boolean | undefined)[] = [];
    fake.viewport = async (opts?: { fresh?: boolean }) => {
      reads.push(opts?.fresh);
      return opts?.fresh === true ? { width: 1000, height: 2000 } : { width: 500, height: 1000 };
    };
    const got = await captureFrame(fake, { readTree: true });
    expectMeasured(got);
    expect(reads).toEqual([undefined, true]);
    expect(got.measured).toMatchObject({ window: { width: 1000 }, scale: { scale: 1, width: 1000 } });
    expect(got.measured).not.toHaveProperty('window.note');
    expect(got.measured).not.toHaveProperty('window.error');
  });

  it('a png that does not decode still carries its window, WITNESSED — the device is read before the decode', async () => {
    const fake = device([Buffer.from('not a png'), Buffer.from('not a png')]);
    fake.viewportSize = { width: 2000, height: 4000 };
    const got = await captureFrame(fake, { tree: SCREEN });
    expect(got.measured.error).toMatch(/^screenshot PNG decode failed: /);
    expect(got.measured).toMatchObject({
      window: { width: 1000, note: expect.stringMatching(/^window 1000 wide on a 2000x4000 DEVICE screen/) },
    });
  });

  it('a tree the geometry walk cannot traverse fails the WINDOW as a carried reason too, never throws', () => {
    const malformed = { ...node({ rect: { x: 0, y: 0, width: 0, height: 0 } }), children: undefined as unknown as UiNode[] };
    expect(measuredFrameFor(malformed, decode(png(1000, 2000))).window.error).toMatch(
      /^the window width could not be derived from this tree: .* — the tree is not well-formed/,
    );
  });

  it('a tree the geometry walk cannot traverse fails the SCALE as a carried reason, never throws', () => {
    const malformed = { ...node({ rect: { x: 0, y: 0, width: 0, height: 0 } }), children: undefined as unknown as UiNode[] };
    const measured = measuredFrameFor(malformed, decode(png(1000, 2000)));
    expect(measured.tree).toBe(malformed);
    expect(measured.image.width).toBe(1000);
    expect(measured.scale.error).toMatch(/^the png scale could not be derived from this tree: .* — the tree is not well-formed/);
  });
});

describe('pngRegion — the one rect → png mapping', () => {
  const png = { width: 200, height: 200 };

  it('clamps to the png and reports the clipped fraction; no inset unless asked', () => {
    // scale 3: raw region would be x -30 .. 270, y 2400 .. 2700 against a 2622-tall png.
    const got = pngRegion({ x: -10, y: 800, width: 100, height: 100 }, 3, { width: 1206, height: 2622 });
    expect(got).toMatchObject({ x0: 0, y0: 2400, x1: 270, y1: 2622 });
    // (300x300 scaled) → (270x222 on-png): a third of the area fell off.
    expect(got?.clipped).toBeCloseTo(1 - (270 * 222) / (300 * 300), 6);
    expect(pngRegion({ x: 10, y: 10, width: 100, height: 50 }, 1, png)).toEqual({ x0: 10, y0: 10, x1: 110, y1: 60, clipped: 0 });
  });

  it('applies the requested inset per edge (the color sampler\'s 12%)', () => {
    const got = pngRegion({ x: 10, y: 10, width: 100, height: 50 }, 1, png, 0.12);
    // inset: floor(100*0.12)=12 horizontally, floor(50*0.12)=6 vertically
    expect(got).toEqual({ x0: 22, y0: 16, x1: 98, y1: 54, clipped: 0 });
  });

  it('is undefined for a rect fully off the png, and the inset never empties a tiny one', () => {
    expect(pngRegion({ x: 0, y: 300, width: 10, height: 10 }, 1, png)).toBeUndefined();
    expect(pngRegion({ x: 0, y: 0, width: 2, height: 2 }, 1, png, 0.12)).toMatchObject({ x0: 0, y0: 0, x1: 2, y1: 2 });
  });
});

/**
 * The wait's floor under the adapter contract: DeviceAdapter.screenshot
 * throws on a failed capture (adapters/screenshot-bytes.ts), and an adapter
 * that returns 0 bytes anyway fails the capture here — two empty buffers are
 * `equals`, and without the floor they would come back `settled`.
 */
describe('captureFrame — an empty capture is no frame', () => {
  const EMPTY = /^the device adapter returned an empty screenshot \(0 bytes\) — no frame can settle on nothing/;

  it('two empty captures throw rather than settle', async () => {
    const fake = device([Buffer.alloc(0)]);
    await expect(captureFrame(fake)).rejects.toThrow(EMPTY);
    expect(fake.screenshots).toHaveLength(1);
  });

  it('an empty re-capture after a real one throws too — every capture of the wait is checked', async () => {
    const fake = device([frame('a'), Buffer.alloc(0)]);
    await expect(captureFrame(fake)).rejects.toThrow(EMPTY);
    expect(fake.screenshots).toHaveLength(2);
  });

  it('an empty capture in a baseline\'s confirmation window throws', async () => {
    const fake = device([frame('a'), frame('a'), Buffer.alloc(0)]);
    await expect(captureBaselineFrame(fake)).rejects.toThrow(EMPTY);
    expect(fake.screenshots).toHaveLength(3);
  });
});
