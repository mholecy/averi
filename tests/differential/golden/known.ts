import type { ReplyKind } from '../../../scripts/truth/replies.js';
import type { Family } from '../../../scripts/truth/schema.js';

export const IOS = 'ios-iphone17-ios27';
export const ANDROID = 'android-averi_lab-api33';
export const IOS_RN = 'ios-rn-iphone17-ios27';
export const ANDROID_RN = 'android-rn-averi_lab-api33';
/** The cells whose dump names a hint or the drawing order, as API 34 on does. */
export const ANDROID_37 = 'android-averi_lab37-api37';
export const ANDROID_RN_37 = 'android-rn-averi_lab37-api37';
export const ANDROID_RN_DEV = 'android-rn-dev-averi_lab37-api37';

export interface Known {
  /** The mismatch up to its first colon. */
  cls: string;
  kind: ReplyKind;
  calls: readonly string[];
  note: string;
  /** bug:<note under docs/bugs> is red until its fix, residual:<decision> red by design; absent, neither is filed. */
  as?: Classed;
}

export type Classed = `bug:${string}` | `residual:${string}`;

export interface KnownFile {
  family: Family;
  known: Record<string, Known>;
  counts: Record<string, number>;
}

export const keys = (file: string, tags: readonly string[], verbs: readonly string[], k: Known) =>
  tags.flatMap((t) => verbs.map((v) => [`${file} ${t} ${v}`, { cls: k.cls, kind: k.kind, calls: k.calls, note: k.note, ...(k.as !== undefined && { as: k.as }) }] as const));

export const NO_CLOSE_IT_FIRST = 'refused without "close it first"';
export const NOT_YET_IN_TREE = 'residual:ADR 0018 residual 6 — a target not yet in the tree is stroked for';
export const IDB_UNMARKED_TAP = 'residual:ADR 0018 residual 21 — a tap beneath a layer idb shows no sign of times out with idb\'s reasons, not the presented remedy';
export const idbUnmarkedTap = (note: string): Known => ({ cls: NO_CLOSE_IT_FIRST, kind: 'not found', calls: [], note, as: IDB_UNMARKED_TAP });
export { NOT_IN_TREE_HINTED } from '../../../scripts/differential/golden-spec/judges.js';
export const twice = (swipe: string) => [swipe, swipe];
/** From 80 % to 20 % of a 402x874 screen, paced (interact/stroke-plan.ts#PACED). */
export const IDB_STROKE = 'idb ui swipe 201 699 201 175 --duration 1.502';
/** The same stroke above the keyboard, whose top is at y 573. */
export const IDB_STROKE_ABOVE_KEYBOARD = 'idb ui swipe 201 472 201 118 --duration 1.015';
export const ADB_STROKE = 'adb shell input swipe 540 1776 540 444 1334';
