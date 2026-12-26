import type { Call, Outcome } from '../differential.js';
import { allPassed, claimsTap, firstLine, idbReasonsSaid, isError, keyboardUnlistedSaid, namesKeyboard, noIdListedSaid, notInTree, presentedRemedySaid, windowHintSaid } from '../../truth/replies.js';
import type { CellTruth, Rect } from '../../truth/schema.js';
import { bandsOf, pointText, within } from '../../truth/truth.js';
import type { StopAsk, TapAsk } from '../../truth/target-contract.js';

/** `fully` is a verb of its own so that a target asked both stops keys two rows. */
export const VERBS = ['tap', 'colour', 'scroll_until', 'fully', 'error', 'text', 'ocr', 'snapshot', 'leak'] as const;
export type Verb = (typeof VERBS)[number];

export interface Expectation {
  verb: Verb;
  says: string;
  call: Call;
  judge(outcome: Outcome): string | undefined;
  /**
   * Why the truth allows the target to be missing from the tree; unset, a "not in the tree" reply the judge accepts is
   * a mismatch.
   */
  absent?: string;
  /** Why only the live golden can judge it: golden never asks such a row. */
  live?: string;
  asks?: TapAsk | StopAsk;
  target?: string;
  read?(outcome: Outcome): string;
}

export const BUDGET_MS = 1_000;
export const failed = (o: Outcome) => !allPassed(o.reply);
export const taps = (o: Outcome) => o.device.filter((c) => /^(idb ui|adb shell input) tap /.test(c));
export const strokes = (o: Outcome): { from: Point; to: Point }[] =>
  o.device.flatMap((c) => {
    const m = /^(?:idb ui|adb shell input) swipe (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/.exec(c);
    return m === null ? [] : [{ from: { x: Number(m[1]), y: Number(m[2]) }, to: { x: Number(m[3]), y: Number(m[4]) } }];
  });
export const touchDowns = (o: Outcome) => strokes(o).map((s) => s.from);
export const passed = (o: Outcome) => allPassed(o.reply);
export const swipes = (o: Outcome) => touchDowns(o).length;
export const first = (o: Outcome) => firstLine(o.reply);
export const said = (o: Outcome, what: string) => `${what}: ${first(o)}`;

export const NOT_IN_TREE_HINTED = 'not in the tree (active-window hint)';
export const presentedRemedyMissing = (o: Outcome, missing: string): string | undefined =>
  presentedRemedySaid(o.reply) ? undefined : windowHintSaid(o.reply) ? said(o, NOT_IN_TREE_HINTED) : said(o, missing);

/** Told to close the layer with no scroll offered, an agent would dismiss the very sheet the row is in. */
export const closesItsOwnLayer = (o: Outcome): string | undefined =>
  presentedRemedySaid(o.reply) && !o.reply.includes('scroll_until') ? said(o, 'told to close the layer it lies in, no scroll_until offered') : undefined;

export interface WayOut {
  said: (reply: string) => boolean;
  words: string;
}

export const SOURCE_LIMIT: WayOut = { said: noIdListedSaid, words: "the source's limit" };
export const PRESENTED_REMEDY: WayOut = { said: presentedRemedySaid, words: 'the presented remedy' };
export const IDB_REASONS: WayOut = { said: idbReasonsSaid, words: "idb's reasons" };
export const REASONS_AND_KEYBOARD: WayOut = { said: (r) => idbReasonsSaid(r) && namesKeyboard(r), words: "idb's reasons and the soft keyboard" };
export const REASONS_AND_KEYBOARD_UNLISTED: WayOut = {
  said: (r) => idbReasonsSaid(r) && keyboardUnlistedSaid(r),
  words: "idb's reasons and the soft keyboard idb lists nothing beneath",
};
export const IDB_PRESENTED: WayOut = { said: (r) => presentedRemedySaid(r) || idbReasonsSaid(r), words: "the presented remedy or idb's reasons" };

export const wayOutUnsaid = (o: Outcome, why: string, wayOut: WayOut = SOURCE_LIMIT): string | undefined =>
  wayOut.said(o.reply) ? undefined : said(o, `${why}, without naming ${wayOut.words}`);

export function judgedUnlisted<E extends Expectation>(e: E, absent: string | undefined, wayOut: WayOut): E {
  if (absent === undefined) return e;
  const judge = e.judge;
  return {
    ...e,
    says: `${e.says}; or (${absent}) not found, naming ${wayOut.words}`,
    absent,
    judge: (o: Outcome) => judge(o) ?? (notInTree(o.reply) ? wayOutUnsaid(o, 'not found', wayOut) : undefined),
  };
}

const NOT_IN_TREE = 'not in the tree: ';
/** The row's own judge goes first, so the mismatch says what the reply did; only a reply it accepts can be vacuous. */
export function classed<E extends Expectation>(e: E): E {
  const judge = e.judge;
  return {
    ...e,
    judge: (o: Outcome) => {
      const why = judge(o);
      return why !== undefined || e.absent !== undefined || !notInTree(o.reply) ? why : `${NOT_IN_TREE}${first(o)}`;
    },
  };
}
export const sent = (o: Outcome) => o.device.filter((c) => /^(idb ui|adb shell input) (tap|swipe) /.test(c));
export const notTapped = (o: Outcome) => (claimsTap(o.reply) ? `Tapped: ${first(o)}` : taps(o).length > 0 ? `refused, but sent ${taps(o).join('; ')}` : undefined);
export const reachedWithNoSwipe = (o: Outcome) => (isError(o.reply) ? `stopped: ${first(o)}` : swipes(o) > 0 ? `swiped ${swipes(o)}×: ${first(o)}` : undefined);
export const passes = (o: Outcome) => (passed(o) ? undefined : `failed: ${first(o)}`);

export type Point = { x: number; y: number };
export { within };
export const tapPoints = (o: Outcome): Point[] =>
  taps(o).flatMap((c) => {
    const m = /tap (-?[\d.]+) (-?[\d.]+)/.exec(c);
    return m === null ? [] : [{ x: Number(m[1]), y: Number(m[2]) }];
  });
export const pointsText = (ps: readonly Point[]) => ps.map(pointText).join(' ');

/** A touch-down on a system band or the chrome presses it instead of moving the content. */
export function strokeable(cell: Pick<CellTruth, 'screen' | 'safeArea' | 'chrome'>): (p: Point) => boolean {
  const screen = { x: 0, y: 0, width: cell.screen.width, height: cell.screen.height };
  const bands = bandsOf(screen, cell.safeArea);
  const off = [bands.status, bands.nav, ...Object.values(cell.chrome ?? {})].filter((r): r is Rect => r !== undefined);
  return (p) => within(p, screen) && !off.some((r) => within(p, r));
}

export function strokesOff(o: Outcome, cell: Pick<CellTruth, 'screen' | 'safeArea' | 'chrome'>): string | undefined {
  const ok = strokeable(cell);
  const off = touchDowns(o).filter((p) => !ok(p));
  return off.length === 0 ? undefined : `touched down off the strokeable region at ${pointsText(off)}: ${first(o)}`;
}

export function landed(o: Outcome, where: Rect | null | undefined, fired: boolean, mustTap: boolean): string | undefined {
  if (!claimsTap(o.reply)) return mustTap ? `not tapped: ${first(o)}` : notTapped(o);
  if (!fired || where === null || where === undefined) return `Tapped where no probe fired it: ${first(o)}`;
  return tappedInside(o, where, 'what shows of it');
}

export function tappedInside(o: Outcome, rect: Rect, label: string): string | undefined {
  const points = tapPoints(o);
  if (points.length === 0) return said(o, 'Tapped with no tap sent');
  const out = points.filter((p) => !within(p, rect));
  return out.length > 0 ? said(o, `Tapped outside ${label} at ${pointsText(out)}`) : undefined;
}
