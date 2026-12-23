import { describe, expect, it } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { deepLinkText, gestureZoneNote, launchText, sideGestureNote, snapshotNote, swipeText, tapText, typedText } from '../../src/mcp/tool-text.js';
import { emptyDialog, emptySheet, spinnerDialog, spinnerSheet } from '../helpers/bare-presented.js';
import { el, node, screen } from '../helpers/fake.js';

describe('tap and type_text response lines', () => {
  it('tapText names the selector, and the resolution note when there was one', () => {
    expect(tapText('id:go', {})).toBe('Tapped id:go');
    expect(tapText('id:go', { note: '2 matches; picked the only interactive one (button)' })).toBe(
      'Tapped id:go (2 matches; picked the only interactive one (button))',
    );
  });

  it('tapText says where the tap went when it was moved off a covered centre (2026-10-09), before the note', () => {
    const moved = 'at (201,767) — its centre (201,780) is under button "Continue to summary" (24,780 354x44), drawn over it; tapped the uncovered part 354x26';
    expect(tapText('id:p', { moved })).toBe(`Tapped id:p ${moved}`);
    expect(tapText('id:p', { note: 'a note', moved })).toBe(`Tapped id:p ${moved} (a note)`);
  });

  // D66 (docs/adr/0042-a-node-its-source-marks-not-enabled-is-said-disabled.md): a tap on a node the tree marks
  // disabled was sent, and says so on its own line below.
  it('tapText warns on its own line when the tapped node is marked disabled, after the moved part and the note', () => {
    const warn = '\n⚠ The tree marks the target disabled, the tap may do nothing; read again before relying on it.';
    expect(tapText('id:go', { disabled: true })).toBe(`Tapped id:go${warn}`);
    expect(tapText('id:go', { note: 'a note', disabled: true })).toBe(`Tapped id:go (a note)${warn}`);
    expect(tapText('id:p', { moved: 'at (1,2)', disabled: true })).toBe(`Tapped id:p at (1,2)${warn}`);
    expect(tapText('id:p', { note: 'a note', moved: 'at (1,2)', disabled: true })).toBe(`Tapped id:p at (1,2) (a note)${warn}`);
    expect(tapText('id:p', { note: 'a note', moved: 'at (1,2)' })).toBe('Tapped id:p at (1,2) (a note)');
  });

  // The type_text reply WITH a selector is interact/fill-text.ts's, pinned
  // beside the flow line in tests/interact/fill-text.test.ts.
  it('typedText (no selector: nothing read back) counts characters, singular for one', () => {
    expect(typedText(1)).toBe('Typed 1 character');
    expect(typedText(22)).toBe('Typed 22 characters');
  });
});

describe('swipe response line', () => {
  const stroke = { from: { x: 540, y: 1920 }, to: { x: 540, y: 480 } };

  it('swipeText names the stroke sent, the direction when one was given, and the box note on its own ⚠ line', () => {
    expect(swipeText(stroke)).toBe('Swiped (540,1920) → (540,480)');
    expect(swipeText({ ...stroke, direction: 'up' })).toBe('Swiped up (540,1920) → (540,480)');
    expect(swipeText({ ...stroke, direction: 'left', note: 'the UI tree could not be read; swiped over the device screen as built, 1080x2400' })).toBe(
      'Swiped left (540,1920) → (540,480)\n⚠ the UI tree could not be read; swiped over the device screen as built, 1080x2400',
    );
  });

  const up = (x: number, y: number) => ({ from: { x, y }, to: { x, y: y - 200 } });

  it('gestureZoneNote: a start at or below iOS\'s gesture band, in portrait — none above it or with no band (A201)', () => {
    const iphone = { width: 402, height: 874, statusBand: 62, gestureBand: 840 };
    expect(gestureZoneNote(up(201, 850), iphone)).toBe("the start (201,850) lies in iOS's home-indicator zone (y ≥ 840), where iOS may take the drag as a system gesture");
    expect(gestureZoneNote(up(201, 840), iphone)).toBeDefined();
    expect(gestureZoneNote(up(201, 839), iphone)).toBeUndefined();
    expect(gestureZoneNote(up(201, 850), { width: 402, height: 874 })).toBeUndefined();
    expect(gestureZoneNote(up(201, 850), { width: 874, height: 402, gestureBand: 840 })).toBeUndefined();
  });

  it('gestureZoneNote: held sideways, the sideways band — told by the size, or by a coordinate past the upright screen\'s width; a stroke that fits it upright gets none (A219)', () => {
    const iphone = { width: 402, height: 874, statusBand: 62, gestureBand: 840, sidewaysGestureBand: 382 };
    const right = { from: { x: 437, y: 390 }, to: { x: 437, y: 200 } };
    expect(gestureZoneNote(right, iphone)).toBe("the start (437,390) lies in iOS's home-indicator zone (y ≥ 382), where iOS may take the drag as a system gesture");
    expect(gestureZoneNote({ from: { x: 100, y: 382 }, to: { x: 700, y: 390 } }, iphone)).toBeDefined();
    expect(gestureZoneNote({ from: { x: 437, y: 381 }, to: { x: 437, y: 200 } }, iphone)).toBeUndefined();
    expect(gestureZoneNote(up(201, 390), iphone)).toBeUndefined();
    expect(gestureZoneNote(up(201, 390), { ...iphone, width: 874, height: 402 })).toContain('(y ≥ 382)');
    expect(gestureZoneNote(right, { width: 402, height: 874, gestureBand: 840 })).toBeUndefined();
    // A height the sideways screen does not have, at either end: the screen is upright, the stroke running off its side.
    expect(gestureZoneNote({ from: { x: 50, y: 600 }, to: { x: 420, y: 600 } }, iphone)).toBeUndefined();
    expect(gestureZoneNote({ from: { x: 50, y: 390 }, to: { x: 420, y: 600 } }, iphone)).toBeUndefined();
    expect(gestureZoneNote({ from: { x: 50, y: 860 }, to: { x: 420, y: 860 } }, iphone)).toContain('(y ≥ 840)');
  });

  describe('sideGestureNote: a start in an Android side gesture inset moving mainly inward — the back gesture\'s shape (A228)', () => {
    const insets = { left: 82, right: 998 };
    const drag = (fx: number, fy: number, tx: number, ty: number) => ({ from: { x: fx, y: fy }, to: { x: tx, y: ty } });

    it('inward from the left and from the right: the measured backs, x 81 at the left and 998 at the right', () => {
      expect(sideGestureNote(drag(40, 1150, 320, 1150), insets)).toBe(
        "the start (40,1150) lies in Android's left side gesture inset (x < 82) and the drag moves inward, which Android takes as the back gesture",
      );
      expect(sideGestureNote(drag(1040, 1150, 760, 1150), insets)).toBe(
        "the start (1040,1150) lies in Android's right side gesture inset (x ≥ 998) and the drag moves inward, which Android takes as the back gesture",
      );
      expect(sideGestureNote(drag(81, 1150, 320, 1150), insets)).toBeDefined();
      expect(sideGestureNote(drag(998, 1150, 760, 1150), insets)).toBeDefined();
      expect(sideGestureNote(drag(0, 1150, 1, 1150), insets)).toBeDefined();
      expect(sideGestureNote(drag(40, 1150, 320, 1000), insets)).toBeDefined(); // diagonal, mainly sideways
    });

    it('none at the measured stays (x 82, 997), outside, outward, vertical or exactly diagonal, nor in place', () => {
      expect(sideGestureNote(drag(82, 1150, 320, 1150), insets)).toBeUndefined();
      expect(sideGestureNote(drag(997, 1150, 760, 1150), insets)).toBeUndefined();
      expect(sideGestureNote(drag(100, 1150, 320, 1150), insets)).toBeUndefined();
      expect(sideGestureNote(drag(40, 1150, 0, 1150), insets)).toBeUndefined(); // outward from the left
      expect(sideGestureNote(drag(1040, 1150, 1080, 1150), insets)).toBeUndefined(); // outward from the right
      expect(sideGestureNote(drag(40, 1400, 40, 900), insets)).toBeUndefined(); // vertical in the inset: the app's
      expect(sideGestureNote(drag(40, 1400, 240, 1200), insets)).toBeUndefined(); // 45°: not mainly sideways
      expect(sideGestureNote(drag(40, 1150, 40, 1150), insets)).toBeUndefined();
    });

    it('none with no inset read (3-button navigation, a turned display), or from the side with none', () => {
      expect(sideGestureNote(drag(40, 1150, 320, 1150), {})).toBeUndefined();
      expect(sideGestureNote(drag(40, 1150, 320, 1150), { right: 998 })).toBeUndefined();
      expect(sideGestureNote(drag(1040, 1150, 760, 1150), { left: 82 })).toBeUndefined();
      expect(sideGestureNote(drag(1040, 1150, 760, 1150), { right: 998 })).toBeDefined();
    });
  });
});

describe('launch_app response line', () => {
  // The app's own wording (the activity's last segment) is the launch's —
  // tests/flow/launch.test.ts; what is pinned here is the reply's layout.
  it('names the app and the platform; nothing else without a note or a wipe', () => {
    expect(launchText('ios', { app: 'md.bank.app' })).toBe('Launched md.bank.app on ios');
    expect(launchText('android', { app: 'md.bank.app/.MainActivity' })).toBe('Launched md.bank.app/.MainActivity on android');
  });

  // The launch's caveat (Launched.note — iOS's foreground wait giving up) on
  // its own ⚠ line, as swipeText lays out its note; the wipe's sentence under
  // it, labelled as the flow's trace line is.
  it("says (state cleared) after the platform, and puts the note, then the wipe, each on a ⚠ line of its own — the flow's order", () => {
    expect(
      launchText('ios', { app: 'com.apple.MobileAddressBook', note: 'the tree was still another app', wiped: 'app state wiped (1 this session)' }),
    ).toBe(
      'Launched com.apple.MobileAddressBook on ios (state cleared)\n⚠ the tree was still another app\n⚠ clearState: app state wiped (1 this session)',
    );
    expect(launchText('android', { app: 'md.bank.app/.MainActivity', wiped: 'app state wiped (2 this session)' })).toBe(
      'Launched md.bank.app/.MainActivity on android (state cleared)\n⚠ clearState: app state wiped (2 this session)',
    );
    expect(launchText('ios', { app: 'md.bank.app', note: undefined, wiped: undefined })).toBe('Launched md.bank.app on ios');
  });

  // A203: a note that quotes a failed tree read's first line has its later lines beneath it, once, on A165's line —
  // before the wipe's, the flow's order.
  it('a note quoting a failed read: its advice on a `↳ read error` line right under it, then the wipe', () => {
    expect(
      launchText('ios', { app: 'dev.averi.lab', note: 'could not check (idb: connection refused)', readAdvice: 'Restart idb: idb kill', wiped: 'app state wiped (1 this session)' }),
    ).toBe(
      'Launched dev.averi.lab on ios (state cleared)\n⚠ could not check (idb: connection refused)\n↳ read error: Restart idb: idb kill\n' +
        '⚠ clearState: app state wiped (1 this session)',
    );
  });
});

describe('ui_snapshot note (2026-10-06: `[]` right after launch_app was indistinguishable from "no such element")', () => {
  // The rule (what is bare) is ui-tree/bare-tree.ts, pinned against the real
  // parsers in tests/ui-tree/bare-tree.test.ts; this file pins the words.
  const BARE_TAIL =
    'The accessibility tree is empty or unrendered: the screen may still be loading, or — measured on iOS idb 2026-10-06 — ' +
    'the tree stays empty for minutes on a rendered screen. Compare with screenshot: if the screen is rendered, the tree source is stuck, ' +
    'not the app — do not read the element as absent. assert polls (3 s by default; set "timeout" in the spec).';
  const ZERO = { x: 0, y: 0, width: 0, height: 0 };
  /** The measured idb empty tree, normalized: a 0×0 root with one empty other child. */
  const emptyTree = () => node({ role: 'container', rect: ZERO, children: [node({ role: 'other', rect: ZERO })] });
  const pinScreen = () => screen(el({ role: 'button', label: 'Forgot PIN?' }), el({ role: 'text', label: 'Enter your PIN' }));
  const match = (selector: string, ...matched: Omit<UiNode, 'children'>[]) => ({ selector, matched });

  it('says nothing when the selector matched, whatever the tree', () => {
    expect(snapshotNote(pinScreen(), { match: match('role:button', el({})) })).toBeUndefined();
    expect(snapshotNote(emptyTree(), { match: match('role:container', el({})) })).toBeUndefined();
  });

  it('says nothing for an unfiltered tree that carries content', () => {
    expect(snapshotNote(pinScreen())).toBeUndefined();
  });

  it('no match in a tree with content: the count and the roles present by count then name, no warning sign — "absent" is a legitimate answer', () => {
    expect(snapshotNote(pinScreen(), { match: match('label~"Welcome"') })).toBe(
      '0 matches for label~"Welcome" in a tree of 3 nodes (roles: button ×1, container ×1, text ×1)',
    );
  });

  it('no match in a bare tree: ⚠, both readings, the screenshot check, "do not read as absent", assert — no promise that a retry helps', () => {
    expect(snapshotNote(emptyTree(), { match: match('role:button') })).toBe(
      `⚠ 0 matches for role:button, and the tree is bare: 2 nodes, nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon). ${BARE_TAIL}`,
    );
  });

  it('an unfiltered bare tree gets the same note without the match clause — the whole tree reads as "nothing on screen" just the same', () => {
    expect(snapshotNote(emptyTree())).toBe(
      `⚠ The tree is bare: 2 nodes, nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon). ${BARE_TAIL}`,
    );
    expect(snapshotNote(node({ role: 'container', rect: ZERO }))).toMatch(/^⚠ The tree is bare: 1 node, nothing of the app's/);
  });

  /**
   * Bare trees whose root is marked presented (tests/helpers/bare-presented.ts): an empty one is a rendered screen no
   * wait changes, so the note says the presented layer, not "loading" or "stuck"; one holding a spinner is a layer
   * still loading, and keeps the loading note.
   */
  const PRESENTED_TAIL =
    "only a presented layer, listed alone and listing nothing of its own (the screen beneath it is not in this read). " +
    'The screen is rendered and no wait changes this read: close the layer, or compare with screenshot — do not read the element as absent.';
  const LOADING = (nodes: number) => `⚠ The tree is bare: ${nodes} nodes, nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon). ${BARE_TAIL}`;

  it('a bare tree whose root is marked presented (idb\'s empty medium sheet): the layer listed alone, close it — no "still loading", no "stuck", no assert', () => {
    expect(snapshotNote(emptySheet(), { match: match('label~"Row 7"') })).toBe(`⚠ 0 matches for label~"Row 7", and the tree is bare: 4 nodes, ${PRESENTED_TAIL}`);
    expect(snapshotNote(emptySheet())).toBe(`⚠ The tree is bare: 4 nodes, ${PRESENTED_TAIL}`);
  });

  it('the same on Android: an empty floating dialog window, marked dialog, says the presented layer', () => {
    expect(snapshotNote(emptyDialog())).toBe(`⚠ The tree is bare: 2 nodes, ${PRESENTED_TAIL}`);
  });

  it('a presented layer holding a spinner is still loading: the idb sheet and the Android dialog keep the loading note', () => {
    expect(snapshotNote(spinnerSheet())).toBe(LOADING(5));
    expect(snapshotNote(spinnerDialog())).toBe(LOADING(3));
  });

  it('the root\'s mark is the switch: the same read unmarked keeps the bare note byte for byte', () => {
    const { presentation: _mark, ...unmarked } = emptySheet();
    expect(snapshotNote(unmarked)).toBe(LOADING(4));
  });
});

// D49a: open_deep_link's reply — iOS's note for a link to the project's own scheme on its own ⚠ line.
describe('deepLinkText', () => {
  it('without a note: the one line', () => {
    expect(deepLinkText('ios', 'averilab://d49', { holder: 'none' })).toBe('Opened averilab://d49 on ios');
    expect(deepLinkText('android', 'bank://home', { holder: 'none' })).toBe('Opened bank://home on android');
  });

  // A203: a link's wait stopped by a failed tree read — the advice under the ⚠ line that quotes the read's first line.
  it('the wait stopped by a failed read: its advice on a `↳ read error` line under the ⚠ line, said once', () => {
    const text = deepLinkText('ios', 'averilab://d49', { holder: 'unknown', wait: 'unchecked', app: 'dev.averi.lab', detail: 'could not check (idb: connection refused)', readAdvice: 'Restart idb: idb kill' });
    expect(text).toBe(
      'Opened averilab://d49 on ios\n⚠ averi could not check that dev.averi.lab came forward after the link: if iOS asks to ' +
        'confirm it ("Open in “…”?"), the link waits behind the alert — take a screenshot, and if it shows a system alert, ' +
        'answer it (every launch stays behind it until then). could not check (idb: connection refused)\n↳ read error: Restart idb: idb kill',
    );
  });

  it('the wait unconfirmed: its text on a ⚠ line under it', () => {
    expect(deepLinkText('ios', 'averilab://d49', { holder: 'unknown', wait: 'not-asked', app: 'dev.averi.lab' })).toBe(
      'Opened averilab://d49 on ios\n⚠ whether dev.averi.lab came forward after the link was not checked (WebDriverAgent ' +
        'is not running yet) — if iOS asks "Open in “…”?", answer it (a screenshot shows it)',
    );
  });
  // D54: iOS's alert named — the headline says the link is not open yet, quotes the title and every button with its
  // centre, and advises a tap by the button's label, or at those coordinates (D57); averi taps nothing.
  const alert = {
    title: 'Open in “AveriLab”?',
    buttons: [
      { label: 'Cancel', centre: { x: 127, y: 474 } },
      { label: 'Open', centre: { x: 275, y: 474 } },
    ],
  };

  it('an alert that names the app: "iOS has not opened <url> yet: it asks …", every button with its centre, the tap advice', () => {
    expect(deepLinkText('ios', 'averilab://d54', { holder: 'alert', alert: { ...alert, asksForApp: true } })).toBe(
      'iOS has not opened averilab://d54 yet: it asks "Open in “AveriLab”?" — buttons "Cancel" at (127, 474), "Open" at ' +
        '(275, 474). Answer it with tap text:"<label>" for the button you mean, or a tap at its x and y (averi taps ' +
        'nothing itself); every launch stays behind the alert until it is answered',
    );
  });

  it('an alert whose title does not name the app: "a system alert", never "Open in" in averi\'s own words', () => {
    const text = deepLinkText('ios', 'averilab://d54', { holder: 'alert', alert: { title: 'Allow “Lab” to use your location?', buttons: [{ label: 'Allow Once', centre: { x: 201, y: 500 } }], asksForApp: false } });
    expect(text).toBe(
      'iOS has not opened averilab://d54 yet: a system alert is up, "Allow “Lab” to use your location?" — button ' +
        '"Allow Once" at (201, 500). Answer it with tap text:"<label>" for the button you mean, or a tap at its x and y ' +
        '(averi taps nothing itself); every launch stays behind the alert until it is answered',
    );
    expect(text.replace('"Allow “Lab” to use your location?"', '')).not.toMatch(/Open in|asks/);
  });

  it('no "Opened" headline and no ⚠ line with an alert; the wait unconfirmed keeps both', () => {
    expect(deepLinkText('ios', 'averilab://d54', { holder: 'alert', alert: { ...alert, asksForApp: true } })).not.toMatch(/Opened|⚠|\n/);
    expect(deepLinkText('ios', 'averilab://d54', { holder: 'unknown', wait: 'not-asked', app: 'x' })).toMatch(/^Opened averilab:\/\/d54 on ios\n⚠ whether x came forward/);
  });

  // D55 (ADR 0041): Android's "Open with" chooser in front — the headline says the link is not open yet, names the
  // chooser by its component, and advises the pick, "Just once" and never "Always"; averi taps nothing.
  const RESOLVER = 'android/com.android.internal.app.ResolverActivity';

  it('the chooser in front: "Android has not opened <url> yet: its chooser (<component>) is in front …", the advice', () => {
    expect(deepLinkText('android', 'averilab://shared/open', { holder: 'chooser', chooser: { component: RESOLVER } })).toBe(
      'Android has not opened averilab://shared/open yet: its chooser (android/com.android.internal.app.ResolverActivity) ' +
        'is in front, asking which app opens it. Take a ui_snapshot, tap the app you mean, then its "Just once" button ' +
        'if it shows one (never "Always": it changes the device\'s default for such links); press_key back drops the ' +
        'link. averi taps nothing itself.',
    );
  });

  it('no "Opened" headline and no ⚠ line with the chooser', () => {
    const text = deepLinkText('android', 'bank://home', { holder: 'chooser', chooser: { component: RESOLVER } });
    expect(text).toMatch(/^Android has not opened bank:\/\/home yet: its chooser /);
    expect(text).not.toMatch(/Opened|⚠|\n|iOS/);
  });
});

describe("ui_snapshot's note on a secure field read with no bullet (ADR 0043, the A189 amendment)", () => {
  const rect = { x: 0, y: 40, width: 100, height: 10 };
  const printed = (over: Parameters<typeof el>[0] = {}) => el({ role: 'textfield', identifier: 'pw', label: '••••••••', value: '••••••••', secure: true, rect, ...over });
  const LINE = (field: string, n: number) =>
    `${field}: secure but read with no bullet, so printed as ${n} bullet${n === 1 ? '' : 's'} — an empty field reads its hint this way ` +
    `(a classic Android EditText; idb its placeholder), so ${n} may be the hint's length rather than a typed one`;

  it('one line per such field, naming it by its role, id and rect — never its text', () => {
    const pw = printed();
    const pin = printed({ identifier: null, value: '•', label: 'PIN' });
    expect(snapshotNote(screen(pw, pin), { withNoBullet: [pw, pin] })).toBe(
      [LINE('textfield id:pw (0,40 100x10)', 8), LINE('textfield (0,40 100x10)', 1)].join('\n'),
    );
  });

  it('beneath the match note, and alone when the filter matched', () => {
    const pw = printed();
    expect(snapshotNote(screen(pw), { match: { selector: 'id:x', matched: [] }, withNoBullet: [pw] })).toBe(
      `0 matches for id:x in a tree of 2 nodes (roles: container ×1, textfield ×1)\n${LINE('textfield id:pw (0,40 100x10)', 8)}`,
    );
    expect(snapshotNote(screen(pw), { match: { selector: 'id:pw', matched: [pw] }, withNoBullet: [pw] })).toBe(LINE('textfield id:pw (0,40 100x10)', 8));
    expect(snapshotNote(screen(pw), { withNoBullet: [] })).toBeUndefined();
  });

  it('an idb tree: who names the placeholder is said once, after the fields', () => {
    const [pw, pin] = [printed(), printed({ identifier: 'pin' })];
    const idb = { ...screen(pw, pin), flatList: true as const };
    expect(snapshotNote(idb, { withNoBullet: [pw, pin] })).toBe(
      [LINE('textfield id:pw (0,40 100x10)', 8), LINE('textfield id:pin (0,40 100x10)', 8), 'idb names no placeholder; app.ios.treeSource: wda names it apart'].join('\n'),
    );
    expect(snapshotNote(idb, { withNoBullet: [] })).toBeUndefined();
  });

  it('a placeholder of the mask character is said of the listed fields alone', () => {
    const dots = (identifier: string) => printed({ identifier, label: null, value: '••••', placeholder: '••••', maskChar: '•' });
    const [a, b] = [dots('a'), dots('b')];
    const line = (id: string) => `textfield id:${id} (0,40 100x10): its placeholder is 4 bullets, so it reads the same empty or holding 4 typed characters — the tree cannot tell which`;
    expect(snapshotNote(screen(a, b))).toBe([line('a'), line('b')].join('\n'));
    expect(snapshotNote(screen(a, b), { match: { selector: 'id:b', matched: [b] } })).toBe(line('b'));
    const one = printed({ identifier: 'one', label: null, value: '•', placeholder: '•', maskChar: '•' });
    expect(snapshotNote(screen(one))).toBe('textfield id:one (0,40 100x10): its placeholder is 1 bullet, so it reads the same empty or holding 1 typed character — the tree cannot tell which');
  });
});
