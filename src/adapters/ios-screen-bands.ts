import type { GestureBand } from './types.js';

/**
 * Top safe-area inset of a portrait screen, in points. 402x874, 420x912, 744x1133 and 834x1210 were read on a simulator
 * (iOS 27.0); the rest are Apple's published insets. Where models share a size and differ, the smaller.
 */
const IOS_SAFE_AREA_TOPS: Readonly<Record<string, number>> = {
  '402x874': 62,
  '420x912': 68,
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
  '744x1133': 32,
  '834x1210': 32,
};

/**
 * The smallest status bar any iOS device has in portrait, so the band never reaches into an unmeasured screen's
 * navigation bar.
 */
export const IOS_MIN_STATUS_BAND = 20;

export function iosStatusBand(screen: { width: number; height: number }): number {
  return IOS_SAFE_AREA_TOPS[portraitKey(screen)] ?? IOS_MIN_STATUS_BAND;
}

/** The iPad mini's; the largest iPhone's short side is 440. */
const IPAD_SHORT_SIDE = 744;

/** An iPad keeps its status bar along the top when held sideways; an iPhone draws none there. */
export function iosSidewaysStatusBand(screen: { width: number; height: number }): number | undefined {
  return Math.min(screen.width, screen.height) >= IPAD_SHORT_SIDE ? iosStatusBand(screen) : undefined;
}

/** Shorter side first: the tables' key. */
const portraitKey = (screen: { width: number; height: number }): string => `${Math.min(screen.width, screen.height)}x${Math.max(screen.width, screen.height)}`;

/**
 * Bottom safe-area inset of a portrait screen, in points: the home indicator's zone, 0 with a home button. 402x874,
 * 420x912, 744x1133 and 834x1210 were read on a simulator (iOS 27.0); the rest are Apple's published ones. Where models
 * share a size and differ, the larger: a stroke that starts in the zone may go home.
 */
const IOS_SAFE_AREA_BOTTOMS: Readonly<Record<string, number>> = {
  '402x874': 34,
  '420x912': 34,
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

/** The largest inset of any iOS device in portrait: a refused stroke is safer than one that goes home. */
export const IOS_GESTURE_BAND_INSET = 34;

/** In points; read on two iPhones and two iPads (iOS 27.0). */
const IOS_SIDEWAYS_INSET = 20;

/** The largest published. */
const IOS_SIDEWAYS_INSET_UNKNOWN = 21;

/** The top line of the home indicator's zone, in points from the top of the screen as held. */
export function iosGestureBand(screen: { width: number; height: number }): GestureBand | undefined {
  const tabled = IOS_SAFE_AREA_BOTTOMS[portraitKey(screen)];
  if (tabled === 0) return undefined;
  return {
    upright: Math.max(screen.width, screen.height) - (tabled ?? IOS_GESTURE_BAND_INSET),
    sideways: Math.min(screen.width, screen.height) - (tabled === undefined ? IOS_SIDEWAYS_INSET_UNKNOWN : IOS_SIDEWAYS_INSET),
  };
}
