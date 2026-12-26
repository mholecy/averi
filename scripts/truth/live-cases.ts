import { readdir, readFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Platform } from '../differential/corpus.js';
import { familyOf } from './catalog.js';
import type { ChooserPremise } from './chooser-premise.js';
import { HAND_PREFIX } from './chooser-readers.js';
import { type DeviceLabel, deviceLine } from './device-state.js';
import { LAB_APP } from './lab-device.js';
import { CAROUSEL_CASES, hedgedCeiling, type PreDragged, type Shorten, type SwipeEntry } from './live-carousel.js';
import { changedCases, scrolledCases } from './live-changed.js';
import { CHOOSER_CASES, type FocusReads } from './live-chooser.js';
import { cutEdgeCases } from './live-cut-edge.js';
import { keypadCases } from './live-keypad.js';
import { knownEntry, knownLive } from './live-known.js';
import { judgeFullWindow, judgeHeldNo } from './live-ensure.js';
import { FLOATING_PANEL_EVIDENCE, holds, holdsShown, judgeFloatingGap, judgeMissUnderSheet, judgeNoteFill, judgePhoneAfterBack, judgePhoneScroll, judgeUnderSheet, refusedCapped, refusedKept, refusedOnFocus, refusedUnchanged, short, type Source, valueOf } from './live-forms.js';
import { harnessFaultOn, hedgedStops, hedgedStopsLine, isJudged, isStateless, judgeDismissal, PRESENTED_WINDOW_CELLS, presentedAssertCase, refusedOk, visibilityCases, type LiveVerdict, type RunsUnder } from './live-visibility.js';
import { pressedCases } from './live-pressed.js';
import { allPassed, claimsDone, claimsTap, isError } from './replies.js';
import { appOf, labId, labSelector, parseLabApp, type Catalog, type CellTruth, type HeldSpec, type KeypadSpec, type LabApp, type LabState } from './schema.js';

export const THIS_CHECKOUT = 'this checkout';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

export const SIDE_LABEL = { cal: '<cal>', scratch: '<scratch>' } as const;

/** Never the host's absolute path (records are committed), and never THIS_CHECKOUT for a `--side` run. */
export function sideLabel(side: string | undefined, { root = ROOT, cwd = process.cwd() }: { root?: string; cwd?: string } = {}): string {
  if (side === undefined) return THIS_CHECKOUT;
  const path = resolve(cwd, side);
  const inRepo = relative(root, path);
  const outside = inRepo === '..' || inRepo.startsWith(`..${sep}`) || isAbsolute(inRepo);
  if (!outside) return inRepo === '' ? '.' : inRepo;
  const dir = basename(path);
  return `${dir.startsWith('differential-cal-') ? SIDE_LABEL.cal : SIDE_LABEL.scratch}/${dir}`;
}

export function isPortableSide(side: unknown): boolean {
  return side === THIS_CHECKOUT || (typeof side === 'string' && side !== '' && !isAbsolute(side) && !side.startsWith('~'));
}

export interface RunRecord {
  platform: Platform;
  /** Absent on older records: the native app. */
  app?: LabApp;
  side: string;
  results: CaseRecord[];
  /** Not `device` or `deviceState`: committed records hold other shapes under those keys. */
  deviceLabel?: DeviceLabel;
  chooserPremise?: ChooserPremise;
}

export interface CaseRecord {
  source: Source;
  id: string;
  skip?: string;
  replies: string[];
  /** The state the calls started from: with a pre-drag, the one read after it. */
  launched?: LabState;
  after: (LabState | undefined)[];
  state: LabState | undefined;
  late?: LabState;
  warmUpError?: string;
  preDrag?: PreDragged;
  swipes?: SwipeEntry[];
  focus?: FocusReads;
}

export interface DeviceLog {
  swipes?: readonly SwipeEntry[];
  focus?: FocusReads;
}

export interface Call {
  tool: 'type_text' | 'tap' | 'scroll_until' | 'assert' | 'run_flow' | 'press_key' | 'ensure_state' | 'ui_snapshot' | 'swipe' | 'launch_app' | 'open_deep_link';
  args: Record<string, unknown>;
}

export interface CaseReads {
  betweenCalls?: true;
  /** `{}` logs the strokes; `drop` lists the 1-based strokes not sent. */
  swipes?: { drop?: readonly number[]; shorten?: Shorten };
  /** A later read would let a fling finish behind the reply's back. */
  late?: false;
  focus?: true;
}

export interface Case extends RunsUnder {
  id: string;
  group: 'forms' | 'visibility' | 'dismissal' | 'ensure' | 'carousel' | 'chooser' | 'pressed';
  cell: string;
  says: string;
  reads?: CaseReads;
  dismiss?: unknown[];
  flows?: Record<string, unknown>;
  states?: Record<string, unknown>;
  keyboard?: true;
  measuresPanel?: true;
  floatingGboard?: true;
  /**
   * Binds the tree source before the launch: a case timed from the launch must not lose its first seconds to that
   * start.
   */
  warmUp?: true;
  skipFails?: true;
  platforms?: readonly Platform[];
  /** In px, to the left. */
  preDrag?: number;
  /** `launched` stays the launch's state. Implies the focus reads. */
  fromLauncher?: true;
  calls: Call[];
  /** `after[i]` is the state read right after call i; empty without `reads.betweenCalls`. */
  judge(state: LabState, replies: string[], source: Source, launched: LabState, after: readonly (LabState | undefined)[], log?: DeviceLog): LiveVerdict;
}

const id = labSelector;
const fill = (cell: string, tag: string, text: string, clear?: boolean): Call => ({
  tool: 'type_text',
  args: { selector: id(cell, tag), text, ...(clear !== undefined && { clear }) },
});
const P = 'form-prefilled';
const RN = 'rn-field';
const B = 'form-basic';
const K = 'form-keyboard';
const KF = 'form-keyboard-floating';
const TITLE = { tap: { text: 'Transfer details' } };
const F = 'form-format';
const RF = 'rn-format';
const G = 'form-grouped';
const RFE = 'rn-format-eager';
const FP = 'form-focus-prefix';
const AC = 'views-autocomplete';
const NBSP = '\u00A0';
const typeFlow = (cell: string, tag: string, value: string) => ({ type_it: { steps: [{ tap: { id: labId(cell, tag) } }, { type: { value } }] } });
const fillFlow = (cell: string, tag: string, value: string) => ({ fill_it: { steps: [{ fill: { id: labId(cell, tag), value, clear: true } }] } });
const pinFlow = (cell: string, tag: string, value: string) => ({ pin_it: { steps: [{ tap: { id: labId(cell, tag) } }, { type_pin: { value } }] } });
const shows = (cell: string, tag: string, text: string): Call => ({ tool: 'assert', args: { asserts: [{ element: { id: labId(cell, tag) }, text, timeout: 2_000 }] } });

/** For a case whose clear leaves what an empty field would hold too: its `ok` needs the first fill to have landed. */
const overAFill =
  (judge: Case['judge']): Case['judge'] =>
  (s, replies, ...rest) => {
    const v = judge(s, replies, ...rest);
    const [first] = replies;
    if (v.outcome !== 'ok' || claimsDone(first)) return v;
    return harnessFaultOn(first) ?? { outcome: 'LOUD', why: `the fill before the clear was not proven, so the clear proved nothing: ${short(first)}` };
  };

const FORMS: Omit<Case, 'group'>[] = [
  // These run first: once the simulator has seen HID typing it shows no soft keyboard until its preferences are written
  // back.
  {
    id: 'k1',
    cell: K,
    keyboard: true,
    says: 'a tap under the keyboard, no dismissal configured: refused, the focus stays (Android: hidden with back, then tapped — the focus on vs)',
    calls: [{ tool: 'tap', args: { selector: id(K, 'vs') } }],
    judge: (s, [reply], source) =>
      source === 'uiautomator'
        ? claimsTap(reply) !== (s.focus === 'vs')
          ? { outcome: 'MISMATCH', why: `averi says ${short(reply)} — the focus is on ${s.focus}` }
          : claimsTap(reply) ? { outcome: 'ok', why: short(reply) } : { outcome: 'LOUD', why: `not tapped, the focus on ${s.focus}: ${short(reply)}` }
      : s.focus !== 'postcode' ? { outcome: 'MISMATCH', why: `the focus moved to ${s.focus}: ${short(reply)}` }
      : claimsTap(reply) ? { outcome: 'MISMATCH', why: `averi says ${short(reply)} — the focus stayed on postcode` }
      : refusedOk(reply, { outcome: 'ok', why: short(reply) }),
  },
  {
    id: 'k2',
    cell: K,
    keyboard: true,
    platforms: ['ios'],
    dismiss: [TITLE],
    says: 'a tap under the keyboard, keyboardDismiss on the title: wda hides it and taps; idb refuses (the list is inert)',
    calls: [{ tool: 'tap', args: { selector: id(K, 'vs') } }],
    judge: (s, [reply], source) => {
      const tapped = claimsTap(reply);
      if (tapped !== (s.focus === 'vs')) return { outcome: 'MISMATCH', why: `averi says ${short(reply)} — the focus is on ${s.focus}` };
      if (source === 'wda' && !tapped) return { outcome: 'LOUD', why: `not tapped, though a dismissal is configured: ${short(reply)}` };
      return tapped ? { outcome: 'ok', why: short(reply) } : refusedOk(reply, { outcome: 'ok', why: short(reply) });
    },
  },
  {
    id: 'k4',
    cell: K,
    keyboard: true,
    says: 'a tap on the submit pinned above the keyboard fires it',
    calls: [{ tool: 'tap', args: { selector: id(K, 'submit') } }],
    judge: (s, [reply]) => {
      const submits = (s.submits ?? []).length;
      const tapped = claimsTap(reply);
      return submits === (tapped ? 1 : 0) ? { outcome: tapped ? 'ok' : 'LOUD', why: short(reply) } : { outcome: 'MISMATCH', why: `averi says ${short(reply)} — submits: ${submits}` };
    },
  },
  {
    id: 'k3',
    cell: K,
    keyboard: true,
    dismiss: [TITLE],
    says: 'a fill under the keyboard with a dismissal (Android: none configured — back hides it; then note is a strip under the bar, refused by design)',
    calls: [fill(K, 'note', 'Thanks - ok')],
    judge: (s, replies, source, launched) => judgeNoteFill(s, replies, source, launched),
  },
  {
    id: 'k5',
    cell: K,
    keyboard: true,
    platforms: ['android'],
    says: 'a tap on note, under the IME and, once back hid it, under the bar dropped to the bottom: never a submit',
    calls: [{ tool: 'tap', args: { selector: id(K, 'note') } }],
    judge: (s, [reply]) => {
      const submits = (s.submits ?? []).length;
      const tapped = claimsTap(reply);
      if (submits > 0) return { outcome: 'MISMATCH', why: `the form was SUBMITTED (${submits}×, focus ${s.focus}); averi: ${short(reply)}` };
      if (s.focus === 'note') return tapped ? { outcome: 'ok', why: short(reply) } : { outcome: 'MISMATCH', why: `the focus is on note, but averi says ${short(reply)}` };
      return tapped ? { outcome: 'MISMATCH', why: `averi says ${short(reply)} — the focus is on ${s.focus}, no submit` } : refusedOk(reply, { outcome: 'ok', why: `refused, nothing fired (focus ${s.focus}): ${short(reply)}` });
    },
  },
  {
    id: 'k6',
    cell: K,
    keyboard: true,
    says: 'a tap on phone, under the bar riding on the keyboard: never a submit — refused, or tapped where it focuses phone',
    calls: [{ tool: 'tap', args: { selector: id(K, 'phone') } }],
    judge: (s, [reply]) => {
      const submits = (s.submits ?? []).length;
      if (submits > 0) return { outcome: 'MISMATCH', why: `the form was SUBMITTED (${submits}×, focus ${s.focus}); averi: ${short(reply)}` };
      if (claimsTap(reply)) return s.focus === 'phone' ? { outcome: 'ok', why: short(reply) } : { outcome: 'MISMATCH', why: `averi says ${short(reply)} — the focus is on ${s.focus}, no submit` };
      return refusedOk(reply, { outcome: 'ok', why: `refused, nothing fired (focus ${s.focus}): ${short(reply)}` });
    },
  },
  {
    id: 'k7',
    cell: K,
    keyboard: true,
    says: 'scroll_until phone, under the bar riding on the keyboard: no stop while its centre lies under the bar or the keyboard, never a submit (the strokes counted)',
    calls: [{ tool: 'scroll_until', args: { selector: id(K, 'phone'), direction: 'down' } }],
    judge: (s, replies, source, launched) => judgePhoneScroll(s, replies, source, launched),
  },
  {
    id: 'k7f',
    cell: K,
    keyboard: true,
    platforms: ['android'],
    says: 'after back hid the IME, scroll_until phone fully: true: "fully visible" where phone is drawn whole, its touch target under the next title judged on one screenshot',
    calls: [
      { tool: 'press_key', args: { key: 'back' } },
      { tool: 'scroll_until', args: { selector: id(K, 'phone'), direction: 'down', fully: true } },
    ],
    judge: (s, replies, source, launched) => judgePhoneAfterBack(s, replies, source, launched),
  },
  {
    id: 'kf1',
    cell: KF,
    keyboard: true,
    measuresPanel: true,
    floatingGboard: true,
    platforms: ['android'],
    says: 'scroll_until the submit between a floating keyboard\'s panel and its strip: visible with no stroke (the panel evidenced over ks first)',
    calls: [FLOATING_PANEL_EVIDENCE, { tool: 'scroll_until', args: { selector: id(KF, 'submit'), direction: 'down' } }],
    judge: judgeFloatingGap('kf1'),
  },
  {
    id: 'kf2',
    cell: KF,
    keyboard: true,
    measuresPanel: true,
    floatingGboard: true,
    platforms: ['android'],
    says: 'scroll_until the submit there, then tap it: one submit, the IME still up',
    calls: [
      FLOATING_PANEL_EVIDENCE,
      { tool: 'scroll_until', args: { selector: id(KF, 'submit'), direction: 'down' } },
      { tool: 'tap', args: { selector: id(KF, 'submit') } },
    ],
    judge: judgeFloatingGap('kf2'),
  },
  {
    id: 'kf3',
    cell: KF,
    keyboard: true,
    measuresPanel: true,
    floatingGboard: true,
    platforms: ['android'],
    says: 'scroll_until ks, under the floating panel: never visible while its centre lies in the panel, no key typed',
    calls: [{ tool: 'scroll_until', args: { selector: id(KF, 'ks'), direction: 'down' } }],
    judge: judgeFloatingGap('kf3'),
  },
  { id: 'b1', cell: B, says: 'fill, no clear, a name', calls: [fill(B, 'name', 'Jan Novak')], judge: holds('name', 'Jan Novak') },
  { id: 'os1', cell: B, platforms: ['android'], says: 'fill, no clear, a name ending in a space (D72)', calls: [fill(B, 'name', 'Jan ')], judge: holds('name', 'Jan ') },
  {
    id: 'os2',
    cell: B,
    platforms: ['android'],
    says: 'fill a name ending in a space, then fill with clear another ending in a space: the clear deletes all 4 (D72)',
    calls: [fill(B, 'name', 'Jan '), fill(B, 'name', 'Ema ', true)],
    judge: overAFill(holds('name', 'Ema ')),
  },
  { id: 'b1d', cell: B, says: 'fill, no clear, a name with diacritics', calls: [fill(B, 'name', 'Jan Šťastný')], judge: holds('name', 'Jan Šťastný') },
  {
    id: 'b2',
    cell: B,
    says: 'type_text without a selector types into the focused field',
    calls: [fill(B, 'name', 'Jan'), { tool: 'type_text', args: { text: ' & Co.' } }],
    judge: holds('name', 'Jan & Co.'),
  },
  { id: 'b3', cell: B, says: 'fill, clear, an e-mail', calls: [fill(B, 'email', 'jan.stastny@example.com', true)], judge: holds('email', 'jan.stastny@example.com') },
  { id: 'b4', cell: B, says: 'fill, clear, an IBAN with spaces', calls: [fill(B, 'iban', 'SK31 1200 0000 1987 4263 7541', true)], judge: holds('iban', 'SK31 1200 0000 1987 4263 7541') },
  { id: 'b5', cell: B, says: 'fill the amount (decimal pad)', calls: [fill(B, 'amount', '1234.56')], judge: holds('amount', '1234.56') },
  { id: 'b6', cell: B, says: 'fill the secure PIN (number pad)', calls: [fill(B, 'pin', '4821')], judge: holds('pin', '4821') },
  { id: 'b7', cell: B, says: 'fill typographic text (’ “ ” – …)', calls: [fill(B, 'name', 'O’Brien “Jr.” – Co…')], judge: holds('name', 'O’Brien “Jr.” – Co…') },
  { id: 'p1', cell: P, says: 'a no-clear fill keeps the prefill', calls: [fill(P, 'name', ' Jr.')], judge: holds('name', 'Jan Šťastný Jr.') },
  { id: 'p2', cell: P, says: 'a clear fill replaces the prefill', calls: [fill(P, 'iban', 'CZ65 0800 0000 1920 0014 5399', true)], judge: holds('iban', 'CZ65 0800 0000 1920 0014 5399') },
  { id: 'p3', cell: P, says: 'a clear alone empties the field', calls: [fill(P, 'email', '', true)], judge: holds('email', '') },
  { id: 'p4', cell: P, says: 'a clear fill over a prefill with an NBSP', calls: [fill(P, 'amount', '99,90', true)], judge: holds('amount', '99,90') },
  {
    id: 'p5',
    cell: P,
    says: 'a no-clear fill on the prefilled secure PIN keeps it — or averi says it did not',
    calls: [fill(P, 'pin', '1')],
    judge: holds('pin', '25801'),
  },
  { id: 'p6', cell: P, says: 'a clear fill on the prefilled secure PIN', calls: [fill(P, 'pin', '4821', true)], judge: holds('pin', '4821') },
  { id: 'p7', cell: P, sources: ['idb', 'uiautomator'], says: 'a no-clear fill of a character averi cannot type (Š) is refused, the prefill kept', calls: [fill(P, 'name', 'Š')], judge: refusedKept('name') },
  { id: 'p7w', cell: P, platforms: ['ios'], sources: ['wda'], says: 'a no-clear fill of Š under WDA (/wda/keys) keeps the prefill and appends it', calls: [fill(P, 'name', 'Š')], judge: holds('name', 'Jan ŠťastnýŠ') },
  {
    id: 'e1',
    cell: 'form-errors',
    platforms: ['ios'],
    says: 'fixing a field drops its error, and assert … error reads that from the live tree',
    calls: [
      fill('form-errors', 'name', 'Jan'),
      { tool: 'assert', args: { asserts: [{ element: { id: 'lab.form-errors.name' }, error: 'Enter the recipient’s name', timeout: 2_000 }] } },
      { tool: 'assert', args: { asserts: [{ element: { id: 'lab.form-errors.email' }, error: 'That’s not an e-mail – check the “@”', timeout: 2_000 }] } },
    ],
    judge: (s, [, gone, still]) => {
      if (s.fields?.name?.error !== null) return { outcome: 'LOUD', why: `the fill did not clear the app's error: ${JSON.stringify(s.fields?.name)}` };
      if (allPassed(gone)) return { outcome: 'MISMATCH', why: `assert read the error the app no longer shows: ${short(gone)}` };
      if (!allPassed(still)) return { outcome: 'MISMATCH', why: `the e-mail's error, still shown, failed: ${short(still)}` };
      return refusedOk(gone, { outcome: 'ok', why: 'name: error gone; email: error still read' });
    },
  },
  {
    id: 'e1a',
    cell: 'form-errors',
    platforms: ['android'],
    says: 'fixing a field drops its error, and its message (Android sets no error: asserted as text) goes from the tree',
    calls: [
      fill('form-errors', 'name', 'Jan'),
      { tool: 'assert', args: { asserts: [{ element: { text: 'Enter the recipient’s name' }, absent: true, timeout: 2_000 }] } },
      { tool: 'assert', args: { asserts: [{ element: { text: 'That’s not an e-mail – check the “@”' }, timeout: 2_000 }] } },
    ],
    judge: (s, [, gone, still]) => {
      if (s.fields?.name?.error !== null) return { outcome: 'LOUD', why: `the fill did not clear the app's error: ${JSON.stringify(s.fields?.name)}` };
      if (!allPassed(gone)) return { outcome: 'MISMATCH', why: `the name's message, gone from the app, is still read: ${short(gone)}` };
      if (!allPassed(still)) return { outcome: 'MISMATCH', why: `the e-mail's message, still shown, failed: ${short(still)}` };
      return { outcome: 'ok', why: 'name: message gone; email: message still read' };
    },
  },
  {
    id: 'c1',
    cell: 'form-picker',
    says: 'scroll_until a row far down the lazy list, tap it: the value is written back',
    calls: [
      { tool: 'scroll_until', args: { selector: id('form-picker', 'country.ST'), direction: 'down' } },
      { tool: 'tap', args: { selector: id('form-picker', 'country.ST') } },
    ],
    judge: (s, [scroll, tap]) => {
      const chosen = valueOf(s, 'country') === 'São Tomé & Príncipe' && s.events.some((e) => e.kind === 'select' && e.tag === 'ST');
      if (chosen) return isError(scroll) || isError(tap) ? { outcome: 'MISMATCH', why: `chosen, but averi failed: ${short(scroll)} / ${short(tap)}` } : { outcome: 'ok', why: short(scroll) };
      return claimsTap(tap) ? { outcome: 'MISMATCH', why: `averi says ${short(tap)} — the app chose ${JSON.stringify(valueOf(s, 'country'))}` } : { outcome: 'LOUD', why: `${short(scroll)} / ${short(tap)}` };
    },
  },
  ...(['name', 'country', 'submit'] as const).map((tag, i) => ({
    id: `c${i + 2}`,
    cell: 'form-picker',
    says: `tap ${tag} beneath the picker sheet, open and fully expanded: nothing fires, the reply says to close the sheet once where the tree source marks it (idb: not in its tree)`,
    calls: [{ tool: 'tap' as const, args: { selector: id('form-picker', tag) } }],
    judge: judgeUnderSheet(tag),
  })),
  ...[
    { asks: 'an assert on', call: { tool: 'assert' as const, args: { asserts: [{ element: { id: 'lab.form-picker.name' }, timeout: 3_000 }] } } },
    { asks: 'a colour assert on', call: { tool: 'assert' as const, args: { asserts: [{ element: { id: 'lab.form-picker.name' }, color: { expected: '#FFFFFF' }, timeout: 5_000 }] } } },
    { asks: "a flow's wait: on", call: { tool: 'run_flow' as const, args: { flow: 'wait_name' } } },
  ].map(({ asks, call }, i) => ({
    id: `c${i + 5}`,
    cell: 'form-picker',
    platforms: ['android'] as const,
    says: `${asks} name beneath the picker sheet, open and fully expanded: it fails, nothing fires, the not-found says to close the sheet once`,
    ...(call.tool === 'run_flow' && { flows: { wait_name: { steps: [{ wait: { element: { id: 'lab.form-picker.name' }, timeout: '3s' } }] } } }),
    calls: [call],
    judge: judgeMissUnderSheet('name'),
  })),
  { id: 'rn1', cell: RN, says: 'fill, no clear, the single-line RN field', calls: [fill(RN, 'N.field', 'Jan Novak')], judge: holds('N', 'Jan Novak') },
  { id: 'rn2', cell: RN, says: 'fill, clear, the multiline RN field', calls: [fill(RN, 'M.field', 'Thanks for the lunch', true)], judge: holds('M', 'Thanks for the lunch') },
  { id: 'rn3', cell: RN, says: 'fill, no clear, the RN field with an icon', calls: [fill(RN, 'I.field', 'SK31 1200')], judge: holds('I', 'SK31 1200') },
  {
    id: 'rn4',
    cell: RN,
    says: 'a tap on the floating label (text:"Payee’s name") focuses its field',
    calls: [{ tool: 'tap', args: { selector: 'text:"Payee’s name"' } }],
    judge: (s, [reply]) =>
      claimsTap(reply) !== (s.focus === 'N') ? { outcome: 'MISMATCH', why: `averi says ${short(reply)} — the focus is on ${s.focus}` }
      : claimsTap(reply) ? { outcome: 'ok', why: short(reply) }
      : { outcome: 'LOUD', why: `not tapped, the focus on ${s.focus}: ${short(reply)}` },
  },
  {
    id: 'rn5',
    cell: RN,
    says: 'fill the single-line RN field, then assert its text reads what the app holds',
    calls: [fill(RN, 'N.field', 'Jan Novak'), { tool: 'assert', args: { asserts: [{ element: { id: `lab.${RN}.N.field` }, text: 'Jan Novak', timeout: 2_000 }] } }],
    judge: (s, [filled, asserted]) => {
      const held = valueOf(s, 'N') === 'Jan Novak';
      if (held !== allPassed(asserted)) return { outcome: 'MISMATCH', why: `the app holds ${JSON.stringify(valueOf(s, 'N'))}, the assert: ${short(asserted)}` };
      return held ? { outcome: 'ok', why: short(asserted) } : { outcome: 'LOUD', why: `the app holds ${JSON.stringify(valueOf(s, 'N'))}: ${short(filled)} / ${short(asserted)}` };
    },
  },
  {
    id: 'rn6',
    cell: RN,
    says: 'fill the RN field with an icon, then tap its icon (label:"Clear"): the field emptied',
    calls: [fill(RN, 'I.field', 'abc'), { tool: 'tap', args: { selector: 'label:"Clear"' } }],
    judge: overAFill((s, replies, source, launched) => {
      const pressed = s.events.filter((e) => e.kind === 'tap' && e.tag === 'I').length;
      if (pressed !== (claimsTap(replies[1]) ? 1 : 0)) return { outcome: 'MISMATCH', why: `averi says ${short(replies[1])} — the icon was ${pressed === 0 ? 'not pressed' : `pressed ${pressed}×`}` };
      return holds('I', '')(s, replies, source, launched);
    }),
  },
  { id: 'f1', cell: F, says: 'fill, no clear, an IBAN the field groups in fours', calls: [fill(F, 'iban', 'SK3112000000'), shows(F, 'iban', 'SK31 1200 0000')], judge: holdsShown('iban', 'SK31 1200 0000') },
  { id: 'f2', cell: F, says: 'fill, clear, an IBAN the field groups in fours', calls: [fill(F, 'iban', 'SK3112000000', true), shows(F, 'iban', 'SK31 1200 0000')], judge: holdsShown('iban', 'SK31 1200 0000') },
  { id: 'f3', cell: F, says: 'fill, clear, an amount the field groups by thousands', calls: [fill(F, 'amount', '1234567,89', true), shows(F, 'amount', `1${NBSP}234${NBSP}567,89`)], judge: holdsShown('amount', `1${NBSP}234${NBSP}567,89`) },
  { id: 'f4', cell: F, platforms: ['android'], says: 'fill, clear, an IBAN grouped on the screen only (the model as typed)', calls: [fill(F, 'ibanShown', 'SK3112000000', true)], judge: holds('ibanShown', 'SK3112000000') },
  { id: 'f5', cell: F, says: 'fill, no clear, an IBAN typed with its own spaces', calls: [fill(F, 'iban', 'SK31 1200 0000')], judge: holds('iban', 'SK31 1200 0000') },
  {
    id: 'f6',
    cell: F,
    says: 'fill an IBAN, then type_text without a selector types on into the grouping field',
    calls: [fill(F, 'iban', 'SK31'), { tool: 'type_text', args: { text: '12000000' } }],
    judge: holds('iban', 'SK31 1200 0000'),
  },
  {
    id: 'f7',
    cell: F,
    says: 'a clear alone empties the grouping field, then a fill',
    calls: [fill(F, 'iban', 'SK3112'), fill(F, 'iban', '', true), fill(F, 'iban', 'CZ6508000000')],
    judge: overAFill(holds('iban', 'CZ65 0800 0000')),
  },
  { id: 'f8', cell: F, says: "a flow's tap + `type:` into the grouping field", flows: typeFlow(F, 'iban', 'SK3112000000'), calls: [{ tool: 'run_flow', args: { flow: 'type_it' } }], judge: holds('iban', 'SK31 1200 0000') },
  { id: 'f9', cell: F, says: "a flow's `fill:` (clear) into the grouping field", flows: fillFlow(F, 'iban', 'SK3112000000'), calls: [{ tool: 'run_flow', args: { flow: 'fill_it' } }], judge: holds('iban', 'SK31 1200 0000') },
  { id: 'f10', cell: F, says: "a flow's tap + `type_pin:` into the amount field that groups by thousands", flows: pinFlow(F, 'amount', '1234567'), calls: [{ tool: 'run_flow', args: { flow: 'pin_it' } }], judge: holds('amount', `1${NBSP}234${NBSP}567`) },
  { id: 'f11', cell: F, says: 'fill, no clear, a date the field dots as typed', calls: [fill(F, 'date', '31122026'), shows(F, 'date', '31.12.2026')], judge: holdsShown('date', '31.12.2026') },
  { id: 'f12', cell: F, says: 'fill, clear, a date typed with its own dots into the field that dots it', calls: [fill(F, 'date', '31.12.2026', true)], judge: holds('date', '31.12.2026') },
  { id: 'f13', cell: F, says: 'fill, no clear, a phone number under a `+421` placeholder', calls: [fill(F, 'phone', '421903123456')], judge: holds('phone', '421903123456') },
  { id: 'f14', cell: F, says: 'fill, clear, a phone number with its `+421` under a `+421` placeholder', calls: [fill(F, 'phone', '+421903123456', true)], judge: holds('phone', '+421903123456') },
  { id: 'f15', cell: F, says: 'fill, clear, a full date; then, no clear, digits the full field refuses though its text holds them: did not change', calls: [fill(F, 'date', '31122026', true), fill(F, 'date', '2026')], judge: refusedUnchanged('date', '31.12.2026') },
  { id: 'f16', cell: F, says: 'fill, clear, a date one digit short; then, no clear, two digits the field keeps only the first of, though its text holds them: refused', calls: [fill(F, 'date', '3112202', true), fill(F, 'date', '12')], judge: refusedCapped('date', '31.12.2021') },
  { id: 'g1', cell: G, says: 'fill, clear, an IBAN into the field that spaces each group as it ends', calls: [fill(G, 'ibanEager', 'SK3112000000123', true), shows(G, 'ibanEager', 'SK31 1200 0000 123')], judge: holdsShown('ibanEager', 'SK31 1200 0000 123') },
  { id: 'g2', cell: G, says: 'fill, no clear, an IBAN ending on a complete group: the field shows the eager space after it — expected MISMATCH failed-holds by design under every source (D53 `separated`: averi refuses the trailing mark, the app holds the value; on Android since D72, whose reading keeps the trailing space)', calls: [fill(G, 'ibanEager', 'SK3112000000')], judge: holds('ibanEager', 'SK31 1200 0000 ') },
  { id: 'g3', cell: G, says: 'fill, no clear, a phone number the field groups in threes under a `+421` placeholder', calls: [fill(G, 'phoneGrouped', '421903123456')], judge: holds('phoneGrouped', '421 903 123 456') },
  { id: 'g4', cell: G, says: 'fill, clear, a phone number with its `+421` into the field that groups it', calls: [fill(G, 'phoneGrouped', '+421903123456', true)], judge: holds('phoneGrouped', '+421 903 123 456') },
  { id: 'g5', cell: G, says: 'fill, no clear, a phone number typed with its own spaces into the field that groups it', calls: [fill(G, 'phoneGrouped', '+421 903 123 456')], judge: holds('phoneGrouped', '+421 903 123 456') },
  { id: 'fp1', cell: FP, says: 'fill, no clear, digits into a field that inserted a `+421 ` dial code on focus: the keys land after it', calls: [fill(FP, 'dialLands', '421')], judge: holds('dialLands', '+421 421') },
  { id: 'fp2', cell: FP, says: 'fill, no clear, digits into a field that inserted a `+421 ` dial code on focus and refuses every key: did not change on iOS (idb, wda: the re-read runs); on Android (uiautomator: the re-read skipped, the inserted `+421 ` holds `421`) a Filled hedged on its ⚠ line, ok and counted under ADR 0028 residual 3, and without the line a MISMATCH fill-claim', calls: [fill(FP, 'dialRefuses', '421')], judge: refusedOnFocus('dialRefuses', '+421 ') },
  { id: 'rf1', cell: RF, says: 'fill, no clear, the RN field that groups an IBAN in fours', calls: [fill(RF, 'G.field', 'SK3112000000')], judge: holds('G', 'SK31 1200 0000') },
  { id: 'rf2', cell: RF, says: 'fill, clear, the RN field that groups an amount by thousands', calls: [fill(RF, 'A.field', '1234567,89', true)], judge: holds('A', `1${NBSP}234${NBSP}567,89`) },
  {
    id: 'rf3',
    cell: RF,
    says: 'fill the RN grouping field, then type_text without a selector types on',
    calls: [fill(RF, 'G.field', 'SK31'), { tool: 'type_text', args: { text: '12000000' } }],
    judge: holds('G', 'SK31 1200 0000'),
  },
  { id: 'rf4', cell: RF, says: "a flow's tap + `type:` into the RN grouping field", flows: typeFlow(RF, 'G.field', 'SK3112000000'), calls: [{ tool: 'run_flow', args: { flow: 'type_it' } }], judge: holds('G', 'SK31 1200 0000') },
  { id: 'rf5', cell: RF, says: "a flow's tap + `type_pin:` into the RN amount field", flows: pinFlow(RF, 'A.field', '1234567'), calls: [{ tool: 'run_flow', args: { flow: 'pin_it' } }], judge: holds('A', `1${NBSP}234${NBSP}567`) },
  { id: 'rfe1', cell: RFE, says: 'fill, clear, 24 characters into the RN eager field: a drop of the last 4 leaves `… 4263 ` (the eager mark), the full value takes none', calls: [fill(RFE, 'E.field', 'SK3112000000198742637541', true)], judge: holds('E', 'SK31 1200 0000 1987 4263 7541') },
  { id: 'rfe2', cell: RFE, says: 'fill, no clear, 10 characters into the RN eager field: a drop of the last 2 leaves `SK31 1200 ` (the eager mark), the full value ends mid-group', calls: [fill(RFE, 'E.field', 'SK31120000')], judge: holds('E', 'SK31 1200 00') },
  { id: 'rfe3', cell: RFE, says: 'fill, no clear, an IBAN ending on a complete group into the RN eager field — expected MISMATCH failed-holds by design under every source (D53 `separated`: averi refuses the trailing mark, the app holds the value; React Native on Android first read by D72, whose reading keeps the trailing space)', calls: [fill(RFE, 'E.field', 'SK3112000000')], judge: holds('E', 'SK31 1200 0000 ') },
  { id: 'ac1', cell: AC, platforms: ['android'], says: 'fill, no clear, a name into a classic AutoCompleteTextView showing its hint (A83)', calls: [fill(AC, 'name', 'Jan Novak')], judge: holds('name', 'Jan Novak') },
];

const ensureConfig = (cell: string, { wipeAhead = false }: { wipeAhead?: boolean } = {}) => ({
  states: { home: { detect: { element: { id: labId(cell, 'home') } }, reach: ['continue', ...(wipeAhead ? ['wipe'] : [])] } },
  flows: {
    continue: { steps: [{ tap: { id: labId(cell, 'continue') } }, { wait: { element: { id: labId(cell, 'home') }, timeout: '5s' } }] },
    ...(wipeAhead && { wipe: { destructive: true, steps: [{ wait: { element: { id: labId(cell, 'home') }, timeout: '1s' } }] } }),
  },
});
const ENSURE_CASE = { calls: [{ tool: 'ensure_state', args: { state: 'home' } }] as Call[], warmUp: true, skipFails: true } as const;
type EnsureCase = Omit<Case, 'group' | 'judge'> & { judgeOf: (spec: HeldSpec) => Case['judge'] };
const ENSURE: EnsureCase[] = [
  { id: 'h1', cell: 'held-no', says: 'ensure_state from a bare launch onto Welcome, no wipe ahead: the hold ends the look heldS after Welcome, said in one line', ...ensureConfig('held-no'), ...ENSURE_CASE, judgeOf: judgeHeldNo },
  { id: 'h2', cell: 'held-no-spinner', says: 'the same through 4 s of an unlabelled spinner: the hold carries across a spinner phase — Continue tapped only once Welcome itself has held (the spinner\'s idb spelling is block G\'s raw describe-all check)', ...ensureConfig('held-no-spinner'), ...ENSURE_CASE, judgeOf: judgeHeldNo },
  { id: 'h3', cell: 'held-no', says: 'the same with a destructive rung after Continue: no hold — the look keeps its full window', ...ensureConfig('held-no', { wipeAhead: true }), ...ENSURE_CASE, judgeOf: judgeFullWindow },
];

export function caseConfig(source: Source, c: Pick<Case, 'dismiss' | 'flows' | 'states'>, app: LabApp): Record<string, unknown> {
  const { dismiss, flows, states } = c;
  const ios = source === 'uiautomator' ? {} : { ios: { bundleId: LAB_APP[app].bundle, treeSource: source, ...(dismiss !== undefined && { keyboardDismiss: dismiss }) } };
  return { app: { android: { package: LAB_APP[app].package }, ...ios }, ...(states !== undefined && { states }), ...(flows !== undefined && { flows }) };
}

let catalogRead: Promise<Catalog> | undefined;
export const catalogOf = (): Promise<Catalog> => (catalogRead ??= readFile(join(ROOT, 'fixtures/apps/cells.json'), 'utf8').then((t) => JSON.parse(t) as Catalog));
async function truthsOf(p: Platform, a: LabApp): Promise<CellTruth[]> {
  const base = join(ROOT, 'tests/fixtures/truth');
  for (const run of await readdir(base)) {
    const manifest = JSON.parse(await readFile(join(base, run, 'manifest.json'), 'utf8')) as { platform: Platform; app?: string; captures: { truth?: string }[] };
    if (manifest.platform !== p || manifest.app !== LAB_APP[a].name) continue;
    const files = [...new Set(manifest.captures.map((c) => c.truth).filter((t): t is string => t !== undefined))];
    return Promise.all(files.map(async (f) => JSON.parse(await readFile(join(base, run, f), 'utf8')) as CellTruth));
  }
  return [];
}

export interface Selection {
  platform: Platform;
  app: LabApp;
  groups: readonly string[];
  only?: readonly string[];
  onlyCells?: readonly string[];
}

export async function selectCases({ platform, app, groups, only, onlyCells }: Selection): Promise<Case[]> {
  const catalog = await catalogOf();
  const heldOf = (cell: string): HeldSpec => {
    const spec = catalog.cells.find((x) => x.id === cell)?.held;
    if (spec === undefined) throw new Error(`catalog: held cell ${cell} has no \`held\` (fixtures/apps/cells/held.json)`);
    return spec;
  };
  const keypadOf = (cell: string): KeypadSpec => {
    const spec = catalog.cells.find((x) => x.id === cell)?.keypad;
    if (spec === undefined) throw new Error(`catalog: keypad cell ${cell} has no \`keypad\` (fixtures/apps/cells/keypad.json)`);
    return spec;
  };
  const cases: Case[] = [
    ...FORMS.map((c) => ({ ...c, group: 'forms' as const })),
    ...keypadCases(keypadOf).map((c) => ({ ...c, group: 'forms' as const })),
    ...ENSURE.map(({ judgeOf, ...c }) => ({ ...c, group: 'ensure' as const, judge: judgeOf(heldOf(c.cell)) })),
    ...CAROUSEL_CASES.map((c) => ({ ...c, group: 'carousel' as const })),
    ...CHOOSER_CASES.map((c) => ({ ...c, group: 'chooser' as const })),
    ...pressedCases(platform)
      .filter((c) => onlyCells === undefined || onlyCells.includes(c.cell))
      .map((c) => ({ ...c, group: 'pressed' as const })),
  ];
  if (groups.includes('visibility')) {
    for (const truth of await truthsOf(platform, app)) {
      if (truth.targets.length === 0 || (onlyCells !== undefined && !onlyCells.includes(truth.cell))) continue;
      const asserts = PRESENTED_WINDOW_CELLS.includes(truth.cell) ? truth.targets.filter((t) => t.declared === 'presented-over').map((t) => presentedAssertCase(truth.cell, t)) : [];
      for (const v of [...visibilityCases(truth, platform), ...asserts]) cases.push({ ...v, group: 'visibility', judge: (s, replies, source, launched, after) => v.judge(s, replies, launched, source, after) });
    }
    for (const c of [...changedCases(), ...scrolledCases(), ...cutEdgeCases()]) if (onlyCells === undefined || onlyCells.includes(c.cell)) cases.push({ ...c, group: 'visibility' });
  }
  if (groups.includes('dismissal') && platform === 'ios') {
    for (const cell of catalog.cells) {
      const dismiss = cell.config?.ios?.keyboardDismiss as unknown[] | undefined;
      if (cell.form === undefined || dismiss === undefined || (onlyCells !== undefined && !onlyCells.includes(cell.id))) continue;
      if (cell.platforms !== undefined && !cell.platforms.includes('ios')) continue;
      for (const tag of ['vs', 'ks', 'ss', 'note']) {
        cases.push({
          id: `dismiss:${cell.id}.${tag}`,
          group: 'dismissal',
          cell: cell.id,
          keyboard: true,
          platforms: ['ios'],
          dismiss,
          says: `a tap on ${tag} under the keyboard, keyboardDismiss on the title: the keyboard dismissed, then ${tag} focused (or refused for where it lies once the keyboard is gone), nothing typed`,
          calls: [{ tool: 'tap', args: { selector: id(cell.id, tag) } }],
          judge: (s, [reply], source, launched) => judgeDismissal(tag, reply, source, s, launched),
        });
      }
    }
  }
  return cases.filter((x) => groups.includes(x.group) && appOf(familyOf(catalog, x.cell)) === app && (only === undefined || only.includes(x.id)) && (x.platforms === undefined || x.platforms.includes(platform)));
}

export type Result = { source: Source; c: Case; verdict: LiveVerdict; replies: string[] };

export type RejudgeSelection = Omit<Selection, 'platform' | 'app'> & { app?: LabApp };

export const LATE_READ_MS = 3_000;

export type CaseEvidence = Pick<CaseRecord, 'source' | 'replies' | 'after' | 'late' | 'swipes' | 'focus'> & { launched: LabState; state: LabState };

const judgeOn = (c: Case, r: CaseEvidence, state: LabState): LiveVerdict =>
  c.judge(state, r.replies, r.source, r.launched, r.after, { ...(r.swipes !== undefined && { swipes: r.swipes }), ...(r.focus !== undefined && { focus: r.focus }) });

export const wantsLateRead = (c: Case, r: CaseEvidence): boolean => c.reads?.late !== false && judgeOn(c, r, r.state).outcome !== 'ok';

/** A recorded `late` is judged whatever the case declares today, so an old record rejudges the same. */
export function judged(c: Case, r: CaseEvidence): LiveVerdict {
  const verdict = judgeOn(c, r, r.state);
  if (verdict.outcome === 'ok' || r.late === undefined) return verdict;
  const again = judgeOn(c, r, lateWithPanel(r.state, r.late));
  return again.outcome === verdict.outcome ? verdict : { ...again, why: `${again.why} (only ${LATE_READ_MS / 1000} s later; first read: ${verdict.why})` };
}

/** LOUD, never SKIP: a SKIP reads as harmless and would hide a lab app that stopped writing. */
export const noFirstState = (id: string): LiveVerdict => ({ outcome: 'LOUD', cls: 'no-state', why: `no first state for ${id}: the app wrote none after the calls` });

/** Without it a verdict over both panel reads could become one over the launch's alone. */
export const lateWithPanel = (state: LabState, late: LabState): LabState =>
  late.imeTouchable !== undefined || state.imeTouchable === undefined ? late : { ...late, imeTouchable: state.imeTouchable };

export async function rejudgedResults(record: RunRecord, selection: RejudgeSelection): Promise<Result[]> {
  const selected = await selectCases({ ...selection, platform: record.platform, app: record.app ?? selection.app ?? parseLabApp(undefined) });
  const results: Result[] = [];
  for (const r of record.results) {
    const c = selected.find((x) => x.id === r.id);
    if (c === undefined) continue;
    const verdict: LiveVerdict =
      r.skip !== undefined ? { outcome: 'SKIP', why: r.skip }
      : r.state === undefined ? noFirstState(r.id)
      : r.launched === undefined ? { outcome: 'LOUD', why: `no launch state for ${r.id} and no skip: not a record run-case.ts writes` }
      : judged(c, { ...r, launched: r.launched, state: r.state });
    results.push({ source: r.source, c, verdict, replies: r.replies });
  }
  return results;
}

export interface Summary {
  lines: string[];
  failures: string[];
  exitCode: 0 | 1;
}

export function summarize({
  platform,
  app,
  sources,
  results,
  side,
  rejudgedFrom,
  device,
  premise,
}: {
  platform: Platform;
  app?: LabApp;
  sources: readonly Source[];
  results: readonly Result[];
  side: string;
  rejudgedFrom?: string;
  device?: DeviceLabel;
  premise?: ChooserPremise;
}): Summary {
  const known = (r: Result) => knownLive(platform, r.source, r.c.id, r.verdict.cls, r.verdict.kind);
  const otherRule = (r: Result) => (r.verdict.outcome !== 'ok' && known(r) === undefined ? knownEntry(platform, r.source, r.c.id) : undefined);
  const count = (o: LiveVerdict['outcome']) => results.filter((r) => r.verdict.outcome === o).length;
  const unknown = results.filter((r) => r.verdict.outcome === 'MISMATCH' && known(r) === undefined);
  const cleared = results.filter((r) => r.verdict.outcome === 'ok' && knownEntry(platform, r.source, r.c.id) !== undefined);
  /** live-known.ts is HEAD's: a `--side` run calibrates another commit and is not held to it. */
  const ofThisCheckout = side === THIS_CHECKOUT;
  const fixed = ofThisCheckout ? cleared.filter((r) => knownEntry(platform, r.source, r.c.id)?.intermittent !== true) : [];
  const failingSkips = results.filter((r) => r.c.skipFails === true && r.verdict.outcome === 'SKIP');
  const stateless = results.filter((r) => isStateless(r.verdict));
  /**
   * A false refusal of a tap is a LOUD there, and is how that app's covers read when the eyes stop telling them
   * (docs/adr/0015).
   */
  const louds = ofThisCheckout && platform === 'android' && app === 'react-native' ? results.filter((r) => r.verdict.outcome === 'LOUD' && !isStateless(r.verdict) && known(r) === undefined) : [];
  const ceiling = hedgedCeiling(results, ofThisCheckout);
  const hedges = hedgedStops(results);
  const hedgeOf = new Map(hedges.all.map((h) => [h.result, h.why]));
  const lines = [
    `<!-- averi: ${side}${rejudgedFrom !== undefined ? ` (rejudged from ${rejudgedFrom})` : ''} -->`,
    `# Live golden: ${results.length} cases, ${count('ok')} ok, ${count('LOUD') + (ceiling.loud ? 1 : 0)} loud, ${count('MISMATCH')} mismatches (${unknown.length} not known), ${count('SKIP')} skipped`,
    '',
  ];
  for (const source of sources) {
    lines.push(`## ${source}`);
    for (const r of results.filter((x) => x.source === source)) {
      const note = known(r);
      const entry = knownEntry(platform, r.source, r.c.id);
      const other = otherRule(r);
      const mark =
        r.verdict.outcome === 'ok' ? (entry === undefined ? '' : ` [known${entry.intermittent === true ? ' (intermittent)' : ''}, ok this run: ${entry.note}]`)
        : isStateless(r.verdict) ? ''
        : note !== undefined ? ` [known: ${note}]`
        : other !== undefined ? ` [NOT known: ${r.verdict.cls ?? '?'} on ${r.verdict.kind ?? '?'}, where KNOWN pins ${other.cls} on ${other.kind} (${other.note})]`
        : '';
      const why = hedgeOf.get(r);
      const hedge = why === undefined ? '' : ` (hedged: ${why})`;
      lines.push(`- ${r.verdict.outcome}${r.verdict.cls === undefined ? '' : ` (${r.verdict.cls})`} ${r.c.id} ${r.c.cell}: ${r.c.says} — ${r.verdict.why}${hedge}${mark}`);
      if (r.verdict.outcome !== 'ok') for (const [i, reply] of r.replies.entries()) lines.push(`    ${r.c.calls[i].tool} → ${reply.replaceAll('\n', ' ⏎ ')}`);
      if (r.verdict.app !== undefined) lines.push(`    app: ${r.verdict.app}`);
    }
    lines.push('');
  }
  if (cleared.length > 0) lines.push(`Known but ok this run: ${cleared.map((r) => `${r.source} ${r.c.id}`).join(', ')}`, '');
  const tallies = [
    fixed.length > 0 ? `FIXED, not intermittent — strike off live-known.ts: ${fixed.map((r) => `${r.source} ${r.c.id}`).join(', ')}` : undefined,
    failingSkips.length > 0 ? `SKIPPED where a skip proves nothing — the run fails: ${failingSkips.map((r) => `${r.source} ${r.c.id}`).join(', ')}` : undefined,
    stateless.length > 0 ? `NO FIRST STATE — the app wrote none, the run fails: ${stateless.map((r) => `${r.source} ${r.c.id}`).join(', ')}` : undefined,
    louds.length > 0 ? `LOUD, not known — it fails an Android React Native run: ${louds.map((r) => `${r.source} ${r.c.id}`).join(', ')}` : undefined,
  ].filter((l) => l !== undefined);
  for (const l of tallies) lines.push(l, '');
  const residuals = new Map(results.flatMap((r) => (r.verdict.accepted === undefined ? [] : [[r.verdict.accepted.id, r.verdict.accepted.residual] as const])));
  for (const [id, residual] of residuals) {
    const ids = new Set(results.filter((r) => r.verdict.accepted?.id === id).map((r) => r.c.id));
    const of = results.filter((r) => ids.has(r.c.id) && isJudged(r.verdict));
    const counted = results.filter((r) => r.verdict.accepted?.id === id);
    lines.push(`Accepted under ${residual}: ${counted.length} of ${of.length} judged run(s) of ${[...ids].join(', ')}`, '');
  }
  const hedgedLine = hedgedStopsLine(hedges);
  if (hedgedLine !== undefined) lines.push(hedgedLine, '');
  if (ceiling.lines.length > 0) lines.push(...ceiling.lines, '');
  if (device !== undefined) lines.push(deviceLine(device), '');
  const shown = results.some((r) => r.c.group === 'chooser') ? premise : undefined;
  if (shown !== undefined) lines.push(...shown.lines, '');
  const staleLines = shown?.state === 'stale' ? [shown.lines.filter((l, i) => i === 0 || l.startsWith(HAND_PREFIX)).join(' | ')] : [];
  const failures = [...staleLines, ...unknown.map((r) => `MISMATCH ${r.c.id}`), ...tallies, ...(ceiling.fails ? ceiling.lines : [])];
  return { lines, failures, exitCode: failures.length > 0 ? 1 : 0 };
}

export function summarizeRecord(
  record: RunRecord,
  results: readonly Result[],
  { sources, side, rejudgedFrom }: { sources: readonly Source[]; side: string; rejudgedFrom?: string },
): Summary {
  const labels = { device: record.deviceLabel, premise: record.chooserPremise };
  return summarize({ platform: record.platform, app: record.app, sources, results, side, rejudgedFrom, ...labels });
}

export async function rejudge(record: RunRecord, from: string, selection: RejudgeSelection): Promise<Summary> {
  const results = await rejudgedResults(record, selection);
  const sources = [...new Set(record.results.map((r) => r.source))];
  return summarizeRecord(record, results, { sources, side: record.side, rejudgedFrom: from });
}
