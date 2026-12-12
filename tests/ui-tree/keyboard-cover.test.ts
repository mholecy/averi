import { describe, expect, it, vi } from 'vitest';
import { KEYBOARD_ROLE, type KeyboardPanels, type KeyboardWitness, type Rect, type SoftKeyboard, type UiNode } from '../../src/adapters/types.js';
import { readKeyboard, UNLOCATED_KEYBOARD } from '../../src/ui-tree/keyboard-cover.js';
import { GBOARD, GBOARD_PANEL, GBOARD_STRIP, INPUT_SHOWN_LINE, admitted } from '../helpers/android-dumps.js';
import { FakeAdapter, node, recorded, screen, type FakeKeyboard } from '../helpers/fake.js';

// The keyboard reading (ui-tree/keyboard-cover.ts), through its interface:
// `readKeyboard` over a FakeAdapter, with the oracle's calls counted on the
// fake (`ScriptedAnswer.queries`) and the floating panels admitted by Android's rule over the
// measured dumps (tests/helpers/android-dumps.ts#admitted).

/** An adapter with the oracle (the window model), its window state and witness scripted; the tree is never read. */
function withOracle(window: SoftKeyboard, witness: KeyboardWitness = 'unknown', tree: UiNode = screen()): { fake: FakeAdapter; oracle: FakeKeyboard; tree: UiNode } {
  const fake = new FakeAdapter({ s: tree }, 's');
  const oracle = fake.attachKeyboard(window, witness);
  return { fake, oracle, tree };
}

/** The three oracle calls a reading made: state(), panels(), witness(). */
const calls = (oracle: FakeKeyboard): [number, number, number] => [oracle.windowAnswers.queries, oracle.panelsAnswers.queries, oracle.witnessAnswers.queries];

describe('readKeyboard — the one switch between the oracle and the tree', () => {
  const BAND = { x: 0, y: 539, width: 402, height: 335 };
  const submit = node({ role: 'button', identifier: 'submit', rect: { x: 36, y: 547, width: 141, height: 48 } });
  const key = node({ role: 'other', label: 'q', rect: { x: 4, y: 590, width: 40, height: 54 } });
  const tree = screen(submit, node({ role: 'container', ofKeyboard: true, children: [node({ role: KEYBOARD_ROLE, rect: { ...BAND } }), key] }));
  const noOracle = () => {
    const fake = new FakeAdapter({ s: tree }, 's');
    fake.keyboardAdvice = 'why not, and what to do';
    return fake;
  };

  it('no oracle: the tree\'s band, dismissal none, the adapter\'s advice', async () => {
    const reading = readKeyboard(noOracle(), tree);
    expect(reading.remedy).toEqual({ dismissal: 'none', advice: 'why not, and what to do' });
    expect(await reading.anywhere()).toBe('shown');
    expect(await reading.over({ x: 106, y: 571 }, submit)).toEqual({ kind: 'covered', frame: BAND, confirmed: true });
    expect((await reading.cover())?.band).toEqual(BAND);
    expect((await reading.cover())?.rects).toStrictEqual([BAND]);
  });

  it('no oracle, no advice on the adapter: advice undefined, the reading unchanged', async () => {
    const fake = noOracle();
    fake.keyboardAdvice = undefined;
    const reading = readKeyboard(fake, tree);
    expect(reading.remedy).toEqual({ dismissal: 'none', advice: undefined });
    expect(await reading.anywhere()).toBe('shown');
  });

  it('the band is a COPY of the node\'s rect (nodes are mutated downstream; the frame is quoted after the fact)', async () => {
    const band = node({ role: KEYBOARD_ROLE, rect: { ...BAND } });
    const cover = await readKeyboard(noOracle(), screen(band)).cover();
    expect(cover?.band).toEqual(BAND);
    expect(cover?.band).not.toBe(band.rect);
  });

  it('a subject that is the keyboard\'s own UI reads unknown, whatever the tree shows', async () => {
    const reading = readKeyboard(noOracle(), tree);
    expect(await reading.over({ x: 24, y: 617 }, key)).toEqual({ kind: 'unknown' });
    expect(await reading.frameOver({ x: 24, y: 617 }, key)).toEqual({ kind: 'unknown' });
    expect(await reading.overlapping(key.rect, key)).toBeUndefined();
  });

  it('no band in the tree (an idb tree, or none on screen): unknown — not hidden — and nothing is ever asked of a device', async () => {
    const fake = noOracle();
    const events = recorded(fake);
    const reading = readKeyboard(fake, screen(submit));
    expect(await reading.anywhere()).toBe('unknown');
    expect(await reading.over({ x: 106, y: 571 }, submit)).toEqual({ kind: 'unknown' });
    expect(await reading.cover()).toBeUndefined();
    expect(events).toEqual([]);
  });

  it('no oracle and no tree: unknown on every question, nothing asked', async () => {
    const reading = readKeyboard(noOracle());
    expect(await reading.anywhere()).toBe('unknown');
    expect(await reading.over({ x: 1, y: 1 })).toEqual({ kind: 'unknown' });
    expect(await reading.corroborated()).toBe(false);
    expect(await reading.unlocated()).toBe(false);
  });

  it('the unlocated keyboard\'s sentence, as a step\'s warning quotes it', () => {
    expect(UNLOCATED_KEYBOARD).toBe('the input method reports a soft keyboard shown, but the window state gives it no area on screen (one still coming up? not measured), so where it lies is unknown');
  });

  it('the in-tree model has no second source: a shown band is corroborated by construction, never unlocated', async () => {
    const reading = readKeyboard(noOracle(), tree);
    expect(await reading.corroborated()).toBe(true);
    expect(await reading.unlocated()).toBe(false);
  });

  it('with the oracle: its one state() query, dismissal back, no advice, and the tree is never read — nor the oracle asked for a keyboard-side subject', async () => {
    const { fake, oracle } = withOracle({ state: 'hidden' }, 'unknown', tree);
    fake.keyboardAdvice = 'ignored with an oracle';
    const events = recorded(fake);
    const reading = readKeyboard(fake, tree);
    expect(reading.remedy).toEqual({ dismissal: 'back', advice: undefined });
    expect(await reading.over({ x: 106, y: 571 }, submit)).toEqual({ kind: 'clear' });
    expect(calls(oracle)).toEqual([1, 0, 0]); // hidden: the region is never asked, nor the witness over a clear point
    expect(await readKeyboard(fake, tree).over({ x: 24, y: 617 }, key)).toEqual({ kind: 'unknown' });
    expect(calls(oracle)).toEqual([1, 0, 0]);
    expect(events).not.toContain('read');
  });
});

describe('ofKeyboard — is the node the keyboard\'s own UI', () => {
  const key = node({ role: 'other', label: 'q', rect: { x: 4, y: 590, width: 40, height: 54 } });
  const done = node({ role: 'button', label: 'Done', rect: { x: 317, y: 523, width: 64, height: 38 } });
  const submit = node({ role: 'button', identifier: 'submit', rect: { x: 36, y: 547, width: 141, height: 48 } });
  const keyboardWindow = node({ role: 'container', ofKeyboard: true, rect: { x: 0, y: 0, width: 402, height: 874 }, children: [node({ role: 'container', children: [key] })] });
  const hostWindow = node({ role: 'container', ofKeyboard: true, rect: { x: 0, y: 0, width: 402, height: 874 }, children: [done] });
  const appWindow = node({ role: 'container', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [submit] });
  const tree = screen(appWindow, hostWindow, keyboardWindow);
  const reading = readKeyboard({}, tree);

  it('a descendant of a marked root, at any depth, is part of the keyboard; the mark itself too', () => {
    expect(reading.ofKeyboard(key)).toBe(true);
    expect(reading.ofKeyboard(done)).toBe(true);
    expect(reading.ofKeyboard(keyboardWindow)).toBe(true);
  });

  it('a node under an unmarked root is not — even inside the band\'s rect', () => {
    expect(reading.ofKeyboard(submit)).toBe(false);
    expect(reading.ofKeyboard(appWindow)).toBe(false);
  });

  it('by identity: an equal node the tree does not hold is not part of its keyboard; with no tree, nothing is', () => {
    expect(reading.ofKeyboard({ ...key })).toBe(false);
    expect(readKeyboard({}).ofKeyboard(key)).toBe(false);
  });
});

describe('over / frameOver / overlapping — geometry, with the frame when it covers', () => {
  const FRAME = { x: 0, y: 1285, width: 1080, height: 935 };

  it.each([
    ['shown, point inside the frame', { state: 'shown', frame: FRAME }, { x: 249, y: 1466 }, { kind: 'covered', frame: FRAME }],
    ['shown, point outside the frame (beside it)', { state: 'shown', frame: FRAME }, { x: 249, y: 1000 }, { kind: 'clear' }],
    ['hidden', { state: 'hidden' }, { x: 249, y: 1466 }, { kind: 'clear' }],
    ['unknown: kept apart, not folded into clear', { state: 'unknown' }, { x: 249, y: 1466 }, { kind: 'unknown' }],
  ] as const)('frameOver — %s → %s, the witness never asked', async (_name, window, point, expected) => {
    const { fake, oracle } = withOracle(window, 'hidden');
    expect(await readKeyboard(fake, screen()).frameOver(point)).toEqual(expected);
    expect(oracle.witnessAnswers.queries).toBe(0);
  });

  it('the band and every panel are tested, and the rect that holds the point is named — the panel, when the panel is what covers', async () => {
    const floating = () => {
      const { fake } = withOracle({ state: 'shown', frame: GBOARD_STRIP });
      fake.attachedKeyboard.panelsAnswers.current = admitted(GBOARD_STRIP, GBOARD.floating.touchable);
      return readKeyboard(fake, screen());
    };
    expect(await floating().frameOver({ x: 540, y: 1586 })).toEqual({ kind: 'covered', frame: GBOARD_PANEL });
    expect(await floating().frameOver({ x: 540, y: 2100 })).toEqual({ kind: 'covered', frame: GBOARD_STRIP });
    expect(await floating().frameOver({ x: 200, y: 1586 })).toEqual({ kind: 'clear' }); // beside the panel, above the strip
    const { fake } = withOracle({ state: 'shown', frame: GBOARD_STRIP }); // the region not read whole: the strip alone
    expect(await readKeyboard(fake, screen()).frameOver({ x: 540, y: 1586 })).toEqual({ kind: 'clear' });
  });

  it('overlapping: any positive-area overlap, the band first — an edge-touching rect is not covered; hidden or unknown is never covered', async () => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: FRAME }, 'hidden');
    const reading = readKeyboard(fake, screen());
    expect(await reading.overlapping({ x: 0, y: 1200, width: 100, height: 100 })).toEqual(FRAME);
    // The pixel poll's question never asks the witness, even over a covered rect and a witness that would deny it.
    expect(calls(oracle)).toEqual([1, 1, 0]);
    expect(await reading.overlapping({ x: 0, y: 1185, width: 100, height: 100 })).toBeUndefined(); // its bottom edge on the frame's top
    expect(await readKeyboard(withOracle({ state: 'hidden' }).fake, screen()).overlapping({ x: 0, y: 1200, width: 100, height: 100 })).toBeUndefined();
    expect(await readKeyboard(withOracle({ state: 'unknown' }).fake, screen()).overlapping({ x: 0, y: 1200, width: 100, height: 100 })).toBeUndefined();
  });
});

describe('over — the input method\'s word over a covered point: the veto (witnessDenies) inside the reading', () => {
  const FRAME = { x: 0, y: 1285, width: 1080, height: 935 };
  const AT = { x: 249, y: 1466 };

  it.each([
    ['witness shown: covered, confirmed', 'shown', { kind: 'covered', frame: FRAME, confirmed: true }],
    ['witness unknown: covered, not confirmed — the window state alone stands', 'unknown', { kind: 'covered', frame: FRAME, confirmed: false }],
    ['witness hidden: denied — the stale window state, act on neither guess', 'hidden', { kind: 'denied', frame: FRAME }],
  ] as const)('%s', async (_name, witness, expected) => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: FRAME }, witness);
    expect(await readKeyboard(fake, screen()).over(AT)).toEqual(expected);
    expect(calls(oracle)).toEqual([1, 1, 1]);
  });

  it('a clear point asks no witness: one call hidden or unknown, two shown — and the witness is never asked twice of one reading', async () => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: FRAME }, 'shown');
    const reading = readKeyboard(fake, screen());
    expect(await reading.over({ x: 249, y: 1000 })).toEqual({ kind: 'clear' });
    expect(calls(oracle)).toEqual([1, 1, 0]);
    await reading.over(AT);
    await reading.over({ x: 500, y: 2000 });
    expect(await reading.corroborated()).toBe(true);
    expect(calls(oracle)).toEqual([1, 1, 1]); // memoised: one of each, whatever is asked after
    expect(calls(withOracle({ state: 'unknown' }).oracle)).toEqual([0, 0, 0]);
    const unknown = withOracle({ state: 'unknown' }, 'shown');
    await readKeyboard(unknown.fake, screen()).over(AT);
    expect(calls(unknown.oracle)).toEqual([1, 0, 0]);
  });

  it('a fresh reading asks again — a reading is of one moment, never kept across rounds', async () => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: FRAME }, 'hidden');
    oracle.witnessAnswers.queue = ['hidden', 'shown'];
    expect((await readKeyboard(fake).over(AT)).kind).toBe('denied');
    expect((await readKeyboard(fake).over(AT)).kind).toBe('covered');
    expect(calls(oracle)).toEqual([2, 2, 2]);
  });
});

describe('the panels call\'s own word is the reading\'s witness (A169) — the third call saved, the veto unchanged', () => {
  // On Android `panels` reads `mInputShown` in its own call (src/adapters/android-wm.ts#TOUCHABLE_COMMAND) and hands it
  // up as KeyboardPanels.witness; measured beside the separate witness call in
  // tests/fixtures/touchable-witness-api33-a169.json (ADR 0027's A169 amendment).
  const AT = { x: 540, y: 1586 }; // under the floating panel
  const shownWith = (said: KeyboardWitness | undefined, separate: KeyboardWitness = 'unknown') => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: GBOARD_STRIP }, separate);
    oracle.panelsAnswers.current = { panels: [GBOARD_PANEL], whole: true, ...(said !== undefined && { witness: said }) };
    return { reading: readKeyboard(fake, screen()), oracle };
  };

  it('over a covered point, the panels call saying shown: covered, confirmed — state, panels, no witness call (2, not 3)', async () => {
    const { reading, oracle } = shownWith('shown', 'hidden');
    expect(await reading.over(AT)).toEqual({ kind: 'covered', frame: GBOARD_PANEL, confirmed: true });
    expect(calls(oracle)).toEqual([1, 1, 0]);
  });

  it('the panels call saying hidden: the veto still vetoes — over denied, corroborated false, and no witness call', async () => {
    const { reading, oracle } = shownWith('hidden', 'shown');
    expect(await reading.over(AT)).toEqual({ kind: 'denied', frame: GBOARD_PANEL });
    expect(await reading.corroborated()).toBe(false);
    expect(calls(oracle)).toEqual([1, 1, 0]);
  });

  it('scroll_until\'s round — cover, then corroborated — takes the panels call\'s word: 2 calls, the veto by it', async () => {
    for (const [said, stands] of [['shown', true], ['hidden', false]] as const) {
      const { reading, oracle } = shownWith(said, said === 'shown' ? 'hidden' : 'shown');
      expect((await reading.cover())?.rects).toEqual([GBOARD_STRIP, GBOARD_PANEL]);
      expect(await reading.corroborated()).toBe(stands);
      expect(calls(oracle)).toEqual([1, 1, 0]);
    }
  });

  it.each([
    ['unknown (a failed call, or no mInputShown in it)', 'unknown'],
    ['absent (a platform that reads none there)', undefined],
  ] as const)('the panels call\'s word %s: the witness is asked, and its hidden still denies (3 calls)', async (_name, said) => {
    const { reading, oracle } = shownWith(said, 'hidden');
    expect(await reading.over(AT)).toEqual({ kind: 'denied', frame: GBOARD_PANEL });
    expect(calls(oracle)).toEqual([1, 1, 1]);
  });

  it('a witness asked BEFORE the panels stays the reading\'s: one answer per reading, the later word does not replace it', async () => {
    const { reading, oracle } = shownWith('shown', 'hidden');
    expect(await reading.corroborated()).toBe(false);
    expect(await reading.over(AT)).toEqual({ kind: 'denied', frame: GBOARD_PANEL });
    expect(await reading.corroborated()).toBe(false);
    expect(calls(oracle)).toEqual([1, 1, 1]);
  });

  it('a question that never reaches the panels asks the witness as before: corroborated alone (1 + 1), and a hidden reading\'s unlocated', async () => {
    const { reading, oracle } = shownWith('hidden', 'shown');
    expect(await reading.corroborated()).toBe(true);
    expect(calls(oracle)).toEqual([1, 0, 1]);
  });

  it('a fresh reading takes its own panels call\'s word — never the last reading\'s', async () => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: GBOARD_STRIP });
    oracle.panelsAnswers.queue = [
      { panels: [GBOARD_PANEL], whole: true, witness: 'hidden' },
      { panels: [GBOARD_PANEL], whole: true, witness: 'shown' },
    ];
    expect((await readKeyboard(fake).over(AT)).kind).toBe('denied');
    expect(await readKeyboard(fake).over(AT)).toEqual({ kind: 'covered', frame: GBOARD_PANEL, confirmed: true });
    expect(calls(oracle)).toEqual([2, 2, 0]);
  });
});

describe('anywhere / corroborated / unlocated — the questions with no point: the state, and the witness only where it can change the answer', () => {
  const FRAME = { x: 0, y: 1285, width: 1080, height: 935 };

  it.each([
    ['shown · witness shown', { state: 'shown', frame: FRAME }, 'shown', true, false, [1, 0, 1]],
    ['shown · witness unknown: no veto', { state: 'shown', frame: FRAME }, 'unknown', true, false, [1, 0, 1]],
    ['shown · witness hidden: the veto', { state: 'shown', frame: FRAME }, 'hidden', false, false, [1, 0, 1]],
    ['hidden · witness shown: the `unlocated` row', { state: 'hidden' }, 'shown', false, true, [1, 0, 1]],
    ['hidden · witness hidden', { state: 'hidden' }, 'hidden', false, false, [1, 0, 1]],
    ['hidden · witness unknown', { state: 'hidden' }, 'unknown', false, false, [1, 0, 1]],
    ['unknown: nothing to stand by and nothing to contradict — the witness not asked', { state: 'unknown' }, 'shown', false, false, [1, 0, 0]],
  ] as const)('%s → corroborated %s, unlocated %s', async (_name, window, witness, corroborated, unlocated, cost) => {
    const { fake, oracle } = withOracle(window, witness);
    const reading = readKeyboard(fake);
    expect(await reading.anywhere()).toBe(window.state);
    expect(await reading.corroborated()).toBe(corroborated);
    expect(await reading.unlocated()).toBe(unlocated);
    expect(calls(oracle)).toEqual(cost); // never the region: no point, no panel
  });
});

describe('the keyboard window\'s panels, asked only once the band is up — the floating-Gboard device check (2026-10-08)', () => {
  // Which rects count, and the notice a refusal is said in, are the adapter's (A151): src/adapters/android-wm.ts#panelsBeyond,
  // its cases in tests/adapters/android-wm.test.ts and android.test.ts. Here: what the reading does with the oracle's answer.
  const DOCKED_BAND = { x: 0, y: 1398, width: 1080, height: 822 };

  /** A reading of a shown band beside the panels the adapter admitted. */
  const shownBeside = (band: Rect, answer: KeyboardPanels) => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: band });
    oracle.panelsAnswers.current = answer;
    return { reading: readKeyboard(fake, screen()), oracle };
  };

  it('floating, the input method saying shown in the same call: the band, then the panel — state() then panels(); the highest cover is the panel', async () => {
    const { reading, oracle } = shownBeside(GBOARD_STRIP, admitted(GBOARD_STRIP, GBOARD.floating.touchable));
    const cover = await reading.cover();
    expect(cover).toEqual({ rects: [GBOARD_STRIP, GBOARD_PANEL], top: GBOARD_PANEL, band: GBOARD_STRIP, gap: { x: 0, y: 1912, width: 1080, height: 176 }, remedy: { dismissal: 'back', advice: undefined } });
    expect(calls(oracle)).toEqual([1, 1, 0]);
  });

  it('panels() is asked of the band state() read', async () => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: GBOARD_STRIP });
    const asked = vi.spyOn(oracle, 'panels');
    await readKeyboard(fake).cover();
    expect(asked.mock.calls).toEqual([[GBOARD_STRIP]]);
  });

  it('docked: the region IS the band — the band alone', async () => {
    const { reading } = shownBeside(DOCKED_BAND, admitted(DOCKED_BAND, GBOARD.docked.touchable));
    expect((await reading.cover())?.rects).toStrictEqual([DOCKED_BAND]);
  });

  it('the highest cover: ties keep the band', async () => {
    const { reading } = shownBeside(DOCKED_BAND, admitted(DOCKED_BAND, { witness: 'shown', region: [{ ...DOCKED_BAND, x: 1, width: 1079 }, DOCKED_BAND] }));
    expect((await reading.cover())?.top).toBe((await reading.cover())?.band);
  });

  it('a region refused whole (the input method not saying shown): the band alone — a point under the panel reads clear', async () => {
    const { reading } = shownBeside(GBOARD_STRIP, admitted(GBOARD_STRIP, { witness: 'hidden', region: [GBOARD_PANEL, GBOARD_STRIP] }));
    expect((await reading.cover())?.rects).toStrictEqual([GBOARD_STRIP]);
    expect(await reading.frameOver({ x: 540, y: 1586 })).toEqual({ kind: 'clear' });
  });

  it('a region admitted in part: the panels kept are tested, and a point under one is covered', async () => {
    const stale = { x: 0, y: 948, width: 2220, height: 132 };
    const { reading } = shownBeside(GBOARD_STRIP, admitted(GBOARD_STRIP, { witness: 'shown', region: [GBOARD_PANEL, stale, GBOARD_STRIP] }));
    expect((await reading.cover())?.rects).toEqual([GBOARD_STRIP, GBOARD_PANEL]);
    expect(await reading.frameOver({ x: 540, y: 1586 })).toEqual({ kind: 'covered', frame: GBOARD_PANEL });
  });

  it('cover never asks the witness, even over a shown band it would deny', async () => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: GBOARD_STRIP }, 'hidden');
    expect((await readKeyboard(fake).cover())?.band).toEqual(GBOARD_STRIP);
    expect(calls(oracle)).toEqual([1, 1, 0]);
  });

  it('hidden or unknown: one query, the panels never asked', async () => {
    for (const state of ['hidden', 'unknown'] as const) {
      const { fake, oracle } = withOracle({ state });
      expect(await readKeyboard(fake).cover()).toBeUndefined();
      expect(calls(oracle)).toEqual([1, 0, 0]);
    }
  });
});

describe('the cover\'s gap — the strip between a floating keyboard\'s panels and its band, which none of it covers', () => {
  /** The panels Android admits beside the lab's strip for a region of `text`, the input method saying shown. */
  const region = (text: string): KeyboardPanels => admitted(GBOARD_STRIP, `${INPUT_SHOWN_LINE(true)}    touchable region=SkRegion(${text})\n`);
  const coverWith = async (answer: KeyboardPanels) => {
    const fake = new FakeAdapter({ s: screen() }, 's');
    fake.attachKeyboard({ state: 'shown', frame: GBOARD_STRIP }).panelsAnswers.current = answer;
    return readKeyboard(fake, screen()).cover();
  };

  it('the lab\'s floating Gboard, read as the device gave it: the cover\'s gap is the band\'s width from the panel\'s bottom down to the band', async () => {
    // tests/fixtures/truth/android-averi_lab-api33/form-keyboard-floating.ime.json
    expect((await coverWith(region('(71,1092,1008,1884)(0,2088,1080,2220)')))?.gap).toEqual({ x: 0, y: 1884, width: 1080, height: 204 });
  });

  it('a region only partly admitted (a rect off the band\'s screen dropped, in the strip): the panels kept, no gap — the dropped rect may lie in it', async () => {
    for (const dropped of ['(-10,1900,1008,2000)', '(500,1900,1100,2000)']) {
      const cover = await coverWith(region(`(71,1092,1008,1884)${dropped}(0,2088,1080,2220)`));
      expect(cover?.rects).toHaveLength(2);
      expect(cover?.gap).toBeUndefined();
    }
  });

  it('docked — the band alone: no gap', async () => {
    expect((await coverWith(region('(0,2088,1080,2220)')))?.gap).toBeUndefined();
  });

  it('two panels: the gap starts below the lower one', async () => {
    expect((await coverWith(region('(71,1092,1008,1592)(359,1269,1040,1912)(0,2088,1080,2220)')))?.gap).toEqual({ x: 0, y: 1912, width: 1080, height: 176 });
  });

  it('two panels, the lower one reaching into the band\'s rows: no gap — not one below the other', async () => {
    const cover = await coverWith(region('(71,1092,1008,1592)(359,1700,1040,2100)(0,2088,1080,2220)'));
    expect(cover?.rects).toHaveLength(3); // the panels admitted: no gap by their geometry, not by a refusal
    expect(cover?.gap).toBeUndefined();
  });

  it('a panel whose bottom is the band\'s top: no gap (no height)', async () => {
    const cover = await coverWith(region('(71,1092,1008,2088)(0,2088,1080,2220)'));
    expect(cover?.rects).toHaveLength(2); // the panels admitted: no gap by their geometry, not by a refusal
    expect(cover?.gap).toBeUndefined();
  });

  it('a panel reaching into the band\'s rows: no gap', async () => {
    const cover = await coverWith(region('(71,1092,1008,2100)(0,2088,1080,2220)'));
    expect(cover?.rects).toHaveLength(2); // the panels admitted: no gap by their geometry, not by a refusal
    expect(cover?.gap).toBeUndefined();
  });
});

// The `whole ?` gate itself (ui-tree/keyboard-cover.ts#withPanels), on the oracle's answer as the adapter gives it —
// not through Android's rules (`admitted`, above): the same panels, admitted whole or in part, open a gap or none.
describe('the gap is opened only for a region admitted whole — the reading\'s own gate, on the answer as given', () => {
  const PANEL = { x: 71, y: 1092, width: 937, height: 792 };
  const coverOf = async (answer: KeyboardPanels) => {
    const { fake, oracle } = withOracle({ state: 'shown', frame: GBOARD_STRIP });
    oracle.panelsAnswers.current = answer;
    return readKeyboard(fake, screen()).cover();
  };

  it('whole: the strip below the panel down to the band, the band\'s width', async () => {
    expect(await coverOf({ panels: [PANEL], whole: true })).toEqual({
      rects: [GBOARD_STRIP, PANEL],
      top: PANEL,
      band: GBOARD_STRIP,
      gap: { x: GBOARD_STRIP.x, y: 1884, width: GBOARD_STRIP.width, height: GBOARD_STRIP.y - 1884 },
      remedy: { dismissal: 'back', advice: undefined },
    });
  });

  it('the same panel from a region refused in part: tested as covered, and no gap — no `gap` key at all', async () => {
    const cover = await coverOf({ panels: [PANEL], whole: false });
    expect(cover?.rects).toEqual([GBOARD_STRIP, PANEL]);
    expect(cover).not.toHaveProperty('gap');
  });

  it('no panel at all, whole or not: the band alone, no gap', async () => {
    for (const whole of [true, false]) {
      const cover = await coverOf({ panels: [], whole });
      expect(cover?.rects).toEqual([GBOARD_STRIP]);
      expect(cover).not.toHaveProperty('gap');
    }
  });
});
