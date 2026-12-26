import type { DeviceAdapter, Rect, ScrollAxis, UiNode } from '../adapters/types.js';
import { axisOfEdge, PIXEL_OVERLAP_SLACK, type Edge } from '../ui-tree/geometry.js';
import type { FlushNeighbour } from '../ui-tree/later-edges.js';
import { CLIP_LINE, unseen, type AroundStrip, type ClearPair, type Eyes, type EyesAnswer, type EyesQuestion, type OrderPair, type PairQuestion } from '../ui-tree/eyes.js';
import type { OrderSeen, PairSeen, Seen, SeenAs } from '../ui-tree/seen-order.js';
import { errorHeadline } from '../util/error-message.js';
import { measuredFrameFor, pngRegion, witnessScreen, type EdgeBounds, type MeasuredFrame, type RgbaImage } from './capture.js';
import { rgbToHex, type Rgb } from './ciede2000.js';
import { DEFAULT_TOLERANCE_DE, sampleDominant } from './color-parity.js';
import { judgeLink, judgeWrapper } from './listed-beside.js';
import {
  commonestApart, distance, DOMINANT_SHARE, EYES_APART_DE, EYES_SAME_DE, FLANK_MIN_PX, landBeside, lineOf, nearCount, nearShare, oneColour,
} from './region-colours.js';
import { captureShot, type Shot } from './shot.js';

export const screenshotUntold = (e: unknown): string => `the screenshot failed: ${errorHeadline(e)}`;

const scaleRefused = (error: string): string => `the screenshot could not be scaled to the tree: ${error}`;

export const eyesOn = (adapter: Pick<DeviceAdapter, 'screenshot' | 'capture' | 'viewport'>, shares: () => boolean = () => true): Eyes => {
  type Sight = { png: RgbaImage; scale: number };
  /** One screenshot answers both questions of one tree, once: a later question must look again. */
  let last: { tree: UiNode; by: keyof Eyes; sight: Sight } | undefined;
  const look = async (tree: UiNode, by: keyof Eyes): Promise<Sight | { why: string }> => {
    const held = last;
    last = undefined;
    if (held !== undefined && held.tree === tree && held.by !== by && shares()) return held.sight;
    const seen = await sightOf(tree);
    if (!('why' in seen)) last = { tree, by, sight: seen };
    return seen;
  };
  const sightOf = async (tree: UiNode): Promise<Sight | { why: string }> => {
    let shot: Shot;
    try {
      shot = await captureShot(adapter);
    } catch (e) {
      return { why: screenshotUntold(e) };
    }
    let png: RgbaImage;
    try {
      png = shot.decode();
    } catch (e) {
      return { why: `the screenshot did not decode: ${errorHeadline(e)}` };
    }
    const { scale } = measuredFrameFor(tree, png, await witnessScreen(adapter));
    return scale.error !== undefined ? { why: scaleRefused(scale.error) } : { png, scale: scale.scale };
  };
  return {
    async fully(question) {
      if (question.edges.length === 0) return { sees: 'own' };
      const seen = await look(question.tree, 'fully');
      return 'why' in seen ? unseen(question, seen.why) : judgeEyes(seen.png, seen.scale, question);
    },
    async order(question) {
      const seen = await look(question.tree, 'order');
      return 'why' in seen ? untoldAll(question, seen.why) : judgeOrder(seen.png, seen.scale, question);
    },
  };
};

export const orderOfFrame = (frame: MeasuredFrame, question: PairQuestion): readonly OrderSeen[] =>
  frame.scale.error !== undefined ? untoldAll(question, scaleRefused(frame.scale.error)) : judgeOrder(frame.image, frame.scale.scale, question);

/**
 * For an element whose tree lists no scroll view (idb): a row past the clip is listed as laid out, and what shows there
 * is the background beneath.
 * docs/bugs/2026-10-16-lab-ios-idb-lists-no-scroll-view-rows-past-its-clip-read-as-drawn.md
 */
export type ApartSeen = { readonly seen: 'apart' } | { readonly seen: 'blends'; readonly colour: string } | { readonly seen: 'untold'; readonly why: string };

/**
 * In square tree units, for a stray pixel. A count, not a share: a small mark on a large element still tells it apart.
 */
const OWN_PIXELS_MAX = 1;

/** In tree units. */
const BESIDE_DEPTH = 8;

export function apartOfFrame(frame: MeasuredFrame, region: Rect): ApartSeen {
  if (frame.scale.error !== undefined) return { seen: 'untold', why: scaleRefused(frame.scale.error) };
  const { image } = frame;
  const { scale } = frame.scale;
  const readable = (r: Rect): EdgeBounds | undefined => {
    const on = pngRegion(r, scale, image);
    return on === undefined || on.x1 - on.x0 < FLANK_MIN_PX || on.y1 - on.y0 < FLANK_MIN_PX ? undefined : on;
  };
  const at = readable(region);
  if (at === undefined) return { seen: 'untold', why: 'the region lies off the screenshot, or too thin on it to read' };
  const own = sampleDominant(image, [at])?.rgb;
  if (own === undefined) return { seen: 'apart' };
  const { near, total } = nearCount(image, at, own, EYES_SAME_DE);
  if (total - near > OWN_PIXELS_MAX * scale * scale) return { seen: 'apart' };
  const d = BESIDE_DEPTH;
  const { x, y, width, height } = region;
  const strips = [
    { x, y: y - d, width, height: d },
    { x, y: y + height, width, height: d },
    { x: x - d, y, width: d, height },
    { x: x + width, y, width: d, height },
  ].flatMap((r) => readable(r) ?? []);
  const plain = strips.flatMap((strip) => {
    const colour = sampleDominant(image, [strip])?.rgb;
    return colour === undefined || !oneColour(image, strip, colour) ? [] : [colour];
  });
  if (plain.length === 0) return { seen: 'untold', why: 'no plain screen beside it' };
  return plain.some((c) => distance(c, own) <= EYES_SAME_DE) ? { seen: 'blends', colour: rgbToHex(own) } : { seen: 'apart' };
}

export const untoldAll = (question: PairQuestion, why: string): readonly OrderSeen[] =>
  question.asks === 'clear'
    ? question.pairs.map((pair) => ({ peer: pair.peer, as: clearAs(pair), seen: 'untold', why }))
    : question.pairs.map(({ peer }) => ({ peer, as: 'order', seen: 'untold', why }));

const clearAs = (pair: ClearPair): SeenAs => (pair.link === undefined ? 'margin' : 'link');

export function judgeEyes(png: RgbaImage, scale: number, q: EyesQuestion): EyesAnswer {
  const answers = q.edges.map(({ edge, by }) => (by === CLIP_LINE ? judgeClipLine(png, scale, q.region, edge) : judgeEdge(png, scale, q.region, { edge, by })));
  const surfaces = answers.filter((a): a is Extract<EyesAnswer, { sees: 'surface' }> => a.sees === 'surface');
  if (surfaces.length > 0) return surfaces.reduce((a, b) => (b.depth > a.depth ? b : a));
  return answers.find((a) => a.sees === 'unjudged') ?? { sees: 'own' };
}

/**
 * Android lists a control's touch target, larger than what it draws: a band in the background's colour may be its own
 * margin, so it is `unjudged`.
 */
function judgeEdge(png: RgbaImage, scale: number, regionRect: Rect, { edge, by: neighbour }: FlushNeighbour): EyesAnswer {
  const unjudged = (why: string): EyesAnswer => ({ sees: 'unjudged', edge, by: neighbour, why });
  const region = pngRegion(regionRect, scale, png);
  const by = pngRegion(neighbour.rect, scale, png);
  if (region === undefined || by === undefined) return unjudged('the element or the node beside it lies off the screenshot');
  const axis = axisOfEdge(edge);
  const flanks = flanksBeside(by, axis, png);
  const colours = flanks.map((f) => sampleDominant(png, [f])?.rgb);
  if (flanks.length === 0 || colours.some((c, i) => c === undefined || !oneColour(png, flanks[i]!, c))) return unjudged('no plain surface beside that node to read its colour from');
  const surface = colours[0]!;
  if (colours.some((c) => distance(c!, surface) > EYES_SAME_DE)) return unjudged('the surface beside that node is not one colour');
  const lines = axis === 'vertical' ? region.y1 - region.y0 : region.x1 - region.x0;
  let band = 0;
  while (band < lines && oneColour(png, lineOf(region, edge, band), surface)) band++;
  const depth = Math.round(band / scale);
  if (depth <= PIXEL_OVERLAP_SLACK) return { sees: 'own' };
  const past = pastBand(region, edge, band);
  const own = past === undefined ? undefined : sampleDominant(png, [past])?.rgb;
  if (past === undefined || own === undefined) return unjudged(`it reads that surface's colour ${rgbToHex(surface)} to its far edge`);
  const apart = distance(own, surface);
  if (apart <= EYES_APART_DE) return unjudged(`its own colour ${rgbToHex(own)} and that surface's ${rgbToHex(surface)} are too close to tell apart (ΔE ${apart.toFixed(2)})`);
  const beside = flanksBeside(past, axis, png);
  if (beside.length === 0) return unjudged('nothing of the screen beside it to tell its own margin from that surface');
  if (beside.some((f) => oneColour(png, f, surface))) return unjudged(`the screen beside it shows that surface's colour ${rgbToHex(surface)} too: the band may be its own margin over that background`);
  return { sees: 'surface', edge, by: neighbour, depth, surface: rgbToHex(surface), own: rgbToHex(own) };
}

/** Never `unjudged`: a clip line is looked for, not suspected, so missing evidence answers `own`. */
function judgeClipLine(png: RgbaImage, scale: number, regionRect: Rect, edge: Edge): EyesAnswer {
  const own: EyesAnswer = { sees: 'own' };
  const region = pngRegion(regionRect, scale, png);
  if (region === undefined) return own;
  const axis = axisOfEdge(edge);
  const surface = sampleDominant(png, [lineOf(region, edge, 0)])?.rgb;
  if (surface === undefined) return own;
  const asScreen = (line: EdgeBounds): boolean => {
    const beside = flanksBeside(line, axis, png);
    return oneColour(png, line, surface) && beside.length > 0 && beside.every((f) => oneColour(png, f, surface));
  };
  const lines = axis === 'vertical' ? region.y1 - region.y0 : region.x1 - region.x0;
  let band = 0;
  while (band < lines && asScreen(lineOf(region, edge, band))) band++;
  const depth = Math.round(band / scale);
  if (depth <= PIXEL_OVERLAP_SLACK) return own;
  const past = pastBand(region, edge, band);
  const drawn = past === undefined ? undefined : sampleDominant(png, [past])?.rgb;
  if (past === undefined || drawn === undefined || distance(drawn, surface) <= EYES_APART_DE) return own;
  const beside = flanksBeside(past, axis, png);
  if (beside.length === 0 || !beside.every((f) => plainOtherThan(png, f, surface))) return own;
  return { sees: 'surface', edge, by: CLIP_LINE, depth, surface: rgbToHex(surface), own: rgbToHex(drawn) };
}

function plainOtherThan(png: RgbaImage, strip: EdgeBounds, from: Rgb): boolean {
  const colour = sampleDominant(png, [strip])?.rgb;
  return colour !== undefined && distance(colour, from) > EYES_APART_DE && oneColour(png, strip, colour);
}

function flanksBeside(r: EdgeBounds, axis: ScrollAxis, png: { width: number; height: number }): EdgeBounds[] {
  const strips: EdgeBounds[] =
    axis === 'vertical'
      ? [
        { x0: 0, y0: r.y0, x1: r.x0, y1: r.y1 },
        { x0: r.x1, y0: r.y0, x1: png.width, y1: r.y1 },
      ]
    : [
        { x0: r.x0, y0: 0, x1: r.x1, y1: r.y0 },
        { x0: r.x0, y0: r.y1, x1: r.x1, y1: png.height },
      ];
  return strips.filter((f) => (axis === 'vertical' ? f.x1 - f.x0 : f.y1 - f.y0) >= FLANK_MIN_PX);
}

function pastBand(r: EdgeBounds, edge: Edge, band: number): EdgeBounds | undefined {
  const rest: EdgeBounds =
    edge === 'bottom' ? { ...r, y1: r.y1 - band } : edge === 'top' ? { ...r, y0: r.y0 + band } : edge === 'right' ? { ...r, x1: r.x1 - band } : { ...r, x0: r.x0 + band };
  return rest.x1 > rest.x0 && rest.y1 > rest.y0 ? rest : undefined;
}

/** Low on purpose: a false `untold` only keeps a refusal, a false order unlocks a tap. */
const AROUND_SHARE = 0.25;

/**
 * Asymmetric on purpose: the target seen on top unlocks a tap, so any missing evidence is `untold`.
 * docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md
 */
export function judgeOrder(png: RgbaImage, scale: number, q: PairQuestion): readonly OrderSeen[] {
  if (q.asks === 'clear') return q.pairs.map((pair) => ({ peer: pair.peer, as: clearAs(pair), ...(pair.link === undefined ? judgeClear(png, scale, pair) : judgeLink(png, scale, pair, pair.link.past)) }));
  return q.pairs.map((pair) => ({ peer: pair.peer, ...judgePair(png, scale, pair) }));
}

/**
 * Strict counts, not `oneColour`'s share: a one-pixel line of ink across the overlap must not read as clear.
 * docs/adr/0026-a-text-in-a-controls-touch-margin-is-judged-by-the-eyes.md
 */
function judgeClear(png: RgbaImage, scale: number, pair: ClearPair): Seen {
  const untold = (why: string): Seen => ({ seen: 'untold', why });
  const beside = landBeside(png, scale, pair.beside);
  if (beside.length === 0) return untold('no part of it shows beside the text');
  const own = sampleDominant(png, beside)?.rgb;
  if (own === undefined) return untold('it is not one colour beside the text');
  const plain = (b: EdgeBounds): boolean => {
    const { near, total } = nearCount(png, b, own, EYES_SAME_DE);
    return total - near <= OWN_PIXELS_MAX * scale * scale;
  };
  if (!beside.every(plain)) return untold('it is not one colour beside the text');
  const overlap = pngRegion(pair.overlap, scale, png);
  if (overlap === undefined || overlap.x1 <= overlap.x0 || overlap.y1 <= overlap.y0) return untold('the overlap lies off the screenshot');
  const { near, total } = nearCount(png, overlap, own, EYES_SAME_DE);
  const shows = rgbToHex(sampleDominant(png, [overlap])?.rgb ?? own);
  if (total - near <= OWN_PIXELS_MAX * scale * scale) return { seen: 'clear', overlap: shows, beside: rgbToHex(own) };
  return { seen: 'under', overlap: shows, own: rgbToHex(own), other: rgbToHex(commonestApart(png, overlap, own)) };
}

function judgePair(png: RgbaImage, scale: number, pair: OrderPair): PairSeen {
  const untold = (why: string): PairSeen => ({ as: 'order', seen: 'untold', why });
  const land = (rects: readonly Rect[]): EdgeBounds[] =>
    rects.flatMap((r) => {
      const at = pngRegion(r, scale, png);
      // One pixel in from each edge, off the antialiasing between the two.
      const on = at === undefined ? undefined : { x0: at.x0 + 1, y0: at.y0 + 1, x1: at.x1 - 1, y1: at.y1 - 1 };
      return on === undefined || on.x1 - on.x0 < FLANK_MIN_PX || on.y1 - on.y0 < FLANK_MIN_PX ? [] : [on];
    });
  // The slice catches a surface that runs on only a point or two past the edge, too little to show in the whole strip.
  const landAround = (strips: readonly AroundStrip[]): EdgeBounds[] =>
    strips.flatMap(({ rect, against }) => {
      const whole = land([rect]);
      const at = pngRegion(rect, scale, png);
      const slice = at === undefined ? undefined : sliceAgainst(at, against);
      return slice === undefined ? whole : [...whole, slice];
    });
  const sides = [
    { name: 'it', bands: land(pair.nodeBands), around: landAround(pair.nodeAround) },
    { name: 'the other', bands: land(pair.peerBands), around: landAround(pair.peerAround) },
  ] as const;
  const bare = judgeWrapper(png, scale, pair, sides[1].bands, sides[1].around);
  if (bare !== undefined) return { as: 'wrapper', ...bare };
  const colours: Rgb[] = [];
  for (const { name, bands } of sides) {
    if (bands.length === 0) return untold(`no part of ${name} shows beside the overlap`);
    const dominants = bands.map((b) => sampleDominant(png, [b]));
    const first = dominants[0];
    if (first === undefined || dominants.some((d) => d === undefined || d.share < DOMINANT_SHARE || distance(d.rgb, first.rgb) > EYES_SAME_DE)) return untold(`${name} is not one colour beside the overlap`);
    colours.push(first.rgb);
  }
  const [own, other] = colours as [Rgb, Rgb];
  const beside = land(pair.beside);
  if (beside.length === 0) return untold('no screen beside the two to tell a drawn surface from');
  for (const [i, { name, around }] of sides.entries()) {
    if (around.length === 0) return untold(`nothing around ${name} past its edge to tell a drawn surface from`);
    const colour = colours[i]!;
    if ([...around, ...beside].some((strip) => nearShare(png, strip, colour, EYES_APART_DE) >= AROUND_SHARE)) {
      return untold(`${name} shows the colour around it ${rgbToHex(colour)} beside the overlap: it may draw nothing there`);
    }
  }
  const apart = distance(own, other);
  if (apart <= DEFAULT_TOLERANCE_DE) return untold(`the two look alike (ΔE ${apart.toFixed(2)})`);
  const [overlap] = land([pair.overlap]);
  const shows = overlap === undefined ? undefined : sampleDominant(png, [overlap]);
  if (shows === undefined || shows.share < DOMINANT_SHARE) return untold('the overlap is not one colour');
  const toOwn = distance(shows.rgb, own);
  const toOther = distance(shows.rgb, other);
  const hexes = { overlap: rgbToHex(shows.rgb), own: rgbToHex(own), other: rgbToHex(other) };
  // Both halves are needed: with the sides only just over DEFAULT_TOLERANCE_DE apart, a blend can lie near both.
  if (toOwn <= EYES_APART_DE && toOther > DEFAULT_TOLERANCE_DE) return { as: 'order', seen: 'over', ...hexes };
  if (toOther <= EYES_APART_DE && toOwn > DEFAULT_TOLERANCE_DE) return { as: 'order', seen: 'under', ...hexes };
  return untold(`the overlap shows neither (ΔE ${toOwn.toFixed(2)} to it, ${toOther.toFixed(2)} to the other)`);
}

/** One pixel is skipped against the control: antialiasing. */
function sliceAgainst(at: EdgeBounds, against: Edge): EdgeBounds | undefined {
  const deep = 1 + FLANK_MIN_PX;
  const across = against === 'top' || against === 'bottom' ? { x0: at.x0 + 1, x1: at.x1 - 1 } : { y0: at.y0 + 1, y1: at.y1 - 1 };
  const slice: EdgeBounds =
    against === 'bottom'
      ? { ...at, ...across, y0: at.y1 - deep, y1: at.y1 - 1 }
      : against === 'top'
        ? { ...at, ...across, y0: at.y0 + 1, y1: at.y0 + deep }
        : against === 'right'
          ? { ...at, ...across, x0: at.x1 - deep, x1: at.x1 - 1 }
          : { ...at, ...across, x0: at.x0 + 1, x1: at.x0 + deep };
  const fits = against === 'top' || against === 'bottom' ? at.y1 - at.y0 >= deep : at.x1 - at.x0 >= deep;
  return fits && slice.x1 - slice.x0 >= FLANK_MIN_PX && slice.y1 - slice.y0 >= FLANK_MIN_PX ? slice : undefined;
}
