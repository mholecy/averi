import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PersistentReadError, type KeyboardWitness, type Point, type Rect, type SoftKeyboard, type UiNode } from '../../src/adapters/types.js';
import { ElementNotFoundError } from '../../src/interact/resolve.js';
import { tapElement } from '../../src/interact/tap.js';
import { DEFAULT_SCROLL_TIMEOUT_MS, describeScrollResult, scrollUntilVisible } from '../../src/interact/scroll.js';
import { timeoutText } from '../../src/interact/scroll-text.js';
import { bandNode, el, FakeAdapter, node, resetLayout, screen } from '../helpers/fake.js';
import { flingCarry, LazyList } from '../helpers/lazy-list.js';
import { SETTINGS_ROW_SLIVER } from '../helpers/synthetic-android-trees.js';
import { parseDump } from '../helpers/android-dumps.js';
import { remedyThenEscape } from '../helpers/escape-order.js';
import { boundReads } from '../helpers/terminal-read.js';
import { parseIdbDescribeAll as parseIdbDescribeAllOf } from '../../src/adapters/ios-tree-source.js';
import { NO_EYES } from '../helpers/eyes.js';
import { useVirtualTime } from '../helpers/virtual-time.js';

/** The driver's settle pause, observed (passed through to the real sleep): a test sets `onSleep` to see each pause in order with the device's calls. */
const pauses = vi.hoisted(() => ({ onSleep: undefined as ((ms: number) => void) | undefined }));
vi.mock('../../src/util/sleep.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/util/sleep.js')>();
  return {
    sleep: async (ms: number) => {
      pauses.onSleep?.(ms);
      return real.sleep(ms);
    },
  };
});

/**
 * `scroll_until` at the DRIVER (interact/scroll.ts#scrollUntilVisible), on a
 * FakeAdapter: what only a device can show — the stroke's points, the adb
 * queries a round costs, a read failure quoted end to end, the error
 * classes, the deadline passing during a stroke, the round bound counted in
 * tree reads. The round's rules — the judgement, the witness's ordering, the
 * confirming reads, the turn, stuck and exhausted, every failure's wording —
 * are observation tables in tests/interact/scroll-rounds.test.ts.
 */

const FAST = { eyes: NO_EYES, maxSwipes: 4, timeoutMs: 2_000, settleMs: 1 };

/** Fake whose target starts below the fold and moves up per swipe (viewport 1000x2000). */
function scrollingFake(startY: number, perSwipe = 600, height = 40) {
  resetLayout();
  const target = node({ role: 'button', identifier: 'submit_button', rect: { x: 0, y: startY, width: 100, height } });
  // The target moves with each swipe: it lies in a scroll view (WDA's unclipped `scrollable`, screen-sized), as content a stroke moves does (D87).
  const form = screen(el({ identifier: 'form_root' }), node({ role: 'scrollable', rect: { x: 0, y: 0, width: 1000, height: 2000 }, children: [target] }));
  class ScrollingFake extends FakeAdapter {
    override async swipe(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
      await super.swipe(from, to);
      target.rect = { ...target.rect, y: target.rect.y - perSwipe };
    }
  }
  return new ScrollingFake({ form }, 'form');
}

describe('scrollUntilVisible — the result says what the scroll achieved', () => {
  it('the default budget is the 15 s the scroll_until tool documents, named once', () => {
    expect(DEFAULT_SCROLL_TIMEOUT_MS).toBe(15_000);
  });

  it('swipes until the element intersects the viewport; content below → finger moves up', async () => {
    const fake = scrollingFake(3100); // needs 2 swipes to get under y=2000
    const result = await scrollUntilVisible(fake, { id: 'submit_button' }, FAST);
    expect(result).toEqual({ swipes: 2, visible: 1, clipped: [] });
    expect(fake.swipes).toHaveLength(2);
    expect(fake.swipes[0].to.y).toBeLessThan(fake.swipes[0].from.y);
    expect(describeScrollResult(result)).toBe('fully visible after 2 swipes');
  });

  it('0 swipes when already visible, and the selector-string vocabulary resolves the same way', async () => {
    const result = await scrollUntilVisible(scrollingFake(500), 'id:submit_button', FAST);
    expect(result).toEqual({ swipes: 0, visible: 1, clipped: [] });
    expect(describeScrollResult(result)).toBe('fully visible after 0 swipes');
  });

  it('a target under a pinned bar laid after it is not "fully visible": the driver swipes it out from under the bar (2026-10-09, the SWIFT form\'s CONTINUE)', async () => {
    // y 1960, 40 tall, under a bar at 1950–2000 drawn after the form: one swipe (600 up) clears it.
    const fake = scrollingFake(1960);
    fake.live().children.push(node({ role: 'button', label: 'Continue', identifier: 'continue', rect: { x: 0, y: 1950, width: 1000, height: 50 } }));
    const result = await scrollUntilVisible(fake, { id: 'submit_button' }, { ...FAST, fully: true });
    expect(result).toEqual({ swipes: 1, visible: 1, clipped: [] });
    expect(fake.swipes).toHaveLength(1);
  });

  it('reports the CLIPPED fraction and edges instead of a bare "visible" (the 2026-08-27 finding)', async () => {
    // 40px tall, stopping at y=1970 → a quarter of it below the fold, its centre (1990) still on screen — a plain stop
    // needs that (at y=1980 the centre lies on the edge, off screen, and the scroll goes on).
    const result = await scrollUntilVisible(scrollingFake(2570), { id: 'submit_button' }, FAST);
    expect(result).toEqual({ swipes: 1, visible: 0.75, clipped: ['bottom'] });
    expect(describeScrollResult(result)).toBe(
      'visible after 1 swipe — CLIPPED at bottom, 75% of it is in the viewport. A rect assert or screenshot on this element will measure the CLIPPED box',
    );
  });

  it('reports the read failure instead of "element never appeared" — and that is not ElementNotFoundError', async () => {
    const fake = scrollingFake(500);
    fake.uiTree = async () => {
      throw new Error('uiautomator dump returned no XML');
    };
    const error = await scrollUntilVisible(fake, 'id:below_fold', { eyes: NO_EYES, maxSwipes: 2, timeoutMs: 100, settleMs: 1 }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/last UI tree read failed: uiautomator dump returned no XML/);
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
    // No read read, so nothing was swiped: a swipe drawn blind could land on a sheet over the screen.
    expect(fake.swipes).toHaveLength(0);
    expect((error as Error).message).toMatch(/no swipe was sent; \d+ tree reads? took .*no UI tree read succeeded, and no swipe is drawn blind/);
  });
});

describe('scrollUntilVisible — a read error no wait cures ends the scroll at once', () => {
  // D21 (2026-10-31): D20's device run met idb's wedged accessibility service in a scroll_until and read it 133 times
  // over the 90 s budget before failing. A PersistentReadError is thrown as it came, after the one read, nothing swiped.
  it('a PersistentReadError is thrown after one read, with no swipe sent', async () => {
    const fake = scrollingFake(3100);
    const wedged = new PersistentReadError('wedged until a reboot');
    let reads = 0;
    // Bounded to the one read (D38, tests/helpers/terminal-read.ts).
    fake.uiTree = boundReads(1, async () => {
      reads++;
      throw wedged;
    });
    await expect(scrollUntilVisible(fake, 'id:submit_button', { eyes: NO_EYES, maxSwipes: 4, timeoutMs: 60_000, settleMs: 1 })).rejects.toBe(wedged);
    expect(reads).toBe(1);
    expect(fake.swipes).toHaveLength(0);
  });
});

describe('scrollUntilVisible — a timeout says what spent the budget', () => {
  // The reads are timed by the driver around each tree read, on the elapsed clock (util/clock.ts#monotonicNow): under
  // virtual time (tests/helpers/virtual-time.ts) a read takes what it moves the clocks by, and nothing else does.
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Each tree read takes `readMs`; `during(n)` runs inside the n-th read (from 0), after its time has passed. */
  function slowReads(readMs: number, during: (read: number) => void = () => {}) {
    useVirtualTime();
    const fake = scrollingFake(50_000, 10);
    const read = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async () => {
      vi.advanceTimersByTime(readMs);
      during(reads++);
      return read();
    };
    return fake;
  }

  it('a read that outlasts the budget: no swipe was sent, and the read time is quoted', async () => {
    const error = await scrollUntilVisible(slowReads(38_204), 'id:submit_button', { ...FAST, timeoutMs: 15_000 }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/^scroll_until id:submit_button failed after 38204ms \(timeout 15000ms; no swipe was sent; 1 tree read took 38204ms\) — /);
  });

  it('reads that spent it between swipes: the swipes sent, the reads counted, their total and the last', async () => {
    const fake = slowReads(6_000);
    const error = await scrollUntilVisible(fake, 'id:submit_button', { ...FAST, timeoutMs: 15_000 }).catch((e: unknown) => e);
    expect(fake.swipes).toHaveLength(2);
    expect((error as Error).message).toContain('failed after 18000ms (timeout 15000ms; 2 swipes sent; 3 tree reads took 18000ms, the last 6000ms)');
  });

  it('a wall clock set back an hour during a read stretches nothing: the same budget spent, the same read times quoted', async () => {
    const fake = slowReads(6_000, (read) => {
      if (read === 0) vi.setSystemTime(Date.now() - 3_600_000);
    });
    const error = await scrollUntilVisible(fake, 'id:submit_button', { ...FAST, timeoutMs: 15_000 }).catch((e: unknown) => e);
    expect(fake.swipes).toHaveLength(2);
    expect((error as Error).message).toContain('failed after 18000ms (timeout 15000ms; 2 swipes sent; 3 tree reads took 18000ms, the last 6000ms)');
  });

  it('a wall clock set forward a day during a read cuts nothing: the scroll goes on to the target within its budget', async () => {
    useVirtualTime();
    const fake = scrollingFake(3100);
    const read = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async () => {
      if (reads++ === 0) vi.setSystemTime(Date.now() + 86_400_000);
      return read();
    };
    const result = await scrollUntilVisible(fake, 'id:submit_button', { ...FAST, maxSwipes: 6, timeoutMs: 15_000 });
    expect(result).toMatchObject({ swipes: 2, visible: 1 });
  });

  it('the elapsed clock\'s fractions of a millisecond are said in whole milliseconds', () => {
    const reads = { count: 3, totalMs: 18_000.4999, lastMs: 5_999.5 };
    expect(timeoutText({ of: 'timeout', timeoutMs: 15_000, elapsedMs: 18_000.71, reads }, 2)).toMatch(
      /^after 18001ms \(timeout 15000ms; 2 swipes sent; 3 tree reads took 18000ms, the last 6000ms\)/,
    );
  });

  it('a read is timed alone, failed or not: the screen-size query after it is not read time, a read that threw is', async () => {
    useVirtualTime();
    const fake = scrollingFake(50_000, 10);
    const read = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async () => {
      vi.advanceTimersByTime(6_000);
      if (reads++ === 0) throw new Error('WDA /source timed out');
      return read();
    };
    const viewport = fake.viewport.bind(fake);
    fake.viewport = async () => {
      vi.advanceTimersByTime(500);
      return viewport();
    };
    const error = await scrollUntilVisible(fake, 'id:submit_button', { ...FAST, timeoutMs: 10_000 }).catch((e: unknown) => e);
    expect((error as Error).message).toContain('failed after 13000ms (timeout 10000ms; ');
    expect((error as Error).message).toContain('2 tree reads took 12000ms, the last 6000ms)');
  });
});

/**
 * 2026-10-08: the one stop that is absence is interact's ElementNotFoundError, so
 * an `optional:` scroll_until to an element not on this screen reads "(not
 * present)"; every stop where the element was seen stays a plain Error.
 */
describe('scrollUntilVisible — which stops are ElementNotFoundError', () => {
  it('no read at any swipe held a match: ElementNotFoundError, worded "element never appeared in the tree"', async () => {
    const error = await scrollUntilVisible(scrollingFake(500), 'id:nope', FAST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe('scroll_until id:nope failed after 4 swipes (maxSwipes) — element never appeared in the tree');
  });

  it('in the tree but never in the viewport: a plain Error — it was there', async () => {
    const error = await scrollUntilVisible(scrollingFake(50_000, 10), 'id:submit_button', FAST).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/element in tree but never intersected/);
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
  });

  it('matched on an early read and gone by the last: a plain Error, never ElementNotFoundError', async () => {
    resetLayout();
    const offscreen = screen(node({ role: 'button', identifier: 'row', rect: { x: 0, y: 50_000, width: 100, height: 40 } }));
    const empty = screen();
    let reads = 0;
    class LeavingFake extends FakeAdapter {
      override async uiTree() {
        return structuredClone(reads++ === 0 ? offscreen : empty);
      }
    }
    const error = await scrollUntilVisible(new LeavingFake({ offscreen }, 'offscreen'), 'id:row', FAST).catch((e: unknown) => e);
    expect(reads).toBeGreaterThan(1);
    expect(error).not.toBeInstanceOf(ElementNotFoundError);
  });
});

/**
 * 2026-10-08 (docs/bugs/2026-10-08-scroll-until-ignores-android-soft-keyboard.md):
 * the stop is judged, and the stroke drawn, in the screen ABOVE a shown soft
 * keyboard — read each round the way the tap guard and the pixel poll read it
 * (a reading, `readKeyboard`: the oracle on Android, the WDA band on iOS).
 */
describe('scrollUntilVisible — the soft keyboard', () => {
  /** The measured Android screen and IME (Pixel_3a, 1080x2220): `InsetsSource type=ITYPE_IME frame=[0,1398][1080,2220]`. */
  const IME: Rect = { x: 0, y: 1398, width: 1080, height: 822 };

  /**
   * A form whose content moves `perSwipe` up per content-down stroke — but
   * only a stroke that STARTS above `keyboardTop`: one that starts on a key
   * scrolls nothing, as measured (the content stayed at its offset, 15 s).
   */
  function formFake({ width, height, startY, rowHeight, perSwipe = 600, keyboardTop }: { width: number; height: number; startY: number; rowHeight: number; perSwipe?: number; keyboardTop?: number }) {
    resetLayout();
    const target = node({ role: 'button', identifier: 'priority_select', rect: { x: 66, y: startY, width: Math.min(948, width - 66), height: rowHeight } });
    const form = node({ role: 'container', rect: { x: 0, y: 0, width, height }, children: [target] });
    class FormFake extends FakeAdapter {
      override async swipe(from: Point, to: Point): Promise<void> {
        await super.swipe(from, to);
        if (keyboardTop !== undefined && from.y >= keyboardTop) return; // the stroke began on the keyboard
        target.rect = { ...target.rect, y: target.rect.y - perSwipe };
      }
    }
    return { fake: new FormFake({ form }, 'form'), target };
  }

  const androidForm = (opts: { startY: number; perSwipe?: number; witness?: KeyboardWitness; window?: SoftKeyboard; keyboardTop?: number }) => {
    const made = formFake({ width: 1080, height: 2220, rowHeight: 73, keyboardTop: IME.y, ...opts });
    made.fake.attachKeyboard(opts.window ?? { state: 'shown', frame: IME }, opts.witness ?? 'shown');
    return made;
  };

  it('Android, symptom 2: with the IME up the content-down stroke starts ABOVE it, so it scrolls — the old stroke started at y 1776, on a key', async () => {
    const { fake } = androidForm({ startY: 2900 });
    const result = await scrollUntilVisible(fake, 'id:priority_select', FAST);
    expect(result.swipes).toBe(3);
    for (const { from, to } of fake.swipes) {
      expect(from.y).toBeLessThan(IME.y);
      expect(to.y).toBeLessThan(from.y); // content below → finger up
    }
    // The same swipeVector over the box above the IME: centre 699, reach 0.3 × 1398 (swipeVectorAbove keeps a content-down stroke as is).
    expect(fake.swipes[0]).toEqual({ from: { x: 540, y: 1118 }, to: { x: 540, y: 280 } });
  });

  it('Android cost: ONE window query per round, the witness asked on each round the band matters — never remembered — and none on the moot stop; no key pressed', async () => {
    const { fake } = androidForm({ startY: 2900 });
    await scrollUntilVisible(fake, 'id:priority_select', FAST);
    expect(fake.attachedKeyboard.windowAnswers.queries).toBe(5); // 3 swipes, 4 reads, and the read confirming the stop held still
    expect(fake.attachedKeyboard.witnessAnswers.queries).toBe(3); // y 2900, 2300, 1700 matter; y 1100 (twice) is a moot clean stop
    expect(fake.keys).toEqual([]);
  });

  /**
   * The round's witness rules are observation tables in scroll-rounds.test.ts
   * (as `asks`); these are the same scenarios at the DRIVER, counted as the
   * fake oracle saw them — the queries a device would answer, which is what
   * the keyboard reading's cost table promises (ui-tree/keyboard-cover.ts).
   * `[window, panels, witness]`.
   */
  it.each([
    ['a band that changes nothing (a clean stop clear above it): no witness', { startY: 500 }, [], {}, [1, 1, 0]],
    ['a STALE window vetoed on a fully: true stop: asked once, nothing stroked', { startY: 1906, witness: 'hidden' }, [], { fully: true }, [1, 1, 1]],
    ['a vetoed band every round: asked again on each round it matters, never kept', { startY: 2900, witness: 'hidden', keyboardTop: undefined }, [], {}, [4, 4, 4]],
    ['a denial, then a real keyboard: asked again, confirmed', { startY: 2506, keyboardTop: undefined }, ['hidden', 'shown'], { fully: true }, [4, 4, 2]],
    ['a keyboard the scroll hides, the window left stale-shown: asked again, denied, and again at the confirming read', { startY: 2900, keyboardTop: undefined }, ['shown', 'hidden'], { fully: true }, [4, 4, 4]],
    ['the `unlocated` row on a DEFAULT clean stop: not asked', { startY: 500, window: { state: 'hidden' } as SoftKeyboard, witness: 'shown' as const }, [], {}, [1, 0, 0]],
  ] as const)('Android device queries at the driver — %s', async (_name, form, witnessQueue, opts, counts) => {
    const { fake } = androidForm(form);
    if (witnessQueue.length > 0) fake.attachedKeyboard.witnessAnswers.queue = [...witnessQueue];
    await scrollUntilVisible(fake, 'id:priority_select', { ...FAST, ...opts });
    const k = fake.attachedKeyboard;
    expect([k.windowAnswers.queries, k.panelsAnswers.queries, k.witnessAnswers.queries]).toEqual(counts);
  });

  it('a round whose tree did not read strokes in the box the last read round\'s band left: its touch-down above the IME, the band\'s stroke point for point', async () => {
    const { fake } = androidForm({ startY: 2900 });
    const real = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async () => {
      if (reads++ === 1) throw new Error('uiautomator dump returned no XML');
      return real();
    };
    await scrollUntilVisible(fake, 'id:priority_select', FAST);
    expect(fake.swipes[1]).toEqual({ from: { x: 540, y: 1118 }, to: { x: 540, y: 280 } }); // round 1, unread: round 0's band, not the whole screen's 1776
  });

  it('a witness that answers after the deadline counts against it: the clock is read again after the witness, so the stop it decides is reported unsettled, not confirmed past the deadline', async () => {
    const { fake } = androidForm({ startY: 1960 }); // under the IME → one stroke above it → 1360–1433, clipped at the band
    const keyboard = fake.attachedKeyboard;
    const witness = keyboard.witness.bind(keyboard);
    // The scroll's clock, on virtual time (tests/helpers/virtual-time.ts): it stands still but for the stop round's
    // witness, which takes 150 ms of a 100 ms budget.
    useVirtualTime();
    let asked = 0;
    keyboard.witness = async () => {
      if (asked++ === 1) vi.advanceTimersByTime(150);
      return witness();
    };
    let result;
    try {
      result = await scrollUntilVisible(fake, 'id:priority_select', { ...FAST, timeoutMs: 100 });
    } finally {
      vi.useRealTimers();
    }
    expect(result).toMatchObject({ swipes: 1, clipped: ['bottom'], keyboard: { state: 'shown', frame: IME }, settled: false });
    expect(keyboard.windowAnswers.queries).toBe(2); // the stroke's round and the stop's: no confirming read
  });

  it('a band whose top lies at the screen\'s bottom edge covers nothing on it: judged as no keyboard, not asked about', async () => {
    const offscreen = { state: 'shown', frame: { x: 0, y: 2220, width: 1080, height: 100 } } as const;
    const { fake } = androidForm({ startY: 2100, window: offscreen });
    expect(await scrollUntilVisible(fake, 'id:priority_select', FAST)).toEqual({ swipes: 0, visible: 1, clipped: [] });
    // …and on a round that strokes too: whole-screen, still no witness query.
    const scrolled = androidForm({ startY: 2900, window: offscreen, keyboardTop: undefined }).fake;
    await scrollUntilVisible(scrolled, 'id:priority_select', FAST);
    expect(scrolled.swipes[0]).toEqual({ from: { x: 540, y: 1776 }, to: { x: 540, y: 444 } });
    expect(scrolled.attachedKeyboard.witnessAnswers.queries).toBe(0);
  });

  it.each([
    ['hidden, witness hidden', { state: 'hidden' } as SoftKeyboard, 'hidden' as const, 1],
    ['unknown (fail open, the witness not asked)', { state: 'unknown' } as SoftKeyboard, 'shown' as const, 0],
  ])('Android, window %s: judged and swiped over the whole screen', async (_name, window, witness, witnessQueries) => {
    const { fake } = androidForm({ startY: 1906, window, witness });
    const result = await scrollUntilVisible(fake, 'id:priority_select', { ...FAST, fully: true });
    expect(result).toEqual({ swipes: 0, visible: 1, clipped: [] });
    expect(fake.attachedKeyboard.witnessAnswers.queries).toBe(witnessQueries);
  });

  it('window hidden, input method shown — the `unlocated` row: on a fully: true stop the result says the keyboard could not be placed, asked ONCE, and the line is not a clean "fully visible"', async () => {
    // Where an unlocated keyboard lies is unmeasured: here it eats no stroke.
    const { fake } = androidForm({ startY: 2900, window: { state: 'hidden' }, witness: 'shown', keyboardTop: undefined });
    const result = await scrollUntilVisible(fake, 'id:priority_select', { ...FAST, fully: true });
    expect(result).toEqual({ swipes: 2, visible: 1, clipped: [], keyboard: { state: 'unlocated' } }); // judged over the whole screen: there is no frame to exclude
    expect(fake.attachedKeyboard.witnessAnswers.queries).toBe(1);
    expect(describeScrollResult(result)).toBe(
      'visible after 2 swipes, NOT CONFIRMED UNCOVERED: the input method reports a soft keyboard shown, but the window state gives it no area on ' +
        'screen (one still coming up? not measured), so where it lies is unknown — it was not judged and may cover the element',
    );
    expect(fake.keys).toEqual([]);
  });
});

/**
 * 2026-10-08, the two "Device check" sections of
 * docs/bugs/2026-10-08-scroll-until-ignores-android-soft-keyboard.md and
 * At the driver: the stroke over a keyboard, the turned and
 * shortened strokes' points, the convergence a fling's physics needs the
 * real stroke lengths for, and the deadline passing during a stroke (the
 * rules behind them: tests/interact/scroll-rounds.test.ts).
 */
describe('scrollUntilVisible — after the device check', () => {
  /** The measured WDA pad on the iPhone 17 (402x874 pt): `role:keyboard 0 572 402 302`. */
  const WDA_BAND: Rect = { x: 0, y: 572, width: 402, height: 302 };
  /** The app's top bar under WDA (status bar + nav bar, title at y 73–95, ending ≈ y 116): a stroke touching down in it is ignored. */
  const TOP_BAR_BOTTOM = 116;

  /**
   * The SwiftUI form under WDA with the pad up. A stroke that touches down
   * in the top bar or on the pad moves nothing; any other moves the content
   * by the finger's travel — or, when `fling` is given, the reads after it
   * see the y values it lists (one per read, the last one standing; `null`:
   * gone from the tree, as a lazy list drops a row): a fling the settle
   * read catches mid-way.
   */
  function wdaForm(startY: number, fling?: (rect: Rect, travel: number) => (number | null)[], height = 52) {
    resetLayout();
    const target = node({ role: 'button', identifier: 'row', rect: { x: 24, y: startY, width: 354, height } });
    const root = node({ role: 'container', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [target, bandNode(WDA_BAND)] });
    let queued: (number | null)[] = [];
    class WdaFake extends FakeAdapter {
      reads = 0;
      /** Called inside each swipe — a test's clock. */
      onSwipe: () => Promise<void> = async () => {};
      override async uiTree() {
        this.reads++;
        const next = queued.shift();
        if (next === null) root.children = root.children.filter((c) => c !== target);
        else if (next !== undefined) target.rect = { ...target.rect, y: next };
        return super.uiTree();
      }
      override async swipe(from: Point, to: Point): Promise<void> {
        await super.swipe(from, to);
        await this.onSwipe();
        if (from.y < TOP_BAR_BOTTOM || from.y >= WDA_BAND.y) return;
        const travel = to.y - from.y;
        if (fling === undefined) target.rect = { ...target.rect, y: target.rect.y + travel };
        else queued = fling({ ...target.rect }, travel);
      }
    }
    const fake = new WdaFake({ s: root }, 's');
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.keyboardAdvice = 'ADVICE';
    return fake;
  }

  it('iOS (WDA): with the pad up a content-UP scroll touches down below the top bar (y 175) and moves the content — the stroke over the box above the pad touched down at y 114 and moved nothing', async () => {
    const fake = wdaForm(-586); // the measured debit_select, from a scrolled form
    const result = await scrollUntilVisible(fake, 'id:row', { ...FAST, direction: 'up', fully: true });
    expect(result).toEqual({ swipes: 3, visible: 1, clipped: [] }); // -586 → -303 → -20 → 263
    expect(fake.swipes[0]).toEqual({ from: { x: 201, y: 175 }, to: { x: 201, y: 458 } });
  });

  /**
   * The measured content-down fling under WDA: the 344-pt stroke moved the form 729–970 pt. A content-up
   * fling with the pad up is unmeasured. Each stroke moves the content `perPoint` times its travel.
   */
  const flinging = (downPerPoint: number, upPerPoint: number) => (rect: Rect, travel: number) => [
    Math.round(rect.y + travel * (travel < 0 ? downPerPoint : upPerPoint)),
  ];

  it.each([
    // Symmetric: 729 pt each way for a full stroke (344 pt down, 283 pt up). Full strokes both ways ping-pong 681 ↔ -48 to maxSwipes.
    ['symmetric 729/729', 729 / 344, 729 / 283, 2],
    // 681 / −729 down, 650 up: full strokes reach it only on the 6th swipe.
    ['681/−729 down, 650 up', 729 / 344, 650 / 283, 2],
  ])('convergence, %s: the turned stroke is halved, so the distance left shrinks whatever the app flings', async (_name, down, up, swipes) => {
    const fake = wdaForm(681, flinging(down, up));
    const result = await scrollUntilVisible(fake, 'id:row', { eyes: NO_EYES, fully: true, settleMs: 1, maxSwipes: 6 });
    expect(result).toEqual({ swipes, visible: 1, clipped: [] });
  });

  it('every turn halves the reach again: a fling that overshoots back the other way too still converges', async () => {
    // Down 2.12× (681 → -48); up 4.5×: the half stroke (142 pt) throws it back under the pad (591); the next turn, a quarter
    // (86 pt), lands it at 409.
    const fake = wdaForm(681, flinging(729 / 344, 4.5));
    expect(await scrollUntilVisible(fake, 'id:row', { eyes: NO_EYES, fully: true, settleMs: 1, maxSwipes: 6 })).toEqual({ swipes: 3, visible: 1, clipped: [] });
    expect(fake.swipes.map((s) => Math.abs(s.to.y - s.from.y))).toEqual([344, 142, 86]);
    expect(fake.swipes.map((s) => s.from.y)).toEqual([458, 175, 458]); // touch-downs where swipeVectorAbove put them
  });

  it.each([
    // Sideways: 648 full, then each direction change halves — 324, 162, 81, then 40.5 → the floor, 3 % of the WIDTH (32) under the slop's 48.
    ['right', 'x', [648, 324, 162, 81, 48]],
    // Up/down: 1332 full, 666, 333, 167, then 83 → 42 → the floor, 3 % of the HEIGHT 2220 (67) over the slop's 48.
    ['down', 'y', [1332, 666, 333, 167, 83, 67]],
  ] as const)('the stroke floor is a fraction of the box\'s side ALONG the stroke (1080x2220, content %s)', async (direction, axis, reaches) => {
    resetLayout();
    const far = axis === 'x' ? { x: -500, y: 500 } : { x: 100, y: -500 }; // beyond the far edge
    const near = axis === 'x' ? { x: 1500, y: 500 } : { x: 100, y: 3000 }; // short of it
    const target = node({ role: 'button', identifier: 'card', rect: { ...near, width: 300, height: 100 } });
    class PingPong extends FakeAdapter {
      override async swipe(from: Point, to: Point): Promise<void> {
        await super.swipe(from, to);
        const at = target.rect[axis] === near[axis] ? far : near; // every stroke flings it past the frame
        target.rect = { ...target.rect, ...at };
      }
    }
    const fake = new PingPong({ s: node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [target] }) }, 's');
    await scrollUntilVisible(fake, 'id:card', { ...FAST, direction, maxSwipes: reaches.length }).catch(() => undefined);
    expect(fake.swipes.map((s) => Math.abs(s.to[axis] - s.from[axis]))).toEqual(reaches);
  });

  it('a stop reached at the deadline is reported unconfirmed — no confirming read past it', async () => {
    const fake = wdaForm(681, () => [300, 300]);
    fake.onSwipe = () => new Promise((r) => setTimeout(r, 60)); // the deadline passes during the stroke
    const result = await scrollUntilVisible(fake, 'id:row', { eyes: NO_EYES, fully: true, settleMs: 1, timeoutMs: 30 });
    expect(result).toEqual({ swipes: 1, visible: 1, clipped: [], settled: false });
    expect(fake.reads).toBe(2);
  });

  it('every stroke and every confirming read is followed by the settle pause before the next read', async () => {
    const fake = wdaForm(681, () => [300, 300]);
    const events: string[] = [];
    const read = fake.uiTree.bind(fake);
    const swipe = fake.swipe.bind(fake);
    fake.uiTree = async () => (events.push('read'), read());
    fake.swipe = async (from, to) => (events.push('swipe'), swipe(from, to));
    pauses.onSleep = (ms) => events.push(`sleep:${ms}`);
    try {
      expect(await scrollUntilVisible(fake, 'id:row', { ...FAST, fully: true, settleMs: 7 })).toEqual({ swipes: 1, visible: 1, clipped: [] });
    } finally {
      pauses.onSleep = undefined;
    }
    expect(events).toEqual(['read', 'swipe', 'sleep:7', 'read', 'sleep:7', 'read']); // the stroke's round, the stop at 300, its confirmation
  });

  it('where the tree read waits for the screen at rest (treeReadSettles): no settle pause after a stroke, and the stop is that read\'s — a confirming read still gets its pause', async () => {
    const fake = Object.assign(wdaForm(681, () => [300, 300]), { treeReadSettles: true as const });
    const events: string[] = [];
    const read = fake.uiTree.bind(fake);
    const swipe = fake.swipe.bind(fake);
    let failFirst = true; // the call's first read fails: read again after a pause, never stroked blind (a confirm step)
    fake.uiTree = async () => {
      events.push('read');
      if (failFirst) {
        failFirst = false;
        throw new Error('uiautomator dump returned no XML: ERROR: could not get idle state.');
      }
      return read();
    };
    fake.swipe = async (from, to) => (events.push('swipe'), swipe(from, to));
    pauses.onSleep = (ms) => events.push(`sleep:${ms}`);
    try {
      expect(await scrollUntilVisible(fake, 'id:row', { ...FAST, fully: true, settleMs: 7 })).toEqual({ swipes: 1, visible: 1, clipped: [] });
    } finally {
      pauses.onSleep = undefined;
    }
    expect(events).toEqual(['read', 'sleep:7', 'read', 'swipe', 'read']); // the failed read's confirm, the stroke's round, the stop at 300 on the read after it
  });
});

describe('scrollUntilVisible — a list\'s end that rebounds (docs/bugs/2026-10-12-ios-scroll-until-never-reads-a-bouncing-list-end-as-exhausted.md)', () => {
  /** A list at its end, `About` at y 247: the first read after each stroke inside the bounce (each at another offset), every later one at rest. */
  function bouncing(dragSpeed?: number) {
    resetLayout();
    const about = node({ role: 'button', label: 'About', rect: { x: 16, y: 247, width: 370, height: 44 } });
    const s = node({ role: 'container', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [node({ role: 'text', label: 'General', rect: { x: 0, y: 62, width: 402, height: 44 } }), about] });
    const offsets = [173, 12, 120, 60, 150, 90];
    let fresh = false;
    class Bouncing extends FakeAdapter {
      readonly dragSpeed = dragSpeed;
      override async swipe(from: Point, to: Point, durationMs?: number): Promise<void> {
        await super.swipe(from, to, durationMs);
        fresh = true;
      }
      override async uiTree(): Promise<UiNode> {
        about.rect = { ...about.rect, y: fresh ? 247 - offsets[(this.swipes.length - 1) % offsets.length]! : 247 };
        fresh = false;
        return super.uiTree();
      }
    }
    return new Bouncing({ s }, 's');
  }

  it('a platform that flings (no drag speed): the read after each stroke caught inside the bounce is read again settled — "content exhausted" after 2 swipes, not the whole budget', async () => {
    const fake = bouncing();
    const error = await scrollUntilVisible(fake, 'text:"No Such Row"', { eyes: NO_EYES, settleMs: 0 }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/failed after 2 swipes \(the last 2, swiping down, did not change the screen: content exhausted/);
    expect(fake.swipes).toHaveLength(2);
  });

  it('a platform whose strokes drag (Android\'s drag speed): no settled read, the strokes run to maxSwipes', async () => {
    const fake = bouncing(0.45);
    const error = await scrollUntilVisible(fake, 'text:"No Such Row"', { eyes: NO_EYES, settleMs: 0 }).catch((e: unknown) => e);
    expect((error as Error).message).toContain('failed after 6 swipes (maxSwipes)');
  });
});

describe('scrollUntilVisible — the round bound', () => {
  it('at the defaults the rounds number at most 1 + (1 + SETTLE_CONFIRM_READS) × maxSwipes = 25: a target that leaves the frame every fourth read after a stroke', async () => {
    resetLayout();
    const target = node({ role: 'button', identifier: 't', rect: { x: 0, y: 3000, width: 100, height: 40 } });
    const s = screen(el({ identifier: 'root' }), target);
    let reads = 0;
    let afterStroke = 0;
    class Restless extends FakeAdapter {
      override async uiTree(): Promise<UiNode> {
        reads++;
        // Round 0 below the fold; after any stroke, three reads in the frame
        // each at a new y (a stop that never confirms), then one off it.
        if (this.swipes.length > 0) {
          const i = afterStroke++;
          target.rect = { ...target.rect, y: i % 4 === 3 ? 3000 : 100 + i * 10 };
        }
        return super.uiTree();
      }
    }
    const fake = new Restless({ s }, 's');
    const error = await scrollUntilVisible(fake, 'id:t', { eyes: NO_EYES, settleMs: 0 }).catch((e: unknown) => e);
    expect((error as Error).message).toContain('failed after 6 swipes (maxSwipes)');
    expect(fake.swipes).toHaveLength(6);
    expect(reads).toBe(25);
  });
});

describe('scrollUntilVisible — a fully: true stop flush with its clipping scroll container (Android, 2026-10-09)', () => {
  /** The SWIFT form: container [0,242][1080,1978] between the top bar and CONTINUE, 143-px rows; Fees third. */
  const FORM: Rect = { x: 0, y: 242, width: 1080, height: 1736 };
  const formLabels = ['Beneficiary', 'Amount', 'Fees', 'Priority', 'Reference', 'Note', 'IBAN', 'BIC', 'Bank', 'Address', 'City', 'Country', 'Purpose', 'Charges', 'Date'];
  /** Settings home: list [0,737][1080,2154], 198-px rows, a header above it. */
  const SETTINGS: Rect = { x: 0, y: 737, width: 1080, height: 1417 };
  const settingsLabels = ['Network', 'Devices', 'Apps', 'Notifications', 'Battery', 'Storage', 'Sound', 'Modes', 'Display', 'Wallpaper', 'Accessibility', 'Security'];

  it('the measured Fees row cut by the top bar (read {y:242, height:92}) is not "fully visible after 0 swipes": a probe toward its top, drawn inside the form, reveals it whole', async () => {
    const fake = new LazyList(formLabels, 143, FORM, { offset: 2 * 143 + 51 }); // Fees 51 px under the bar
    const result = await scrollUntilVisible(fake, 'text:"Fees"', { ...FAST, fully: true });
    expect(result).toEqual({ swipes: 1, visible: 1, clipped: [] });
    const [probe] = fake.swipes;
    expect(probe.to.y).toBeGreaterThan(probe.from.y); // the finger moves DOWN — content up, toward the cut — though the caller's direction is down
    expect(probe.from.y).toBeGreaterThanOrEqual(242); // touched down on the form, not the bar
    // A quarter of the form's 1042-px stroke, 261 px, capped at 0.08 of the 2220-px side (PROBE_MAX_TRAVEL_FRACTION): 177.
    expect(probe).toEqual({ from: { x: 540, y: 589 }, to: { x: 540, y: 766 } });
    expect(fake.rowRect('Fees')).toEqual({ x: 0, y: 368, width: 1080, height: 143 });
  });

  it('a row at the fold of Settings\' list (no chrome below it, read 31 px of 198): probed toward the bottom and revealed', async () => {
    const fake = new LazyList(settingsLabels, 198, SETTINGS); // Modes at 2123, cut at 2154
    const result = await scrollUntilVisible(fake, 'text:"Modes"', { ...FAST, fully: true });
    expect(result).toEqual({ swipes: 1, visible: 1, clipped: [] });
    expect(fake.swipes[0].to.y).toBeLessThan(fake.swipes[0].from.y);
  });

  it('a row cut by Settings\' header, at the top of the content: the probe touches down INSIDE the list (the screen box\'s would land on the header at y 444 and move nothing), reveals it, and the second and third — at the content\'s start — move nothing and end in the hedge', async () => {
    const fake = new LazyList(settingsLabels, 198, SETTINGS, { offset: 100 }); // Network at 637, read 737–835
    const result = await scrollUntilVisible(fake, 'text:"Network"', { ...FAST, fully: true });
    expect(fake.swipes.map((s) => s.from.y)).toEqual([1021, 1021, 1021]);
    expect(result).toEqual({ swipes: 3, visible: 1, clipped: [], flush: { edge: 'top', container: SETTINGS, checked: false, why: 'held', revealed: 100 } });
    expect(fake.rowRect('Network').height).toBe(198);
  });

  it('the first row at rest: two probes that move nothing — the stated cost (T12: one held probe may be a stroke the app did not take) — then "fully visible after 2 swipes", saying why', async () => {
    const fake = new LazyList(formLabels, 143, FORM);
    const result = await scrollUntilVisible(fake, 'text:"Beneficiary"', { ...FAST, fully: true });
    expect(fake.swipes).toHaveLength(2);
    expect(fake.swipes[1]).toEqual(fake.swipes[0]);
    expect(describeScrollResult(result)).toBe(
      "fully visible after 2 swipes; its top edge lies on its scroll container's (0,242 1080x1736), and 2 probe swipes toward it moved nothing — nothing of it is cut there",
    );
  });

  it('the parser marks the container: a scrollable="true" Compose View (role container) clips — the SWIFT dump, end to end through the parser', async () => {
    const tree = parseDump(`<hierarchy rotation="0">
<node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
  <node class="android.view.View" resource-id="swift_payment.form.top_bar" bounds="[0,0][1080,242]" />
  <node class="android.view.View" scrollable="true" bounds="[0,242][1080,1978]">
    <node class="android.view.View" resource-id="swift_payment.form.fees_select" bounds="[66,242][1014,334]" />
  </node>
  <node class="android.widget.Button" resource-id="swift_payment.form.continue_button" text="CONTINUE" bounds="[66,1979][1014,2111]" />
</node>
</hierarchy>`);
    const fake = new FakeAdapter({ s: tree }, 's');
    // The fake's tree never moves: the probe moves nothing, twice, and the stop is accepted as checked — what matters is that it was probed at all.
    const result = await scrollUntilVisible(fake, 'id:swift_payment.form.fees_select', { ...FAST, fully: true });
    expect(fake.swipes).toHaveLength(2);
    expect(result.flush).toEqual({ edge: 'top', container: FORM, checked: true });
  });
});

describe('scrollUntilVisible — strokes that drag, not fling, over the scroll container (Android, docs/bugs/2026-10-09-scroll-until-fling-skips-target-in-lazy-list.md)', () => {
  const SETTINGS: Rect = { x: 0, y: 737, width: 1080, height: 1417 };
  const settingsLabels = ['Network', 'Devices', 'Apps', 'Notifications', 'Battery', 'Storage', 'Sound', 'Modes', 'Display', 'Wallpaper', 'Accessibility', 'Security', 'Privacy', 'Location', 'Safety', 'Passwords', 'Digital', 'System', 'About'];

  it('measured: Settings\' Display, two rows below the fold — reached; every stroke drawn over the list at the drag speed (850 px in 851 ms) moves it about its own length, not 1.6×', async () => {
    const fake = new LazyList(settingsLabels, 198, SETTINGS, { carry: flingCarry, dragSpeed: 0.45 });
    const result = await scrollUntilVisible(fake, 'text:"Display"', { eyes: NO_EYES, fully: true, maxSwipes: 6, timeoutMs: 5_000, settleMs: 1 });
    expect(result.clipped).toEqual([]);
    expect(fake.rowRect('Display').height).toBe(198);
    for (const stroke of fake.swipes) {
      expect(stroke.from.y).toBeGreaterThanOrEqual(737); // on the list, not the header
      expect(stroke.durationMs).toBe(Math.max(300, Math.ceil((Math.abs(stroke.to.y - stroke.from.y) / 999) * 1000)));
    }
    expect(fake.swipes[0]).toEqual({ from: { x: 540, y: 1871 }, to: { x: 540, y: 1021 }, durationMs: 851 });
    for (const [i, moved] of fake.moves.entries()) {
      const travel = Math.abs(fake.swipes[i].to.y - fake.swipes[i].from.y);
      expect(Math.abs(moved)).toBeLessThanOrEqual(travel * 1.15); // the 300-ms stroke moved this list 1413 for 850
    }
  });

  it('measured: row_40 of a list that ends at row_36 — fails after the two strokes that no longer change the screen, not at the timeout; ElementNotFoundError, it never appeared', async () => {
    const rows = Array.from({ length: 37 }, (_, i) => `row_${i}`);
    const fake = new LazyList(rows, 198, SETTINGS, { carry: flingCarry, dragSpeed: 0.45, offset: 5_500 });
    const error = await scrollUntilVisible(fake, 'text:"row_40"', { eyes: NO_EYES, fully: true, maxSwipes: 6, timeoutMs: 15_000, settleMs: 1 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ElementNotFoundError);
    expect((error as Error).message).toBe(
      'scroll_until text:"row_40" failed after 3 swipes (the last 2, swiping down, did not change the screen: content exhausted, still loading, or the swipes were not taken) — element never appeared in the tree — if it lies above, try direction: "up"',
    );
  });

  it('an adapter with no drag speed (iOS) strokes at its own default duration — none is passed', async () => {
    const fake = new LazyList(settingsLabels, 198, SETTINGS);
    await scrollUntilVisible(fake, 'text:"Display"', { eyes: NO_EYES, maxSwipes: 6, timeoutMs: 5_000, settleMs: 1 });
    expect(fake.swipes.length).toBeGreaterThan(0);
    expect(fake.swipes.every((st) => st.durationMs === undefined)).toBe(true);
  });
});

/**
 * uiautomator cuts every rect to its scroller, so a node cut to a
 * sliver at the scroller's edge has its centre on the screen, and a plain stop there would stop on exactly the strip
 * the next tap refuses (tap-judgement.ts#TapJudge.aim). The plain stop scrolls on.
 */
describe('scrollUntilVisible — a plain stop does not stop on a sliver the tap refuses (2026-10-10)', () => {
  const FORM: Rect = { x: 0, y: 242, width: 1080, height: 1736 };
  /** mp-native's SWIFT form: the "Payment details" toggle (132 px whole, its button 12 px inside) at 1924 − offset, cut to the form as uiautomator cuts it; strokes on the form move it by the finger's travel, up to `max`. */
  class SwiftForm extends FakeAdapter {
    offset = 0;
    constructor(readonly max: number, readonly leaf = false, readonly covered = false) {
      super({ s: node({ role: 'container' }) }, 's');
      this.viewportSize = { width: 1080, height: 2220 };
    }
    override async uiTree(): Promise<UiNode> {
      // Cut at the form's bottom, 1978 — the toggle at 1979, as measured (`66,1924 948x55`, its button `66,1936 948x42`).
      const cut = (y: number, height: number, bottom: number): Rect => {
        const top = Math.max(y, FORM.y);
        return { x: 66, y: top, width: 948, height: Math.min(y + height, bottom) - top };
      };
      const y = 1924 - this.offset;
      const button = node({ role: 'button', rect: cut(y + 12, 108, 1978) });
      const label = node({ role: 'other', label: 'Payment details', rect: cut(y + 12, 108, 1978) }); // its leaf label, as dumped at 35d5997
      const toggle = node({ role: 'container', identifier: 'details_toggle', rect: cut(y, 132, 1979), children: this.leaf ? [] : [label, button] });
      return node({
        role: 'container',
        rect: { x: 0, y: 0, width: 1080, height: 2220 },
        children: [
          node({ role: 'container', clipsDescendants: true, rect: { ...FORM }, children: [toggle] }),
          node({ role: 'button', label: 'CONTINUE', rect: { x: 66, y: 1979, width: 948, height: 132 } }),
          // `covered`: a button pinned over the toggle's centre (540,1952) — a covered sliver.
          ...(this.covered ? [node({ role: 'button', label: 'Help', rect: { x: 400, y: 1900, width: 300, height: 78 } })] : []),
        ],
      });
    }
    override async swipe(from: Point, to: Point, durationMs?: number): Promise<void> {
      await super.swipe(from, to, durationMs);
      if (from.y >= FORM.y && from.y < FORM.y + FORM.height) this.offset = Math.min(this.max, Math.max(0, this.offset + from.y - to.y));
    }
  }

  it('the note\'s shape, 948x55 at the form\'s bottom: the plain scroll_until strokes on, stops with a tappable piece, and the tap then goes through', async () => {
    const fake = new SwiftForm(1000);
    fake.tap = async (x, y) => {
      fake.tapPoints.push({ x, y });
    };
    // One stroke over the form (finger up 1042 px, the content's end at 1000): the toggle whole at 66,924 948x132…
    expect(await scrollUntilVisible(fake, 'id:details_toggle', FAST)).toEqual({ swipes: 1, visible: 1, clipped: [] });
    expect(fake.swipes).toEqual([{ from: { x: 540, y: 1631 }, to: { x: 540, y: 589 } }]);
    // …where the tap then goes, at its centre, refused nothing.
    await tapElement(fake, 'id:details_toggle', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs: 60, pollMs: 2 });
    expect(fake.tapPoints).toEqual([{ x: 540, y: 990 }]);
  });

  it('the toggle\'s leaf label "Payment details" 66,1936 948x42, flush with the cut the toggle is a sliver at: the plain stop scrolls on for it too, and the tap then goes through', async () => {
    const fake = new SwiftForm(1000);
    fake.tap = async (x, y) => {
      fake.tapPoints.push({ x, y });
    };
    expect(await scrollUntilVisible(fake, 'label:"Payment details"', FAST)).toEqual({ swipes: 1, visible: 1, clipped: [] });
    await tapElement(fake, 'label:"Payment details"', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs: 60, pollMs: 2 });
    expect(fake.tapPoints).toEqual([{ x: 540, y: 990 }]);
  });

  it('the toggle\'s leaf label at the bound (maxSwipes: 0): the failure names the toggle it lies in', async () => {
    await expect(scrollUntilVisible(new SwiftForm(1000), 'label:"Payment details"', { ...FAST, maxSwipes: 0 })).rejects.toThrow(
      "stayed cut at its scroll container's bottom edge (container 0,242 1080x1736), as is the 66,1924 948x55 it lies in; only a 948x42 part of it shows, 42 deep across that edge, under the 65 a tap needs",
    );
  });

  it('no room to scroll it in (the content ends there): fails naming the cut, not "visible"', async () => {
    const fake = new SwiftForm(0);
    await expect(scrollUntilVisible(fake, 'id:details_toggle', FAST)).rejects.toThrow(
      "element is in the viewport but cut at its scroll container's bottom edge (container 0,242 1080x1736); only a 948x55 part of it shows, 55 deep across that edge, under the 65 a tap needs — and the content is exhausted",
    );
  });

  it('at the bound (maxSwipes: 0): the failure says what it was short of — the cut', async () => {
    const fake = new SwiftForm(1000);
    await expect(scrollUntilVisible(fake, 'id:details_toggle', { ...FAST, maxSwipes: 0 })).rejects.toThrow(
      "failed after 0 swipes (maxSwipes) — element reached the viewport but stayed cut at its scroll container's bottom edge (container 0,242 1080x1736); only a 948x55 part of it shows, 55 deep across that edge, " +
        'under the 65 a tap needs (last rect {"x":66,"y":1924,"width":948,"height":55}) — a tap refuses it so cut: scroll_until it first (if it is whole and only its own content runs to that edge, no scroll shows more: tap a child of it that lies clear of that edge, or tap by coordinates)',
    );
    expect(fake.swipes).toEqual([]);
  });

  // A26: the bound's quote of the tap is the tap's own remedy, word for word
  // (interact/touch-remedy.ts#touchRemedyText).
  it('at the bound, the quote of the tap is the tap\'s own refusal\'s remedy, word for word — the way past included', async () => {
    const fake = new SwiftForm(1000);
    const failed = await scrollUntilVisible(fake, 'id:details_toggle', { ...FAST, maxSwipes: 0 }).catch((e: Error) => e.message);
    const refused = await tapElement(fake, 'id:details_toggle', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs: 60, pollMs: 2 }).catch((e: Error) => e.message);
    const tapRemedy = /under the 65 a tap needs — (.*); nothing was tapped$/.exec(String(refused))?.[1];
    expect(tapRemedy).toBe('scroll_until it first (if it is whole and only its own content runs to that edge, no scroll shows more: tap a child of it that lies clear of that edge, or tap by coordinates)');
    expect(failed).toMatch(/ — a tap refuses it so cut: (.*)$/);
    expect(/ — a tap refuses it so cut: (.*)$/.exec(String(failed))?.[1]).toBe(tapRemedy);
  });

  // Cut before cover (ui-tree/standing.ts#Scene): a covered sliver fails naming the cut and its edge, so "that edge" is one the sentence named.
  it('a sliver also covered at its centre, stuck at the end of the content: the failure names the cut at the bottom edge, not the cover', async () => {
    await expect(scrollUntilVisible(new SwiftForm(0, false, true), 'id:details_toggle', FAST)).rejects.toThrow(
      "failed after 2 swipes — element is in the viewport but cut at its scroll container's bottom edge (container 0,242 1080x1736); only a 948x55 part of it shows, " +
        '55 deep across that edge, under the 65 a tap needs — and the content is exhausted: swiping down no longer moves it, and swiping up would only push it out ' +
        "through that edge. The rest of it stays past its container's edge at the end of the content",
    );
  });

  it('a sliver also covered at its centre, at the bound (maxSwipes: 0): what it was short of is the cut, with its direction', async () => {
    await expect(scrollUntilVisible(new SwiftForm(1000, false, true), 'id:details_toggle', { ...FAST, maxSwipes: 0 })).rejects.toThrow(
      "failed after 0 swipes (maxSwipes) — element reached the viewport but stayed cut at its scroll container's bottom edge (container 0,242 1080x1736); only a 948x55 " +
        'part of it shows, 55 deep across that edge, under the 65 a tap needs (last rect {"x":66,"y":1924,"width":948,"height":55}) — a tap refuses it so cut: scroll_until it first (if it is whole and only its own content runs to that edge, no scroll shows more: tap a child of it that lies clear of that edge, or tap by coordinates)',
    );
  });

  /** A form whose content starts at its top (offset 0 = at rest): a 132-px (or `height`) row at content y `y0`, its child `rel` inside it, cut to the form; strokes move the content, clamped to [0, 3000]. */
  class TopForm extends FakeAdapter {
    constructor(readonly y0: number, readonly height: number, readonly rel: [number, number], public offset: number) {
      super({ s: node({ role: 'container' }) }, 's');
      this.viewportSize = { width: 1080, height: 2220 };
    }
    override async uiTree(): Promise<UiNode> {
      const cut = (y: number, h: number): Rect => {
        const top = Math.max(y, FORM.y);
        return { x: 66, y: top, width: 948, height: Math.max(0, Math.min(y + h, FORM.y + FORM.height) - top) };
      };
      const y = this.y0 - this.offset;
      const inView = y + this.height > FORM.y && y < FORM.y + FORM.height;
      const row = node({ role: 'container', identifier: 'row', rect: cut(y, this.height), children: [node({ role: 'other', rect: cut(y + this.rel[0], this.rel[1] - this.rel[0]) })] });
      return node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [node({ role: 'container', clipsDescendants: true, rect: { ...FORM }, children: inView ? [row] : [] })] });
    }
    override async swipe(from: Point, to: Point, durationMs?: number): Promise<void> {
      await super.swipe(from, to, durationMs);
      this.offset = Math.min(3000, Math.max(0, this.offset + from.y - to.y));
    }
  }

  it('a sliver at the form\'s TOP under a default (down) scroll: it lies at the far edge, so the first stroke turns at once — one swipe, the row whole', async () => {
    const fake = new TopForm(1000, 132, [12, 120], 1000 + 132 - 242 - 40); // its bottom 40 px showing
    expect((await fake.uiTree()).children[0].children[0].rect).toEqual({ x: 66, y: 242, width: 948, height: 40 });
    expect(await scrollUntilVisible(fake, 'id:row', FAST)).toEqual({ swipes: 1, visible: 1, clipped: [] });
    expect(fake.swipes).toEqual([{ from: { x: 540, y: 589 }, to: { x: 540, y: 1110 } }]); // content down 521: a turn's half reach
    expect((await fake.uiTree()).children[0].children[0].rect.height).toBe(132);
  });

  it('the stated residual: a WHOLE 50-px row at rest at the list\'s top, its image flush with that top, reads cut — two unmoved strokes up, no stroke back down (it would push it out), and the failure says why', async () => {
    const fake = new TopForm(242, 50, [0, 40], 0);
    await expect(scrollUntilVisible(fake, 'id:row', FAST)).rejects.toThrow(
      "scroll_until id:row failed after 2 swipes — element is in the viewport but cut at its scroll container's top edge (container 0,242 1080x1736); only a 948x50 part of it shows, 50 deep across that edge, " +
        'under the 65 a tap needs — and the content is exhausted: swiping up no longer moves it, and swiping down would only push it out through that edge. ' +
        "The rest of it stays past its container's edge at the end of the content — a layout defect (no room beyond it?), or its own content runs to its edge, which reads as cut; " +
        'a tap refuses it so cut (if it is whole and only its own content runs to that edge, no scroll shows more: tap a child of it that lies clear of that edge, or tap by coordinates). Last rect {"x":66,"y":242,"width":948,"height":50} in a 1080x2220 viewport',
    );
    expect(fake.swipes).toEqual([
      { from: { x: 540, y: 589 }, to: { x: 540, y: 1110 } },
      { from: { x: 540, y: 589 }, to: { x: 540, y: 1110 } },
    ]);
    expect(fake.offset).toBe(0);
  });

  it('a classic-View row cut to 33 px at the list\'s TOP, its texts dumped inverted (SETTINGS_ROW_SLIVER): their clippedOut is the evidence — the plain stop does not stop on it', async () => {
    const fake = new FakeAdapter({ s: parseDump(SETTINGS_ROW_SLIVER) }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    await expect(scrollUntilVisible(fake, 'id:apps_row', { ...FAST, maxSwipes: 0 })).rejects.toThrow(
      "failed after 0 swipes (maxSwipes) — element reached the viewport but stayed cut at its scroll container's top edge (container 0,297 1080x1857)",
    );
  });

});

describe('scrollUntilVisible — nested clipping containers and a loading list', () => {
  const LIST: Rect = { x: 0, y: 242, width: 1080, height: 1736 };
  /** A list holding a horizontal carousel cut by the list's bottom to `strip` px, a card in it flush with its bottom. */
  function carouselTree(strip: number): UiNode {
    const card = node({ role: 'button', identifier: 'card', rect: { x: 40, y: 1978 - strip + 4, width: 600, height: strip - 4 } });
    const carousel = node({ role: 'scrollable', identifier: 'carousel', rect: { x: 0, y: 1978 - strip, width: 1080, height: strip }, clipsDescendants: true, children: [card] });
    const list = node({ role: 'container', identifier: 'list', rect: { ...LIST }, clipsDescendants: true, children: [carousel] });
    return node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [list] });
  }

  it.each([30, 78])('a card in a carousel cut to a %i-px strip: the probe is drawn over the list, a real stroke (177 px), never an 18-px tap on the card', async (strip) => {
    const fake = new FakeAdapter({ s: carouselTree(strip) }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    const result = await scrollUntilVisible(fake, 'id:card', { ...FAST, fully: true });
    // The list's lower touch-down, finger up 177; the same again as it held (T12).
    expect(fake.swipes).toEqual([
      { from: { x: 540, y: 1631 }, to: { x: 540, y: 1454 } },
      { from: { x: 540, y: 1631 }, to: { x: 540, y: 1454 } },
    ]);
    expect(result.flush?.checked).toBe(true); // the static fake moves nothing: accepted, after two strokes that could have moved it
  });

  it('a probe whose container has room on the screen but not above the IME is not drawn over the whole screen: no swipe, reported unchecked (`room`) — not "nothing of it is cut there" after a stroke that touched down off the list', async () => {
    const IME: Rect = { x: 0, y: 1398, width: 1080, height: 822 };
    const row = node({ role: 'button', identifier: 'row', rect: { x: 66, y: 1340, width: 948, height: 50 } });
    const under = node({ role: 'container', identifier: 'list', rect: { x: 0, y: 1340, width: 1080, height: 800 }, clipsDescendants: true, children: [row] });
    const fake = new FakeAdapter({ s: node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [under] }) }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    fake.attachKeyboard({ state: 'shown', frame: IME }, 'shown');
    const result = await scrollUntilVisible(fake, 'id:row', { ...FAST, fully: true });
    expect(fake.swipes).toEqual([]);
    expect(result.flush).toEqual({ edge: 'top', container: under.rect, checked: false, why: 'room' });
  });

  it('no screen box at all (the device 0x0, a tree with no geometry): the round judges on, and the stroke it asks for throws screenBox\'s error — nothing swiped', async () => {
    const zero = { x: 0, y: 0, width: 0, height: 0 };
    const fake = new FakeAdapter({ s: node({ role: 'container', rect: zero, children: [node({ role: 'button', identifier: 'row', rect: zero })] }) }, 's');
    fake.viewportSize = { width: 0, height: 0 };
    await expect(scrollUntilVisible(fake, 'id:row', FAST)).rejects.toThrow(
      new Error('No screen box to swipe in: the device reported 0x0, and the UI tree has no geometry — nothing was swiped. Check the device answers (`adb shell wm size` / `idb describe`) and retry.'),
    );
    expect(fake.swipes).toEqual([]);
  });

  it('a list still loading its next page (a spinner below the last row) is not called exhausted after two strokes — the scroll runs to its bound', async () => {
    const SETTINGS: Rect = { x: 0, y: 737, width: 1080, height: 1417 };
    const rows = Array.from({ length: 20 }, (_, i) => `row_${i}`);
    const fake = new LazyList(rows, 198, SETTINGS, { offset: 10_000 });
    const read = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      const tree = await read();
      return { ...tree, children: [...tree.children, node({ role: 'progress', rect: { x: 500, y: 2100, width: 80, height: 80 } })] };
    };
    const error = await scrollUntilVisible(fake, 'text:"row_40"', { eyes: NO_EYES, maxSwipes: 4, timeoutMs: 5_000, settleMs: 1 }).catch((e: unknown) => e);
    expect((error as Error).message).toContain('failed after 4 swipes (maxSwipes)');
  });
});

/**
 * A selector matching two nodes — a container and its button sharing an id — judged by
 * scroll_until on the match more of which showed (the container, its centre clear) would be refused by the next tap,
 * which acts on the button (resolveNow's preference for a sole interactive match). The scroll judges the tap's match.
 */
describe('scrollUntilVisible — the match the next tap acts on', () => {
  const ios = (children: UiNode[]) => {
    // idb's flat list, as the 0×0 root says: no ancestry told.
    const fake = new FakeAdapter({ s: node({ role: 'container', rect: { x: 0, y: 0, width: 0, height: 0 }, flatList: true, children }) }, 's');
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    return fake;
  };
  const APP = node({ role: 'other', label: 'app', rect: { x: 0, y: 0, width: 402, height: 874 } });
  const BAR = node({ role: 'button', label: 'Continue', identifier: 'cont', rect: { x: 24, y: 780, width: 354, height: 44 } });

  it('a container and its button sharing an id: the button is judged — its centre under the bar, no stop — as the tap would refuse it', async () => {
    const fake = ios([
      APP,
      node({ role: 'container', identifier: 'prio', rect: { x: 24, y: 700, width: 354, height: 130 } }),
      node({ role: 'button', identifier: 'prio', label: 'Priority', rect: { x: 24, y: 771, width: 354, height: 52 } }),
      BAR,
    ]);
    await expect(scrollUntilVisible(fake, 'id:prio', { eyes: NO_EYES, maxSwipes: 0, settleMs: 0 })).rejects.toThrow(
      'scroll_until id:prio failed after 0 swipes (maxSwipes) — element reached the viewport but stayed under button "Continue" (24,780 354x44, reaching 24,780 354x94) at its centre (201,797), drawn over it — 17% of it shows (last rect {"x":24,"y":771,"width":354,"height":52})',
    );
  });

  it('…and with no one match the tap prefers (two non-interactive nodes), every match is judged: the one that stops wins', async () => {
    const fake = ios([
      APP,
      node({ role: 'text', identifier: 'prio', label: 'Priority', rect: { x: 24, y: 700, width: 354, height: 40 } }),
      node({ role: 'text', identifier: 'prio', label: 'Priority hint', rect: { x: 24, y: 771, width: 354, height: 52 } }),
      BAR,
    ]);
    expect(await scrollUntilVisible(fake, 'id:prio', { eyes: NO_EYES, maxSwipes: 0, settleMs: 0 })).toEqual({ swipes: 0, visible: 1, clipped: [] });
  });
});

/**
 * iOS's status band is off the screen for `scroll_until`'s stop too (2026-10-09, device check C3-1.3 of
 * docs/bugs/2026-10-08-tap-and-scroll-until-ignore-pinned-app-chrome.md): one 0.3-s stroke (`idb ui swipe 201 699 201
 * 175`) flung `priority_select` from 771 to `24,-20`, its centre (201,6) — on the screen and under no tree node — and
 * the plain stop stopped there; the tap that followed went to the status bar. adapters/ios-screen-bands.ts#iosStatusBand.
 */
describe('scroll_until and iOS\'s status band (2026-10-09)', () => {
  /** The SWIFT form as idb lists it, `priority_select` (at `start`, else where the fixture has it) moved by each stroke to the next of `ys` (the last one standing). */
  async function flungForm(platform: 'ios' | 'android', ys: number[], start?: number) {
    const { readFile } = await import('node:fs/promises');
    const { parseIdbDescribeAll } = await import('../../src/adapters/ios-tree-source.js');
    const tree = parseIdbDescribeAll(await readFile(new URL('../fixtures/idb-swift-form-continue.json', import.meta.url), 'utf8'));
    const row = tree.children.find((n) => n.identifier === 'swift_payment.form.priority_select')!;
    if (start !== undefined) row.rect = { ...row.rect, y: start };
    class Flung extends FakeAdapter {
      override async swipe(from: Point, to: Point): Promise<void> {
        await super.swipe(from, to);
        row.rect = { ...row.rect, y: ys.length > 1 ? ys.shift()! : ys[0] };
      }
    }
    const fake = new Flung({ form: tree }, 'form');
    fake.platform = platform;
    fake.keyboard = undefined;
    // What each adapter's viewport reports: the iOS adapter adds the band (adapters/ios-screen-bands.ts), Android none.
    fake.viewportSize = platform === 'ios' ? { width: 402, height: 874, statusBand: 62 } : { width: 402, height: 874 };
    return fake;
  }

  it('the measured fling to y -20 is no stop: the scroll turns back and stops where the tap will open the row', async () => {
    const fake = await flungForm('ios', [-20, 550]);
    const result = await scrollUntilVisible(fake, 'id:swift_payment.form.priority_select', FAST);
    expect(result).toEqual({ swipes: 2, visible: 1, clipped: [] });
    expect(fake.swipes).toEqual([
      { from: { x: 201, y: 699 }, to: { x: 201, y: 175 } }, // the measured stroke
      { from: { x: 201, y: 175 }, to: { x: 201, y: 437 } }, // turned back, half its reach
    ]);
  });

  /** The turned stroke the measured run drew second: content up, from y 175, half the reach. */
  const TURNED = { from: { x: 201, y: 175 }, to: { x: 201, y: 437 } };

  it('a row lying wholly in the band (y 10–62): no plain stop and no fully: true one — and the next stroke is turned back at once, the band being past the far edge', async () => {
    for (const fully of [false, true]) {
      const fake = await flungForm('ios', [10, 550]);
      expect(await scrollUntilVisible(fake, 'id:swift_payment.form.priority_select', { ...FAST, fully })).toEqual({ swipes: 2, visible: 1, clipped: [] });
      expect(fake.swipes[1]).toEqual(TURNED);
    }
  });

  it('a row whose centre lies in the band with part of it below (34–86, centre (201,60)): no stop, turned back', async () => {
    const fake = await flungForm('ios', [34, 550]);
    expect(await scrollUntilVisible(fake, 'id:swift_payment.form.priority_select', FAST)).toEqual({ swipes: 2, visible: 1, clipped: [] });
    expect(fake.swipes[1]).toEqual(TURNED);
  });

  // docs/bugs/2026-10-09-ios-scroll-until-never-turns-back-when-target-stays-clipped-or-in-status-band.md: measured, six
  // `201 699 201 175` strokes to maxSwipes from a row resting at y 20, and "content exhausted … a layout defect" from -20.
  it.each([20, -20])('a row RESTING at y %d (its centre in the band, or across the top edge): the first stroke is the turned one — the measured 262-pt stroke back', async (start) => {
    for (const fully of [false, true]) {
      const fake = await flungForm('ios', [563], start);
      expect(await scrollUntilVisible(fake, 'id:swift_payment.form.priority_select', { ...FAST, fully })).toEqual({ swipes: 1, visible: 1, clipped: [] });
      expect(fake.swipes).toEqual([TURNED]);
    }
  });

  /** The way the finger moved: +1 down (content up), -1 up (content down). */
  const fingerWay = (sw: { from: Point; to: Point }): number => Math.sign(sw.to.y - sw.from.y);
  /**
   * A target pinned with its centre in the band, the default direction down (2026-10-09, docs/bugs/2026-10-09-ios-scroll-
   * until-never-turns-back-when-target-stays-clipped-or-in-status-band.md): turned up at once — it lies at the edge a down
   * stroke pushes it out through — up twice, then one stroke down, the way never stroked, before it is called pinned.
   */
  const PINNED_STROKES = [1, 1, -1];

  /** A screen that does not scroll, holding one image at `rect`. */
  const still = (rect: Rect) => {
    resetLayout();
    const root = screen(el({ identifier: 'root' }), node({ role: 'image', identifier: 'hero', rect }));
    root.rect = { x: 0, y: 0, width: 402, height: 874 };
    const fake = new FakeAdapter({ s: root }, 's');
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874, statusBand: 62 };
    return fake;
  };

  it('a header whose centre stays in the band (0,0 402x106 on a screen that does not scroll): the failure names iOS\'s status bar — no clip, no layout defect', async () => {
    const fake = still({ x: 0, y: 0, width: 402, height: 106 });
    const error = (await scrollUntilVisible(fake, 'id:hero', FAST).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(fake.swipes.map(fingerWay)).toEqual(PINNED_STROKES);
    expect(error.message).toContain("its centre stays under the status bar at (201,53), in the top 62 of the screen (tree units), where a tap goes to the status bar");
    expect(error.message).not.toMatch(/CLIPPED|layout defect|fully revealed/);
  });

  // `fully` judges clipping against the whole screen, but the stop also needs the centre
  // below the band — full-bleed content whose ROUNDED centre lies in the band (at y 0: 122 pt or less under 62) never
  // stops, and says why. At 123 pt its centre 61.5 rounds to 62, and it stops.
  it('full-bleed content shorter than twice the band (0,0 402x106, centre y 53): no fully: true stop either — the failure names the status bar, no clip', async () => {
    const fake = still({ x: 0, y: 0, width: 402, height: 106 });
    const error = (await scrollUntilVisible(fake, 'id:hero', { ...FAST, fully: true }).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(fake.swipes.map(fingerWay)).toEqual(PINNED_STROKES);
    expect(error.message).toContain("its centre stays under the status bar at (201,53), in the top 62 of the screen (tree units), where a tap goes to the status bar");
    expect(error.message).not.toMatch(/CLIPPED|layout defect|fully revealed/);
  });

  // docs/bugs/2026-10-09-ios-scroll-until-never-turns-back-when-target-stays-clipped-or-in-status-band.md: the row lies
  // at the edge a down stroke pushes it out through, so the scroll turns up itself, at once; stuck that way, it swipes
  // once down — the way never stroked — and then says it is pinned. `direction: "up"` from the start: up twice, once
  // down, the same sentence.
  it('a screen that does not scroll, the target under the bar (24,10 354x52): both directions are swiped before it is called pinned — no "try direction"', async () => {
    const pinned =
      "its centre stays under the status bar at (201,36), in the top 62 of the screen (tree units), where a tap goes to the status bar, and the content is exhausted: " +
      'swiping up no longer moves it out from under the status bar, nor does swiping down — ' +
      'it is pinned under the status bar (a layout that does not keep clear of it?), and no step taps it.';
    for (const direction of ['down', 'up'] as const) {
      const fake = still({ x: 24, y: 10, width: 354, height: 52 });
      const error = (await scrollUntilVisible(fake, 'id:hero', { ...FAST, direction }).catch((e: unknown) => e)) as Error;
      expect(error.message).toContain(pinned);
      // the finger's way: down (+1) is content up
      expect(fake.swipes.map(fingerWay)).toEqual(PINNED_STROKES);
    }
  });

  // Review of the at-the-far-edge turn (2026-10-09): replays on the SWIFT fixture, the content following the finger.
  /** The SWIFT form, `priority_select` at `start`, moved by `moveBy(finger travel, y)` after each stroke. */
  async function following(start: number, moveBy: (travel: number, y: number) => number) {
    const { readFile } = await import('node:fs/promises');
    const { parseIdbDescribeAll } = await import('../../src/adapters/ios-tree-source.js');
    const tree = parseIdbDescribeAll(await readFile(new URL('../fixtures/idb-swift-form-continue.json', import.meta.url), 'utf8'));
    const row = tree.children.find((n) => n.identifier === 'swift_payment.form.priority_select')!;
    row.rect = { ...row.rect, y: start };
    class Following extends FakeAdapter {
      override async swipe(from: Point, to: Point): Promise<void> {
        await super.swipe(from, to);
        row.rect = { ...row.rect, y: moveBy(to.y - from.y, row.rect.y) };
      }
    }
    const fake = new Following({ form: tree }, 'form');
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874, statusBand: 62 };
    return fake;
  }

  it.each([785, 790])('a row coming in from below whose top is under CONTINUE (24,780 354x44) at y %d, direction down: one stroke on — CONTINUE lies in the near half, no turn', async (start) => {
    const fake = await following(start, (travel, y) => y + travel);
    expect(await scrollUntilVisible(fake, 'id:swift_payment.form.priority_select', { ...FAST, maxSwipes: 6 })).toEqual({ swipes: 1, visible: 1, clipped: [] });
    expect(fake.swipes).toEqual([{ from: { x: 201, y: 699 }, to: { x: 201, y: 175 } }]);
  });

  // CONTINUE's FRAME (780–824) lies over neither edge of the row at 776–828, so with the far
  // side read off it the scroll would swipe up twice more, unmoved, before the stuck turn; idb's list pins CONTINUE,
  // whose reach runs to the screen's bottom (draw-order.ts#bottomPinned) — over the row's far (bottom) side.
  it('direction up, fully: true, from -20 flung to 776 — its top under CONTINUE, and CONTINUE\'s reach (down to 874) over its bottom: turned at once, the stroke back reveals it — not "a layout defect"', async () => {
    const fake = await following(-20, (travel, y) => (travel > 0 ? 776 : y + travel));
    expect(await scrollUntilVisible(fake, 'id:swift_payment.form.priority_select', { ...FAST, maxSwipes: 6, direction: 'up', fully: true })).toEqual({ swipes: 2, visible: 1, clipped: [] });
    expect(fake.swipes.map(fingerWay)).toEqual([1, -1]);
  });

});

/**
 * idb's keyboard band in the stroke box (round 7, 2026-10-10; docs/bugs/2026-10-09-ios-idb-scroll-stroke-starts-on-the-
 * soft-keyboard.md): idb marks no keyboard node, so the reading saw none and every stroke was `201 699 201 175` — a
 * touch-down on the keys (`Z X C V`, `5`), the form never scrolled, and the reply said "content exhausted". The band's
 * line (ui-tree/keyboard-position.ts#KeyboardPosition.line) ends the stroke box, and (owner decision D2) the judgement
 * is made above it.
 */
describe('scroll_until over idb\'s soft keyboard', () => {
  const NO_STROKE_ON_KEYS = 'never on the keys';
  /** `tree` on an idb-shaped fake (no oracle, 402x874), its `target` moved 300 pt up by a stroke that touches down above `bandTop` and left where it is by one on the keys. */
  function idbForm(tree: UiNode, target: UiNode, bandTop: number) {
    class Form extends FakeAdapter {
      override async swipe(from: Point, to: Point): Promise<void> {
        await super.swipe(from, to);
        if (from.y >= bandTop) return; // a key touched, not the form
        target.rect = { ...target.rect, y: target.rect.y - 300 };
      }
    }
    const fake = new Form({ form: tree }, 'form');
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    return fake;
  }
  const numberPad = async () => {
    const { readFile } = await import('node:fs/promises');
    const { parseIdbDescribeAll } = await import('../../src/adapters/ios-tree-source.js');
    const tree = parseIdbDescribeAll(JSON.stringify(JSON.parse(await readFile(new URL('../fixtures/idb-swift-form-number-pad.json', import.meta.url), 'utf8')).elements));
    return { tree, street: tree.children.find((n) => n.label === 'Payee’s street')! };
  };

  it('the SWIFT form with the number pad up (run2-ios #250, band top 589): the stroke touches down above the band — the form scrolls and `Payee’s street` (42,885) is reached; the reply names no keyboard', async () => {
    const { tree, street } = await numberPad();
    const fake = idbForm(tree, street, 589);
    const result = await scrollUntilVisible(fake, 'text:"Payee’s street"', FAST);
    // Two strokes (D2): after one, at 585, its centre (94,595) lies under the band, between its top and the keys — no stop there.
    expect(result).toMatchObject({ swipes: 2, visible: 1 });
    expect(result).not.toHaveProperty('keyboard');
    expect(fake.swipes.every(({ from }) => from.y < 589), NO_STROKE_ON_KEYS).toBe(true);
    expect(fake.swipes[0]).toEqual({ from: { x: 201, y: 472 }, to: { x: 201, y: 118 } }); // as WDA draws it over its own band (573): `201 459 201 115`
  });

  it('a round whose tree did not read keeps the last read round\'s band top: its stroke touches down above the keys too', async () => {
    const { tree, street } = await numberPad();
    const fake = idbForm(tree, street, 589);
    street.rect = { ...street.rect, y: 1600 }; // three strokes away
    const real = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async () => {
      if (reads++ === 1) throw new Error('idb describe-all failed');
      return real();
    };
    await scrollUntilVisible(fake, 'text:"Payee\u2019s street"', FAST);
    expect(fake.swipes.length).toBeGreaterThan(1);
    expect(fake.swipes[1]).toEqual({ from: { x: 201, y: 472 }, to: { x: 201, y: 118 } }); // round 1, unread
  });

  it('D2: a row whose centre (201,591) lies in the 589–596 strip between the band\'s top and the keys (under no key) is no plain stop — the band is a keyboard line: stroked from above the keys until its centre clears the band', async () => {
    const { tree, street } = await numberPad();
    street.rect = { ...street.rect, y: 581 }; // centre (94,591)
    const fake = idbForm(tree, street, 589);
    const result = await scrollUntilVisible(fake, 'text:"Payee’s street"', FAST);
    expect(result).toMatchObject({ swipes: 1, visible: 1 });
    expect(fake.swipes).toEqual([{ from: { x: 201, y: 472 }, to: { x: 201, y: 118 } }]);
  });

  it('D2: with the content exhausted and the row still under the band, the failure names the soft keyboard and how to hide it — never a key as its cover', async () => {
    const { tree, street } = await numberPad();
    street.rect = { ...street.rect, y: 630 }; // under key `4`/`5`, centre (94,640)
    const fake = idbForm(tree, street, 0); // no stroke moves it
    fake.keyboardAdvice = 'tap the title';
    const error = await scrollUntilVisible(fake, 'text:"Payee’s street"', { ...FAST, maxSwipes: 2 }).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('never intersected the 402x589 screen above the soft keyboard over [0,589][402,874]');
    expect((error as Error).message).toContain('this adapter cannot hide it on its own (tap the title)');
    expect((error as Error).message).not.toMatch(/button "[0-9]"/);
  });

  it('D2: a row partly above the band with its centre under it, the content exhausted: clipped at the keyboard\'s edge, the keyboard named — the stop that is not one has a shortfall', async () => {
    const { tree, street } = await numberPad();
    street.rect = { ...street.rect, y: 575, height: 40 }; // 575–615, centre (94,595) under the band, 14 pt above it
    const fake = idbForm(tree, street, 0); // no stroke moves it
    const error = await scrollUntilVisible(fake, 'text:"Payee’s street"', { ...FAST, maxSwipes: 3 }).catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/^scroll_until text:"Payee’s street" failed after 3 swipes — element is in the viewport but CLIPPED at bottom, 35% of it is in the viewport above the soft keyboard over \[0,589\]\[402,874\], and the content is exhausted[\s\S]*The soft keyboard covers the rest — to reach it with the keyboard down, hide it first \(tap a neutral element/);
  });

  it('D2: a key of the band is the keyboard\'s own UI, judged on the whole screen — `scroll_until` on key `5` stops at once', async () => {
    const { tree } = await numberPad();
    const five = tree.children.find((n) => n.label === '5')!;
    const fake = idbForm(tree, five, 589);
    expect(await scrollUntilVisible(fake, 'text:"5"', FAST)).toEqual({ swipes: 0, visible: 1, clipped: [] });
  });

  it('D2: a stop judged above idb\'s band says so — `keyboard` shown with the band\'s rect, `source: \'idb-band\'` (no reading says it is shown)', async () => {
    const { tree, street } = await numberPad();
    street.rect = { x: 0, y: 560, width: 20, height: 40 }; // 560–600, centre (10,580) above the band and left of CONTINUE's reach, its bottom under the band
    const fake = idbForm(tree, street, 589);
    expect(await scrollUntilVisible(fake, 'text:"Payee’s street"', FAST)).toEqual({
      swipes: 0,
      visible: 29 / 40,
      clipped: ['bottom'],
      keyboard: { state: 'shown', frame: { x: 0, y: 589, width: 402, height: 285 }, source: 'idb-band' },
    });
  });

  it('Contacts\' New Contact with QWERTY up (the band `other 0,590 402x284`, Dictate after it): `add url` at 20,902 is stroked toward from above the keys', async () => {
    const { parseIdbDescribeAll } = await import('../../src/adapters/ios-tree-source.js');
    const el = (type: string, AXLabel: string | null, x: number, y: number, width: number, height: number) => ({ type, AXLabel, AXUniqueId: null, frame: { x, y, width, height } });
    const tree = parseIdbDescribeAll(
      JSON.stringify([
        el('Application', 'Contacts', 0, 0, 402, 874),
        el('TextField', 'First name', 20, 200, 362, 44),
        el('Button', 'add url', 20, 902, 362, 51),
        ...['Z', 'X', 'C', 'V'].map((k, i) => el('Button', k, 48 + 40 * i, 714, 36, 46)),
        el('Keyboard', null, 0, 590, 402, 284),
        el('Button', 'Dictate', 325, 805, 68, 69),
      ]),
    );
    const url = tree.children.find((n) => n.label === 'add url')!;
    const fake = idbForm(tree, url, 590);
    expect(await scrollUntilVisible(fake, 'role:button text:"add url"', FAST)).toMatchObject({ visible: 1 });
    expect(fake.swipes.every(({ from }) => from.y < 590), NO_STROKE_ON_KEYS).toBe(true);
  });

  it('WDA and Android unchanged: the same nodes in a tree that is not idb\'s flat list are stroked over the whole screen (`201 699 201 175`)', async () => {
    const { tree, street } = await numberPad();
    delete tree.flatList;
    tree.rect = { x: 0, y: 0, width: 402, height: 874 };
    const fake = idbForm(tree, street, 589);
    await expect(scrollUntilVisible(fake, 'text:"Payee’s street"', { ...FAST, maxSwipes: 1 })).rejects.toThrow();
    expect(fake.swipes).toEqual([{ from: { x: 201, y: 699 }, to: { x: 201, y: 175 } }]);
  });

  it('a bottom sheet\'s unlabelled background with NO keyboard (`Other 0,400 402x474` listed before its rows): no band — the strokes are the whole screen\'s, and the sheet\'s target is reached', async () => {
    const { parseIdbDescribeAll } = await import('../../src/adapters/ios-tree-source.js');
    const el = (type: string, AXLabel: string | null, x: number, y: number, width: number, height: number) => ({ type, AXLabel, AXUniqueId: null, frame: { x, y, width, height } });
    const tree = parseIdbDescribeAll(
      JSON.stringify([
        el('Application', 'App', 0, 0, 402, 874),
        el('StaticText', 'Behind', 20, 200, 300, 40),
        el('Other', null, 0, 400, 402, 474),
        el('Button', 'Row 1', 0, 420, 402, 60),
        el('Button', 'Row 2', 0, 480, 402, 60),
        el('Button', 'Target', 0, 1100, 402, 60),
      ]),
    );
    const target = tree.children.find((n) => n.label === 'Target')!;
    class Sheet extends FakeAdapter {
      override async swipe(from: Point, to: Point): Promise<void> {
        await super.swipe(from, to);
        if (from.y >= 400) target.rect = { ...target.rect, y: target.rect.y - 300 }; // a stroke on the sheet scrolls it
      }
    }
    const fake = new Sheet({ form: tree }, 'form');
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    expect(await scrollUntilVisible(fake, 'text:"Target"', FAST)).toMatchObject({ visible: 1 });
    expect(fake.swipes[0]).toEqual({ from: { x: 201, y: 699 }, to: { x: 201, y: 175 } });
  });

  it('a band top at the gesture box\'s bottom (a device box ending at 589) changes no stroke: the same as with no band (why strokeLine has no guard)', async () => {
    const strokes = async (band: boolean) => {
      const { tree, street } = await numberPad();
      if (!band) tree.children.splice(tree.children.findIndex((n) => n.role === 'other' && n.rect.y === 589), 1);
      const fake = idbForm(tree, street, 589);
      fake.viewportSize = { width: 402, height: 589 };
      await scrollUntilVisible(fake, 'text:"Payee\u2019s street"', { ...FAST, maxSwipes: 1 }).catch(() => undefined);
      return fake.swipes;
    };
    const banded = await strokes(true);
    expect(banded).toHaveLength(1);
    expect(banded).toEqual(await strokes(false));
  });

  it('the fully: true flush probe keeps above the band too (synthetic — idb lists no clipping container): a row flush with its short list\'s bottom at the band\'s top, the list too short for a probe, so it is drawn over the outer list running under the band (keys "1" and "3" clear of the stroke\'s line) — the probe touches down above 589, not in the band', async () => {
    const r = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
    // The row lies wholly above the band (owner decision D2: a stop under it is no stop).
    const row = node({ role: 'button', identifier: 'row', rect: r(0, 549, 402, 40) });
    const inner = node({ role: 'container', rect: r(0, 529, 402, 60), clipsDescendants: true, children: [row] });
    const list = node({ role: 'container', rect: r(0, 300, 402, 574), clipsDescendants: true, children: [inner] });
    const keys = [5, 270].map((x, i) => node({ role: 'button', label: String(2 * i + 1), rect: r(x, 596, 132, 54) }));
    const tree = node({ role: 'container', rect: r(0, 0, 0, 0), flatList: true, children: [node({ role: 'other', label: 'App', rect: r(0, 0, 402, 874) }), list, ...keys, node({ role: 'other', rect: r(0, 589, 402, 285) })] });
    const fake = new FakeAdapter({ s: tree }, 's');
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874 };
    const result = await scrollUntilVisible(fake, 'id:row', { ...FAST, fully: true });
    expect(result.flush).toEqual({ edge: 'bottom', container: inner.rect, checked: true });
    expect(fake.swipes).toEqual([
      { from: { x: 201, y: 532 }, to: { x: 201, y: 484 } },
      { from: { x: 201, y: 532 }, to: { x: 201, y: 484 } },
    ]);
  });

  it('an app\'s PIN pad (no background listed — run5-ios #81\'s shape) is content: the stroke box is the whole screen', async () => {
    const { tree, street } = await numberPad();
    tree.children.splice(tree.children.findIndex((n) => n.role === 'other' && n.rect.y === 589), 1);
    const fake = idbForm(tree, street, 589);
    await expect(scrollUntilVisible(fake, 'text:"Payee’s street"', { ...FAST, maxSwipes: 1 })).rejects.toThrow();
    expect(fake.swipes).toEqual([{ from: { x: 201, y: 699 }, to: { x: 201, y: 175 } }]);
  });
});

/**
 * Lab note F2A1 (docs/bugs/2026-10-16-lab-android-scroll-until-calls-a-field-under-the-ime-riding-bar-visible.md), the
 * owner's decision of 2026-10-17: a control dumped as the strip a node drawn after it leaves (Compose's bounds less what
 * that node covers) is no stop — `phone` under the submit bar riding on the IME answered "visible after 0 swipes"
 * though the user sees only the bar's grey. The plain stop strokes on (the bar is drawn outside the field's scroll view,
 * so a scroll may bring it out from under it), and, the strokes moving nothing, fails naming the bar and the way past —
 * with the keyboard up, dismiss it first. Real captures of the lab's `form-keyboard`, served unchanged by every read.
 */
describe('scrollUntilVisible — a control cut by a node drawn after it is no stop', () => {
  const capture = async (name: string): Promise<UiNode> => parseDump(await readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
  const IME: Rect = { x: 0, y: 1398, width: 1080, height: 822 };
  const CUT =
    "cut at its top edge by container id:lab.form-keyboard.submit (55,1238 970x132), drawn after it — the dump (Compose's, on Android) leaves out of a node's bounds what a later node covers, " +
    'so the rest of it may lie under that container; only a 970x28 part of it shows above the soft keyboard, at 55,1370, 42 deep across that edge, under the 65 a tap needs';
  const fakeOf = async (name: string): Promise<FakeAdapter> => {
    const fake = new FakeAdapter({ s: await capture(name) }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    return fake;
  };

  it('phone, the IME up: strokes on, then fails naming the bar — dismiss the keyboard first, and scroll again', async () => {
    const fake = await fakeOf('android-lab-form-keyboard.xml');
    fake.attachKeyboard({ state: 'shown', frame: IME }, 'shown');
    const failure = await scrollUntilVisible(fake, 'id:"lab.form-keyboard.phone"', FAST).catch((e: unknown) => e as Error);
    expect((failure as Error).message).toContain(`element is in the viewport but ${CUT} — and the content is exhausted`);
    expect((failure as Error).message).toContain(
      'The rest of it may stay under that container at the end of the content — the soft keyboard is up (its top edge at y 1398): dismiss it first (press_key back from the MCP tools; ' +
        '`dismissKeyboard: true` on the fill before this step in a flow) — a bar riding on it goes down with it, and scroll again — ' +
        'or it is only that thin, laid flush against it; a tap refuses it so cut (only if a screenshot shows it whole — a control that thin laid flush against that container — no scroll shows more: tap by coordinates).',
    );
    // Two strokes down, then one back up — the cut edge (its top) turns no stroke: the rest lies under the bar, not past the far edge.
    const down = { from: { x: 540, y: 1034 }, to: { x: 540, y: 424 } };
    expect(fake.swipes).toEqual([down, down, { from: { x: 540, y: 620 }, to: { x: 540, y: 891 } }]);
  });

  it('…at the bound (maxSwipes: 0): what it was short of, and both ways past', async () => {
    const fake = await fakeOf('android-lab-form-keyboard.xml');
    fake.attachKeyboard({ state: 'shown', frame: IME }, 'shown');
    await expect(scrollUntilVisible(fake, 'id:"lab.form-keyboard.phone"', { ...FAST, maxSwipes: 0 })).rejects.toThrow(
      `element reached the viewport but stayed ${CUT} (last rect {"x":55,"y":1370,"width":970,"height":42}) — a tap refuses it so cut: the soft keyboard is up (its top edge at y 1398): ` +
        'dismiss it first (press_key back from the MCP tools; `dismissKeyboard: true` on the fill before this step in a flow) — a bar riding on it goes down with it — ' +
        'or scroll_until it out from under that container first (only if a screenshot shows it whole — a control that thin laid flush against that container — no scroll shows more: tap by coordinates)',
    );
    expect(fake.swipes).toEqual([]);
  });

  it('note after back, the keyboard down: no stop on its 14-px strip, and the stuck sentence says the app leaves it no clearance', async () => {
    const fake = await fakeOf('android-lab-form-keyboard-after-back.xml');
    await expect(scrollUntilVisible(fake, 'id:"lab.form-keyboard.note"', FAST)).rejects.toThrow(
      'The rest of it may stay under that container at the end of the content — a layout defect (no clearance for a pinned bar?) — ' +
        'or it is only that thin, laid flush against it; a tap refuses it so cut (only if a screenshot shows it whole — a control that thin laid flush against that container — no scroll shows more: tap by coordinates).',
    );
  });

  // The owner's decision of 2026-10-18 on F2A1's wording (escape-order.ts#remedyThenEscape): every remedy the
  // failure names before the coordinate escape, which closes its sentence.
  it('the remedy first, the coordinate escape last — phone stuck and at the bound, note stuck', async () => {
    const failure = async (name: string, selector: string, opts: Parameters<typeof scrollUntilVisible>[2], ime: boolean) => {
      const fake = await fakeOf(name);
      if (ime) fake.attachKeyboard({ state: 'shown', frame: IME }, 'shown');
      return ((await scrollUntilVisible(fake, selector, opts).catch((e: unknown) => e)) as Error).message;
    };
    const phone = await failure('android-lab-form-keyboard.xml', 'id:"lab.form-keyboard.phone"', FAST, true);
    const bound = await failure('android-lab-form-keyboard.xml', 'id:"lab.form-keyboard.phone"', { ...FAST, maxSwipes: 0 }, true);
    const note = await failure('android-lab-form-keyboard-after-back.xml', 'id:"lab.form-keyboard.note"', FAST, false);
    expect(remedyThenEscape(phone)).toEqual({ remedies: 2, escapeLast: true }); // dismiss it first, scroll again
    expect(remedyThenEscape(bound)).toEqual({ remedies: 2, escapeLast: true }); // dismiss it first, scroll_until it out
    // At the end of the content with the keyboard down no scroll helps: the layout defect is said, and the escape last.
    expect(remedyThenEscape(note)).toEqual({ remedies: 0, escapeLast: true });
  });

  it('phone after back, whole above the bar: stops with no swipe', async () => {
    const fake = await fakeOf('android-lab-form-keyboard-after-back.xml');
    expect(await scrollUntilVisible(fake, 'id:"lab.form-keyboard.phone"', FAST)).toMatchObject({ swipes: 0, visible: 1, clipped: [] });
  });
});

describe('scrollUntilVisible — a cut by a later node far above the keyboard: the stuck failure does not name the keyboard', () => {
  it('a top bar cutting a field, the IME up: the layout-defect wording, not "dismiss it first"', async () => {
    const tree = node({
      role: 'container',
      rect: { x: 0, y: 0, width: 1080, height: 2220 },
      children: [
        node({ role: 'container', clipsDescendants: true, rect: { x: 0, y: 220, width: 1080, height: 2000 }, children: [node({ role: 'textfield', identifier: 'field', rect: { x: 55, y: 300, width: 970, height: 42 } })] }),
        node({ role: 'button', identifier: 'bar', rect: { x: 0, y: 168, width: 1080, height: 132 } }),
      ],
    });
    const fake = new FakeAdapter({ s: tree }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    fake.attachKeyboard({ state: 'shown', frame: { x: 0, y: 1398, width: 1080, height: 822 } }, 'shown');
    const failure = (await scrollUntilVisible(fake, 'id:field', FAST).catch((e: unknown) => e)) as Error;
    expect(failure.message).toContain('The rest of it may stay under that button at the end of the content — a layout defect (no clearance for a pinned bar?) — or it is only that thin');
    expect(failure.message).not.toContain('dismiss it first');
  });
});

/**
 * The feeler at the driver (interact/stroke-plan.ts#StrokeKind; ADR 0018, "idb's presented layer"): beneath the lab's
 * large sheet idb lists the sheet's button alone, so a content-up stroke for the host's A is sent short and slow — the
 * plan's points over the plan's time, whatever the adapter's default (idb's 300 ms) — and the sheet springs back.
 */
describe('scroll_until\'s feeler on idb, as the driver sends it', () => {
  it('beneath the large sheet: two swipes from (201,175) of 160 pt, each over 600 ms', async () => {
    const tree = parseIdbDescribeAllOf(await readFile(new URL('../fixtures/truth/ios-iphone17-ios27/sheet-background.idb.json', import.meta.url), 'utf8'));
    const fake = new FakeAdapter({ sheet: tree }, 'sheet');
    fake.platform = 'ios';
    fake.keyboard = undefined;
    fake.viewportSize = { width: 402, height: 874, statusBand: 62 };
    await expect(scrollUntilVisible(fake, 'id:lab.sheet-background.A', { ...FAST, direction: 'up' })).rejects.toThrow(/idb lists nothing beneath the keyboard or a presented sheet, alert or cover/);
    expect(fake.swipes).toEqual([
      { from: { x: 201, y: 175 }, to: { x: 201, y: 335 }, durationMs: 600 },
      { from: { x: 201, y: 175 }, to: { x: 201, y: 335 }, durationMs: 600 },
    ]);
  });

  it('a full stroke on idb is paced (D20): the plan\'s time reaches adapter.swipe — the picker\'s 524 pt in 1502 ms', async () => {
    const picker = parseIdbDescribeAllOf(await readFile(new URL('../fixtures/truth/ios-iphone17-ios27/form-picker.idb.json', import.meta.url), 'utf8'));
    const fake = new FakeAdapter({ picker }, 'picker');
    fake.platform = 'ios';
    fake.keyboard = undefined; // as IosAdapter: no oracle
    fake.viewportSize = { width: 402, height: 874, statusBand: 62 };
    await scrollUntilVisible(fake, 'id:lab.form-picker.country.GB', { eyes: NO_EYES, maxSwipes: 6, timeoutMs: 5_000, settleMs: 1 }).catch(() => undefined);
    expect(fake.swipes).toEqual([
      { from: { x: 201, y: 699 }, to: { x: 201, y: 175 }, durationMs: 1502 },
      { from: { x: 201, y: 699 }, to: { x: 201, y: 175 }, durationMs: 1502 },
    ]);
  });
});

describe('scroll_until within (D78): a selector that does not parse is refused before any device read, naming `within`', () => {
  const untouched = () => {
    throw new Error('test: the device was asked');
  };
  const adapter = { uiTree: untouched, viewport: untouched, swipe: untouched, keyboard: untouched, keyboardAdvice: untouched, focusedWindow: untouched } as unknown as Parameters<typeof scrollUntilVisible>[0];

  it('a selector of no field:value form', async () => {
    await expect(scrollUntilVisible(adapter, 'id:x', { ...FAST, within: 'garbage' })).rejects.toThrow(/^within garbage: Invalid selector at "garbage"/);
  });

  it('a regex that does not compile', async () => {
    await expect(scrollUntilVisible(adapter, 'id:x', { ...FAST, within: 'text~"("' })).rejects.toThrow(/^within text~"\(": Invalid regular expression/);
  });

  it('a rect is not parsed: the device is asked', async () => {
    await expect(scrollUntilVisible(adapter, 'id:x', { ...FAST, within: { x: 0, y: 0, width: 1, height: 1 } })).rejects.toThrow('test: the device was asked');
  });
});

/**
 * D81: the caller's remedy form is the caller's option (`ScrollOptions.remedy`) — the MCP
 * tool sets none and keeps D78's rect form, a flow sets `spec` (its engine test pins that side). Driven to the
 * exhausted bound over android scroll-bounded's real dump: O, a row of `lower`, the swipes over `upper`.
 */
describe('scrollUntilVisible — the remedy form of a failure naming the list beside (D81)', () => {
  const bounded = async () => parseDump(await readFile(new URL('../fixtures/truth/android-averi_lab-api33/scroll-bounded.xml', import.meta.url), 'utf8'));

  it('no `remedy` (the MCP tool, a selector string): the rect as `within` takes it', async () => {
    const fake = new FakeAdapter({ s: await bounded() }, 's');
    await expect(scrollUntilVisible(fake, 'id:lab.scroll-bounded.O', { ...FAST, maxSwipes: 4 })).rejects.toThrow(
      '— if the element lies in it, scroll_until it again with within: {"x":0,"y":1046,"width":1080,"height":495}; else:',
    );
  });

  it('`remedy: spec` (a flow): an element spec of it, no rect', async () => {
    const fake = new FakeAdapter({ s: await bounded() }, 's');
    const failure = scrollUntilVisible(fake, 'id:lab.scroll-bounded.O', { ...FAST, maxSwipes: 4, remedy: 'spec' });
    await expect(failure).rejects.toThrow('— if the element lies in it, scroll_until it again naming that scroll view by an element spec of it or of an element inside it (within: { id: … }); else:');
    await expect(failure).rejects.not.toThrow('"x":');
  });
});

/**
 * D80: a `within` whose scroll view the keyboard leaves no room in, through the driver with the keyboard oracle as the
 * Android adapter reads it (the IME's frame, its top at 1100, over all of `lower` but 54 of its height): stopped before
 * any swipe — without D80 the stroke would fall back to the screen whole, touching down at (540,880), on `upper`.
 */
describe('scrollUntilVisible — a named scroll view with no room under the keyboard (D80)', () => {
  it('the MCP tool\'s rect: no swipe sent, a WithinRefusedError `noRoom`, the way out Android\'s `press_key back`', async () => {
    const fake = new FakeAdapter({ s: parseDump(await readFile(new URL('../fixtures/truth/android-averi_lab-api33/scroll-bounded.xml', import.meta.url), 'utf8')) }, 's');
    fake.attachKeyboard({ state: 'shown', frame: { x: 0, y: 1100, width: 1080, height: 1120 } }, 'shown');
    const failure = scrollUntilVisible(fake, 'id:lab.scroll-bounded.O', { ...FAST, maxSwipes: 4, within: { x: 0, y: 1046, width: 1080, height: 495 } });
    await expect(failure).rejects.toThrow(
      'scroll_until id:lab.scroll-bounded.O stopped before any swipe — within {"x":0,"y":1046,"width":1080,"height":495} names the scroll view 0,1046 1080x495, which has no room for a swipe down: the keyboard covers it from y 1100, leaving 54 of its height, under the 80 a swipe needs — swipe the screen so more of the scroll view shows, or hide the keyboard first (press_key back), then scroll_until it again',
    );
    await expect(failure).rejects.toMatchObject({ name: 'WithinRefusedError', refused: 'noRoom' });
    expect(fake.swipes).toHaveLength(0);
  });
});
