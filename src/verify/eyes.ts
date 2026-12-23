import { rectIntersection, type DeviceAdapter, type Rect, type ScrollAxis, type UiNode } from '../adapters/types.js';
import { axisOfEdge, PIXEL_OVERLAP_SLACK, type Edge } from '../ui-tree/geometry.js';
import type { FlushNeighbour } from '../ui-tree/later-edges.js';
import { CLIP_LINE, unseen, type AroundStrip, type ClearPair, type Eyes, type EyesAnswer, type EyesQuestion, type OrderPair, type PairQuestion, type PastStrip } from '../ui-tree/eyes.js';
import type { OrderSeen, PairSeen } from '../ui-tree/seen-order.js';
import { errorHeadline } from '../util/error-message.js';
import { measuredFrameFor, pngRegion, witnessScreen, type EdgeBounds, type MeasuredFrame, type RgbaImage } from './capture.js';
import { ciede2000, rgbToHex, srgbToLab, type Rgb } from './ciede2000.js';
import { DEFAULT_TOLERANCE_DE, sampleDominant } from './color-parity.js';
import { captureShot, type Shot } from './shot.js';

/** Why a pair is `untold` when the screenshot threw: its first line, as every capture caller quotes it. */
export const screenshotUntold = (e: unknown): string => `the screenshot failed: ${errorHeadline(e)}`;

/** Why a pair is `untold` when the tree refused to scale the screenshot (verify/capture.ts#measuredFrameFor). */
const scaleRefused = (error: string): string => `the screenshot could not be scaled to the tree: ${error}`;

/**
 * THE EYES' production adapter (ui-tree/eyes.ts has the concept and the triggers): for either question one screenshot,
 * decoded and scaled against the question's tree as every pixel reader's (verify/capture.ts#measuredFrameFor), judged
 * by `judgeEyes` or `judgeOrder` (which judges a clear question by `judgeClear`). Never throws: a screenshot that fails, a png that does not decode, a scale the tree
 * refuses is `unjudged` (every pair `untold`), said why.
 */
export const eyesOn = (adapter: Pick<DeviceAdapter, 'screenshot' | 'capture' | 'viewport'>): Eyes => {
  /** The screenshot as `tree` scales it, or why there is none. An Android capture is raw pixels (D19): no decode. */
  const look = async (tree: UiNode): Promise<{ png: RgbaImage; scale: number } | { why: string }> => {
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
      const seen = await look(question.tree);
      // A failure before any edge is judged is said as ui-tree/eyes.ts#unseen says it.
      return 'why' in seen ? unseen(question, seen.why) : judgeEyes(seen.png, seen.scale, question);
    },
    async order(question) {
      const seen = await look(question.tree);
      return 'why' in seen ? untoldAll(question, seen.why) : judgeOrder(seen.png, seen.scale, question);
    },
  };
};

/**
 * The order question answered from a frame already captured (verify/capture.ts#MeasuredFrame) — the pixel assert's,
 * which captures one anyway (verify/pixel-poll.ts): no second screenshot. A frame whose scale the tree refused is every
 * pair `untold`, said why.
 */
export const orderOfFrame = (frame: MeasuredFrame, question: PairQuestion): readonly OrderSeen[] =>
  frame.scale.error !== undefined ? untoldAll(question, scaleRefused(frame.scale.error)) : judgeOrder(frame.image, frame.scale.scale, question);

/**
 * THE EYES' THIRD QUESTION — does the colour assert's region read as THE SCREEN BESIDE IT? Asked of an element whose
 * tree cannot tell where it is drawn (ui-tree/scroll-clips.ts#DrawnUntold: idb's flat list, which lists no scroll view),
 * on the frame the assert captures anyway (verify/pixel-poll.ts#pollPixels), as the order question is
 * (`orderOfFrame`): no capture added.
 *
 * Why: under idb a row past its scroll view's clip is listed at its laid-out frame, and what the capture shows there
 * is whatever lies beneath — the lab's `scroll-bounded` O (`51,620 300x64`, wholly below `lower`, which ends at 560)
 * passed a colour assert on the white background (#FFFFFF, 100 % of its region), and `carousel-in-list`'s C, right of
 * its carousel, on the page's #EEEEEE. The tree cannot see the clip; the screenshot can see that the region holds
 * nothing but the colour around it.
 * docs/bugs/2026-10-16-lab-ios-idb-lists-no-scroll-view-rows-past-its-clip-read-as-drawn.md
 *
 * The answer (`ApartSeen`):
 * - `blends`: the region holds nothing of its own (OWN_PIXELS_MAX: at most one point's worth of its pixels further than
 *   EYES_SAME_DE from its dominant) and a plain strip of the screen beside it (`BESIDE_DEPTH` deep, above, below, left
 *   or right, each one colour: `oneColour`) is that colour too — nothing in the frame tells the element from what lies around it, so the assert fails closed
 *   rather than certify the background;
 * - `apart`: it is not — the region shows something of its own (a label, a border), or no strip beside it is its colour;
 * - `untold`: the frame cannot say (`why`: its scale refused, the region off it, no plain strip beside it) — the
 *   assert measures the region.
 * What it costs: an element genuinely drawn in the colour of the screen around it with nothing at all of its own (an
 * empty, unbordered white card on a white page) fails closed under idb too — it is told apart from the background by
 * nothing in the frame either; under WDA, which lists the scroll views, it is measured. Measured over every node idb
 * lists in every iOS lab capture: only O and C blend (tests/verify/eyes-apart.test.ts). What it does not see is
 * measured, so it can PASS on what lies beneath the clip: anything of that beneath in the region (a separator, a
 * shadow, text: more than a point of it reads `apart`), and no plain strip beside it (`untold`). Asked on a frame
 * settled over the region only too (verify/pixel-poll.ts#blendsUntold): a strip beside still moving is no plain strip.
 */
export type ApartSeen = { readonly seen: 'apart' } | { readonly seen: 'blends'; readonly colour: string } | { readonly seen: 'untold'; readonly why: string };

/**
 * A region holds NOTHING OF ITS OWN when at most this many points' worth of its pixels (scale² px each) lie further than
 * EYES_SAME_DE from its dominant (`apartOfFrame`) — a count, not a share, so a large element with a small mark of its
 * own (a short label on a wide row, a chevron on a card) is not read as blank by its area. An element drawn where it is
 * listed shows something: a label, a placeholder, a border, an outline's antialiasing — glyphs and strokes are hundreds
 * of pixels at 3x. A screenshot is pixel-exact (EYES_APART_DE), so what lies beneath a clip shows exactly zero; the one
 * point's allowance is for a stray pixel, not for noise. Measured over every node idb lists in the 32 iOS lab captures
 * of 2026-10-20 (all 393, not only the lab's ids), the strip beside it its colour: O and C 0 px off their dominant
 * (#FFFFFF, #EEEEEE); every other node at least 777 px (own-parts' I; the white `sheet-long-list` rows labelled
 * "Row N", 25728 pt², 1674 px and more).
 */
const OWN_PIXELS_MAX = 1;

/**
 * How deep each strip of the screen beside the region is read, in tree units (`apartOfFrame`): a fixed depth on all four
 * sides, not `flanksBeside`'s strips across one axis to the screen's edge — the region is asked whether it reads as the
 * screen right around it, not whether a band of it runs on beside it as the fully question's edges are.
 */
const BESIDE_DEPTH = 8;

/** The colour assert's region against the screen beside it, on a frame already captured (`ApartSeen`). */
export function apartOfFrame(frame: MeasuredFrame, region: Rect): ApartSeen {
  if (frame.scale.error !== undefined) return { seen: 'untold', why: scaleRefused(frame.scale.error) };
  const { image } = frame;
  const { scale } = frame.scale;
  /** `r` on the png, when FLANK_MIN_PX wide and tall at least there — else too little of it to tell a colour by. */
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

export const untoldAll = (question: PairQuestion, why: string): readonly OrderSeen[] => question.pairs.map(({ peer }) => ({ peer, seen: 'untold', why }));

/**
 * Two colours read as one surface: CIEDE2000 within this — about one just-noticeable difference. Measured on the
 * lab's k7 stop (Android, emulator-5554, `form-keyboard` after one stroke): every row of the bar's padding is exactly
 * `#F2F2F7` (ΔE 0.00 to the colour beside `Continue`), the field's rows `#FFFFFF`, ΔE 3.64 from it.
 */
export const EYES_SAME_DE = 1.0;

/**
 * The surface's colour and the target's own must lie further apart than this for a band to be told from the target:
 * twice `EYES_SAME_DE`, so no row can read as both. k7's pair, `#F2F2F7` against `#FFFFFF`, lies 3.64 apart — told
 * apart here, though under the colour assert's own tolerance (color-parity.ts#DEFAULT_TOLERANCE_DE, 8) and in one
 * 4-bit bucket of its sampler (`sampleDominant`): a colour ASSERT could not tell them, a row-by-row reading against
 * the two references can, because a screenshot of a drawn surface is pixel-exact (no noise on the measured rows).
 * Closer pairs are `unjudged`, and the reply says the tree's claim could not be checked.
 */
export const EYES_APART_DE = 2.0;

/** A line (a row along a top or bottom edge, a column along a side edge), or a strip, is one colour when this share of its pixels lies within EYES_SAME_DE of it — an outline's few pixels at a line's ends aside. Counted pixel by pixel, unbucketed (`oneColour`). */
const LINE_SHARE = 0.9;

/** A strip beside the neighbour or the target narrower than this (png px) is no plain surface to read: an antialiased edge. */
const FLANK_MIN_PX = 4;

/**
 * The judge, pure over a decoded png at `scale` px per tree unit — each edge of the question on its own (a flush
 * neighbour's, `judgeEdge`; a clip line's, `judgeClipLine`), one png: the deepest band of a surface any edge shows,
 * else the first edge it could not tell, else `own`.
 */
export function judgeEyes(png: RgbaImage, scale: number, q: EyesQuestion): EyesAnswer {
  const answers = q.edges.map(({ edge, by }) => (by === CLIP_LINE ? judgeClipLine(png, scale, q.region, edge) : judgeEdge(png, scale, q.region, { edge, by })));
  const surfaces = answers.filter((a): a is Extract<EyesAnswer, { sees: 'surface' }> => a.sees === 'surface');
  if (surfaces.length > 0) return surfaces.reduce((a, b) => (b.depth > a.depth ? b : a));
  return answers.find((a) => a.sees === 'unjudged') ?? { sees: 'own' };
}

/**
 * One flush edge:
 * 1. THE SURFACE's colour: the strips of the screen BESIDE the neighbour along the edge's axis, on the neighbour's own
 *    rows (columns) — where its surface draws if it draws past its node, and where no node of it lies (the bar's
 *    padding beside `Continue`, x 0–55 and 1025–1080). Each strip at least FLANK_MIN_PX wide and one colour
 *    (`oneColour`), all of them one colour; none — a neighbour as wide as the screen, which the trigger leaves unasked
 *    (ui-tree/eyes.ts#spansScreen) — is `unjudged`.
 * 2. THE BAND: the lines of the target's region from the edge inward, each across the region's whole extent, while a
 *    line is one colour with the surface's (`oneColour`). No deeper than the pixel slack (geometry.ts
 *    #PIXEL_OVERLAP_SLACK, an edge's antialiasing): `own`.
 * 3. THE TARGET's own colour: the dominant of the region PAST the band — what of it the band leaves, never its rows
 *    (a band two thirds of a label deep leaves the label's glyphs). None left, or one within EYES_APART_DE of the
 *    surface's: `unjudged`, too close to tell.
 * 4. ITS OWN MARGIN: Android dumps a control's touch target, bigger than what it draws, so a band of the colour the
 *    screen shows around the target may be the target's own margin over that background, no surface at all. The
 *    strips of the screen beside the target on the lines past the band (each FLANK_MIN_PX wide): none, or any one
 *    colour with the surface's, is `unjudged` — the band cannot be told from that margin.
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

/**
 * A clip line at `edge` (ui-tree/eyes.ts#ClipLine): a scroll view the tree does not list, cutting the target there —
 * what lies beneath its clip showing on the target's rows past it, the same as on the screen beside them. Never
 * `unjudged`: a clip line is looked for, not suspected, so wherever the evidence below is missing the answer is `own`.
 * 1. THE BAND: the lines of the target's region from the edge inward, each across the region's whole extent, while the
 *    line is one colour with the outermost line's (`oneColour`), and the screen BESIDE it on the line's own rows
 *    (columns) — each strip FLANK_MIN_PX wide at least, at least one — is that colour too. No deeper than the pixel
 *    slack: `own`.
 * 2. THE TARGET's own colour: the dominant past the band, further than EYES_APART_DE from the band's — else `own`.
 * 3. THE LINE: the screen beside the target on the rows past the band (each FLANK_MIN_PX wide, at least one), every
 *    strip of it a plain colour of its own (`oneColour` with its dominant) further than EYES_APART_DE from the band's —
 *    the screen changes at the line as the target does, to what a scroll view's background is. Else `own`: a target
 *    whose own margin is the colour of a page that runs on beside all of it (a label's padding) is no cut, nor one in
 *    a row of drawn neighbours whose rows beside it mix their fills with that margin's colour (a keyboard's keys, each
 *    rect holding the gap below its cap; a row of padded chips) — measured over every node idb lists in every iOS
 *    lab capture, only P and S read cut (tests/verify/eyes-clip-line.test.ts).
 * Measured, the lab's `scroll-bounded` under idb: P's bottom 24 pt (330–354) and S's 56 (560–616) #FFFFFF across their
 * columns and beside them; beside their drawn rows `upper`'s and `lower`'s #EEEEEE.
 * docs/bugs/2026-10-16-lab-ios-idb-lists-no-scroll-view-rows-past-its-clip-read-as-drawn.md
 */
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

const distance = (a: Rgb, b: Rgb): number => ciede2000(srgbToLab(...a), srgbToLab(...b));

/**
 * `bounds` is one colour with `ref`: LINE_SHARE of its pixels within EYES_SAME_DE of it, each pixel judged as it is —
 * never through `sampleDominant`'s 4-bit buckets, which put #FFFFFF and #F2F2F7 in one (a line half of each would read
 * one colour, its mean between them).
 */
function oneColour(png: RgbaImage, bounds: EdgeBounds, ref: Rgb): boolean {
  return nearShare(png, bounds, ref, EYES_SAME_DE) >= LINE_SHARE;
}

/** The share of `bounds`' pixels within `within` (ΔE00) of `ref` (`nearCount`'s); 0 for an empty one. */
function nearShare(png: RgbaImage, bounds: EdgeBounds, ref: Rgb, within: number): number {
  const { near, total } = nearCount(png, bounds, ref, within);
  return total === 0 ? 0 : near / total;
}

/** How many of `bounds`' pixels lie within `within` (ΔE00) of `ref`, of how many, each pixel judged as it is. */
function nearCount(png: RgbaImage, bounds: EdgeBounds, ref: Rgb, within: number): { readonly near: number; readonly total: number } {
  const { data, width } = png;
  const memo = new Map<number, boolean>();
  let total = 0;
  let near = 0;
  for (let y = bounds.y0; y < bounds.y1; y++) {
    for (let x = bounds.x0; x < bounds.x1; x++) {
      const o = (y * width + x) * 4;
      const key = (data[o]! << 16) | (data[o + 1]! << 8) | data[o + 2]!;
      let hit = memo.get(key);
      if (hit === undefined) {
        hit = distance([data[o]!, data[o + 1]!, data[o + 2]!], ref) <= within;
        memo.set(key, hit);
      }
      total++;
      if (hit) near++;
    }
  }
  return { near, total };
}

/**
 * The strips of the screen beside `r` across the edge's axis (geometry.ts#axisOfEdge) — for a top or bottom edge's
 * (`vertical`) left and right of it, on its rows; for a side edge's above and below it, on its columns — each kept only
 * when at least FLANK_MIN_PX wide, a plain surface to read rather than an antialiased edge.
 */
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

/** What of `r` lies past a band `band` lines deep from `edge`; undefined when the band takes it all. */
function pastBand(r: EdgeBounds, edge: Edge, band: number): EdgeBounds | undefined {
  const rest: EdgeBounds =
    edge === 'bottom' ? { ...r, y1: r.y1 - band } : edge === 'top' ? { ...r, y0: r.y0 + band } : edge === 'right' ? { ...r, x1: r.x1 - band } : { ...r, x0: r.x0 + band };
  return rest.x1 > rest.x0 && rest.y1 > rest.y0 ? rest : undefined;
}

/** The `i`-th one-pixel line of `r` from `edge` inward, across its whole extent. */
function lineOf(r: EdgeBounds, edge: Edge, i: number): EdgeBounds {
  switch (edge) {
    case 'bottom':
      return { ...r, y0: r.y1 - 1 - i, y1: r.y1 - i };
    case 'top':
      return { ...r, y0: r.y0 + i, y1: r.y0 + i + 1 };
    case 'right':
      return { ...r, x0: r.x1 - 1 - i, x1: r.x1 - i };
    case 'left':
      return { ...r, x0: r.x0 + i, x1: r.x0 + i + 1 };
  }
}

/** The order judge counts a band's or the overlap's dominant colour only when it holds at least this share of the region (`sampleDominant`): a region mostly one surface. */
const DOMINANT_SHARE = 0.5;

/**
 * A strip around a control (or of the screen beside the two) shows a side's colour when this share of its pixels lies
 * within EYES_APART_DE of it — low on purpose, the unsafe direction being a band that shows what lies behind it: a
 * quarter of the strip is enough to keep the order untold. The lab's blur-menu: 0.00 of every strip (W's teal, C's
 * blurred green, against the grey gap above W, the blurred backdrop below C and the screen beside the two).
 */
const AROUND_SHARE = 0.25;

/**
 * THE ORDER JUDGE, pure over a decoded png at `scale` px per tree unit — each pair of the question on its own
 * (ui-tree/eyes.ts#OrderPair), one png. Asymmetric on purpose: telling the PEER on top only confirms a refusal; telling
 * the TARGET on top unlocks a tap, so each rule below answers `untold` (the listing's untold order, the refusal kept)
 * wherever its evidence is missing — what one frame cannot tell apart at all is ADR 0024's residuals 2 and 7 (a
 * text-only peer over a surface ending within a pixel of its edges; a peer on top drawn in two tones split exactly at the target's
 * edge, its part over the overlap the target's own colour — each pixel for pixel the target on top):
 * 1. Each side's bands, landed in the png (`pngRegion`, one pixel in from each edge against antialiasing), each at least
 *    FLANK_MIN_PX on both sides; none on a side — untold.
 * 2. Each side one colour: every band's dominant (`sampleDominant`) at least DOMINANT_SHARE of it, all of a side within
 *    EYES_SAME_DE of each other — else untold: a side showing two surfaces (mp-native's chooser row, whose band above
 *    its overlap is the card's gap and whose side bands are its own dimmed row) is not read.
 * 3. THE OPACITY GUARD: what lies around each control — the strips just outside it beside each band, past the edge the
 *    band faces and sideways past its two side edges on the band's rows (`OrderPair.nodeAround`, `peerAround`), each
 *    read whole and as its thin slice against the control (`sliceAgainst`: the antialiased pixel skipped, then
 *    FLANK_MIN_PX), and the screen beside the two on the overlap's rows (`beside`). No screen beside, or nothing around
 *    a side, untold; a side's colour on AROUND_SHARE of any such strip or slice (within EYES_APART_DE), untold: that control may draw nothing there, its band showing what lies behind it — a text-only
 *    button over a coloured row lets the row show through the overlap, which would read as the row on top while a tap
 *    there hits the button; over an inset card, the card runs on past the button's edge — ahead or sideways — where
 *    the screen beside the two is another colour — two png pixels of run-on fill the slice to AROUND_SHARE. A surface
 *    that ends within one png pixel of the transparent control's edges (that pixel the antialiasing every slice skips)
 *    runs on nowhere it reads: one frame cannot tell it (ADR 0024's residual 2).
 * 4. The two sides farther apart than the colour assert's tolerance (color-parity.ts#DEFAULT_TOLERANCE_DE, 8) — else
 *    untold, the two look alike. The lab's menu: 17.69 (W's teal against C's blurred green).
 * 5. The overlap's dominant (of DOMINANT_SHARE) within EYES_APART_DE of exactly one side and farther than that
 *    tolerance from the other: that side is drawn on top. Else untold — a frame mid-fade reads a blend. The lab: 0.00
 *    to W's band, 17.69 to C's.
 * Before them, a peer that may be the target's own wrapper is asked whether it paints anything at all (`judgeWrapper`).
 * docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md
 */
export function judgeOrder(png: RgbaImage, scale: number, q: PairQuestion): readonly OrderSeen[] {
  if (q.asks === 'clear') return q.pairs.map((pair) => ({ peer: pair.peer, ...(pair.link === undefined ? judgeClear(png, scale, pair) : { ...judgeLink(png, scale, pair, pair.link.past), link: true as const }) }));
  return q.pairs.map((pair) => ({ peer: pair.peer, ...judgePair(png, scale, pair) }));
}

/**
 * THE OVERLAP SEEN CLEAR, pure over a decoded png at `scale` px per tree unit (ui-tree/eyes.ts#ClearPair): does a text
 * in the control's touch margin (ui-tree/cover.ts#marginText) paint anything over it where the two overlap?
 * 1. THE CONTROL'S OWN ROWS beside the text (`beside`), landed in the png, each at least FLANK_MIN_PX wide, each held
 *    to their dominant as strictly as the overlap is below (at most OWN_PIXELS_MAX points' worth of strays, not
 *    `oneColour`'s LINE_SHARE: a line the control draws across its width, seen beside the text and missing from the
 *    overlap, is what an opaque text background hides) — else `untold`: no plain colour of the control's to compare with.
 * 2. THE OVERLAP, landed whole (no pixel in from its edges: a text's ink may lie on its very first row): every pixel of
 *    it within EYES_SAME_DE of that colour, at most OWN_PIXELS_MAX points' worth of strays (`nearCount`, the strict
 *    count `apartOfFrame` reads — not LINE_SHARE, which would pass a 1-px line of ink across a 6-px band) — `clear`:
 *    the text paints nothing a screenshot, an OCR crop or a colour sample of the control reads. Else `under`: it draws
 *    ink or a background of its own over the control (`other`: the commonest colour of what differs).
 * Asymmetric on purpose, as `judgePair`: `clear` excuses a cover, so it is said only when the overlap is the control's
 * colour to within OWN_PIXELS_MAX points' worth of strays, every missing piece of evidence `untold` (the cover
 * stands). Residuals (ADR 0026): one frame caught mid-animation (ADR 0013's); a text box over drawn content of the
 * same plain colour with no ink in the band (nothing visible is hidden); ink fainter than ΔE 1. Measured on the lab's
 * form-keyboard and form-errors: every overlap (6 and 11 px) #FFFFFF to the pixel, as the field's rows beside the
 * text.
 * docs/adr/0026-a-text-in-a-controls-touch-margin-is-judged-by-the-eyes.md
 */
function judgeClear(png: RgbaImage, scale: number, pair: ClearPair): PairSeen {
  const untold = (why: string): PairSeen => ({ seen: 'untold', why });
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

/** The strips of `rects` beside a node, landed whole in the png, each at least FLANK_MIN_PX wide. */
function landBeside(png: RgbaImage, scale: number, rects: readonly Rect[]): EdgeBounds[] {
  return rects.flatMap((r) => {
    const at = pngRegion(r, scale, png);
    return at === undefined || at.x1 - at.x0 < FLANK_MIN_PX || at.y1 <= at.y0 ? [] : [at];
  });
}

/**
 * A LINK ON ITS ROW, pure over a decoded png at `scale` px per tree unit (ui-tree/eyes.ts#ClearPair's `link`): is the
 * link the row's own content, drawn on the row's surface, or a cover with a surface of its own? Its ink is on the row
 * either way, so the row's colour is asked for on ROW_UNDER_LINK of it, not `judgeClear`'s strict count:
 * 1. THE ROW'S COLOUR, the dominant beside the link on each side, all within EYES_SAME_DE of each other — else `untold`.
 * 2. UNDER THE LINK that colour runs on (ROW_UNDER_LINK within EYES_SAME_DE) — else `under`: another surface, or a badge.
 * 3. NO EDGE OF ITS OWN along the link's sides, or its top and bottom where they lie on the row (`edgedAlong`,
 *    `edgedAcross`) — else `under`: a border or a shadow, a cover in the row's colour.
 * 4. PAST THE ROW (`past`) the same of the screen beside it: no edge across (`edgedAcross`), and that screen's one colour
 *    on LINE_SHARE of the strip, where it is FLANK_MIN_PX deep a pixel in from its edges — else `under`: the link paints
 *    there, so it paints over the row too. This is what tells a cover in the row's own colour (the lab's rn-row S), which
 *    rule 2 cannot. No one colour beside the strip: `untold`.
 * Residual (ADR 0024, its A230 amendment): a cover in the row's colour, without an edge, where the screen around is that
 * colour too (rn-row M) or that ends at the row's own edges, reads as content — the reply names it
 * (listed-beside.ts#ownContentText).
 */
function judgeLink(png: RgbaImage, scale: number, pair: ClearPair, past: readonly PastStrip[]): PairSeen {
  const untold = (why: string): PairSeen => ({ seen: 'untold', why });
  const beside = landBeside(png, scale, pair.beside);
  const own = surfaceOf(png, beside);
  if (own === undefined) return untold('it is not one colour beside the link');
  const at = pngRegion(pair.overlap, scale, png);
  if (at === undefined) return untold('the overlap lies off the screenshot');
  const shows = rgbToHex(sampleDominant(png, [at])?.rgb ?? own);
  const under: PairSeen = { seen: 'under', overlap: shows, own: rgbToHex(own), other: rgbToHex(commonestApart(png, at, own)) };
  if (nearShare(png, at, own, EYES_SAME_DE) < ROW_UNDER_LINK || edgedAlong(png, at, beside, own) || edgedAcross(png, at, beside)) return under;
  for (const { strip, outside } of past) {
    const landed = pngRegion(strip, scale, png);
    if (landed === undefined) continue;
    const flanking = landBeside(png, scale, outside);
    const screen = surfaceOf(png, flanking);
    if (screen === undefined) return untold('the screen beside the link past its edge is not one colour');
    const inner = { ...landed, y0: landed.y0 + 1, y1: landed.y1 - 1 };
    const deep = inner.y1 - inner.y0 >= FLANK_MIN_PX;
    if (edgedAcross(png, landed, flanking) || (deep && !oneColour(png, inner, screen))) return under;
  }
  return { seen: 'clear', overlap: shows, beside: rgbToHex(own) };
}

/**
 * The least share of a row's own colour under a link lying on it: a word's ink takes under a quarter of its box (the
 * lab's rn-row links, 9 to 17 % of theirs), a badge or a chip more, though it fill less than half.
 */
const ROW_UNDER_LINK = 0.75;

/** The lines of `r` from `edge` inward, FLANK_MIN_PX of them at most: where a border or a shadow of its own would lie. */
const rimOf = (r: EdgeBounds, edge: Edge): EdgeBounds[] =>
  Array.from({ length: Math.min(FLANK_MIN_PX, axisOfEdge(edge) === 'vertical' ? r.y1 - r.y0 : r.x1 - r.x0) }, (_, i) => lineOf(r, edge, i));

/**
 * An edge drawn down a side of `at`: a line just inside it with next to none of `ground` (1 - LINE_SHARE; a letter's
 * stem at the side leaves more), or one just outside it, on the strips `beside`, less than half `ground` (a shadow).
 */
function edgedAlong(png: RgbaImage, at: EdgeBounds, beside: readonly EdgeBounds[], ground: Rgb): boolean {
  const share = (line: EdgeBounds): number => nearShare(png, line, ground, EYES_SAME_DE);
  const inside = [...rimOf(at, 'left'), ...rimOf(at, 'right')];
  const outside = beside.flatMap((b) => rimOf(b, b.x0 < at.x0 ? 'right' : 'left'));
  return inside.some((line) => share(line) <= 1 - LINE_SHARE) || outside.some((line) => share(line) < DOMINANT_SHARE);
}

/** An edge drawn across the top or bottom of `at`: a line there less than half the colour the strips `beside` show on that very line — so a border the surface beneath draws across its whole width is none. */
function edgedAcross(png: RgbaImage, at: EdgeBounds, beside: readonly EdgeBounds[]): boolean {
  return [...rimOf(at, 'top'), ...rimOf(at, 'bottom')].some((line) => {
    const ground = sampleDominant(png, beside.map((b) => ({ ...b, y0: line.y0, y1: line.y1 })))?.rgb;
    return ground !== undefined && nearShare(png, line, ground, EYES_SAME_DE) < DOMINANT_SHARE;
  });
}

/** The one colour that fills most of every one of `strips` (DOMINANT_SHARE within EYES_SAME_DE); undefined when there is none, or no strip. */
function surfaceOf(png: RgbaImage, strips: readonly EdgeBounds[]): Rgb | undefined {
  const colour = strips.length === 0 ? undefined : sampleDominant(png, [...strips])?.rgb;
  return colour !== undefined && strips.every((s) => nearShare(png, s, colour, EYES_SAME_DE) >= DOMINANT_SHARE) ? colour : undefined;
}

/** The least ink, in square tree units, that `judgeWrapper` takes for a text of the target's: past a few stray or antialiased pixels, less than one character. */
const INK_MIN = 16;

/** The most of the overlap the ground may fill where a target draws a surface of its own, and the most it may leave where one draws none (`judgeWrapper`'s rule 2). */
const MINOR_SHARE = 0.25;

/**
 * A TARGET IN ITS OWN WRAPPER (ui-tree/eyes.ts#OrderPair's `wrapper`): `over` when the peer paints nothing — each of
 * its bands beside the overlap, and everything around it, one colour, the GROUND (LINE_SHARE within EYES_SAME_DE) — and
 * the target is seen in the overlap. That ink shows there does not say so: a white cover with an icon, or a scrim, has
 * some. All of:
 * 1. THE LINE PAST THE PEER, where the target sticks out (`seamsOf`): drawn in a colour of its own, it runs on unchanged
 *    into the overlap's line beside it (`runsOn`), at every such side. A scrim breaks it; one line alone, a cover in the
 *    same border, or see-through at its rim, does not. So also:
 * 2. THE GROUND fills little of the overlap (the target draws a surface) or most of it (it draws none): MINOR_SHARE.
 *    Between the two a panel lies on it.
 * 3. EVERY TEXT of the target's listed in the overlap shows ink at its rect, past `others`: a cover in the ground's colour
 *    blanks it. Where the ground fills most, ink in the line's own colour is none: a panel may end within the text's rect.
 *    None listed: the line must be drawn and the ground fill little.
 * Every such answer is marked (seen-order.ts#PairSeen's `wrapper`), so that the replies name the peer.
 * Undefined otherwise, and `judgePair`'s rules answer. Its opacity guard cannot tell a bare wrapper: it reads a band in
 * the colour around it as a peer that may draw nothing, which is what one is. Only of that shape: any childless peer
 * asked so, a white row over a white card would read as the card's content on top (the lab's chooser-over-list, a flat
 * list, never asked).
 * docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md (its A230 amendment)
 */
function judgeWrapper(png: RgbaImage, scale: number, pair: OrderPair, bands: readonly EdgeBounds[], around: readonly EdgeBounds[]): PairSeen | undefined {
  const overlap = pngRegion(pair.overlap, scale, png);
  if (pair.wrapper === undefined || bands.length === 0 || around.length === 0 || overlap === undefined) return undefined;
  const ground = sampleDominant(png, [...bands])?.rgb;
  if (ground === undefined || ![...bands, ...around].every((b) => oneColour(png, b, ground))) return undefined;
  const seams = seamsOf(overlap, pair.nodeBands.flatMap((r) => pngRegion(r, scale, png) ?? []));
  const drawn = seams.filter(({ past }) => !oneColour(png, past, ground));
  if (seams.length === 0 || !drawn.every((seam) => runsOn(png, seam))) return undefined;
  const bare = nearShare(png, overlap, ground, EYES_SAME_DE);
  if (bare > MINOR_SHARE && bare < 1 - MINOR_SHARE) return undefined;
  const others = pair.wrapper.others.flatMap((r) => pngRegion(r, scale, png) ?? []);
  const texts = pair.wrapper.texts.flatMap((r) => rectIntersection(r, pair.overlap) ?? []).flatMap((r) => pngRegion(r, scale, png) ?? []);
  const line = sampleDominant(png, drawn.map(({ within }) => within))?.rgb;
  const plain: [Rgb, ...Rgb[]] = bare <= MINOR_SHARE || line === undefined ? [ground] : [ground, line];
  const inks = texts.map((t) => inkApart(png, t, plain, others));
  const shown = inks.length > 0 ? inks.every(({ count }) => count >= INK_MIN * scale * scale) : bare <= MINOR_SHARE;
  const own = inks[0]?.colour ?? line;
  if (!shown || own === undefined) return undefined;
  return { seen: 'over', overlap: rgbToHex(own), own: rgbToHex(own), other: rgbToHex(ground), wrapper: true };
}

/** Two one-pixel lines side by side where a node sticks out past an overlap: the last `within` it, the first `past` it. */
interface Seam {
  readonly within: EdgeBounds;
  readonly past: EdgeBounds;
}

/** The seams of `overlap` with the node's `bands` beside it, each band lying past one edge of it, on its rows or columns. */
function seamsOf(overlap: EdgeBounds, bands: readonly EdgeBounds[]): Seam[] {
  return bands.map((b) => {
    if (b.y0 >= overlap.y1) return { within: lineOf(overlap, 'bottom', 0), past: lineOf(b, 'top', 0) };
    if (b.y1 <= overlap.y0) return { within: lineOf(overlap, 'top', 0), past: lineOf(b, 'bottom', 0) };
    if (b.x0 >= overlap.x1) return { within: lineOf(overlap, 'right', 0), past: lineOf(b, 'left', 0) };
    return { within: lineOf(overlap, 'left', 0), past: lineOf(b, 'right', 0) };
  });
}

/** The line past the overlap goes on within it unchanged: LINE_SHARE of its pixels within EYES_SAME_DE of the one beside. */
function runsOn(png: RgbaImage, { within, past }: Seam): boolean {
  const [ins, outs] = [pixelsOf(png, within), pixelsOf(png, past)];
  const same = outs.filter((rgb, i) => ins[i] !== undefined && distance(rgb, ins[i]) <= EYES_SAME_DE).length;
  return same >= LINE_SHARE * outs.length;
}

/** The pixels of `bounds`, row by row. */
function pixelsOf(png: RgbaImage, bounds: EdgeBounds): Rgb[] {
  const out: Rgb[] = [];
  for (let y = bounds.y0; y < bounds.y1; y++) {
    for (let x = bounds.x0; x < bounds.x1; x++) {
      const o = (y * png.width + x) * 4;
      out.push([png.data[o]!, png.data[o + 1]!, png.data[o + 2]!]);
    }
  }
  return out;
}

/** The pixels of `bounds` outside every one of `except` that lie further than EYES_APART_DE from every one of `plain`: how many, and the commonest of their colours (`plain`'s first when none). */
function inkApart(png: RgbaImage, bounds: EdgeBounds, plain: readonly [Rgb, ...Rgb[]], except: readonly EdgeBounds[]): { readonly colour: Rgb; readonly count: number } {
  const kept = [...colourCounts(png, bounds, except)].filter(([rgb]) => plain.every((p) => distance(rgb, p) > EYES_APART_DE));
  const [colour] = kept.reduce<readonly [Rgb, number]>((best, c) => (c[1] > best[1] ? c : best), [plain[0], 0]);
  return { colour, count: kept.reduce((sum, [, n]) => sum + n, 0) };
}

/** How often each exact colour occurs in `bounds`, outside every one of `except`. */
function colourCounts(png: RgbaImage, bounds: EdgeBounds, except: readonly EdgeBounds[] = []): (readonly [Rgb, number])[] {
  const { data, width } = png;
  const counts = new Map<number, number>();
  for (let y = bounds.y0; y < bounds.y1; y++) {
    for (let x = bounds.x0; x < bounds.x1; x++) {
      if (except.some((e) => x >= e.x0 && x < e.x1 && y >= e.y0 && y < e.y1)) continue;
      const o = (y * width + x) * 4;
      const key = (data[o]! << 16) | (data[o + 1]! << 8) | data[o + 2]!;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts].map(([key, n]) => [[key >> 16, (key >> 8) & 0xff, key & 0xff], n]);
}

/** The commonest exact colour among `bounds`' pixels further than EYES_SAME_DE from `ref` (`judgeClear`'s ink); `ref` when none is. */
function commonestApart(png: RgbaImage, bounds: EdgeBounds, ref: Rgb): Rgb {
  const apart = colourCounts(png, bounds).filter(([rgb]) => distance(rgb, ref) > EYES_SAME_DE);
  return apart.reduce<readonly [Rgb, number]>((best, c) => (c[1] > best[1] ? c : best), [ref, 0])[0];
}

function judgePair(png: RgbaImage, scale: number, pair: OrderPair): PairSeen {
  const untold = (why: string): PairSeen => ({ seen: 'untold', why });
  const land = (rects: readonly Rect[]): EdgeBounds[] =>
    rects.flatMap((r) => {
      const at = pngRegion(r, scale, png);
      // One pixel in from each edge, off the antialiasing between the two.
      const on = at === undefined ? undefined : { x0: at.x0 + 1, y0: at.y0 + 1, x1: at.x1 - 1, y1: at.y1 - 1 };
      return on === undefined || on.x1 - on.x0 < FLANK_MIN_PX || on.y1 - on.y0 < FLANK_MIN_PX ? [] : [on];
    });
  // Each strip around a control whole, and its slice against the control: the pixel there skipped (the antialiasing
  // between the two), then FLANK_MIN_PX — a surface running on a point or two past the edge fills that slice past
  // AROUND_SHARE, as it never fills the whole strip.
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
  if (bare !== undefined) return bare;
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
  // Both halves bite: the sides only just over DEFAULT_TOLERANCE_DE apart (rule 4), an overlap within EYES_APART_DE of
  // one can lie within that tolerance of the other too (8.55 apart, 1.95 and 6.60) — a blend, untold.
  if (toOwn <= EYES_APART_DE && toOther > DEFAULT_TOLERANCE_DE) return { seen: 'over', ...hexes };
  if (toOther <= EYES_APART_DE && toOwn > DEFAULT_TOLERANCE_DE) return { seen: 'under', ...hexes };
  return untold(`the overlap shows neither (ΔE ${toOwn.toFixed(2)} to it, ${toOther.toFixed(2)} to the other)`);
}

/**
 * The slice of a strip around a control against it (`against`: the strip's edge that lies on the control's): one pixel
 * in, off the antialiasing between the two, then FLANK_MIN_PX deep, across the strip less a pixel at each end;
 * undefined when the strip is too thin for it.
 */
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
