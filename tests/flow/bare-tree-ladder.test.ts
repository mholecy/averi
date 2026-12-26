import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { markIdbDialect, parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import type { FocusedWindow, UiNode } from '../../src/adapters/types.js';
import { parseWdaSource, parseWdaSourceValue } from '../../src/adapters/wda-source.js';
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine, FlowError, type TraceEntry } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { isBareTree, treeShape } from '../../src/ui-tree/bare-tree.js';
import { ACTIVE_WINDOW_HINT } from '../../src/ui-tree/miss.js';
import { showsProgress } from '../../src/ui-tree/screen-identity.js';
import { Verifier } from '../../src/verify/assert.js';
import { emptyDialog, emptySheet, spinnerDialog, spinnerSheet } from '../helpers/bare-presented.js';
import { FakeAdapter } from '../helpers/fake.js';
import { parseDump } from '../helpers/android-dumps.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));
beforeEach(() => {
  useVirtualTime();
});
afterEach(() => {
  vi.useRealTimers();
});

const PKG = 'sk.example.app';

const CFG = parseConfig(`
app:
  android: { package: ${PKG} }
  ios: { bundleId: ${PKG} }
states:
  logged_out:
    detect: { element: { id: login_screen } }
    reach: [fresh_launch]
  logged_out_cheap_first:
    detect: { element: { id: login_screen } }
    reach: [open_app, fresh_launch]
  no_reach:
    detect: { element: { id: login_screen } }
  logged_out_cheap_only:
    detect: { element: { id: login_screen } }
    reach: [open_app]
  logged_out_prompt_first:
    detect: { element: { id: login_screen } }
    reach: [dismiss_prompts, fresh_launch]
  logged_out_via_wiping:
    detect: { element: { id: login_screen } }
    reach: [via_wiping]
  home_after_wipe:
    detect: { element: { id: nav.tab_overview } }
    reach: [fresh_launch]
  logged_out_two_cheap:
    detect: { element: { id: login_screen } }
    reach: [dismiss_prompts, open_app]
  logged_out_nested_then_wipe:
    detect: { element: { id: login_screen } }
    reach: [via_cheap_ladder, fresh_launch]
  logged_out_nested_then_requires_wipe:
    detect: { element: { id: login_screen } }
    reach: [via_cheap_ladder, via_wiping]
  cheap_inner:
    detect: { element: { id: nav.tab_overview } }
    reach: [tap_missing]
flows:
  dismiss_prompts:
    steps:
      - optional:
          - tap: { id: later }
  via_cheap_ladder:
    requires: cheap_inner
    steps:
      - launch: { clearState: false }
  tap_missing:
    steps:
      - tap: { id: never_there }
  via_wiping:
    requires: home_after_wipe
    steps:
      - launch: { clearState: false }
  fresh_launch:
    steps:
      - launch: { clearState: true }
  open_app:
    steps:
      - launch: { clearState: false }
`);

const FAST = {
  pollMs: 5, tapTimeoutMs: 60, waitTimeoutMs: 60, ensureTimeoutMs: 1000, optionalTimeoutMs: 30,
  assertTimeoutMs: 60, reachRecheckMs: 40, pinKeyDelayMs: 1, env: {},
  get session() {
    return new EngineSession();
  },
};

const ANDROID_NULL_ROOT = new Error(
  'device emulator-5554 is still settling: uiautomator has no window to dump yet (cold launch or animation; read once). ' +
    'Wait for the screen (`screenshot` waits for stability) and retry. ' +
    '(uiautomator dump returned no XML: ERROR: null root node returned by UiTestAutomationBridge.)',
);

const androidXml = (content: string) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="${PKG}" content-desc="" bounds="[0,0][1080,2400]">
    <node index="0" text="" resource-id="" class="android.widget.LinearLayout" package="${PKG}" content-desc="" bounds="[0,0][1080,2400]">
      <node index="0" text="" resource-id="${PKG}:id/action_bar_root" class="android.widget.FrameLayout" package="${PKG}" content-desc="" bounds="[0,0][1080,2400]">
        <node index="0" text="" resource-id="android:id/content" class="android.widget.FrameLayout" package="${PKG}" content-desc="" bounds="[0,0][1080,2400]">${content}</node>
      </node>
    </node>
    <node index="1" text="" resource-id="android:id/statusBarBackground" class="android.view.View" package="${PKG}" content-desc="" bounds="[0,0][1080,128]"/>
    <node index="2" text="" resource-id="android:id/navigationBarBackground" class="android.view.View" package="${PKG}" content-desc="" bounds="[0,2274][1080,2400]"/>
  </node>
</hierarchy>`;

const ANDROID_DECOR = parseDump(androidXml(''));
const ANDROID_LOGIN = parseDump(
  androidXml(`
          <node index="0" text="" resource-id="login_screen" class="android.view.ViewGroup" package="${PKG}" content-desc="" bounds="[0,128][1080,2274]">
            <node index="0" text="" resource-id="login_username" class="android.widget.EditText" package="${PKG}" content-desc="" bounds="[60,900][1020,1040]"/>
            <node index="1" text="Prihlásiť" resource-id="login_submit" class="android.widget.Button" package="${PKG}" content-desc="" bounds="[60,1400][1020,1540]"/>
          </node>`),
);
const ANDROID_HOME = parseDump(
  androidXml(`
          <node index="0" text="Prehľad" resource-id="nav.tab_overview" class="android.widget.Button" package="${PKG}" content-desc="" bounds="[0,2100][360,2274]"/>`),
);

const FULL = { x: 0, y: 0, width: 402, height: 874 };
const other = (children: Record<string, unknown>[]) => ({ type: 'Other', label: null, rawIdentifier: null, rect: FULL, children });
const WDA_SPLASH = parseWdaSourceValue({
  value: {
    type: 'Application', label: 'MyPort', rawIdentifier: null, rect: FULL,
    children: [{
      type: 'Window', rect: FULL,
      children: [other([other([other([other([
        { type: 'Image', label: null, rawIdentifier: 'SplashScreenLogo', rect: { x: 101, y: 337, width: 200, height: 200 }, children: [] },
      ])])])])],
    }],
  },
});
const WDA_LOGIN = parseWdaSource(readFileSync(new URL('../fixtures/wda-source-myport-login-no-keyboard.json', import.meta.url), 'utf8'));

function timeline(at: (ms: number, read: number) => UiNode | Error, platform: 'android' | 'ios' = 'android') {
  const fake = new FakeAdapter({}, 'unused');
  fake.platform = platform;
  fake.viewportSize = platform === 'ios' ? { width: 402, height: 874 } : { width: 1080, height: 2400 };
  const state = { t0: undefined as number | undefined, reads: 0 };
  fake.uiTree = async () => {
    state.t0 ??= Date.now();
    const r = at(Date.now() - state.t0, state.reads++);
    if (r instanceof Error) throw r;
    return structuredClone(r);
  };
  return { fake, state };
}

const failure = async (run: Promise<unknown>): Promise<FlowError> => {
  const e = await run.then(
    () => expect.unreachable('expected the call to fail'),
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(FlowError);
  return e as FlowError;
};

const actions = (trace: TraceEntry[]) => trace.map((t) => t.action);
const clearStateLaunches = (fake: FakeAdapter) => fake.launches.filter((l) => l.clearState === true);

describe('the fixtures are the shapes the rule is about', () => {
  it('the decor and the WDA splash are bare; the login and home screens are not', () => {
    expect(isBareTree(ANDROID_DECOR)).toBe(true);
    expect(isBareTree(WDA_SPLASH)).toBe(true);
    expect(treeShape(WDA_SPLASH)).toBe('7 nodes (roles: container ×6, image ×1)');
    expect(isBareTree(ANDROID_LOGIN)).toBe(false);
    expect(isBareTree(ANDROID_HOME)).toBe(false);
    expect(isBareTree(WDA_LOGIN)).toBe(false);
  });
});

describe('a cold launch\'s bare trees are not "not in state": the ladder looks again before a DESTRUCTIVE rung', () => {
  it('Android, the measured shape: null root → decor → login_screen inside the second look — nothing is wiped, "already active"', async () => {
    const { fake } = timeline((ms) => (ms < 30 ? ANDROID_NULL_ROOT : ms < 150 ? ANDROID_DECOR : ANDROID_LOGIN));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out' });
    expect(fake.launches).toEqual([]);
    expect(trace).toContainEqual({ action: 'state logged_out', detail: 'already active' });
    expect(actions(trace)).not.toContain('⚠ reach fresh_launch');
  });

  it('iOS WDA: the ENTRY probe reads the 7-node splash — bare, not "no" — and the second look finds the login; nothing is wiped', async () => {
    const { fake } = timeline((ms) => (ms < 150 ? WDA_SPLASH : WDA_LOGIN), 'ios');
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out' });
    expect(fake.launches).toEqual([]);
    expect(trace).toContainEqual({ action: 'state logged_out', detail: 'already active' });
    expect(trace[0]).toEqual({
      action: '⚠ detect',
      detail:
        'element id:"login_screen" treated as not detected — every UI tree read was bare, ' +
        'the last one 7 nodes (roles: container ×6, image ×1) holding nothing of the app\'s (only wrappers, unlabeled decoration, or iOS\'s status bar and launch icon)',
    });
  });

  it('the window is ensureTimeoutMs, not tapTimeoutMs: a state rendered after the settle budget but inside the ensure budget is found', async () => {
    const { fake } = timeline((ms) => (ms < 250 ? ANDROID_DECOR : ANDROID_LOGIN));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out' });
    expect(clearStateLaunches(fake)).toEqual([]);
    expect(trace).toContainEqual({ action: 'state logged_out', detail: 'already active' });
  });

  it('bare for the whole window: ⛔ with the bare wording, nothing launches', async () => {
    const { fake, state } = timeline(() => ANDROID_DECOR);
    const error = await failure(FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'logged_out' }));
    expect(fake.launches).toEqual([]);
    expect(state.reads).toBeGreaterThan(2);
    const refused = error.trace.find((t) => t.action === '⛔ reach fresh_launch');
    expect(refused?.detail).toBe(
      'refused: the rung is DESTRUCTIVE (it wipes app state, and any device registration with it), and the detect probe ' +
        'before it never read a RENDERED UI tree, a second look included — every UI tree read was bare, the last one ' +
        `${treeShape(ANDROID_DECOR)} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon) — so whether the app is in "logged_out" is unknown. ` +
        'Compare with screenshot; retry once the screen has rendered, or run_flow "fresh_launch" runs it deliberately',
    );
    expect(error.message.split('\n')[0]).toBe(`Refused to run reach flow "fresh_launch" for state "logged_out": ${refused?.detail?.slice('refused: '.length)}`);
    expect(error.trace.some((t) => t.detail?.includes('this rung is DESTRUCTIVE —') === true)).toBe(false);
    expect(actions(error.trace)).toEqual(['⚠ detect', '⚠ detect', '⛔ reach fresh_launch']);
  });

  it('the second look\'s ⚠ detect line names the second look and its window, so it never repeats the entry probe\'s', async () => {
    const { fake } = timeline(() => ANDROID_DECOR);
    const error = await failure(FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'logged_out' }));
    const bare = `every UI tree read was bare, the last one ${treeShape(ANDROID_DECOR)} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon)`;
    expect(error.trace.filter((t) => t.action === '⚠ detect').map((t) => t.detail)).toEqual([
      `element id:"login_screen" treated as not detected — ${bare}`,
      `element id:"login_screen" treated as not detected (second look over 0.12 s) — ${bare}`,
    ]);
  });

  it('bare reads, then failing ones: the probe answers bare, and its trace line is the bare one alone — no read-error line beside it', async () => {
    const { fake } = timeline((ms) => (ms < 40 ? ANDROID_DECOR : ANDROID_NULL_ROOT));
    const error = await failure(FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'logged_out' }));
    expect(fake.launches).toEqual([]);
    expect(error.trace.find((t) => t.action === '⛔ reach fresh_launch')?.detail).toContain('never read a RENDERED UI tree');
    expect(error.trace.filter((t) => t.detail?.includes('last UI tree read failed') === true)).toEqual([]);
    expect(actions(error.trace)).toEqual(['⚠ detect', '⚠ detect', '⛔ reach fresh_launch']);
  });

  it('mixed, bare entry then a second look whose every read failed: the refusal names the bare tree AND the failure — not "never read a UI tree"', async () => {
    const { fake } = timeline((_, read) => (read === 0 ? ANDROID_DECOR : ANDROID_NULL_ROOT));
    const error = await failure(FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'logged_out' }));
    expect(fake.launches).toEqual([]);
    expect(error.trace.find((t) => t.action === '⛔ reach fresh_launch')?.detail).toBe(
      'refused: the rung is DESTRUCTIVE (it wipes app state, and any device registration with it), and the detect probe ' +
        'before it never read a RENDERED UI tree, a second look included — every UI tree read was bare, the last one ' +
        `${treeShape(ANDROID_DECOR)} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon), and every read after it failed ` +
        `(last UI tree read failed: ${ANDROID_NULL_ROOT.message}) — so whether the app is in "logged_out" is unknown. ` +
        'Compare with screenshot; retry once the screen has rendered, or run_flow "fresh_launch" runs it deliberately',
    );
    expect(actions(error.trace)).toEqual(['⚠ detect', '⚠ detect', '⛔ reach fresh_launch']);
  });

  it('mixed, failed entry read then a bare second look: the refusal is the bare one — "every UI tree read", not "every read", and no read-error clause', async () => {
    const { fake } = timeline((_, read) => (read === 0 ? ANDROID_NULL_ROOT : ANDROID_DECOR));
    const error = await failure(FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'logged_out' }));
    expect(fake.launches).toEqual([]);
    expect(error.trace.find((t) => t.action === '⛔ reach fresh_launch')?.detail).toBe(
      'refused: the rung is DESTRUCTIVE (it wipes app state, and any device registration with it), and the detect probe ' +
        'before it never read a RENDERED UI tree, a second look included — every UI tree read was bare, the last one ' +
        `${treeShape(ANDROID_DECOR)} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon) — so whether the app is in "logged_out" is unknown. ` +
        'Compare with screenshot; retry once the screen has rendered, or run_flow "fresh_launch" runs it deliberately',
    );
    expect(actions(error.trace)).toEqual(['⚠ detect', '⚠ detect', '⛔ reach fresh_launch']);
  });

  it('bare, then a RENDERED tree outside the state: the second look answers "no" and the destructive rung runs, with its warning', async () => {
    const { fake } = timeline((ms) => (ms < 30 ? ANDROID_DECOR : ANDROID_HOME));
    const error = await failure(FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'logged_out' }));
    expect(clearStateLaunches(fake)).toHaveLength(1);
    expect(error.trace).toContainEqual(expect.objectContaining({ action: '⚠ reach fresh_launch', detail: expect.stringMatching(/^this rung is DESTRUCTIVE/) }));
    expect(actions(error.trace)).not.toContain('⛔ reach fresh_launch');
  });

  it('ONE rendered read among bare ones is knowledge: the probe answers "no", not bare — the rung runs', async () => {
    const { fake } = timeline((_, read) => (read === 3 ? ANDROID_HOME : ANDROID_DECOR));
    const error = await failure(FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'logged_out' }));
    expect(clearStateLaunches(fake)).toHaveLength(1);
    expect(actions(error.trace)).not.toContain('⛔ reach fresh_launch');
    const before = error.trace.slice(0, actions(error.trace).indexOf('⚠ reach fresh_launch'));
    expect(before.filter((t) => t.detail?.includes('every UI tree read was bare') === true)).toHaveLength(1);
  });

  it('a CHEAP rung on a probe still bare after the second look runs — and the ladder goes on from there', async () => {
    let relaunched = false;
    const { fake, state } = timeline(() => (relaunched ? ANDROID_LOGIN : ANDROID_DECOR));
    const launch = fake.launch.bind(fake);
    let readsBeforeLaunch = -1;
    let msBeforeLaunch = -1;
    const started = Date.now();
    fake.launch = async (appId, opts) => {
      readsBeforeLaunch = state.reads;
      msBeforeLaunch = Date.now() - started;
      relaunched = true;
      return launch(appId, opts);
    };
    const trace = await FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 150 }, { state: 'logged_out_cheap_first' });
    expect(readsBeforeLaunch).toBeGreaterThan(2);
    expect(msBeforeLaunch).toBeGreaterThanOrEqual(150);
    expect(clearStateLaunches(fake)).toEqual([]);
    expect(fake.launches).toEqual([expect.objectContaining({ clearState: false })]);
    expect(actions(trace).slice(0, 2)).toEqual(['⚠ detect', '⚠ detect']);
    expect(trace).toContainEqual({ action: 'state logged_out_cheap_first', detail: 'reached after open_app' });
  });

  it('an UNKNOWN probe (every read failed) still runs a cheap rung at once — no second look', async () => {
    let relaunched = false;
    const { fake, state } = timeline(() => (relaunched ? ANDROID_LOGIN : ANDROID_NULL_ROOT));
    const launch = fake.launch.bind(fake);
    let readsBeforeLaunch = -1;
    fake.launch = async (appId, opts) => {
      readsBeforeLaunch = state.reads;
      relaunched = true;
      return launch(appId, opts);
    };
    const trace = await FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 5000 }, { state: 'logged_out_cheap_first' });
    expect(readsBeforeLaunch).toBe(1);
    expect(trace).toContainEqual({ action: 'state logged_out_cheap_first', detail: 'reached after open_app' });
  });
});

describe('the second look before a CHEAP rung ends on a held rendered "no" (D2)', () => {
  function relaunching(at: (ms: number, read: number) => UiNode | Error, platform: 'android' | 'ios' = 'android', after: UiNode = ANDROID_LOGIN) {
    let relaunched = false;
    const { fake, state } = timeline((ms, read) => (relaunched ? after : at(ms, read)), platform);
    const launch = fake.launch.bind(fake);
    const seen = { msBeforeLaunch: -1, started: performance.now() };
    fake.launch = async (appId, opts) => {
      if (seen.msBeforeLaunch < 0) seen.msBeforeLaunch = performance.now() - seen.started;
      relaunched = true;
      return launch(appId, opts);
    };
    return { fake, state, seen };
  }

  it('bare, then a rendered screen outside the state that holds: the cheap rung starts after the hold, well before the deadline', async () => {
    const { fake, seen } = relaunching((ms) => (ms < 30 ? ANDROID_DECOR : ANDROID_HOME));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_cheap_only' });
    expect(seen.msBeforeLaunch).toBeGreaterThanOrEqual(70);
    expect(seen.msBeforeLaunch).toBeLessThan(500);
    expect(fake.launches).toEqual([expect.objectContaining({ clearState: false })]);
    expect(trace).toContainEqual({ action: 'state logged_out_cheap_only', detail: 'reached after open_app' });
    expect(actions(trace).filter((a) => a === '⚠ detect')).toHaveLength(1);
  });

  it('a wall clock set back an hour mid-hold neither restarts the hold nor stretches it to the deadline', async () => {
    const { fake, seen } = relaunching((_, read) => {
      if (read === 3) vi.setSystemTime(Date.now() - 3_600_000);
      return read === 0 ? ANDROID_DECOR : ANDROID_HOME;
    });
    await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_cheap_only' });
    expect(seen.msBeforeLaunch).toBeGreaterThanOrEqual(40);
    expect(seen.msBeforeLaunch).toBeLessThan(500);
    expect(fake.launches).toEqual([expect.objectContaining({ clearState: false })]);
  });

  it('the held "no" writes one line, right before the rung, saying why the rung ran before the deadline', async () => {
    const { fake } = relaunching((ms) => (ms < 30 ? ANDROID_DECOR : ANDROID_HOME));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_cheap_only' });
    const held = trace.filter((t) => t.detail?.startsWith('second look:') === true);
    expect(held).toHaveLength(1);
    expect(held[0]).toEqual({
      action: 'state logged_out_cheap_only',
      detail: expect.stringMatching(/^second look: not detected, the screen held still 0\.\d+ s — running open_app before the 1 s window's end$/),
    });
    const at = trace.indexOf(held[0]!);
    expect(trace[at + 1]).toEqual({ action: 'flow open_app', detail: 'start' });
  });

  it('a "no" at the deadline writes no held line — before a destructive rung, the full window', async () => {
    const { fake } = relaunching((ms) => (ms < 30 ? ANDROID_DECOR : ANDROID_HOME));
    const trace = await FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 150 }, { state: 'logged_out' });
    expect(trace.filter((t) => t.detail?.startsWith('second look:') === true)).toEqual([]);
  });
  it('the same before a DESTRUCTIVE rung: the full window — a still loading screen must not lead to a wipe', async () => {
    const { fake, seen } = relaunching((ms) => (ms < 30 ? ANDROID_DECOR : ANDROID_HOME));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out' });
    expect(clearStateLaunches(fake)).toHaveLength(1);
    expect(seen.msBeforeLaunch).toBeGreaterThanOrEqual(1000);
    expect(trace).toContainEqual({ action: 'state logged_out', detail: 'reached after fresh_launch' });
  });

  it('ONE rendered read among bare ones is no hold: the cheap rung waits for the whole window', async () => {
    const { fake, seen } = relaunching((_, read) => (read === 3 ? ANDROID_HOME : ANDROID_DECOR));
    await FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 300 }, { state: 'logged_out_cheap_only' });
    expect(seen.msBeforeLaunch).toBeGreaterThanOrEqual(300);
    expect(fake.launches).toEqual([expect.objectContaining({ clearState: false })]);
  });

  it('the same rendered screen with bare reads between never holds: a bare read restarts the hold', async () => {
    const { fake, seen } = relaunching((_, read) => (read % 2 === 1 ? ANDROID_HOME : ANDROID_DECOR));
    await FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 300 }, { state: 'logged_out_cheap_only' });
    expect(seen.msBeforeLaunch).toBeGreaterThanOrEqual(300);
  });

  it('failed reads between two reads of the same screen restart the hold: the hold counts from the first read after them', async () => {
    const { fake, seen } = relaunching((ms, read) => (read === 0 ? ANDROID_DECOR : read === 1 ? ANDROID_HOME : ms < 100 ? ANDROID_NULL_ROOT : ANDROID_HOME));
    await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_cheap_only' });
    expect(seen.msBeforeLaunch).toBeGreaterThanOrEqual(140);
    expect(seen.msBeforeLaunch).toBeLessThan(500);
  });

  it('a rendered screen that shows a spinner never holds: the cheap rung waits for the whole window', async () => {
    const spinning = parseDump(
      androidXml(`
          <node index="0" text="Načítava sa…" resource-id="loading" class="android.widget.TextView" package="${PKG}" content-desc="" bounds="[60,700][1020,840]"/>
          <node index="1" text="" resource-id="spinner" class="android.widget.ProgressBar" package="${PKG}" content-desc="" bounds="[480,1000][600,1120]"/>`),
    );
    expect(isBareTree(spinning)).toBe(false);
    expect(showsProgress(spinning)).toBe(true);
    const { fake, seen } = relaunching((ms) => (ms < 30 ? ANDROID_DECOR : spinning));
    await FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 300 }, { state: 'logged_out_cheap_only' });
    expect(seen.msBeforeLaunch).toBeGreaterThanOrEqual(300);
  });

  it('the same through WDA: a React Native ActivityIndicator is a spinner, so its screen never holds (D27)', async () => {
    const spinning = parseWdaSourceValue({
      type: 'Application', label: 'MyPort', rawIdentifier: null, rect: FULL,
      children: [{
        type: 'Window', rect: FULL,
        children: [other([
          { type: 'StaticText', label: 'Načítava sa…', rawIdentifier: 'loading', rect: { x: 24, y: 360, width: 354, height: 24 }, children: [] },
          { type: 'ActivityIndicator', label: null, rawIdentifier: null, rect: { x: 181, y: 417, width: 40, height: 40 }, children: [] },
        ])],
      }],
    });
    expect(isBareTree(spinning)).toBe(false);
    expect(showsProgress(spinning)).toBe(true);
    const { fake, seen } = relaunching((ms) => (ms < 30 ? WDA_SPLASH : spinning), 'ios', WDA_LOGIN);
    await FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 300 }, { state: 'logged_out_cheap_only' });
    expect(seen.msBeforeLaunch).toBeGreaterThanOrEqual(300);
    expect(fake.launches).toEqual([expect.objectContaining({ clearState: false })]);
  });

  const LOADING = parseDump(
    androidXml(`
          <node index="0" text="Loading" resource-id="" class="android.widget.TextView" package="${PKG}" content-desc="" bounds="[60,700][1020,840]"/>`),
  );

  it('[cheap, destructive], a cold launch onto a held loading screen that turns into the state: no hold, nothing wiped, "already active"', async () => {
    const { fake } = timeline((ms) => (ms < 30 ? ANDROID_DECOR : ms < 300 ? LOADING : ANDROID_LOGIN));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_prompt_first' });
    expect(clearStateLaunches(fake)).toHaveLength(0);
    expect(trace).toContainEqual({ action: 'state logged_out_prompt_first', detail: 'already active' });
  });

  it('a cheap rung whose requires: leads into a destructive ladder: no hold, nothing wiped, "already active"', async () => {
    const { fake } = timeline((ms) => (ms < 30 ? ANDROID_DECOR : ms < 300 ? LOADING : ANDROID_LOGIN));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_via_wiping' });
    expect(clearStateLaunches(fake)).toHaveLength(0);
    expect(trace).toContainEqual({ action: 'state logged_out_via_wiping', detail: 'already active' });
  });

  it('the same when the wipe after is only through requires: — the later rung is destructive transitively, not by its own steps', async () => {
    const { fake } = timeline((ms, read) => (read === 0 ? ANDROID_NULL_ROOT : ms < 30 ? ANDROID_DECOR : ms < 300 ? LOADING : ANDROID_LOGIN));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_nested_then_requires_wipe' }).catch((e: FlowError) => e.trace);
    expect(clearStateLaunches(fake)).toHaveLength(0);
    expect(trace.filter((t) => t.detail?.startsWith('second look:') === true)).toEqual([]);
  });

  it('an all-cheap ladder of two rungs keeps the hold: the first rung runs after it, the second well before the deadline', async () => {
    const { fake, seen } = relaunching((ms) => (ms < 30 ? ANDROID_DECOR : ANDROID_HOME));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_two_cheap' });
    expect(trace).toContainEqual({ action: 'state logged_out_two_cheap', detail: expect.stringMatching(/^second look: .* running dismiss_prompts /) });
    expect(seen.msBeforeLaunch).toBeLessThan(500);
    expect(trace).toContainEqual({ action: 'state logged_out_two_cheap', detail: 'reached after open_app' });
  });

  it('a cheap ladder entered through a rung whose own ladder has a wipe ahead: no hold there either, nothing wiped', async () => {
    const { fake } = timeline((ms, read) => (read === 0 ? ANDROID_NULL_ROOT : ms < 30 ? ANDROID_DECOR : ms < 300 ? LOADING : ANDROID_LOGIN));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_nested_then_wipe' }).catch((e: FlowError) => e.trace);
    expect(clearStateLaunches(fake)).toHaveLength(0);
    expect(trace.filter((t) => t.detail?.startsWith('second look:') === true)).toEqual([]);
  });

  it('bare, a rendered loading screen, then the state inside the hold: "already active", nothing launched', async () => {
    const loading = parseDump(
      androidXml(`
          <node index="0" text="Načítava sa…" resource-id="loading" class="android.widget.TextView" package="${PKG}" content-desc="" bounds="[60,700][1020,840]"/>`),
    );
    const { fake } = relaunching((ms) => (ms < 30 ? ANDROID_DECOR : ms < 50 ? loading : ANDROID_LOGIN));
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out_cheap_only' });
    expect(fake.launches).toEqual([]);
    expect(trace).toContainEqual({ action: 'state logged_out_cheap_only', detail: 'already active' });
  });
});

describe('a bare probe looks again before a cheap rung', () => {
  const PROMPT_CFG = parseConfig(`
app:
  android: { package: ${PKG} }
states:
  no_prompt:
    detect: { element: { id: prompt }, absent: true }
    reach: [dismiss]
flows:
  dismiss:
    steps:
      - tap: { id: later }
`);
  const ANDROID_PROMPT = parseDump(
    androidXml(`
          <node index="0" text="Ohodnoťte nás" resource-id="prompt" class="android.widget.TextView" package="${PKG}" content-desc="" bounds="[60,700][1020,840]"/>
          <node index="1" text="Neskôr" resource-id="later" class="android.widget.Button" package="${PKG}" content-desc="" bounds="[60,1400][1020,1540]"/>`),
  );

  it('the decor outlasting tapTimeoutMs, then a screen with no prompt: "already active", nothing tapped', async () => {
    const { fake } = timeline((ms) => (ms < 150 ? ANDROID_DECOR : ANDROID_LOGIN));
    const trace = await FlowEngine.run(PROMPT_CFG, fake, FAST, { state: 'no_prompt' });
    expect(fake.taps).toEqual([]);
    expect(trace).toContainEqual({ action: 'state no_prompt', detail: 'already active' });
  });

  it('the decor, then the prompt rendered: the rung runs on the rendered tree and taps "later"', async () => {
    let dismissed = false;
    const { fake } = timeline((ms) => (dismissed ? ANDROID_LOGIN : ms < 150 ? ANDROID_DECOR : ANDROID_PROMPT));
    const tapped: string[] = [];
    fake.tap = async () => {
      tapped.push('later');
      dismissed = true;
    };
    const trace = await FlowEngine.run(PROMPT_CFG, fake, FAST, { state: 'no_prompt' });
    expect(tapped).toEqual(['later']);
    expect(trace).toContainEqual({ action: 'tap', detail: 'id:"later"' });
    expect(trace).toContainEqual({ action: 'state no_prompt', detail: 'reached after dismiss' });
  });
});

describe('a state with no reach flows says honestly that a bare read could not check it', () => {
  it('"could not be checked", with the tree\'s shape — not "Not in state"', async () => {
    const { fake } = timeline(() => WDA_SPLASH, 'ios');
    const error = await failure(FlowEngine.run(CFG, fake, FAST, { state: 'no_reach' }));
    expect(error.message.split('\n')[0]).toBe(
      'State "no_reach" could not be checked (every UI tree read was bare, the last one 7 nodes (roles: container ×6, image ×1) ' +
        'holding nothing of the app\'s (only wrappers, unlabeled decoration, or iOS\'s status bar and launch icon)) and it has no reach flows',
    );
  });
});

describe('an absent condition on a bare tree is undecided: not detected, not waited past, not branched on, not asserted', () => {
  const ABSENT_CFG = parseConfig(`
app:
  android: { package: ${PKG} }
  ios: { bundleId: ${PKG} }
states:
  no_modal:
    detect: { element: { id: some_modal }, absent: true }
    reach: [fresh_launch]
  no_modal_no_reach:
    detect: { element: { id: some_modal }, absent: true }
flows:
  fresh_launch:
    steps:
      - launch: { clearState: true }
  wait_no_modal:
    steps:
      - wait: { state: no_modal }
  wait_login:
    steps:
      - wait: { element: { id: login_screen } }
  branch_on_absence:
    steps:
      - branch:
          - when: { element: { id: some_modal }, absent: true }
            do:
              - wait: { element: { id: login_screen } }
  branch_in_order:
    steps:
      - branch:
          - when: { element: { id: login_screen } }
            do: []
          - when: { element: { id: content } }
            do: []
`);

  it('ensure_state on a cold launch: the decor is NOT "already active" — the ladder looks again, and the rendered login is', async () => {
    const { fake, state } = timeline((ms) => (ms < 100 ? ANDROID_DECOR : ANDROID_LOGIN));
    const trace = await FlowEngine.run(ABSENT_CFG, fake, FAST, { state: 'no_modal' });
    expect(fake.launches).toEqual([]);
    expect(trace).toContainEqual({ action: 'state no_modal', detail: 'already active' });
    expect(trace[0]).toEqual({
      action: '⚠ detect',
      detail:
        'element id:"some_modal" absent treated as not detected — every UI tree read was bare, the last one ' +
        `${treeShape(ANDROID_DECOR)} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon)`,
    });
    expect(state.reads).toBeGreaterThan(1);
  });

  it('decor for the whole window: the destructive rung is refused (⛔), nothing is wiped', async () => {
    const { fake } = timeline(() => ANDROID_DECOR);
    const error = await failure(FlowEngine.run(ABSENT_CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'no_modal' }));
    expect(fake.launches).toEqual([]);
    expect(actions(error.trace)).toEqual(['⚠ detect', '⚠ detect', '⛔ reach fresh_launch']);
  });

  it('no reach flows: "could not be checked", not "already active" — WDA splash', async () => {
    const { fake } = timeline(() => WDA_SPLASH, 'ios');
    const error = await failure(FlowEngine.run(ABSENT_CFG, fake, FAST, { state: 'no_modal_no_reach' }));
    expect(error.message.split('\n')[0]).toBe(
      'State "no_modal_no_reach" could not be checked (every UI tree read was bare, the last one 7 nodes (roles: container ×6, image ×1) ' +
        'holding nothing of the app\'s (only wrappers, unlabeled decoration, or iOS\'s status bar and launch icon)) and it has no reach flows',
    );
  });

  it('wait: on a state detected by absence keeps polling through the decor and passes once the screen renders', async () => {
    const { fake, state } = timeline((ms) => (ms < 30 ? ANDROID_DECOR : ANDROID_LOGIN));
    const trace = await FlowEngine.run(ABSENT_CFG, fake, { ...FAST, waitTimeoutMs: 1000 }, { flow: 'wait_no_modal' });
    expect(trace).toContainEqual({ action: 'wait', detail: 'state no_modal' });
    expect(state.reads).toBeGreaterThan(1);
  });

  it('wait: decor to the deadline times out, and the message says the last tree was bare', async () => {
    const { fake } = timeline(() => ANDROID_DECOR);
    const error = await failure(FlowEngine.run(ABSENT_CFG, fake, FAST, { flow: 'wait_no_modal' }));
    expect(error.message.split('\n').slice(0, 2)).toEqual([
      'Timed out after 60ms waiting for state no_modal',
      `  (the last UI tree read was bare, ${treeShape(ANDROID_DECOR)} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon), so it could not ` +
        'decide this — the screen had not rendered by the deadline; compare with screenshot, and a longer timeout may be all it needs)',
    ]);
  });

  it('wait: for a present element on the decor gets the bare note too; one rendered tree after it clears the note', async () => {
    const bare = timeline(() => ANDROID_DECOR);
    expect((await failure(FlowEngine.run(ABSENT_CFG, bare.fake, FAST, { flow: 'wait_login' }))).message.split('\n')[1]).toMatch(
      /^ {2}\(the last UI tree read was bare, /,
    );
    const rendered = timeline((ms) => (ms < 20 ? ANDROID_DECOR : ANDROID_HOME));
    const error = await failure(FlowEngine.run(ABSENT_CFG, rendered.fake, FAST, { flow: 'wait_login' }));
    expect(error.message.startsWith(`Timed out after 60ms waiting for element id:"login_screen"\n  (${ACTIVE_WINDOW_HINT})\n\nSteps that ran before the failure:`)).toBe(true);
  });

  it('wait: on an id under iOS idb, a bare last tree gets the bare note — not the idb container-id hint, which is about what a rendered tree held', async () => {
    const { fake } = timeline(() => markIdbDialect(structuredClone(WDA_SPLASH)), 'ios');
    const error = await failure(FlowEngine.run(ABSENT_CFG, fake, FAST, { flow: 'wait_login' }));
    expect(error.message.split('\n')[1]).toMatch(/^ {2}\(the last UI tree read was bare, 7 nodes/);
    expect(error.message).not.toContain('no tree read contained');
  });

  it('branch: an absent arm is not taken on the decor; the poll goes on and takes it once the screen renders', async () => {
    const { fake, state } = timeline((ms) => (ms < 30 ? ANDROID_DECOR : ANDROID_LOGIN));
    const trace = await FlowEngine.run(ABSENT_CFG, fake, { ...FAST, waitTimeoutMs: 1000 }, { flow: 'branch_on_absence' });
    expect(trace).toContainEqual({ action: 'branch', detail: 'matched element id:"some_modal" absent' });
    expect(state.reads).toBeGreaterThan(2);
  });

  it('branch: an earlier arm undecided on the decor holds the round even when a later arm matches the decor — written order is the priority', async () => {
    const { fake, state } = timeline((ms) => (ms < 30 ? ANDROID_DECOR : ANDROID_LOGIN));
    const trace = await FlowEngine.run(ABSENT_CFG, fake, { ...FAST, waitTimeoutMs: 1000 }, { flow: 'branch_in_order' });
    expect(trace).toContainEqual({ action: 'branch', detail: 'matched element id:"login_screen"' });
    expect(trace).not.toContainEqual({ action: 'branch', detail: 'matched element id:"content"' });
    expect(state.reads).toBeGreaterThan(1);
    const bare = timeline(() => ANDROID_DECOR);
    const error = await failure(FlowEngine.run(ABSENT_CFG, bare.fake, FAST, { flow: 'branch_in_order' }));
    expect(error.message.split('\n')[0]).toBe('Timed out after 60ms waiting for any branch condition (element id:"login_screen" | element id:"content")');
    expect(error.message.split('\n')[1]).toMatch(/^ {2}\(the last UI tree read was bare, /);
  });

  it('branch: decor to the deadline times out with the bare note', async () => {
    const { fake } = timeline(() => WDA_SPLASH, 'ios');
    const error = await failure(FlowEngine.run(ABSENT_CFG, fake, FAST, { flow: 'branch_on_absence' }));
    expect(error.message.split('\n').slice(0, 2)).toEqual([
      'Timed out after 60ms waiting for any branch condition (element id:"some_modal" absent)',
      '  (the last UI tree read was bare, 7 nodes (roles: container ×6, image ×1) holding nothing of the app\'s (only wrappers, unlabeled decoration, or iOS\'s status bar and launch icon), ' +
        'so it could not decide this — the screen had not rendered by the deadline; compare with screenshot, and a longer timeout may be all it needs)',
    ]);
  });

  it('assert absent: fails as "could not verify" on the decor, passes once the screen renders', async () => {
    const decor = timeline(() => ANDROID_DECOR);
    const v = new Verifier(decor.fake, { pollMs: 5, timeoutMs: 60 });
    expect(await v.assert({ element: { id: 'some_modal' }, absent: true })).toEqual({
      description: 'element id:"some_modal" is absent',
      pass: false,
      detail: `could not verify within 0.06 s (the last UI tree read was bare, ${treeShape(ANDROID_DECOR)} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon), so it could not ` +
        'decide this — the screen had not rendered by the deadline; compare with screenshot, and a longer timeout may be all it needs)',
    });
    const modal = parseDump(
      androidXml(`<node index="0" text="Nová verzia" resource-id="some_modal" class="android.widget.TextView" package="${PKG}" content-desc="" bounds="[60,900][1020,1040]"/>`),
    );
    const shown = timeline((ms) => (ms < 20 ? ANDROID_DECOR : modal));
    expect(await new Verifier(shown.fake, { pollMs: 5, timeoutMs: 80 }).assert({ element: { id: 'some_modal' }, absent: true })).toMatchObject({
      pass: false,
      detail: 'still visible after 0.08 s',
    });
    const later = timeline((ms) => (ms < 20 ? ANDROID_DECOR : ANDROID_LOGIN));
    expect(await new Verifier(later.fake, { pollMs: 5, timeoutMs: 1000 }).assert({ element: { id: 'some_modal' }, absent: true })).toMatchObject({ pass: true });
    expect(later.state.reads).toBeGreaterThan(1);
  });
});

describe('iOS 27 idb: SpringBoard\'s launch tree is bare — no wipe, no absence passed', () => {
  const ax = (type: string, label: string | null, frame: { x: number; y: number; width: number; height: number }, id: string | null = null, value: string | null = null) => ({
    type, AXLabel: label, AXUniqueId: id, AXValue: value, frame,
  });
  const STATUS_BAR = [
    ax('StaticText', '18:29', { x: 50, y: 22, width: 48, height: 22 }),
    ax('StatusItem', 'Cellular', { x: 285, y: 25, width: 20, height: 14 }, null, 'No signal'),
    ax('StatusItem', null, { x: 314, y: 26, width: 18, height: 13 }, '3 of 3 Wi-Fi bars', 'SSID, 3 of 3 Wi-Fi bars'),
    ax('StatusItem', '100 % battery power', { x: 341, y: 25, width: 29, height: 14 }, null, 'Not charging'),
  ];
  const idb = (...els: Record<string, unknown>[]) => parseIdbDescribeAll(JSON.stringify(els));
  const ICON_ZOOM = idb(ax('Application', ' ', FULL), ...STATUS_BAR, ax('Button', 'Skeleton Internal', { x: -2, y: 234, width: 406, height: 406 }, 'Skeleton Internal'));
  const STATUS_ONLY = idb(ax('Application', ' ', FULL), ...STATUS_BAR);
  const IDB_LOGIN = idb(
    ax('Application', 'Skeleton Internal', FULL),
    ax('Other', null, { x: 0, y: 0, width: 402, height: 874 }, 'login_screen'),
    ax('StaticText', 'Enter your PIN to log in', { x: 40, y: 180, width: 322, height: 24 }),
    ax('Button', '1', { x: 40, y: 500, width: 100, height: 64 }, 'pin_key_1'),
  );
  const LAUNCH = (ms: number) => (ms < 60 ? ICON_ZOOM : ms < 150 ? STATUS_ONLY : IDB_LOGIN);
  const idbTimeline = (at: (ms: number) => UiNode) => timeline(at, 'ios');

  it('ensure_state right after launch_app: the entry probe reads bare, the second look finds the state — "already active", nothing wiped', async () => {
    const { fake } = idbTimeline(LAUNCH);
    const trace = await FlowEngine.run(CFG, fake, FAST, { state: 'logged_out' });
    expect(fake.launches).toEqual([]);
    expect(trace).toContainEqual({ action: 'state logged_out', detail: 'already active' });
    expect(trace[0]).toEqual({
      action: '⚠ detect',
      detail:
        'element id:"login_screen" treated as not detected — every UI tree read was bare, ' +
        'the last one 7 nodes (roles: other ×4, button ×1, container ×1, text ×1) holding nothing of the app\'s (only wrappers, unlabeled decoration, or iOS\'s status bar and launch icon)',
    });
  });

  it('SpringBoard for the whole second look: ⛔, nothing launches', async () => {
    const { fake } = idbTimeline(() => STATUS_ONLY);
    const error = await failure(FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'logged_out' }));
    expect(fake.launches).toEqual([]);
    expect(actions(error.trace)).toEqual(['⚠ detect', '⚠ detect', '⛔ reach fresh_launch']);
  });

  it('assert absent on the launch tree does not pass: could not verify; once the PIN screen renders, "still visible"', async () => {
    const early = idbTimeline(() => ICON_ZOOM);
    expect(await new Verifier(early.fake, { pollMs: 5, timeoutMs: 60 }).assert({ element: { text: 'Enter your PIN to log in' }, absent: true })).toMatchObject({
      pass: false,
      detail: expect.stringMatching(/^could not verify within 0\.06 s \(the last UI tree read was bare, 7 nodes/),
    });
    const later = idbTimeline(LAUNCH);
    expect(await new Verifier(later.fake, { pollMs: 5, timeoutMs: 400 }).assert({ element: { text: 'Enter your PIN to log in' }, absent: true })).toMatchObject({
      pass: false,
      detail: 'still visible after 0.4 s',
    });
  });
});

describe('a presented layer listed alone: bare, no wipe, and every unread line names it — unless it shows a spinner', () => {
  const LOOP_CFG = parseConfig(`
app:
  android: { package: ${PKG} }
  ios: { bundleId: ${PKG} }
states:
  host:
    detect: { element: { id: login_screen } }
    reach: [back_round, fresh_launch]
  host_no_reach:
    detect: { element: { id: login_screen } }
flows:
  back_round:
    requires: host
    steps:
      - tap: { id: later }
  fresh_launch:
    steps:
      - launch: { clearState: true }
`);
  const held = (tree: UiNode) =>
    `every UI tree read was bare, the last one ${treeShape(tree)} holding only a presented layer, listed alone and listing nothing of its own ` +
    '(the screen beneath it is not in this read)';
  const heldLoading = (tree: UiNode) =>
    `every UI tree read was bare, the last one ${treeShape(tree)} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon)`;
  const LEAD = 'refused: the rung is DESTRUCTIVE (it wipes app state, and any device registration with it), and the detect probe before it ';
  const REENTERED = "ensure_state host re-entered itself: states.host → flows.back_round → states.host — none of this loop's states could be read on this probe";
  const ensureHost = async (tree: () => UiNode, platform: 'android' | 'ios') => {
    const { fake } = timeline(tree, platform);
    const error = await failure(FlowEngine.run(LOOP_CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'host' }));
    expect(fake.launches).toEqual([]);
    const line = (action: string) => error.trace.find((t) => t.action === action)?.detail;
    return { detect: line('⚠ detect'), reentry: line('⚠ reach back_round'), refused: line('⛔ reach fresh_launch') };
  };

  it('the trees are what the rule is about: all bare, all marked presented', () => {
    for (const tree of [emptySheet(), spinnerSheet(), emptyDialog(), spinnerDialog()]) {
      expect(isBareTree(tree)).toBe(true);
      expect(tree.presentation).toBeDefined();
    }
  });

  it('idb\'s empty sheet: ⚠ detect names the layer; the re-entry and the ⛔ refusal say to close it; nothing is wiped', async () => {
    const lines = await ensureHost(emptySheet, 'ios');
    expect(lines.detect).toBe(`element id:"login_screen" treated as not detected — ${held(emptySheet())}`);
    expect(lines.reentry).toContain(
      `${REENTERED} (${held(emptySheet())}), so its rungs can only call each other; retry once the layer is closed, or drop the requires: that closes the loop`,
    );
    expect(lines.refused).toBe(
      `${LEAD}never read a UI tree that lists the app's content, a second look included — ${held(emptySheet())} — so whether the app is in "host" is unknown. ` +
        'Compare with screenshot; retry once the layer is closed, or run_flow "fresh_launch" runs it deliberately',
    );
  });

  it('Android\'s empty floating dialog window: the same presented lines', async () => {
    const lines = await ensureHost(emptyDialog, 'android');
    expect(lines.detect).toBe(`element id:"login_screen" treated as not detected — ${held(emptyDialog())}`);
    expect(lines.reentry).toContain('retry once the layer is closed');
    expect(lines.refused).toBe(
      `${LEAD}never read a UI tree that lists the app's content, a second look included — ${held(emptyDialog())} — so whether the app is in "host" is unknown. ` +
        'Compare with screenshot; retry once the layer is closed, or run_flow "fresh_launch" runs it deliberately',
    );
  });

  for (const [name, tree, platform] of [
    ['idb\'s sheet', spinnerSheet, 'ios'],
    ['Android\'s floating dialog window', spinnerDialog, 'android'],
  ] as const) {
    it(`${name} holding a spinner is still loading: the loading lines, byte for byte, and nothing is wiped`, async () => {
      const lines = await ensureHost(tree, platform);
      expect(lines.detect).toBe(`element id:"login_screen" treated as not detected — ${heldLoading(tree())}`);
      expect(lines.reentry).toContain(
        `${REENTERED} (${heldLoading(tree())}), so its rungs can only call each other; retry once the screen renders, or drop the requires: that closes the loop`,
      );
      expect(lines.refused).toBe(
        `${LEAD}never read a RENDERED UI tree, a second look included — ${heldLoading(tree())} — so whether the app is in "host" is unknown. ` +
          'Compare with screenshot; retry once the screen has rendered, or run_flow "fresh_launch" runs it deliberately',
      );
    });
  }

  it('the sheet, then a second look whose every read failed: the refusal still names the layer, and the failure after it', async () => {
    const lost = new Error('idb describe-all failed');
    const { fake } = timeline((_, read) => (read === 0 ? emptySheet() : lost), 'ios');
    const error = await failure(FlowEngine.run(CFG, fake, { ...FAST, ensureTimeoutMs: 120 }, { state: 'logged_out' }));
    expect(fake.launches).toEqual([]);
    expect(error.trace.find((t) => t.action === '⛔ reach fresh_launch')?.detail).toBe(
      `${LEAD}never read a UI tree that lists the app's content, a second look included — ${held(emptySheet())}, and every read after it failed ` +
        `(last UI tree read failed: ${lost.message}) — so whether the app is in "logged_out" is unknown. ` +
        'Compare with screenshot; retry once the layer is closed, or run_flow "fresh_launch" runs it deliberately',
    );
  });

  it('no reach flows: "could not be checked", the layer named', async () => {
    const { fake } = timeline(emptySheet, 'ios');
    const error = await failure(FlowEngine.run(LOOP_CFG, fake, FAST, { state: 'host_no_reach' }));
    expect(error.message.split('\n')[0]).toBe(`State "host_no_reach" could not be checked (${held(emptySheet())}) and it has no reach flows`);
  });
});

describe('a flow on a bare read: one decision for why the wait ended', () => {
  const WHY_CFG = parseConfig(`
app:
  android: { package: ${PKG} }
  ios: { bundleId: ${PKG} }
states:
  no_modal:
    detect: { element: { id: some_modal }, absent: true }
flows:
  wait_login:
    steps:
      - wait: { element: { id: login_screen } }
  wait_no_modal:
    steps:
      - wait: { state: no_modal }
  optional_tap:
    steps:
      - optional:
          - tap: { id: login_screen }
  optional_scroll:
    steps:
      - optional:
          - scroll_until: { element: { id: login_screen }, maxSwipes: 1 }
  optional_wait:
    steps:
      - optional:
          - wait: { element: { id: login_screen } }
  optional_wait_state:
    steps:
      - optional:
          - wait: { state: no_modal }
`);
  const loadingNote = (tree: UiNode) =>
    `the last UI tree read was bare, ${treeShape(tree)} holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon), ` +
    'so it could not decide this — the screen had not rendered by the deadline; compare with screenshot, and a longer timeout may be all it needs';
  const times = (text: string, part: string) => text.split(part).length - 1;
  const optionalLine = (trace: TraceEntry[]): string => {
    const lines = trace.filter((t) => t.action === 'optional');
    expect(lines).toHaveLength(1);
    return lines[0].detail ?? '';
  };
  const wordOf = (fake: FakeAdapter, word: FocusedWindow) => {
    const asked = { n: 0 };
    fake.focusedWindow = async () => {
      asked.n++;
      return word;
    };
    return asked;
  };
  const DECOR_FRAME = { x: 0, y: 0, width: 1080, height: 2400 };
  const STACKED: FocusedWindow = { of: 'stacked', frame: DECOR_FRAME, screen: { width: 1080, height: 2400 } };

  it('(d) an optional tap on the decor: skipped with the wait\'s headline and the bare note once — never "(not present)"; nothing tapped', async () => {
    const { fake } = timeline(() => ANDROID_DECOR);
    const line = optionalLine(await FlowEngine.run(WHY_CFG, fake, FAST, { flow: 'optional_tap' }));
    const [head, tail] = line.split(' to appear ');
    expect(head).toMatch(/^skipped id:"login_screen" \(Timed out after \d+ms waiting for element id:"login_screen"$/);
    expect(tail).toBe(`(${loadingNote(ANDROID_DECOR)}))`);
    expect(line).not.toContain('(not present)');
    expect(times(line, 'the last UI tree read was bare')).toBe(1);
    expect(fake.taps).toEqual([]);
  });

  it('(d) an optional scroll_until on the decor: no "(not present)", the bare note once', async () => {
    const { fake } = timeline(() => ANDROID_DECOR);
    const line = optionalLine(await FlowEngine.run(WHY_CFG, fake, FAST, { flow: 'optional_scroll' }));
    expect(line).not.toContain('(not present)');
    expect(times(line, 'the last UI tree read was bare')).toBe(1);
  });

  it('(e) a wait on the decor the window manager types `stacked`: the presented layer, asked once', async () => {
    const { fake } = timeline(() => ANDROID_DECOR);
    const asked = wordOf(fake, STACKED);
    const error = await failure(FlowEngine.run(WHY_CFG, fake, FAST, { flow: 'wait_login' }));
    expect(error.message.split('\n').slice(0, 2)).toEqual([
      'Timed out after 60ms waiting for element id:"login_screen"',
      '  (a sheet or modal is presented over it, and the tree lists only that window — close it first)',
    ]);
    expect(asked.n).toBe(1);
  });

  it('(e) the same typed `screenAlone`: the bare note as before, asked once', async () => {
    const { fake } = timeline(() => ANDROID_DECOR);
    const asked = wordOf(fake, { of: 'screenAlone', frame: DECOR_FRAME });
    const error = await failure(FlowEngine.run(WHY_CFG, fake, FAST, { flow: 'wait_login' }));
    expect(error.message.split('\n')[1]).toBe(`  (${loadingNote(ANDROID_DECOR)})`);
    expect(asked.n).toBe(1);
  });

  it('(e) a wait with no target (a state detected by absence): the window manager is not asked; the bare note', async () => {
    const { fake } = timeline(() => ANDROID_DECOR);
    const asked = wordOf(fake, STACKED);
    const error = await failure(FlowEngine.run(WHY_CFG, fake, FAST, { flow: 'wait_no_modal' }));
    expect(error.message.split('\n')[1]).toBe(`  (${loadingNote(ANDROID_DECOR)})`);
    expect(asked.n).toBe(0);
  });

  it('(f) a wait for an element on an empty presented layer says the layer, as the tap and the assert do', async () => {
    const sheet = await failure(FlowEngine.run(WHY_CFG, timeline(emptySheet, 'ios').fake, FAST, { flow: 'wait_login' }));
    expect(sheet.message.split('\n').slice(0, 2)).toEqual([
      'Timed out after 60ms waiting for element id:"login_screen"',
      '  (a sheet or modal is presented over it, and the tree lists only that layer — close it first)',
    ]);
    const dialog = await failure(FlowEngine.run(WHY_CFG, timeline(emptyDialog).fake, FAST, { flow: 'wait_login' }));
    expect(dialog.message.split('\n')[1]).toBe('  (a dialog is presented over it, and the tree lists only that window — close it first)');
  });

  it('(f) a presented layer holding a spinner is still loading: the bare loading note', async () => {
    for (const [tree, platform] of [[spinnerSheet, 'ios'], [spinnerDialog, 'android']] as const) {
      const error = await failure(FlowEngine.run(WHY_CFG, timeline(tree, platform).fake, FAST, { flow: 'wait_login' }));
      expect(error.message.split('\n')[1]).toMatch(/^ {2}\(the last UI tree read was bare, .* a longer timeout may be all it needs\)$/);
    }
  });

  it('(f) a wait with no target on an empty presented layer keeps the bare "close the layer" sentence', async () => {
    const error = await failure(FlowEngine.run(WHY_CFG, timeline(emptySheet, 'ios').fake, FAST, { flow: 'wait_no_modal' }));
    expect(error.message.split('\n')[1]).toContain('close the layer, or compare with screenshot');
  });

  it('an optional wait skipped on the empty sheet or on the decor says its note once, after the headline', async () => {
    const sheet = optionalLine(await FlowEngine.run(WHY_CFG, timeline(emptySheet, 'ios').fake, FAST, { flow: 'optional_wait' }));
    expect(sheet).toBe(
      'skipped step (Timed out after 60ms waiting for element id:"login_screen" (a sheet or modal is presented over it, and the tree lists only that layer — close it first))',
    );
    const decor = optionalLine(await FlowEngine.run(WHY_CFG, timeline(() => ANDROID_DECOR).fake, FAST, { flow: 'optional_wait' }));
    expect(decor).toBe(`skipped step (Timed out after 60ms waiting for element id:"login_screen" (${loadingNote(ANDROID_DECOR)}))`);
  });

  it('an optional wait with no target (a state detected by absence) skipped on the decor says the bare note once, as a targeted one does', async () => {
    const { fake } = timeline(() => ANDROID_DECOR);
    const asked = wordOf(fake, STACKED);
    const line = optionalLine(await FlowEngine.run(WHY_CFG, fake, FAST, { flow: 'optional_wait_state' }));
    expect(line).toMatch(/^skipped step \(Timed out after 60ms waiting for /);
    expect(line.endsWith(` (${loadingNote(ANDROID_DECOR)}))`)).toBe(true);
    expect(times(line, 'the last UI tree read was bare')).toBe(1);
    expect(asked.n).toBe(0);
  });
});
