/**
 * The bands of an iOS screen, by its size: the status band at the top and the gesture band at the bottom.
 *
 * iOS's STATUS BAND (the owner's decision on device check C3-1.3 of
 * docs/bugs/2026-10-08-tap-and-scroll-until-ignore-pinned-app-
 * chrome.md): the top of a portrait screen down to the safe area,
 * which the layers above count as OFF the screen for the point a tap
 * presses — the tap's on-screen rule, where a moved tap may go, and
 * `scroll_until`'s stop on that point (ui-tree/geometry.ts#belowStatusBand).
 * Measured: one 0.3-s stroke flung `priority_select` to `24,-20`, its centre
 * (201,6) on the screen and under no node of the idb tree; the plain stop
 * stopped there, and the tap went to the status bar, which scrolled the form
 * back to its top. The app's tree (idb's or WDA's) lists no status bar; only
 * SpringBoard's tree, read during a launch transition, does.
 *
 * Here, in the adapter layer, because it is a fact of the iOS DEVICE: the
 * iOS adapter reports it with the screen (`DeviceScreen.statusBand`,
 * ios.ts#viewport) and interact/ only reads it — the one source of truth.
 * Android reports its own, read off the device rather than a table
 * (android-wm.ts#parseStatusBand).
 *
 * And its GESTURE BAND at the bottom (`iosGestureBand`), by the same kind of
 * table: the home indicator's zone, which the strokes averi plans keep out
 * of and a tap does not (types.ts#DeviceScreen.gestureBand).
 */

/**
 * iOS's top safe-area inset of a PORTRAIT screen, in points, by its size.
 * MEASURED on the iPhone 17 simulator (402x874, iOS 27): WDA lists the
 * navigation bar at `0,62 402x54` (tests/fixtures/wda-source-rn-myport.json,
 * and SwiftUI's at `0,62 402x44` in wda-source-skeleton-login.json), the
 * status bar's own items end at y 39–44 (SpringBoard's tree,
 * ui-tree/bare-tree.ts), and a tap at (201,6) was taken by the status bar.
 * Where the bar's hit area ends, probed in Safari (no header of its own)
 * with raw taps: at (290,30) the status bar took both taps (the first
 * expanded Safari's minimized toolbar, the second scrolled to the top); at
 * y 63, 66 and 70 neither happened — so it ends at or above 63, within the
 * 62 band. A tap at y 66 on a SwiftUI form that did scroll to
 * the top hit that form's navigation header (0 to ~115 pt), not the status
 * bar: the pinned-app-chrome case, which a band cannot answer. One host and
 * one device; a SwiftUI screen without a header was not probed.
 * The other sizes are Apple's published insets for the iPhones of those
 * sizes, NOT measured here (where two models share a size and differ — the
 * 375x812 X and 12 mini, 44 and 50; the 414x896 XS Max and XR, 44 and 48 —
 * the smaller). Not in it, stated: the iPhone Air (420x912) and every iPad —
 * no inset for them is on record in the repo or in the simulator runtime's
 * device profiles (which carry the screen size, not the safe area) — so
 * they get `IOS_MIN_STATUS_BAND`.
 */
const IOS_SAFE_AREA_TOPS: Readonly<Record<string, number>> = {
  '402x874': 62,
  '440x956': 62,
  '393x852': 59,
  '430x932': 59,
  '390x844': 47,
  '428x926': 47,
  '375x812': 44,
  '414x896': 44,
  '375x667': 20,
  '414x736': 20,
  '320x568': 20,
};

/**
 * The band for a portrait screen of a size the table does not hold: 20 pt,
 * the classic status bar's height and the smallest any iOS device has in
 * portrait — so the band never reaches into a navigation bar on a screen it
 * was not measured on, and a point in the top 20 pt, which every status bar
 * takes, is still caught. Residual, stated: on such a screen (an iPhone Air,
 * a Dynamic Island model newer than the table) a point between 20 pt and
 * its real inset is judged on screen.
 */
export const IOS_MIN_STATUS_BAND = 20;

/**
 * The status band of a screen of this size held upright (its shorter side
 * as the width): `IOS_SAFE_AREA_TOPS`, else `IOS_MIN_STATUS_BAND`. The band
 * belongs to the portrait screen; a judgement in a landscape box cuts none
 * (an iPhone hides its status bar there; an iPad's landscape bar is not
 * seen, stated). Residual: an app that hides its status bar (a full-screen
 * player or game) has tap targets in the band refused — the safe direction.
 */
export function iosStatusBand(screen: { width: number; height: number }): number {
  return IOS_SAFE_AREA_TOPS[portraitKey(screen)] ?? IOS_MIN_STATUS_BAND;
}

/** The size held upright, width by height with the shorter side first (402x874): the tables' key. */
const portraitKey = (screen: { width: number; height: number }): string => `${Math.min(screen.width, screen.height)}x${Math.max(screen.width, screen.height)}`;

/**
 * iOS's bottom safe-area inset of a PORTRAIT screen, in points, by its size:
 * the home indicator's zone, where a finger's drag that starts goes home or
 * switches apps (types.ts#DeviceScreen.gestureBand; on the lab simulator no
 * drag averi injects was, ADR 0010's A218 amendment). 34 on every iPhone without a home
 * button; 20 on every iPad without one; 0 on those with one, which have no
 * home indicator. The 402x874 iPhone 17's 34 was read off the lab simulator
 * (docs/truth/band-probes-2026-10-16.md: safe area top 62, bottom 34); the
 * others are NOT measured here. The iPhones' insets are Apple's published
 * ones. The iPads' sizes are those of Apple's Human Interface Guidelines
 * (Layout, its device screen dimensions), and 20 the bottom inset UIKit
 * gives a portrait iPad with a home indicator, as published, not read off
 * a simulator: 744x1133 the iPad mini (6th generation on); 820x1180 the
 * 10.9- and 11-inch iPad Air (4th generation on) and the iPad (10th
 * generation on); 834x1194 the 11-inch iPad Pro (1st to 4th generation);
 * 834x1210 the 11-inch iPad Pro (M4); 1024x1366 the 12.9-inch iPad Pro (3rd
 * generation on) and the 13-inch iPad Air; 1032x1376 the 13-inch iPad Pro
 * (M4). With a home button, 0: 768x1024 (the 9.7-inch iPads and the iPad
 * mini to its 5th generation), 810x1080 (the iPad, 7th to 9th generation),
 * 834x1112 (the 10.5-inch iPad Pro and the 3rd-generation iPad Air). Where
 * two models share a size and differ — the 12.9-inch iPad Pro of the 1st and
 * 2nd generation, with a home button, is also 1024x1366 — the band (20): a
 * lane refused there costs a stroke, one taken in the zone may go home. A size
 * the table does not hold gets `IOS_GESTURE_BAND_INSET`.
 */
const IOS_SAFE_AREA_BOTTOMS: Readonly<Record<string, number>> = {
  '402x874': 34,
  '440x956': 34,
  '393x852': 34,
  '430x932': 34,
  '390x844': 34,
  '428x926': 34,
  '375x812': 34,
  '414x896': 34,
  '375x667': 0,
  '414x736': 0,
  '320x568': 0,
  '744x1133': 20,
  '820x1180': 20,
  '834x1194': 20,
  '834x1210': 20,
  '1024x1366': 20,
  '1032x1376': 20,
  '768x1024': 0,
  '810x1080': 0,
  '834x1112': 0,
};

/**
 * The home-indicator inset for a portrait screen of a size the table does
 * not hold (the iPhone Air, 420x912; a model newer than the table): 34 pt,
 * the largest any iOS device has in portrait, so a planned stroke never
 * touches down in a home indicator it was not told of. The band costs a
 * stroke only room: the stroke is drawn above its line, and one with no
 * room there is refused (interact/stroke-plan.ts#aboveGestureLine), where
 * one in the zone may go home — a silent wrong action. Residual, stated:
 * on such a size with a home button, which has no indicator, or an inset
 * under 34, the bottom 34 pt hold no touch-down.
 */
export const IOS_GESTURE_BAND_INSET = 34;

/**
 * The gesture band of a screen of this size held upright: the TOP line of
 * its home indicator's zone, the portrait height less `IOS_SAFE_AREA_BOTTOMS`
 * (else `IOS_GESTURE_BAND_INSET`); undefined for a home-button iPhone or
 * iPad, which has none. A portrait line: a landscape box reads no band
 * (ui-tree/geometry.ts#clearOfSystemBands, ui-tree/geometry.ts#gestureLine),
 * so landscape's 21-pt inset is not tabled — a residual: a stroke on a
 * landscape iPhone may still touch down in its zone.
 */
export function iosGestureBand(screen: { width: number; height: number }): number | undefined {
  const inset = IOS_SAFE_AREA_BOTTOMS[portraitKey(screen)] ?? IOS_GESTURE_BAND_INSET;
  return inset > 0 ? Math.max(screen.width, screen.height) - inset : undefined;
}
