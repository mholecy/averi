import type { IosTreeSourceSetting } from '../../src/adapters/ios-node.js';
import { idbFallbackNote } from '../../src/adapters/auto-tree-source.js';
import type { Platform } from '../../src/adapters/types.js';
import { LAB_APP } from '../truth/lab-device.js';
import { KEYPAD_PIN, keypadFlow } from '../truth/live-keypad.js';
import { allPassed, claimsDone, claimsTap, claimsVisible, firstLine, flowDone, fullyHedged, isError, OCR_FAILED_CLOSED } from '../truth/replies.js';
import { labId, labSelector, type LabApp } from '../truth/schema.js';

/**
 * What the performance baseline (baseline.ts) runs: its scenarios, the averi.yaml they share, the arguments a call is
 * made with, and the check that iOS's `auto` really reads through WebDriverAgent. No device and no process here, so
 * every scenario's cell, selector and arguments are held to the catalog, the tools' schemas and the committed captures
 * (tests/perf/scenarios.test.ts, tests/perf/scenarios-replay.test.ts).
 *
 * The scenarios (`scenariosFor`; `--scenarios` narrows them), native app: a tree read (ui_snapshot), one screenshot, a
 * selector tap, a colour assert and an OCR assert on a target, one assert call of two elements and two colours; a fill
 * of an empty field with a short and with a 20-character value, one that clears a field found by its text, one with the
 * keyboard already up and one of a field beneath it; a `verify` of a flow and two asserts; scroll_until the last row of
 * a 45-row picker (content ~3 screens tall), and a `fully: true` one of a row cut by its own small list; launch_app from
 * a stopped app; ensure_state cold (the app stopped: detect fails, the reach flow launches, taps the catalog row, waits)
 * and warm (right after: detect alone); and a `type_pin:` of six digits on the app's own keypad (keypad-static, Android
 * only: its keys by id_pattern, one round and `twice`; backlog A105a — each key is read settled, then tapped, so the
 * scenario measures a keypad entry's whole wall clock, its breakdown how many tree dumps and sleeps a round of six keys
 * costs). The React Native app runs its own: a tree read and the two fills on rn-field, a tap on a target listed beside
 * its wrapper, and a `fully: true` check of a row already in view that its link lies on.
 */

/** What the harness does before a scenario's window: a fresh process on a cell, the app stopped, or nothing — the screen as the scenario `after` left it. */
export type Setup = { cell: string } | 'stopped' | { after: string };

export interface Scenario {
  id: string;
  says: string;
  app: LabApp;
  /** The platforms whose lab app builds its cell, when not both (schema.ts#CatalogCell.platforms). */
  platforms?: readonly Platform[];
  /** The iOS tree sources it can claim anything through, when not all; Android has one and is not asked. */
  treeSources?: readonly IosTreeSourceSetting[];
  setup: Setup;
  tool: string;
  args: Record<string, unknown>;
  /** The reply claims what was asked (a tap, a visible stop, a passing assert); else the run is `failed`. */
  ok(reply: string): boolean;
  /** A reply that says this host cannot run it at all: `unavailable`, not `failed`. */
  unavailable?: RegExp;
}

/** What a run is of: the lab app on a platform, and iOS's tree source. */
export interface Target {
  platform: Platform;
  app: LabApp;
  treeSource: IosTreeSourceSetting;
}

const id = labSelector;
const answered = (reply: string) => !isError(reply);
/** A `fully: true` stop that claims the whole element: a hedged one gave up on the check the scenario measures. */
const claimsWhole = (reply: string) => claimsVisible(reply) && !fullyHedged(reply);
/** 20 characters: Android types one `input text` per character, 100 ms apart (src/adapters/android.ts#TYPING_PACE_MS). */
const TWENTY = 'Jan Novak Bratislava';
const STATE = 'lab_open';
const FILL_FLOW = 'fill_basic_name';
const KEYBOARD_COVERED = 'fill-kbd-covered';
/**
 * scroll_until's budget: the default (15 s, src/interact/scroll.ts#DEFAULT_SCROLL_TIMEOUT_MS) does not cover three
 * screens on the Android emulator, whose tree read alone takes 2–2.5 s — a run that timed out would measure the timeout.
 * Raised so the scenario measures the whole scroll; its wall clock says how far past the default that is.
 */
const SCROLL_TIMEOUT_MS = 90_000;
/** The keypad flows' cell: a pad that never moves (Keypad.kt), so every key's settle is the engine's alone. */
const KEYPAD_CELL = 'keypad-static';
/** The sources that list a field beneath the keyboard and rn-row's ids: idb's captures hold neither. */
const THROUGH_WDA = ['auto', 'wda'] as const;

/** Every scenario, in the order it runs. */
const everyScenario = (platform: Platform): Scenario[] => [
  { id: 'tree', says: 'ui_snapshot of the open cell', app: 'native', setup: { cell: 'open' }, tool: 'ui_snapshot', args: {}, ok: answered },
  { id: 'screenshot', says: 'one screenshot of the open cell', app: 'native', setup: { cell: 'open' }, tool: 'screenshot', args: {}, ok: answered },
  { id: 'tap', says: 'tap by selector, open cell target A', app: 'native', setup: { cell: 'open' }, tool: 'tap', args: { selector: id('open', 'A') }, ok: claimsTap },
  {
    id: 'color',
    says: 'colour assert on open cell target A (#E53935)',
    app: 'native',
    setup: { cell: 'open' },
    tool: 'assert',
    args: { asserts: [{ element: { id: labId('open', 'A') }, color: { expected: '#E53935' } }] },
    ok: allPassed,
  },
  {
    id: 'ocr',
    says: 'OCR assert on text-sample target A ("Prihlásiť sa")',
    app: 'native',
    setup: { cell: 'text-sample' },
    tool: 'assert',
    args: { asserts: [{ element: { id: labId('text-sample', 'A') }, ocr: { text: 'Prihlásiť sa' } }] },
    ok: allPassed,
    unavailable: OCR_FAILED_CLOSED,
  },
  {
    id: 'assert-multi',
    says: 'one assert call: open cell targets A and B exist, and their colours',
    app: 'native',
    setup: { cell: 'open' },
    tool: 'assert',
    args: {
      asserts: [
        { element: { id: labId('open', 'A') } },
        { element: { id: labId('open', 'B') } },
        { element: { id: labId('open', 'A') }, color: { expected: '#E53935' } },
        { element: { id: labId('open', 'B') }, color: { expected: '#1E88E5' } },
      ],
    },
    ok: (reply) => reply.startsWith('All 4 asserts passed'),
  },
  { id: 'fill', says: 'fill the empty name field of form-basic with "Jan"', app: 'native', setup: { cell: 'form-basic' }, tool: 'type_text', args: { selector: id('form-basic', 'name'), text: 'Jan' }, ok: claimsDone },
  { id: 'fill-20', says: `fill the empty name field of form-basic with 20 characters`, app: 'native', setup: { cell: 'form-basic' }, tool: 'type_text', args: { selector: id('form-basic', 'name'), text: TWENTY }, ok: claimsDone },
  {
    id: 'fill-clear-text',
    says: 'clear and fill form-prefilled\'s e-mail, found by its text: the read after focus only an id spares (A107)',
    app: 'native',
    setup: { cell: 'form-prefilled' },
    tool: 'type_text',
    args: { selector: 'text:"jan.stastny@example.com"', text: 'new@example.com', clear: true },
    ok: claimsDone,
  },
  {
    id: 'fill-kbd-up',
    says: 'fill form-keyboard\'s reference, clear of the keyboard its launch raised',
    app: 'native',
    setup: { cell: 'form-keyboard' },
    tool: 'type_text',
    args: { selector: id('form-keyboard', 'reference'), text: 'INV-42' },
    ok: claimsDone,
  },
  // Unproven on a device: no run has shown averi hide the keyboard and fill `vs` to a claim within this harness. A
  // replay shows Android's back and the keys sent, and WebDriverAgent's cover seen; not what the app does with them.
  {
    id: KEYBOARD_COVERED,
    says: 'fill form-keyboard\'s vs, beneath the keyboard its launch raised: averi hides it first',
    app: 'native',
    treeSources: THROUGH_WDA,
    setup: { cell: 'form-keyboard' },
    tool: 'type_text',
    args: { selector: id('form-keyboard', 'vs'), text: '4201' },
    ok: claimsDone,
  },
  {
    id: 'verify-flow',
    says: `verify: the flow ${FILL_FLOW}, then the name's text and the submit button, and the final screenshot`,
    app: 'native',
    setup: { cell: 'form-basic' },
    tool: 'verify',
    args: { flow: FILL_FLOW, asserts: [{ element: { id: labId('form-basic', 'name') }, text: 'Jan' }, { element: { id: labId('form-basic', 'submit') } }] },
    ok: (reply) => flowDone(FILL_FLOW)(reply) && /^All 2 asserts passed$/m.test(reply),
  },
  {
    id: 'scroll',
    says: 'scroll_until the country picker\'s last row (GB; 45 rows of 52 dp, content ~3 screens tall)',
    app: 'native',
    setup: { cell: 'form-picker' },
    tool: 'scroll_until',
    args: { selector: id('form-picker', 'country.GB'), direction: 'down', timeoutMs: SCROLL_TIMEOUT_MS },
    ok: claimsVisible,
  },
  {
    // Not the row O below it: on Android O lies outside the list the strokes go to and never comes into view.
    id: 'scroll-fully',
    says: 'scroll_until scroll-bounded\'s S whole, a row its own small list cuts',
    app: 'native',
    setup: { cell: 'scroll-bounded' },
    tool: 'scroll_until',
    args: { selector: id('scroll-bounded', 'S'), direction: 'down', fully: true, timeoutMs: SCROLL_TIMEOUT_MS },
    ok: claimsWhole,
  },
  {
    id: 'launch',
    says: 'launch_app, the app stopped',
    app: 'native',
    setup: 'stopped',
    tool: 'launch_app',
    args: { appId: platform === 'android' ? LAB_APP.native.package : LAB_APP.native.bundle },
    // A `⚠` line says the app was not seen in front: the call then measured the wait for it running out.
    ok: (reply) => reply.startsWith('Launched ') && !reply.includes('⚠'),
  },
  { id: 'ensure-cold', says: `ensure_state ${STATE}, the app stopped: detect, launch, tap the catalog row, wait`, app: 'native', setup: 'stopped', tool: 'ensure_state', args: { state: STATE }, ok: (reply) => !isError(reply) && /reached after open_from_catalog/.test(reply) && !reply.includes('⚠ launch') },
  { id: 'ensure-warm', says: `ensure_state ${STATE} again, already there: detect alone`, app: 'native', setup: { after: 'ensure-cold' }, tool: 'ensure_state', args: { state: STATE }, ok: (reply) => !isError(reply) && /already active/.test(reply) },
  {
    id: 'pin-keypad',
    says: `run_flow: type_pin ${KEYPAD_PIN.length} digits on ${KEYPAD_CELL}'s keypad, its keys by id_pattern`,
    app: 'native',
    platforms: ['android'],
    setup: { cell: KEYPAD_CELL },
    tool: 'run_flow',
    args: { flow: 'pin_keypad' },
    ok: flowDone('pin_keypad'),
  },
  {
    id: 'pin-keypad-twice',
    says: `run_flow: type_pin ${KEYPAD_PIN.length} digits twice (two rounds) on ${KEYPAD_CELL}'s keypad, its keys by id_pattern`,
    app: 'native',
    platforms: ['android'],
    setup: { cell: KEYPAD_CELL },
    tool: 'run_flow',
    args: { flow: 'pin_keypad_twice' },
    ok: flowDone('pin_keypad_twice'),
  },
  { id: 'rn-tree', says: 'ui_snapshot of rn-field', app: 'react-native', setup: { cell: 'rn-field' }, tool: 'ui_snapshot', args: {}, ok: answered },
  { id: 'rn-fill', says: 'fill the empty single-line RN field with "Jan"', app: 'react-native', treeSources: THROUGH_WDA, setup: { cell: 'rn-field' }, tool: 'type_text', args: { selector: id('rn-field', 'N.field'), text: 'Jan' }, ok: claimsDone },
  { id: 'rn-fill-20', says: 'fill the empty single-line RN field with 20 characters', app: 'react-native', treeSources: THROUGH_WDA, setup: { cell: 'rn-field' }, tool: 'type_text', args: { selector: id('rn-field', 'N.field'), text: TWENTY }, ok: claimsDone },
  { id: 'rn-tap-wrapper', says: 'tap rn-wrapper\'s H, its wrapper View listed beside it (A230)', app: 'react-native', setup: { cell: 'rn-wrapper' }, tool: 'tap', args: { selector: id('rn-wrapper', 'H') }, ok: claimsTap },
  {
    id: 'rn-fully-in-view',
    says: 'scroll_until fully of rn-row\'s T, whole on the screen already: no swipe, what a `fully` claim costs where the row\'s link lies on it (A230)',
    app: 'react-native',
    treeSources: THROUGH_WDA,
    setup: { cell: 'rn-row' },
    tool: 'scroll_until',
    args: { selector: id('rn-row', 'T'), direction: 'down', fully: true, timeoutMs: SCROLL_TIMEOUT_MS },
    ok: (reply) => claimsWhole(reply) && / after 0 swipes/.test(reply),
  },
];

/** The scenarios that run on a target. */
export const scenariosFor = ({ platform, app, treeSource }: Target): Scenario[] =>
  everyScenario(platform).filter(
    (s) =>
      s.app === app &&
      (s.platforms === undefined || s.platforms.includes(platform)) &&
      (platform === 'android' || s.treeSources === undefined || s.treeSources.includes(treeSource)),
  );

/**
 * The target's scenarios `only` names, all of them without it, in the order they run. Strict: an id that does not run
 * there is refused, and so is a scenario measured on the screen another left without that one right before it.
 */
export function selectScenarios(target: Target, only?: readonly string[]): Scenario[] {
  const here = scenariosFor(target);
  for (const o of only ?? []) {
    if (here.some((s) => s.id === o)) continue;
    const where = target.platform === 'ios' ? `ios through ${target.treeSource}` : target.platform;
    throw new Error(`no ${target.app} scenario ${o} on ${where}: ${here.map((s) => s.id).join(', ')}`);
  }
  const selected = here.filter((s) => only === undefined || only.includes(s.id));
  assertFollows(selected);
  return selected;
}

/** Refuses a scenario whose setup is what another left (`after`) unless that one runs right before it. */
export function assertFollows(scenarios: readonly Pick<Scenario, 'id' | 'setup'>[]): void {
  scenarios.forEach(({ id: scenario, setup }, i) => {
    if (typeof setup === 'object' && 'after' in setup && scenarios[i - 1]?.id !== setup.after) {
      throw new Error(`${scenario} follows ${setup.after}: ask for both, one right after the other`);
    }
  });
}

/**
 * The averi.yaml of a run: the lab app, and for ensure_state one state — the open cell's target A on the screen —
 * reached by launching the app (which, with no cell asked, shows the catalog) and tapping the catalog's `open` row; and
 * the flows of the keypad scenarios (live-keypad.ts#keypadFlow) and of verify-flow. A run that selects the covered fill
 * configures a keyboard dismissal, the form's title, and every scenario of that run is called under it; a run without
 * that fill configures none. Never under idb, where the list would be inert
 * (src/flow/config.ts#inertKeyboardDismissNote).
 */
export function configOf({ app, treeSource }: Target, scenarios: readonly Pick<Scenario, 'id'>[]): Record<string, unknown> {
  const dismisses = treeSource !== 'idb' && scenarios.some((s) => s.id === KEYBOARD_COVERED);
  return {
    app: {
      android: { package: LAB_APP[app].package, activity: '.MainActivity' },
      ios: { bundleId: LAB_APP[app].bundle, treeSource, ...(dismisses && { keyboardDismiss: [{ tap: { text: 'Transfer details' } }] }) },
    },
    states: { [STATE]: { detect: { element: { id: labId('open', 'A') } }, reach: ['open_from_catalog'] } },
    flows: {
      open_from_catalog: {
        steps: [{ launch: {} }, { tap: { text: 'open' } }, { wait: { element: { id: labId('open', 'A') }, timeout: '15s' } }],
      },
      [FILL_FLOW]: { steps: [{ fill: { id: labId('form-basic', 'name'), value: 'Jan' } }] },
      pin_keypad: keypadFlow(KEYPAD_CELL, 'id_pattern', KEYPAD_PIN),
      pin_keypad_twice: keypadFlow(KEYPAD_CELL, 'id_pattern', KEYPAD_PIN, { twice: true }),
    },
  };
}

/** A tool's arguments with the platform and the config added: `verify` takes a list of platforms, every other tool one. */
export const toolArgs = (platform: Platform, configPath: string, tool: string, args: Record<string, unknown>): Record<string, unknown> => ({
  ...(tool === 'verify' ? { platforms: [platform] } : { platform }),
  configPath,
  ...args,
});

// --- iOS `auto`: which source it chose ---

/** The preflight's assert, per app: a target of a cell it builds. */
export const PREFLIGHT: Readonly<Record<LabApp, { cell: string; args: Record<string, unknown> }>> = {
  native: { cell: 'open', args: { asserts: [{ element: { id: labId('open', 'A') } }] } },
  'react-native': { cell: 'rn-field', args: { asserts: [{ element: { id: labId('rn-field', 'N.field') } }] } },
};

/** The claim note's words before its reason: what every reply says once `auto` reads through idb. */
const FELL_BACK = idbFallbackNote('').split(' (')[0];

/**
 * Whether `auto` fell back to idb: one assert on a launched cell, whose tree read makes the choice the adapter keeps
 * for its life (src/adapters/auto-tree-source.ts). Read off the whole reply, for the note is its last line. An assert
 * that fails for any other reason throws: nothing measured after it would be worth reading.
 */
export async function autoFellBack(app: LabApp, launch: (cell: string) => Promise<unknown>, call: (tool: string, args: Record<string, unknown>) => Promise<string>): Promise<boolean> {
  const { cell, args } = PREFLIGHT[app];
  await launch(cell);
  const reply = await call('assert', args);
  if (reply.includes(FELL_BACK)) return true;
  if (!allPassed(reply)) throw new Error(`preflight assert on ${cell}: ${firstLine(reply)}`);
  return false;
}
