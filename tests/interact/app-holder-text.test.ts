import { describe, expect, it } from 'vitest';
import type { AppHolder, ChooserSheet, LinkAlert } from '../../src/adapters/types.js';
import { appHolderText, heldReadAdvice, holdsTheApp } from '../../src/interact/app-holder-text.js';

// A10 (ADR 0041's and ADR 0032's A10 amendments): every word about what holds the app, pinned through the module's one
// interface: the subject (a link or an app) and the closed answer. The kind of holder decides the wording; no platform
// is passed. The expected strings are the replies' bytes, as ADR 0032's D54/D56/D57 and ADR 0041's D55/D55b/D55c state
// them.

const LINK = { link: 'averilab://d54' };
const APP = { app: 'dev.averi.lab' };

const alertOf = (alert: LinkAlert): AppHolder => ({ holder: 'alert', alert });
const OPEN_IN: LinkAlert = {
  title: 'Open in “AveriLab”?',
  buttons: [
    { label: 'Cancel', centre: { x: 127, y: 474 } },
    { label: 'Open', centre: { x: 275, y: 474 } },
  ],
  asksForApp: true,
};
const ANOTHER: LinkAlert = { title: 'Allow “Lab” to use your location?', buttons: [{ label: 'Allow Once', centre: { x: 201, y: 500 } }], asksForApp: false };

/** D57's advice: a tap by the button's label first, its x and y the fallback, none by averi, and what the alert holds back. */
const ALERT_ADVICE =
  'Answer it with tap text:"<label>" for the button you mean, or a tap at its x and y (averi taps nothing itself); ' +
  'every launch stays behind the alert until it is answered';

describe('no holder named: no text', () => {
  it('for a link and for a launch', () => {
    expect(appHolderText(LINK, { holder: 'none' })).toBeUndefined();
    expect(appHolderText(APP, { holder: 'none' })).toBeUndefined();
  });
});

// D48, D49a: the wait did not confirm the app and knows no holder. The lead about what may hold it is these words; the
// `detail` is the wait's own, about its tree source. The strings are the replies' bytes (tests/adapters/ios-deep-link.test.ts
// pins them through a real adapter too).
describe('nothing known to hold it: the foreground wait could not confirm the app (D48, D49a)', () => {
  const DETAIL = '3 s after opening averilab://d49 in dev.averi.lab, WebDriverAgent still read com.apple.MobileAddressBook as the active app';
  const SAW: AppHolder = { holder: 'unknown', wait: 'saw', app: 'dev.averi.lab', detail: DETAIL };
  const UNCHECKED: AppHolder = { holder: 'unknown', wait: 'unchecked', app: 'dev.averi.lab', detail: DETAIL };
  const NOT_ASKED: AppHolder = { holder: 'unknown', wait: 'not-asked', app: 'dev.averi.lab' };

  it('a link, another app read to the bound: iOS may be asking, or another app, take a screenshot and answer it, then the detail', () => {
    expect(appHolderText(LINK, SAW)).toBe(
      'averi did not see dev.averi.lab come forward after the link: iOS may be asking to confirm it ("Open in “…”?") ' +
        'or another app may be in front — take a screenshot, and if it shows a system alert, answer it (every launch ' +
        `stays behind it until then). ${DETAIL}`,
    );
  });

  it('a link, the wait could not tell: no "did not see", the same advice, then the detail', () => {
    expect(appHolderText(LINK, UNCHECKED)).toBe(
      'averi could not check that dev.averi.lab came forward after the link: if iOS asks to confirm it ("Open in “…”?"), ' +
        'the link waits behind the alert — take a screenshot, and if it shows a system alert, answer it (every launch ' +
        `stays behind it until then). ${DETAIL}`,
    );
  });

  it('a link, WebDriverAgent not up: said, not silent', () => {
    expect(appHolderText(LINK, NOT_ASKED)).toBe(
      'whether dev.averi.lab came forward after the link was not checked (WebDriverAgent is not running yet) — ' +
        'if iOS asks "Open in “…”?", answer it (a screenshot shows it)',
    );
  });

  it('a launch: the detail alone, either way; a WebDriverAgent not up says nothing', () => {
    expect(appHolderText(APP, SAW)).toBe(DETAIL);
    expect(appHolderText(APP, UNCHECKED)).toBe(DETAIL);
    expect(appHolderText(APP, NOT_ASKED)).toBeUndefined();
  });

  const TAIL = '. A screenshot does tell one thing here: whether a system alert is in front (answer it) or the home screen still is';

  it("idb's tree SpringBoard's to the bound: a screenshot tells a system alert from the home screen, after the detail, on both verbs", () => {
    const onSpringBoard: AppHolder = { holder: 'unknown', wait: 'saw', app: 'dev.averi.lab', detail: DETAIL, springBoardTree: true };
    expect(appHolderText(APP, onSpringBoard)).toBe(`${DETAIL}${TAIL}`);
    expect(appHolderText(LINK, onSpringBoard)).toBe(
      'averi did not see dev.averi.lab come forward after the link: iOS may be asking to confirm it ("Open in “…”?") ' +
        'or another app may be in front — take a screenshot, and if it shows a system alert, answer it (every launch ' +
        `stays behind it until then). ${DETAIL}${TAIL}`,
    );
  });
});

// A203: a wait a failed tree read stopped carries the read error's later lines; the text says its first line only.
describe('heldReadAdvice: what the text leaves out of a failed read, for the reply\'s `↳ read error` line', () => {
  it("an unchecked wait's carried advice, and the text without it", () => {
    const stopped: AppHolder = { holder: 'unknown', wait: 'unchecked', app: 'dev.averi.lab', detail: 'x', readAdvice: 'Restart idb' };
    expect(heldReadAdvice(stopped)).toBe('Restart idb');
    expect(appHolderText({ app: 'dev.averi.lab' }, stopped)).toBe('x');
  });

  it('none for every other answer', () => {
    expect(heldReadAdvice({ holder: 'unknown', wait: 'unchecked', app: 'dev.averi.lab', detail: 'x' })).toBeUndefined();
    expect(heldReadAdvice({ holder: 'unknown', wait: 'saw', app: 'dev.averi.lab', detail: 'x' })).toBeUndefined();
    expect(heldReadAdvice({ holder: 'unknown', wait: 'not-asked', app: 'dev.averi.lab' })).toBeUndefined();
    expect(heldReadAdvice({ holder: 'none' })).toBeUndefined();
  });

  // Only an unchecked wait's: the types hold the field there alone, and this pins that the rule, not the field's
  // presence, decides — an answer of another kind that somehow held one says none.
  it("never another kind's, whatever it holds", () => {
    const stray = (answer: object) => answer as AppHolder;
    expect(heldReadAdvice(stray({ holder: 'unknown', wait: 'saw', app: 'dev.averi.lab', detail: 'x', readAdvice: 'Restart idb' }))).toBeUndefined();
    expect(heldReadAdvice(stray({ holder: 'none', wait: 'unchecked', readAdvice: 'Restart idb' }))).toBeUndefined();
  });
});

describe('holdsTheApp: whether a holder is named, which a link\'s reply says instead of "Opened"', () => {
  it('an alert and a chooser hold it', () => {
    expect(holdsTheApp({ holder: 'alert', alert: OPEN_IN })).toBe(true);
    expect(holdsTheApp({ holder: 'chooser', chooser: { component: 'android/x.ResolverActivity' } })).toBe(true);
  });

  it('nothing named and nothing known do not', () => {
    expect(holdsTheApp({ holder: 'none' })).toBe(false);
    expect(holdsTheApp({ holder: 'unknown', wait: 'not-asked', app: 'dev.averi.lab' })).toBe(false);
    expect(holdsTheApp({ holder: 'unknown', wait: 'saw', app: 'dev.averi.lab', detail: 'x' })).toBe(false);
  });
});

describe('a system alert holds it (D54, D56, D57)', () => {
  it('a link, the title naming its app: "iOS has not opened <url> yet: it asks …", every button with its centre, the tap advice', () => {
    expect(appHolderText(LINK, alertOf(OPEN_IN))).toBe(
      'iOS has not opened averilab://d54 yet: it asks "Open in “AveriLab”?" — buttons "Cancel" at (127, 474), "Open" at ' +
        '(275, 474). Answer it with tap text:"<label>" for the button you mean, or a tap at its x and y (averi taps ' +
        'nothing itself); every launch stays behind the alert until it is answered',
    );
  });

  it('a link, the title not naming its app: "a system alert", one button, never "Open in" in averi\'s own words', () => {
    const text = appHolderText(LINK, alertOf(ANOTHER));
    expect(text).toBe(
      'iOS has not opened averilab://d54 yet: a system alert is up, "Allow “Lab” to use your location?" — button ' +
        '"Allow Once" at (201, 500). Answer it with tap text:"<label>" for the button you mean, or a tap at its x and y ' +
        '(averi taps nothing itself); every launch stays behind the alert until it is answered',
    );
    expect(text?.replace('"Allow “Lab” to use your location?"', '')).not.toMatch(/Open in|asks/);
  });

  it('a launch: "has not brought <app> forward", D48\'s read again after the advice', () => {
    const note =
      'iOS has not brought dev.averi.lab forward yet: a system alert is up, "Open in “AveriLab”?" — buttons "Cancel" at ' +
      `(127, 474), "Open" at (275, 474). ${ALERT_ADVICE} — then read again before trusting a read`;
    expect(appHolderText(APP, alertOf({ ...OPEN_IN, asksForApp: false }))).toBe(note);
    // Never "it asks" for a launch: the alert belongs to something earlier, and may name another app (D56).
    expect(appHolderText(APP, alertOf(OPEN_IN))).toBe(note);
  });

  it('a launch under a one-button alert: "button", singular', () => {
    expect(appHolderText(APP, alertOf(ANOTHER))).toBe(
      'iOS has not brought dev.averi.lab forward yet: a system alert is up, "Allow “Lab” to use your location?" — button ' +
        `"Allow Once" at (201, 500). ${ALERT_ADVICE} — then read again before trusting a read`,
    );
  });
});

const RESOLVER = 'android/com.android.internal.app.ResolverActivity';
const SHARED = { link: 'averilab://shared/open' };
const chooserOf = (sheet?: ChooserSheet): AppHolder => ({ holder: 'chooser', chooser: { component: RESOLVER, ...(sheet !== undefined && { sheet }) } });

describe('a chooser holds it, read by its component alone (D55, D55b)', () => {
  it('a link: "Android has not opened <url> yet: its chooser (<component>) is in front …", pick the app, "Just once", never "Always", BACK drops the link', () => {
    expect(appHolderText(SHARED, chooserOf())).toBe(
      'Android has not opened averilab://shared/open yet: its chooser (android/com.android.internal.app.ResolverActivity) ' +
        'is in front, asking which app opens it. Take a ui_snapshot, tap the app you mean, then its "Just once" button ' +
        'if it shows one (never "Always": it changes the device\'s default for such links); press_key back drops the ' +
        'link. averi taps nothing itself.',
    );
  });

  it("a launch: the chooser in front and the package not, no claim whose intent it answers, the advice, naming the activity", () => {
    expect(appHolderText(APP, chooserOf())).toBe(
      'Android has not brought dev.averi.lab forward yet: its chooser (android/com.android.internal.app.ResolverActivity) ' +
        'is in front, and dev.averi.lab is not. Take a ui_snapshot, tap the app you mean, then its "Just once" button if ' +
        'it shows one (never "Always": it changes the device\'s default for the intent it answers); press_key back drops ' +
        'the chooser. averi taps nothing itself. Naming the activity (`activity:` on the launch step / launch_app) starts ' +
        'it without the chooser.',
    );
  });
});

describe('a chooser holds it, its sheet read (D55c)', () => {
  const SHEET: ChooserSheet = {
    title: 'Open with',
    apps: [
      { label: 'AveriLab', centre: { x: 540, y: 1727 } },
      { label: 'AveriLab', detail: 'AveriLab twin', centre: { x: 540, y: 1881 } },
    ],
    once: { label: 'Just once', centre: { x: 723, y: 2058 }, disabled: true },
    always: { label: 'Always', centre: { x: 936, y: 2058 }, disabled: true },
  };
  /** The same chooser with a row selected (batch-11's selected tree): neither button marked. */
  const SELECTED: ChooserSheet = { ...SHEET, once: { ...SHEET.once, disabled: false }, always: { ...SHEET.always, disabled: false } };
  const LINK_HEAD =
    'Android has not opened averilab://shared/open yet: its chooser (android/com.android.internal.app.ResolverActivity) is in front, asking which app opens it. ';
  const SAYS =
    'Its sheet "Open with" lists the apps "AveriLab" at (540, 1727), "AveriLab" ("AveriLab twin") at (540, 1881) and ' +
    'the buttons "Just once" at (723, 2058) (disabled), "Always" at (936, 2058) (disabled)';
  const LINK_ADVICE =
    "Tap the app's row at its x and y (one tap only selects it and enables the buttons), then tap id:button_once " +
    "(never id:button_always: it changes the device's default for such links); press_key back drops the link. averi " +
    'taps nothing itself.';

  it("a link: the title, the apps with their rows' centres, the buttons with theirs, \"(disabled)\" where marked, then its advice", () => {
    expect(appHolderText(SHARED, chooserOf(SHEET))).toBe(`${LINK_HEAD}${SAYS}. ${LINK_ADVICE}`);
  });

  it('no title: no quoted name; one app: "app"; enabled buttons: no "(disabled)", and the tap enables nothing', () => {
    const sheet: ChooserSheet = { apps: [SHEET.apps[1]], once: SELECTED.once, always: SELECTED.always };
    expect(appHolderText(SHARED, chooserOf(sheet))).toBe(
      `${LINK_HEAD}Its sheet lists the app "AveriLab" ("AveriLab twin") at (540, 1881) and the buttons "Just once" at (723, 2058), "Always" at (936, 2058). ` +
        LINK_ADVICE.replace(' and enables the buttons', ''),
    );
  });

  it('one button disabled, the other not: the mark on that one alone, and the tap still enables the buttons', () => {
    expect(appHolderText(SHARED, chooserOf({ ...SHEET, always: SELECTED.always }))).toBe(
      `${LINK_HEAD}Its sheet "Open with" lists the apps "AveriLab" at (540, 1727), "AveriLab" ("AveriLab twin") at (540, 1881) and the buttons "Just once" at (723, 2058) (disabled), "Always" at (936, 2058). ${LINK_ADVICE}`,
    );
    expect(appHolderText(SHARED, chooserOf({ ...SHEET, once: SELECTED.once }))).toBe(
      `${LINK_HEAD}Its sheet "Open with" lists the apps "AveriLab" at (540, 1727), "AveriLab" ("AveriLab twin") at (540, 1881) and the buttons "Just once" at (723, 2058), "Always" at (936, 2058) (disabled). ${LINK_ADVICE}`,
    );
  });

  it("a launch: D55b's first sentence, the sheet, the launch's sheet advice, naming the activity", () => {
    expect(appHolderText(APP, chooserOf(SHEET))).toBe(
      'Android has not brought dev.averi.lab forward yet: its chooser (android/com.android.internal.app.ResolverActivity) ' +
        `is in front, and dev.averi.lab is not. ${SAYS}. Tap the app's row at its x and y (one tap only selects it and ` +
        "enables the buttons), then tap id:button_once (never id:button_always: it changes the device's default for the " +
        'intent it answers); press_key back drops the chooser. averi taps nothing itself. Naming the activity ' +
        '(`activity:` on the launch step / launch_app) starts it without the chooser.',
    );
  });
});
