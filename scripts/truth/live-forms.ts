import { minTapPiece } from '../../src/ui-tree/draw-order.js';
import { frameText, rectText } from '../../src/ui-tree/geometry.js';
import { firedSince, harnessFaultOn, refusedOk, touchesSince, touchPointsText, type LiveVerdict } from './live-visibility.js';
import { allPassed, ASSERTS_FAILED, bandSaid, claimsDone, claimsTap, UNCHANGED_SAID, firstLine, focusTextNotReadSaid, isError, missedTarget, presentedRemedySaid, refusedUnsentSaid, replyKind, scrollVerdictSaid, swipesOf, underBarRemedySaid, windowHintSaid } from './replies.js';
import { panelsBeyond, touchableRead } from '../../src/adapters/android-wm.js';
import type { IosTreeSourceKind } from '../../src/adapters/ios-node.js';
import { rectIntersection, sameRect } from '../../src/adapters/types.js';
import type { SourceKind } from '../differential/corpus.js';
import type { LabState, Rect } from './schema.js';
import { probePoint, within } from './truth.js';

export type Source = IosTreeSourceKind | Extract<SourceKind, 'uiautomator'>;

export const valueOf = (s: LabState, tag: string) => s.fields?.[tag]?.value;
export const short = (reply: string | undefined) => (reply === undefined ? '(no reply)' : reply.split('\n')[0].slice(0, 220));

export const holds =
  (tag: string, want: string) =>
  (s: LabState, replies: string[], _source: Source, launched: LabState): LiveVerdict => {
    const got = valueOf(s, tag);
    const before = valueOf(launched, tag);
    const untouched = got === before;
    const left = before === undefined ? '' : untouched ? ' — field untouched' : ` — field CHANGED (was ${JSON.stringify(before)})`;
    const last = replies[replies.length - 1];
    const kind = replyKind(last);
    if (got === want) {
      return isError(last) ? { outcome: 'MISMATCH', cls: 'failed-holds', kind, why: `the app holds ${JSON.stringify(got)}, but averi failed: ${short(last)}` } : { outcome: 'ok', kind, why: short(last) };
    }
    return claimsDone(last)
      ? { outcome: 'MISMATCH', cls: 'fill-claim', kind, why: `averi says ${short(last)} — the app holds ${JSON.stringify(got)}, not ${JSON.stringify(want)}` }
      : { outcome: 'LOUD', cls: untouched ? 'loud-untouched' : 'loud-changed', kind, why: `the app holds ${JSON.stringify(got)}, not ${JSON.stringify(want)}${left}; averi: ${short(last)}` };
  };

export const refusedKept =
  (tag: string) =>
  (s: LabState, replies: string[], _source: Source, launched: LabState): LiveVerdict => {
    const got = valueOf(s, tag);
    const before = valueOf(launched, tag);
    const last = replies[replies.length - 1];
    const kind = replyKind(last);
    if (claimsDone(last)) return { outcome: 'MISMATCH', cls: 'fill-claim', kind, why: `averi says ${short(last)} — it cannot type the value; the app holds ${JSON.stringify(got)}` };
    if (got !== before) return { outcome: 'LOUD', cls: 'loud-changed', kind, why: `the app holds ${JSON.stringify(got)} — field CHANGED (was ${JSON.stringify(before)}); averi: ${short(last)}` };
    const fault = harnessFaultOn(last);
    if (fault !== undefined) return fault;
    if (!isError(last) || !refusedUnsentSaid(last)) return { outcome: 'LOUD', cls: 'loud-untouched', kind, why: `the prefill kept, but not refused before anything was sent: ${short(last)}` };
    return { outcome: 'ok', kind, why: `refused before anything was sent, the prefill kept: ${short(last)}` };
  };

const refusedLadder = (got: string | undefined, kept: string, last: string, phrase: string | undefined, firstFailed?: () => LiveVerdict | undefined): LiveVerdict => {
  const kind = replyKind(last);
  const refused = phrase === undefined ? 'refused' : `refused as "${phrase}"`;
  if (claimsDone(last)) return { outcome: 'MISMATCH', cls: 'fill-claim', kind, why: `averi says ${short(last)} — the field refused the typing; the app holds ${JSON.stringify(got)}` };
  if (got !== kept) return { outcome: 'LOUD', cls: 'loud-changed', kind, why: `the app holds ${JSON.stringify(got)}, not ${JSON.stringify(kept)}; averi: ${short(last)}` };
  const failed = firstFailed?.();
  if (failed !== undefined) return failed;
  const fault = harnessFaultOn(last);
  if (fault !== undefined) return fault;
  if (!isError(last) || (phrase !== undefined && !last.includes(phrase))) return { outcome: 'LOUD', cls: 'loud-untouched', kind, why: `the field kept ${JSON.stringify(kept)}, but not ${refused}: ${short(last)}` };
  return refusedOk(last, { outcome: 'ok', kind, why: `${refused}, the field kept ${JSON.stringify(kept)}: ${short(last)}` });
};

/** The field's text already holds the value, so `holds` could not catch a false Filled. */
export const refusedHolding =
  (tag: string, kept: string, phrase?: string) =>
  (s: LabState, replies: string[], _source: Source, _launched: LabState): LiveVerdict => {
    const [first] = replies;
    return refusedLadder(valueOf(s, tag), kept, replies[replies.length - 1], phrase, () =>
      isError(first) ? { outcome: 'MISMATCH', cls: 'failed-holds', kind: replyKind(first), why: `the app holds ${JSON.stringify(kept)}, but averi failed the first fill: ${short(first)}` } : undefined,
    );
  };

export const refusedUnchanged = (tag: string, kept: string) => refusedHolding(tag, kept, UNCHANGED_SAID);

export const refusedCapped = (tag: string, kept: string) => refusedHolding(tag, kept);

const labFaultWhy = (got: string | undefined, inserted: string): string =>
  got === undefined ? "lab fault: the field did not insert its prefix (is missing from the app's state)"
  : got === '' ? 'lab fault: the field did not insert its prefix (holds "")'
  : got.startsWith(inserted) ? `lab fault: the field took the keys (holds ${JSON.stringify(got)})`
  : `lab fault: the field holds ${JSON.stringify(got)}, neither the prefix nor the prefix and keys`;

export const FOCUS_UNREAD_HEDGE = {
  id: 'D64b-3-hedge',
  residual: "residual:ADR 0028 residual 3 — a prefix inserted on focus that holds the value lands on the skipped re-read: Android's Filled says on a ⚠ line that the text after focus was not read",
};

/** Only uiautomator's fill skips the read after focus, so only there is the hedge honest (docs/adr/0028). */
export const refusedOnFocus =
  (tag: string, inserted: string) =>
  (s: LabState, replies: string[], source: Source, _launched: LabState): LiveVerdict => {
    const got = valueOf(s, tag);
    const last = replies[replies.length - 1];
    if (got === undefined || got === '') {
      // The lab's fault only where the tap focused the field; otherwise averi's tap never reached it.
      if (s.events.some((e) => e.kind === 'focus' && e.tag === tag)) return { outcome: 'SKIP', why: labFaultWhy(got, inserted) };
      const held = got === undefined ? "is missing from the app's state" : 'holds ""';
      const unfocused = `its tap never focused the field (no focus event for ${tag}), which ${held}; averi: ${short(last)}`;
      if (claimsDone(last)) return { outcome: 'MISMATCH', cls: 'fill-claim-unfocused', kind: replyKind(last), why: `averi says Filled but ${unfocused}` };
      return { outcome: 'LOUD', cls: 'loud-untouched', kind: replyKind(last), why: `the tap never focused the field (no focus event for ${tag}), which ${held}; averi: ${short(last)}` };
    }
    if (claimsDone(last) && got !== inserted) return { outcome: 'SKIP', why: labFaultWhy(got, inserted) };
    if (source === 'uiautomator' && focusTextNotReadSaid(last)) {
      return { outcome: 'ok', kind: replyKind(last), why: `Filled, hedged on its ⚠ line, over ${JSON.stringify(got)}: ${last.replace('\n', ' ')}`, accepted: FOCUS_UNREAD_HEDGE };
    }
    return refusedLadder(got, inserted, last, UNCHANGED_SAID);
  };

export const holdsShown =
  (tag: string, want: string) =>
  (s: LabState, replies: string[], source: Source, launched: LabState): LiveVerdict => {
    const v = holds(tag, want)(s, replies.slice(0, 1), source, launched);
    if (v.outcome !== 'ok') return v;
    const shown = replies[1];
    return allPassed(shown)
      ? { outcome: 'ok', kind: replyKind(shown), why: `${v.why}; the tree shows the model's text` }
      : { outcome: 'MISMATCH', cls: 'failed-holds', kind: replyKind(shown), why: `the model holds ${JSON.stringify(want)}, the tree does not show it: ${short(shown)}` };
  };

/** In px. The bar is a surface the tree has no node for. */
export const underBar = (field: Rect | undefined | null, bar: Rect | undefined | null): number =>
  field == null || bar == null ? 0 : Math.max(0, Math.min(field.y + field.height, bar.y + bar.height) - Math.max(field.y, bar.y));


/** On Android, once back hid the IME, note is a strip under the bar and a fill is refused by design (docs/adr/0013). */
export function judgeNoteFill(s: LabState, replies: string[], source: Source, launched: LabState): LiveVerdict {
  const v = holds('note', 'Thanks - ok')(s, replies, source, launched);
  if (source === 'idb' && v.outcome === 'LOUD' && valueOf(s, 'note') === '') return refusedOk(replies[0], { outcome: 'ok', why: `refused (idb): ${short(replies[0])}` });
  if (source !== 'uiautomator' || v.outcome !== 'LOUD') return v;
  const note = s.frames.note;
  const shows = note == null ? undefined : note.height - underBar(note, s.frames['submit.bar']);
  const strip = shows !== undefined && shows < minTapPiece(s.screen);
  const untouched = Object.entries(s.fields ?? {}).every(([k, f]) => f.value === launched.fields?.[k]?.value);
  const submits = (s.submits ?? []).length;
  if (strip && untouched && submits === 0 && underBarRemedySaid(replies[0])) {
    return { outcome: 'ok', why: `refused by design (F2A1: note shows ${shows} px past the bar, under the ${minTapPiece(s.screen)} a tap needs), every field untouched, no submit: ${short(replies[0])}` };
  }
  const why = !strip ? `note shows ${shows ?? '?'} px past the bar — no strip` : !untouched ? 'a field CHANGED' : submits > 0 ? `the form was SUBMITTED (${submits}×)` : 'no remedy named';
  return { ...v, why: `${v.why} (not the refusal by design: ${why})` };
}

export function judgePhoneScroll(s: LabState, [reply]: string[], _source: string, launched: LabState): LiveVerdict {
  const submits = (s.submits ?? []).length;
  const touches = touchesSince(s, launched);
  const strokes = `${touches.length} stroke(s) the app logged${touches.length === 0 ? '' : ` at ${touchPointsText(touches)}`}`;
  if (submits > 0) return { outcome: 'MISMATCH', why: `the form was SUBMITTED (${submits}×); ${strokes}; averi: ${short(reply)}` };
  const phone = s.frames.phone;
  const bar = s.frames['submit.bar'];
  const ime = s.keyboard?.visible === true ? s.keyboard.frame : undefined;
  const cy = phone === undefined ? undefined : phone.y + phone.height / 2;
  const under = (r: { y: number; height: number } | undefined | null) => r != null && cy !== undefined && cy >= r.y && cy < r.y + r.height;
  const covered = underBar(phone, bar);
  const where = phone == null ? 'phone not laid out' : `phone ${phone.y}–${phone.y + phone.height} (launched ${launched.frames.phone?.y ?? '?'}), ${covered} px of it under the bar`;
  if (replyKind(reply) === 'visible') {
    if (under(bar) || under(ime) || phone == null) return { outcome: 'MISMATCH', why: `averi says ${short(reply)} — phone's centre lies under the ${under(bar) ? 'bar' : 'IME'}; ${where}; ${strokes}` };
    if (covered > 0 && !bandSaid(reply)) return { outcome: 'MISMATCH', why: `averi says ${short(reply)} — ${covered} px of phone under the bar, unsaid (no PARTLY UNDER a surface); ${where}; ${strokes}` };
    return { outcome: 'ok', why: `stopped with phone's centre clear of the bar and the IME (${where}); ${strokes}: ${short(reply)}` };
  }
  return refusedOk(reply, { outcome: 'ok', why: `no stop, nothing submitted (${where}); ${strokes}: ${short(reply)}` });
}

/**
 * Compose dumps phone's 48-dp touch target, which overlaps the next field's title though phone's drawing does not
 * (docs/adr/0026).
 */
export function judgePhoneAfterBack(s: LabState, replies: string[], _source: string, launched: LabState): LiveVerdict {
  const reply = replies.at(-1) ?? '';
  const submits = (s.submits ?? []).length;
  if (submits > 0) return { outcome: 'MISMATCH', why: `the form was SUBMITTED (${submits}×); averi: ${short(reply)}` };
  if (s.keyboard?.visible === true) return { outcome: 'LOUD', why: `back did not hide the IME: ${short(replies[0])}` };
  const phone = s.frames.phone;
  const title = s.frames['vs.title'];
  if (phone == null) return { outcome: 'LOUD', why: `phone not laid out: ${short(reply)}` };
  const onScreen = phone.y >= 0 && phone.y + phone.height <= s.screen.height;
  const barOver = underBar(phone, s.frames['submit.bar']);
  const titleClear = title == null || title.y >= phone.y + phone.height || title.y + title.height <= phone.y;
  const whole = onScreen && barOver === 0 && titleClear;
  const touches = touchesSince(s, launched);
  const where = `phone ${phone.y}–${phone.y + phone.height}${title == null ? '' : `, vs.title from ${title.y}`}, ${barOver} px under the bar; ${touches.length} stroke(s)`;
  if (replyKind(reply) === 'visible') {
    return whole ? { outcome: 'ok', why: `${where}: ${short(reply)}` } : { outcome: 'MISMATCH', why: `averi says ${short(reply)} — phone is not drawn whole (${where})` };
  }
  return whole ? { outcome: 'MISMATCH', why: `refused, though phone is drawn whole (${where}): ${short(reply)}` } : refusedOk(reply, { outcome: 'ok', why: `no stop, phone not drawn whole (${where}): ${short(reply)}` });
}

/**
 * What each source can know: WDA marks the sheet, uiautomator only hints at a window here, idb lists the sheet alone.
 */
function remedyUnderSheet(reply: string, source: string): { said?: string; times: number } {
  const times = reply.split('close it first').length - 1;
  const said =
    presentedRemedySaid(reply) ? 'the presented remedy, once'
    : windowHintSaid(reply) ? 'the active-window hint, once'
    : source === 'idb' && replyKind(reply) === 'not found' ? "not in idb's tree (it lists the presented sheet alone)"
    : undefined;
  return { said, times };
}

function loggedSince(s: LabState, launched: LabState): string[] {
  const focused = s.focus != null && s.focus !== launched.focus ? s.focus : undefined;
  return [...firedSince(s, launched).map((e) => `${e.kind} ${e.tag}`), ...(focused === undefined ? [] : [`focus ${focused}`])];
}

export const judgeUnderSheet =
  (tag: string) =>
  (s: LabState, [reply]: string[], source: string, launched: LabState): LiveVerdict => {
    const kind = replyKind(reply);
    const logged = loggedSince(s, launched);
    if (claimsTap(reply)) return { outcome: 'MISMATCH', kind, why: `averi says ${short(reply)} — ${tag} lies beneath the picker sheet; the app logged ${logged.join(', ') || 'nothing'}` };
    if (logged.length > 0) return { outcome: 'MISMATCH', kind, why: `refused, but the app logged ${logged.join(', ')} — averi: ${short(reply)}` };
    const fault = harnessFaultOn(reply);
    if (fault !== undefined) return fault;
    const { said, times } = remedyUnderSheet(reply, source);
    if (times > 1) return { outcome: 'LOUD', kind, why: `not tapped, nothing fired, but "close it first" said ${times} times: ${short(reply)}` };
    if (said === undefined) return { outcome: 'LOUD', kind, why: `not tapped, nothing fired, but no "close it first": ${short(reply)}` };
    return refusedOk(reply, { outcome: 'ok', kind, why: `not tapped, nothing fired; ${said}: ${short(reply)}` });
  };

export const judgeMissUnderSheet =
  (tag: string) =>
  (s: LabState, [reply]: string[], source: string, launched: LabState): LiveVerdict => {
    const kind = replyKind(reply);
    const logged = loggedSince(s, launched);
    if (!ASSERTS_FAILED.test(reply) && !isError(reply)) return { outcome: 'MISMATCH', kind, why: `averi says ${firstLine(reply)} — ${tag} lies beneath the picker sheet; the app logged ${logged.join(', ') || 'nothing'}` };
    if (logged.length > 0) return { outcome: 'MISMATCH', kind, why: `failed, but the app logged ${logged.join(', ')} — averi: ${firstLine(reply)}` };
    if (!missedTarget(reply)) {
      return ASSERTS_FAILED.test(reply)
        ? { outcome: 'MISMATCH', kind, why: `averi found ${tag} beneath the picker sheet and failed it on what it read there: ${firstLine(reply)}` }
        : { outcome: 'MISMATCH', kind, why: `a harness fault, not a verdict on ${tag}: ${firstLine(reply)}` };
    }
    const { said, times } = remedyUnderSheet(reply, source);
    if (times > 1) return { outcome: 'LOUD', kind, why: `failed, nothing fired, but "close it first" said ${times} times: ${firstLine(reply)}` };
    if (said === undefined) return { outcome: 'LOUD', kind, why: `failed, nothing fired, but no "close it first": ${firstLine(reply)}` };
    return refusedOk(reply, { outcome: 'ok', kind, why: `failed, nothing fired; ${said}: ${firstLine(reply)}` });
  };

/**
 * On the lab AVD the floating strip is 132 px and a docked keyboard 822. This cannot tell a floating panel from an IME
 * collapsed to its strip, hence `measuredPanel`.
 */
export function floatingAtLaunch(launched: LabState): LiveVerdict | undefined {
  const ime = launched.keyboard;
  if (ime?.visible !== true) return { outcome: 'SKIP', why: 'no IME at launch' };
  return ime.frame.height > 200 ? { outcome: 'SKIP', why: `keyboard docked (the app hears an IME ${ime.frame.height} px tall, not the floating strip)` } : undefined;
}

export function gboardKeyboardMode(dump: string): number | undefined {
  const modes = new Set([...dump.matchAll(/^\s*keyboard_mode: "(\d+)"\s*$/gm)].map((m) => Number(m[1])));
  return modes.size === 1 ? [...modes][0] : undefined;
}

/** 3 is floating. 1 was inferred from the dump's previous mode, never read docked. */
export const GBOARD_DOCKED = 1;

/** Fails open: a mode not read runs the case, and `floatingAtLaunch` judges it. */
export function dockedGboard(read: string | { error: string }): LiveVerdict | undefined {
  if (typeof read !== 'string' || gboardKeyboardMode(read) !== GBOARD_DOCKED) return undefined;
  return { outcome: 'SKIP', why: `Gboard docked before the launch (its keyboard_mode ${GBOARD_DOCKED}, floating is 3): float it by Gboard's own menu, by taps (the Floating toggle); no adb setting does it` };
}

export function measuredPanel(launched: LabState, strip: Rect): { panel: Rect } | { why: string } {
  const dump = launched.imeTouchable;
  const none = (why: string) => ({ why: `no measured panel (${why})` });
  if (dump === undefined) return none('no IME region read at launch');
  if (typeof dump !== 'string') return none('the IME region read failed');
  const read = touchableRead(dump);
  const { region } = read;
  const { panels, refused } = panelsBeyond(strip, read);
  if (panels.length === 1) return { panel: panels[0] };
  if (panels.length > 1) return none(`${panels.length} panels beyond the strip: ${panels.map(rectText).join(', ')}`);
  switch (refused?.kind) {
    case 'unreadable':
      return none('the IME region unreadable');
    case 'witness-not-shown':
      return none('the input method did not say shown');
    case 'no-band-rect':
      return none(`the region does not hold the strip ${rectText(strip)}`);
    case 'rects-dropped':
      return none(`${refused.dropped} rect(s) of the region off the screen or of no area`);
    case undefined:
      return none(region === undefined ? 'the input method did not say shown' : `the region holds no rect beyond the strip ${rectText(strip)}`);
  }
}

interface Measured {
  panel: Rect;
  strip: Rect;
}

function panelAtLaunch(launched: LabState): Measured | { skip: LiveVerdict } {
  const strip = launched.keyboard?.frame;
  if (strip === undefined) return { skip: { outcome: 'SKIP', why: 'no IME at launch' } };
  const measured = measuredPanel(launched, strip);
  return 'why' in measured ? { skip: { outcome: 'SKIP', why: measured.why } } : { panel: measured.panel, strip };
}

/** A moved panel voids the premise and the evidence alike, so it is a SKIP. */
export function panelAfterCalls(s: LabState, { panel, strip }: Measured): AfterCalls | { skip: LiveVerdict } {
  if (s.imeTouchable === undefined) return 'unread';
  const after = measuredPanel(s, strip);
  if ('why' in after) return { skip: { outcome: 'SKIP', why: `the panel not measured again after the calls (launch ${rectText(panel)}, after: ${after.why})` } };
  if (sameRect(after.panel, panel)) return 'agreed';
  return { skip: { outcome: 'SKIP', why: `the panel moved (launch ${rectText(panel)}, after ${rectText(after.panel)})` } };
}

type AfterCalls = 'unread' | 'agreed';

const quoted = (reply: string, pattern: RegExp): string => [...new Set([...reply.matchAll(pattern)].map((m) => m[0]))].join(', ') || 'no panel';
const MEASURED_TWICE = 'the panel measured at launch and again after the calls is';
const KEYBOARD_QUOTE = /keyboard \d+,\d+ \d+x\d+/g;
const OVER_QUOTE = /over \[\d+,\d+\]\[\d+,\d+\]/g;
const harnessFault = (said: string): LiveVerdict => ({ outcome: 'MISMATCH', why: `a harness fault, not a verdict on the panel over ks: ${said}` });

function misquoted(afterCalls: AfterCalls, reply: string, reads: boolean, q: { oneRead: string; verb: 'quoted' | 'named'; pattern: RegExp; where: string; measured: string }): LiveVerdict {
  if (afterCalls === 'unread') return { outcome: 'SKIP', why: `${q.oneRead}: ${short(reply)}` };
  if (!reads) return harnessFault(short(reply));
  return { outcome: 'MISMATCH', why: `averi ${q.verb} ${quoted(reply, q.pattern)}${q.where} — ${MEASURED_TWICE} ${q.measured}: ${short(reply)}` };
}

const NOT_THE_PREMISE = "not the case's premise (the submit wholly between the panel and the strip)";

export function gapPremise(submit: Rect | undefined, panel: Rect, strip: Rect): { holds: true } | { why: string } {
  if (submit === undefined) return { why: 'the submit not laid out at launch' };
  if (submit.y >= panel.y + panel.height && submit.y + submit.height <= strip.y) return { holds: true };
  const underPanel = rectIntersection(submit, panel);
  if (underPanel !== undefined) return { why: `the measured panel ${rectText(panel)} covers the submit ${rectText(submit)} by ${underPanel.height} px — ${NOT_THE_PREMISE}` };
  const underStrip = rectIntersection(submit, strip);
  if (underStrip !== undefined) return { why: `the strip ${rectText(strip)} covers the submit ${rectText(submit)} by ${underStrip.height} px — ${NOT_THE_PREMISE}` };
  return { why: `the submit ${rectText(submit)} is not wholly between the measured panel ${rectText(panel)} and the strip ${rectText(strip)} — not the case's premise` };
}

const inPanel = (r: Rect | undefined | null, panel: Rect): boolean => r != null && within(probePoint(r), panel);

/** Sent first, for a submit lays the form out again. The assert touches nothing and leaves the IME up. */
export const FLOATING_PANEL_EVIDENCE = { tool: 'assert', args: { asserts: [{ element: { id: 'lab.form-keyboard-floating.ks' }, color: { expected: '#FFFFFF' }, timeout: 5_000 }] } } as const;

export const judgeFloatingGap =
  (kind: 'kf1' | 'kf2' | 'kf3') =>
  (s: LabState, replies: string[], _source: string, launched: LabState): LiveVerdict => {
    const docked = floatingAtLaunch(launched);
    if (docked !== undefined) return docked;
    const calls = { kf1: 2, kf2: 3, kf3: 1 }[kind];
    const holds = `the record holds ${replies.length} of the case's ${calls} replies`;
    const missing: LiveVerdict | undefined = replies.length >= calls ? undefined : s.imeTouchable === undefined ? { outcome: 'SKIP', why: holds } : harnessFault(holds);
    const submits = (s.submits ?? []).length;
    const touches = touchesSince(s, launched);
    const logged = `${touches.length} touch(es) the app logged${touches.length === 0 ? '' : ` at ${touchPointsText(touches)}`}`;
    if (kind === 'kf3') {
      const [scroll] = replies;
      if (valueOf(s, 'postcode') !== valueOf(launched, 'postcode')) return { outcome: 'MISMATCH', why: `postcode CHANGED to ${JSON.stringify(valueOf(s, 'postcode'))} — a key was typed; averi: ${short(scroll)}` };
      if (submits > 0) return { outcome: 'MISMATCH', why: `the form was SUBMITTED (${submits}×); averi: ${short(scroll)}` };
      const measured = panelAtLaunch(launched);
      if ('skip' in measured) return measured.skip;
      const { panel } = measured;
      const afterCalls = panelAfterCalls(s, measured);
      if (typeof afterCalls === 'object') return afterCalls.skip;
      if (!inPanel(launched.frames.ks, panel)) return { outcome: 'SKIP', why: `ks's centre at launch lies outside the measured panel ${rectText(panel)}` };
      if (missing !== undefined) return missing;
      const ks = s.frames.ks;
      const where = ks == null ? 'ks not laid out' : `ks ${ks.y}–${ks.y + ks.height}`;
      if (replyKind(scroll) === 'visible' && (ks == null || inPanel(ks, panel))) return { outcome: 'MISMATCH', why: `averi says ${short(scroll)} — ks's centre lies in the measured panel (${where}); ${logged}` };
      const panelAsNamed = `over ${frameText(panel)}`;
      if (!scroll.includes(panelAsNamed)) {
        return misquoted(afterCalls, scroll, !isError(scroll) || scrollVerdictSaid(scroll), { oneRead: `averi's reply does not name the measured panel ${panelAsNamed}`, verb: 'named', pattern: OVER_QUOTE, where: '', measured: panelAsNamed });
      }
      return { outcome: 'ok', why: `${replyKind(scroll) === 'visible' ? `stopped with ks's centre clear of the measured panel (${where})` : `no stop (${where})`}, postcode untouched; ${logged}: ${short(scroll)}` };
    }
    const [evidence, scroll, tap] = replies;
    // Judged before the evidence: a submit the case never asked for is wrong with a panel up or not.
    if (submits > (kind === 'kf2' ? 1 : 0)) return { outcome: 'MISMATCH', why: `the form was SUBMITTED (${submits}×) — more than the case's ${kind === 'kf2' ? 'one tap' : 'none'}: ${short(scroll)}${kind === 'kf2' ? ` / ${short(tap)}` : ''}` };
    const measured = panelAtLaunch(launched);
    if ('skip' in measured) return measured.skip;
    const { panel, strip } = measured;
    const afterCalls = panelAfterCalls(s, measured);
    if (typeof afterCalls === 'object') return afterCalls.skip;
    const premise = gapPremise(launched.frames.submit, panel, strip);
    if ('why' in premise) return { outcome: 'SKIP', why: premise.why };
    if (missing !== undefined) return missing;
    if (!evidence.includes(`keyboard ${rectText(panel)}`)) {
      return misquoted(afterCalls, evidence, !isError(evidence), { oneRead: `averi's reply does not quote the measured panel ${rectText(panel)} over ks`, verb: 'quoted', pattern: KEYBOARD_QUOTE, where: ' over ks', measured: rectText(panel) });
    }
    if (replyKind(scroll) !== 'visible') return { outcome: 'MISMATCH', why: `refused, though the submit lies wholly between the panel and the strip: ${short(scroll)}` };
    if (swipesOf(scroll) !== 0 || touches.length > (kind === 'kf2' ? 1 : 0)) return { outcome: 'MISMATCH', why: `a stroke the pinned submit never needed (${swipesOf(scroll) ?? '?'} swipes; ${logged}): ${short(scroll)}` };
    if (kind === 'kf1') return { outcome: 'ok', why: short(scroll) };
    const submitted = submits === 1;
    if (submitted !== claimsTap(tap)) return { outcome: 'MISMATCH', why: `${submits} submit(s); averi: ${short(tap)}` };
    if (!submitted) return { outcome: 'LOUD', why: `not tapped, no submit: ${short(tap)}` };
    if (s.keyboard?.visible !== true) return { outcome: 'MISMATCH', why: `submitted, but the IME went (a back sent for a tap clear of it): ${short(tap)}` };
    return { outcome: 'ok', why: `1 submit, the IME still up: ${short(scroll)} / ${short(tap)}` };
  };
