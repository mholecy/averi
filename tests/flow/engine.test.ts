import { typingExecError } from '../helpers/exec-error.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { everyNode, PersistentReadError, type AppHolder, type UiNode } from '../../src/adapters/types.js';
import { parseConfig, type AveriConfig, type Step } from '../../src/flow/config.js';
import { FlowEngine, FlowError, runRequestOf, stepSummary, waitTimeoutError, waitTimeoutHint, type EngineOptions, type RunRequest, type TraceEntry } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { el, FakeAdapter, hidesKeyboardOn, idbFloatingLabelFake, iosLoginFake, lateTyping, node, resetLayout, screen } from '../helpers/fake.js';
import { DEFAULT_FOCUS_DELAY_MS } from '../../src/interact/fill.js';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { markIdbDialect, parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseDump } from '../helpers/android-dumps.js';
import { ACTIVE_WINDOW_HINT, missCarried, missNote } from '../../src/ui-tree/miss.js';
import { boundReads } from '../helpers/terminal-read.js';
import { WDA_TYPEABLE } from '../../src/adapters/ios-typing.js';
import { RegexTimeoutError } from '../../src/util/user-regex.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';

// The one sleep owner (util/sleep.ts) is recorded, not waited on
// (tests/helpers/sleep-recorder.ts): every poll cadence and the fill's 350 ms
// focus delay collapse to one macrotask yield, so EngineOptions needs no
// test-only timing knob. Every test runs on virtual time
// (tests/helpers/virtual-time.ts), and the recorder moves it by each sleep: a
// deadline plays out in virtual time, the same rounds on any machine, and a
// timeout costs no wall clock (T1). A fake that must outlast a budget moves
// the clock itself (vi.advanceTimersByTime).
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
beforeEach(() => {
  useVirtualTime();
});
afterEach(() => {
  vi.useRealTimers();
});

const CONFIG = parseConfig(`
app:
  android: { package: md.bank.app }
credentials:
  username: \${TEST_USER}
  password: \${TEST_PASSWORD}
  pin: \${TEST_PIN}
states:
  logged_in:
    detect:
      any:
        - element: { id: dashboard_root }
        - element: { text: "Accounts" }
    reach: [login]
flows:
  login:
    steps:
      - launch: { clearState: false }
      - branch:
          - when: { element: { id: pin_keyboard } }
            do:
              - type_pin: { value: $pin, keypad: { id_pattern: "pin_key_{digit}" } }
          - when: { element: { id: username_field } }
            do:
              - tap:  { id: username_field }
              - type: { value: $username }
              - tap:  { id: password_field }
              - type: { value: $password }
              - tap:  { text: "Log in" }
              - wait: { element: { id: pin_setup_screen }, timeout: 1s }
              - type_pin: { value: $pin, keypad: { id_pattern: "setup_key_{digit}" }, twice: true }
      - optional:
          - tap: { id: promo_close }
      - wait: { state: logged_in, timeout: 2s }
  goto_transfers:
    requires: logged_in
    steps:
      - tap: { id: tab_payments }
`);

/** The environment every engine here resolves `${VAR}` from — a value, not process.env. */
const TEST_ENV = { TEST_USER: 'alice@bank.md', TEST_PASSWORD: 'hunter2secret', TEST_PIN: '1234' };
/** TEST_ENV without the named variables — for the "variable is not set" cases. */
const envWithout = (...names: string[]) =>
  Object.fromEntries(Object.entries(TEST_ENV).filter(([k]) => !names.includes(k)));
const FAST = {
  pollMs: 5, tapTimeoutMs: 200, waitTimeoutMs: 300, ensureTimeoutMs: 300, optionalTimeoutMs: 50, assertTimeoutMs: 100, pinKeyDelayMs: 1, env: TEST_ENV,
  // A fresh session at every use — a spread or a direct pass — so no test
  // inherits another's wipe count (EngineOptions.session is required).
  get session() {
    return new EngineSession();
  },
};

function buildScreens() {
  resetLayout();
  const pinKeys = ['1', '2', '3', '4', '7'].map((d) =>
    el({ role: 'button', identifier: `pin_key_${d}`, label: d }));
  const setupKeys = ['1', '2', '3', '4', '7'].map((d) =>
    el({ role: 'button', identifier: `setup_key_${d}`, label: d }));
  return {
    pin_login: screen(el({ identifier: 'pin_keyboard', role: 'container' }), ...pinKeys),
    fresh_login: screen(
      el({ role: 'textfield', identifier: 'username_field' }),
      el({ role: 'textfield', identifier: 'password_field' }),
      el({ role: 'button', identifier: 'login_submit', label: 'Log in' }),
    ),
    pin_setup: screen(el({ identifier: 'pin_setup_screen' }), ...setupKeys),
    promo: screen(
      el({ role: 'button', identifier: 'promo_close' }),
      el({ identifier: 'promo_banner' }),
    ),
    dashboard: screen(
      el({ identifier: 'dashboard_root' }),
      el({ role: 'text', label: 'Accounts' }),
      el({ role: 'button', identifier: 'tab_payments' }),
      el({ role: 'button', identifier: 'transfer_form' }),
    ),
  };
}

describe('run({ state }) — ensuring a state', () => {
  it('is a no-op when the state is already active', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const trace = await FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in' });
    expect(fake.taps).toEqual([]);
    expect(trace).toEqual([{ action: 'state logged_in', detail: 'already active' }]);
  });

  it('returning user: PIN branch taps the keypad and reaches the dashboard', async () => {
    let entered = '';
    const fake = new FakeAdapter(buildScreens(), 'pin_login', (id, self) => {
      const digit = id.match(/^pin_key_(\d)$/)?.[1];
      if (digit) {
        entered += digit;
        if (entered === '1234') self.current = 'dashboard';
      }
    });
    const trace = await FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in' });
    expect(fake.taps).toEqual(['pin_key_1', 'pin_key_2', 'pin_key_3', 'pin_key_4']);
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after login' });
  });

  it('fresh install: full login branch with PIN set + confirm', async () => {
    let setupTaps = 0;
    const fake = new FakeAdapter(buildScreens(), 'fresh_login', (id, self) => {
      if (id === 'login_submit') self.current = 'pin_setup';
      if (id.startsWith('setup_key_')) {
        setupTaps++;
        if (setupTaps === 8) self.current = 'dashboard'; // 4 digits × 2 rounds
      }
    });
    await FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in' });
    expect(fake.typed).toEqual(['alice@bank.md', 'hunter2secret']);
    expect(setupTaps).toBe(8);
  });

  it('type_pin keypad matches digits by visible text when there are no ids', async () => {
    // Real-world case (Finshape skeleton): Compose keypad digits are text
    // nodes with no resource-id — only the label distinguishes them.
    resetLayout();
    const textKeys = ['1', '2', '3', '4'].map((d) =>
      el({ role: 'text', identifier: `key_${d}`, label: d }));
    const screens = {
      ...buildScreens(),
      text_keypad: screen(el({ identifier: 'text_keypad_screen' }), ...textKeys),
    };
    const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
credentials:
  pin: \${TEST_PIN}
states:
  done:
    detect: { element: { id: dashboard_root } }
flows:
  enter_pin:
    steps:
      - type_pin: { value: $pin, keypad: { text_pattern: "{digit}" } }
      - wait: { state: done, timeout: 1s }
`);
    let entered = '';
    const fake = new FakeAdapter(screens, 'text_keypad', (id, self) => {
      const digit = id.match(/^key_(\d)$/)?.[1];
      if (digit) {
        entered += digit;
        if (entered === '1234') self.current = 'dashboard';
      }
    });
    await FlowEngine.run(cfg, fake, FAST, { flow: 'enter_pin' });
    expect(fake.taps).toEqual(['key_1', 'key_2', 'key_3', 'key_4']);
  });

  it('type_pin without keypad types digit-by-digit and strips formatting', async () => {
    // Real-world case (Finshape skeleton iOS): 9-box OTP inputs auto-advance
    // focus per digit and drop bulk-typed text; the credential is formatted
    // "111-111-111" but only digits are keystrokes.
    resetLayout();
    const screens = {
      ...buildScreens(),
      otp: screen(el({ identifier: 'otp_screen' })),
    };
    const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
credentials:
  sms: \${TEST_SMS}
states:
  done:
    detect: { element: { id: dashboard_root } }
flows:
  enter_otp:
    steps:
      - type_pin: { value: $sms }
      - wait: { state: done, timeout: 1s }
`);
    const fake = new FakeAdapter(screens, 'otp');
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      await origType(text);
      if (fake.typed.length === 9) fake.current = 'dashboard';
    };
    const trace = await FlowEngine.run(cfg, fake, { ...FAST, env: { ...TEST_ENV, TEST_SMS: '111-111-111' } }, { flow: 'enter_otp' });
    expect(fake.typed).toEqual(['1', '1', '1', '1', '1', '1', '1', '1', '1']);
    expect(trace).toContainEqual({ action: 'type_pin', detail: '9 digits' });
  });

  // D43a (ADR 0037): type_pin needs no assertTypeable — `\D` is ASCII-only in JS, so it strips every character but ASCII 0–9,
  // so a non-ASCII digit (Arabic-Indic ٣, U+0663) is dropped as formatting, never sent to typeText; a value of only
  // such digits has no digits at all and is refused before the first key.
  it('type_pin types only ASCII digits: a non-ASCII digit is stripped, a value of only those is refused', async () => {
    const cfg = (value: string) => parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - type_pin: { value: "${value}" }
`);
    resetLayout();
    const fake = new FakeAdapter({ otp: screen(el({ identifier: 'otp_screen' })) }, 'otp');
    const trace = await FlowEngine.run(cfg('12٣4'), fake, FAST, { flow: 'f' });
    expect(fake.typed).toEqual(['1', '2', '4']);
    expect(trace).toContainEqual({ action: 'type_pin', detail: '3 digits' });

    const none = new FakeAdapter({ otp: screen(el({ identifier: 'otp_screen' })) }, 'otp');
    await expect(FlowEngine.run(cfg('٣٣'), none, FAST, { flow: 'f' })).rejects.toThrow('has no digits');
    expect(none.typed).toEqual([]);
  });

  // Were the digits stripped and whatever was left typed, a value with none
  // would type nothing, trace "0 digits" and pass, and the PIN be rejected a
  // screen later. Refused on either path (keypad taps or keystrokes) as a
  // config error — the step's ✗ line, no "0 digits" success line — quoting
  // what the author wrote, never the value. (Nothing typed is not asserted:
  // zero digits would type nothing without the refusal too.)
  describe('type_pin refuses a value with no digits before the first key', () => {
    const pinCfg = (value: string, keypad = false) =>
      parseConfig(`
app:
  android: { package: md.bank.app }
credentials:
  pin: \${TEST_PIN}
flows:
  f:
    steps:
      - type_pin: { value: ${value}${keypad ? ', keypad: { id_pattern: "pin_key_{digit}" }' : ''} }
`);

    it.each([
      ['a literal ""', '""', {}, 'type_pin "" has no digits'],
      ['a literal with no digit in it', '"abc"', {}, 'type_pin "abc" has no digits'],
      ['a credential holding only formatting', '$pin', { TEST_PIN: '---' }, 'type_pin "$pin" has no digits'],
    ])('%s', async (_name, value, env, headline) => {
      for (const keypad of [false, true]) {
        resetLayout();
        const fake = new FakeAdapter(buildScreens(), 'pin_login');
        const error = await FlowEngine.run(pinCfg(value, keypad), fake, { ...FAST, env: { ...TEST_ENV, ...env } }, { flow: 'f' }).catch(
          (e: unknown) => e,
        );
        expect((error as Error).message).toContain(headline);
        const trace = (error as FlowError).trace;
        expect(trace.find((t) => t.action === '✗ type_pin')?.detail).toContain(`failed — ${headline}`);
        expect(trace.some((t) => t.action === 'type_pin')).toBe(false);
      }
    });

    it('an EMPTY credential is the credential rule\'s refusal, not this one', async () => {
      const fake = new FakeAdapter(buildScreens(), 'pin_login');
      await expect(FlowEngine.run(pinCfg('$pin'), fake, { ...FAST, env: { TEST_PIN: '' } }, { flow: 'f' })).rejects.toThrow(
        'Environment variable TEST_PIN is set but empty (needed for credential "pin")',
      );
    });
  });

  it('rejects a keypad with both id_pattern and text_pattern', () => {
    expect(() =>
      parseConfig(`
app:
  android: { package: md.bank.app }
flows:
  bad:
    steps:
      - type_pin: { value: "1234", keypad: { id_pattern: "a{digit}", text_pattern: "{digit}" } }
`),
    ).toThrow(/exactly one of: id_pattern, text_pattern/);
  });

  it('dismisses the optional interstitial when present', async () => {
    let entered = '';
    const fake = new FakeAdapter(buildScreens(), 'pin_login', (id, self) => {
      const digit = id.match(/^pin_key_(\d)$/)?.[1];
      if (digit) {
        entered += digit;
        if (entered === '1234') self.current = 'promo';
      }
      if (id === 'promo_close') self.current = 'dashboard';
    });
    await FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in' });
    expect(fake.taps).toContain('promo_close');
  });

  // Regression: on a real Android device one uiautomator dump runs 1-3s —
  // longer than the whole optional budget. The instant FakeAdapter above can
  // never catch that, so this one makes each tree read outlast
  // optionalTimeoutMs: the presence check must still succeed (resolvePresent's
  // pollTree completes at least one read before checking its deadline) and the tap
  // must then run on the full tap timeout, not the optional budget.
  it('optional tap lands even when one tree read outlasts the optional budget', async () => {
    const fake = new FakeAdapter(buildScreens(), 'promo', (id, self) => {
      if (id === 'promo_close') self.current = 'dashboard';
    });
    const slowRead = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      vi.advanceTimersByTime(FAST.optionalTimeoutMs + 20); // a read that outlasts the optional budget
      return slowRead();
    };
    const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
flows:
  dismiss:
    steps:
      - optional:
          - tap: { id: promo_close }
`);
    await FlowEngine.run(cfg, fake, FAST, { flow: 'dismiss' });
    expect(fake.taps).toEqual(['promo_close']);
  });

  it('optional tap on an absent element skips after a single slow tree read', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    let reads = 0;
    const slowRead = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      reads++;
      vi.advanceTimersByTime(FAST.optionalTimeoutMs + 20); // a read that outlasts the optional budget
      return slowRead();
    };
    const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
flows:
  dismiss:
    steps:
      - optional:
          - tap: { id: promo_close }
`);
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'dismiss' });
    expect(fake.taps).toEqual([]);
    expect(reads).toBe(1);
    expect(trace.some((t) => t.action === 'optional' && t.detail?.includes('skipped'))).toBe(true);
  });

  // A platform override's tap (`{android: {tap}}`, the shape SETUP.md recommends) is the same optional tap once
  // unwrapped for this platform (engine.ts#FlowEngine.platformVariant): probed within optionalTimeoutMs, one slow read
  // and not the tap budget's three, and skipped naming its selector. An override with no variant for this platform is
  // still the override's own `skip`, and reads nothing.
  /** A flow `dismiss` of one `optional:` holding `step`. */
  const dismissFlow = (step: string) => parseConfig(`
app:
  android: { package: md.bank.app }
flows:
  dismiss:
    steps:
      - optional:
          - ${step}
`);
  describe('an optional platform override tap', () => {
    const slowReads = (fake: FakeAdapter) => {
      const counter = { reads: 0 };
      const slowRead = fake.uiTree.bind(fake);
      fake.uiTree = async () => {
        counter.reads++;
        vi.advanceTimersByTime(FAST.optionalTimeoutMs + 20); // a read that outlasts the optional budget
        return slowRead();
      };
      return counter;
    };

    it('absent: skipped after a single slow tree read, its skip line naming the selector', async () => {
      const fake = new FakeAdapter(buildScreens(), 'dashboard');
      const counter = slowReads(fake);
      const trace = await FlowEngine.run(dismissFlow('android: { tap: { id: promo_close } }'), fake, FAST, { flow: 'dismiss' });
      expect(fake.taps).toEqual([]);
      expect(counter.reads).toBe(1);
      expect(trace.filter((t) => t.action === 'optional')).toEqual([{ action: 'optional', detail: 'skipped id:"promo_close" (not present)' }]);
    });

    it('present: tapped', async () => {
      const fake = new FakeAdapter(buildScreens(), 'promo', (id, self) => {
        if (id === 'promo_close') self.current = 'dashboard';
      });
      await FlowEngine.run(dismissFlow('android: { tap: { id: promo_close } }'), fake, FAST, { flow: 'dismiss' });
      expect(fake.taps).toEqual(['promo_close']);
    });

    it('no variant for this platform: still the override\'s skip, no read, no optional line', async () => {
      const fake = new FakeAdapter(buildScreens(), 'promo');
      const counter = slowReads(fake);
      const trace = await FlowEngine.run(dismissFlow('ios: { tap: { id: promo_close } }'), fake, FAST, { flow: 'dismiss' });
      expect(fake.taps).toEqual([]);
      expect(counter.reads).toBe(0);
      expect(trace.slice(1, -1)).toEqual([{ action: 'skip', detail: 'no android variant for platform-specific step' }]);
    });
  });

  // The presence window is the `optional:`'s own step's alone (engine.ts#FlowEngine.runOptionalSteps): a step nested
  // in it — here in a `branch:`'s `do:` — waits its own budget, the tap budget, never optionalTimeoutMs. Virtual time
  // (instant reads) measures the wait; the absent target is skipped "(not present)" either way.
  it.each([
    ['a tap', 'tap: { id: promo_close }'],
    ['a fill', 'fill: { id: promo_close, value: "1" }'],
  ])('%s nested in a branch: inside optional: waits the tap budget, not the presence window', async (_name, inner) => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const started = Date.now();
    const trace = await FlowEngine.run(
      dismissFlow(`branch: [ { when: { element: { id: dashboard_root } }, do: [ { ${inner} } ] } ]`),
      fake,
      FAST,
      { flow: 'dismiss' },
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(FAST.tapTimeoutMs);
    expect(fake.taps).toEqual([]);
    expect(trace.filter((t) => t.action === 'optional')).toEqual([{ action: 'optional', detail: 'skipped step (not present)' }]);
  });

  // A read no wait cures (PersistentReadError, D21) is terminal inside `optional:` too. On an optional tap, whose
  // presence probe (engine.ts#FlowEngine.probedTap) runs inside runStep like any step, its ✗ line is the tap's, as a
  // nested step's would be — not the enclosing `✗ optional`. The override row pins the same line for a platform
  // override's tap, which is probed the same way through its variant (engine.ts#FlowEngine.platformVariant).
  it.each([
    ['an optional tap', 'tap: { id: promo_close }'],
    ['an optional platform override tap', 'android: { tap: { id: promo_close } }'],
  ])('a wedged read on %s: ONE ✗ line on the tap, no skip line', async (_name, step) => {
    const fake = new FakeAdapter(buildScreens(), 'promo');
    fake.uiTree = boundReads(1, async () => {
      throw new PersistentReadError('wedged until a reboot');
    });
    const error = (await FlowEngine.run(dismissFlow(step), fake, FAST, { flow: 'dismiss' }).catch((e: unknown) => e)) as FlowError;
    expect(error).toBeInstanceOf(FlowError);
    expect(error.trace.filter((t) => t.action.startsWith('✗') || t.action === 'optional')).toEqual([
      { action: '✗ tap id:"promo_close"', detail: 'failed — wedged until a reboot' },
    ]);
  });

  // A network-gated interstitial can take far longer than optionalTimeoutMs
  // to exist at all. `timeout:` on the tap widens the presence window; without
  // it the same late element is (correctly, per the default budget) skipped.
  it('optional tap timeout: widens the presence window for a late interstitial', async () => {
    const lateFake = () => {
      const fake = new FakeAdapter(buildScreens(), 'promo', (id, self) => {
        if (id === 'promo_close') self.current = 'dashboard';
      });
      // Anchor the appear-deadline to the FIRST read, not construction, and
      // keep it 10x the default budget: the "defaulted" half below relies on
      // the presence poll's deadline (~50ms) firing before the element exists,
      // so the margin must absorb CI event-loop stalls between setup and poll.
      let appearAt: number | undefined;
      const realRead = fake.uiTree.bind(fake);
      fake.uiTree = async () => {
        appearAt ??= Date.now() + FAST.optionalTimeoutMs * 10;
        return Date.now() < appearAt ? screen() : realRead();
      };
      return fake;
    };
    const flow = (tap: string) => parseConfig(`
app:
  android: { package: md.bank.app }
flows:
  dismiss:
    steps:
      - optional:
          - tap: ${tap}
`);

    const overridden = lateFake();
    await FlowEngine.run(flow('{ id: promo_close, timeout: 2s }'), overridden, FAST, { flow: 'dismiss' });
    expect(overridden.taps).toEqual(['promo_close']);

    const defaulted = lateFake();
    const trace = await FlowEngine.run(flow('{ id: promo_close }'), defaulted, FAST, { flow: 'dismiss' });
    expect(defaulted.taps).toEqual([]);
    expect(trace.some((t) => t.action === 'optional' && t.detail?.includes('skipped'))).toBe(true);
  });

  it('tap timeout: overrides the default tap budget for a slow-rendering element', async () => {
    const fake = new FakeAdapter(buildScreens(), 'promo');
    const appearAt = Date.now() + FAST.tapTimeoutMs + 100;
    const realRead = fake.uiTree.bind(fake);
    fake.uiTree = async () => (Date.now() < appearAt ? screen() : realRead());
    const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
flows:
  slow:
    steps:
      - tap: { id: promo_close, timeout: 2s }
`);
    await FlowEngine.run(cfg, fake, FAST, { flow: 'slow' });
    expect(fake.taps).toEqual(['promo_close']);
  });
});

describe('reach: is an escalation ladder, not a script', () => {
  // The 2026-08-26 finding: a cheap, idempotent prelude cannot protect a
  // destructive flow behind it if every rung runs unconditionally.
  const cfgYaml = `
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompt, login]
flows:
  dismiss_prompt:
    steps:
      - tap: { id: not_now }
  login:
    steps:
      - launch: { clearState: true }
`;
  const cfg = parseConfig(cfgYaml);

  const screens = () => {
    resetLayout();
    return {
      biometrics_prompt: screen(el({ role: 'button', identifier: 'not_now' })),
      dashboard: screen(el({ identifier: 'dashboard_root' })),
    };
  };

  it('stops at the first reach flow that satisfies detect — the destructive one never runs', async () => {
    const fake = new FakeAdapter(screens(), 'biometrics_prompt', (id, self) => {
      if (id === 'not_now') self.current = 'dashboard';
    });
    const trace = await FlowEngine.run(cfg, fake, FAST, { state: 'logged_in' });
    expect(fake.taps).toEqual(['not_now']);
    expect(fake.launches).toEqual([]); // no clearState → no burned device registration
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after dismiss_prompt' });
  });

  it('escalates to the next flow when the cheap one did not get there', async () => {
    const fake = new FakeAdapter(screens(), 'biometrics_prompt'); // tapping changes nothing
    await expect(FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' })).rejects.toThrow(/Timed out/);
    // Twice: once as rung 1, once in the recovery pass after the final wait
    // timed out (see 'the ladder gets one recovery pass' below).
    expect(fake.taps).toEqual(['not_now', 'not_now']);
    expect(fake.launches).toEqual([
      { appId: 'md.bank.app', clearState: true, activity: undefined, intent: undefined },
    ]);
  });

  it('WARNS before running a destructive rung, not after the wipe', async () => {
    // The 2026-08-27 finding: an inactivity timeout made the ladder escalate
    // CORRECTLY into a wipe that destroyed a still-valid device registration.
    // The engine cannot tell "log in from scratch" from "re-authenticate an
    // already-registered device" — only the config can — so the fix is to
    // announce the cost while a human watching the run can still interrupt.
    const fake = new FakeAdapter(screens(), 'biometrics_prompt');
    const error = await FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    const trace = (error as FlowError).trace;
    const warned = trace.findIndex((t) => t.detail?.includes('this rung is DESTRUCTIVE') === true);
    const wiped = trace.findIndex((t) => t.detail?.includes('app state wiped') === true);
    expect(warned).toBeGreaterThanOrEqual(0);
    expect(wiped).toBeGreaterThanOrEqual(0);
    expect(warned).toBeLessThan(wiped); // pre-flight, not post-hoc
    // ...and it names the cure, which lives in the config, not the engine.
    expect(trace[warned].detail).toMatch(/non-destructive rung declared BEFORE this one/);
  });

  it('stays SILENT about destructiveness on a rung that does not wipe', async () => {
    // The negative half: warning on every rung would train the reader to skip it.
    const fake = new FakeAdapter(screens(), 'biometrics_prompt', (id, self) => {
      if (id === 'not_now') self.current = 'dashboard';
    });
    const trace = await FlowEngine.run(cfg, fake, FAST, { state: 'logged_in' });
    expect(trace.some((t) => t.detail?.includes('DESTRUCTIVE') === true)).toBe(false);
  });

  describe('a rung whose `requires` leads to a wipe is not itself the wipe', () => {
    // Measured 2026-10-05: a one-tap navigation flow requiring a logged-in
    // state printed "this rung is DESTRUCTIVE" on every call, because the
    // recovery-pass predicate follows `requires` and the login at the end of
    // that ladder wipes. The next trace line was "already active" — nothing
    // could have wiped. A warning that fires on every harmless navigation is
    // not read on the call that does wipe, so the pre-flight line must speak
    // only for the rung's OWN steps; the nested ladder warns for its own.
    const yaml2 = `
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompt, login]
  transfers:
    detect: { element: { id: transfer_form } }
    reach: [goto_transfers]
flows:
  dismiss_prompt:
    steps:
      - tap: { id: not_now }
  login:
    steps:
      - launch: { clearState: true }
  goto_transfers:
    requires: logged_in
    steps:
      - tap: { id: tab_payments }
`;
    const cfg2 = parseConfig(yaml2);
    const destructiveWarnings = (trace: TraceEntry[]) =>
      trace.filter((t) => t.detail?.includes('this rung is DESTRUCTIVE') === true);
    const screens2 = () => {
      resetLayout();
      return {
        biometrics_prompt: screen(el({ role: 'button', identifier: 'not_now' })),
        dashboard: screen(el({ role: 'button', identifier: 'tab_payments' }), el({ identifier: 'dashboard_root' })),
        transfers: screen(el({ identifier: 'transfer_form' })),
      };
    };

    it('stays SILENT when the required state is already active — nothing wipes, nothing launches', async () => {
      const fake = new FakeAdapter(screens2(), 'dashboard', (id, self) => {
        if (id === 'tab_payments') self.current = 'transfers';
      });
      const trace = await FlowEngine.run(cfg2, fake, FAST, { state: 'transfers' });
      expect(fake.launches).toEqual([]);
      expect(trace.some((t) => t.detail?.includes('DESTRUCTIVE') === true)).toBe(false);
      expect(trace).toContainEqual({ action: 'state logged_in', detail: 'already active' });
    });

    it('warns ONCE, naming the rung that wipes, when `requires` does escalate into the login', async () => {
      // The device is logged out: `goto_transfers` → `requires: logged_in` →
      // nested ladder → `login`. The warning belongs to `login`, right before
      // its launch — not to `goto_transfers`, whose own steps are one tap.
      const fake = new FakeAdapter(screens2(), 'biometrics_prompt'); // tapping changes nothing
      const error = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'transfers' }).catch((e: unknown) => e);
      const trace = (error as FlowError).trace;
      const warnings = destructiveWarnings(trace);
      expect(warnings.map((t) => t.action)).toEqual(['⚠ reach login']);
      const warned = trace.indexOf(warnings[0]);
      const wiped = trace.findIndex((t) => t.detail?.includes('app state wiped') === true);
      expect(wiped).toBeGreaterThanOrEqual(0);
      expect(warned).toBeLessThan(wiped); // still pre-flight
    });

    describe('entered through run_flow, two levels deep — the measured shape', () => {
      // The incident was `run_flow goto_swift_payment_form`: the called flow
      // requires a state whose rung (`goto_payment_type_chooser`, here
      // `goto_transfers`) requires logged_in. The called flow is not a rung,
      // so the false warning was on the INNER rung, one level down.
      const cfg3 = parseConfig(`${yaml2}  goto_swift:
    requires: transfers
    steps:
      - tap: { id: swift }
`);
      const screens3 = () => {
        const s = screens2();
        return { ...s, transfers: screen(el({ identifier: 'transfer_form' }), el({ role: 'button', identifier: 'swift' })) };
      };

      it('stays SILENT when logged_in is already active', async () => {
        const fake = new FakeAdapter(screens3(), 'dashboard', (id, self) => {
          if (id === 'tab_payments') self.current = 'transfers';
        });
        const trace = await FlowEngine.run(cfg3, fake, FAST, { flow: 'goto_swift' });
        expect(fake.launches).toEqual([]);
        expect(trace.some((t) => t.detail?.includes('DESTRUCTIVE') === true)).toBe(false);
        expect(trace).toContainEqual({ action: 'state logged_in', detail: 'already active' });
      });

      it('warns only on the login when logged out', async () => {
        const fake = new FakeAdapter(screens3(), 'biometrics_prompt'); // tapping changes nothing
        const error = await FlowEngine.run(cfg3, fake, { ...FAST, reachRecheckMs: 20 }, { flow: 'goto_swift' }).catch((e: unknown) => e);
        const trace = (error as FlowError).trace;
        expect(destructiveWarnings(trace).map((t) => t.action)).toEqual(['⚠ reach login']);
      });
    });
  });

  it('escalates when the cheap flow THROWS, and says so in the trace', async () => {
    // The everyday shape: the prelude taps an interstitial that is not there,
    // so its `tap:` times out. Aborting the ladder here would mean the prelude
    // only works on the runs that did not need it.
    const noPrompt = { ...screens(), biometrics_prompt: screen(el({ role: 'text', identifier: 'something_else' })) };
    const fake = new FakeAdapter(noPrompt, 'biometrics_prompt');
    await expect(FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' })).rejects.toThrow(/Timed out/);
    // it did not stop at the failed rung — login ran
    expect(fake.launches).toEqual([
      { appId: 'md.bank.app', clearState: true, activity: undefined, intent: undefined },
    ]);
  });

  it('does not swallow the failed rung — the trace names it and the escalation', async () => {
    const noPrompt = { ...screens(), biometrics_prompt: screen(el({ role: 'text', identifier: 'something_else' })) };
    const fake = new FakeAdapter(noPrompt, 'biometrics_prompt');
    const error = await FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    const entry = (error as FlowError).trace.find((t) => t.action.startsWith('\u26a0 reach'));
    expect(entry?.action).toBe('\u26a0 reach dismiss_prompt');
    expect(entry?.detail).toMatch(/failed, escalating to login — /);
  });

  // A19: were a duration not one schema, `timeout: 5 sec` would load clean and parseDuration throw a plain Error when
  // the rung ran — not terminal (engine.ts#isTerminal), so the ladder would escalate past the typo into the clearState
  // login. The config never loads, so the ladder never meets it; the empty taps and launches are a sanity check.
  it('a bad duration never reaches the ladder: the config is refused at load', async () => {
    const fake = new FakeAdapter(screens(), 'biometrics_prompt');
    const typo = cfgYaml.replace('- tap: { id: not_now }', '- tap: { id: not_now, timeout: 5 sec }');
    await expect(async () => FlowEngine.run(parseConfig(typo), fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' })).rejects.toThrow(
      /flows\.dismiss_prompt\.steps\.0\.tap\.timeout: Invalid duration "5 sec" — use e\.g\. 500ms, 15s, 2m/,
    );
    expect(fake.taps).toEqual([]);
    expect(fake.launches).toEqual([]);
  });

  it('a rung that threw AFTER reaching the state does not escalate', async () => {
    // The trap the escalation could re-open: the prelude gets home and then
    // dies on a later step. Escalating there runs the destructive flow on a
    // session that is already fine — the original finding, one level deeper.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompt, login]
flows:
  dismiss_prompt:
    steps:
      - tap: { id: not_now }
      - tap: { id: never_there }
  login:
    steps:
      - launch: { clearState: true }
`);
    const fake = new FakeAdapter(screens(), 'biometrics_prompt', (id, self) => {
      if (id === 'not_now') self.current = 'dashboard';
    });
    const trace = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' });
    expect(fake.launches).toEqual([]);
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after dismiss_prompt' });
  });

  it('a CONFIG mistake in a rung aborts the ladder — it must not buy a wipe', async () => {
    // Escalation is for "the cheap flow did not fit the screen". An undeclared
    // credential is not that: the destructive flow cannot fix it and usually
    // hits it too, so escalating would wipe app state to re-run a step that
    // could never have worked. Measured before this rule: it did exactly that.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [prelude, login]
flows:
  prelude:
    steps:
      - type: { value: $nonexistent }
  login:
    steps:
      - launch: { clearState: true }
`);
    const fake = new FakeAdapter(screens(), 'biometrics_prompt');
    await expect(FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' })).rejects.toThrow(/Unknown credential "\$nonexistent"/);
    expect(fake.launches).toEqual([]);
  });

  it('an unset environment variable aborts the ladder for the same reason', async () => {
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
credentials:
  token: "\${AVERI_TEST_MISSING_VAR}"
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [prelude, login]
flows:
  prelude:
    steps:
      - type: { value: $token }
  login:
    steps:
      - launch: { clearState: true }
`);
    const fake = new FakeAdapter(screens(), 'biometrics_prompt');
    await expect(FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' })).rejects.toThrow(/AVERI_TEST_MISSING_VAR is not set/);
    expect(fake.launches).toEqual([]);
  });

  it('gives the between-flows detect a grace window instead of one probe', async () => {
    // The screen lands two polls after the flow returns: a single probe would
    // miss it and escalate straight into the destructive flow.
    const fake = new FakeAdapter(screens(), 'biometrics_prompt', (id, self) => {
      if (id !== 'not_now') return;
      let probes = 0;
      const orig = self.uiTree.bind(self);
      self.uiTree = async () => {
        if (++probes > 2) self.current = 'dashboard';
        return orig();
      };
    });
    const trace = await FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 200 }, { state: 'logged_in' });
    expect(fake.launches).toEqual([]);
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after dismiss_prompt' });
  });
});

/** Screens where the interstitial exists only AFTER the destructive rung ran. */
const lateInterstitial = () => {
  resetLayout();
  const screens = {
    logged_out: screen(el({ role: 'button', identifier: 'login_button' })),
    interstitial: screen(el({ role: 'button', identifier: 'not_now' })),
    dashboard: screen(el({ identifier: 'dashboard_root' })),
  };
  const fake = new FakeAdapter(screens, 'logged_out', (id, self) => {
    if (id === 'not_now') self.current = 'dashboard';
  });
  const launch = fake.launch.bind(fake);
  fake.launch = async (appId, opts) => {
    const launched = await launch(appId, opts);
    fake.current = 'interstitial';
    return launched;
  };
  return fake;
};

describe('the ladder gets one recovery pass, over the repeatable rungs only', () => {

  // A195 (ADR 0048): a recovery re-run whose `match` stops at util/user-regex.ts's bound is not a failed probe for a
  // trace line (engine.ts#FlowEngine.attempt): it fails the call saying so. `check` fails plainly on the first screen
  // (no not_now), escalating to login; after login, not_now's label stops the pattern.
  it('a recovery re-run whose match stops at its bound fails the call with that, not "waiting for state"', async () => {
    resetLayout();
    const fake = new FakeAdapter(
      {
        logged_out: screen(el({ role: 'button', identifier: 'login_button' })),
        interstitial: screen(el({ role: 'button', identifier: 'not_now', label: `${'e'.repeat(30)}!` })),
      },
      'logged_out',
    );
    const launch = fake.launch.bind(fake);
    fake.launch = async (appId, opts) => {
      const launched = await launch(appId, opts);
      fake.current = 'interstitial';
      return launched;
    };
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [check, login]
flows:
  check:
    steps:
      - assert: [{ element: { id: not_now }, match: '^(?=e)(\\w+\\s?)+$' }]
  login:
    steps:
      - launch: { clearState: true }
`);
    const error = (await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e)) as Error;
    expect(error.message.split('\n')[0]).toMatch(/ran past \d+ ms on "e{30}!" and was stopped/);
    expect(error.message).not.toMatch(/waiting for state/);
    expect(fake.launches).toHaveLength(1);
  });
  // The mirror of the escalation finding, measured the same day: `login` ends,
  // the biometrics interstitial arrives a network round-trip later — after
  // login's own `optional:` windows closed — and `dismiss_prompt`, the exact
  // cure, has already been consumed. One ensure_state call failed; an
  // immediately repeated, identical one passed, because it restarted the
  // ladder from rung 1.
  const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompt, login]
flows:
  dismiss_prompt:
    steps:
      - tap: { id: not_now }
  login:
    steps:
      - launch: { clearState: true }
`);

  it('converges in ONE call, and the destructive rung still runs exactly once', async () => {
    const fake = lateInterstitial();
    const trace = await FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' });
    expect(fake.launches).toHaveLength(1); // one wipe, not two
    expect(fake.taps).toEqual(['not_now']); // rung 1 re-ran, and only after the wait timed out
    expect(trace.at(-1)).toEqual({
      action: 'state logged_in',
      detail: 'reached after recovery dismiss_prompt',
    });
  });

  it('never re-runs a destructive rung, even when it is not last', async () => {
    // "Non-last" is a convention about cheap preludes, not an invariant: a
    // clearState login can sit at index 0. Re-running it is a second wipe.
    // The last rung uses `optional:` so it COMPLETES and the pass arms in the
    // final wait's catch. The throwing-last-rung path reaches the same filter
    // by its own route, and has its own case in the describe below.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [login, settle]
flows:
  login:
    steps:
      - launch: { clearState: true }
  settle:
    steps:
      - optional: [ { tap: { id: never_there } } ]
`);
    const fake = lateInterstitial();
    const error = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/waiting for state logged_in/);
    // no ↻ line: the only candidate was filtered out, so the pass had nothing
    // to run. Without the filter it would re-run login and wipe a second time.
    const trace = (error as FlowError).trace;
    expect(trace.some((t) => t.action.startsWith('↻ recovery'))).toBe(false);
    expect(fake.launches).toHaveLength(1); // the wipe was never repeated
  });

  it('sees a clearState nested inside branch/optional, not just at top level', async () => {
    // The recursive walk is the drift-prone part: a wipe buried in a branch arm
    // is still a wipe, and classifying it as cheap is how the recovery pass
    // would turn into a second registration burn. The branch condition holds on
    // every screen ON PURPOSE — a classifier that stops at the top level really
    // does wipe twice here, so this test fails when the recursion is removed.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [hidden_wipe, settle]
flows:
  hidden_wipe:
    steps:
      - optional:
          - branch:
              - when: { element: { id: app_root } }
                do:
                  - launch: { clearState: true }
  settle:
    steps:
      - optional: [ { tap: { id: never_there } } ]
`);
    resetLayout();
    const fake = new FakeAdapter(
      { home: screen(el({ identifier: 'app_root' }), el({ role: 'button', identifier: 'not_now' })) },
      'home',
    );
    await expect(FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' })).rejects.toThrow(/waiting for state logged_in/);
    expect(fake.launches).toHaveLength(1); // ran as rung 1; the pass would not touch it
  });

  it('spends its single pass across nested requires, not once per state', async () => {
    // `requires` nests a state's ladder inside a reach flow, so "at most once" has
    // to mean once per tool call. The inner state consumes the pass; the outer
    // one must then fail without a second.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [inner_gate, settle]
  gated:
    detect: { element: { id: never_there } }
    reach: [poke, settle]
flows:
  inner_gate:
    requires: gated
    steps:
      - optional: [ { tap: { id: never_there } } ]
  poke:
    steps:
      - optional: [ { tap: { id: not_now } } ]
  settle:
    steps:
      - optional: [ { tap: { id: never_there } } ]
`);
    const fake = new FakeAdapter(
      { interstitial: screen(el({ role: 'button', identifier: 'not_now' })) },
      'interstitial',
    );
    const error = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    const passes = (error as FlowError).trace.filter((t) => t.action.startsWith('↻ recovery'));
    expect(passes).toHaveLength(1);
    expect(passes[0]?.action).toBe('↻ recovery gated'); // the inner one spent it
  });

  it('spends its single pass across a run\'s state AND flow — one per tool call, a verify leg included', async () => {
    // A verify leg with a state and a flow is ONE run: two entries, each with
    // its own budget, would give the flow's `requires` a second pass after
    // the state had spent the first.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompt, login]
  gated:
    detect: { element: { id: never_there } }
    reach: [poke, settle]
flows:
  dismiss_prompt:
    steps:
      - tap: { id: not_now }
  login:
    steps:
      - launch: { clearState: true }
  poke:
    steps:
      - optional: [ { tap: { id: not_now } } ]
  settle:
    steps:
      - optional: [ { tap: { id: never_there } } ]
  behind_gate:
    requires: gated
    steps:
      - tap: { id: dashboard_root }
`);
    const fake = lateInterstitial();
    const error = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in', flow: 'behind_gate' })
      .catch((e: unknown) => e);
    const passes = (error as FlowError).trace.filter((t) => t.action.startsWith('↻ recovery'));
    expect(passes.map((t) => t.action)).toEqual(['↻ recovery logged_in']); // the state spent it; gated gets none
    expect((error as FlowError).message).toMatch(/waiting for state gated/);
    // ...and the trace says so, rather than reading as `requires:` not getting recovery at all.
    expect((error as FlowError).trace).toContainEqual({
      action: '↻ no recovery gated',
      detail: expect.stringMatching(/ — the run's one recovery pass was already spent on logged_in$/),
    });
    expect((error as FlowError).message).toContain("↻ no recovery gated: ");
  });

  it('honours destructive: true for a wipe a static walk cannot see', async () => {
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [log_out_and_back, login]
flows:
  log_out_and_back:
    destructive: true
    steps:
      - tap: { id: not_now }
  login:
    steps:
      - launch: { clearState: true }
`);
    const fake = lateInterstitial();
    await expect(FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' })).rejects.toThrow(/Timed out/);
    expect(fake.taps).toEqual([]); // the interstitial was tappable; the flag kept us off it
  });

  it('follows requires: a prelude that needs a clearState state is not cheap', async () => {
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [prelude, login]
  registered:
    detect: { element: { id: never_there } }
    reach: [login]
flows:
  prelude:
    requires: registered
    steps:
      - tap: { id: not_now }
  login:
    steps:
      - launch: { clearState: true }
`);
    const fake = lateInterstitial();
    await expect(FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' })).rejects.toThrow(/Timed out/);
    // prelude ran once as rung 1 (wiping via requires), and was not re-run
    expect(fake.launches).toHaveLength(2);
  });

  it('is bounded: a still-stuck run fails, with the pass in the trace', async () => {
    const screens = () => {
      resetLayout();
      return {
        stuck: screen(el({ role: 'button', identifier: 'not_now' })),
        dashboard: screen(el({ identifier: 'dashboard_root' })),
      };
    };
    const fake = new FakeAdapter(screens(), 'stuck'); // tapping never gets home
    const error = await FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/Timed out after \d+ms waiting for state logged_in/);
    const trace = (error as FlowError).trace;
    expect(trace.find((t) => t.action.startsWith('↻ recovery'))?.detail).toMatch(
      /re-running dismiss_prompt once/,
    );
    // rung 1 ran twice — ladder + recovery — and stopped there
    expect(fake.taps).toEqual(['not_now', 'not_now']);
    expect(fake.launches).toHaveLength(1);
  });

  it('re-checks detect after a recovery rung that threw', async () => {
    // The ladder's own rule, mirrored: a rung may reach the state and then die
    // on a later step. Escalating — or here, giving up — on that is how the
    // cure gets thrown away one step after it worked.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss, login]
flows:
  dismiss:
    steps:
      - tap: { id: not_now }
      - tap: { id: never_there }
  login:
    steps:
      - launch: { clearState: true }
`);
    const fake = lateInterstitial();
    const trace = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' });
    expect(trace.find((t) => t.action === '⚠ recovery dismiss')?.detail).toMatch(/never_there/);
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after recovery dismiss' });
    expect(fake.launches).toHaveLength(1);
  });

  it('a throwing recovery rung never replaces the original timeout', async () => {
    // What the caller must see is "I never got to logged_in", not whatever the
    // last-ditch re-run happened to trip over on its way to failing anyway.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss, login]
flows:
  dismiss:
    steps:
      - tap: { id: never_there }
  login:
    steps:
      - launch: { clearState: true }
`);
    const fake = lateInterstitial();
    const error = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    // The headline is the real failure; the rung's own error is trace detail
    // (guard appends the whole trace to the message, so assert the first line).
    const headline = (error as Error).message.split('\n')[0];
    expect(headline).toMatch(/^Timed out after \d+ms waiting for state logged_in/);
    expect(headline).not.toMatch(/never_there/);
    const trace = (error as FlowError).trace;
    expect(trace.find((t) => t.action === '⚠ recovery dismiss')?.detail).toMatch(/never_there/);
  });

  it('does not fire when the state has a single reach flow', async () => {
    // Nothing to re-run: the only rung IS the anchor. Guards against a
    // recovery pass quietly re-running a lone login.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [login]
flows:
  login:
    steps:
      - launch: { clearState: true }
`);
    const fake = lateInterstitial();
    const error = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    const trace = (error as FlowError).trace;
    expect(trace.some((t) => t.action.startsWith('↻ recovery'))).toBe(false);
    expect(fake.launches).toHaveLength(1);
  });
});

describe('the last rung THROWING gets the same two chances as any other rung', () => {
  // The gap 0.5.0 shipped with, measured on device against it: the recovery
  // pass armed only in the final wait's catch, and a throwing last rung was
  // rethrown before ever reaching that wait. Real configs walk straight into
  // it — a login flow's success criterion is spelled as the flow's OWN
  // trailing `wait: { state: ... }`, so a late interstitial makes the rung
  // throw rather than the ladder time out. Same incident, no `↻ recovery`.
  const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompt, login]
flows:
  dismiss_prompt:
    steps:
      - tap: { id: not_now }
  login:
    steps:
      - launch: { clearState: true }
      - wait: { state: logged_in, timeout: 100ms }
`);

  it('converges in ONE call, and the destructive rung still runs exactly once', async () => {
    // The positive case of the throw path: were a throwing last rung to skip the recovery pass, this would fail
    // (no `↻ recovery`), and the never-re-runs-a-destructive-rung case below would pass with the destructiveness
    // filter deleted.
    const fake = lateInterstitial();
    const trace = await FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' });
    expect(fake.launches).toHaveLength(1); // one wipe, not two
    expect(fake.taps).toEqual(['not_now']); // rung 1 re-ran, after the last rung threw
    expect(trace.find((t) => t.action === '↻ recovery logged_in')?.detail).toMatch(
      /^login failed — re-running dismiss_prompt once/,
    );
    expect(trace.at(-1)).toEqual({
      action: 'state logged_in',
      detail: 'reached after recovery dismiss_prompt',
    });
  });

  it('re-checks detect for the throwing rung before anything else', async () => {
    // The smaller half of the same rethrow: the ladder re-checks `detect`
    // after a rung that failed, because a flow can REACH the state and then
    // die on a later step. Single-rung on purpose: the recovery pass has
    // nothing to run here, so only the detect can make this pass.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [login]
flows:
  login:
    steps:
      - launch: { clearState: false }
      - tap: { id: never_there }
`);
    resetLayout();
    const fake = new FakeAdapter(
      { out: screen(el({ role: 'button', identifier: 'login_button' })), dashboard: screen(el({ identifier: 'dashboard_root' })) },
      'out',
    );
    const launch = fake.launch.bind(fake);
    fake.launch = async (appId, opts) => {
      const launched = await launch(appId, opts);
      fake.current = 'dashboard'; // the state IS reached when the trailing tap dies
      return launched;
    };
    const trace = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' });
    expect(trace.find((t) => t.action === '⚠ reach login')?.detail).toMatch(/never_there/);
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after login' });
  });

  it('checks detect BEFORE re-running anything — the order is load-bearing', async () => {
    // The two probes are not commutative, and getting them backwards is worse
    // than doing nothing: the state can already be on screen when the rung
    // dies, and a recovery rung is a real tap on a real device. Here the
    // dashboard carries its own `not_now` banner, so a pass that runs first
    // taps a LIVE screen and navigates off the very state that was reached —
    // turning a success into a failure, and spending the one recovery pass to
    // do it. Swapping the two lines in salvageThrowingLastRung survives every
    // other test in this file.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompt, login]
flows:
  dismiss_prompt:
    steps:
      - tap: { id: not_now }
  login:
    steps:
      - launch: { clearState: false }
      - wait: { element: { id: never_there }, timeout: 100ms }
`);
    resetLayout();
    const fake = new FakeAdapter(
      {
        logged_out: screen(el({ role: 'button', identifier: 'login_button' })),
        // the banner sits ON the dashboard, and dismissing it navigates away
        dashboard: screen(el({ identifier: 'dashboard_root' }), el({ role: 'button', identifier: 'not_now' })),
        elsewhere: screen(el({ identifier: 'some_other_screen' })),
      },
      'logged_out',
      (id, self) => {
        if (id === 'not_now') self.current = 'elsewhere';
      },
    );
    const launch = fake.launch.bind(fake);
    fake.launch = async (appId, opts) => {
      const launched = await launch(appId, opts);
      fake.current = 'dashboard'; // reached, and then the rung dies on its next step
      return launched;
    };
    const trace = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' });
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after login' });
    expect(fake.taps).toEqual([]); // nothing was touched on the live screen
    expect(trace.some((t) => t.action.startsWith('↻ recovery'))).toBe(false); // pass still unspent
  });

  it('keeps the SetupError abort: a config mistake still buys no recovery', async () => {
    // The ladder exempts SetupError because re-running flows cannot fix a
    // broken descriptor. Salvage must inherit that exactly — an undeclared
    // credential in the last rung is not something rung 1 can clear.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompt, login]
flows:
  dismiss_prompt:
    steps:
      - tap: { id: not_now }
  login:
    steps:
      - type: { value: $nonexistent }
`);
    const fake = lateInterstitial();
    const error = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/Unknown credential "\$nonexistent"/);
    expect((error as FlowError).trace.some((t) => t.action.startsWith('↻ recovery'))).toBe(false);
  });

  it('never re-runs a destructive rung, even when the LAST rung is what threw', async () => {
    // The filter is what makes the pass safe on a throw at all: "non-last" is
    // a convention about cheap preludes, and a clearState login can sit at
    // index 0. Without it this run wipes twice.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [login, settle]
flows:
  login:
    steps:
      - launch: { clearState: true }
  settle:
    steps:
      - wait: { state: logged_in, timeout: 100ms }
`);
    const fake = lateInterstitial();
    const error = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    expect((error as Error).message).toMatch(/waiting for state logged_in/);
    const trace = (error as FlowError).trace;
    expect(trace.some((t) => t.action.startsWith('↻ recovery'))).toBe(false);
    expect(fake.launches).toHaveLength(1); // the wipe was never repeated
  });

  it('reports the failing rung, not whatever the salvage tripped over', async () => {
    // The caller must see why the login failed. The last-ditch re-run is
    // diagnostics and lives in the trace.
    const cfg2 = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [dismiss_prompt, login]
flows:
  dismiss_prompt:
    steps:
      - tap: { id: never_there }
  login:
    steps:
      - launch: { clearState: true }
      - wait: { element: { id: nothing_like_this }, timeout: 100ms }
`);
    const fake = lateInterstitial();
    const error = await FlowEngine.run(cfg2, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e);
    const headline = (error as Error).message.split('\n')[0];
    expect(headline).toMatch(/nothing_like_this/); // the last rung's own failure
    expect(headline).not.toMatch(/never_there/); // not the salvage's
    const trace = (error as FlowError).trace;
    expect(trace.find((t) => t.action === '⚠ recovery dismiss_prompt')?.detail).toMatch(/never_there/);
    expect(fake.launches).toHaveLength(1);
  });
});

describe('a failing flow carries its trace', () => {
  it('appends the steps that ran to the error message, and keeps them structured', async () => {
    // The PIN keypad accepts the taps but the app never advances — the shape
    // of the finding: a timeout whose message alone says nothing about how far
    // the reach flow got.
    const fake = new FakeAdapter(buildScreens(), 'pin_login');
    const error = await FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FlowError);
    const { message, trace } = error as FlowError;
    expect(message).toMatch(/Timed out after \d+ms waiting for state logged_in/);
    expect(message).toMatch(/Steps that ran before the failure:/);
    expect(message).toMatch(/flow login: start/);
    expect(message).toMatch(/type_pin/);
    expect(trace).toContainEqual({ action: 'flow login', detail: 'start' });
  });

  it('redacts credentials in the attached trace, exactly as on the success path', async () => {
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    const error = await FlowEngine.run(CONFIG, fake, FAST, { flow: 'login' }).catch((e: unknown) => e);
    expect((error as Error).message).not.toContain('hunter2secret');
    expect((error as Error).message).toContain('type: ***');
  });

  it('does not dress the environment line up as a step when nothing else ran', async () => {
    // Needs a config that actually LOGS an environment line, or the filter it
    // is testing is never reached and the assertion holds for the wrong reason.
    const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
defaultEnvironment: staging
environments:
  staging: { credentials: { username: "\${TEST_USER}" } }
flows:
  noop:
    steps:
      - launch: {}
`);
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const error = await FlowEngine.run(cfg, fake, FAST, { flow: 'nope' }).catch((e: unknown) => e);
    // the environment line WAS logged — the filter is what keeps it out
    expect((error as FlowError).trace).toEqual([
      { action: 'environment staging', detail: 'overrides: username' },
    ]);
    expect((error as Error).message).toMatch(/^Unknown flow "nope"/);
    expect((error as Error).message).not.toContain('Steps that ran');
  });
});

describe('clearState announces its cost', () => {
  const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
flows:
  cold:
    steps:
      - launch: { clearState: true }
  warm:
    steps:
      - launch: { clearState: false }
`);

  it('warns on the wipe and counts them across the session', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const session = new EngineSession();
    const first = await FlowEngine.run(cfg, fake, { ...FAST, session }, { flow: 'cold' });
    expect(first).toContainEqual({
      action: '\u26a0 clearState',
      detail:
        'app state wiped (data container deleted) — anything the app persisted, ' +
        'a device registration included, is gone (1 this session)',
    });
    // A second tool call is a fresh engine; the count is the SESSION's, which
    // is the only scale at which a finite resource can be budgeted.
    const second = await FlowEngine.run(cfg, fake, { ...FAST, session }, { flow: 'cold' });
    expect(second.at(-2)?.detail).toContain('(2 this session)');
    expect(session.clearStateCount).toBe(2);
  });

  it('two sessions count apart — nothing leaks from the runs of another', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    await FlowEngine.run(cfg, fake, FAST, { flow: 'cold' });
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'cold' });
    expect(trace.at(-2)?.detail).toContain('(1 this session)');
  });

  it('stays silent when the launch preserves state', async () => {
    const trace = await FlowEngine.run(cfg, new FakeAdapter(buildScreens(), 'dashboard'), FAST, { flow: 'warm' });
    expect(trace.some((t) => t.action.includes('clearState'))).toBe(false);
  });
});

describe('launch step', () => {
  it('defaults to app.android.activity; a step-level activity + intent wins', async () => {
    const cfg = parseConfig(`
app:
  android: { package: md.bank.app, activity: .MainActivity }
flows:
  open:
    steps:
      - launch: { clearState: true }
  share_qr:
    steps:
      - launch:
          activity: .ShareActivity
          intent: { action: android.intent.action.SEND }
`);
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'open' });
    await FlowEngine.run(cfg, fake, FAST, { flow: 'share_qr' });
    expect(fake.launches).toEqual([
      { appId: 'md.bank.app', clearState: true, activity: '.MainActivity' },
      { appId: 'md.bank.app', activity: '.ShareActivity', intent: { action: 'android.intent.action.SEND' } },
    ]);
    expect(trace).toContainEqual({ action: 'launch', detail: 'md.bank.app/.MainActivity (state cleared)' });
  });

  // Decided: app.android.activity applies only when the step names neither
  // an activity nor an intent — the launch_app rule, the one rule
  // (flow/launch.ts#resolveLaunchActivity). The adapter scopes the
  // activity-less intent to the package (tests/adapters/android.test.ts).
  it('a step with an intent and no activity launches with the intent alone — app.android.activity stays out of it', async () => {
    const cfg = parseConfig(`
app:
  android: { package: md.bank.app, activity: .MainActivity }
flows:
  share:
    steps:
      - launch:
          intent: { action: android.intent.action.SEND }
`);
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'share' });
    expect(fake.launches).toEqual([{ appId: 'md.bank.app', intent: { action: 'android.intent.action.SEND' } }]);
    expect(trace).toContainEqual({ action: 'launch', detail: 'md.bank.app' });
  });

  // The launch's caveat (AppHolder's `unknown` — iOS's foreground wait giving
  // up, adapters/ios-foreground.ts) is a ⚠ line right under the launch line,
  // in launch_app's words; the flow goes on.
  it("the launch's note is a `⚠ launch` line right under the launch line, and the flow goes on; no note, no line", async () => {
    const cfg = parseConfig(`
app:
  ios: { bundleId: md.bank.app }
flows:
  open:
    steps:
      - launch: {}
      - assert: [{ element: { id: dashboard_root } }]
`);
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    fake.platform = 'ios';
    fake.launchDetail = 'the UI tree was still the app labelled "Contacts"';
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'open' });
    const at = trace.findIndex((t) => t.action === 'launch');
    expect(trace.slice(at, at + 2)).toEqual([
      { action: 'launch', detail: 'md.bank.app' },
      { action: '⚠ launch', detail: 'the UI tree was still the app labelled "Contacts"' },
    ]);
    expect(trace.at(-1)).toEqual({ action: 'flow open', detail: 'done' });

    fake.launchDetail = undefined;
    const quiet = await FlowEngine.run(cfg, fake, FAST, { flow: 'open' });
    expect(quiet.filter((t) => t.action === '⚠ launch')).toEqual([]);
  });

  // The order launch_app's reply mirrors (mcp/tool-text.ts#launchText): the
  // launch, its caveat, then the wipe — each qualifying the line above it.
  it('a wiping launch with a note: launch, ⚠ launch, ⚠ clearState — in that order', async () => {
    const cfg = parseConfig(`
app:
  ios: { bundleId: md.bank.app }
flows:
  cold:
    steps:
      - launch: { clearState: true }
`);
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    fake.platform = 'ios';
    fake.launchDetail = 'the UI tree was still the app labelled "Contacts"';
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'cold' });
    const at = trace.findIndex((t) => t.action === 'launch');
    expect(trace.slice(at, at + 3).map((t) => t.action)).toEqual(['launch', '⚠ launch', '⚠ clearState']);
    expect(trace[at].detail).toBe('md.bank.app (state cleared)');
  });
});

describe('transient UI-tree read failures', () => {
  // After launch (clearState especially) the app has no window for a few
  // seconds and uiautomator reports "null root node" — a wait: whose whole
  // purpose is polling must survive that, not die on its first read.
  const NULL_ROOT = 'uiautomator dump returned no XML: ERROR: null root node returned by UiTestAutomationBridge.';

  const failingTree = (fake: FakeAdapter, failures: number) => {
    const orig = fake.uiTree.bind(fake);
    let remaining = failures;
    fake.uiTree = async () => {
      if (remaining-- > 0) throw new Error(NULL_ROOT);
      return orig();
    };
  };

  // `warm` is a non-destructive rung on purpose: a DESTRUCTIVE
  // rung behind a probe that never read a tree is refused instead of run —
  // tests/flow/unread-tree-ladder.test.ts pins that side.
  const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  home:
    detect: { element: { id: dashboard_root } }
    reach: [warm]
flows:
  warm:
    steps:
      - launch: { clearState: false }
  smoke:
    steps:
      - launch: { clearState: true }
      - wait: { element: { id: dashboard_root }, timeout: 300 }
`);

  it('a wait: keeps polling through reads that fail while the app has no window yet', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    failingTree(fake, 3);
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'smoke' });
    expect(trace).toContainEqual({ action: 'wait', detail: 'element id:"dashboard_root"' });
  });

  it('a persistent read failure still times out, and the message carries the underlying error', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    failingTree(fake, Number.POSITIVE_INFINITY);
    await expect(FlowEngine.run(cfg, fake, FAST, { flow: 'smoke' })).rejects.toThrow(
      /Timed out after 300ms[\s\S]*last UI tree read failed: uiautomator dump returned no XML/,
    );
  });

  it('ensure_state treats an unreadable detect probe as "not in state" and runs the reach flows', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    failingTree(fake, 1); // exactly the first probe fails — the cold-launch case
    const trace = await FlowEngine.run(cfg, fake, FAST, { state: 'home' });
    expect(fake.launches).toEqual([{ appId: 'md.bank.app', clearState: false, activity: undefined, intent: undefined }]);
    expect(trace).toContainEqual({ action: 'state home', detail: 'reached after warm' });
  });

  // A detect probe that swallowed its read error would make a device that was
  // gone look exactly like "not in this state", and the ladder escalate with
  // nothing in the trace saying it had never been asked.
  it('a detect probe that cannot read the tree says so in the trace — the ladder still runs, the reason is no longer silent', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    failingTree(fake, Number.POSITIVE_INFINITY);
    const error = await FlowEngine.run(cfg, fake, FAST, { state: 'home' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FlowError);
    expect((error as FlowError).trace).toContainEqual({
      action: '⚠ detect',
      detail: 'element id:"dashboard_root" treated as not detected — last UI tree read failed: ' + NULL_ROOT,
    });
    expect(fake.launches).toHaveLength(1); // the reach flow ran
  });

  it('a detect probe that reads fine and simply misses adds NO such line', async () => {
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    const error = await FlowEngine.run(cfg, fake, FAST, { state: 'home' }).catch((e: unknown) => e);
    expect((error as FlowError).trace.some((t) => t.action === '⚠ detect')).toBe(false);
  });
});

describe('runFlow', () => {
  it('requires: runs ensureState first, then the flow steps', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    await FlowEngine.run(CONFIG, fake, FAST, { flow: 'goto_transfers' });
    expect(fake.taps).toEqual(['tab_payments']);
  });
});

describe('secrets', () => {
  it('never leaks credential values into the trace', async () => {
    let entered = '';
    const fake = new FakeAdapter(buildScreens(), 'fresh_login', (id, self) => {
      if (id === 'login_submit') self.current = 'pin_setup';
      if (id.startsWith('setup_key_') && (entered += 'x').length === 8) self.current = 'dashboard';
    });
    const trace = await FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in' });
    const dump = JSON.stringify(trace);
    expect(dump).not.toContain('alice@bank.md');
    expect(dump).not.toContain('hunter2secret');
    expect(dump).not.toContain('1234');
    expect(dump).toContain('***');
  });

  it('redacts secrets from error messages', async () => {
    const screens = buildScreens();
    const fake = new FakeAdapter(screens, 'fresh_login', (id, self) => {
      if (id === 'login_submit') self.current = 'pin_setup';
      // PIN setup never completes → wait for logged_in times out after typing secrets
    });
    await expect(FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in' }))
      .rejects.toThrow(/Timed out/);
    // and the message must not contain any secret
    await expect(FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in' }))
      .rejects.not.toThrow(/hunter2secret/);
  });

  it('a typing that fails on part of a secret (ADR 0023\'s first key alone, a retyped tail, Android\'s one character) leaves no part of it: redaction matches only the whole', async () => {
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    fake.typeText = async () => {
      // As the adapter's exec throws it (A17): the call declared the text typed, so its command shows <typed text>.
      throw typingExecError('idb', ['ui', 'text', '--udid', 'U', '--', '2secret'], [5], 1, '');
    };
    const failed = await FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in' }).then(() => undefined, (e: unknown) => e as Error);
    expect(failed?.message).toContain('idb ui text --udid U -- <typed text>');
    expect(failed?.message).not.toContain('2secret');
  });

  // Secrets were replaced one after another, so one secret's stars broke another's match and the rest of it showed:
  // ["1234", "123456"] left "***56", ["abcd", "cdef"] over "abcdef" left "***ef", and a short secret inside a long one
  // left the long one's ends. Every place any secret matches is starred at once, whatever order they were registered in.
  it.each([
    ['one secret the prefix of another', { A: '1234', B: '123456' }, 'code 123456 refused', 'code *** refused'],
    ['two secrets that overlap', { A: 'abcd', B: 'cdef' }, 'got abcdef back', 'got *** back'],
    // Matches that only touch are two secrets side by side, starred apart.
    ['two secrets that only touch', { A: 'ab', B: 'cd' }, 'got abcd back', 'got ****** back'],
    ['a short secret inside a long one', { A: '23', B: '12345' }, 'saw 12345 twice', 'saw *** twice'],
    ['a secret overlapping itself', { A: 'aa', B: 'zz' }, 'aaa|zz zz', '***|*** ***'],
  ])('a message that holds secrets is redacted whole (%s)', async (_, env, typedError, redacted) => {
    const cfg = parseConfig(`
app: { android: { package: md.bank.app } }
credentials:
  a: \${A}
  b: \${B}
flows:
  f:
    steps:
      - type: { value: $a }
      - type: { value: $b }
`);
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    let typings = 0;
    fake.typeText = async () => {
      if (++typings === 2) throw new Error(typedError);
    };
    const failed = await FlowEngine.run(cfg, fake, { ...FAST, env }, { flow: 'f' }).then(() => undefined, (e: unknown) => e as Error);
    expect(failed?.message.split('\n')[0]).toContain(redacted);
  });

  it('missing env var error names the variable and the credential', async () => {
    const fake = new FakeAdapter(buildScreens(), 'pin_login');
    await expect(FlowEngine.run(CONFIG, fake, { ...FAST, env: envWithout('TEST_PIN') }, { state: 'logged_in' }))
      .rejects.toThrow(/TEST_PIN is not set \(needed for credential "pin"\)/);
  });
});

describe('swipe step', () => {
  it('swipes over the screen center in the gesture direction, times N', async () => {
    const cfg = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  scroll_up:
    steps:
      - swipe: { direction: down, times: 2 }
`);
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'scroll_up' });
    expect(fake.swipes).toHaveLength(2);
    const { from, to } = fake.swipes[0];
    expect(from.x).toBe(to.x); // vertical gesture
    expect(to.y).toBeGreaterThan(from.y); // finger moves down
    // A box witnessed as the screen has no note: the line is plain, no ⚠.
    expect(trace).toContainEqual({ action: 'swipe', detail: 'down ×2' });
  });

  it('marks the trace line ⚠ when the tree window stood in for an unreadable device size', async () => {
    const cfg = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - swipe: { direction: up }
`);
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    fake.viewport = async () => {
      throw new Error('device offline');
    };
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'f' });
    expect(trace).toContainEqual({
      action: '⚠ swipe',
      detail: "up — the device screen size could not be read (device offline); swiped over the UI tree's window, 1000x2000",
    });
  });

  it('marks the trace line ⚠ when the tree could not be read and the screen was taken as built', async () => {
    const cfg = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - swipe: { direction: down }
`);
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    fake.uiTree = async () => {
      throw new Error('null root node');
    };
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'f' });
    expect(trace).toContainEqual({
      action: '⚠ swipe',
      detail: 'down — the UI tree could not be read (null root node); swiped over the device screen as built, 1000x2000',
    });
  });
});

describe('tap stability', () => {
  it("a tap: with two interactive matches taps the FIRST — the flow's 'first' policy — and traces the spec, not the choice", async () => {
    resetLayout();
    const first = el({ role: 'button', identifier: 'dup', label: 'A' });
    const second = el({ role: 'button', identifier: 'dup', label: 'B' });
    const fake = new FakeAdapter({ s: screen(first, second) }, 's');
    const points: { x: number; y: number }[] = [];
    const tap = fake.tap.bind(fake);
    fake.tap = async (x, y) => {
      points.push({ x, y });
      return tap(x, y);
    };
    const c = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - tap: { id: dup }
`);
    const trace = await FlowEngine.run(c, fake, FAST, { flow: 'f' });
    expect(points).toEqual([{ x: 50, y: first.rect.y + 5 }]); // the first button's centre, not the second's
    expect(trace).toContainEqual({ action: 'tap', detail: 'id:"dup"' }); // byte-identical to a one-match tap
  });

  it('does not tap an element while it is still moving (launch animation)', async () => {
    resetLayout();
    const positions = [100, 160, 220, 220, 220]; // animates, then settles at 220
    let poll = 0;
    const target = el({ role: 'button', identifier: 'tab_payments' });
    const dash = screen(
      el({ identifier: 'dashboard_root' }),
      el({ role: 'text', label: 'Accounts' }),
      target,
    );
    class AnimatedFake extends FakeAdapter {
      override async uiTree(): Promise<UiNode> {
        target.rect = { ...target.rect, y: positions[Math.min(poll++, positions.length - 1)] };
        return dash;
      }
    }
    const fake = new AnimatedFake({ dashboard: dash }, 'dashboard');
    await FlowEngine.run(CONFIG, fake, FAST, { flow: 'goto_transfers' });
    // tapped exactly once, at the settled position
    expect(fake.taps).toEqual(['tab_payments']);
    expect(poll).toBeGreaterThanOrEqual(4); // needed at least two identical polls after moving
  });
});

describe('scroll_until step', () => {
  const cfg = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  to_submit:
    steps:
      - scroll_until: { element: { id: submit_button }, maxSwipes: 4, timeout: 2s }
`);

  /** Fake whose target starts below the fold and moves up per swipe. */
  function scrollingFake(startY: number, perSwipe = 600, height = 40) {
    resetLayout();
    const target = node({
      role: 'button',
      identifier: 'submit_button',
      rect: { x: 0, y: startY, width: 100, height },
    });
    const form = screen(el({ identifier: 'form_root' }), target);
    class ScrollingFake extends FakeAdapter {
      override async swipe(from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
        await super.swipe(from, to);
        target.rect = { ...target.rect, y: target.rect.y - perSwipe };
      }
    }
    return new ScrollingFake({ form }, 'form');
  }

  it('swipes until the element intersects the viewport', async () => {
    const fake = scrollingFake(3100); // needs 2 swipes to get under y=2000
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'to_submit' });
    expect(fake.swipes).toHaveLength(2);
    // content below → finger moves up
    expect(fake.swipes[0].to.y).toBeLessThan(fake.swipes[0].from.y);
    expect(trace).toContainEqual({
      action: 'scroll_until',
      detail: 'id:"submit_button" fully visible after 2 swipes',
    });
  });

  // D81: the step's `within` reaches the scroll (interact/within.ts) — a spec that names no scroll view stops it
  // before any swipe, said as the MCP tool's refusal is, the spec said as the step's element is.
  it('`within` reaches the scroll: one that matches nothing stops it before any swipe', async () => {
    const withinCfg = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  to_submit:
    steps:
      - scroll_until: { element: { id: submit_button }, within: { id: nope }, maxSwipes: 4, timeout: 2s }
`);
    const fake = scrollingFake(3100);
    await expect(FlowEngine.run(withinCfg, fake, FAST, { flow: 'to_submit' })).rejects.toThrow(
      'scroll_until id:"submit_button" stopped before any swipe — within id:"nope" matches nothing in the tree, so it names no scroll view — give an element spec of the scroll view or of an element inside it',
    );
    expect(fake.swipes).toHaveLength(0);
  });

  // D81 (the coordinator's decision): inside `optional:` a `within` that names no scroll view
  // fails the flow — an authoring error no screen cures — unless it is `absent`, which is skipped like an absent
  // interstitial. Over android scroll-bounded's real dump (`upper` and `lower`, both vertical) and idb's flat list.
  describe('`within` refused inside `optional:`', () => {
    const BOUNDED = parseDump(readFileSync(new URL('../fixtures/truth/android-averi_lab-api33/scroll-bounded.xml', import.meta.url), 'utf8'));
    const IDB = parseIdbDescribeAll(readFileSync(new URL('../fixtures/truth/ios-iphone17-ios27/scroll-bounded.idb.json', import.meta.url), 'utf8'));
    const optionalScroll = (scroll: string) =>
      parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - optional:
          - scroll_until: ${scroll}
      - tap: { id: after }
`);
    const withAfter = (tree: UiNode): UiNode => ({ ...tree, children: [...tree.children, node({ role: 'button', identifier: 'after', rect: { x: 10, y: 400, width: 100, height: 40 } })] });

    it('absent: skipped with its sentence, no swipe sent, and the flow runs on', async () => {
      const fake = new FakeAdapter({ s: withAfter(BOUNDED) }, 's');
      const trace = await FlowEngine.run(optionalScroll('{ element: { id: lab.scroll-bounded.O }, within: { id: nope } }'), fake, FAST, { flow: 'f' });
      expect(trace).toContainEqual({
        action: 'optional',
        detail: 'skipped step (scroll_until id:"lab.scroll-bounded.O" stopped before any swipe — within id:"nope" matches nothing in the tree, so it names no scroll view — give an element spec of the scroll view or of an element inside it)',
      });
      expect(fake.swipes).toHaveLength(0);
      // The step after it ran (the fake records the node it hit at the tap's point).
      expect(fake.taps).toHaveLength(1);
    });

    it.each([
      ['ambiguous (several match)', BOUNDED, '{ element: { id: lab.scroll-bounded.O }, within: { role: scrollable } }', 'within role:"scrollable" matches 2 elements'],
      ['unscrolled (its match in no scroll view)', BOUNDED, '{ element: { id: lab.scroll-bounded.O }, within: { id: content } }', 'within id:"content" matches container id:content'],
      ['across (the view scrolls the other way)', BOUNDED, '{ element: { id: lab.scroll-bounded.O }, within: { id: lab.scroll-bounded.S }, direction: right }', 'which scrolls vertically and holds none that may scroll horizontally'],
      ['untold (idb lists no scroll view)', IDB, '{ element: { id: lab.scroll-bounded.O }, within: { id: lab.scroll-bounded.S } }', 'cannot be resolved: idb lists no scroll view'],
    ] as const)('%s: fails the flow, not skipped — no swipe sent, nothing after it run', async (_, tree, scroll, words) => {
      const fake = new FakeAdapter({ s: withAfter(tree) }, 's');
      const run = FlowEngine.run(optionalScroll(scroll), fake, FAST, { flow: 'f' });
      await expect(run).rejects.toThrow(/^optional step not skipped: its within names no scroll view to swipe, which no screen cures — scroll_until id:"lab\.scroll-bounded\.O" stopped before any swipe — within /);
      await expect(run).rejects.toThrow(words);
      expect(fake.swipes).toHaveLength(0);
      expect(fake.taps).toHaveLength(0);
    });

    // D80: the named list IS on this screen, but the keyboard (its top at 1100) leaves it 54 of its height — no room for
    // a swipe. Not an absent interstitial: skipping it would run on as if the list had been scrolled. An earlier step
    // hides the keyboard, so the flow fails naming that — said as its own reason, not "no screen cures".
    it('noRoom (the keyboard over the named list): fails the flow, not skipped — no swipe sent, nothing after it run, the way out a step that hides the keyboard', async () => {
      const fake = new FakeAdapter({ s: withAfter(BOUNDED) }, 's');
      fake.attachKeyboard({ state: 'shown', frame: { x: 0, y: 1100, width: 1080, height: 1120 } }, 'shown');
      const run = FlowEngine.run(optionalScroll('{ element: { id: lab.scroll-bounded.O }, within: { id: lab.scroll-bounded.S } }'), fake, FAST, { flow: 'f' });
      await expect(run).rejects.toThrow(
        'optional step not skipped: its within names a scroll view on this screen with no room to swipe it, which an earlier step must make — scroll_until id:"lab.scroll-bounded.O" stopped before any swipe — within id:"lab.scroll-bounded.S" names the scroll view 0,1046 1080x495, which has no room for a swipe down: the keyboard covers it from y 1100, leaving 54 of its height, under the 80 a swipe needs — add a swipe: step before this one so more of the scroll view shows, or hide the keyboard first (`dismissKeyboard: true` on the fill before this step), then run the flow again',
      );
      expect(fake.swipes).toHaveLength(0);
      expect(fake.taps).toHaveLength(0);
    });

    // A221: the named carousel lies wholly in iOS's home indicator zone (its top 846, the line 840): on this screen, so
    // not skipped, and terminal as `noRoom` is — an earlier step brings it above the line.
    it('zone (the named list wholly in iOS\'s home indicator zone): fails the flow, not skipped — no swipe sent, nothing after it run', async () => {
      const phone = { x: 0, y: 0, width: 402, height: 874 };
      const carousel = node({ role: 'scrollable', identifier: 'carousel', clipsDescendants: true, scrollAxis: 'horizontal', rect: { x: 0, y: 846, width: 402, height: 28 } });
      const feed = node({ role: 'scrollable', identifier: 'feed', clipsDescendants: true, scrollAxis: 'vertical', rect: phone, children: [node({ role: 'other', rect: { x: 0, y: 0, width: 402, height: 1400 } }), carousel] });
      const fake = new FakeAdapter({ s: withAfter(node({ role: 'container', rect: phone, children: [feed] })) }, 's');
      fake.platform = 'ios';
      fake.viewportSize = { width: 402, height: 874, statusBand: 62, gestureBand: { upright: 840, sideways: 382 } };
      const run = FlowEngine.run(optionalScroll('{ element: { id: card }, within: { id: carousel }, direction: right }'), fake, FAST, { flow: 'f' });
      await expect(run).rejects.toThrow(
        'optional step not skipped: its within names a scroll view lying in iOS\'s home-indicator zone, which an earlier step must bring above its line — scroll_until id:"card" stopped before any swipe — within id:"carousel" names the scroll view 0,846 402x28, which lies wholly in iOS\'s home-indicator zone, at or below y 840, where iOS may take a swipe as going home or switching apps — add a swipe: step before this one so more of the scroll view shows above y 840, then run the flow again',
      );
      expect(fake.swipes).toHaveLength(0);
      expect(fake.taps).toHaveLength(0);
    });
  });

  // D81: a flow names elements by spec — the exhausted reply's way into a list it never swiped
  // asks for a spec of it, not the rect a flow cannot give.
  it('a flow\'s exhausted reply names the list beside by spec, never by rect', async () => {
    const BOUNDED = parseDump(readFileSync(new URL('../fixtures/truth/android-averi_lab-api33/scroll-bounded.xml', import.meta.url), 'utf8'));
    const fake = new FakeAdapter({ s: BOUNDED }, 's');
    const flow = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - scroll_until: { element: { id: lab.scroll-bounded.O }, maxSwipes: 4 }
`);
    const failure = FlowEngine.run(flow, fake, FAST, { flow: 'f' });
    await expect(failure).rejects.toThrow('— if the element lies in it, scroll_until it again naming that scroll view by an element spec of it or of an element inside it (within: { id: … }); else:');
    await expect(failure).rejects.not.toThrow('"x":');
  });

  it('passes with 0 swipes when the element is already visible (fast path)', async () => {
    const fake = scrollingFake(500);
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'to_submit' });
    expect(fake.swipes).toHaveLength(0);
    expect(trace).toContainEqual({
      action: 'scroll_until',
      detail: 'id:"submit_button" fully visible after 0 swipes',
    });
  });

  // ---- the 2026-08-27 finding: "visible" meant INTERSECTS, and said so to nobody.
  // A row clipped by the floating bottom-nav bar stopped the loop, reported a
  // bare "visible", and the next rect assert measured the CLIPPED box — sending
  // the investigation at the app's row-height logic, which was correct.

  const cfgFully = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  to_submit:
    steps:
      - scroll_until: { element: { id: submit_button }, maxSwipes: 4, timeout: 2s, fully: true }
`);

  it('reports the CLIPPED fraction instead of a bare "visible" when the element straddles an edge', async () => {
    // 40px tall, stopping at y=1970 in a 1000x2000 viewport → a quarter of it below the fold, its centre on screen.
    const fake = scrollingFake(2570);
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'to_submit' });
    const row = trace.find((t) => t.action.endsWith('scroll_until'));
    expect(row?.detail).toContain('CLIPPED at bottom');
    expect(row?.detail).toContain('75% of it is in the viewport');
    // The caller is told what it costs them, in the terms of their next call.
    expect(row?.detail).toContain('will measure the CLIPPED box');
    // ...and the row is marked, so it is visible in a long trace.
    expect(row?.action).toBe('⚠ scroll_until');
  });

  it('a stop with part of the element under a bar the app draws over it is marked ⚠ and says so (2026-10-09)', async () => {
    // 60 px tall at y 1900, its centre (50,1930) clear of a bar at 1940–2000 laid after it: a plain stop, its bottom covered.
    const fake = scrollingFake(1900, 600, 60);
    fake.live().children.push(node({ role: 'button', label: 'Continue', identifier: 'continue', rect: { x: 0, y: 1940, width: 1000, height: 60 } }));
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'to_submit' });
    const row = trace.find((t) => t.action.endsWith('scroll_until'));
    expect(row).toEqual({
      action: '⚠ scroll_until',
      detail: 'id:"submit_button" visible after 0 swipes — PARTLY UNDER button "Continue" (0,1940 1000x60), drawn over it — 67% of it shows, its centre clear. A rect assert or screenshot on this element will measure what is drawn over it too',
    });
  });

  it('fully: true keeps swiping past a clipped stop until the element is entirely inside', async () => {
    const fake = scrollingFake(2580);
    const trace = await FlowEngine.run(cfgFully, fake, FAST, { flow: 'to_submit' });
    expect(fake.swipes).toHaveLength(2); // the default would have stopped at 1
    expect(trace).toContainEqual({
      action: 'scroll_until',
      detail: 'id:"submit_button" fully visible after 2 swipes',
    });
  });

  it('fully: true names the real defect when the content is exhausted and the element STAYS clipped', async () => {
    // The measured shape: a scroll container with no clearance for an overlay.
    // No amount of swiping can reveal the last row, so more swipes is the wrong
    // diagnosis and the message must say which one is right.
    const fake = scrollingFake(1980, 0); // clipped at bottom, swipes move nothing
    await expect(FlowEngine.run(cfgFully, fake, FAST, { flow: 'to_submit' })).rejects.toThrow(
      /CLIPPED at bottom, 50% of it is in the viewport, and the content is exhausted/,
    );
    await expect(FlowEngine.run(cfgFully, scrollingFake(1980, 0), FAST, { flow: 'to_submit' })).rejects.toThrow(
      /cannot be fully revealed — that is a layout defect/,
    );
  });

  it('never rounds a clipped element up to a reassuring 100%', async () => {
    // A sub-pixel clip is still a clip: the line exists to say something is
    // missing, so "CLIPPED at bottom, 100% of it is in the viewport" would
    // contradict itself in the one place a reader is looking for the shortfall.
    //
    // The element must be TALL enough for the clamp to be reachable: at 400 px
    // high with 399 inside, the fraction is 99.75% and rounds to 100. A 40 px
    // element tops out at 97.5% and would pass this test with the clamp
    // deleted — a pin that cannot fail cannot distinguish itself from no check.
    const fake = scrollingFake(1601, 600, 400); // 399 of 400 px inside → 99.75%
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'to_submit' });
    const row = trace.find((t) => t.action.endsWith('scroll_until'));
    expect(row?.detail).toContain('CLIPPED at bottom');
    expect(row?.detail).toContain('99% of it is in the viewport');
    expect(row?.detail).not.toContain('100% of it is in the viewport');
  });

  it('the NEGATIVE half: a genuinely off-screen element still fails', async () => {
    const fake = scrollingFake(50_000, 10);
    await expect(FlowEngine.run(cfgFully, fake, FAST, { flow: 'to_submit' })).rejects.toThrow(
      /never intersected the 1000x2000 viewport/,
    );
  });

  it('fails after maxSwipes with a diagnosis of the last tree', async () => {
    const fake = scrollingFake(50_000, 10); // never gets there in 4 swipes
    await expect(FlowEngine.run(cfg, fake, FAST, { flow: 'to_submit' })).rejects.toThrow(
      /scroll_until id:"submit_button" failed after 4 swipes \(maxSwipes\) — element in tree but never intersected/,
    );
  });

  it('reports when the element never appeared at all', async () => {
    resetLayout();
    // A rendered form (its title a text of the app's): on a bare one no swipe is drawn, and the bound says the bare
    // read.
    const fake = new FakeAdapter({ form: screen(el({ identifier: 'form_root' }), el({ role: 'text', label: 'Form' })) }, 'form');
    await expect(FlowEngine.run(cfg, fake, FAST, { flow: 'to_submit' })).rejects.toThrow(
      /element never appeared in the tree/,
    );
  });

  // 2026-10-08 (docs/bugs/2026-10-08-scroll-until-ignores-android-soft-keyboard.md):
  // the keyboard on the line — and ⚠ only where it leaves the result unproven.
  it('a stop clipped at a docked soft keyboard\'s edge is ⚠ and names the keyboard; one cleared above it is a plain line', async () => {
    const clipped = scrollingFake(1380); // 1380–1420 straddles the keyboard's top edge at 1400
    clipped.attachKeyboard({ state: 'shown', frame: { x: 0, y: 1400, width: 1000, height: 600 } }, 'shown');
    expect(await FlowEngine.run(cfg, clipped, FAST, { flow: 'to_submit' })).toContainEqual({
      action: '⚠ scroll_until',
      detail:
        'id:"submit_button" visible after 0 swipes — CLIPPED at bottom, 50% of it is in the viewport above the soft keyboard over ' +
        '[0,1400][1000,2000]. A rect assert or screenshot on this element will measure the CLIPPED box',
    });
    const lifted = scrollingFake(1500); // wholly under the keyboard: one swipe lifts it above
    lifted.attachKeyboard({ state: 'shown', frame: { x: 0, y: 1400, width: 1000, height: 600 } }, 'shown');
    expect(await FlowEngine.run(cfg, lifted, FAST, { flow: 'to_submit' })).toContainEqual({
      action: 'scroll_until',
      detail: 'id:"submit_button" fully visible after 1 swipe',
    });
  });

  it('a hedged flush stop (T17) marks a fully: true line ⚠ and opens NOT CONFIRMED WHOLE: a row that fills its scroll container, which no probe can check', async () => {
    resetLayout();
    const list = { x: 0, y: 242, width: 1000, height: 1500 };
    const target = node({ role: 'button', identifier: 'submit_button', rect: { ...list } });
    const fake = new FakeAdapter({ form: screen(node({ role: 'container', identifier: 'list', rect: { ...list }, clipsDescendants: true, children: [target] })) }, 'form');
    const trace = await FlowEngine.run(cfgFully, fake, FAST, { flow: 'to_submit' });
    const row = trace.find((t) => t.action.endsWith('scroll_until'));
    expect(row?.detail).toMatch(/^id:"submit_button" visible after 0 swipes, NOT CONFIRMED WHOLE: it fills its scroll container \(0,242 1000x1500\) exactly/);
    expect(row?.action).toBe('⚠ scroll_until');
  });

  it('the `unlocated` row (window hidden, input method shown) marks a fully: true line ⚠: "fully visible" is not established', async () => {
    const fake = scrollingFake(500);
    fake.attachKeyboard({ state: 'hidden' }, 'shown');
    const trace = await FlowEngine.run(cfgFully, fake, FAST, { flow: 'to_submit' });
    const row = trace.find((t) => t.action.endsWith('scroll_until'));
    expect(row?.action).toBe('⚠ scroll_until');
    expect(row?.detail).toMatch(/^id:"submit_button" visible after 0 swipes, NOT CONFIRMED UNCOVERED: the input method reports a soft keyboard shown, but the window state gives it no area/);
    expect(fake.keys).toEqual([]);
  });
});

describe('fill step', () => {
  function formFake(amountValue: string | null = null) {
    resetLayout();
    return new FakeAdapter(
      {
        form: screen(
          el({ role: 'textfield', identifier: 'amount_input', value: amountValue }),
          el({ role: 'button', identifier: 'submit_button' }),
        ),
      },
      'form',
    );
  }
  const cfg = (fill: string) =>
    parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - fill: ${fill}
`);

  it('taps the field then types; no clearing by default (pre-filled login fields must survive)', async () => {
    const fake = formFake('9.99');
    const trace = await FlowEngine.run(cfg('{ id: amount_input, value: "2.50" }'), fake, FAST, { flow: 'f' });
    expect(fake.taps).toEqual(['amount_input']);
    expect(fake.deletes).toEqual([]);
    expect(fake.typed).toEqual(['2.50']);
    expect(trace).toContainEqual({ action: 'fill', detail: 'id:"amount_input" = 2.50' });
  });

  it('clear: true through YAML wipes the pre-filled value before typing, and the trace says how many characters it cleared', async () => {
    const fake = formFake('2.50');
    const trace = await FlowEngine.run(cfg('{ id: amount_input, value: "7", clear: true }'), fake, FAST, { flow: 'f' });
    expect(fake.deletes).toEqual([4]); // "2.50".length — the step's `clear` reached the fill
    expect(fake.typed).toEqual(['7']);
    expect(fake.focused?.value).toBe('7');
    expect(trace).toContainEqual({ action: 'fill', detail: 'id:"amount_input" = 7 (cleared 4 characters first)' });
  });

  it('a fill on a field that never appears fails within the TAP budget, with the settle wording', async () => {
    const fake = formFake();
    const started = Date.now();
    await expect(
      FlowEngine.run(cfg('{ id: nope, value: "1" }'), fake, { ...FAST, tapTimeoutMs: 120 }, { flow: 'f' }),
    ).rejects.toThrow(/Timed out after 120ms waiting for element id:"nope" to appear/);
    expect(Date.now() - started).toBeLessThan(FAST.waitTimeoutMs); // not some other budget
    expect(fake.taps).toEqual([]);
  });

  it('dismissKeyboard presses AFTER the text landed, never before', async () => {
    const fake = formFake();
    fake.attachKeyboard(); // an Android fake: the dismissal is `back`
    const order: string[] = [];
    const typeText = fake.typeText.bind(fake);
    fake.typeText = async (t: string) => {
      order.push(`type:${t}`);
      return typeText(t);
    };
    fake.pressKey = async (k) => {
      order.push(`key:${k}`);
    };

    await FlowEngine.run(cfg('{ id: amount_input, value: "2.50", dismissKeyboard: true }'),
      fake,
      FAST, { flow: 'f' });

    // Dismissing first would close the keyboard the typing needs.
    expect(order).toEqual(['type:2.50', 'key:back']);
  });

  // The fill's mechanics (clear retries, verified typing, the masked-value
  // length rule, autofill/re-entry re-reads, per-platform keyboard dismissal)
  // are pinned in tests/interact/fill.test.ts. What stays here is the STEP:
  // the YAML reaching the fill, and the trace it writes.
  const appendBullets = (fake: ReturnType<typeof formFake>) => {
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
      if (fake.focused) fake.focused.value = (fake.focused.value ?? '') + '•'.repeat(text.length);
    };
  };

  it('typing onto a pre-filled masked field without clear is a legal APPEND — it passes, with a ⚠ fill warning', async () => {
    // The length rule cannot see content, so it cannot tell this from a correct
    // fill (finportal 2026-09-17: the backend said invalid_grant). The trace says it.
    const fake = formFake('•'.repeat(20));
    appendBullets(fake);
    const trace = await FlowEngine.run(cfg('{ id: amount_input, value: "hunter2-password" }'), fake, FAST, { flow: 'f' });
    expect(fake.focused?.value).toHaveLength(36);
    expect(trace).toContainEqual({
      action: '⚠ fill',
      detail: 'id:"amount_input": masked field already held 20 characters and clear is not set — typing APPENDS; pass clear: true to replace',
    });
  });

  it('a failing fill never presses the dismiss key', async () => {
    const fake = formFake('9.99');
    const keys: string[] = [];
    fake.pressKey = async (k) => {
      keys.push(k);
    };
    fake.typeText = async (text: string) => {
      fake.typed.push(text); // nothing lands
    };
    await expect(
      FlowEngine.run(cfg('{ id: amount_input, value: "12.34", dismissKeyboard: true }'), fake, FAST, { flow: 'f' }),
    ).rejects.toThrow(/typed 5 characters/);
    expect(keys).toEqual([]);
  });

  it('the ⚠ fill warning is in the trace even when dismissing the keyboard then throws', async () => {
    const fake = formFake('•'.repeat(20));
    // An Android fake (window state unknown → back): the in-tree model presses no key (stage B)
    fake.attachKeyboard();
    appendBullets(fake);
    fake.pressKey = async () => {
      throw new Error('idb ui key: timed out');
    };
    const error = await FlowEngine.run(cfg('{ id: amount_input, value: "hunter2-password", dismissKeyboard: true }'), fake, FAST, { flow: 'f' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FlowError);
    const { trace } = error as FlowError;
    expect(trace.map((t) => t.action)).toEqual(['flow f', '⚠ fill', '✗ fill id:"amount_input"']);
    expect(trace[1].detail).toContain('typing APPENDS');
  });

  // Measured 2026-09-17 (finportal): steps logged only on success, so the trace
  // ended on `fill: id:"login_username"` while the PASSWORD fill was failing.
  it('the FAILING step is named in the trace with a ✗ line', async () => {
    const fake = formFake('9.99');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
    };
    await expect(
      FlowEngine.run(cfg('{ id: amount_input, value: "12.34" }'), fake, FAST, { flow: 'f' }),
    ).rejects.toThrow(/✗ fill id:"amount_input".*failed — fill: typed 5 characters/s);
  });

  it('a failure inside a bare `branch` logs exactly ONE ✗ — the innermost step, not the branch too', async () => {
    const fake = formFake('9.99');
    fake.typeText = async (text: string) => {
      fake.typed.push(text);
    };
    const c = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - branch:
          - when: { element: { id: amount_input } }
            do:
              - fill: { id: amount_input, value: "12.34" }
`);
    const err = await FlowEngine.run(c, fake, FAST, { flow: 'f' }).then(() => undefined, (e: Error) => e);
    const crosses = (err?.message ?? '').split('\n').filter((l) => l.includes('✗'));
    expect(crosses).toHaveLength(1);
    expect(crosses[0]).toContain('✗ fill id:"amount_input"');
  });

  it('a failure swallowed by `optional` — even through a `branch` — logs `skipped`, never ✗', async () => {
    const fake = formFake('9.99');
    // A wait's timeout, not a fill that did not land: that one fails the flow
    // (the table below). This test is about the branch in between.
    const c = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - optional:
          - branch:
              - when: { element: { id: amount_input } }
                do:
                  - wait: { element: { id: nope }, timeout: 20ms }
`);
    const trace = await FlowEngine.run(c, fake, FAST, { flow: 'f' });
    expect(trace.some((t) => t.action.startsWith('✗'))).toBe(false);
    expect(trace).toContainEqual({ action: 'optional', detail: expect.stringMatching(/^skipped step \(Timed out after 20ms /) });
  });

  /**
   * One fact, one table: an `optional:` step is skipped "(not present)"
   * exactly when the interaction module threw ElementNotFoundError, and with
   * its own headline otherwise — every row is still skipped, none ✗.
   */
  describe('optional: — "(not present)" only when interact never found the element', () => {
    const optionalFlow = (inner: string) =>
      parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - optional:
          - ${inner}
`);
    const skipOf = async (fake: FakeAdapter, inner: string) => {
      const trace = await FlowEngine.run(optionalFlow(inner), fake, FAST, { flow: 'f' });
      expect(trace.some((t) => t.action.startsWith('✗'))).toBe(false);
      return trace.filter((t) => t.action === 'optional').map((t) => t.detail);
    };

    // Android lists the active window only: under a dialog the screen beneath was never seen, so the target is not
    // known absent — skipped with the presented headline, not "(not present)", and the flow runs on
    // (docs/bugs/2026-10-15-lab-android-scroll-until-strokes-the-presented-layer-over-its-target.md).
    it('an Android tap whose target is not in a tree listing a presented dialog alone: skipped with the presented headline, the flow continues', async () => {
      const raw = readFileSync(new URL('../fixtures/uiautomator-lab-alert-dim.xml', import.meta.url), 'utf8');
      const fake = new FakeAdapter({ dialog: parseDump(raw.slice(0, raw.lastIndexOf('>') + 1)) }, 'dialog');
      const trace = await FlowEngine.run(optionalFlow('tap: { id: lab.alert-dim.A }\n      - wait: { element: { text: Keep }, timeout: 200ms }'), fake, FAST, { flow: 'f' });
      expect(trace.some((t) => t.action.startsWith('✗'))).toBe(false);
      const skips = trace.filter((t) => t.action === 'optional').map((t) => t.detail);
      expect(skips).toHaveLength(1);
      expect(skips[0]).toMatch(/^skipped id:"lab\.alert-dim\.A" \(Timed out after \d+ms: element id:"lab\.alert-dim\.A" is not in the tree, which lists only the window presented on top .* a dialog is presented over it — close it first\)$/);
      expect(fake.taps).toEqual([]);
      expect(trace.some((t) => t.action.startsWith('wait'))).toBe(true);
    });

    // A window the dump does not mark (form-picker's fully expanded sheet): the presence check's ElementNotFoundError
    // carries the active-window hint (ui-tree/miss.ts#ACTIVE_WINDOW_HINT; pinned in
    // tests/adapters/android-presented-window.test.ts, resolvePresent on form-picker). It is absence, so the step is
    // skipped "(not present)" — with the hint after it, once: the interstitial may lie beneath a sheet the tree does
    // not list.
    const formPickerTree = (): UiNode => {
      const raw = readFileSync(new URL('../fixtures/uiautomator-lab-form-picker.xml', import.meta.url), 'utf8');
      return parseDump(raw.slice(0, raw.lastIndexOf('>') + 1));
    };
    const formPicker = (): FakeAdapter => new FakeAdapter({ sheet: formPickerTree() }, 'sheet');
    it('an Android tap whose target is not in a tree with no window marked presented: skipped (not present) with the active-window hint, nothing tapped', async () => {
      const fake = formPicker();
      expect(await skipOf(fake, 'tap: { id: lab.form-picker.name }')).toEqual([`skipped id:"lab.form-picker.name" (not present) (${ACTIVE_WINDOW_HINT})`]);
      expect(fake.taps).toEqual([]);
    });

    it('…and so is a nested fill and scroll_until whose target the uiautomator tree never held', async () => {
      expect(await skipOf(formPicker(), 'fill: { id: lab.form-picker.nope, value: "1" }')).toEqual([`skipped step (not present) (${ACTIVE_WINDOW_HINT})`]);
      expect(await skipOf(formPicker(), 'scroll_until: { element: { id: lab.form-picker.nope }, maxSwipes: 1 }')).toEqual([`skipped step (not present) (${ACTIVE_WINDOW_HINT})`]);
    });

    // The window manager's word (ADR 0018, "Android's window by the window manager's word"): asked after the wait, it
    // types form-picker's sheet a Dialog's window, so a flow's `wait:` and an optional step's skip say the presented
    // remedy instead of the hint.
    it('with the window manager\'s word that the sheet is a Dialog\'s window: a skipped wait: and tap say the presented remedy, no hint', async () => {
      const stacked = (): FakeAdapter => {
        const fake = formPicker();
        fake.focusedWindow = async () => ({ of: 'stacked', frame: { x: 0, y: 0, width: 1080, height: 2220 }, screen: { width: 1080, height: 2220 } });
        return fake;
      };
      const [wait] = await skipOf(stacked(), 'wait: { element: { id: lab.form-picker.name }, timeout: 50ms }');
      // The sheet holds its own list: the name may be a row of it not laid out yet, so the scroll is said first.
      expect(wait).toContain('(the tree lists only the window on top: scroll_until it in that window\'s own list first; if it is not there, a sheet or modal is presented over it — close it first)');
      expect(wait).not.toContain(ACTIVE_WINDOW_HINT);
      const [tap] = await skipOf(stacked(), 'tap: { id: lab.form-picker.name }');
      expect(tap).toMatch(/is not in the tree, which lists only the window presented on top .* — scroll_until it in that window's own list first; if it is not there, a sheet or modal is presented over it — close it first/);
      expect(tap).not.toContain(ACTIVE_WINDOW_HINT);
    });

    // A presented layer listed alone is no absence (ui-tree/miss.ts#missSawScreen, A150): nobody saw the screen beneath,
    // so scroll_until's bound there is a plain Error and its skip is the stop's own line, the note inside it once.
    // Before A150 it was ElementNotFoundError: `skipped step (not present) (a sheet or modal is presented over it, …)`.
    it('an optional scroll_until bound on the window typed stacked: skipped with its own line, never "(not present)"', async () => {
      const fake = formPicker();
      fake.focusedWindow = async () => ({ of: 'stacked', frame: { x: 0, y: 0, width: 1080, height: 2220 }, screen: { width: 1080, height: 2220 } });
      expect(await skipOf(fake, 'scroll_until: { element: { id: lab.form-picker.nope }, maxSwipes: 1 }')).toEqual([
        'skipped step (scroll_until id:"lab.form-picker.nope" failed after 1 swipe (maxSwipes) — element never appeared in the tree (a sheet or modal is presented over it, and the tree lists only that window — close it first))',
      ]);
    });

    // The window manager is asked for every wait with a target, bare or not (A150, ui-tree/miss.ts#missOf decides what
    // its word changes): a bare decor it types `stacked` is a presented layer with nothing of its own — "close it
    // first", as tap and assert say there — and the optional wait's skip carries that note once after its headline.
    // Before A150 the window manager was not asked and the skip was the headline alone.
    it('a wait: whose every read was bare, the window typed stacked: the presented note after the headline, the window manager asked once', async () => {
      const bare = parseDump(`<?xml version='1.0' ?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="p" content-desc="" clickable="false" bounds="[0,0][1080,2220]" /></hierarchy>`);
      const fake = new FakeAdapter({ s: bare }, 's');
      const asked: number[] = [];
      fake.focusedWindow = async () => (asked.push(1), { of: 'stacked', frame: { x: 0, y: 0, width: 1080, height: 2220 }, screen: { width: 1080, height: 2220 } });
      const [wait] = await skipOf(fake, 'wait: { element: { id: lab.nothing }, timeout: 50ms }');
      expect(wait).toBe(
        'skipped step (Timed out after 50ms waiting for element id:"lab.nothing" (a sheet or modal is presented over it, and the tree lists only that window — close it first))',
      );
      expect(asked).toHaveLength(1);
    });

    // A target matched only at 0×0 is absence too ("(not present)"), and the skip says what the wait's message says
    // beneath it (ui-tree/miss.ts's zero-area note): it may be scrolled off — scroll_until it first.
    it('an optional tap whose target matched only 0×0 nodes: skipped (not present) with the zero-area note after it', async () => {
      resetLayout();
      const fake = new FakeAdapter({ s: screen(node({ identifier: 'ghost', rect: { x: 0, y: 0, width: 0, height: 0 } })) }, 's');
      expect(await skipOf(fake, 'tap: { id: ghost }')).toEqual([
        'skipped id:"ghost" (not present) (it matched only 0×0 nodes (scrolled off screen, or collapsed) — if it is in a scroll view, scroll_until it first)',
      ]);
      expect(fake.taps).toEqual([]);
    });

    it('…not on a tree listing every window', async () => {
      const { activeWindowOnly: _, ...everyWindow } = formPickerTree();
      expect(await skipOf(new FakeAdapter({ sheet: everyWindow }, 'sheet'), 'tap: { id: lab.form-picker.name }')).toEqual(['skipped id:"lab.form-picker.name" (not present)']);
    });

    it('an optional wait: on an element the uiautomator tree never held: skipped with its headline and the hint after it, once', async () => {
      expect(await skipOf(formPicker(), 'wait: { element: { id: lab.form-picker.name }, timeout: 20ms }')).toEqual([
        `skipped step (Timed out after 20ms waiting for element id:"lab.form-picker.name" (${ACTIVE_WINDOW_HINT}))`,
      ]);
    });

    it('a wait: on an element beneath a dialog the tree lists alone says the presented remedy beneath its headline, as the tap does', async () => {
      const raw = readFileSync(new URL('../fixtures/uiautomator-lab-alert-dim.xml', import.meta.url), 'utf8');
      const fake = new FakeAdapter({ dialog: parseDump(raw.slice(0, raw.lastIndexOf('>') + 1)) }, 'dialog');
      const flow = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - wait: { element: { id: lab.alert-dim.A }, timeout: 20ms }
`);
      const error = (await FlowEngine.run(flow, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error.message.split('\n').slice(0, 2)).toEqual([
        'Timed out after 20ms waiting for element id:"lab.alert-dim.A"',
        '  (a dialog is presented over it, and the tree lists only that window — close it first)',
      ]);
    });

    it('a flow\'s wait: on an element a uiautomator tree never held says the hint beneath its headline; on a tree listing every window, nothing', async () => {
      const waitFlow = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - wait: { element: { id: lab.form-picker.name }, timeout: 20ms }
`);
      const headlineOf = async (fake: FakeAdapter): Promise<string[]> => {
        const error = (await FlowEngine.run(waitFlow, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
        expect(error).toBeInstanceOf(FlowError);
        return error.message.split('\n').slice(0, 2);
      };
      expect(await headlineOf(formPicker())).toEqual(['Timed out after 20ms waiting for element id:"lab.form-picker.name"', `  (${ACTIVE_WINDOW_HINT})`]);
      const { activeWindowOnly: _, ...everyWindow } = formPickerTree();
      expect(await headlineOf(new FakeAdapter({ sheet: everyWindow }, 'sheet'))).toEqual(['Timed out after 20ms waiting for element id:"lab.form-picker.name"', '']);
    });

    it('a fill whose field is ABSENT: skipped step (not present), nothing typed', async () => {
      const fake = formFake();
      expect(await skipOf(fake, 'fill: { id: nope, value: "1" }')).toEqual(['skipped step (not present)']);
      expect(fake.taps).toEqual([]);
      expect(fake.typed).toEqual([]);
    });

    // Owner's decision: a fill that failed on its VALUE fails the flow, like a
    // tap refused on a present element — a half-typed login must not run on.
    const notSkipped = async (fake: FakeAdapter, inner: string) => {
      const error = (await FlowEngine.run(optionalFlow(`${inner}\n      - tap: { id: submit_button }`), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.trace.some((t) => t.action === 'optional')).toBe(false);
      return error;
    };

    it('a fill whose field is FOUND but the text does not land: fails the flow — one ✗ saying its value did not land, no skip line', async () => {
      const fake = formFake('9.99');
      fake.typeText = async (text: string) => {
        fake.typed.push(text);
      };
      const error = await notSkipped(fake, 'fill: { id: amount_input, value: "12.34" }');
      expect(error.trace.slice(1)).toEqual([
        {
          action: '✗ fill id:"amount_input"',
          detail:
            'failed — optional step not skipped: its field is present, but its value did not land — ' +
            'fill: typed 5 characters but the field shows 4 — the field did not change: the typing did not reach it, or the field refused it (content withheld from this error)',
        },
      ]);
      expect(fake.taps).toEqual(['amount_input']); // never the step after it
    });

    // docs/bugs/2026-10-09-android-fill-into-a-field-that-drops-everything-
    // reads-exposes-no-value.md (F-1.1): the EMPTY field (null value) that
    // dropped every character read "exposes no value" and the flow went on.
    it('a fill into an EMPTY field that drops every character: fails the flow — shows 0, its value did not land', async () => {
      const fake = formFake(null);
      fake.typeText = async (text: string) => {
        fake.typed.push(text);
      };
      const error = await notSkipped(fake, 'fill: { id: amount_input, value: "abc" }');
      expect(error.trace.slice(1)).toEqual([
        {
          action: '✗ fill id:"amount_input"',
          detail:
            'failed — optional step not skipped: its field is present, but its value did not land — ' +
            'fill: typed 3 characters but the field shows 0 — the field did not change: the typing did not reach it, or the field refused it (content withheld from this error)',
        },
      ]);
    });

    it('a fill whose clear leaves text twice: fails the flow — its value did not land', async () => {
      const fake = formFake('9.99');
      fake.clearText = async (count: number) => {
        fake.deletes.push(count);
        if (fake.focused) fake.focused.value = (fake.focused.value ?? '').slice(0, -1); // one character per round
      };
      const error = await notSkipped(fake, 'fill: { id: amount_input, value: "1", clear: true }');
      expect(error.message).toMatch(/^optional step not skipped: its field is present, but its value did not land — fill: field still shows /);
      expect(fake.typed).toEqual([]);
    });

    it('a fill whose re-read fails after the focus tap: fails the flow — its value did not land', async () => {
      const fake = formFake('');
      const real = fake.uiTree.bind(fake);
      fake.uiTree = async () => {
        if (fake.taps.length > 0) throw new Error('device offline');
        return real();
      };
      const error = await notSkipped(fake, 'fill: { id: amount_input, value: "1" }');
      expect(error.message).toMatch(/^optional step not skipped: its field is present, but its value did not land — fill: could not re-read id:"amount_input" after focusing it — last UI tree read failed: device offline/);
    });

    it('a fill REFUSED for a control character (nothing tapped): fails the flow — its value was refused', async () => {
      const fake = formFake();
      const error = await notSkipped(fake, 'fill: { id: amount_input, value: "1\\n2" }');
      expect(error.trace.filter((t) => t.action.startsWith('✗'))).toEqual([
        {
          action: '✗ fill id:"amount_input"',
          detail: expect.stringMatching(
            /^failed — optional step not skipped: averi refused its value before anything was typed — cannot type U\+000A \("\\n", a control character\): it is a key, not text/,
          ) as string,
        },
      ]);
      expect(fake.taps).toEqual([]);
      expect(fake.typed).toEqual([]);
    });

    it('a type: holding a control character inside optional: is still skipped with its refusal (only a fill is marked)', async () => {
      const fake = formFake();
      const [detail] = await skipOf(fake, 'type: { value: "1\\n2" }');
      expect(detail).toMatch(/^skipped step \(cannot type U\+000A/);
    });

    it('a wait that times out is skipped with its own timeout, which names what it waited for', async () => {
      const fake = formFake();
      const [detail] = await skipOf(fake, 'wait: { element: { id: nope }, timeout: 20ms }');
      expect(detail).toMatch(/^skipped step \(Timed out after 20ms waiting for /);
    });

    it('a branch whose arms never match is skipped with its own timeout, which names the conditions', async () => {
      const fake = formFake();
      const [detail] = await skipOf(fake, 'branch: [ { when: { element: { id: nope } }, do: [ { tap: { id: submit_button } } ] } ]');
      expect(detail).toBe(`skipped step (Timed out after ${FAST.waitTimeoutMs}ms waiting for any branch condition (element id:"nope"))`);
      expect(fake.taps).toEqual([]);
    });

    it('a scroll_until whose element never appears in any read: skipped step (not present)', async () => {
      const fake = formFake();
      expect(await skipOf(fake, 'scroll_until: { element: { id: nope }, maxSwipes: 2 }')).toEqual(['skipped step (not present)']);
    });

    it('a scroll_until whose element is absent under a soft keyboard covering the whole screen: still skipped (not present), no swipe', async () => {
      const fake = formFake();
      fake.attachKeyboard({ state: 'shown', frame: { x: 0, y: 0, width: 1000, height: 2000 } }, 'shown');
      expect(await skipOf(fake, 'scroll_until: { element: { id: nope }, maxSwipes: 2 }')).toEqual(['skipped step (not present)']);
      expect(fake.swipes).toEqual([]);
    });

    // Owner's decision: a refusal on a PRESENT element is never skipped.
    it('a tap on an element BELOW THE FOLD is not (not present): it was found — the off-screen refusal fails the flow, not skipped, nothing tapped', async () => {
      const fake = formFake();
      fake.live().children.push(node({ role: 'button', identifier: 'promo_close', rect: { x: 40, y: 2100, width: 100, height: 40 } })); // below the 1000x2000 screen
      const error = (await FlowEngine.run(optionalFlow('tap: { id: promo_close }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.trace.slice(1)).toEqual([
        {
          action: '✗ tap id:"promo_close"',
          detail:
            'failed — optional step not skipped: its element is present, but the tap was refused — ' +
            'id:"promo_close" is off screen at (90,2120) on a 1000x2000 screen (rect 40,2100 100x40) — scroll_until it first; nothing was tapped',
        },
      ]);
      expect(fake.taps).toEqual([]);
    });

    // Owner decision
    // (docs/bugs/2026-10-09-android-tap-on-a-sliver-at-scroll-container-edge-reports-tapped-and-does-nothing.md): a
    // target cut to a sliver by its scroll container's edge is a refusal on a present element — terminal in an
    // optional:.
    it('a tap on an element cut to a sliver at its scroll container\'s edge: refused, the flow fails — not skipped, nothing tapped', async () => {
      const fake = formFake();
      const toggle = node({ role: 'container', identifier: 'details_toggle', rect: { x: 40, y: 1950, width: 900, height: 50 }, children: [node({ role: 'button', rect: { x: 40, y: 1962, width: 900, height: 38 } })] });
      fake.live().children.push(node({ role: 'container', clipsDescendants: true, rect: { x: 0, y: 200, width: 1000, height: 1800 }, children: [toggle] }));
      const error = (await FlowEngine.run(optionalFlow('tap: { id: details_toggle }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.trace.slice(1)).toEqual([
        {
          action: '✗ tap id:"details_toggle"',
          detail:
            'failed — optional step not skipped: its element is present, but the tap was refused — ' +
            'id:"details_toggle" is cut at its scroll container\'s bottom edge (container 0,200 1000x1800); only a 900x50 part of it shows, ' +
            '50 deep across that edge, under the 60 a tap needs — scroll_until it first' +
            ' (if it is whole and only its own content runs to that edge, no scroll shows more: tap a child of it that lies clear of that edge, or tap by coordinates); nothing was tapped',
        },
      ]);
      expect(fake.taps).toEqual([]);
    });

    // A button pinned under iOS's status bar (centre in the band) is an OffScreenRefusal on
    // a present element — terminal in an optional:, the owner's safe direction — and its remedy offers no scroll_until.
    it('a tap on an element pinned under iOS\'s status bar: refused, the flow fails — not skipped, nothing tapped — and the line says it is pinned', async () => {
      const fake = formFake();
      fake.platform = 'ios';
      fake.keyboard = undefined;
      fake.viewportSize = { width: 1000, height: 2000, statusBand: 62 };
      fake.live().children.push(node({ role: 'button', identifier: 'promo_close', rect: { x: 900, y: 10, width: 80, height: 40 } })); // centre (940,30)
      const error = (await FlowEngine.run(optionalFlow('tap: { id: promo_close }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.trace.slice(1)).toEqual([
        {
          action: '✗ tap id:"promo_close"',
          detail:
            'failed — optional step not skipped: its element is present, but the tap was refused — ' +
            'id:"promo_close" is under the status bar at (940,30), in the top 62 of the screen (tree units), where a tap goes to the status bar (rect 900,10 80x40) — ' +
            'it lies in no scroll view, so no scroll moves it out: it is pinned under the status bar (a layout that does not keep clear of it?) — fix the layout, or tap something else; nothing was tapped',
        },
      ]);
      expect(fake.taps).toEqual([]);
    });

    it('a tap on a DEAD device is not (not present): the skip carries the read error, so it never reads as a slow screen', async () => {
      const fake = formFake();
      fake.uiTree = async () => {
        throw new Error('device offline');
      };
      expect(await skipOf(fake, 'tap: { id: promo_close }')).toEqual([
        `skipped id:"promo_close" (Timed out after ${FAST.optionalTimeoutMs}ms waiting for element id:"promo_close" to appear ` +
          '(last UI tree read failed: device offline))',
      ]);
    });

    // A165: a skip line quotes the read error's first line; its later lines (the advice) are said once per reply,
    // on a line of their own right after the first quote — never once per skip.
    it('a read error\'s later lines: one `↳ read error` line after the first skip that quotes it, none after the second', async () => {
      const fake = formFake();
      fake.uiTree = async () => {
        throw new Error('device offline\nReconnect it: adb reconnect;\n  then retry');
      };
      const trace = await FlowEngine.run(optionalFlow('tap: { id: promo_close }\n      - optional:\n          - tap: { id: promo_later }'), fake, FAST, { flow: 'f' });
      const timedOut = (id: string) =>
        `skipped id:"${id}" (Timed out after ${FAST.optionalTimeoutMs}ms waiting for element id:"${id}" to appear (last UI tree read failed: device offline))`;
      expect(trace.slice(1)).toEqual([
        { action: 'optional', detail: timedOut('promo_close') },
        { action: '↳ read error', detail: 'Reconnect it: adb reconnect; then retry' },
        { action: 'optional', detail: timedOut('promo_later') },
        { action: 'flow f', detail: 'done' },
      ]);
    });

    it('…and none in a failing flow whose error says the read error whole beneath its headline: said once, there', async () => {
      const fake = formFake();
      fake.uiTree = async () => {
        throw new Error('device offline\nReconnect it: adb reconnect');
      };
      const flow = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - optional:
          - tap: { id: promo_close }
      - wait: { element: { id: home }, timeout: 50ms }
`);
      const error = (await FlowEngine.run(flow, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.message).toMatch(/^Timed out after 50ms waiting for element id:"home"\n {2}\(last UI tree read failed: device offline\n {3}Reconnect it: adb reconnect\)\n/);
      expect(error.message.match(/Reconnect it/g)).toHaveLength(1);
      expect(error.trace.map((t) => t.action)).not.toContain('↳ read error');
    });

    it('…and a flow `assert:` whose detail quotes the read error says the advice once after its FAIL lines', async () => {
      const fake = formFake();
      fake.uiTree = async () => {
        throw new Error('device offline\nReconnect it: adb reconnect');
      };
      const flow = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - assert: [{ element: { id: home }, timeout: 50ms }, { element: { id: menu }, timeout: 50ms }]
`);
      const error = (await FlowEngine.run(flow, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.trace.slice(1, 4).map((t) => t.action)).toEqual(['assert FAIL', 'assert FAIL', '↳ read error']);
      expect(error.message.match(/Reconnect it/g)).toHaveLength(1);
    });

    // The review's probes of A165: the advice rides on the error as data (ui-tree/miss.ts#UnreadError), and the failing
    // run's error drops the trace's line only when it carries the very same words — never by a substring of its text.
    const failingAfterOptional = (optional: string, wait: string) =>
      parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - optional:
          - ${optional}
      - type: { value: x }
      - wait: ${wait}
`);

    it('advice of runs of spaces: an optional tap, then a wait failing on the same read error — said once, beneath the wait', async () => {
      const fake = formFake();
      fake.uiTree = async () => {
        throw new Error('device offline\nUse  adb  reconnect');
      };
      const flow = failingAfterOptional('tap: { id: promo_close }', '{ element: { id: home }, timeout: 50ms }');
      const error = (await FlowEngine.run(flow, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.message).toMatch(/^Timed out after 50ms waiting for element id:"home"\n {2}\(last UI tree read failed: device offline\n {3}Use {2}adb {2}reconnect\)\n/);
      expect(error.message.match(/adb {2}reconnect/g)).toHaveLength(1);
      expect(error.trace.map((t) => t.action)).not.toContain('↳ read error');
    });

    it('advice that the failing wait\'s own words hold ("home"), on a wait whose reads came back: kept in the trace, said once', async () => {
      const fake = formFake();
      let offline = true;
      const read = fake.uiTree.bind(fake);
      fake.uiTree = async () => {
        if (offline) throw new Error('device offline\nhome');
        return read();
      };
      // The `type:` step between the two reads no tree: the device comes back with its keystrokes.
      const typeText = fake.typeText.bind(fake);
      fake.typeText = async (text: string) => {
        offline = false;
        return typeText(text);
      };
      const flow = failingAfterOptional('tap: { id: promo_close }', '{ element: { id: home }, timeout: 50ms }');
      const error = (await FlowEngine.run(flow, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.message).toMatch(/^Timed out after 50ms waiting for element id:"home"\n\nSteps that ran before the failure:\n/);
      expect(error.message.split('\n\n')[0]).not.toContain('last UI tree read failed');
      expect(error.trace).toContainEqual({ action: '↳ read error', detail: 'home' });
      expect(error.message.match(/↳ read error: home/g)).toHaveLength(1);
    });

    it('an optional scroll_until on a read error with advice: skipped on its one line, the advice on one `↳` line', async () => {
      const fake = formFake();
      fake.uiTree = async () => {
        throw new Error('device offline\nReconnect it: adb reconnect');
      };
      const trace = await FlowEngine.run(optionalFlow('scroll_until: { element: { id: promo }, maxSwipes: 1, timeout: 50ms }'), fake, FAST, { flow: 'f' });
      const skip = trace.filter((t) => t.action === 'optional');
      expect(skip).toHaveLength(1);
      expect(skip[0].detail).toMatch(/^skipped step \(scroll_until id:"promo" failed .* — no UI tree read succeeded, .* — last UI tree read failed: device offline\)$/);
      expect(trace.filter((t) => t.action === '↳ read error')).toEqual([{ action: '↳ read error', detail: 'Reconnect it: adb reconnect' }]);
      expect(trace.slice(1).map((t) => t.action)).toEqual(['optional', '↳ read error', 'flow f']);
    });

    it('…and a failing scroll_until says the advice once, on the last line of its own error', async () => {
      const fake = formFake();
      fake.uiTree = async () => {
        throw new Error('device offline\nReconnect it: adb reconnect');
      };
      const flow = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - scroll_until: { element: { id: promo }, maxSwipes: 1, timeout: 50ms }
`);
      const error = (await FlowEngine.run(flow, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.message.split('\n')[1]).toBe('↳ read error: Reconnect it: adb reconnect');
      expect(error.message.match(/Reconnect it/g)).toHaveLength(1);
    });

    // A fill whose re-read after the focus tap fails: its sentence quotes the read error's first line, and the advice
    // goes beneath it once, carried (interact/fill.ts#FillValueFailure's cause, ui-tree/miss.ts#withReadAdvice).
    const deadThenFill = (fake: FakeAdapter, error: string) => {
      // Dead for the optional skip; alive from the `type:` step (it reads no tree) until the fill's focus tap.
      let phase: 'dead' | 'alive' = 'dead';
      const real = fake.uiTree.bind(fake);
      fake.uiTree = async () => {
        if (phase === 'dead' || fake.taps.length > 0) throw new Error(error);
        return real();
      };
      const typeText = fake.typeText.bind(fake);
      fake.typeText = async (text: string) => {
        phase = 'alive';
        return typeText(text);
      };
    };
    const fillAfterOptional = (value: string) =>
      parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - optional:
          - tap: { id: promo_close }
      - type: { value: x }
      - fill: { id: amount_input, value: "${value}" }
`);

    it('a fill whose re-read fails, after an optional skip advised the same read error: its first line quoted, the advice said once', async () => {
      const fake = formFake('');
      deadThenFill(fake, 'device offline\nReconnect it: adb reconnect');
      const error = (await FlowEngine.run(fillAfterOptional('1'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      const [sentence, beneath] = error.message.split('\n');
      expect(sentence).toBe(
        'fill: could not re-read id:"amount_input" after focusing it — last UI tree read failed: device offline. The field was tapped and may hold partial text; ' +
          'check the device is still online (adb devices / xcrun simctl list), then retry with clear: true so the field is reset',
      );
      expect(beneath).toBe('↳ read error: Reconnect it: adb reconnect');
      expect(error.message.match(/Reconnect it/g)).toHaveLength(1);
      expect(error.trace.map((t) => t.action)).not.toContain('↳ read error');
    });

    it('an advice advised before a secret resolved: the failing run\'s trace and message say it redacted, and once', async () => {
      const fake = formFake('');
      deadThenFill(fake, 'device offline\nhunter2secret was the last key');
      const error = (await FlowEngine.run(fillAfterOptional('${TEST_PASSWORD}'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.message).not.toContain('hunter2secret');
      expect(JSON.stringify(error.trace)).not.toContain('hunter2secret');
      expect(error.message.match(/was the last key/g)).toHaveLength(1);
      expect(error.trace.map((t) => t.action)).not.toContain('↳ read error');
    });

    it('…and a run that passes returns its trace redacted with the secrets it resolved after the line was logged', async () => {
      const fake = formFake('');
      // Dead for the optional skip only: alive from the `type:` step on, so the fill lands.
      let dead = true;
      const real = fake.uiTree.bind(fake);
      fake.uiTree = async () => {
        if (dead) throw new Error('device offline\nhunter2secret was the last key');
        return real();
      };
      const typeText = fake.typeText.bind(fake);
      fake.typeText = async (text: string) => {
        dead = false;
        return typeText(text);
      };
      const trace = await FlowEngine.run(fillAfterOptional('${TEST_PASSWORD}'), fake, FAST, { flow: 'f' });
      expect(trace).toContainEqual({ action: '↳ read error', detail: '*** was the last key' });
      expect(JSON.stringify(trace)).not.toContain('hunter2secret');
    });

    // A CONFIG refusal is not an absent interstitial. Skipped, an empty secret
    // inside `optional:` would let the flow run on with the login half-typed;
    // it fails the flow with its own refusal, the ✗ on the step that raised
    // it, and no skip line.
    describe('a config refusal inside optional: fails the flow, never skipped', () => {
      const credentialFlow = (inner: string) =>
        parseConfig(`
app: { android: { package: md.bank.app } }
credentials:
  pin: ""
flows:
  f:
    steps:
      - optional:
          - ${inner}
`);
      it.each([
        ['an empty $credential in a fill', 'fill: { id: amount_input, value: $pin }', '✗ fill id:"amount_input"', 'Credential "$pin" is empty (declared as "" under credentials:)'],
        ['a type_pin value with no digits', 'type_pin: { value: "abc" }', '✗ type_pin', 'type_pin "abc" has no digits'],
        ['an undeclared credential', 'type: { value: $nope }', '✗ type', 'Unknown credential "$nope"'],
        ['an unset variable', 'type: { value: "\${AVERI_TEST_UNSET}" }', '✗ type', 'Environment variable AVERI_TEST_UNSET is not set'],
      ])('%s', async (_name, inner, failedLine, refusal) => {
        const fake = formFake();
        const error = await FlowEngine.run(credentialFlow(inner), fake, FAST, { flow: 'f' }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(FlowError);
        expect((error as Error).message).toContain(refusal);
        const trace = (error as FlowError).trace;
        expect(trace.filter((t) => t.action.startsWith('✗'))).toEqual([
          { action: failedLine, detail: expect.stringContaining(refusal) as string },
        ]);
        expect(trace.some((t) => t.action === 'optional')).toBe(false);
        expect(fake.typed).toEqual([]);
      });
    });

    // A failure after the element was found stays another error. The tap's own
    // resolution never saw it, but the presence check did — so the skip quotes
    // the tap. A platform override's tap is the same probed tap, so it says the same.
    it.each([
      ['a tap', 'tap: { id: submit_button }'],
      ['a platform override\'s tap', 'android: { tap: { id: submit_button } }'],
    ])('%s SIGHTED by the presence check that then leaves for the whole tap budget: the tap\'s timeout, not (not present)', async (_, inner) => {
      const fake = formFake();
      const real = fake.uiTree.bind(fake);
      let reads = 0;
      fake.uiTree = async () => {
        const tree = await real();
        if (reads++ > 0) tree.children = tree.children?.filter((c) => c.identifier !== 'submit_button');
        return tree;
      };
      expect(await skipOf(fake, inner)).toEqual([
        `skipped id:"submit_button" (Timed out after ${FAST.tapTimeoutMs}ms waiting for element id:"submit_button" to appear)`,
      ]);
      expect(fake.taps).toEqual([]);
    });
  });

  describe('stepSummary — the ✗ line names the step and its selector, never a value', () => {
    const cases: [Step, string][] = [
      [{ tap: { id: 'pay', timeout: '5s' } }, 'tap id:"pay"'],
      [{ tap: { role: 'button', label: 'Pay' } }, 'tap role:"button" label:"Pay"'],
      [{ fill: { id: 'pw', value: 'hunter2', clear: true } }, 'fill id:"pw"'],
      [{ fill: { role: 'textfield', value: 'hunter2' } }, 'fill role:"textfield"'],
      [{ wait: { element: { id: 'home' }, timeout: '20s' } }, 'wait id:"home"'],
      [{ wait: { state: 'logged_in' } }, 'wait state:"logged_in"'],
      [{ scroll_until: { element: { id: 'row_9' } } }, 'scroll_until id:"row_9"'],
      [{ type: { value: 'hunter2' } }, 'type'],
      [{ type_pin: { value: '1234' } }, 'type_pin'],
      [{ swipe: { direction: 'up' } }, 'swipe up'],
      [{ launch: {} }, 'launch'],
      [{ ios: { tap: { id: 'ios_only' } } }, 'tap id:"ios_only"'],
    ];
    for (const [step, want] of cases) {
      it(`${JSON.stringify(step)} → ${want}`, () => {
        const got = stepSummary(step, 'ios');
        expect(got).toBe(want);
        expect(got).not.toContain('hunter2');
        expect(got).not.toContain('1234');
      });
    }
  });

  it('a type: step holding a control character is refused before anything is typed (interact/type-text.ts)', async () => {
    const c = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - type: { value: "a\\nb" }
`);
    const fake = formFake();
    await expect(FlowEngine.run(c, fake, FAST, { flow: 'f' })).rejects.toThrow('cannot type U+000A');
    expect(fake.typed).toEqual([]);
  });

  // D43a (ADR 0037): a character the adapter cannot type is refused the same way, before anything is typed — and,
  // as the control character's refusal, it fails the flow (a type: is not marked; its plain error ends the run).
  it('a type: step holding a character the adapter cannot type is refused before anything is typed', async () => {
    const c = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - type: { value: "heslo-Š-123" }
`);
    const fake = formFake();
    const run = FlowEngine.run(c, fake, FAST, { flow: 'f' });
    await expect(run).rejects.toThrow("cannot type U+0160 'Š'");
    await expect(run).rejects.toThrow(expect.objectContaining({ message: expect.not.stringContaining('heslo') }));
    expect(fake.typed).toEqual([]);
    expect(fake.taps).toEqual([]);
  });

  it('a fill: step holding a character the adapter cannot type is refused before the field is tapped', async () => {
    const c = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - fill: { id: amount_input, value: "Šťastný" }
`);
    const fake = formFake();
    await expect(FlowEngine.run(c, fake, FAST, { flow: 'f' })).rejects.toThrow("cannot type U+0160 'Š'");
    expect(fake.typed).toEqual([]);
    expect(fake.taps).toEqual([]);
  });

  // D43 (ADR 0037's D43 amendment): over an adapter that types it (WDA_TYPEABLE), the same steps type the value.
  it('over WDA\'s set, a type: and a fill: step with Šťastný are typed, not refused', async () => {
    const c = parseConfig(`
app: { ios: { bundleId: md.bank.app } }
flows:
  f:
    steps:
      - fill: { id: amount_input, value: "Jan Šťastný" }
      - type: { value: " O’Brien" }
`);
    const fake = formFake();
    fake.platform = 'ios';
    fake.typeable = WDA_TYPEABLE;
    await FlowEngine.run(c, fake, FAST, { flow: 'f' });
    expect(fake.typed).toEqual(['Jan Šťastný', ' O’Brien']);
  });

  it('redacts credential values in the fill trace', async () => {
    const cfgSecret = parseConfig(`
app: { android: { package: md.bank.app } }
credentials:
  pin: \${TEST_PIN}
flows:
  f:
    steps:
      - fill: { id: amount_input, value: $pin }
`);
    const fake = formFake();
    const trace = await FlowEngine.run(cfgSecret, fake, { ...FAST, env: { TEST_PIN: '4321' } }, { flow: 'f' });
    expect(JSON.stringify(trace)).not.toContain('4321');
    expect(trace).toContainEqual({ action: 'fill', detail: 'id:"amount_input" = ***' });
  });

  // docs/bugs/2026-10-07-ios-fill-empty-value-fails-in-idb.md:
  // "" is typed as a no-op on both platforms, so a credential whose
  // variable is set but EMPTY (`TEST_PIN=` in .env.averi) must fail the step
  // before the device is touched — it would otherwise pass as `***` and the
  // bank would reject it one screen later. A literal "" is a different thing:
  // a clear, or a focus without typing, and stays a passing step.
  it('a credential whose variable is set but empty fails the fill before the field is tapped', async () => {
    const cfgSecret = parseConfig(`
app: { android: { package: md.bank.app } }
credentials:
  pin: \${TEST_PIN}
flows:
  f:
    steps:
      - fill: { id: amount_input, value: $pin, clear: true }
`);
    const fake = formFake();
    await expect(FlowEngine.run(cfgSecret, fake, { ...FAST, env: { TEST_PIN: '' } }, { flow: 'f' })).rejects.toThrow(
      /TEST_PIN is set but empty \(needed for credential "pin"\)/,
    );
    expect(fake.taps).toEqual([]);
    expect(fake.typed).toEqual([]);
  });

  // A credential DECLARED as "" never meets the variable check: unrefused, it
  // would be typed as nothing and the fill pass as `***`. Refused before the
  // field is tapped, like the empty variable above.
  it('a credential declared as "" fails the fill before the field is tapped', async () => {
    const cfgSecret = parseConfig(`
app: { android: { package: md.bank.app } }
credentials:
  pin: ""
flows:
  f:
    steps:
      - fill: { id: amount_input, value: $pin }
`);
    const fake = formFake();
    await expect(FlowEngine.run(cfgSecret, fake, FAST, { flow: 'f' })).rejects.toThrow(
      'Credential "$pin" is empty (declared as "" under credentials:)',
    );
    expect(fake.taps).toEqual([]);
    expect(fake.typed).toEqual([]);
  });

  it('a literal value: "" is not a credential: with clear it clears the field and the step passes', async () => {
    const cfgLiteral = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - fill: { id: amount_input, value: "", clear: true }
`);
    const fake = formFake('9.99');
    const trace = await FlowEngine.run(cfgLiteral, fake, FAST, { flow: 'f' });
    expect(fake.taps).toEqual(['amount_input']);
    expect(fake.deletes).toEqual([4]); // "9.99".length
    expect(trace).toContainEqual({ action: 'fill', detail: 'id:"amount_input" =  (cleared 4 characters first)' });
  });

  // docs/bugs/2026-10-08-ios-fill-unverified-reports-filled-and-cleared.md:
  // `fill: text:"Value*" = 7.25 (cleared)` was printed from the step's
  // `clear`, on a label node no read-back could see.
  describe('the measured iOS idb floating label (2026-10-08)', () => {
    const iosCfg = (fill: string) =>
      parseConfig(`
app: { ios: { bundleId: sk.finportal.myport } }
flows:
  f:
    steps:
      - fill: ${fill}
`);

    it('a floated label: the fill line is ⚠, says NOT verified and that no delete was sent, and a ⚠ line names the input', async () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
      const trace = await FlowEngine.run(iosCfg('{ text: "IBAN*", value: "DE89370400440532013000", clear: true }'), fake, FAST, { flow: 'f' });
      expect(trace).toContainEqual({
        action: '⚠ fill',
        detail:
          'text:"IBAN*": the matched node is role text, not a textfield — typing goes wherever the focus tap left the focus; ' +
          'the nearest input is textfield id:"TextFieldWithComponentStyle" at 26,366 350x30 — ' +
          'select the input itself (role:textfield with its id:, or its current value: when inputs share an id)',
      });
      expect(trace).toContainEqual({
        action: '⚠ fill',
        detail:
          'text:"IBAN*" = DE89370400440532013000 — NOT verified: the matched node exposes no value (role text); ' +
          "clear sent no delete — a role text node's length is not the field's",
      });
      expect(trace.some((t) => t.action === 'fill')).toBe(false);
      expect(trace.some((t) => (t.detail ?? '').includes('(cleared'))).toBe(false);
    });

    it('a clear-only fill on the label is a ⚠ fill line, NOT verified', async () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
      const trace = await FlowEngine.run(iosCfg('{ text: "IBAN*", value: "", clear: true }'), fake, FAST, { flow: 'f' });
      expect(trace).toContainEqual({
        action: '⚠ fill',
        detail: "text:\"IBAN*\" =  — NOT verified: clear sent no delete — a role text node's length is not the field's",
      });
      expect(fake.deletes).toEqual([]);
    });

    it('a clear alone whose read after the delete loses the field: "(7 deletes sent)", the MCP reply\'s clause — never "cleared … first"', async () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
      fake.clearText = async (count: number) => {
        fake.deletes.push(count);
        const f = fake.live().children.find((n) => n.role === 'textfield')!;
        f.value = (f.value ?? '').slice(0, -5) || null; // only 5 of the 7 went
        f.rect = { ...f.rect, y: 200 }; // and the keyboard pushed the form up
      };
      const trace = await FlowEngine.run(iosCfg('{ role: textfield, text: "XX12345", value: "", clear: true }'), fake, FAST, { flow: 'f' });
      expect(trace).toContainEqual({
        action: '⚠ fill',
        detail: 'text:"XX12345" role:"textfield" =  (7 deletes sent) — NOT verified: the field could not be found again (the selector no longer matches it)',
      });
    });

    it('the input itself, by role and its old value: a plain fill line with the characters it cleared', async () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
      const trace = await FlowEngine.run(iosCfg('{ role: textfield, text: "XX12345", value: "DE89", clear: true }'), fake, FAST, { flow: 'f' });
      expect(trace).toContainEqual({ action: 'fill', detail: 'text:"XX12345" role:"textfield" = DE89 (cleared 7 characters first)' });
      expect(trace.some((t) => t.action === '⚠ fill')).toBe(false);
    });

    // iOS device check (2026-10-08, re-run at e9e6509): an id appearing while typing made the identity fallback refuse.
    it('the screen changes while typing: a ⚠ fill line that the field could not be found again, and no not-a-textfield line', async () => {
      const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
      const origType = fake.typeText.bind(fake);
      fake.typeText = async (text: string) => {
        await origType(text);
        fake.live().children.push(node({ role: 'text', identifier: 'iban_notice', rect: { x: 26, y: 400, width: 350, height: 15 } }));
      };
      const trace = await FlowEngine.run(iosCfg('{ role: textfield, text: "XX12345", value: "DE89", clear: true }'), fake, FAST, { flow: 'f' });
      expect(trace.filter((t) => t.action === '⚠ fill')).toEqual([
        {
          action: '⚠ fill',
          detail: 'text:"XX12345" role:"textfield" = DE89 (cleared 7 characters first) — NOT verified: the field could not be found again (the screen changed while typing)',
        },
      ]);
    });
  });
});

describe('assert step', () => {
  const cfg = (assert: string) =>
    parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - assert:
${assert}
`);

  it('passing asserts are logged in the trace and the flow continues', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const trace = await FlowEngine.run(cfg('          - { element: { id: dashboard_root } }'), fake, FAST, { flow: 'f' });
    expect(trace).toContainEqual({ action: 'assert PASS', detail: 'element id:"dashboard_root" exists' });
  });

  it('a failing assert fails the FLOW with the diff in the error', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    await expect(
      FlowEngine.run(cfg('          - { element: { text: "No such text" } }'), fake, FAST, { flow: 'f' }),
    ).rejects.toThrow(/1\/1 flow asserts failed:[\s\S]*FAIL.*No such text/);
  });

  it('the trace says each verdict as `assert PASS`/`assert FAIL`, the error lists each failure indented', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const run = FlowEngine.run(
      cfg('          - { element: { id: dashboard_root } }\n          - { element: { text: "No such text" }, timeout: 0ms }'),
      fake,
      FAST,
      { flow: 'f' },
    );
    const error = (await run.catch((e: unknown) => e)) as FlowError;
    expect(error.message.split('\n\nSteps that ran before the failure:\n')).toEqual([
      '1/2 flow asserts failed:\n  FAIL element text:"No such text" exists — not found within 0 s',
      expect.stringContaining(
        'assert PASS: element id:"dashboard_root" exists\nassert FAIL: element text:"No such text" exists — not found within 0 s\n',
      ),
    ]);
  });

  // A195 (ADR 0048): a `match` stopped at util/user-regex.ts's bound is no verdict, so not an absent element for
  // `optional:` to skip (engine.ts#isTerminal). A lookahead keeps the pattern off the linear engine.
  it('a match stopped at its bound inside `optional:` fails the flow saying so, never a skip', async () => {
    const screens = { slow: screen(el({ identifier: 'slow_label', label: `${'e'.repeat(30)}!` })) };
    const flow = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - optional:
          - assert: [{ element: { id: slow_label }, match: '^(?=e)(\\w+\\s?)+$' }]
`);
    const error = (await FlowEngine.run(flow, new FakeAdapter(screens, 'slow'), FAST, { flow: 'f' }).catch((e: unknown) => e)) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/ran past \d+ ms on "e{30}!" and was stopped, so there is no verdict either way/);
    expect((error as FlowError).trace?.some((t) => t.action === 'optional')).toBe(false);
  });

  // The engine reads the cause chain (engine.ts#noVerdictIn): an error a stopped match caused is no verdict either,
  // and not a tap refused on a present element — it fails the flow as it came, never as "optional step not skipped".
  it('inside `optional:`, an error a stopped match caused fails the flow as it came, not as a refused tap', async () => {
    const fake = new FakeAdapter({ s: screen(el({ identifier: 'go' })) }, 's');
    const stopped = new RegexTimeoutError('^(?=e)(\\w+\\s?)+$', '', 'eee!');
    fake.tap = async () => {
      throw Object.assign(new Error('the look after back failed', { cause: stopped }), { refusedOnPresentElement: true as const });
    };
    const flow = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - optional:
          - tap: { id: go }
`);
    const error = (await FlowEngine.run(flow, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.message.split('\n')[0]).toBe('the look after back failed');
    expect(error.trace?.some((t) => t.action === 'optional')).toBe(false);
  });
});

describe('absent detect conditions', () => {
  // The transactions_list ambiguity: Card Detail embeds the same list, so
  // "row present" alone matches both screens; "row present AND card face
  // absent" is the discriminator.
  const cfg = parseConfig(`
app: { android: { package: md.bank.app } }
states:
  transactions_only:
    detect:
      all:
        - element: { id: row_0 }
        - element: { id: card_face }
          absent: true
`);

  function fakeOn(screenName: 'transactions' | 'cards' | 'cards_offscreen') {
    resetLayout();
    // The row is a rendered `text`: a screen of identified-but-unlabeled
    // `other` nodes alone is BARE (ui-tree/bare-tree.ts), and an absence on a
    // bare tree is not "yes".
    const row = () => el({ role: 'text', identifier: 'row_0' });
    const screens = {
      transactions: screen(row()),
      cards: screen(el({ identifier: 'card_face' }), row()),
      // iOS-style: card face still in the tree but pushed off-viewport → counts as absent
      cards_offscreen: screen(
        node({ identifier: 'card_face', rect: { x: 0, y: -300, width: 100, height: 100 } }),
        row(),
      ),
    };
    return new FakeAdapter(screens, screenName);
  }

  it('matches when the discriminator element is gone', async () => {
    const trace = await FlowEngine.run(cfg, fakeOn('transactions'), FAST, { state: 'transactions_only' });
    expect(trace).toEqual([{ action: 'state transactions_only', detail: 'already active' }]);
  });

  it('does not match while the discriminator is visible', async () => {
    await expect(FlowEngine.run(cfg, fakeOn('cards'), FAST, { state: 'transactions_only' })).rejects.toThrow(
      /no reach flows/,
    );
  });

  it('treats an off-viewport node as absent (portable across the platform tree semantics)', async () => {
    const trace = await FlowEngine.run(cfg, fakeOn('cards_offscreen'), FAST, { state: 'transactions_only' });
    expect(trace).toEqual([{ action: 'state transactions_only', detail: 'already active' }]);
  });
});

describe('failure modes', () => {
  it('branch with no matching arm times out with the tried conditions', async () => {
    resetLayout();
    const fake = new FakeAdapter({ blank: screen(el({ role: 'text', identifier: 'something_else' })) }, 'blank');
    await expect(FlowEngine.run(CONFIG, fake, FAST, { flow: 'login' }))
      .rejects.toThrow(/any branch condition.*pin_keyboard.*username_field/);
  });

  it('unknown state and flow names produce helpful errors', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    await expect(FlowEngine.run(CONFIG, fake, FAST, { state: 'nirvana' })).rejects.toThrow(
      /Unknown state "nirvana" — known: logged_in/,
    );
    await expect(FlowEngine.run(CONFIG, fake, FAST, { flow: 'fly' })).rejects.toThrow(
      /Unknown flow "fly" — known: login, goto_transfers/,
    );
  });

  it('an unknown name in a config that defines none says so, rather than an empty list', async () => {
    const bare = parseConfig('app:\n  android: { package: com.example.app }\n');
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    await expect(FlowEngine.run(bare, fake, FAST, { flow: 'fly' })).rejects.toThrow(
      /^Unknown flow "fly" — averi.yaml defines no flows$/,
    );
    await expect(FlowEngine.run(bare, fake, FAST, { state: 'nirvana' })).rejects.toThrow(
      /^Unknown state "nirvana" — averi.yaml defines no states$/,
    );
  });
});

/**
 * One tool call = one engine run: a run names a state, a flow or both, and
 * owns one trace for all of it.
 */
describe('run — the one entry', () => {
  it('a state and a flow in one run: a failing flow\'s FlowError carries the state\'s lines too', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const err = await FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in', flow: 'fly' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FlowError);
    expect((err as FlowError).trace).toContainEqual({ action: 'state logged_in', detail: 'already active' });
    expect((err as FlowError).message).toContain('Steps that ran before the failure:\nstate logged_in: already active');
  });

  it('runRequestOf: the request two optional names make — an empty one is none', () => {
    expect(runRequestOf('home', 'pay')).toEqual({ state: 'home', flow: 'pay' });
    expect(runRequestOf('home', undefined)).toEqual({ state: 'home', flow: undefined });
    expect(runRequestOf('', 'pay')).toEqual({ flow: 'pay' });
    expect(runRequestOf(undefined, '')).toBeUndefined();
    expect(runRequestOf()).toBeUndefined();
  });

  it('the state runs before the flow', async () => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    const trace = await FlowEngine.run(CONFIG, fake, FAST, { state: 'logged_in', flow: 'goto_transfers' });
    expect(trace[0]).toEqual({ action: 'state logged_in', detail: 'already active' });
    expect(trace.at(-1)?.action).toBe('flow goto_transfers');
  });

  // Two shapes, not two runtime checks: the constructor is private, so the
  // static `run` is the only way in and an engine cannot be run twice; and a
  // request must name a state or a flow. `npm run lint` type-checks this file,
  // so each @ts-expect-error fails the build the day its rule loosens.
  it('the engine is only reachable through one run, and a run must name something', () => {
    // @ts-expect-error — a request must name a state, a flow, or both
    const nothing: RunRequest = {};
    // @ts-expect-error — a run must be handed its session: an omitted one would silently reset the count per call
    const sessionless: EngineOptions = { env: {} };
    // @ts-expect-error — the constructor is private: build-and-keep is not a shape the engine offers
    const kept = (cfg: AveriConfig, a: FakeAdapter) => new FlowEngine(cfg, a, FAST);
    expect([nothing, sessionless, typeof kept]).toEqual([{}, { env: {} }, 'function']);
  });
});

describe('credential environments', () => {
  const MULTI_ENV = parseConfig(`
app:
  android: { package: md.bank.app }
credentials:
  username: \${TEST_USER}
  password: \${TEST_PASSWORD}
  pin: \${TEST_PIN}
environments:
  alfons_dev:
    credentials:
      username: \${TEST_ALFONS_USER}
  starterkit:
    credentials:
      username: \${TEST_STARTERKIT_USER}
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
flows:
  type_username:
    steps:
      - tap:  { id: username_field }
      - type: { value: $username }
      - tap:  { id: password_field }
      - type: { value: $password }
`);

  // The environments' variables on top of the base ones — a value handed to
  // the engine, so no test here sets or scrubs the process environment.
  const ENV_USERS = { ...TEST_ENV, TEST_ALFONS_USER: 'martha.key', TEST_STARTERKIT_USER: 'starter.user' };
  const MULTI = { ...FAST, env: ENV_USERS };

  it('types the selected environment’s username and the shared password', async () => {
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    await FlowEngine.run(MULTI_ENV, fake, { ...MULTI, environment: 'starterkit' }, { flow: 'type_username' });
    // username from the environment, password inherited from base credentials
    expect(fake.typed).toEqual(['starter.user', 'hunter2secret']);
  });

  it('switching environment switches the username without touching averi.yaml', async () => {
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    // AVERI_ENV comes from the same environment value (.env.averi can set it), not from the process
    await FlowEngine.run(MULTI_ENV, fake, { ...MULTI, env: { ...ENV_USERS, AVERI_ENV: 'alfons_dev' } }, { flow: 'type_username' });
    expect(fake.typed[0]).toBe('martha.key');
  });

  it('names the active environment in the trace so a mix-up is visible', async () => {
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    const trace = await FlowEngine.run(MULTI_ENV, fake, { ...MULTI, environment: 'starterkit' }, { flow: 'type_username' });
    expect(trace[0]).toEqual({ action: 'environment starterkit', detail: 'overrides: username' });
  });

  it('an environment that overrides nothing is still the first trace line, with no detail', async () => {
    // Pins the no-override form of the line (the names come from
    // Credentials.overriddenNames; the wording must not move).
    const cfg = { ...MULTI_ENV, environments: { ...MULTI_ENV.environments, mirror: { credentials: {} } } };
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    const trace = await FlowEngine.run(cfg, fake, { ...MULTI, environment: 'mirror' }, { flow: 'type_username' });
    expect(trace[0]).toEqual({ action: 'environment mirror' });
  });

  it('keeps environment usernames redacted from the trace', async () => {
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    const trace = await FlowEngine.run(MULTI_ENV, fake, { ...MULTI, environment: 'starterkit' }, { flow: 'type_username' });
    expect(JSON.stringify(trace)).not.toContain('starter.user');
  });

  it('refuses an unknown environment at construction — before any step (the run layer refuses it before any device)', async () => {
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    await expect(FlowEngine.run(MULTI_ENV, fake, { ...MULTI, environment: 'nope' }, { flow: 'type_username' })).rejects.toThrow(
      /Unknown environment "nope"/,
    );
    expect(fake.taps).toEqual([]);
  });

  it('points at the environment when its env var is missing', async () => {
    const fake = new FakeAdapter(buildScreens(), 'fresh_login');
    const { TEST_STARTERKIT_USER: _unset, ...withoutStarterkit } = ENV_USERS;
    await expect(
      FlowEngine.run(MULTI_ENV, fake, { ...MULTI, env: withoutStarterkit, environment: 'starterkit' }, { flow: 'type_username' }),
    ).rejects.toThrow(/TEST_STARTERKIT_USER is not set .*environment "starterkit"/);
  });
});

describe('branch arm selection', () => {
  const cfg = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - branch:
          - when: { element: { id: pin_keyboard } }
            do: [ { tap: { id: pin_keyboard } } ]
          - when: { element: { id: username_field } }
            do: [ { tap: { id: username_field } } ]
`);

  it('takes the FIRST matching arm when several conditions hold', async () => {
    resetLayout();
    // Both arms' conditions are satisfiable on this screen — declaration order
    // decides, which is how a flow author expresses precedence.
    const fake = new FakeAdapter(
      { both: screen(el({ identifier: 'pin_keyboard' }), el({ identifier: 'username_field' })) },
      'both',
    );
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'f' });
    expect(fake.taps).toEqual(['pin_keyboard']);
    expect(trace).toContainEqual({ action: 'branch', detail: 'matched element id:"pin_keyboard"' });
  });

  it('falls through to a later arm when the earlier condition does not hold', async () => {
    resetLayout();
    // A rendered `textfield`: on a screen of identified-but-unlabeled `other`
    // nodes alone (a BARE tree) arm 1 would be `unknown`, and an earlier arm
    // that is `unknown` holds the round (runBranch) — nothing would be taken.
    const fake = new FakeAdapter({ fresh: screen(el({ role: 'textfield', identifier: 'username_field' })) }, 'fresh');
    await FlowEngine.run(cfg, fake, FAST, { flow: 'f' });
    expect(fake.taps).toEqual(['username_field']);
  });
});

describe('tap: / fill: on a target under the app\'s chrome — the trace says where the tap went, or the step fails naming the cover (2026-10-09)', () => {
  // docs/bugs/2026-10-08-tap-and-scroll-until-ignore-pinned-app-chrome.md; the rule is pinned in tests/interact/resolve.test.ts.
  const form = (y: number, more: Record<string, UiNode> = {}) =>
    new FakeAdapter(
      {
        ...more,
        form: node({
          role: 'container',
          rect: { x: 0, y: 0, width: 402, height: 874 },
          children: [
            node({ role: 'textfield', identifier: 'priority', rect: { x: 24, y, width: 354, height: 52 } }),
            node({ role: 'button', label: 'Continue to summary', identifier: 'continue', rect: { x: 24, y: 780, width: 354, height: 44 } }),
          ],
        }),
      },
      'form',
    );
  const flow = (step: string) =>
    parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - ${step}
`);
  const MOVED = 'at (201,767) — its centre (201,780) is under button "Continue to summary" (24,780 354x44), drawn over it; tapped the uncovered part 354x26';

  it('a tap: moved off a covered centre logs ONE ⚠ tap line before the tap line; a fill: the same as ⚠ fill', async () => {
    const tapped = form(754);
    expect(await FlowEngine.run(flow('tap: { id: priority }'), tapped, FAST, { flow: 'f' })).toEqual([
      { action: 'flow f', detail: 'start' },
      { action: '⚠ tap', detail: `id:"priority" tapped ${MOVED}` },
      { action: 'tap', detail: 'id:"priority"' },
      { action: 'flow f', detail: 'done' },
    ]);
    expect(tapped.tapPoints).toEqual([{ x: 201, y: 767 }]);
    // The eyes are wired into every flow tap (ADR 0024), asked only of a cover the listing does not order: none here.
    expect(tapped.screenshots).toHaveLength(0);
    const filled = form(754);
    const trace = await FlowEngine.run(flow('fill: { id: priority, value: "x" }'), filled, FAST, { flow: 'f' });
    expect(trace[1]).toEqual({ action: '⚠ fill', detail: `id:"priority" tapped ${MOVED}` });
  });

  it('a tap: whose centre is covered with too little showing fails the step, nothing tapped', async () => {
    const fake = form(771);
    const error = (await FlowEngine.run(flow('tap: { id: priority }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as Error;
    expect(error.message).toContain('id:"priority" is under button "Continue to summary" (24,780 354x44) at its centre (201,797), drawn over it; only a 354x9 part of it shows');
    expect(fake.tapPoints).toEqual([]);
    // An ordinary cover (listed after it, in draw order): the eyes wired, never asked — no screenshot.
    expect(fake.screenshots).toHaveLength(0);
  });

  // Owner's decision (docs/bugs/2026-10-09-android-compose-button-
  // text-refused-as-under-its-own-button.md, item 3): `optional:` skips an
  // ABSENT element only. One that is present and refused a tap is the
  // interstitial itself — skipped, mp-native's login_registered rung would
  // run on into its `wait:` and the ladder escalate to the registering login.
  describe('inside optional: a covered target fails the flow, never skipped — an absent one still is', () => {
    const NOT_SKIPPED = 'failed — optional step not skipped: its element is present, but the tap was refused — id:"priority" is under button "Continue to summary" (24,780 354x44) at its centre (201,797), drawn over it';
    const failedLines = (error: FlowError) => error.trace.filter((t) => t.action.startsWith('✗') || t.action === 'optional');

    it.each([
      ['an optional tap:', 'optional: [ { tap: { id: priority } } ]', '✗ tap id:"priority"'],
      ['a platform override\'s tap (login_registered\'s shape)', 'optional: [ { android: { tap: { id: priority } } } ]', '✗ tap id:"priority"'],
      ['a fill\'s focus tap', 'optional: [ { fill: { id: priority, value: "x" } } ]', '✗ fill id:"priority"'],
      ['a tap in a branch:', 'optional: [ { branch: [ { when: { element: { id: priority } }, do: [ { tap: { id: priority } } ] } ] } ]', '✗ tap id:"priority"'],
    ])('%s — ONE ✗ line on the refused step, no skip line, the flow stops there', async (_name, step, failedLine) => {
      const fake = form(771);
      const cfg = parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - ${step}
      - tap: { id: continue }
`);
      const error = (await FlowEngine.run(cfg, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.message).toMatch(/^optional step not skipped: its element is present, but the tap was refused — id:"priority" is under button/);
      expect(failedLines(error)).toEqual([{ action: failedLine, detail: expect.stringContaining(NOT_SKIPPED) as string }]);
      expect(fake.tapPoints).toEqual([]); // neither the refused target nor the step after it
      expect(fake.typed).toEqual([]);
    });

    it('an ABSENT element is still skipped (not present), and the flow goes on', async () => {
      const fake = form(754);
      const trace = await FlowEngine.run(flow('optional: [ { tap: { id: nope } } ]'), fake, FAST, { flow: 'f' });
      expect(trace).toContainEqual({ action: 'optional', detail: 'skipped id:"nope" (not present)' });
      expect(trace.at(-1)).toEqual({ action: 'flow f', detail: 'done' });
    });

    describe('in a reach ladder: terminal — the ladder does not escalate past it, nor salvage it', () => {
      const ladder = parseConfig(`
app: { android: { package: md.bank.app } }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [login_registered, login]
flows:
  login_registered:
    steps:
      - optional: [ { tap: { id: priority } } ]
      - wait: { element: { id: dashboard_root }, timeout: 50ms }
  login:
    steps:
      - launch: { clearState: true }
`);
      const ladderFake = (y: number) =>
        form(y, { dashboard: node({ role: 'container', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [node({ identifier: 'dashboard_root', rect: { x: 0, y: 0, width: 402, height: 874 } })] }) });

      it('a covered optional tap fails the rung, and the destructive rung never runs', async () => {
        const fake = ladderFake(771);
        const error = (await FlowEngine.run(ladder, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e)) as FlowError;
        expect(error).toBeInstanceOf(FlowError);
        expect(error.message).toMatch(/^optional step not skipped: its element is present, but the tap was refused/);
        expect(fake.launches).toEqual([]); // no clearState → no spent device registration
        expect(error.trace.filter((t) => t.action.startsWith('⚠ reach') || t.action.startsWith('↻') || t.action.startsWith('salvage'))).toEqual([]);
        expect(failedLines(error)).toEqual([{ action: '✗ tap id:"priority"', detail: expect.stringContaining(NOT_SKIPPED) as string }]);
        expect(fake.tapPoints).toEqual([]);
      });

      it('an ABSENT optional element is skipped, and the ladder escalates', async () => {
        const fake = ladderFake(754);
        fake.live().children = fake.live().children?.filter((c) => c.identifier !== 'priority');
        await FlowEngine.run(ladder, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch(() => undefined);
        expect(fake.launches).toEqual([{ appId: 'md.bank.app', clearState: true, activity: undefined, intent: undefined }]);
      });

      // Only `optional:` turns the refusal terminal: a rung's plain tap that
      // is refused fails the rung, and the ladder escalates as it always has.
      // Pins both halves — `isTerminal` NOT listing interact's refusal, and
      // runStep wrapping it only at `swallowDepth > 0`.
      it('the same refusal on a NON-optional tap fails the rung, and the ladder escalates to the next rung', async () => {
        const plain = parseConfig(`
app: { android: { package: md.bank.app } }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [login_registered, login]
flows:
  login_registered:
    steps:
      - tap: { id: priority }
  login:
    steps:
      - launch: { clearState: true }
`);
        const fake = ladderFake(771);
        const error = (await FlowEngine.run(plain, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e)) as FlowError;
        expect(fake.launches).toEqual([{ appId: 'md.bank.app', clearState: true, activity: undefined, intent: undefined }]);
        expect(error.trace).toContainEqual({ action: '✗ tap id:"priority"', detail: expect.stringMatching(/^failed — id:"priority" is under button/) as string });
        expect(error.trace).toContainEqual({ action: '⚠ reach login_registered', detail: expect.stringMatching(/^failed, escalating to login — id:"priority" is under button/) as string });
        expect(JSON.stringify(error.trace)).not.toContain('optional step not skipped');
      });

      // The probe is OptionalNotSkipped's alone: a SetupError is a broken
      // descriptor and fails the call even on a screen already in the state.
      it('a rung that reached the state and THEN raised a SetupError: no probe rescues it, the call fails', async () => {
        const broken = parseConfig(`
app: { android: { package: md.bank.app } }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [login_registered, login]
flows:
  login_registered:
    steps:
      - tap: { id: continue }
      - type: { value: $nope }
  login:
    steps:
      - launch: { clearState: true }
`);
        const full = { x: 0, y: 0, width: 402, height: 874 };
        const home = node({
          role: 'container',
          rect: full,
          children: [
            node({ identifier: 'dashboard_root', rect: { x: 0, y: 0, width: 402, height: 40 } }),
            node({ role: 'textfield', identifier: 'priority', rect: { x: 24, y: 771, width: 354, height: 52 } }),
            node({ role: 'button', label: 'Pay', identifier: 'pay', rect: { x: 24, y: 780, width: 354, height: 44 } }),
          ],
        });
        const fake = form(100, { home });
        fake.onTap = (id, self) => {
          if (id === 'continue') self.current = 'home';
        };
        const error = (await FlowEngine.run(broken, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch((e: unknown) => e)) as FlowError;
        expect(error).toBeInstanceOf(FlowError);
        expect(error.message).toMatch(/^Unknown credential "\$nope"/);
        expect(fake.launches).toEqual([]);
        expect(error.trace.some((t) => t.action === 'state logged_in')).toBe(false);
      });

      // Terminal is "never escalate past it", not "never look". A rung that reached the state before a TRAILING
      // optional tap was refused has done its job — the ladder's post-failure probe sees it, and the call passes.
      it('a rung that reached the state before its trailing optional tap was refused: the probe sees it, the call passes, no escalation', async () => {
        const reached = parseConfig(`
app: { android: { package: md.bank.app } }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [login_registered, login]
flows:
  login_registered:
    steps:
      - tap: { id: continue }
      - optional: [ { tap: { id: priority } } ]
  login:
    steps:
      - launch: { clearState: true }
`);
        const full = { x: 0, y: 0, width: 402, height: 874 };
        const home = node({
          role: 'container',
          rect: full,
          children: [
            node({ identifier: 'dashboard_root', rect: { x: 0, y: 0, width: 402, height: 40 } }),
            node({ role: 'textfield', identifier: 'priority', rect: { x: 24, y: 771, width: 354, height: 52 } }),
            node({ role: 'button', label: 'Pay', identifier: 'pay', rect: { x: 24, y: 780, width: 354, height: 44 } }),
          ],
        });
        const fake = form(100, { home }); // priority clear of continue here, so the tap on continue lands on it
        fake.onTap = (id, self) => {
          if (id === 'continue') self.current = 'home';
        };
        const trace = await FlowEngine.run(reached, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' });
        expect(fake.launches).toEqual([]);
        expect(trace).toContainEqual({ action: '✗ tap id:"priority"', detail: expect.stringMatching(/^failed — optional step not skipped: its element is present, but the tap was refused/) as string });
        expect(trace.slice(-2)).toEqual([
          { action: '⚠ reach login_registered', detail: expect.stringMatching(/^failed — optional step not skipped:.* — state reached anyway$/) as string },
          { action: 'state logged_in', detail: 'reached after login_registered' },
        ]);
      });

      // Owner's decision: a fill that failed on its VALUE inside
      // `optional:` is the same terminal finding — no escalation, no salvage,
      // and the ladder's detect probe still runs first.
      describe('an optional fill whose value did not land, or was refused: terminal the same way', () => {
        const fillLadder = (head: string) =>
          parseConfig(`
app: { android: { package: md.bank.app } }
states:
  logged_in:
    detect: { element: { id: dashboard_root } }
    reach: [login_registered, login]
flows:
  login_registered:
    steps:
${head}
      - wait: { element: { id: dashboard_root }, timeout: 50ms }
  login:
    steps:
      - launch: { clearState: true }
`);
        // The field shows "" and typing never reaches it: a read-back mismatch.
        const dropsTyping = (fake: FakeAdapter) => {
          const field = fake.live().children?.find((c) => c.identifier === 'priority');
          if (field) field.value = '';
          fake.typeText = async (text: string) => {
            fake.typed.push(text);
          };
          return fake;
        };
        const CASES = [
          ['did not land', '"x"', /^optional step not skipped: its field is present, but its value did not land — fill: typed 1 character but the field shows 0/],
          ['was refused', '"a\\nb"', /^optional step not skipped: averi refused its value before anything was typed — cannot type U\+000A/],
        ] as const;

        it.each(CASES)('its value %s: the rung fails, the destructive rung never runs', async (_name, value, message) => {
          const fake = dropsTyping(ladderFake(700));
          const error = (await FlowEngine.run(fillLadder(`      - optional: [ { fill: { id: priority, value: ${value} } } ]`), fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch(
            (e: unknown) => e,
          )) as FlowError;
          expect(error).toBeInstanceOf(FlowError);
          expect(error.message).toMatch(message);
          expect(fake.launches).toEqual([]);
          expect(error.trace.filter((t) => t.action.startsWith('⚠ reach') || t.action.startsWith('↻') || t.action.startsWith('salvage'))).toEqual([]);
          expect(failedLines(error)).toEqual([{ action: '✗ fill id:"priority"', detail: expect.stringMatching(/^failed — optional step not skipped: (its|averi refused its) /) as string }]);
        });

        it.each(CASES)('its value %s after the rung reached the state: the detect probe sees it, the call passes, no escalation', async (_name, value) => {
          const full = { x: 0, y: 0, width: 402, height: 874 };
          const home = node({
            role: 'container',
            rect: full,
            children: [
              node({ identifier: 'dashboard_root', rect: { x: 0, y: 0, width: 402, height: 40 } }),
              node({ role: 'textfield', identifier: 'priority', value: '', rect: { x: 24, y: 100, width: 354, height: 52 } }),
            ],
          });
          const fake = dropsTyping(form(100, { home }));
          fake.onTap = (id, self) => {
            if (id === 'continue') self.current = 'home';
          };
          const cfg = fillLadder(`      - tap: { id: continue }\n      - optional: [ { fill: { id: priority, value: ${value} } } ]`);
          const trace = await FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' });
          expect(fake.launches).toEqual([]);
          expect(trace).toContainEqual({ action: '✗ fill id:"priority"', detail: expect.stringMatching(/^failed — optional step not skipped: (its|averi refused its) /) as string });
          expect(trace.slice(-2)).toEqual([
            { action: '⚠ reach login_registered', detail: expect.stringMatching(/^failed — optional step not skipped:.* — state reached anyway$/) as string },
            { action: 'state logged_in', detail: 'reached after login_registered' },
          ]);
        });

        it('an optional fill on an ABSENT field is still skipped (not present), and the ladder escalates', async () => {
          const fake = ladderFake(700);
          const trace = await FlowEngine.run(fillLadder('      - optional: [ { fill: { id: nope, value: "x" } } ]'), fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' }).catch(
            (e: unknown) => (e as FlowError).trace,
          );
          expect(trace).toContainEqual({ action: 'optional', detail: 'skipped step (not present)' });
          expect(fake.launches).toEqual([{ appId: 'md.bank.app', clearState: true, activity: undefined, intent: undefined }]);
        });
      });
    });
  });
});

describe('tap: / fill: under the Android soft keyboard — the one trace line that says the keyboard was hidden', () => {
  // The measured screen (finportal login, 1080x2220, 2026-10-03); the policy
  // itself is pinned in tests/interact/keyboard-window.test.ts. Here: the STEP, and
  // the trace it writes.
  const KEYBOARD = { x: 0, y: 1285, width: 1080, height: 935 };
  function loginFake() {
    const fake = new FakeAdapter(
      {
        login: node({
          role: 'container',
          rect: { x: 0, y: 0, width: 1080, height: 2220 },
          children: [
            node({ role: 'textfield', identifier: 'login_password', rect: { x: 99, y: 1100, width: 882, height: 132 } }),
            node({ role: 'button', identifier: 'login_submit', rect: { x: 99, y: 1400, width: 300, height: 132 } }),
            node({ role: 'textfield', identifier: 'login_otp', rect: { x: 99, y: 1600, width: 882, height: 132 } }),
          ],
        }),
      },
      'login',
    );
    fake.attachKeyboard(); // Android: the oracle is there, answering `unknown` until a test sets it
    fake.onKey = (key, self) => {
      // adjustResize: the keyboard goes, everything below the password field moves down 300 px.
      if (key === 'back') for (const n of self.live().children.slice(1)) n.rect.y += 300;
    };
    return fake;
  }
  const flow = (step: string) =>
    parseConfig(`
app: { android: { package: md.bank.app } }
flows:
  f:
    steps:
      - ${step}
`);

  // D66 (docs/adr/0042-a-node-its-source-marks-not-enabled-is-said-disabled.md): the flow's `tap:` step says
  // what the MCP tap's reply says, as a `⚠ tap` line before the tap line; the tap is sent and the flow goes on.
  it('a tap on a node marked disabled: one ⚠ tap line with the tap reply\'s words, the tap sent, the flow done', async () => {
    const fake = new FakeAdapter({ s: screen(node({ role: 'button', identifier: 'go', rect: { x: 100, y: 200, width: 40, height: 20 }, disabled: true })) }, 's');
    const trace = await FlowEngine.run(flow('tap: { id: go }'), fake, FAST, { flow: 'f' });
    expect(trace).toEqual([
      { action: 'flow f', detail: 'start' },
      { action: '⚠ tap', detail: 'The tree marks the target disabled, the tap may do nothing; read again before relying on it.' },
      { action: 'tap', detail: 'id:"go"' },
      { action: 'flow f', detail: 'done' },
    ]);
    expect(fake.tapPoints).toEqual([{ x: 120, y: 210 }]);
  });

  // D66, decided: quiet suppresses the tap line, not the warning — as the keyboard's ⚠ tap line.
  it('an optional tap: on a present node marked disabled, the ⚠ tap line too, the tap sent', async () => {
    const fake = new FakeAdapter({ s: screen(node({ role: 'button', identifier: 'promo_close', rect: { x: 100, y: 200, width: 40, height: 20 }, disabled: true })) }, 's');
    const trace = await FlowEngine.run(flow('optional:\n          - tap: { id: promo_close }'), fake, FAST, { flow: 'f' });
    expect(trace.filter((t) => t.action.startsWith('⚠') || t.action === 'tap')).toEqual([
      { action: '⚠ tap', detail: 'The tree marks the target disabled, the tap may do nothing; read again before relying on it.' },
      { action: 'tap', detail: 'id:"promo_close"' },
    ]);
    expect(fake.taps).toEqual(['promo_close']);
  });

  it('type_pin\'s keypad: a digit key marked disabled gets the ⚠ tap line though its tap line is quiet; an unmarked one none', async () => {
    const key = (d: string, disabled: boolean) =>
      node({ role: 'button', identifier: `k${d}`, label: d, rect: { x: 100 * Number(d), y: 200, width: 40, height: 20 }, ...(disabled && { disabled: true as const }) });
    const fake = new FakeAdapter({ s: screen(key('1', false), key('2', true)) }, 's');
    const trace = await FlowEngine.run(flow('type_pin: { value: "12", keypad: { id_pattern: "k{digit}" } }'), fake, FAST, { flow: 'f' });
    expect(trace.filter((t) => t.action.startsWith('⚠') || t.action === 'tap')).toEqual([{ action: '⚠ tap', detail: 'The tree marks the target disabled, the tap may do nothing; read again before relying on it.' }]);
    expect(fake.taps).toEqual(['k1', 'k2']);
  });

  it('a tap on an unmarked node: the plain trace, no ⚠ line', async () => {
    const fake = new FakeAdapter({ s: screen(node({ role: 'button', identifier: 'go', rect: { x: 100, y: 200, width: 40, height: 20 } })) }, 's');
    const trace = await FlowEngine.run(flow('tap: { id: go }'), fake, FAST, { flow: 'f' });
    expect(trace.map((t) => t.action)).toEqual(['flow f', 'tap', 'flow f']);
  });

  it('a tap: under the keyboard logs ONE ⚠ tap line before the tap line, and taps the re-resolved point', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    const trace = await FlowEngine.run(flow('tap: { id: login_submit }'), fake, FAST, { flow: 'f' });
    expect(trace).toEqual([
      { action: 'flow f', detail: 'start' },
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; hidden before tapping' },
      { action: 'tap', detail: 'id:"login_submit"' },
      { action: 'flow f', detail: 'done' },
    ]);
    expect(fake.keys).toEqual(['back']);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1766 }]); // 1400 + 300 + 66, not the stale 1466
  });

  it.each([
    ['unknown (the adapter cannot tell)', { state: 'unknown' as const }],
    ['hidden', { state: 'hidden' as const }],
    ['shown, but not over the target', { state: 'shown' as const, frame: { ...KEYBOARD, y: 1900, height: 320 } }],
  ])('a tap: that meets no keyboard traces exactly what it always did — keyboard %s', async (_name, keyboard) => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = keyboard;
    const trace = await FlowEngine.run(flow('tap: { id: login_submit }'), fake, FAST, { flow: 'f' });
    expect(JSON.stringify(trace)).toBe('[{"action":"flow f","detail":"start"},{"action":"tap","detail":"id:\\"login_submit\\""},{"action":"flow f","detail":"done"}]');
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1466 }]);
  });

  it('a fill: whose field lies under the keyboard logs ONE ⚠ fill line before the fill line', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    const trace = await FlowEngine.run(flow('fill: { id: login_otp, value: "123456" }'), fake, FAST, { flow: 'f' });
    expect(trace).toEqual([
      { action: 'flow f', detail: 'start' },
      { action: '⚠ fill', detail: 'the soft keyboard covered id:"login_otp"; hidden before tapping' },
      { action: 'fill', detail: 'id:"login_otp" = 123456' },
      { action: 'flow f', detail: 'done' },
    ]);
    expect(fake.keys).toEqual(['back']);
    expect(fake.tapPoints).toEqual([{ x: 540, y: 1966 }]);
    expect(fake.typed).toEqual(['123456']);
  });

  it('a fill: clear of the keyboard traces the one fill line', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    const trace = await FlowEngine.run(flow('fill: { id: login_password, value: "123456" }'), fake, FAST, { flow: 'f' });
    expect(JSON.stringify(trace)).toBe('[{"action":"flow f","detail":"start"},{"action":"fill","detail":"id:\\"login_password\\" = 123456"},{"action":"flow f","detail":"done"}]');
    expect(fake.keys).toEqual([]);
  });

  it('a keyboard that stays: the step fails with the recovery error and nothing is tapped', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    fake.onKey = (_key, self) => {
      self.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    };
    const error = (await FlowEngine.run(flow('tap: { id: login_submit }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.message).toMatch(/Pressed back to hide the soft keyboard covering id:"login_submit", but back did not close it/);
    expect(error.message).toMatch(
      /In a flow: no step can recover this — the screen keeps a keyboard that back does not close over id:"login_submit" — fix the screen \(or the test data\) so the target is not under the keyboard$/,
    );
    expect(fake.taps).toEqual([]);
    // The ⚠ line is worded for the ATTEMPT and precedes the ✗ line.
    expect(error.trace.slice(1).map((t) => t.action)).toEqual(['⚠ tap', '✗ tap id:"login_submit"']);
    expect(error.trace[1].detail).toBe('the soft keyboard covered id:"login_submit"; back pressed');
  });

  it('back NAVIGATED AWAY (the keyboard had gone by the key press): the trace shows ⚠ tap … back pressed, then a ✗ line that names back', async () => {
    const fake = loginFake();
    const raced = new FakeAdapter({ login: fake.live(), previous: screen(node({ role: 'text', identifier: 'previous_title' })) }, 'login');
    raced.backTo = 'previous';
    raced.attachKeyboard({ state: 'unknown' }, 'shown'); // the input method agrees, wrongly: nothing could have vetoed this back
    raced.attachedKeyboard.state = async () => ({ state: 'shown', frame: KEYBOARD }); // the adapter saw one; none is up when back lands
    const error = (await FlowEngine.run(flow('tap: { id: login_submit }'), raced, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(raced.current).toBe('previous');
    expect(error.trace.slice(1)).toEqual([
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; back pressed' },
      {
        action: '✗ tap id:"login_submit"',
        detail:
          'failed — After pressing back to hide the soft keyboard that covered id:"login_submit" at (249,1466): Timed out after ' +
          `${FAST.tapTimeoutMs}ms waiting for element id:"login_submit" to appear. If no keyboard was really up at ` +
          'that moment, back may have navigated away — check the screen (ui_snapshot / screenshot)',
      },
    ]);
  });

  // D42 (ADR 0036): the guard's look after back passes a read no wait cures through as it came, so the step's error is
  // terminal (engine.ts#isTerminal) — the ladder neither escalates to the next rung nor salvages the one that failed.
  it('a wedged read on the look after back stops the ladder: no escalation, no salvage, the wedged error is the answer', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    const wedged = new PersistentReadError('wedged until a reboot');
    fake.onKey = (_key, self) => {
      self.uiTree = boundReads(1, async () => {
        throw wedged;
      });
    };
    const ladder = parseConfig(`
app: { android: { package: md.bank.app } }
states:
  home:
    detect: { element: { id: home_marker } }
    reach: [tap_submit, relaunch]
flows:
  tap_submit:
    steps:
      - tap: { id: login_submit }
  relaunch:
    steps:
      - launch: { clearState: false }
`);
    const error = (await FlowEngine.run(ladder, fake, FAST, { state: 'home' }).catch((e: unknown) => e)) as FlowError;
    expect(error).toBeInstanceOf(FlowError);
    expect(error.message).toContain('wedged until a reboot');
    expect(fake.keys).toEqual(['back']);
    expect(fake.taps).toEqual([]);
    expect(fake.launches).toEqual([]);
    expect(error.trace.some((t) => t.detail?.includes('escalating to') === true)).toBe(false);
    expect(error.trace.some((t) => t.action.startsWith('⚠ salvage') || t.action.startsWith('↻ recovery'))).toBe(false);
  });

  it('the window state was STALE and cleared while averi waited: ONE ⚠ tap line that explains the wait, no back, the tap', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    fake.attachedKeyboard.witnessAnswers.current = 'hidden';
    fake.attachedKeyboard.windowAnswers.queue = [{ state: 'shown', frame: KEYBOARD }, { state: 'shown', frame: KEYBOARD }, { state: 'hidden' }];
    const trace = await FlowEngine.run(flow('tap: { id: login_submit }'), fake, FAST, { flow: 'f' });
    expect(trace.slice(1, -1)).toEqual([
      {
        action: '⚠ tap',
        detail: 'the window state reported a soft keyboard over id:"login_submit" that the input method denied; waited 1000ms for it to clear',
      },
      { action: 'tap', detail: 'id:"login_submit"' },
    ]);
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1466 }]);
  });

  it('the two sources NEVER agree: the step fails with the refusal, a ⚠ tap line saying they disagreed precedes the ✗, and nothing was sent', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    fake.attachedKeyboard.witnessAnswers.current = 'hidden';
    const error = (await FlowEngine.run(flow('tap: { id: login_submit }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1)).toEqual([
      { action: '⚠ tap', detail: 'the window state reported a soft keyboard over id:"login_submit" that the input method denied; nothing sent' },
      {
        action: '✗ tap id:"login_submit"',
        detail:
          'failed — The window state reports a soft keyboard over id:"login_submit" — its frame [0,1285][1080,2220] contains the tap ' +
          'point (249,1466) — but the input method says no keyboard is shown, and the two still disagreed after 3000ms. Neither back ' +
          'nor the tap was sent: back would navigate away if no keyboard is up, and the tap would press a key if one is. From the MCP ' +
          'tools: look at the screen (ui_snapshot / screenshot), then tap again, or press_key back yourself if a keyboard is visibly ' +
          'up. In a flow: wait for an element or state that only holds once the screen has settled after the previous step ' +
          '(wait: { element: … } / wait: { state: … }), or fix the screen so the target is not under a keyboard — no flow step ' +
          'waits on the keyboard itself',
      },
    ]);
    expect(fake.keys).toEqual([]);
    expect(fake.taps).toEqual([]);
  });

  it('a fill: refused the same way traces ⚠ fill … nothing sent before its ✗, and types nothing', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    fake.attachedKeyboard.witnessAnswers.current = 'hidden';
    const error = (await FlowEngine.run(flow('fill: { id: login_otp, value: "123456" }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1).map((t) => t.action)).toEqual(['⚠ fill', expect.stringMatching(/^✗ fill/)]);
    expect(error.trace[1].detail).toBe('the window state reported a soft keyboard over id:"login_otp" that the input method denied; nothing sent');
    expect(fake.typed).toEqual([]);
  });

  // Nothing was sent and the target resolved, so it is a refusal on a
  // PRESENT element — not skipped.
  it('an optional: tap refused that way is NOT skipped: ⚠ tap, then its ✗ saying it was not skipped, nothing sent', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    fake.attachedKeyboard.witnessAnswers.current = 'hidden';
    const error = (await FlowEngine.run(flow('optional: [ { tap: { id: login_submit } } ]'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1).map((t) => t.action)).toEqual(['⚠ tap', '✗ tap id:"login_submit"']);
    expect(error.trace[2].detail).toMatch(
      /^failed — optional step not skipped: its element is present, but the tap was refused — The window state reports a soft keyboard over id:"login_submit"/,
    );
    expect(fake.keys).toEqual([]);
    expect(fake.taps).toEqual([]);
  });

  it('a guarded dismissal the witness CONFIRMS: back pressed, the ⚠ tap line, then the tap, byte for byte', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    fake.attachedKeyboard.witnessAnswers.current = 'shown';
    const trace = await FlowEngine.run(flow('tap: { id: login_submit }'), fake, FAST, { flow: 'f' });
    expect(JSON.stringify(trace.slice(1, -1))).toBe(
      '[{"action":"⚠ tap","detail":"the soft keyboard covered id:\\"login_submit\\"; hidden before tapping"},{"action":"tap","detail":"id:\\"login_submit\\""}]',
    );
    expect(fake.keys).toEqual(['back']);
  });

  it('fill … dismissKeyboard: true with a stale window state: the witness denies the keyboard and no back is pressed', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: { ...KEYBOARD, y: 1900, height: 320 } }; // not over the field: the fill itself meets no keyboard
    fake.attachedKeyboard.witnessAnswers.current = 'hidden';
    await FlowEngine.run(flow('fill: { id: login_password, value: "123456", dismissKeyboard: true }'), fake, FAST, { flow: 'f' });
    expect(fake.keys).toEqual([]);
    expect(fake.attachedKeyboard.witnessAnswers.queries).toBe(1);
  });

  it('fill … dismissKeyboard: true with the `unlocated` row (window hidden, input method shown): no back, and a ⚠ fill line instead of silent success (2026-10-08)', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'hidden' };
    fake.attachedKeyboard.witnessAnswers.current = 'shown';
    const trace = await FlowEngine.run(flow('fill: { id: login_password, value: "123456", dismissKeyboard: true }'), fake, FAST, { flow: 'f' });
    expect(fake.keys).toEqual([]);
    expect(trace).toContainEqual({
      action: '⚠ fill',
      detail:
        'id:"login_password": the input method reports a soft keyboard shown, but the window state gives it no area on screen ' +
        '(one still coming up? not measured), so where it lies is unknown — nothing was pressed (back would pop the ' +
        'screen if no keyboard is up); if one is, hide or dock it before the next step',
    });
  });

  it('a tap: that fails with NO dismissal (the element is simply not there) gets no ⚠ tap line — only its ✗', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    const error = (await FlowEngine.run(flow('tap: { id: nope }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1).map((t) => t.action)).toEqual(['✗ tap id:"nope"']);
    expect(fake.keys).toEqual([]);
  });

  it('a tap: on a node below the screen fails with the off-screen refusal BEFORE the keyboard is asked — no back, no ⚠ tap, nothing tapped (2026-10-08)', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    fake.live().children[1].rect = { x: 99, y: 2300, width: 300, height: 132 }; // centre (249,2366), below the 2220-px screen
    const error = (await FlowEngine.run(flow('tap: { id: login_submit }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1)).toEqual([
      {
        action: '✗ tap id:"login_submit"',
        detail: 'failed — id:"login_submit" is off screen at (249,2366) on a 1080x2220 screen (rect 99,2300 300x132) — scroll_until it first; nothing was tapped',
      },
    ]);
    expect(fake.keys).toEqual([]);
    expect(fake.taps).toEqual([]);
  });

  // A refusal on a present element fails the flow even inside `optional:`
  // (owner's decision), and its ✗ is the one line.
  it('an optional tap: whose target the keyboard\'s re-layout moved off screen AFTER back: the ✗ line says back was pressed, not skipped', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    const relayout = fake.onKey;
    fake.onKey = (key, self) => {
      relayout?.(key, self);
      self.live().children[1].rect = { x: 99, y: 2300, width: 300, height: 132 };
    };
    const error = (await FlowEngine.run(flow('optional: [ { tap: { id: login_submit } } ]'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1)).toEqual([
      {
        action: '✗ tap id:"login_submit"',
        detail:
          'failed — optional step not skipped: its element is present, but the tap was refused — ' +
          'id:"login_submit" was not tapped: after back was pressed to hide the soft keyboard, it is off screen at ' +
          '(249,2366) on a 1080x2220 screen (rect 99,2300 300x132) — scroll_until it first',
      },
    ]);
    expect(fake.keys).toEqual(['back']);
    expect(fake.taps).toEqual([]);
  });

  // The remedy after back is judged in the tree that holds the node handed
  // back (the guard's second look) — in the first read's tree it is not found, and the wording would fall back to
  // "both".
  it('an optional tap: whose target the re-layout after back pinned under a status band: the remedy reads the second look\'s tree — pinned, no scroll_until', async () => {
    const fake = loginFake();
    fake.viewportSize = { width: 1080, height: 2220, statusBand: 62 };
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    const relayout = fake.onKey;
    fake.onKey = (key, self) => {
      relayout?.(key, self);
      self.live().children[1].rect = { x: 99, y: 0, width: 300, height: 100 };
    };
    const error = (await FlowEngine.run(flow('optional: [ { tap: { id: login_submit } } ]'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1)).toEqual([
      {
        action: '✗ tap id:"login_submit"',
        detail:
          'failed — optional step not skipped: its element is present, but the tap was refused — ' +
          'id:"login_submit" was not tapped: after back was pressed to hide the soft keyboard, it is under the status bar at (249,50), ' +
          'in the top 62 of the screen (tree units), where a tap goes to the status bar (rect 99,0 300x100) — it lies in no scroll view, so no scroll moves it out: ' +
          'it is pinned under the status bar (a layout that does not keep clear of it?) — fix the layout, or tap something else',
      },
    ]);
    expect(fake.taps).toEqual([]);
  });

  it('a fill: that fails after the dismissal traces ⚠ fill … back pressed before its ✗ line', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    fake.onKey = (_key, self) => {
      self.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    };
    const error = (await FlowEngine.run(flow('fill: { id: login_otp, value: "123456" }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1).map((t) => t.action)).toEqual(['⚠ fill', expect.stringMatching(/^✗ fill/)]);
    expect(error.trace[1].detail).toBe('the soft keyboard covered id:"login_otp"; back pressed');
    expect(fake.typed).toEqual([]);
  });

  it('an optional: tap whose keyboard will not hide is NOT "not present": the skip quotes the failure, after the ⚠ tap line', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    fake.onKey = (_key, self) => {
      self.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    };
    const trace = await FlowEngine.run(flow('optional: [ { tap: { id: login_submit } } ]'), fake, FAST, { flow: 'f' });
    expect(trace.slice(1, -1)).toEqual([
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; back pressed' },
      {
        action: 'optional',
        detail:
          'skipped id:"login_submit" (Pressed back to hide the soft keyboard covering id:"login_submit", but back did not close it: ' +
          'the keyboard frame [0,1285][1080,2220] still contains the tap point (249,1466); nothing was tapped. From the MCP tools: ' +
          'inspect the screen with ui_snapshot, then press_key back once more or tap a control above the keyboard. In a flow: no step ' +
          'can recover this — the screen keeps a keyboard that back does not close over id:"login_submit" — fix the screen (or the ' +
          'test data) so the target is not under the keyboard)',
      },
    ]);
    expect(fake.taps).toEqual([]);
  });

  it('an optional: tap on a genuinely absent element still reads "(not present)", byte for byte', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    const trace = await FlowEngine.run(flow('optional: [ { tap: { id: promo_close } } ]'), fake, FAST, { flow: 'f' });
    expect(JSON.stringify(trace.slice(1, -1))).toBe('[{"action":"optional","detail":"skipped id:\\"promo_close\\" (not present)"}]');
    expect(fake.keys).toEqual([]);
  });

  it('type_pin on a keypad under the keyboard: the FIRST digit gets the one ⚠ tap and the one back; the following digits are plain quiet taps', async () => {
    const key = (d: string, x: number) => node({ role: 'button', identifier: `pin_key_${d}`, label: d, rect: { x, y: 1500, width: 200, height: 132 } });
    const fake = new FakeAdapter(
      { pin: node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [key('1', 0), key('2', 300), key('3', 600)] }) },
      'pin',
    );
    fake.attachKeyboard({ state: 'shown', frame: KEYBOARD });
    const cfg = parseConfig(`
app: { android: { package: md.bank.app } }
credentials: { pin: "1231" }
flows:
  f:
    steps:
      - type_pin: { value: $pin, keypad: { id_pattern: "pin_key_{digit}" } }
`);
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'f' });
    expect(trace.slice(1, -1)).toEqual([
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"pin_key_1"; hidden before tapping' },
      { action: 'type_pin', detail: '4 digits' },
    ]);
    expect(fake.keys).toEqual(['back']);
    expect(fake.taps).toEqual(['pin_key_1', 'pin_key_2', 'pin_key_3', 'pin_key_1']);
    expect(fake.attachedKeyboard.windowAnswers.queries).toBe(5); // one per digit, plus the re-check after the one dismissal
  });

  it('a step that SUCCEEDS without the keyboard being confirmed gone traces the "could not be read" sentence, once, and no ✗', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    const move = fake.onKey!;
    fake.onKey = (key, self) => {
      move(key, self);
      self.attachedKeyboard.windowAnswers.current = { state: 'unknown' };
    };
    const trace = await FlowEngine.run(flow('tap: { id: login_submit }'), fake, FAST, { flow: 'f' });
    expect(trace.slice(1, -1)).toEqual([
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; back pressed; the keyboard\'s state afterwards could not be read' },
      { action: 'tap', detail: 'id:"login_submit"' },
    ]);
  });

  it('fill … dismissKeyboard: true does NOT press back when the adapter says no keyboard is up (it would navigate away)', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.windowAnswers.current = { state: 'hidden' };
    await FlowEngine.run(flow('fill: { id: login_password, value: "123456", dismissKeyboard: true }'), fake, FAST, { flow: 'f' });
    expect(fake.keys).toEqual([]);
  });
});

describe('wait: timeout on an id iOS idb cannot see — the message names the likely cause', () => {
  // Measured 2026-10-05 (docs/bugs/2026-10-06-wait-timeout-no-hint-for-ids-idb-cannot-see.md):
  // a `wait` on an id set on a SwiftUI container timed out after 30 s with
  // only "Timed out … waiting for element" while the screen was showing —
  // idb never exposes container identifiers, so the id was in NO tree read.
  // Indistinguishable from a slow screen without this hint. The tree source is
  // read from the tree's own mark (UiNode.flatList, idb's dialect: ui-tree/miss.ts),
  // not from the adapter or averi.yaml.
  const cfgFor = (ios: string, step: string) =>
    parseConfig(`
app:
  ios: { bundleId: md.bank.app${ios} }
flows:
  f:
    steps:
      - ${step}
`);
  const waitOn = (selector: string) => `wait: { element: { ${selector} }, timeout: 60 }`;
  /** The screen shows one button, `debit_select` — the id idb DOES expose in the measured case — in idb's flat list (marked) or a tree of no such mark. */
  const fakeOn = (platform: 'android' | 'ios', flatList: boolean) => {
    resetLayout();
    const tree = screen(el({ role: 'button', identifier: 'debit_select' }));
    const fake = new FakeAdapter({ home: flatList ? markIdbDialect(tree) : tree }, 'home');
    fake.platform = platform;
    return fake;
  };
  /** The failure's message — the headline, any hint beneath it, then the trace the FlowError appends. */
  const failure = async (cfg: ReturnType<typeof parseConfig>, fake: FakeAdapter): Promise<string> => {
    const error = await FlowEngine.run(cfg, fake, FAST, { flow: 'f' }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(FlowError);
    return (error as Error).message;
  };
  const HINT = 'no tree read contained id:';
  const NOTE = missNote({ of: 'idUnlisted', id: 'amount_input' })!;

  it('a tree idb gave, config omitting treeSource (the measured case): the note beneath the headline, the flow advice after it', async () => {
    const message = await failure(cfgFor('', waitOn('id: amount_input')), fakeOn('ios', true));
    expect(message.split('\n').slice(0, 2)).toEqual(['Timed out after 60ms waiting for element id:"amount_input"', `  (${NOTE}, or wait on an id idb does list)`]);
  });

  it('a tree no idb mark is on: no hint, whatever averi.yaml says — the tree, not the config, says what read it', async () => {
    expect(await failure(cfgFor('', waitOn('id: amount_input')), fakeOn('ios', false))).toMatch(/^Timed out after 60ms waiting for element id:"amount_input"\n\nSteps that ran/);
    expect(await failure(cfgFor(', treeSource: idb', waitOn('id: amount_input')), fakeOn('ios', false))).not.toContain(HINT);
    expect(await failure(cfgFor('', waitOn('id: amount_input')), fakeOn('android', false))).not.toContain(HINT);
  });

  it('idb, but a text/label selector: no hint — the limitation is about identifiers', async () => {
    const byText = await failure(cfgFor('', waitOn('text: "Amount"')), fakeOn('ios', true));
    expect(byText).toMatch(/^Timed out after 60ms waiting for element text:"Amount"\n\nSteps that ran/);
    const byLabel = await failure(cfgFor('', waitOn('label: "Amount"')), fakeOn('ios', true));
    expect(byLabel).toMatch(/^Timed out after 60ms waiting for element label:"Amount"\n\nSteps that ran/);
  });

  it('idb, id AND text, the id on screen in every read: no hint — findBySpec ANDs the fields, so the text is what never matched', async () => {
    const message = await failure(cfgFor('', waitOn('id: debit_select, text: "Nope"')), fakeOn('ios', true));
    expect(message).toMatch(/^Timed out after 60ms waiting for element id:"debit_select" text:"Nope"\n\nSteps that ran/);
  });

  it('a wait whose LAST read failed names the read error, not the hint — the reads, not idb, are the story', async () => {
    const fake = fakeOn('ios', true);
    fake.uiTree = async () => {
      throw new Error('idb ui describe-all failed');
    };
    const message = await failure(cfgFor('', waitOn('id: amount_input')), fake);
    expect(message).toMatch(
      /^Timed out after 60ms waiting for element id:"amount_input"\n {2}\(last UI tree read failed: idb ui describe-all failed\)\n\nSteps that ran/,
    );
    expect(message).not.toContain(HINT);
  });

  // An optional step's skip line says idb's dialect after its own words, as each step's reply does: the wait's after its
  // timeout, the tap's and scroll_until's after "(not present)" (the miss each error carries, ui-tree/miss.ts).
  it('optional steps under idb: the wait, the tap and scroll_until each skip with the note after their own words', async () => {
    const skipOf = async (inner: string) => {
      const trace = await FlowEngine.run(cfgFor('', `optional:\n          - ${inner}`), fakeOn('ios', true), FAST, { flow: 'f' });
      expect(trace.some((t) => t.action.startsWith('✗'))).toBe(false);
      return trace.filter((t) => t.action === 'optional').map((t) => t.detail);
    };
    expect(await skipOf('wait: { element: { id: amount_input }, timeout: 20ms }')).toEqual([`skipped step (Timed out after 20ms waiting for element id:"amount_input" (${NOTE}))`]);
    expect(await skipOf('tap: { id: amount_input, timeout: 20ms }')).toEqual([`skipped id:"amount_input" (not present) (${NOTE})`]);
    expect(await skipOf('scroll_until: { element: { id: amount_input }, maxSwipes: 1 }')).toEqual([`skipped step (not present) (${NOTE})`]);
  });

  describe('waitTimeoutHint — the condition, pure', () => {
    const id = { element: { id: 'x' } };
    /** A rendered idb read that lists other identifiers (the button idb does show). */
    const idbList = markIdbDialect(screen(el({ role: 'button', identifier: 'debit_select' })));
    /** A rendered idb read that lists no identifier on any element (the lab's UIKit table, docs/bugs/2026-10-16-lab-ios-idb-lists-uikit-table-rows-without-their-identifier.md). */
    const idbNoIds = markIdbDialect(screen(el({ role: 'text', label: 'Target R' }), el({ role: 'text', label: 'Row 2' })));
    it('idb\'s note, with the flow advice after the unlisted-id one, only for a non-absent element condition whose SOLE selector is an id, on a tree idb gave — and its miss to carry', () => {
      expect(waitTimeoutHint(id, { tree: idbList })).toEqual({ hint: `${missNote({ of: 'idUnlisted', id: 'x' })}, or wait on an id idb does list`, miss: { of: 'idUnlisted', id: 'x' } });
      // A read that lists no identifier at all: its own note, which names text:/label: — no advice to wait on an id idb shows.
      expect(waitTimeoutHint(id, { tree: idbNoIds })).toEqual({ hint: missNote({ of: 'noIdListed', id: 'x' }), miss: { of: 'noIdListed', id: 'x' } });
      expect(waitTimeoutHint(id, { tree: screen(el({ role: 'text', label: 'Home' })) })).toEqual({ hint: undefined, miss: { of: 'none' } });
      // A bare idb read (a launch's): its ids say nothing of the screen — no note of idb's dialect, the bare note
      // (ui-tree/miss.ts's `bare`; before A150 it said nothing, its miss `none`).
      const bareIdb = waitTimeoutHint(id, { tree: markIdbDialect(screen()) });
      expect(bareIdb.miss?.of).toBe('bare');
      expect(bareIdb.hint).toMatch(/^the last UI tree read was bare, .* a longer timeout may be all it needs$/);
      // No tree read: `unread`, its words the read error's first line — pollTimeoutMessage drops the hint and says the
      // error whole, and the wait throws a plain Error, so neither reaches a reply.
      expect(waitTimeoutHint(id, {})).toEqual({ hint: undefined, miss: { of: 'unread' } });
      expect(waitTimeoutHint(id, { readError: new Error('gone\nadvice') }).hint).toBe('last UI tree read failed: gone');
      expect(waitTimeoutHint({ element: { id: 'x' }, absent: true }, { tree: idbList })).toEqual({});
      expect(waitTimeoutHint({ element: { text: 'x' } }, { tree: idbList }).hint).toBeUndefined();
      expect(waitTimeoutHint({ element: { id: 'x', text: 'y' } }, { tree: idbList }).hint).toBeUndefined();
      expect(waitTimeoutHint({ element: { id: 'x', role: 'button' } }, { tree: idbList }).hint).toBeUndefined();
      expect(waitTimeoutHint({ element: { id: 'x', label: 'y' } }, { tree: idbList }).hint).toBeUndefined();
      expect(waitTimeoutHint({ state: 's' }, { tree: idbList })).toEqual({});
      expect(waitTimeoutHint({ any: [id] }, { tree: idbList })).toEqual({});
      expect(waitTimeoutHint({ all: [id] }, { tree: idbList })).toEqual({});
    });

    it('the active-window hint, and its miss to carry, for any present-element condition whose last tree lists the active window only — never for an absent one, a state, or another tree', () => {
      // Rendered: a bare tree's miss is `bare` before `activeWindow` (ui-tree/miss.ts#missOf's order).
      const activeOnly = { ...screen(el({ role: 'text', label: 'Home' })), activeWindowOnly: true as const };
      expect(waitTimeoutHint({ element: { text: 'x', role: 'button' } }, { tree: activeOnly })).toEqual({ hint: ACTIVE_WINDOW_HINT, miss: { of: 'activeWindow' } });
      expect(waitTimeoutHint(id, { tree: activeOnly })).toEqual({ hint: ACTIVE_WINDOW_HINT, miss: { of: 'activeWindow' } });
      expect(waitTimeoutHint({ element: { id: 'x' }, absent: true }, { tree: activeOnly })).toEqual({});
      expect(waitTimeoutHint({ state: 's' }, { tree: activeOnly })).toEqual({});
    });
  });

  // ADR 0043: a failed read's raw error (an ExecError's stderr, command and cause) never rides out on the error a wait
  // throws — the message says it, and no miss is carried (ui-tree/miss.ts#CarriedMiss).
  describe('waitTimeoutError — the error a wait throws at its timeout, pure', () => {
    const failed = new Error('adb: device offline\nstderr: the raw failure');
    const rendered = markIdbDialect(screen(el({ role: 'button', identifier: 'debit_select' })));
    const bare = markIdbDialect(screen());
    it('after a failed last read it carries no miss, whatever the wait and whatever tree an earlier read left', () => {
      for (const cond of [{ element: { id: 'x' } }, { element: { id: 'x' }, absent: true }, { state: 's' }, undefined]) {
        for (const tree of [rendered, bare, undefined]) {
          const error = waitTimeoutError(cond, 'element id:"x"', 50, { tree, readError: failed, undecided: tree === bare });
          expect(missCarried(error)).toBeUndefined();
          expect(error.message).toBe('Timed out after 50ms waiting for element id:"x"\n  (last UI tree read failed: adb: device offline\n   stderr: the raw failure)');
        }
      }
    });

    it('…and the same last read, read, carries the miss its note says beneath the headline', () => {
      expect(missCarried(waitTimeoutError({ element: { id: 'x' } }, 'element id:"x"', 50, { tree: rendered }))?.of).toBe('idUnlisted');
      expect(missCarried(waitTimeoutError({ state: 's' }, 'state s', 50, { tree: bare, undecided: true }))?.of).toBe('bare');
      expect(missCarried(waitTimeoutError({ state: 's' }, 'state s', 50, { tree: rendered }))).toBeUndefined();
    });
  });
});

/**
 * The in-tree keyboard (iOS; docs/bugs/2026-10-05-ios-tap-lands-
 * on-soft-keyboard.md): the WDA source marks the band the keyboard covers
 * (role `keyboard`), the adapter has no oracle, and the guard REFUSES a
 * target under it — nothing to press. The policy is pinned in
 * tests/interact/keyboard-in-tree.test.ts; here: the STEP, and the trace it writes
 * through the same `tracingDismissal` path as every KeyboardGuardError.
 */
describe('tap: / fill: under the iOS in-tree keyboard — the ⚠ line says nothing was sent, before the ✗ (2026-10-07)', () => {
  function iosFake(band = true) {
    return iosLoginFake(band ? {} : { band: null });
  }
  const flow = (steps: string) =>
    parseConfig(`
app: { ios: { bundleId: sk.finportal.myport } }
flows:
  f:
    steps:
${steps}
`);

  it('the measured bug as a flow: fill, fill, tap login_submit → the tap step fails with the refusal, ⚠ tap then ✗ tap, nothing tapped or pressed', async () => {
    const fake = iosFake();
    const error = (await FlowEngine.run(flow('      - tap: { id: login_submit }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error).toBeInstanceOf(FlowError);
    expect(error.message).toMatch(/^The soft keyboard covers id:"login_submit": the band it draws over \[0,539\]\[402,874\] contains the tap point \(107,571\)/);
    expect(error.message).toMatch(/on two looks 300ms apart; this adapter cannot hide it on its own \(ADVICE\), and no dismissal is configured\. Nothing was tapped/);
    expect(error.message).toMatch(/In a flow: hide it with a step before this one \(a tap: on an element the keyboard does not cover\), configure a dismissal for the guard to tap, or lay the screen out so id:"login_submit" is not under the keyboard$/);
    expect(error.trace.slice(1)).toEqual([
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; no dismissal, nothing sent' },
      { action: '✗ tap id:"login_submit"', detail: expect.stringMatching(/^failed — The soft keyboard covers id:"login_submit"/) },
    ]);
    expect(fake.taps).toEqual([]);
    expect(fake.keys).toEqual([]);
  });

  it('the workaround the message names: a tap: on the title first — a target clear of the band traces exactly what it always did', async () => {
    const fake = iosFake();
    const trace = await FlowEngine.run(flow('      - tap: { id: login_title }'), fake, FAST, { flow: 'f' });
    expect(JSON.stringify(trace)).toBe('[{"action":"flow f","detail":"start"},{"action":"tap","detail":"id:\\"login_title\\""},{"action":"flow f","detail":"done"}]');
    expect(fake.tapPoints).toEqual([{ x: 201, y: 303 }]);
  });

  it('no band in the tree (keyboard parked or absent, or an idb tree): the tap lands, no ⚠ line', async () => {
    const fake = iosFake(false);
    const trace = await FlowEngine.run(flow('      - tap: { id: login_submit }'), fake, FAST, { flow: 'f' });
    expect(trace.map((t) => t.action)).toEqual(['flow f', 'tap', 'flow f']);
    expect(fake.tapPoints).toEqual([{ x: 107, y: 571 }]);
  });

  it('a fill: whose field lies under the band is refused the same way — ⚠ fill, ✗ fill, nothing typed', async () => {
    const fake = iosFake();
    fake.live().children[1].rect = { x: 90, y: 600, width: 222, height: 20 };
    const error = (await FlowEngine.run(flow('      - fill: { id: login_password, value: secret }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1).map((t) => t.action)).toEqual(['⚠ fill', expect.stringMatching(/^✗ fill/)]);
    expect(error.trace[1].detail).toBe('the soft keyboard covered id:"login_password"; no dismissal, nothing sent');
    expect(fake.typed).toEqual([]);
    expect(fake.taps).toEqual([]);
  });

  it('the second look fails (the target gone by then): still a ⚠ tap line, saying the first look found it covered and nothing was sent, before the ✗', async () => {
    const fake = iosFake();
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      if (++reads === 3) fake.live().children = fake.live().children.filter((c) => c.identifier !== 'login_submit');
      return real();
    };
    const error = (await FlowEngine.run(flow('      - tap: { id: login_submit }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1)).toEqual([
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; nothing sent, and the second look failed' },
      { action: '✗ tap id:"login_submit"', detail: expect.stringMatching(/^failed — After the soft keyboard covered id:"login_submit" at \(107,571\) on a first look, the second look failed: Timed out/) },
    ]);
    expect(fake.taps).toEqual([]);
  });

  // The target resolved on both looks and nothing was sent — a refusal on a
  // PRESENT element, so the step fails the flow.
  it('an optional: tap under the band with no dismissal is NOT skipped: ⚠ tap, then its ✗ saying it was not skipped', async () => {
    const fake = iosFake();
    const error = (await FlowEngine.run(flow('      - optional:\n          - tap: { id: login_submit }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error.trace.slice(1)).toEqual([
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; no dismissal, nothing sent' },
      {
        action: '✗ tap id:"login_submit"',
        detail: expect.stringMatching(/^failed — optional step not skipped: its element is present, but the tap was refused — The soft keyboard covers id:"login_submit"/) as string,
      },
    ]);
    expect(fake.taps).toEqual([]);
  });

  it('…but when the SECOND look did not resolve the target again, it is not known to be there: the optional: tap is skipped with the failure', async () => {
    const fake = iosFake();
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      // read 1: the presence check; 2–3: the settled pair; 4: the guard's second look
      if (++reads === 4) fake.live().children = fake.live().children.filter((c) => c.identifier !== 'login_submit');
      return real();
    };
    const trace = await FlowEngine.run(flow('      - optional:\n          - tap: { id: login_submit }'), fake, FAST, { flow: 'f' });
    expect(trace.slice(1, -1)).toEqual([
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; nothing sent, and the second look failed' },
      { action: 'optional', detail: expect.stringMatching(/^skipped id:"login_submit" \(After the soft keyboard covered id:"login_submit" at \(107,571\) on a first look, the second look failed/) as string },
    ]);
    expect(fake.taps).toEqual([]);
  });

  // A165: the keyboard guard's error wraps the second look's failure (its `cause`), its message keeping the read
  // error's later lines (interact/keyboard-model.ts#failedLookMessage) — the advice is carried through the cause.
  const deadAt = (fake: ReturnType<typeof iosFake>, from: () => boolean) => {
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      if (from()) throw new Error('device offline\nReconnect it: adb reconnect');
      return real();
    };
  };

  it('an optional: tap whose second look meets a dead read: skipped on its one line, the advice on one `↳` line after it', async () => {
    const fake = iosFake();
    let reads = 0;
    deadAt(fake, () => ++reads >= 4);
    const trace = await FlowEngine.run(flow('      - optional:\n          - tap: { id: login_submit }'), fake, FAST, { flow: 'f' });
    expect(trace.slice(1, -1)).toEqual([
      { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; nothing sent, and the second look failed' },
      { action: 'optional', detail: expect.stringMatching(/^skipped id:"login_submit" \(After the soft keyboard covered .* \(last UI tree read failed: device offline\)\)$/) as string },
      { action: '↳ read error', detail: 'Reconnect it: adb reconnect' },
    ]);
  });

  it('…and the same failure not optional, after an optional skip advised that read error: said once, in its message', async () => {
    const fake = iosFake();
    // Dead for the optional tap; alive from the `type:` step (it reads no tree) until the tap's second look.
    let alive: number | undefined;
    deadAt(fake, () => alive === undefined || ++alive >= 3);
    const typeText = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      alive = 0;
      return typeText(text);
    };
    const steps = '      - optional:\n          - tap: { id: promo_close }\n      - type: { value: x }\n      - tap: { id: login_submit }';
    const error = (await FlowEngine.run(flow(steps), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error).toBeInstanceOf(FlowError);
    expect(error.message).toMatch(/^After the soft keyboard covered id:"login_submit" at \(107,571\) on a first look, the second look failed: Timed out/);
    expect(error.message.match(/Reconnect it/g)).toHaveLength(1);
    expect(error.trace.map((t) => t.action)).toEqual(['flow f', 'optional', 'type', '⚠ tap', '✗ tap id:"login_submit"']);
  });

  /**
   * Stage B: `app.ios.keyboardDismiss` reaches the guard through the engine —
   * converted once in the constructor, passed to every tap and fill and to
   * the post-fill dismissal. The policy is pinned in
   * tests/interact/keyboard-in-tree.test.ts; here the STEP and its trace lines.
   */
  describe('with app.ios.keyboardDismiss configured (stage B)', () => {
    const configured = (steps: string, dismiss = '[{ tap: { id: login_title } }, { accessory: true }]') =>
      parseConfig(`
app: { ios: { bundleId: sk.finportal.myport, treeSource: wda, keyboardDismiss: ${dismiss} } }
flows:
  f:
    steps:
${steps}
`);
    /** The app as measured (K5b): a tap on the title hides the keyboard — the band is gone on the next read. */
    const hidingFake = () => {
      const fake = iosFake();
      fake.onTap = hidesKeyboardOn('login_title');
      return fake;
    };

    it('a tap: under the band: the title tapped first, then the target — ONE ⚠ tap line naming the strategy, before the tap line', async () => {
      const fake = hidingFake();
      const trace = await FlowEngine.run(configured('      - tap: { id: login_submit }'), fake, FAST, { flow: 'f' });
      expect(trace).toEqual([
        { action: 'flow f', detail: 'start' },
        { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; hidden by tapping id:"login_title" before tapping' },
        { action: 'tap', detail: 'id:"login_submit"' },
        { action: 'flow f', detail: 'done' },
      ]);
      expect(fake.taps).toEqual(['login_title', 'login_submit']);
      expect(fake.tapPoints).toEqual([{ x: 201, y: 303 }, { x: 107, y: 571 }]);
      expect(fake.keys).toEqual([]);
    });

    it('a tap: whose dismissal does not hide the keyboard: ⚠ tap … still covered, then the ✗ naming the tap that was sent; the target untapped', async () => {
      const fake = iosFake(); // the band stays
      const error = (await FlowEngine.run(configured('      - tap: { id: login_submit }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error.trace.slice(1)).toEqual([
        { action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; tapped id:"login_title" to hide it, still covered' },
        { action: '✗ tap id:"login_submit"', detail: expect.stringMatching(/^failed — Tapped id:"login_title" at \(201,303\) to hide the soft keyboard covering id:"login_submit", but it is still up/) },
      ]);
      expect(fake.taps).toEqual(['login_title']);
    });

    it('a tap: with every configured dismissal absent from the screen: the refusal lists them', async () => {
      const fake = iosFake();
      const error = (await FlowEngine.run(configured('      - tap: { id: login_submit }', '[{ tap: { id: twofactor_title } }, { accessory: true }]'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error.message).toMatch(/and none of the configured dismissals is usable on this screen \(tap id:"twofactor_title": not found; accessory: no accessory toolbar on screen\)\. Nothing was tapped/);
      expect(error.trace[1]).toEqual({ action: '⚠ tap', detail: 'the soft keyboard covered id:"login_submit"; no dismissal, nothing sent' });
      expect(fake.taps).toEqual([]);
    });

    it('fill … dismissKeyboard: true with the band up after typing: the configured title is tapped, and the fill line says what hid the keyboard; no enter', async () => {
      const fake = hidingFake();
      const trace = await FlowEngine.run(configured('      - fill: { id: login_password, value: secret, dismissKeyboard: true }'), fake, FAST, { flow: 'f' });
      expect(trace).toEqual([
        { action: 'flow f', detail: 'start' },
        { action: 'fill', detail: 'id:"login_password" = secret; keyboard hidden by tapping id:"login_title"' },
        { action: 'flow f', detail: 'done' },
      ]);
      expect(fake.taps).toEqual(['login_password', 'login_title']);
      expect(fake.keys).toEqual([]);
    });

    it('the post-fill dismissal judges its strategies under the flow\'s `first` policy: a tap: { text } matching two neutral nodes taps the first, and the fill line says so', async () => {
      const fake = hidingFake();
      fake.live().children.push(node({ role: 'text', identifier: 'login_heading', label: 'Prihlásenie', rect: { x: 36, y: 330, width: 330, height: 24 } }));
      const trace = await FlowEngine.run(configured('      - fill: { id: login_password, value: secret, dismissKeyboard: true }', '[{ tap: { text: Prihlásenie } }]'), fake, FAST, { flow: 'f' });
      expect(trace[1]).toEqual({ action: 'fill', detail: 'id:"login_password" = secret; keyboard hidden by tapping text:"Prihlásenie" (2 matches, the first)' });
      expect(fake.taps).toEqual(['login_password', 'login_title']);
    });

    it('fill … dismissKeyboard: true whose dismissal tap does not hide the keyboard: a ⚠ fill line naming the tap, then the ✗', async () => {
      const fake = iosFake(); // the band stays
      const error = (await FlowEngine.run(configured('      - fill: { id: login_password, value: secret, dismissKeyboard: true }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.trace.slice(1)).toEqual([
        { action: '⚠ fill', detail: 'the soft keyboard was up after the fill; tapped id:"login_title" to hide it, still up' },
        { action: '✗ fill id:"login_password"', detail: expect.stringMatching(/^failed — Tapped id:"login_title" at \(201,303\) to hide the soft keyboard after the fill, but it is still up/) },
      ]);
      expect(fake.taps).toEqual(['login_password', 'login_title']);
    });

    it('fill … dismissKeyboard: true whose confirming read THROWS after the dismissal tap: the ⚠ fill line naming the tap, then the ✗ saying it was sent', async () => {
      const fake = hidingFake();
      const real = fake.uiTree.bind(fake);
      fake.uiTree = async () => {
        if (fake.taps.includes('login_title')) throw new Error('WDA /source failed: connection refused');
        return real();
      };
      const error = (await FlowEngine.run(configured('      - fill: { id: login_password, value: secret, dismissKeyboard: true }'), fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
      expect(error).toBeInstanceOf(FlowError);
      expect(error.trace.slice(1)).toEqual([
        { action: '⚠ fill', detail: 'the soft keyboard was up after the fill; tapped id:"login_title" to hide it, and the read after it failed' },
        {
          action: '✗ fill id:"login_password"',
          detail: expect.stringMatching(/^failed — After tapping id:"login_title" at \(201,303\) to hide the soft keyboard after the fill: WDA \/source failed: connection refused\. That tap may have changed the screen/),
        },
      ]);
      expect(fake.taps).toEqual(['login_password', 'login_title']);
    });

    it('…and inside optional: the skip quotes that headline, never "(not present)" — a tap was sent', async () => {
      const fake = iosFake();
      const trace = await FlowEngine.run(configured('      - optional:\n          - fill: { id: login_password, value: secret, dismissKeyboard: true }'), fake, FAST, { flow: 'f' });
      expect(trace.slice(1, -1)).toEqual([
        { action: '⚠ fill', detail: 'the soft keyboard was up after the fill; tapped id:"login_title" to hide it, still up' },
        { action: 'optional', detail: expect.stringMatching(/^skipped step \(Tapped id:"login_title" at \(201,303\) to hide the soft keyboard after the fill/) },
      ]);
    });

    it('fill … dismissKeyboard: true with the band up and nothing configured: a ⚠ fill line that the keyboard was left up, the fill line, and NO enter (the blind key submitted, K5d)', async () => {
      const fake = iosFake();
      const trace = await FlowEngine.run(flow('      - fill: { id: login_password, value: secret, dismissKeyboard: true }'), fake, FAST, { flow: 'f' });
      expect(trace).toEqual([
        { action: 'flow f', detail: 'start' },
        { action: '⚠ fill', detail: 'id:"login_password": the soft keyboard is up and was left up: no dismissal is configured — the next tap under it will be refused' },
        { action: 'fill', detail: 'id:"login_password" = secret' },
        { action: 'flow f', detail: 'done' },
      ]);
      expect(fake.keys).toEqual([]);
      expect(fake.taps).toEqual(['login_password']);
    });

    it('fill … dismissKeyboard: true with no band (the HID typing parked the keyboard, or an idb tree): nothing pressed, nothing tapped, the plain fill line', async () => {
      const fake = iosFake(false);
      const trace = await FlowEngine.run(configured('      - fill: { id: login_password, value: secret, dismissKeyboard: true }'), fake, FAST, { flow: 'f' });
      expect(trace.map((t) => t.action)).toEqual(['flow f', 'fill', 'flow f']);
      expect(trace[1].detail).toBe('id:"login_password" = secret');
      expect(fake.keys).toEqual([]);
      expect(fake.taps).toEqual(['login_password']);
    });

    it('the measured flow: fill, fill, tap login_submit under the band — passes with the title tapped between the last fill and the submit, by the guard', async () => {
      const fake = hidingFake();
      fake.live().children.splice(1, 0, node({ role: 'textfield', identifier: 'login_username', rect: { x: 90, y: 400, width: 222, height: 20 } }));
      const trace = await FlowEngine.run(configured('      - fill: { id: login_username, value: user }\n      - fill: { id: login_password, value: secret }\n      - tap: { id: login_submit }'),
        fake,
        FAST, { flow: 'f' });
      expect(trace.map((t) => `${t.action}: ${t.detail}`)).toEqual([
        'flow f: start',
        'fill: id:"login_username" = user',
        'fill: id:"login_password" = secret',
        '⚠ tap: the soft keyboard covered id:"login_submit"; hidden by tapping id:"login_title" before tapping',
        'tap: id:"login_submit"',
        'flow f: done',
      ]);
      expect(fake.taps).toEqual(['login_username', 'login_password', 'login_title', 'login_submit']);
    });
  });
});

describe('a reach rung whose requires: re-enters the state being ensured', () => {
  // Not a config error (flow/config.ts, rejectDetectCycles): the mutual
  // login/logout shape works from either state on the loop. From a third
  // screen, unguarded, the nested ladder would re-run the same first rung
  // forever — no step runs between the two entries, so the screen never
  // changes and the call would hang. The re-entry fails the rung that closed
  // the loop (a ReentryError naming it, NOT terminal): the ladder escalates as
  // for any failed rung, and with no rung left the call fails fast with that
  // error.
  const LOOP = parseConfig(`
app: {}
states:
  logged_in: { detect: { element: { id: home } }, reach: [login] }
  login_screen: { detect: { element: { id: login_btn } }, reach: [logout] }
flows:
  login: { requires: login_screen, steps: [ { tap: { id: login_btn } } ] }
  logout: { requires: logged_in, steps: [ { tap: { id: logout_btn } } ] }
`);
  const loopScreens = () => {
    resetLayout();
    return {
      home: screen(el({ identifier: 'home', role: 'text', label: 'Home' }), el({ role: 'button', identifier: 'logout_btn', label: 'Log out' })),
      login: screen(el({ role: 'button', identifier: 'login_btn', label: 'Log in' })),
      onboarding: screen(el({ identifier: 'onboarding', role: 'text', label: 'Welcome' })),
    };
  };
  const loopFake = (start: string) =>
    new FakeAdapter(loopScreens(), start, (id, self) => {
      if (id === 'login_btn') self.current = 'home';
      if (id === 'logout_btn') self.current = 'login';
    });

  it('works from the login screen', async () => {
    const fake = loopFake('login');
    const trace = await FlowEngine.run(LOOP, fake, FAST, { state: 'logged_in' });
    expect(fake.taps).toEqual(['login_btn']);
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after login' });
  });

  it('works from the logged-in side', async () => {
    const fake = loopFake('home');
    const trace = await FlowEngine.run(LOOP, fake, FAST, { state: 'login_screen' });
    expect(fake.taps).toEqual(['logout_btn']);
    expect(trace.at(-1)).toEqual({ action: 'state login_screen', detail: 'reached after logout' });
  });

  /**
   * Counts tree reads, and flips the fake to a screen the ensured state
   * detects (`home` by default) at read `flipAt` (100 by default) — far past
   * anything the guarded engine reads. Without the guard the loop then ends by itself and the
   * test fails by ASSERTION, rather than spinning the worker until the heap
   * is gone.
   */
  const countReads = (fake: FakeAdapter, detected = 'home', flipAt = 100) => {
    const read = fake.uiTree.bind(fake);
    const counter = { reads: 0 };
    fake.uiTree = async () => {
      if (++counter.reads === flipAt) fake.current = detected;
      return read();
    };
    return counter;
  };
  const failure = async (run: Promise<unknown>): Promise<FlowError> => {
    try {
      await run;
    } catch (e) {
      if (e instanceof FlowError) return e;
      throw e;
    }
    throw new Error('expected the run to fail');
  };

  it('fails fast from a third screen, naming the loop, and taps nothing', async () => {
    const fake = loopFake('onboarding');
    const counter = countReads(fake);
    const e = await failure(FlowEngine.run(LOOP, fake, FAST, { state: 'logged_in' }));
    expect(e.message).toContain(
      'ensure_state logged_in re-entered itself: states.logged_in → flows.login → states.login_screen → flows.logout → states.logged_in — ' +
        'no state on this loop is on screen, so its rungs can only call each other; start from a screen one of them detects, or drop the requires: that closes the loop',
    );
    expect(fake.taps).toEqual([]);
    // Bounded: each state is on the ensuring stack at most once, so the
    // failure is bounded by the product of the loop's rung counts (one rung
    // each here); no step runs in a re-entry subtree, so it costs reads only.
    expect(counter.reads).toBeLessThan(20);
    // Not terminal: each ladder logged its failed rung and went on to salvage.
    expect(e.trace.map((t) => t.action)).toEqual(expect.arrayContaining(['⚠ reach logout', '⚠ reach login']));
  });

  it('escalates to a declared fallback rung past the loop', async () => {
    // `reach: [login, hard_login]`: login's requires: closes the loop on a
    // third screen, and hard_login — the fallback the author declared for
    // exactly a screen login cannot handle — still gets its turn.
    const cfg = parseConfig(`
app: {}
states:
  logged_in: { detect: { element: { id: home } }, reach: [login, hard_login] }
  login_screen: { detect: { element: { id: login_btn } }, reach: [logout] }
flows:
  login: { requires: login_screen, steps: [ { tap: { id: login_btn } } ] }
  logout: { requires: logged_in, steps: [ { tap: { id: logout_btn } } ] }
  hard_login: { steps: [ { tap: { id: hard_btn } } ] }
`);
    resetLayout();
    const fake = new FakeAdapter(
      {
        home: screen(el({ identifier: 'home', role: 'text', label: 'Home' })),
        onboarding: screen(el({ role: 'button', identifier: 'hard_btn', label: 'Start' })),
      },
      'onboarding',
      (id, self) => {
        if (id === 'hard_btn') self.current = 'home';
      },
    );
    const counter = countReads(fake);
    const trace = await FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 'logged_in' });
    expect(fake.taps).toEqual(['hard_btn']);
    expect(trace.find((t) => t.action === '⚠ reach login')?.detail).toMatch(/^failed, escalating to hard_login — .*re-entered itself/);
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after hard_login' });
    expect(counter.reads).toBeLessThan(20);
  });

  it('lets a re-entered state that IS detected by now answer "already active"', async () => {
    // A cold launch can render between two probes: the first read is the
    // third screen, the third read is home. The re-entry check sits after the
    // entry probe, so the loop then unwinds as it would from the logged-in
    // side. That is also its cost: the OUTER entry's read was stale, so the
    // call pays a spurious logout and login to end up where the app already
    // was — pinned below rather than hidden. With a destructive unwinding
    // rung (a `reset` launching with clearState) the same stale read costs a
    // wipe of a logged-in app, as it did on fb171ef (1225d63 on main).
    const fake = loopFake('onboarding');
    const read = fake.uiTree.bind(fake);
    let reads = 0;
    fake.uiTree = async () => {
      if (++reads === 3) fake.current = 'home';
      return read();
    };
    const trace = await FlowEngine.run(LOOP, fake, FAST, { state: 'logged_in' });
    expect(fake.taps).toEqual(['logout_btn', 'login_btn']);
    expect(trace.at(-1)).toEqual({ action: 'state logged_in', detail: 'reached after login' });
  });

  it('fails a rung that requires its own state and escalates to the next rung', async () => {
    const cfg = parseConfig(`
app: {}
states:
  s: { detect: { element: { id: s_root } }, reach: [f, g] }
flows:
  f: { requires: s, steps: [ { tap: { id: welcome } } ] }
  g: { steps: [ { tap: { id: welcome } } ] }
`);
    resetLayout();
    const fake = new FakeAdapter(
      {
        other: screen(el({ role: 'button', identifier: 'welcome', label: 'Welcome' })),
        s: screen(el({ identifier: 's_root', role: 'text', label: 'S' })),
      },
      'other',
      (id, self) => {
        if (id === 'welcome') self.current = 's';
      },
    );
    const counter = countReads(fake, 's');
    const trace = await FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 's' });
    expect(counter.reads).toBeLessThan(20);
    expect(fake.taps).toEqual(['welcome']);
    expect(trace.find((t) => t.action === '⚠ reach f')?.detail).toContain(
      'ensure_state s re-entered itself: states.s → flows.f → states.s — no state on this loop is on screen',
    );
    expect(trace.at(-1)).toEqual({ action: 'state s', detail: 'reached after g' });
  });

  it('still refuses a destructive next rung on an unread screen — escalation meets the never-wipes-blind check', async () => {
    // Every read is bare, so the re-entry says the loop's states could not be
    // READ, and the escalation into the destructive g is refused by the
    // second look, as any destructive rung on an unread probe is.
    const cfg = parseConfig(`
app: {}
states:
  s: { detect: { element: { id: s_root } }, reach: [f, g] }
flows:
  f: { requires: s, steps: [ { tap: { id: welcome } } ] }
  g: { destructive: true, steps: [ { tap: { id: welcome } } ] }
`);
    resetLayout();
    const fake = new FakeAdapter({ splash: screen(), s: screen(el({ identifier: 's_root', role: 'text', label: 'S' })) }, 'splash');
    // The second look polls its whole window (~60 reads here), so the flip
    // sits further out.
    const counter = countReads(fake, 's', 1_000);
    const e = await failure(FlowEngine.run(cfg, fake, { ...FAST, reachRecheckMs: 20 }, { state: 's' }));
    expect(e.message).toMatch(/Refused to run reach flow "g" for state "s"/);
    expect(fake.taps).toEqual([]);
    expect(e.trace.find((t) => t.action === '⚠ reach f')?.detail).toContain(
      "ensure_state s re-entered itself: states.s → flows.f → states.s — none of this loop's states could be read on this probe (every UI tree read was bare",
    );
    expect(e.trace.some((t) => t.action === '⛔ reach g')).toBe(true);
    expect(counter.reads).toBeLessThan(1_000);
  });

  // Only NESTING counts. Each of the two below ensures one state twice inside
  // another's ladder, one after the other, with the state not detected on the
  // second entry: a stack that forgot to pop would call that a re-entry.
  const SEQ = (reach: string) => parseConfig(`
app: {}
states:
  s: { detect: { element: { id: s_root } }, reach: ${reach} }
  t: { detect: { element: { id: t_root } }, reach: [to_t] }
flows:
  to_t: { steps: [ { tap: { id: to_t_btn } } ] }
  f1: { requires: t, steps: [ { tap: { id: go } } ] }
  f2: { requires: t, steps: [ { tap: { id: go } } ] }
  stall: { steps: [ { tap: { id: stall_btn } } ] }
`);
  const seqFake = () => {
    resetLayout();
    let gone = 0;
    // `go` leads away from t the first time (s not reached) and into s the second.
    return new FakeAdapter(
      {
        a: screen(el({ role: 'button', identifier: 'to_t_btn', label: 'To T' }), el({ role: 'button', identifier: 'stall_btn', label: 'Stall' })),
        t: screen(el({ identifier: 't_root', role: 'text', label: 'T' }), el({ role: 'button', identifier: 'go', label: 'Go' })),
        s: screen(el({ identifier: 's_root', role: 'text', label: 'S' })),
      },
      'a',
      (id, self) => {
        if (id === 'to_t_btn') self.current = 't';
        if (id === 'go') self.current = ++gone === 1 ? 'a' : 's';
      },
    );
  };

  it('does not call a second, sequential ensure of the same state a re-entry (escalation)', async () => {
    const fake = seqFake();
    const trace = await FlowEngine.run(SEQ('[f1, f2]'), fake, { ...FAST, reachRecheckMs: 20 }, { state: 's' });
    expect(fake.taps).toEqual(['to_t_btn', 'go', 'to_t_btn', 'go']);
    expect(trace.at(-1)).toEqual({ action: 'state s', detail: 'reached after f2' });
  });

  it('does not call the recovery pass re-running a rung whose requires: was met before a re-entry', async () => {
    const fake = seqFake();
    const trace = await FlowEngine.run(SEQ('[f1, stall]'), fake, { ...FAST, reachRecheckMs: 20 }, { state: 's' });
    expect(fake.taps).toEqual(['to_t_btn', 'go', 'stall_btn', 'to_t_btn', 'go']);
    expect(trace.at(-1)).toEqual({ action: 'state s', detail: 'reached after recovery f1' });
  });
});

// THE ORDER SEEN (ADR 0024) reaches a flow's tap: the engine wires the eyes into every tap (its `acting`), so the lab's
// menu row W — listed in reading order before the row C it is drawn over — is tapped once the screenshot shows it on top.
describe('a flow tap on a control the listing does not order — the eyes wired', () => {
  it('blur-menu (idb): tap W → W tapped at its centre, one screenshot taken', async () => {
    const lab = (name: string) => readFile(new URL(`../fixtures/truth/ios-iphone17-ios27/${name}`, import.meta.url));
    const fake = new FakeAdapter({ menu: parseIdbDescribeAll((await lab('blur-menu.idb.json')).toString('utf8')) }, 'menu');
    fake.platform = 'ios';
    fake.viewportSize = { width: 402, height: 874 };
    fake.nextScreenshot = await lab('blur-menu.png');
    const cfg = parseConfig(`
app:
  ios: { bundleId: lab.app }
flows:
  menu:
    steps:
      - tap: { id: lab.blur-menu.W }
`);
    await FlowEngine.run(cfg, fake, FAST, { flow: 'menu' });
    expect(fake.taps).toEqual(['lab.blur-menu.W']);
    expect(fake.screenshots).toHaveLength(1);
  });

  it('rn-wrapper B and H, headers read over their own wrappers: tapped, and a ⚠ tap line names each wrapper', async () => {
    const lab = (name: string) => readFile(new URL(`../fixtures/truth/android-rn-averi_lab-api33/${name}`, import.meta.url));
    const fake = new FakeAdapter({ s: parseDump((await lab('rn-wrapper.xml')).toString('utf8')) }, 's');
    fake.viewportSize = { width: 1080, height: 2220 };
    fake.nextScreenshot = await lab('rn-wrapper.png');
    const cfg = parseConfig(`
app:
  android: { package: lab.app }
flows:
  wrapper:
    steps:
      - tap: { id: lab.rn-wrapper.B }
      - tap: { id: lab.rn-wrapper.H }
`);
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'wrapper' });
    const warned = trace.filter((t) => t.action === '⚠ tap');
    expect(warned).toHaveLength(2);
    expect(warned[1]?.detail).toContain('lab.rn-wrapper.H.slot (73,391 935x137) lies on it');
    expect(warned[0]?.detail).toMatch(/^id:"lab\.rn-wrapper\.B": other id:lab\.rn-wrapper\.B\.slot \(73,2008 291x137\) lies on it, read as its own wrapper/);
  });

  it('and a fill of what is so drawn and marks itself no text field: a ⚠ fill line names the wrapper', async () => {
    const lab = (name: string) => readFile(new URL(`../fixtures/truth/android-rn-averi_lab-api33/${name}`, import.meta.url));
    const tree = parseDump((await lab('rn-wrapper.xml')).toString('utf8'));
    const field = [...everyNode(tree)].find((n) => n.identifier === 'lab.rn-wrapper.B');
    const fake = new FakeAdapter({ s: tree }, 's');
    fake.typeText = async (text: string) => void (field!.value = text);
    fake.viewportSize = { width: 1080, height: 2220 };
    fake.nextScreenshot = await lab('rn-wrapper.png');
    const cfg = parseConfig(`
app:
  android: { package: lab.app }
flows:
  wrapper:
    steps:
      - fill: { id: lab.rn-wrapper.B, value: "1" }
`);
    const trace = await FlowEngine.run(cfg, fake, FAST, { flow: 'wrapper' });
    expect(trace.filter((t) => t.action === '⚠ fill').map((t) => t.detail)).toContainEqual(expect.stringContaining('B.slot (73,2008 291x137) lies on it, read as its own wrapper'));
  });

  it('blur-menu (idb): tap D, which nothing overlaps → tapped, no screenshot — the eyes are asked only of a cover the listing does not order', async () => {
    const lab = (name: string) => readFile(new URL(`../fixtures/truth/ios-iphone17-ios27/${name}`, import.meta.url));
    const fake = new FakeAdapter({ menu: parseIdbDescribeAll((await lab('blur-menu.idb.json')).toString('utf8')) }, 'menu');
    fake.platform = 'ios';
    fake.viewportSize = { width: 402, height: 874 };
    fake.nextScreenshot = await lab('blur-menu.png');
    const cfg = parseConfig(`
app:
  ios: { bundleId: lab.app }
flows:
  menu:
    steps:
      - tap: { id: lab.blur-menu.D }
`);
    await FlowEngine.run(cfg, fake, FAST, { flow: 'menu' });
    expect(fake.taps).toEqual(['lab.blur-menu.D']);
    expect(fake.screenshots).toHaveLength(0);
  });
});

// D35 → L5 (ADR 0040): an engine built WITHOUT pollMs (production) leaves the settle cadence to the adapter's fact —
// a flow tap's and fill's settle — while its own 500 still paces everything else: the fill's value poll (passed
// explicitly), `wait:`, the `optional:` probe and detect. An engine given pollMs pins it everywhere.
describe('the settle cadence is the adapter\'s when the engine pins none (ADR 0040)', () => {
  const cfg = parseConfig(`
app:
  android: { package: md.bank.app }
states:
  home:
    detect:
      any:
        - element: { id: home_root }
    reach: [go_home]
flows:
  tap_it:
    steps:
      - tap: { id: go }
  fill_it:
    steps:
      - fill: { id: amount, value: abc }
  wait_it:
    steps:
      - wait: { element: { id: later }, timeout: 2s }
  optional_it:
    steps:
      - optional:
          - tap: { id: absent }
  go_home:
    steps:
      - tap: { id: go }
      - wait: { element: { id: home_root }, timeout: 2s }
`);
  const PRODUCTION = (): EngineOptions => ({ env: TEST_ENV, session: new EngineSession() });

  /** A fake over a start screen (a button, a field) whose `go` leads home; `fact` is its settle cadence. */
  const device = (fact: number | undefined) => {
    resetLayout();
    const fake = new FakeAdapter(
      {
        start: screen(el({ role: 'button', identifier: 'go' }), el({ role: 'textfield', identifier: 'amount' })),
        home: screen(el({ identifier: 'home_root' })),
      },
      'start',
      (id, self) => {
        if (id === 'go') self.current = 'home';
      },
    );
    if (fact !== undefined) fake.settleCadenceMs = fact;
    return fake;
  };

  beforeEach(() => resetSleeps());

  it('a `tap:` step settles at the fact', async () => {
    const fake = device(300);
    await FlowEngine.run(cfg, fake, PRODUCTION(), { flow: 'tap_it' });
    expect(fake.taps).toEqual(['go']);
    expect(sleeps).toEqual([300]);
  });

  it('a `fill:` step settles at the fact, and its value poll stays the engine\'s 500', async () => {
    const fake = device(300);
    lateTyping(fake);
    await FlowEngine.run(cfg, fake, PRODUCTION(), { flow: 'fill_it' });
    expect(fake.typed).toEqual(['abc']);
    expect(sleeps).toEqual([300, DEFAULT_FOCUS_DELAY_MS, 500]); // the settle, the focus delay, one value-poll round
  });

  it('a `wait:` step is not a settle: it polls at 500 whatever the fact', async () => {
    const fake = device(300);
    let reads = 0;
    const origTree = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++ === 0 ? origTree() : screen(el({ identifier: 'later' })));
    await FlowEngine.run(cfg, fake, PRODUCTION(), { flow: 'wait_it' });
    expect(sleeps).toEqual([500]);
  });

  it('an `optional:` probe is not a settle: it polls at 500 whatever the fact', async () => {
    const fake = device(300);
    await FlowEngine.run(cfg, fake, PRODUCTION(), { flow: 'optional_it' });
    expect(sleeps.length).toBeGreaterThan(0);
    expect(new Set(sleeps)).toEqual(new Set([500]));
  });

  it('an ensure_state-shaped run (detect → reach: a tap, a wait): only the tap\'s pause moves', async () => {
    const withFact = device(300);
    await FlowEngine.run(cfg, withFact, PRODUCTION(), { state: 'home' });
    const atFact = [...sleeps];
    resetSleeps();
    const without = device(undefined);
    await FlowEngine.run(cfg, without, PRODUCTION(), { state: 'home' });
    expect(withFact.taps).toEqual(['go']);
    expect(without.taps).toEqual(['go']);
    expect(atFact.length).toBe(sleeps.length);
    const moved = atFact.flatMap((ms, i) => (ms === sleeps[i] ? [] : [[sleeps[i], ms]]));
    expect(moved).toEqual([[500, 300]]);
  });

  it('an engine given pollMs pins it over the fact', async () => {
    const fake = device(300);
    await FlowEngine.run(cfg, fake, { ...PRODUCTION(), pollMs: 2 }, { flow: 'tap_it' });
    expect(sleeps).toEqual([2]);
  });
});

// A202: a failure's own line — `✗ <step>`, `⚠ reach <rung>`, `⚠ recovery <rung>` — quotes a read error the failure
// carries after its headline, as the `optional:` skip line does: "Timed out … to appear" alone is a slow screen's words
// on a device that was never read. The read error's later lines are said once per reply (A165's `↳ read error` line).
describe('a failure line quotes the read error its failure carries (A202)', () => {
  const OFFLINE = 'device offline\nReconnect it: adb reconnect';
  const QUOTE = '(last UI tree read failed: device offline)';
  const ladder = parseConfig(`
app: { android: { package: md.bank.app } }
states:
  home:
    detect: { element: { id: home } }
    reach: [first, second]
flows:
  first:
    steps:
      - type: { value: down }
      - tap: { id: menu, timeout: 50ms }
  second:
    steps:
      - type: { value: up }
      - tap: { id: menu, timeout: 50ms }
  f:
    steps:
      - wait: { element: { id: home }, timeout: 50ms }
`);
  /** A device whose reads fail with OFFLINE while `offline`; `type: down` / `type: up` take it down and bring it back. */
  const flaky = (offline: boolean) => {
    resetLayout();
    const fake = new FakeAdapter({ out: screen(el({ role: 'button', identifier: 'login' })), home: screen(el({ role: 'button', identifier: 'home' }), el({ role: 'button', identifier: 'menu' })) }, 'out');
    const state = { offline };
    const read = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      if (state.offline) throw new Error(OFFLINE);
      return read();
    };
    const typeText = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      if (text === 'down') state.offline = true;
      if (text === 'up') {
        state.offline = false;
        fake.current = 'home';
      }
      return typeText(text);
    };
    return { fake, state };
  };

  it('a failing step: its ✗ line says the read error\'s first line; the advice is said once, beneath the failure\'s headline', async () => {
    const { fake } = flaky(true);
    const error = (await FlowEngine.run(ladder, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error).toBeInstanceOf(FlowError);
    expect(error.trace.find((t) => t.action.startsWith('✗'))).toEqual({
      action: '✗ wait id:"home"',
      detail: `failed — Timed out after 50ms waiting for element id:"home" ${QUOTE}`,
    });
    expect(error.trace.map((t) => t.action)).not.toContain('↳ read error');
    expect(error.message.match(/Reconnect it/g)).toHaveLength(1);
  });

  it('…and a step that failed with its reads coming back: the ✗ line is its headline alone, as before', async () => {
    const { fake } = flaky(false);
    const error = (await FlowEngine.run(ladder, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error).toBeInstanceOf(FlowError);
    expect(error.trace.find((t) => t.action.startsWith('✗'))).toEqual({
      action: '✗ wait id:"home"',
      detail: 'failed — Timed out after 50ms waiting for element id:"home"',
    });
    expect(error.message).not.toContain('read error');
  });

  it('a rung that failed on a read error, the next reaching the state: ✗ and ⚠ reach quote it, the advice once after the first', async () => {
    const { fake } = flaky(false);
    const trace = await FlowEngine.run(ladder, fake, FAST, { state: 'home' });
    const tapTimedOut = `Timed out after 50ms waiting for element id:"menu" to appear ${QUOTE}`;
    const at = trace.findIndex((t) => t.action.startsWith('✗'));
    expect(trace.slice(at, at + 3)).toEqual([
      { action: '✗ tap id:"menu"', detail: `failed — ${tapTimedOut}` },
      { action: '↳ read error', detail: 'Reconnect it: adb reconnect' },
      { action: '⚠ reach first', detail: `failed, escalating to second — ${tapTimedOut}` },
    ]);
    expect(trace.filter((t) => t.action === '↳ read error')).toHaveLength(1);
    expect(trace.at(-1)).toEqual({ action: 'state home', detail: 'reached after second' });
  });

  it('a ladder that never reads: the last rung\'s ⚠ reach and the recovery\'s ⚠ lines quote it too, the advice said once in the failure', async () => {
    const { fake, state } = flaky(true);
    const typeText = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      await typeText(text);
      state.offline = true; // `up` brings nothing back here
    };
    const error = (await FlowEngine.run(ladder, fake, FAST, { state: 'home' }).catch((e: unknown) => e)) as FlowError;
    expect(error).toBeInstanceOf(FlowError);
    const failures = error.trace.filter((t) => /^(✗|⚠ reach|⚠ recovery)/.test(t.action) && t.detail?.startsWith('failed') === true);
    expect(failures.map((t) => t.action)).toEqual(expect.arrayContaining(['✗ tap id:"menu"', '⚠ reach first', '⚠ reach second', '⚠ recovery first']));
    for (const t of failures) expect(t.detail).toContain(`to appear ${QUOTE}`);
    expect(error.trace.map((t) => t.action)).not.toContain('↳ read error');
    expect(error.message.match(/Reconnect it/g)).toHaveLength(1);
  });
});

// A203: a launch whose foreground wait a failed tree read stopped — its `⚠ launch` line quotes the read's first line,
// the advice it carries said once per run on the `↳ read error` line beneath the first.
describe('a launch note that quotes a failed read says its advice once (A203)', () => {
  const twice = parseConfig(`
app: { ios: { bundleId: dev.averi.lab } }
flows:
  f:
    steps:
      - launch: {}
      - launch: {}
`);
  const DETAIL = 'could not check that dev.averi.lab is in front (idb: connection refused)';
  const launching = (answer: AppHolder) => {
    const fake = new FakeAdapter(buildScreens(), 'dashboard');
    fake.platform = 'ios';
    fake.launch = async () => answer;
    return fake;
  };

  it('two launches on a failing read: the advice after the first `⚠ launch` line, not after the second', async () => {
    const fake = launching({ holder: 'unknown', wait: 'unchecked', app: 'dev.averi.lab', detail: DETAIL, readAdvice: 'Restart idb: idb kill' });
    const trace = await FlowEngine.run(twice, fake, FAST, { flow: 'f' });
    expect(trace.slice(1, -1)).toEqual([
      { action: 'launch', detail: 'dev.averi.lab' },
      { action: '⚠ launch', detail: DETAIL },
      { action: '↳ read error', detail: 'Restart idb: idb kill' },
      { action: 'launch', detail: 'dev.averi.lab' },
      { action: '⚠ launch', detail: DETAIL },
    ]);
  });

  it('a later step failing on a read that carries the same advice: the launch\'s `↳` line dropped, the advice once in the failure, a secret typed after the launch redacted everywhere', async () => {
    const advice = 'Restart idb: hunter2secret was the last key';
    const flow = parseConfig(`
app: { ios: { bundleId: dev.averi.lab } }
flows:
  f:
    steps:
      - launch: {}
      - type: { value: "\${TEST_PASSWORD}" }
      - wait: { element: { id: home }, timeout: 50ms }
`);
    const fake = launching({ holder: 'unknown', wait: 'unchecked', app: 'dev.averi.lab', detail: DETAIL, readAdvice: advice });
    fake.uiTree = async () => {
      throw new Error(`idb: connection refused\n${advice}`);
    };
    const error = (await FlowEngine.run(flow, fake, FAST, { flow: 'f' }).catch((e: unknown) => e)) as FlowError;
    expect(error).toBeInstanceOf(FlowError);
    expect(error.trace.map((t) => t.action)).toContain('⚠ launch');
    expect(error.trace.map((t) => t.action)).not.toContain('↳ read error');
    expect(error.message.match(/was the last key/g)).toHaveLength(1);
    expect(error.message).not.toContain('hunter2secret');
    expect(JSON.stringify(error.trace)).not.toContain('hunter2secret');
  });

  it('…and a note with no read error carried: no `↳` line', async () => {
    const fake = launching({ holder: 'unknown', wait: 'unchecked', app: 'dev.averi.lab', detail: DETAIL });
    const trace = await FlowEngine.run(twice, fake, FAST, { flow: 'f' });
    expect(trace.map((t) => t.action)).not.toContain('↳ read error');
  });
});
