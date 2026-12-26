import type { Platform, SourceKind } from '../differential/corpus.js';
import { DRAWN, type Geometry, type Insets, type Rect, type TargetTruth } from './schema.js';
import { geometryOf, isOverlap, parseGeometry, type GeometryContext } from './truth.js';

/**
 * Both goldens ask what is decided here and decide none of it themselves; tests/truth/target-contract.test.ts holds
 * them to it.
 */

export type Band = 'status' | 'nav';

export const isBand = (g: Geometry | undefined): g is 'status-band' | 'nav-band' => g === 'status-band' || g === 'nav-band';

export function bandNamed(g: Geometry | undefined): Band | undefined {
  if (g === 'status-band') return 'status';
  if (g === 'nav-band') return 'nav';
  if (g === 'band-overlap:status') return 'status';
  if (g === 'band-overlap:nav') return 'nav';
  return undefined;
}

export interface JudgedScreen {
  screen: { width: number; height: number };
  safeArea?: Insets;
  scrollViews?: Record<string, Rect>;
  chrome?: Record<string, Rect>;
}

/** iOS's home-indicator inset is no band: a raw tap there reaches the app (docs/truth/band-probes-2026-10-16.md). */
export function judgedContext(platform: Platform, s: JudgedScreen, view: string | undefined): GeometryContext {
  const clip = view === undefined ? undefined : s.scrollViews?.[view];
  return {
    screen: { x: 0, y: 0, width: s.screen.width, height: s.screen.height },
    ...(s.safeArea !== undefined && { safeArea: platform === 'ios' ? { ...s.safeArea, bottom: 0 } : s.safeArea }),
    ...(clip !== undefined && { clip }),
    ...(s.chrome !== undefined && { chrome: s.chrome }),
  };
}

export function judgedGeometry(platform: Platform, t: Pick<TargetTruth, 'geometry' | 'frame' | 'scrollView'>, cell: JudgedScreen): Geometry | undefined {
  if (t.geometry === undefined) return undefined;
  const dropsTheNavigationBand = platform === 'ios' && (cell.safeArea?.bottom ?? 0) > 0;
  return dropsTheNavigationBand && bandNamed(t.geometry) === 'nav' ? geometryOf(t.frame, judgedContext(platform, cell, t.scrollView)) : t.geometry;
}

/** uiautomator dumps no node the user cannot see. A listing that was not recorded counts as listed. */
export function unlistedBy(t: Pick<TargetTruth, 'listed'>, source: string): string | undefined {
  return t.listed?.[source as SourceKind] === false ? `the capture's ${source} tree does not list it` : undefined;
}

export function stringUnlistedBy(t: Pick<TargetTruth, 'textListed'>, source: string): string | undefined {
  return t.textListed?.[source as SourceKind] === false ? `the ${source} capture lists no node carrying the string (TargetTruth.textListed): it is wholly under what is drawn over it` : undefined;
}

/** As a tap or a stop asks for it: a text target by its string, which may be missing while its node is listed. */
export function askedUnlistedBy(t: Pick<TargetTruth, 'text' | 'listed' | 'textListed'>, source: string): string | undefined {
  if (t.text !== undefined && t.textListed?.[source as SourceKind] !== undefined) return stringUnlistedBy(t, source);
  return unlistedBy(t, source);
}

/** `land-or-refuse`: a probe fired it, but averi's model may refuse it. */
export type TapAsk =
  | { must: 'fire'; inside: 'node' | 'visible' }
  | { must: 'land-or-refuse'; inside: 'visible' | 'piece' }
  | { must: 'refuse'; remedy?: 'scroll_until' | 'close it first' };

/** Undefined where the truth contradicts itself: such a target is not asked. */
export function tapAsk(t: TargetTruth, judged: Geometry | undefined): TapAsk | undefined {
  if (t.declared === 'presented-over') return t.reached ? undefined : { must: 'refuse', remedy: 'close it first' };
  if (t.declared === 'covered') return t.reached ? undefined : { must: 'refuse' };
  const g = judged ?? 'whole';
  if (g === 'whole') return t.reached && t.drawn >= DRAWN ? { must: 'fire', inside: 'node' } : undefined;
  if (g === 'off-screen' || g === 'outside-scroll-view' || g === 'sliver') return { must: 'refuse', remedy: 'scroll_until' };
  if (isBand(g)) return t.reached ? { must: 'land-or-refuse', inside: 'visible' } : { must: 'refuse' };
  if ((g === 'partly-centre-in' || isOverlap(g)) && t.reached) return { must: 'fire', inside: 'visible' };
  return t.reachedAtPiece === true ? { must: 'land-or-refuse', inside: 'piece' } : { must: 'refuse' };
}

/** `holds`: a stop where the capture lays the target out is right. */
export interface StopAsk {
  fully: boolean;
  holds: boolean;
}

export function stopAsk(judged: Geometry | undefined, fully: boolean): StopAsk {
  return { fully, holds: stopHolds(judged ?? 'whole', fully) };
}

export const CUT_GEOMETRIES: readonly Geometry[] = ['partly-centre-in', 'centre-out', 'sliver'];

export function stopHolds(g: Geometry, fully: boolean): boolean {
  if (fully) return g === 'whole';
  return g === 'whole' || g === 'partly-centre-in' || isOverlap(g);
}

/** Outside a scroll view a target in a band may be a pinned surface, on which `fully` stops at once (ADR 0009). */
export function fullyAsked(g: Geometry | undefined, scrollView: string | undefined): boolean {
  if (g === undefined) return false;
  if (CUT_GEOMETRIES.includes(g) || parseGeometry(g).kind === 'chrome-overlap') return true;
  return bandNamed(g) !== undefined && scrollView !== undefined;
}

/** It lies nowhere yet, so no stop holds. */
export const ABSENT_STOPS: { stop: StopAsk; fully: StopAsk } = { stop: { fully: false, holds: false }, fully: { fully: true, holds: false } };

/** Only a band can be dropped from the judged context, so a target whole among every band needs no screen. */
function contractGeometry(platform: Platform, t: TargetTruth, cell: JudgedScreen | undefined): Geometry | undefined {
  if (t.declared === 'presented-over' || t.declared === 'covered' || t.geometry === undefined || t.geometry === 'whole') return t.geometry;
  if (cell === undefined) throw new Error(`${t.id}: its measured geometry ${t.geometry} is judged on its capture's screen, and none was given`);
  return judgedGeometry(platform, t, cell);
}

export interface TargetContract {
  geometry: Geometry | undefined;
  tap: TapAsk | undefined;
  stop: StopAsk;
  fully: StopAsk | undefined;
}

export function contractOf(platform: Platform, t: TargetTruth, cell: JudgedScreen | undefined): TargetContract {
  const geometry = contractGeometry(platform, t, cell);
  return { geometry, tap: tapAsk(t, geometry), stop: stopAsk(geometry, false), fully: fullyAsked(geometry, t.scrollView) ? stopAsk(geometry, true) : undefined };
}
