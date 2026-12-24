import type { ReplyKind } from '../../../scripts/truth/replies.js';
import type { Family } from '../../../scripts/truth/schema.js';

// What every family's KNOWN file (tests/differential/golden/<family>.known.ts) is written with; golden.test.ts
// aggregates them. A family's file lists the known mismatches and the checks per capture of ITS cells only
// (fixtures/apps/cells/<family>.json) — golden.test.ts refuses a row filed under another family.

export const IOS = 'ios-iphone17-ios27';
export const ANDROID = 'android-averi_lab-api33';
/** The React Native lab app's runs (fixtures/apps/rn): the same devices, a run of their own per app. */
export const IOS_RN = 'ios-rn-iphone17-ios27';
export const ANDROID_RN = 'android-rn-averi_lab-api33';
/**
 * The lab's second image, API 37, whose dump names a hint and the drawing order (backlog A192, A244): the cells that
 * read one of the two, captured 2026-12-25 on averi_lab37.
 */
export const ANDROID_37 = 'android-averi_lab37-api37';
export const ANDROID_RN_37 = 'android-rn-averi_lab37-api37';

export interface Known {
  /** What the mismatch says first, up to its `: ` — the judge's reason, or `not in the tree` (vacuous). */
  cls: string;
  /**
   * What kind of reply it is (GoldenCheck.kind, scripts/truth/replies.ts#replyKind): a timeout turned refusal fails here.
   */
  kind: ReplyKind;
  /** The taps and swipes the device was sent (GoldenCheck.calls), in order. */
  calls: readonly string[];
  note: string;
  /**
   * What the row is, beside `cls` (which stays the judge's reason, matched against the mismatch): `bug:<file>` a bug
   * note under docs/bugs that the row reproduces — red until its fix; `residual:<decision>` a mismatch accepted by a
   * decision (an ADR, an owner's ruling: calibration.json's `residual:` statuses) — red by design. Absent: neither
   * filed yet (a tree source's limit, described in `note`). tests/truth/lab-notes.test.ts checks that a `bug:` names
   * a note that exists.
   */
  as?: Classed;
}

export type Classed = `bug:${string}` | `residual:${string}`;

/** One family's ratchet: its known mismatches by `<run>/<file> <target> <verb>`, and its checks per capture. */
export interface KnownFile {
  family: Family;
  known: Record<string, Known>;
  counts: Record<string, number>;
}

/** The rows `<file> <tag> <verb>` of every tag and verb, each known as `k`. */
export const keys = (file: string, tags: readonly string[], verbs: readonly string[], k: Known) =>
  tags.flatMap((t) => verbs.map((v) => [`${file} ${t} ${v}`, { cls: k.cls, kind: k.kind, calls: k.calls, note: k.note, ...(k.as !== undefined && { as: k.as }) }] as const));

export const NO_CLOSE_IT_FIRST = 'refused without "close it first"';
/** A target not in the tree is still stroked for beneath a layer the tree source did not judge (idb's lists). */
export const NOT_YET_IN_TREE = 'residual:ADR 0018 residual 6 — a target not yet in the tree is stroked for';
/** idb's tap beneath a presented layer its list shows no sign of: an alert, a large sheet, a cover, a picker. */
export const IDB_UNMARKED_TAP = 'residual:ADR 0018 residual 21 — a tap beneath a layer idb shows no sign of times out with idb\'s reasons, not the presented remedy';
/** The row of such a tap (residual 21): it times out "to appear", nothing sent, no "close it first". */
export const idbUnmarkedTap = (note: string): Known => ({ cls: NO_CLOSE_IT_FIRST, kind: 'not found', calls: [], note, as: IDB_UNMARKED_TAP });
/** A tap beneath a presented layer whose reply gives only the active-window hint (uiautomator, a window it does not mark): the judge's own class. */
export { NOT_IN_TREE_HINTED } from '../../../scripts/differential/golden-spec/judges.js';
export const twice = (swipe: string) => [swipe, swipe];
/** idb's scroll_until stroke on a 402x874 screen: from 80 % to 20 % of it, paced — 524 pt at 349 pt/s (interact/stroke-plan.ts#PACED, D20). */
export const IDB_STROKE = 'idb ui swipe 201 699 201 175 --duration 1.502';
/** The same stroke above the keyboard (its top at y 573): touching down at 472, 354 pt paced. */
export const IDB_STROKE_ABOVE_KEYBOARD = 'idb ui swipe 201 472 201 118 --duration 1.015';
export const ADB_STROKE = 'adb shell input swipe 540 1776 540 444 1334';
