import type { VerdictClass } from './live-visibility.js';
import type { ReplyKind } from './replies.js';

/**
 * An entry pins the rule and the kind of reply, so a known case that fails another way is not known. The strokes are
 * not pinned: a device's timing moves their number.
 */

const IDB_RN_COVER = 'residual:ADR 0015 residual 4 — idb lists no bare React Native View, and reads a cover above its top-bar line as the bar';
const RN_OFFSET_WRAPPER = 'residual:ADR 0015 residual 6 — a React Native wrapper that starts inside its content reads as drawn over it';
const IDB_NO_SCROLL_VIEW = 'residual:ADR 0010 residual 5 — idb lists no scroll view: the tap, the plain stop and the strokes are judged on the screen alone';
const BLUR = 'residual:ADR 0018 residual 9 — an in-window overlay idb or a reading-order run does not show is not seen';
const NOT_YET_IN_TREE = 'residual:ADR 0018 residual 6 — a target not yet in the tree is stroked for';
const NO_ID_RESIDUAL = 'residual:ADR 0018 residual 20 — idb lists no identifier on a UIKit table cell label: an id-asked target there is never found, only said so';
const EDGE_COLLAPSE = 'residual:ADR 0018 residual 22 — beside it ("Told where it should not be"): a list edge to edge whose header collapses on the drag and whose rows all recycle is told another screen (RECYCLED ROWS)';
/** The status of calibration.json #24, verbatim. */
const FAB = 'residual:accepted (round 13: the FAB host layer is a cover)';
const CENTRE_A_POINT_OUT = 'bug:2026-10-22-lab-ios-wda-plain-stop-on-a-row-resting-a-fraction-of-a-point-centre-out.md';
const EDGE_A_POINT_OUT = 'residual:ADR 0021 residual 2 — WDA rounds each part of a frame to a whole point, so a `fully` stop may claim a row resting a fraction of a point past its scroll view\'s clip';
const IOS_NON_ASCII = 'bug:2026-10-15-lab-ios-type-text-cannot-type-non-ascii.md';
const ANDROID_NON_ASCII = 'bug:2026-10-16-lab-android-type-text-types-a-prefix-then-fails-on-non-ascii.md';
const SECURE_CLEARED = 'residual:ADR 0028 residual 2 — iOS clears a secure field when typing resumes: a no-clear fill into a prefilled one leaves what was typed, and averi says so';
const BLIND_TAIL = 'residual:ADR 0034 residual 2 — a flow\'s blind `type:` cannot type again a tail a reformatting field dropped: `fill:` is the remedy';
const EAGER_FULL = 'residual:ADR 0034 residual 10 — a full reading that ends in an eager trailing mark fails `separated`: averi refuses it by design, the app holds the value';

export interface KnownLive {
  note: string;
  cls: VerdictClass;
  kind: ReplyKind;
  /** Runs of the same commit differ, so an ok run is no fix. */
  intermittent?: true;
}

const each = (prefix: string, ids: readonly string[], note: string, cls: VerdictClass, kind: ReplyKind, more: Pick<KnownLive, 'intermittent'> = {}) =>
  ids.map((id) => [`${prefix} ${id}`, { note, cls, kind, ...more }] as const);

export const LIVE_KNOWN: Readonly<Record<string, KnownLive>> = Object.fromEntries([
  ...each('android uiautomator', ['tap:fab.L', 'tap:fab.K'], FAB, 'tap-refused', 'refused'),
  ...each('android uiautomator', ['scrolled:views-edge-collapse'], EDGE_COLLAPSE, 'scroll-called-changed', 'refused'),
  ...each('android uiautomator', ['tap:rn-wrapper.O'], RN_OFFSET_WRAPPER, 'tap-refused', 'refused'),
  ...each('ios idb', ['scroll:scroll-bounded.P.fully'], IDB_NO_SCROLL_VIEW, 'R-direction', 'refused'),
  ...each('ios idb', ['scroll:scroll-bounded.S', 'scroll:scroll-bounded.O'], IDB_NO_SCROLL_VIEW, 'stop-claim', 'visible'),
  ...each('ios idb', ['tap:scroll-bounded.S', 'tap:scroll-bounded.O', 'scroll:scroll-bounded.S.fully'], IDB_NO_SCROLL_VIEW, 'tap-claim', 'Tapped'),
  ...each('ios idb', ['tap:scroll-bounded-footer.O', 'scroll:scroll-bounded-footer.O'], IDB_NO_SCROLL_VIEW, 'tap-claim', 'Tapped'),
  ...each('ios idb', ['tap:rn-banner.T', 'tap:rn-banner.U', 'tap:rn-banner.C'], IDB_RN_COVER, 'tap-claim', 'Tapped'),
  ...each('ios idb', ['scroll:scroll-bounded.F', 'turn:scroll-bounded.F'], IDB_NO_SCROLL_VIEW, 'R-direction', 'refused'),
  ...each('ios idb', ['scroll:sheet-long-list.F', 'scroll:sheet-long-list.L', 'scroll:sheet-long-list-short.F'], NO_ID_RESIDUAL, 'not-reached', 'not found'),
  ...each('ios idb', ['A', 'B', 'C', 'D'].flatMap((t) => [`scroll:sheet-background.${t}`, `scroll:alert-dim.${t}`, `scroll:dim-cover.${t}`]), NOT_YET_IN_TREE, 'presented-stroke', 'not found'),
  ...each('ios wda', ['scroll:scroll-bounded-footer.O'], CENTRE_A_POINT_OUT, 'stop-claim', 'visible', { intermittent: true }),
  ...each('ios wda', ['scroll:scroll-bounded.S.fully'], EDGE_A_POINT_OUT, 'stop-claim', 'visible', { intermittent: true }),
  ...['idb', 'wda'].flatMap((src) => [
    ...each(`ios ${src}`, ['tap:blur-menu.A', 'tap:blur-menu.B', 'tap:blur-menu.D', ...(src === 'idb' ? ['grouped', 'stacked'].flatMap((cell) => ['A', 'B', 'D'].map((t) => `tap:blur-menu-${cell}.${t}`)) : [])], BLUR, 'tap-claim', 'Tapped'),
    ...each(`ios ${src}`, ['scroll:blur-menu.A', 'scroll:blur-menu.B', 'scroll:blur-menu.D', ...(src === 'idb' ? ['grouped', 'stacked'].flatMap((cell) => ['A', 'B', 'D'].map((t) => `scroll:blur-menu-${cell}.${t}`)) : [])], BLUR, 'presented-stop', 'visible'),
  ]),
  ...each('android uiautomator', ['b1d', 'b7'], ANDROID_NON_ASCII, 'loud-untouched', 'refused'),
  ...each('ios idb', ['b1d', 'b7'], IOS_NON_ASCII, 'loud-untouched', 'refused'),
  ...['idb', 'wda'].flatMap((src) => [
    ...each(`ios ${src}`, ['p5'], SECURE_CLEARED, 'loud-changed', 'refused'),
    ...each(`ios ${src}`, ['rf4'], BLIND_TAIL, 'loud-changed', 'other', { intermittent: true }),
    ...each(`ios ${src}`, ['g2', 'rfe3'], EAGER_FULL, 'failed-holds', 'refused'),
  ]),
  ...each('android uiautomator', ['g2', 'rfe3'], EAGER_FULL, 'failed-holds', 'refused'),
]);

export const knownEntry = (platform: string, source: string, id: string): KnownLive | undefined => LIVE_KNOWN[`${platform} ${source} ${id}`];

export const knownLive = (platform: string, source: string, id: string, cls: VerdictClass | undefined, kind: ReplyKind | undefined): string | undefined => {
  const e = knownEntry(platform, source, id);
  return e !== undefined && e.cls === cls && e.kind === kind ? e.note : undefined;
};
