import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { PersistentReadError, type KeyboardWitness, type Rect, type UiNode } from '../../src/adapters/types.js';
import { fillField } from '../../src/interact/fill.js';
import { AfterKeyboardDismissal, KeyboardStateDisagreement, dismissKeyboard, resolveClearOfKeyboard, type KeyboardDismissal } from '../../src/interact/keyboard.js';
import { KEYBOARD_HIDE_DELAY_MS } from '../../src/interact/keyboard-model.js';
import { KEYBOARD_DISAGREEMENT_BUDGET_MS, KEYBOARD_DISAGREEMENT_POLL_MS, dismissal, recheck } from '../../src/interact/keyboard-window.js';
import { tapElement } from '../../src/interact/tap.js';
import { readKeyboard, type Covering } from '../../src/ui-tree/keyboard-cover.js';
import { admitted } from '../helpers/android-dumps.js';
import { FAST, FakeAdapter, node, recorded, screen } from '../helpers/fake.js';
import { boundReads } from '../helpers/terminal-read.js';
import { RegexTimeoutError } from '../../src/util/user-regex.js';

// The WINDOW model (interact/keyboard-window.ts: Android, the adapter has the
// keyboard oracle), through the module's interface — tapElement, fillField,
// resolveClearOfKeyboard, dismissKeyboard — on the fake with an oracle
// attached. The in-tree model's pins are tests/interact/keyboard-in-tree.test.ts.
//
// The one sleep owner (util/sleep.ts) is recorded, not waited on (as in
// fill.test.ts): the pause after `back` is asserted as a delay in a sequence.
// Time is virtual (tests/helpers/virtual-time.ts: the clocks ONLY) and each recorded sleep moves it by its own length (tests/helpers/sleep-recorder.ts's
// clock rule), so every fake read takes exactly 0 ms and the settle pause is `pauseAfterRead` of it
// (ui-tree/read-tree.ts, ADR 0029) whatever pollMs a test passes: on a real clock one at or above the floor would
// lose a millisecond whenever a fake read straddled a tick.
const { sleeps } = vi.hoisted(() => ({ sleeps: [] as number[] }));
vi.mock('../../src/util/sleep.js', () => ({
  sleep: async (ms: number) => {
    sleeps.push(ms);
    if (vi.isFakeTimers()) vi.advanceTimersByTime(ms);
  },
}));
beforeEach(() => {
  sleeps.length = 0;
  useVirtualTime();
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * The measured screen (finportal login, Pixel_3a, 1080x2220, 2026-10-03), in
 * its real pixels: the keyboard raised by the password fill covers y ≥ 1285,
 * `login_submit` (centre 249,1466) lies under it, the password field (centre
 * 540,1166) does not. `back` hides the keyboard (the fake's own reaction) and
 * the activity re-lays-out, as an adjustResize one does: the button moves
 * down to y=1700 (centre 249,1766).
 */
const KEYBOARD: Rect = { x: 0, y: 1285, width: 1080, height: 935 };
const SUBMIT_AFTER_RESIZE_Y = 1700;

function loginFake() {
  const fake = new FakeAdapter(
    {
      login: node({
        role: 'container',
        rect: { x: 0, y: 0, width: 1080, height: 2220 },
        children: [
          node({ role: 'textfield', identifier: 'login_password', rect: { x: 99, y: 1100, width: 882, height: 132 } }),
          node({ role: 'button', identifier: 'login_submit', rect: { x: 99, y: 1400, width: 300, height: 132 } }),
        ],
      }),
    },
    'login',
  );
  fake.attachKeyboard({ state: 'shown', frame: KEYBOARD }, 'shown'); // a keyboard that is really up: both sources say so
  fake.onKey = (key, self) => {
    if (key === 'back') submit(self).rect.y = SUBMIT_AFTER_RESIZE_Y;
  };
  return fake;
}
const submit = (fake: FakeAdapter): UiNode => fake.live().children[1];

const NOTE = 'the soft keyboard covered id:login_submit; hidden before tapping';

describe('tapElement — a target under the Android soft keyboard is not tapped through it', () => {
  it('target OUTSIDE the keyboard frame: one keyboard query (and, the band being up, its window region beside it — 2026-10-08), no back, the tap lands on the point first resolved, no note', async () => {
    const fake = loginFake();
    const events = recorded(fake);
    const result = await tapElement(fake, 'id:login_password', FAST);
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'tap:540,1166']);
    expect(fake.attachedKeyboard.witnessAnswers.queries).toBe(0); // the independent witness is never asked on an ordinary tap
    expect(fake.keys).toEqual([]);
    expect(result).toEqual({ note: undefined, keyboardHidden: undefined });
    expect(sleeps).toEqual([FAST.pollMs]); // the settle pause only
  });

  it('target INSIDE the frame: back once, the hide delay, the target resolved AGAIN, a second query, then the tap at the NEW centre — and the note says so', async () => {
    const fake = loginFake();
    const events = recorded(fake);
    let sleptBeforeBack: number[] | undefined;
    const move = fake.onKey!;
    fake.onKey = (key, self) => {
      sleptBeforeBack = [...sleeps];
      move(key, self);
    };
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'witness?', 'key:back', 'read', 'read', 'keyboard?', 'tap:249,1766']);
    expect(sleptBeforeBack).toEqual([FAST.pollMs]); // the hide delay comes AFTER the key press, not before it
    expect(fake.tapPoints).toEqual([{ x: 249, y: SUBMIT_AFTER_RESIZE_Y + 66 }]); // not the stale (249,1466)
    expect(result).toEqual({ note: NOTE, keyboardHidden: NOTE });
    expect(sleeps).toEqual([FAST.pollMs, KEYBOARD_HIDE_DELAY_MS, FAST.pollMs]);
  });

  it('a keyboard that STAYS after the one dismissal: nothing is tapped, back is not pressed twice, and the error says how to recover', async () => {
    const fake = loginFake();
    fake.onKey = (_key, self) => {
      self.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD }; // back did not hide it, and nothing re-laid-out
    };
    const error = await tapElement(fake, 'id:login_submit', FAST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AfterKeyboardDismissal);
    expect((error as AfterKeyboardDismissal).message).toBe(
      'Pressed back to hide the soft keyboard covering id:login_submit, but back did not close it: the keyboard frame ' +
        '[0,1285][1080,2220] still contains the tap point (249,1466); nothing was tapped. From the MCP tools: inspect ' +
        'the screen with ui_snapshot, then press_key back once more or tap a control above the keyboard. In a flow: ' +
        'no step can recover this — the screen keeps a keyboard that back does not close over id:login_submit — fix the ' +
        'screen (or the test data) so the target is not under the keyboard',
    );
    expect((error as AfterKeyboardDismissal).backPressed).toBe('the soft keyboard covered id:login_submit; back pressed');
    expect(fake.taps).toEqual([]);
    expect(fake.keys).toEqual(['back']);
    expect(fake.attachedKeyboard.windowAnswers.queries).toBe(2);
  });

  it('the keyboard is gone but the layout did NOT move (adjustPan / adjustNothing): the tap lands on the same point, now uncovered', async () => {
    const fake = loginFake();
    fake.onKey = undefined;
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1466 }]);
    expect(result.keyboardHidden).toBe(NOTE);
  });

  it('the frame is half-open like a rect: a centre ON its top edge is covered, one pixel above is not', async () => {
    const at = async (y: number) => {
      const fake = loginFake();
      submit(fake).rect = { x: 99, y, width: 300, height: 132 }; // centre y + 66
      await tapElement(fake, 'id:login_submit', FAST);
      return fake.keys;
    };
    expect(await at(KEYBOARD.y - 66)).toEqual(['back']); // centre y = 1285
    expect(await at(KEYBOARD.y - 67)).toEqual([]); // centre y = 1284
  });

  it('a point beside a keyboard that does not span the screen (floating / split) is not covered', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: { x: 500, y: 1285, width: 580, height: 935 } };
    await tapElement(fake, 'id:login_submit', FAST); // centre x = 249 < 500
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1466 }]);
  });

  it.each([['hidden'], ['unknown']] as const)('keyboard %s: one query, no back, the plain tap', async (state) => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state };
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.attachedKeyboard.windowAnswers.queries).toBe(1);
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1466 }]);
    expect(result).toEqual({ note: undefined, keyboardHidden: undefined });
  });

  it('a keyboard the second query cannot read (unknown) fails open — the point is tapped — but the note does not claim it was hidden', async () => {
    const fake = loginFake();
    fake.onKey = (_key, self) => {
      self.attachedKeyboard.windowAnswers.current = { state: 'unknown' };
    };
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.taps).toEqual(['login_submit']);
    const sentence = "the soft keyboard covered id:login_submit; back pressed; the keyboard's state afterwards could not be read";
    expect(result).toEqual({ note: sentence, keyboardHidden: sentence });
  });

  it('all four edges: left and top inclusive, right (x+width) and bottom (y+height) exclusive', async () => {
    const at = async (x: number, y: number) => {
      const fake = loginFake();
      fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: { x: 160, y: 1285, width: 240, height: 300 } }; // covers x in [160,400), y in [1285,1585)
      submit(fake).rect = { x: x - 150, y: y - 66, width: 300, height: 132 }; // centre exactly (x,y)
      await tapElement(fake, 'id:login_submit', FAST);
      return fake.keys;
    };
    expect(await at(160, 1400)).toEqual(['back']); // first covered column
    expect(await at(159, 1400)).toEqual([]);
    expect(await at(200, 1285)).toEqual(['back']); // first covered row
    expect(await at(200, 1284)).toEqual([]);
    expect(await at(399, 1400)).toEqual(['back']); // last covered column
    expect(await at(400, 1400)).toEqual([]); // x + width: outside
    expect(await at(200, 1584)).toEqual(['back']); // last covered row
    expect(await at(200, 1585)).toEqual([]); // y + height: outside
  });

  it('an adapter WITHOUT the keyboard oracle (iOS): nothing is asked, no key is pressed, the tap lands where the target resolved — the guard has no platform branch', async () => {
    const fake = loginFake();
    fake.platform = 'ios';
    fake.keyboard = undefined; // as IosAdapter (tests/adapters/ios.test.ts): no oracle, no device query
    const events = recorded(fake);
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(events).toEqual(['read', 'read', 'tap:249,1466']);
    expect(fake.keys).toEqual([]);
    expect(result).toEqual({ note: undefined, keyboardHidden: undefined });
  });

  it('the oracle alone decides, not the platform: whatever adapter says "shown" over the point gets the dismissal', async () => {
    const fake = loginFake();
    fake.platform = 'ios'; // no real iOS adapter has an oracle; the policy does not look at the label
    await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.keys).toEqual(['back']);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1766 }]);
  });

  it('the resolution note of the node actually tapped is kept, with the keyboard sentence after it', async () => {
    const fake = loginFake();
    fake.live().children.push(node({ role: 'text', identifier: 'login_submit', label: 'Sign in', rect: { x: 99, y: 1000, width: 300, height: 40 } }));
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(result.note).toBe(`2 matches; picked the only interactive one (button); ${NOTE}`);
    expect(result.keyboardHidden).toBe(NOTE);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1766 }]);
  });

  it('the second resolution uses the SAME options: in refuse mode a second interactive match revealed by the dismissal is refused, and nothing is tapped', async () => {
    const fake = loginFake();
    fake.onKey = (_key, self) => {
      self.live().children.push(node({ role: 'button', identifier: 'login_submit', label: 'Other', rect: { x: 600, y: 1700, width: 300, height: 132 } }));
    };
    await expect(tapElement(fake, 'id:login_submit', { ...FAST, ambiguous: 'refuse' })).rejects.toThrow(/Selector matches 2 elements: id:login_submit/);
    expect(fake.taps).toEqual([]);
  });

  it('the refusal on the second look keeps its FIRST line (the headline) and says below it that back was pressed', async () => {
    const fake = loginFake();
    fake.onKey = (_key, self) => {
      self.live().children.push(node({ role: 'button', identifier: 'login_submit', label: 'Other', rect: { x: 600, y: 1700, width: 300, height: 132 } }));
    };
    const error = (await tapElement(fake, 'id:login_submit', { ...FAST, ambiguous: 'refuse' }).catch((e: unknown) => e)) as AfterKeyboardDismissal;
    expect(error).toBeInstanceOf(AfterKeyboardDismissal);
    const lines = error.message.split('\n');
    expect(lines[0]).toBe('Selector matches 2 elements: id:login_submit');
    expect(lines.at(-1)).toBe(
      '(This was the second look, after pressing back to hide the soft keyboard that covered id:login_submit at (249,1466). ' +
        'If no keyboard was really up at that moment, back may have navigated away — check the screen (ui_snapshot / screenshot))',
    );
    expect(error.backPressed).toBe('the soft keyboard covered id:login_submit; back pressed');
    expect((error.cause as Error).message).toMatch(/^Selector matches 2 elements/);
  });

  /** A second screen for `back` to navigate to when no keyboard is really up. */
  function raceFake() {
    const fake = loginFake();
    const login = fake.live();
    const raced = new FakeAdapter({ login, previous: screen(node({ role: 'text', identifier: 'previous_title' })) }, 'login');
    raced.backTo = 'previous';
    raced.attachKeyboard({ state: 'unknown' }, 'shown'); // the witness wrong too, for this test: the worst case, both sources stale
    return raced;
  }
  const TIMEOUT_AFTER_BACK =
    'After pressing back to hide the soft keyboard that covered id:login_submit at (249,1466): Timed out after 200ms ' +
    'waiting for element id:login_submit to appear. If no keyboard was really up at that moment, back may ' +
    'have navigated away — check the screen (ui_snapshot / screenshot)';

  it('the RACE: shown at query time, gone by the key press — back navigates away, and the failure says back was pressed', async () => {
    const fake = raceFake();
    fake.attachedKeyboard.state = async () => ({ state: 'shown', frame: KEYBOARD }); // what the adapter saw; fake.keyboard is not shown, so back navigates
    const error = (await tapElement(fake, 'id:login_submit', FAST).catch((e: unknown) => e)) as AfterKeyboardDismissal;
    expect(fake.current).toBe('previous');
    expect(error).toBeInstanceOf(AfterKeyboardDismissal);
    expect(error.message).toBe(TIMEOUT_AFTER_BACK);
    expect(error.backPressed).toBe('the soft keyboard covered id:login_submit; back pressed');
    expect((error.cause as Error).message).toBe('Timed out after 200ms waiting for element id:login_submit to appear');
    expect(fake.taps).toEqual([]);
    expect(fake.keys).toEqual(['back']);
  });

  it('when the witness COULD NOT BE ASKED (the fallback pressed back on the window state alone) the failure says so', async () => {
    const fake = raceFake();
    fake.attachedKeyboard.state = async () => ({ state: 'shown', frame: KEYBOARD });
    fake.attachedKeyboard.witnessAnswers.current = 'unknown';
    await expect(tapElement(fake, 'id:login_submit', FAST)).rejects.toThrow(
      'After pressing back to hide the soft keyboard that covered id:login_submit at (249,1466): Timed out after 200ms ' +
        'waiting for element id:login_submit to appear. If no keyboard was really up at that moment (the input ' +
        'method could not be asked whether a keyboard was shown), back may have navigated away — check the screen ' +
        '(ui_snapshot / screenshot)',
    );
    expect(fake.keys).toEqual(['back']);
  });

  it('the target VANISHES after a real dismissal: the same wording — the timeout is never bare', async () => {
    const fake = loginFake();
    fake.onKey = (_key, self) => {
      self.live().children.pop(); // the button is gone once the keyboard is
    };
    await expect(tapElement(fake, 'id:login_submit', FAST)).rejects.toThrow(TIMEOUT_AFTER_BACK);
    expect(fake.taps).toEqual([]);
  });

  it('a timeout that quotes a dead tree read keeps that line beneath the prefixed headline', async () => {
    const fake = loginFake();
    fake.onKey = (_key, self) => {
      self.uiTree = async () => {
        throw new Error('device offline');
      };
    };
    const error = (await tapElement(fake, 'id:login_submit', FAST).catch((e: unknown) => e)) as Error;
    expect(error.message.split('\n')).toEqual([TIMEOUT_AFTER_BACK, '  (last UI tree read failed: device offline)']);
  });

  // D42 (ADR 0036): a read no wait cures on the look after back is not wrapped — the flow engine's isTerminal sees its class.
  it('a PersistentReadError on the look after back: thrown as it came, not wrapped in AfterKeyboardDismissal', async () => {
    const fake = loginFake();
    const wedged = new PersistentReadError('wedged until a reboot');
    fake.onKey = (_key, self) => {
      self.uiTree = boundReads(1, async () => {
        throw wedged;
      });
    };
    await expect(tapElement(fake, 'id:login_submit', FAST)).rejects.toBe(wedged);
    expect(fake.keys).toEqual(['back']);
    expect(fake.taps).toEqual([]);
  });

  // A195 (ADR 0048): a user's pattern stopped at its bound on the look after back is no verdict, not a target that
  // did not come back — wrapped in AfterKeyboardDismissal, an enclosing `optional:` would skip it as one.
  it('a selector pattern stopped at its bound on the look after back: thrown as it came, not wrapped', async () => {
    const fake = loginFake();
    submit(fake).label = 'eee';
    fake.onKey = (key, self) => {
      if (key !== 'back') return;
      submit(self).rect.y = SUBMIT_AFTER_RESIZE_Y;
      self.live().children[0].label = `${'e'.repeat(30)}!`;
    };
    const error = await tapElement(fake, String.raw`label~"^(?=e)(\w+\s?)+$"`, FAST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RegexTimeoutError);
    expect(fake.keys).toEqual(['back']);
    expect(fake.taps).toEqual([]);
  });

  it('an ElementSpec target is named in the flow vocabulary', async () => {
    const fake = loginFake();
    const { keyboardHidden } = await resolveClearOfKeyboard(fake, { id: 'login_submit' }, FAST);
    expect(keyboardHidden).toBe('the soft keyboard covered id:"login_submit"; hidden before tapping');
  });

  it('an adapter WITH an oracle never reads the dismissals: the Android event log with them is byte-identical to the log without', async () => {
    const TITLE_TAP: KeyboardDismissal = { kind: 'tap', target: { id: 'login_title' } };
    const ACCESSORY: KeyboardDismissal = { kind: 'accessory' };
    const run = async (dismissals?: KeyboardDismissal[]) => {
      const fake = loginFake();
      const events = recorded(fake);
      const result = await tapElement(fake, 'id:login_submit', { ...FAST, dismissals });
      return { events, result, keys: fake.keys, taps: fake.taps };
    };
    const without = await run();
    const withThem = await run([TITLE_TAP, ACCESSORY]);
    expect(withThem).toEqual(without);
    expect(withThem.events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'witness?', 'key:back', 'read', 'read', 'keyboard?', 'tap:249,1766']);
    expect(withThem.taps).toEqual(['login_submit']);
  });
});

describe('the independent witness vetoes the back — and a disagreement is re-checked, never acted on (2026-10-04)', () => {
  const POLL = KEYBOARD_DISAGREEMENT_POLL_MS;
  const DISAGREEMENT = 'the window state reported a soft keyboard over id:login_submit that the input method denied';
  const SHOWN = { state: 'shown' as const, frame: KEYBOARD };

  /** The stale case: the window state says shown over the target, the input method says none is shown. */
  function staleFake() {
    const fake = loginFake();
    fake.attachedKeyboard.witnessAnswers.current = 'hidden';
    return fake;
  }

  const REFUSAL = (inputMethod: string, point = '(249,1466)') =>
    `The window state reports a soft keyboard over id:login_submit — its frame [0,1285][1080,2220] contains the tap point ${point} — ` +
    `but ${inputMethod}. Neither back nor the tap was sent: back would navigate away if no keyboard is up, and the tap would press a ` +
    'key if one is. From the MCP tools: look at the screen (ui_snapshot / screenshot), then tap again, or press_key back yourself if ' +
    'a keyboard is visibly up. In a flow: wait for an element or state that only holds once the screen has settled after the previous ' +
    'step (wait: { element: … } / wait: { state: … }), or fix the screen so the target is not under a keyboard — no flow step waits ' +
    'on the keyboard itself';

  it('the budget is 3 s in 500 ms rounds — six rounds', () => {
    expect([POLL, KEYBOARD_DISAGREEMENT_BUDGET_MS]).toEqual([500, 3_000]);
  });

  it('window shown + covered + witness SHOWN: back, re-resolve, tap, the note', async () => {
    const fake = loginFake();
    const events = recorded(fake);
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'witness?', 'key:back', 'read', 'read', 'keyboard?', 'tap:249,1766']);
    expect(result).toEqual({ note: NOTE, keyboardHidden: NOTE });
  });

  it('vetoed, and the window state CLEARS on the first re-check: no key, one 500 ms wait, the target resolved again, the tap, and a note that explains the delay', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, { state: 'hidden' }];
    const events = recorded(fake);
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'witness?', 'keyboard?', 'read', 'read', 'keyboard?', 'tap:249,1466']); // the settled target judged on a fresh reading
    expect(fake.keys).toEqual([]);
    expect(sleeps).toEqual([FAST.pollMs, POLL, FAST.pollMs]);
    const sentence = `${DISAGREEMENT}; waited 500ms for it to clear`;
    expect(result).toEqual({ note: sentence, keyboardHidden: sentence });
  });

  it('vetoed, then cleared, the centre under a node of the app: the chrome check asks the reading of the look handed back — a fresh one (one more window read), not the first look\'s denied one', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, { state: 'hidden' }];
    // A bar laid after the button over its centre (249,1466), leaving a 50-px strip above it: under the 65-px minimum.
    fake.live().children.push(node({ role: 'button', identifier: 'bar', label: 'Bar', rect: { x: 0, y: 1450, width: 1080, height: 120 } }));
    const events = recorded(fake);
    await expect(resolveClearOfKeyboard(fake, 'id:login_submit', FAST)).rejects.toThrow('id:login_submit is under button "Bar" (0,1450 1080x120) at its centre (249,1466)');
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'witness?', 'keyboard?', 'read', 'read', 'keyboard?', 'keyboard?']);
    expect(fake.keys).toEqual([]);
  });

  it('vetoed, clearing on the THIRD re-check: three waits, the witness asked again while it still covers, and the tap lands where the target is NOW', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, SHOWN, SHOWN, { state: 'hidden' }];
    const events = recorded(fake);
    let checks = 0;
    const ask = fake.attachedKeyboard.state;
    fake.attachedKeyboard.state = async () => {
      if (++checks === 4) submit(fake).rect.y = 1500; // the screen moved while averi waited
      return ask.call(fake.attachedKeyboard);
    };
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'witness?', 'keyboard?', 'panels?', 'witness?', 'keyboard?', 'panels?', 'witness?', 'keyboard?', 'read', 'read', 'keyboard?', 'tap:249,1566']);
    expect(sleeps).toEqual([FAST.pollMs, POLL, POLL, POLL, FAST.pollMs]);
    expect(fake.keys).toEqual([]);
    expect(result.keyboardHidden).toBe(`${DISAGREEMENT}; waited 1500ms for it to clear`);
  });

  it('vetoed, then the frame MOVES off the point (still shown, elsewhere): that is clear too', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, { state: 'shown', frame: { ...KEYBOARD, y: 1900, height: 320 } }];
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.keys).toEqual([]);
    expect(fake.taps).toEqual(['login_submit']);
    expect(result.keyboardHidden).toBe(`${DISAGREEMENT}; waited 500ms for it to clear`);
  });

  it('vetoed, then the window state turns UNKNOWN: fail open — the tap goes ahead — and the note does not claim it cleared', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, SHOWN, { state: 'unknown' }];
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1466 }]);
    expect(result.keyboardHidden).toBe(`${DISAGREEMENT}; waited 1000ms, then the window state could not be read`);
  });

  it('vetoed, then the witness FLIPS to shown: back once, and the normal confirmed path — hide delay, second look, re-check — with the wait in the note', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.witnessAnswers.queue = ['hidden', 'hidden', 'shown'];
    const events = recorded(fake);
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(events).toEqual([
      'read', 'read', 'keyboard?', 'panels?', 'witness?', // vetoed
      'keyboard?', 'panels?', 'witness?', // still disagreeing (the band up: its region read too)
      'keyboard?', 'panels?', 'witness?', 'key:back', // the witness now confirms
      'read', 'read', 'keyboard?', 'tap:249,1766',
    ]);
    expect(sleeps).toEqual([FAST.pollMs, POLL, POLL, KEYBOARD_HIDE_DELAY_MS, FAST.pollMs]);
    expect(fake.keys).toEqual(['back']);
    const sentence = `${NOTE} (after waiting 1000ms for the input method to confirm it)`;
    expect(result).toEqual({ note: sentence, keyboardHidden: sentence });
  });

  it('vetoed, and the witness turns SHOWN only on the LAST round (3000ms): back, not a refusal — the normal confirmed path, with the full wait in the note', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.witnessAnswers.queue = ['hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'hidden', 'shown']; // the first ask, then six rounds
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.keys).toEqual(['back']);
    expect(fake.taps).toEqual(['login_submit']);
    expect(sleeps.filter((ms) => ms === POLL)).toHaveLength(6);
    const sentence = `${NOTE} (after waiting ${KEYBOARD_DISAGREEMENT_BUDGET_MS}ms for the input method to confirm it)`;
    expect(result).toEqual({ note: sentence, keyboardHidden: sentence });
  });

  it('vetoed, then the witness CANNOT BE ASKED: that confirms nothing — no back; the wait goes on to its end', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.witnessAnswers.queue = ['hidden', 'unknown'];
    const error = (await tapElement(fake, 'id:login_submit', FAST).catch((e: unknown) => e)) as KeyboardStateDisagreement;
    expect(error).toBeInstanceOf(KeyboardStateDisagreement);
    // …and the refusal does not claim an answer the input method did not give at the end.
    expect(error.message).toBe(
      REFUSAL('the input method said none was shown at first, then could not be asked, and nothing had confirmed a keyboard after 3000ms'),
    );
    expect(fake.keys).toEqual([]);
    expect(fake.taps).toEqual([]);
  });

  /** The frame leaves the original point (249,1466) but the layout moves the target under where it now is. */
  function movingFake() {
    const fake = staleFake();
    const LOW = { state: 'shown' as const, frame: { x: 0, y: 1700, width: 1080, height: 520 } };
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, LOW];
    let checks = 0;
    const ask = fake.attachedKeyboard.state;
    fake.attachedKeyboard.state = async () => {
      if (++checks === 2) submit(fake).rect.y = 1800; // centre (249,1866): under the frame's new place
      return ask.call(fake.attachedKeyboard);
    };
    return fake;
  }

  it('the frame leaves the old point but the target has MOVED under it: no tap on that round — the wait goes on with the new point, and refuses at the budget naming it', async () => {
    const fake = movingFake();
    const error = (await tapElement(fake, 'id:login_submit', FAST).catch((e: unknown) => e)) as KeyboardStateDisagreement;
    expect(error).toBeInstanceOf(KeyboardStateDisagreement);
    expect(error.message).toBe(
      REFUSAL('the input method says no keyboard is shown, and the two still disagreed after 3000ms', '(249,1866)').replace(
        '[0,1285][1080,2220]',
        '[0,1700][1080,2220]',
      ),
    );
    expect(fake.taps).toEqual([]);
    expect(fake.keys).toEqual([]);
    expect(sleeps.filter((ms) => ms === POLL)).toHaveLength(6); // the same budget, not a fresh one
  });

  it('…and taps once the frame is clear of the NEW point', async () => {
    const fake = movingFake();
    const LOW = { state: 'shown' as const, frame: { x: 0, y: 1700, width: 1080, height: 520 } };
    fake.attachedKeyboard.windowAnswers.queue.push(LOW, LOW, { state: 'hidden' }); // round 1's second, fresh reading takes one
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1866 }]);
    expect(fake.keys).toEqual([]);
    expect(result.keyboardHidden).toBe(`${DISAGREEMENT}; waited 1500ms for it to clear`);
  });

  it('a question after the settle gets its OWN reading (A169): a panels call\'s `shown` from before the wait never confirms the moved point — no back', async () => {
    // The re-check round's first reading answers clear at the old point but its panels call says shown; during the
    // settle the target moves under that frame and the keyboard goes. Judged on the round's first reading, the moved
    // point was covered and confirmed by the pre-settle word, and `back` navigated away.
    const fake = staleFake();
    const LOW = { state: 'shown' as const, frame: { x: 0, y: 1500, width: 1080, height: 720 } };
    const said = (witness: KeyboardWitness) => ({ panels: [], whole: true, witness });
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, LOW, LOW, { state: 'hidden' }];
    fake.attachedKeyboard.panelsAnswers.queue = [said('hidden'), said('shown'), said('hidden')];
    let checks = 0;
    const ask = fake.attachedKeyboard.state;
    fake.attachedKeyboard.state = async () => {
      if (++checks === 2) submit(fake).rect.y = 1600; // centre (249,1666): clear of nothing once the frame sits at 1500
      return ask.call(fake.attachedKeyboard);
    };
    const events = recorded(fake);
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.keys).toEqual([]);
    expect(events).toEqual([
      'read', 'read', 'keyboard?', 'panels?', // denied by the panels call's own word
      'keyboard?', 'panels?', 'read', 'read', 'keyboard?', 'panels?', // round 1: clear at the old point; the moved one on a fresh reading — denied
      'keyboard?', 'read', 'read', 'keyboard?', // round 2: hidden; the moved point on a fresh reading — clear
      'tap:249,1666',
    ]);
    expect(result.keyboardHidden).toBe(`${DISAGREEMENT}; waited 1000ms for it to clear`);
  });

  it('STILL disagreeing when the budget ends: the refusal — no key, no tap, six rounds, and a message that says what each source said and what to do', async () => {
    const fake = staleFake();
    const events = recorded(fake);
    const error = (await tapElement(fake, 'id:login_submit', FAST).catch((e: unknown) => e)) as KeyboardStateDisagreement;
    expect(error).toBeInstanceOf(KeyboardStateDisagreement);
    expect(error).not.toBeInstanceOf(AfterKeyboardDismissal); // no back was pressed
    expect(error.message).toBe(REFUSAL('the input method says no keyboard is shown, and the two still disagreed after 3000ms'));
    expect(error.traceLine).toBe(`${DISAGREEMENT}; nothing sent`);
    expect(fake.keys).toEqual([]);
    expect(fake.taps).toEqual([]);
    expect(sleeps).toEqual([FAST.pollMs, POLL, POLL, POLL, POLL, POLL, POLL]);
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'witness?', ...Array(6).fill(['keyboard?', 'panels?', 'witness?']).flat()]);
  });

  it('witness CANNOT TELL at the first ask: back (the fallback), asked once and before the key', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.witnessAnswers.current = 'unknown';
    const events = recorded(fake);
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'witness?', 'key:back', 'read', 'read', 'keyboard?', 'tap:249,1766']);
    expect(result.keyboardHidden).toBe(NOTE);
  });

  it.each([['hidden'], ['unknown']] as const)('window %s: the witness is never asked, whatever it would say', async (state) => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state };
    await tapElement(fake, 'id:login_submit', FAST);
    expect(fake.attachedKeyboard.witnessAnswers.queries).toBe(0);
    expect(fake.keys).toEqual([]);
  });

  it('the wait note follows the resolution note of the node that was tapped', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, { state: 'hidden' }];
    fake.live().children.push(node({ role: 'text', identifier: 'login_submit', label: 'Sign in', rect: { x: 99, y: 1000, width: 300, height: 40 } }));
    const result = await tapElement(fake, 'id:login_submit', FAST);
    expect(result.note).toBe(`2 matches; picked the only interactive one (button); ${DISAGREEMENT}; waited 500ms for it to clear`);
  });

  it('the look after the wait uses the SAME options: a target that has gone by then is the ordinary settle timeout (nothing was pressed, so no back in the message)', async () => {
    const fake = staleFake();
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, { state: 'hidden' }];
    let checks = 0;
    const ask = fake.attachedKeyboard.state;
    fake.attachedKeyboard.state = async () => {
      if (++checks === 2) fake.live().children.pop();
      return ask.call(fake.attachedKeyboard);
    };
    await expect(tapElement(fake, 'id:login_submit', FAST)).rejects.toThrow(/^Timed out after 200ms waiting for element id:login_submit to appear$/);
    expect(fake.taps).toEqual([]);
  });

  /** A field under the stale frame, for the fill. */
  function staleFieldFake() {
    const fake = staleFake();
    fake.live().children[0].rect = { x: 99, y: 1400, width: 882, height: 132 };
    fake.live().children[1].rect = { x: 99, y: 900, width: 300, height: 132 };
    return fake;
  }

  it('fillField follows the same rule — cleared: no key, the focus tap after the wait, the text typed, the result says so', async () => {
    const fake = staleFieldFake();
    fake.attachedKeyboard.windowAnswers.queue = [SHOWN, SHOWN, { state: 'hidden' }];
    const result = await fillField(fake, 'id:login_password', 'abc', FAST);
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 540, y: 1466 }]);
    expect(fake.typed).toEqual(['abc']);
    expect(result.keyboardHidden).toBe(
      'the window state reported a soft keyboard over id:login_password that the input method denied; waited 1000ms for it to clear',
    );
  });

  it('fillField follows the same rule — never agreeing: the refusal, nothing tapped, nothing typed', async () => {
    const fake = staleFieldFake();
    await expect(fillField(fake, 'id:login_password', 'abc', FAST)).rejects.toBeInstanceOf(KeyboardStateDisagreement);
    expect(fake.taps).toEqual([]);
    expect(fake.typed).toEqual([]);
    expect(fake.keys).toEqual([]);
  });
});

describe('fillField — the focus tap goes through the same guard', () => {
  /** The NEXT field under the keyboard the previous one raised: here the password field itself sits at y=1400. */
  function nextFieldFake() {
    const fake = loginFake();
    const [password, button] = fake.live().children;
    password.rect = { x: 99, y: 1400, width: 882, height: 132 }; // centre (540,1466), under the keyboard
    button.rect = { x: 99, y: 900, width: 300, height: 132 };
    fake.onKey = (key) => {
      if (key === 'back') password.rect.y = 1000; // re-layout: centre (540,1066)
    };
    return fake;
  }

  it('a field under the keyboard: back once, the focus tap lands on the re-resolved centre, the text is typed there, and the result says so', async () => {
    const fake = nextFieldFake();
    const result = await fillField(fake, 'id:login_password', 'abc', FAST);
    expect(fake.keys).toEqual(['back']);
    expect(fake.tapPoints).toEqual([{ x: 540, y: 1066 }]);
    expect(fake.typed).toEqual(['abc']);
    const sentence = 'the soft keyboard covered id:login_password; hidden before tapping';
    expect(result).toEqual({ note: sentence, keyboardHidden: sentence, maskedAppend: undefined, role: 'textfield', typed: 3, readBack: { kind: 'landed' } });
  });

  it('a field clear of the keyboard: exactly one query, no key, nothing reported', async () => {
    const fake = loginFake();
    const result = await fillField(fake, 'id:login_password', 'abc', FAST);
    expect(fake.attachedKeyboard.windowAnswers.queries).toBe(1);
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 540, y: 1166 }]);
    expect(result).toEqual({ note: undefined, keyboardHidden: undefined, maskedAppend: undefined, role: 'textfield', typed: 3, readBack: { kind: 'landed' } });
  });

  it('a keyboard that stays over the field: the fill throws the recovery error and neither taps nor types', async () => {
    const fake = nextFieldFake();
    fake.onKey = (_key, self) => {
      self.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    };
    await expect(fillField(fake, 'id:login_password', 'abc', FAST)).rejects.toThrow(
      /^Pressed back to hide the soft keyboard covering id:login_password, but back did not close it/,
    );
    expect(fake.taps).toEqual([]);
    expect(fake.typed).toEqual([]);
  });

  it('iOS (no oracle): a fill asks nothing and presses no key; the focus tap lands where the field resolved', async () => {
    const fake = nextFieldFake();
    fake.platform = 'ios';
    fake.keyboard = undefined;
    await fillField(fake, 'id:login_password', 'abc', FAST);
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 540, y: 1466 }]);
  });
});

describe('the two decisions that carry a rule — recheck (the budget, over the round\'s verdict) and dismissal (unknown → back, asking a reading) — row by row', () => {
  const FRAME = { x: 0, y: 1285, width: 1080, height: 935 };
  /** The round's verdict over a covered point, as a reading gives it for each word of the input method (ui-tree/keyboard-cover.ts#over). */
  const verdict = (witness: KeyboardWitness): Covering =>
    witness === 'hidden' ? { kind: 'denied', frame: FRAME } : { kind: 'covered', frame: FRAME, confirmed: witness === 'shown' };
  /** The window state each row names, as the oracle reports it: shown anywhere is `covering` (no point). */
  const window = { clear: { state: 'hidden' }, covering: { state: 'shown', frame: FRAME }, unknown: { state: 'unknown' } } as const;

  it.each([
    ['witness shown', 'shown', 500, 'back'],
    ['witness shown on the LAST round: still back, not a refusal', 'shown', KEYBOARD_DISAGREEMENT_BUDGET_MS, 'back'],
    ['witness hidden', 'hidden', 500, 'hold'],
    ['witness unknown: a witness that cannot be reached now has confirmed nothing', 'unknown', 500, 'hold'],
    ['witness hidden · one round short of the budget', 'hidden', KEYBOARD_DISAGREEMENT_BUDGET_MS - KEYBOARD_DISAGREEMENT_POLL_MS, 'hold'],
    ['witness hidden · the budget spent', 'hidden', KEYBOARD_DISAGREEMENT_BUDGET_MS, 'refuse'],
    ['witness unknown · the budget spent', 'unknown', KEYBOARD_DISAGREEMENT_BUDGET_MS, 'refuse'],
  ] as const)('recheck (the window still covers the point) — %s → %s', (_name, witness, waitedMs, expected) => {
    expect(recheck(verdict(witness), waitedMs)).toBe(expected);
  });

  it.each([
    ['window clear (hidden) · witness hidden: nothing to dismiss — back would navigate', ['clear', 'hidden'], 'nothing'],
    ['window clear (hidden) · witness unknown: nothing', ['clear', 'unknown'], 'nothing'],
    ['window clear (hidden) · witness shown: the `unlocated` row — nothing pressed, said (2026-10-08)', ['clear', 'shown'], 'unlocated'],
    ['window unknown: back — the witness is not asked', ['unknown'], 'back'],
    ['covering · witness shown', ['covering', 'shown'], 'back'],
    ['covering · witness unknown', ['covering', 'unknown'], 'back'],
    ['covering · witness hidden: the veto, nothing pressed', ['covering', 'hidden'], 'nothing'],
  ] as const)('dismissal — %s → %s', async (_name, args, expected) => {
    const fake = new FakeAdapter({ s: screen() }, 's');
    const oracle = fake.attachKeyboard(window[args[0]], args.length === 1 ? 'shown' : args[1]);
    expect(await dismissal(readKeyboard(fake))).toBe(expected);
    expect(oracle.witnessAnswers.queries).toBe(args.length === 1 ? 0 : 1);
    expect(oracle.panelsAnswers.queries).toBe(0); // no point: the region is never read
  });
});

describe('dismissKeyboard — the `dismissal` decision, witness-vetoed', () => {
  const FRAME = { x: 0, y: 1285, width: 1080, height: 935 };
  /** The policy the dismissals would be judged under — none is configured here, and the oracle path reads neither. */
  const FIRST = { ambiguous: 'first' as const };
  const withOracle = (window: Parameters<FakeAdapter['attachKeyboard']>[0], witness?: Parameters<FakeAdapter['attachKeyboard']>[1]) => {
    const fake = new FakeAdapter({ s: screen() }, 's');
    fake.attachKeyboard(window, witness);
    return fake;
  };

  it('an adapter WITHOUT the oracle reads ONE tree and, with no band in it, presses and taps nothing — never the blind `enter` (measured to submit, K5d) — whatever the platform label says', async () => {
    for (const platform of ['ios', 'android'] as const) {
      const fake = new FakeAdapter({ s: screen() }, 's');
      fake.platform = platform;
      const events = recorded(fake);
      expect(await dismissKeyboard(fake, FIRST)).toEqual({});
      expect(events).toEqual(['read']);
      expect(fake.keys).toEqual([]);
      expect(fake.taps).toEqual([]);
    }
  });

  it('window shown, witness confirms: back, the witness asked once and BEFORE the key', async () => {
    const fake = withOracle({ state: 'shown', frame: FRAME }, 'shown');
    const order: string[] = [];
    const ask = fake.attachedKeyboard.witness.bind(fake.attachedKeyboard);
    fake.attachedKeyboard.witness = async () => (order.push('witness?'), ask());
    fake.onKey = (key) => void order.push(`key:${key}`);
    await dismissKeyboard(fake, FIRST);
    expect(order).toEqual(['witness?', 'key:back']);
    expect(fake.attachedKeyboard.windowAnswers.queries).toBe(1);
  });

  it('window shown, witness DENIES (stale window state): nothing pressed, nothing waited for', async () => {
    const fake = withOracle({ state: 'shown', frame: FRAME }, 'hidden');
    await dismissKeyboard(fake, FIRST);
    expect(fake.keys).toEqual([]);
    expect(fake.attachedKeyboard.witnessAnswers.queries).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('window shown, witness cannot tell: back (the fallback)', async () => {
    const fake = withOracle({ state: 'shown', frame: FRAME }, 'unknown');
    await dismissKeyboard(fake, FIRST);
    expect(fake.keys).toEqual(['back']);
  });

  it('window unknown: the witness is not asked, and back is pressed', async () => {
    const fake = withOracle({ state: 'unknown' }, 'hidden');
    expect(await dismissKeyboard(fake, FIRST)).toEqual({});
    expect(fake.keys).toEqual(['back']);
    expect(fake.attachedKeyboard.witnessAnswers.queries).toBe(0);
  });

  it.each(['hidden', 'unknown'] as const)('window hidden, witness %s: nothing pressed, nothing said — the witness asked once (2026-10-08: it can only add a sentence here)', async (witness) => {
    const fake = withOracle({ state: 'hidden' }, witness);
    expect(await dismissKeyboard(fake, FIRST)).toEqual({});
    expect(fake.keys).toEqual([]);
    expect(fake.attachedKeyboard.witnessAnswers.queries).toBe(1);
  });

  it('window hidden, witness SHOWN (the `unlocated` row): no back — it could pop the screen — and a warning instead of silent success', async () => {
    const fake = withOracle({ state: 'hidden' }, 'shown');
    fake.backTo = 'previous'; // a back here would navigate: the hazard the row refuses
    const result = await dismissKeyboard(fake, FIRST);
    expect(fake.keys).toEqual([]);
    expect(fake.current).toBe('s');
    expect(result).toEqual({
      warning:
        'the input method reports a soft keyboard shown, but the window state gives it no area on screen (one still coming up? ' +
        'not measured), so where it lies is unknown — nothing was pressed (back would pop the screen if no keyboard ' +
        'is up); if one is, hide or dock it before the next step',
    });
  });
});

/**
 * The floating Gboard (device check 2026-10-08, emulator-5554, API 33 —
 * docs/bugs/2026-10-05-android-floating-gboard-keyboard.md): the window state
 * reads only the 132-px collapse strip as the band, the panel at
 * [359,1269][1040,1912] is a second rect of the IME window's touchable
 * region, and a tap on a field whose centre (540,1586) lay inside the panel
 * pressed Gboard's `d` key. The panel covers as the band does: the same
 * witness, the same one `back` (measured that day to hide the floating
 * keyboard and leave the form), the same look.
 */
describe('tapElement — a target under a FLOATING keyboard\'s panel, above its band (2026-10-08)', () => {
  const STRIP: Rect = { x: 0, y: 2088, width: 1080, height: 132 };
  const PANEL: Rect = { x: 359, y: 1269, width: 681, height: 643 };
  /** The touchable read of the device check, the input method saying shown in the same call. */
  const FLOATING_READ = { witness: 'shown' as const, region: [PANEL, STRIP] };

  function sepaFake() {
    const fake = new FakeAdapter(
      {
        form: node({
          role: 'container',
          rect: { x: 0, y: 0, width: 1080, height: 2220 },
          children: [
            node({ role: 'textfield', identifier: 'iban_input', rect: { x: 0, y: 930, width: 1080, height: 140 } }),
            node({ role: 'textfield', identifier: 'message_for_payee_input', rect: { x: 0, y: 1515, width: 1080, height: 142 } }),
          ],
        }),
      },
      'form',
    );
    fake.attachKeyboard({ state: 'shown', frame: STRIP }, 'shown');
    fake.attachedKeyboard.panelsAnswers.current = admitted(STRIP, FLOATING_READ);
    return fake;
  }

  it('a target inside the panel: the region read (the input method\'s word in it, A169), back once, one look, then the tap — not a key press', async () => {
    const fake = sepaFake();
    const events = recorded(fake);
    const result = await tapElement(fake, 'id:message_for_payee_input', FAST);
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'key:back', 'read', 'read', 'keyboard?', 'tap:540,1586']);
    expect(fake.keys).toEqual(['back']);
    expect(result.keyboardHidden).toBe('the soft keyboard covered id:message_for_payee_input; hidden before tapping');
  });

  it('a witness VETO on a point under the panel: the re-check reads the panel too — it waits, and backs once the input method confirms, never taps a key', async () => {
    const fake = sepaFake();
    // A panels answer that carries no input-method word, so the separate witness decides (A169: Android's carries one,
    // and an admitted panel's is always `shown`).
    const { panels, whole } = admitted(STRIP, FLOATING_READ);
    fake.attachedKeyboard.panelsAnswers.current = { panels, whole };
    fake.attachedKeyboard.witnessAnswers.queue = ['hidden', 'shown'];
    const events = recorded(fake);
    const result = await tapElement(fake, 'id:message_for_payee_input', FAST);
    expect(events).toEqual([
      'read', 'read', 'keyboard?', 'panels?', 'witness?', // vetoed
      'keyboard?', 'panels?', 'witness?', 'key:back', // still under the panel; the input method now confirms
      'read', 'read', 'keyboard?', 'tap:540,1586',
    ]);
    expect(fake.keys).toEqual(['back']);
    expect(result.keyboardHidden).toBe(
      'the soft keyboard covered id:message_for_payee_input; hidden before tapping (after waiting 500ms for the input method to confirm it)',
    );
  });

  it('a target clear of the panel and the band: two queries (the band is up, so its region is read), no witness, no key', async () => {
    const fake = sepaFake();
    const events = recorded(fake);
    await tapElement(fake, 'id:iban_input', FAST);
    expect(events).toEqual(['read', 'read', 'keyboard?', 'panels?', 'tap:540,1000']);
    expect(fake.keys).toEqual([]);
  });

  it('the input method not saying shown in the region\'s own call: no panel — the band alone (fail open)', async () => {
    const fake = sepaFake();
    fake.attachedKeyboard.panelsAnswers.current = admitted(STRIP, { ...FLOATING_READ, witness: 'unknown' });
    await tapElement(fake, 'id:message_for_payee_input', FAST);
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 540, y: 1586 }]);
  });

  it('a panel that back does not close: the refusal quotes the PANEL\'s frame, nothing tapped', async () => {
    const fake = sepaFake();
    fake.onKey = (key, self) => {
      if (key === 'back') self.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: STRIP };
    };
    const err = await tapElement(fake, 'id:message_for_payee_input', FAST).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AfterKeyboardDismissal);
    expect((err as Error).message).toContain('the keyboard frame [359,1269][1040,1912] still contains the tap point (540,1586)');
    expect(fake.tapPoints).toEqual([]);
  });
});
