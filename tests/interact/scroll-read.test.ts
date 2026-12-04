import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { everyNode, type Rect, type UiNode } from '../../src/adapters/types.js';
import type { CallMotion } from '../../src/interact/unfit-axis.js';
import { drawnScrollViews, FIT_ROOM_PX, judgeRead, shortOf, strokeLine, unfitAlong, unfitRoom, type ReadJudgement, type RoundRead } from '../../src/interact/scroll-read.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { parseDump } from '../helpers/android-dumps.js';
import type { KeyboardCover } from '../../src/ui-tree/keyboard-cover.js';
import type { UsableScreen } from '../../src/ui-tree/usable-screen.js';
import { node } from '../helpers/fake.js';
import { BACK, coverOver, match, NO_BACK, treeOf, type Row } from '../helpers/rounds.js';

/**
 * `scroll_until`'s ONE read, judged (interact/scroll-read.ts#judgeRead): a
 * table of reads, each row a tree, its matches and its keyboard facts, and
 * what the read means — the witness asked, or the judgement: the match
 * judged best, the cover applied and the one offered, the frames the far
 * edge is judged in and the line the strokes stay above. The rounds'
 * sequences stay in tests/interact/scroll-rounds.test.ts; a per-read case
 * is a row here.
 */

const box = (width: number, height: number): Rect => ({ x: 0, y: 0, width, height });
const PHONE = box(1000, 2000);
/** A usable screen of `boxes` (the first the box) and `bands`, from the device. */
const screenOf = (boxes: Rect[], bands: Pick<UsableScreen, 'statusBand' | 'navigationBand'> = {}): UsableScreen => ({ box: boxes[0], boxes, oriented: boxes[0], from: 'device', ...bands });
const AS_BUILT = screenOf([PHONE]);

/** A read of `row`'s tree on `screen`, its reading's facts: no node the keyboard's, the cover's remedy (else the in-tree model's). */
const readOf = (row: Row & { ofKeyboard?: (n: UiNode) => boolean }, screen: Rect = PHONE): RoundRead => ({
  tree: treeOf(row, screen),
  found: row.found ?? [],
  ofKeyboard: row.ofKeyboard ?? (() => false),
  remedy: row.remedy ?? row.cover?.remedy ?? NO_BACK,
  ...(row.cover !== undefined && { cover: row.cover }),
});

/** The judgement, or the test fails naming the ask. */
const judged = (j: ReturnType<typeof judgeRead>): ReadJudgement => {
  if ('ask' in j) throw new Error(`asked ${j.ask}`);
  return j;
};

/** What a judgement says, as one plain value: the best match's id, its standing's kind, whether it was judged under the cover; the cover applied and the one offered (their tops); the frames; the keyboard the strokes stay above. */
const said = (j: ReadJudgement) => ({
  best: j.best === undefined ? undefined : { id: j.best.node.identifier, kind: j.best.standing.kind, under: j.best.under !== undefined },
  cover: j.cover?.topCover.y,
  offered: j.offered?.topCover.y,
  frames: j.frames,
  uncutFrames: j.uncutFrames,
  strokeKeyboard: j.strokeKeyboard,
});

/** The Android window model's band over the bottom quarter of the phone. */
const IME = { x: 0, y: 1500, width: 1000, height: 500 };

describe('judgeRead — what one read means, row by row', () => {
  it('no keyboard: the match judged over the whole screen, nothing asked, no cover, no line; the frames the box', () => {
    const j = judged(judgeRead(readOf({ found: [match({ x: 0, y: 500, width: 100, height: 100 })] }), AS_BUILT, false));
    expect(said(j)).toEqual({ best: { id: 't', kind: 'reachable', under: false }, cover: undefined, offered: undefined, frames: [PHONE], uncutFrames: [PHONE], strokeKeyboard: undefined });
  });

  it('no match: no best, the frames still the box', () => {
    const j = judged(judgeRead(readOf({ found: [] }), AS_BUILT, false));
    expect(said(j)).toMatchObject({ best: undefined, cover: undefined, frames: [PHONE] });
  });

  it('a reading cover that is moot — the match stops the round either way, on the same judgement: no witness asked, no cover applied, the cover still offered', () => {
    const j = judgeRead(readOf({ found: [match({ x: 0, y: 500, width: 100, height: 100 })], cover: coverOver(IME) }), AS_BUILT, false);
    expect(said(judged(j))).toEqual({ best: { id: 't', kind: 'reachable', under: false }, cover: undefined, offered: 1500, frames: [PHONE], uncutFrames: [PHONE], strokeKeyboard: undefined });
  });

  describe('a reading cover that is not moot — the match\'s centre under it', () => {
    const read = readOf({ found: [match({ x: 0, y: 1480, width: 100, height: 100 })], cover: coverOver(IME) });
    it('asks the witness, and judges nothing until it answers', () => {
      expect(judgeRead(read, AS_BUILT, false)).toEqual({ ask: 'witness' });
    });
    it('corroborated: the cover applied, the match judged under it (its 20 px above the line still stop the plain round), the frame the screen above it, the strokes above its line', () => {
      expect(said(judged(judgeRead(read, AS_BUILT, false, true)))).toEqual({
        best: { id: 't', kind: 'reachable', under: true },
        cover: 1500,
        offered: 1500,
        frames: [box(1000, 1500)],
        uncutFrames: [box(1000, 1500)],
        strokeKeyboard: { lineY: 1500, remedy: BACK },
      });
    });
    it('denied: the whole-screen judgement stands, no cover applied, offered still, no line', () => {
      expect(said(judged(judgeRead(read, AS_BUILT, false, false)))).toEqual({
        best: { id: 't', kind: 'reachable', under: false },
        cover: undefined,
        offered: 1500,
        frames: [PHONE],
        uncutFrames: [PHONE],
        strokeKeyboard: undefined,
      });
    });
  });

  it('a keyboard-side node under the cover (the reading\'s ofKeyboard) is judged against the whole screen: moot, nothing asked', () => {
    const key = match({ x: 0, y: 1600, width: 100, height: 100 }, 'key');
    const j = judgeRead(readOf({ found: [key], cover: coverOver(IME, NO_BACK), ofKeyboard: (n) => n === key }), AS_BUILT, false);
    expect(said(judged(j))).toMatchObject({ best: { id: 'key', kind: 'reachable', under: false }, cover: undefined, offered: 1500 });
  });

  it('a corroborated cover leaving nothing above it: applied, `above` none, the frames every box uncut by it', () => {
    const all = { x: 0, y: 0, width: 1000, height: 2000 };
    const j = judged(judgeRead(readOf({ found: [match({ x: 0, y: 500, width: 100, height: 100 })], cover: coverOver(all) }), AS_BUILT, false, true));
    expect(j.cover?.above).toBeUndefined();
    expect(said(j)).toMatchObject({ cover: 0, frames: [PHONE], strokeKeyboard: { lineY: 0, remedy: BACK } });
  });

  it('a reading cover whose top lies at or below the screen\'s bottom offers nothing', () => {
    const j = judged(judgeRead(readOf({ found: [match({ x: 0, y: 500, width: 100, height: 100 })], cover: coverOver({ x: 0, y: 2000, width: 1000, height: 100 }) }), AS_BUILT, false));
    expect(said(j)).toMatchObject({ cover: undefined, offered: undefined });
  });

  describe('idb\'s band (the flat list\'s keyboard background and keys): applied with no witness, the strokes above it whether applied or not', () => {
    const PAD = { x: 0, y: 590, width: 402, height: 284 };
    const keys = ['Q', 'W', 'E'].map((k, i) => node({ role: 'button', label: k, rect: { x: 2 + 40 * i, y: 780, width: 38, height: 46 } }));
    const bandRow = (row: Rect): Row => ({ flatList: true, found: [match(row)], over: [...keys, node({ role: 'other', rect: { ...PAD } })] });
    const IDB = screenOf([box(402, 874)]);
    it('a row under it: no ask, the band applied as the cover, the row judged under it, the line unwitnessed', () => {
      const j = judgeRead(readOf(bandRow({ x: 20, y: 700, width: 362, height: 50 }), box(402, 874)), IDB, false);
      expect(said(judged(j))).toEqual({
        best: { id: 't', kind: 'underKeyboard', under: true },
        cover: 590,
        offered: undefined,
        frames: [box(402, 590)],
        uncutFrames: [box(402, 590)],
        strokeKeyboard: { lineY: 590, remedy: NO_BACK },
      });
      expect(judged(j).cover?.line).toEqual({ y: 590, witnessed: false });
    });
    it('a row above it: the band moot and not applied, but the strokes still stay above it, with the read\'s remedy', () => {
      const j = judgeRead(readOf(bandRow({ x: 20, y: 200, width: 362, height: 50 }), box(402, 874)), IDB, false);
      expect(said(judged(j))).toMatchObject({ best: { kind: 'reachable', under: false }, cover: undefined, frames: [box(402, 874)], strokeKeyboard: { lineY: 590, remedy: NO_BACK } });
    });
  });

  describe('the frames the far edge is judged in (ui-tree/standing.ts#farEdgeFrames, asked by the read)', () => {
    const IPHONE = box(402, 874);
    it('below the status band, on each box\'s own shape: the upright box cut, the turned one (landscape) not', () => {
      const turned = box(874, 402);
      const j = judged(judgeRead(readOf({ found: [match({ x: 0, y: 300, width: 100, height: 50 })] }, IPHONE), screenOf([IPHONE, turned], { statusBand: 62 }), false));
      expect(j.frames).toEqual([{ x: 0, y: 62, width: 402, height: 812 }, turned]);
      expect(j.uncutFrames).toEqual(j.frames);
    });
    it('above a corroborated cover, below the status band', () => {
      const band = { x: 0, y: 500, width: 402, height: 374 };
      const read = readOf({ found: [match({ x: 0, y: 480, width: 100, height: 50 })], cover: coverOver(band) }, IPHONE);
      const j = judged(judgeRead(read, screenOf([IPHONE], { statusBand: 62 }), false, true));
      expect(j.frames).toEqual([{ x: 0, y: 62, width: 402, height: 438 }]);
    });
    describe('a match across the navigation band\'s top (Android, 66-px bands on 1080x2220)', () => {
      const PIXEL = box(1080, 2220);
      const SCREEN = screenOf([PIXEL], { statusBand: 66, navigationBand: 2154 });
      const read = readOf({ found: [match({ x: 0, y: 2100, width: 1080, height: 100 })], remedy: BACK }, PIXEL);
      const belowStatus = { x: 0, y: 66, width: 1080, height: 2154 };
      it('a `fully` stop the band\'s region refused: the frames cut above the navigation band too, the short-of frames not', () => {
        const j = judged(judgeRead(read, SCREEN, true));
        expect(j.best?.standing.kind).toBe('systemBar');
        expect(j.frames).toEqual([{ x: 0, y: 66, width: 1080, height: 2088 }]);
        expect(j.uncutFrames).toEqual([belowStatus]);
      });
      it('the plain stop: the frames uncut at the navigation band', () => {
        const j = judged(judgeRead(read, SCREEN, false));
        expect(j.frames).toEqual([belowStatus]);
      });
    });
  });

  it('of two matches that both stop the round, the one more of which shows — not the first in tree order', () => {
    const cut = match({ x: 0, y: -20, width: 100, height: 100 }, 'cut'); // its centre on the screen, its top 20 px above it
    const whole = match({ x: 0, y: 500, width: 100, height: 100 }, 'whole');
    const j = judged(judgeRead(readOf({ found: [cut, whole] }), AS_BUILT, false));
    expect(j.best?.node.identifier).toBe('whole');
  });

  it('two boxes, box-major: of two matches each reachable in one box only, the FIRST box\'s wins the tie', () => {
    const IPHONE = box(402, 874);
    // A only inside the turned box (874 wide), B only inside the upright one (874 high).
    const a = match({ x: 500, y: 100, width: 100, height: 50 }, 'A');
    const b = match({ x: 10, y: 600, width: 100, height: 50 }, 'B');
    const j = judged(judgeRead(readOf({ found: [a, b] }, IPHONE), screenOf([IPHONE, box(874, 402)]), false));
    expect(j.best?.node.identifier).toBe('B');
    expect(j.best?.standing.kind).toBe('reachable');
  });
});

describe('strokeLine — the line a read\'s strokes stay above', () => {
  const facts = (row: Row, screen: Rect) => judged(judgeRead(readOf(row, screen), screenOf([screen]), false)).facts;
  it('no cover, no band: none', () => {
    expect(strokeLine(undefined, facts({ found: [] }, PHONE))).toBeUndefined();
  });
  it('a cover, no band: the cover\'s line', () => {
    const cover: KeyboardCover = coverOver(IME);
    const j = judged(judgeRead(readOf({ found: [match({ x: 0, y: 1480, width: 100, height: 100 })], cover }), AS_BUILT, false, true));
    expect(strokeLine(j.cover, j.facts)).toEqual({ y: 1500, witnessed: true });
  });
  it('no cover, idb\'s band: the band\'s line', () => {
    const over = [node({ role: 'button', label: 'Q', rect: { x: 2, y: 780, width: 38, height: 46 } }), node({ role: 'other', rect: { x: 0, y: 590, width: 402, height: 284 } })];
    expect(strokeLine(undefined, facts({ flatList: true, found: [], over }, box(402, 874)))).toEqual({ y: 590, witnessed: false });
  });
});

describe('shortOf — a clipped match carries what cuts it (`ClipCause`), decided once', () => {
  /** The cause of the best match's shortfall, as one plain value: of what, the keyboard's top, the scroll view's cut. */
  const causeOf = (j: ReadJudgement) => {
    if (j.best === undefined) throw new Error('no match');
    const short = shortOf(j.best);
    if (short.of !== 'clipped') throw new Error(`short of ${short.of}`);
    const { cause } = short;
    switch (cause.of) {
      case 'keyboard':
        return { of: cause.of, top: cause.keyboard.topCover.y };
      case 'scrollView':
        return { of: cause.of, edges: cause.cut.edges, scroller: cause.cut.scroller.identifier, longer: cause.cut.longer, stopsShort: cause.cut.stopsShort };
      case 'viewport':
        return { of: cause.of };
    }
  };
  const fullyOn = (row: Row, screen: Rect, corroborated?: boolean) => causeOf(judged(judgeRead(readOf(row, screen), screenOf([screen]), true, corroborated)));

  it('clipped at the bottom under a corroborated cover: the keyboard, its cover carried', () => {
    expect(fullyOn({ found: [match({ x: 0, y: 1420, width: 100, height: 100 })], cover: coverOver(IME) }, PHONE, true)).toEqual({ of: 'keyboard', top: 1500 });
  });

  it('judged under a corroborated cover but clipped only at the top: the viewport — the keyboard cuts only the bottom', () => {
    expect(fullyOn({ found: [match({ x: 0, y: -20, width: 100, height: 100 })], cover: coverOver(IME) }, PHONE, true)).toEqual({ of: 'viewport' });
  });

  it('clipped at the screen\'s bottom, no keyboard: the viewport', () => {
    expect(fullyOn({ found: [match({ x: 0, y: 1950, width: 100, height: 100 })] }, PHONE)).toEqual({ of: 'viewport' });
  });

  describe('its scroll view\'s edge inside the screen (the country sheet\'s list, 31,456 340xH on 402x874)', () => {
    const IPHONE = box(402, 874);
    const listRow = (listHeight: number, row: Rect): Row => {
      const target = match(row, 'row_7');
      const tree = node({
        role: 'container',
        unclippedFrames: true,
        rect: { ...IPHONE },
        children: [node({ role: 'scrollable', identifier: 'country_list', rect: { x: 31, y: 456, width: 340, height: listHeight }, children: [match({ x: 31, y: 466, width: 340, height: 43 }, 'row_1'), target] })],
      });
      return { tree, found: [target] };
    };
    const at = (listHeight: number, row: Rect) => fullyOn(listRow(listHeight, row), IPHONE);
    const cut = (edges: string[], stopsShort: string, longer?: string) => ({ of: 'scrollView', edges, scroller: 'country_list', longer, stopsShort });

    it('at its bottom: the content stops short after the element', () => {
      expect(at(355, { x: 31, y: 779, width: 340, height: 43 })).toEqual(cut(['bottom'], 'after'));
    });
    it('at its top: before it', () => {
      expect(at(355, { x: 31, y: 440, width: 340, height: 43 })).toEqual(cut(['top'], 'before'));
    });
    it('at its bottom and right, both far sides: after it', () => {
      expect(at(355, { x: 200, y: 779, width: 200, height: 43 })).toEqual(cut(['bottom', 'right'], 'after'));
    });
    it('at its left, its bottom the screen\'s: before it, only the scroll view\'s edge in the cut', () => {
      expect(at(600, { x: 20, y: 850, width: 340, height: 43 })).toEqual(cut(['left'], 'before'));
    });
    it('at its top and right, one of each kind: both', () => {
      expect(at(355, { x: 200, y: 440, width: 200, height: 43 })).toEqual(cut(['top', 'right'], 'both'));
    });
    it('taller than the scroll view, cut at both its edges: longer', () => {
      expect(at(355, { x: 31, y: 440, width: 340, height: 400 })).toEqual(cut(['top', 'bottom'], 'both', 'taller'));
    });
    it('taller than what of its scroll view the screen shows, though not than the scroll view: longer', () => {
      expect(at(600, { x: 31, y: 440, width: 340, height: 450 })).toEqual(cut(['top'], 'before', 'taller'));
    });
    it('at its top by the scroll view and at its bottom by a corroborated keyboard: the keyboard, decided first', () => {
      const row = { ...listRow(600, { x: 31, y: 440, width: 340, height: 400 }), cover: coverOver({ x: 0, y: 800, width: 402, height: 74 }) };
      expect(fullyOn(row, IPHONE, true)).toEqual({ of: 'keyboard', top: 800 });
    });
    it('at the screen\'s edge, its scroll view reaching it too: the viewport, not the scroll view', () => {
      expect(at(418, { x: 31, y: 850, width: 340, height: 43 })).toEqual({ of: 'viewport' });
    });
  });
});

/**
 * D52: a `fully: true` target as wide (or tall) as its scroll view, or more (`unfitAlong`): fully shown at one exact
 * offset at most, which no swipe can be aimed at. Its facts as the standing gives them — the frame judged in (`screen`,
 * cut to the drawn frame), the edges it is clipped at, the drawn frame and the sides uiautomator cut at the screen —
 * and its scroll views, nearest first, each with the axis the tree tells it scrolls on.
 * The lab carousel: `[66,380][1014,614]`, 948 wide, horizontal, in the screen's vertical ScrollView.
 */
describe('unfitAlong — a target too large for its scroll view to show whole', () => {
  const CAROUSEL: Rect = { x: 66, y: 380, width: 948, height: 234 };
  const carousel = { node: node({ role: 'scrollable', rect: CAROUSEL }), axis: 'horizontal' as const };
  const page = { node: node({ role: 'scrollable', rect: { x: 0, y: 0, width: 1080, height: 2220 } }), axis: 'vertical' as const };
  const VIEWS = [carousel, page];
  /** C laid at x 45, `width` wide: clipped at the carousel's left, its right side inside it. */
  const card = (width: number): Rect => ({ x: 45, y: 380, width, height: 234 });
  const facts = { screen: CAROUSEL, drawn: CAROUSEL, clipped: ['left'] as const };
  /** A call that has moved nothing yet: no axis inferred (D59). */
  const STILL: CallMotion = { direction: 'left', moves: [] };

  it.each([
    [CAROUSEL.width - 2, false],
    [CAROUSEL.width - 1, true],
    [CAROUSEL.width, true],
    [CAROUSEL.width + 1, true],
  ])(`the boundary, FIT_ROOM_PX (${FIT_ROOM_PX}) under the room: %d wide in 948 — unfit %s`, (width, unfit) => {
    expect(unfitAlong(facts, card(width), VIEWS, STILL)).toEqual(unfit ? { along: 'horizontal', size: width, scrollView: carousel.node } : undefined);
  });

  it('the room is the scroll view\'s, read by `unfitRoom`', () => {
    const unfit = unfitAlong(facts, card(948), VIEWS, STILL);
    expect(unfit === undefined ? undefined : unfitRoom(unfit)).toBe(948);
  });

  it('a 900-wide card in the 948 carousel (48 of room) fits', () => {
    expect(unfitAlong(facts, card(900), VIEWS, STILL)).toBeUndefined();
  });

  it('along the vertical too: a row as tall as its vertical list, clipped at the top', () => {
    const list: Rect = { x: 0, y: 200, width: 402, height: 400 };
    const views = [{ node: node({ role: 'scrollable', rect: list }), axis: 'vertical' as const }];
    expect(unfitAlong({ screen: list, drawn: list, clipped: ['top'] }, { x: 24, y: 190, width: 354, height: 400 }, views, STILL)).toEqual({ along: 'vertical', size: 400, scrollView: views[0].node });
  });

  it('not clipped along that axis — a target that already fits, or one clipped across it only: none', () => {
    expect(unfitAlong({ ...facts, clipped: [] }, card(948), VIEWS, STILL)).toBeUndefined();
    expect(unfitAlong({ ...facts, clipped: ['top'] }, { x: 66, y: 370, width: 948, height: 200 }, VIEWS, STILL)).toBeUndefined();
  });

  it('a side uiautomator cut at the screen on that axis: its size unknown — none; one on the other axis only does not count', () => {
    expect(unfitAlong({ ...facts, unknownPast: ['right'] }, card(948), VIEWS, STILL)).toBeUndefined();
    expect(unfitAlong({ ...facts, unknownPast: ['left'] }, card(948), VIEWS, STILL)).toBeUndefined();
    expect(unfitAlong({ ...facts, unknownPast: ['bottom'] }, card(948), VIEWS, STILL)).toEqual({ along: 'horizontal', size: 948, scrollView: carousel.node });
  });

  it('no drawn frame (no scroll view told, idb\'s), or no scroll view: none', () => {
    expect(unfitAlong({ screen: CAROUSEL, clipped: ['left'] }, card(948), VIEWS, STILL)).toBeUndefined();
    expect(unfitAlong(facts, card(948), [], STILL)).toBeUndefined();
  });

  it('a frame judged in that is cut short of the drawn frame on that axis (a keyboard line, a band): none — on the other axis only, it counts', () => {
    expect(unfitAlong({ screen: { ...CAROUSEL, height: 200 }, drawn: CAROUSEL, clipped: ['left'] }, card(948), VIEWS, STILL)).toEqual({ along: 'horizontal', size: 948, scrollView: carousel.node });
    expect(unfitAlong({ screen: { ...CAROUSEL, x: 70, width: 944 }, drawn: CAROUSEL, clipped: ['left'] }, card(948), VIEWS, STILL)).toBeUndefined();
    expect(unfitAlong({ screen: { ...CAROUSEL, x: 70 }, drawn: CAROUSEL, clipped: ['left'] }, card(948), VIEWS, STILL)).toBeUndefined();
    expect(unfitAlong({ screen: { ...CAROUSEL, width: 940 }, drawn: CAROUSEL, clipped: ['left'] }, card(948), VIEWS, STILL)).toBeUndefined();
  });

  it('B1: the drawn frame shrunk by an outer scroll view\'s position (the page cuts the carousel to 600 of its 948): none, though the card is larger than that frame', () => {
    const shrunk: Rect = { ...CAROUSEL, width: 600 };
    expect(unfitAlong({ screen: shrunk, drawn: shrunk, clipped: ['left'] }, { x: 40, y: 380, width: 900, height: 234 }, VIEWS, STILL)).toBeUndefined();
    // Within FIT_ROOM_PX of the room-giving view, the frame still counts as its.
    const near: Rect = { ...CAROUSEL, width: 947 };
    expect(unfitAlong({ screen: near, drawn: near, clipped: ['left'] }, card(948), VIEWS, STILL)).toEqual({ along: 'horizontal', size: 948, scrollView: carousel.node });
    const short: Rect = { ...CAROUSEL, width: 946 };
    expect(unfitAlong({ screen: short, drawn: short, clipped: ['left'] }, card(948), VIEWS, STILL)).toBeUndefined();
  });

  it('the room-giving view is the smallest along the axis, whichever is nearest', () => {
    const outer = { node: node({ role: 'scrollable', rect: CAROUSEL }), axis: 'horizontal' as const };
    const inner = { node: node({ role: 'scrollable', rect: { ...CAROUSEL, width: 1200 } }), axis: 'horizontal' as const };
    expect(unfitAlong(facts, card(948), [inner, outer], STILL)).toEqual({ along: 'horizontal', size: 948, scrollView: outer.node });
    // Two of one size: the nearest.
    const twin = { node: node({ role: 'scrollable', rect: CAROUSEL }), axis: 'horizontal' as const };
    expect(unfitAlong(facts, card(948), [twin, outer], STILL)?.scrollView).toBe(twin.node);
  });

  it('M1: the room-giving view scrolls on the other axis, or the tree does not tell and the call has moved nothing: none', () => {
    expect(unfitAlong(facts, card(948), [{ ...carousel, axis: 'vertical' }, page], STILL)).toBeUndefined();
    expect(unfitAlong(facts, card(948), [{ ...carousel, axis: undefined }, page], STILL)).toBeUndefined();
  });

  it('D59: the tree does not tell, and a stroke over the carousel moved the card along x this call: unfit, said inferred — a told axis across it still none', () => {
    const moved: CallMotion = { direction: 'left', moves: [{ drawn: { from: { x: 200, y: 497 }, to: { x: 768, y: 497 } }, along: 'horizontal' }] };
    expect(unfitAlong(facts, card(948), [{ ...carousel, axis: undefined }, page], moved)).toEqual({ along: 'horizontal', size: 948, scrollView: carousel.node, inferred: true });
    expect(unfitAlong(facts, card(948), [{ ...carousel, axis: 'vertical' }, page], moved)).toBeUndefined();
    expect(unfitAlong(facts, card(948), VIEWS, moved)).toEqual({ along: 'horizontal', size: 948, scrollView: carousel.node });
  });
});

/**
 * The scroll views `unfitAlong` judges against (`drawnScrollViews`): the drawn frame's makers — every ancestor that
 * scrolls, as the frame was cut by them — not the scroll views a stroke can move it in (Clips.scrollViewsOf), which on
 * the chooser are the clipping `contentPanel` alone. The two differ there and on scroll-collapsing only
 * (tests/ui-tree/scroll-clips-trees.test.ts's sweep); here the chooser's.
 */
describe('drawnScrollViews — the drawn frame\'s makers, with their axes, for unfitAlong', () => {
  it('on the chooser dump: nearest the `resolver_list`, then `profile_pager`, then the clipping `contentPanel`, each axis by its rect (the list shares the pager\'s, whose class says horizontal) — a row as wide as the list is unfit in `resolver_list`, the nearest of equal room, not in the clipping root', async () => {
    const tree = parseDump(await readFile(new URL('../fixtures/uiautomator-lab-resolver.xml', import.meta.url), 'utf8'));
    const { clips } = sceneOf(tree);
    const text = [...everyNode(tree)].find((n) => n.label === 'AveriLab twin')!;
    const views = drawnScrollViews(clips, text);
    expect(views.map((v) => [v.node.identifier, v.axis])).toEqual([
      ['resolver_list', 'horizontal'],
      ['profile_pager', 'horizontal'],
      ['contentPanel', 'vertical'],
    ]);
    const list: Rect = { x: 0, y: 1650, width: 1080, height: 308 };
    const wide: Rect = { x: -10, y: 1650, width: 1090, height: 154 };
    expect(unfitAlong({ screen: list, drawn: list, clipped: ['left'] }, wide, views, { direction: 'left', moves: [] })).toEqual({ along: 'horizontal', size: 1090, scrollView: views[0].node });
  });

  it('on a tree that lists no ancestry (idb\'s): none', () => {
    const flat = { ...node({ role: 'container', rect: { x: 0, y: 0, width: 402, height: 874 } }), flatList: true as const };
    flat.children = [node({ role: 'button', rect: { x: 0, y: 100, width: 402, height: 44 } })];
    expect(drawnScrollViews(sceneOf(flat).clips, flat.children[0])).toEqual([]);
  });
});
