import { rectIntersection } from '../adapters/types.js';
import type { ClearPair, OrderPair, PastStrip } from '../ui-tree/eyes.js';
import { axisOfEdge, type Edge } from '../ui-tree/geometry.js';
import type { Seen } from '../ui-tree/seen-order.js';
import { pngRegion, type EdgeBounds, type RgbaImage } from './capture.js';
import { rgbToHex, type Rgb } from './ciede2000.js';
import { sampleDominant } from './color-parity.js';
import {
  colourCounts, commonest, commonestApart, distance, DOMINANT_SHARE, EYES_APART_DE, EYES_SAME_DE, FLANK_MIN_PX, landBeside, LINE_SHARE, lineOf, nearShare, oneColour, pixelsOf,
} from './region-colours.js';

/**
 * THE JUDGES OF WHAT IS LISTED BESIDE A TARGET (ui-tree/listed-beside.ts has the two shapes): a link on its row
 * (`judgeLink`) and a target in its own wrapper (`judgeWrapper`), each asked by verify/eyes.ts#judgeOrder of a pair of
 * that shape. Pure over a decoded png.
 */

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
export function judgeLink(png: RgbaImage, scale: number, pair: ClearPair, past: readonly PastStrip[]): Seen {
  const untold = (why: string): Seen => ({ seen: 'untold', why });
  const beside = landBeside(png, scale, pair.beside);
  const own = surfaceOf(png, beside);
  if (own === undefined) return untold('it is not one colour beside the link');
  const at = pngRegion(pair.overlap, scale, png);
  if (at === undefined) return untold('the overlap lies off the screenshot');
  const shows = rgbToHex(sampleDominant(png, [at])?.rgb ?? own);
  const under: Seen = { seen: 'under', overlap: shows, own: rgbToHex(own), other: rgbToHex(commonestApart(png, at, own)) };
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

/** The one colour that fills most of every one of `strips` (DOMINANT_SHARE within EYES_SAME_DE); undefined when there is none, or no strip. */
function surfaceOf(png: RgbaImage, strips: readonly EdgeBounds[]): Rgb | undefined {
  const colour = strips.length === 0 ? undefined : sampleDominant(png, [...strips])?.rgb;
  return colour !== undefined && strips.every((s) => nearShare(png, s, colour, EYES_SAME_DE) >= DOMINANT_SHARE) ? colour : undefined;
}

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
 * Every such answer is said to be of a wrapper (seen-order.ts#SeenAs), so that the replies name the peer.
 * Undefined otherwise, and `judgePair`'s rules answer. Its opacity guard cannot tell a bare wrapper: it reads a band in
 * the colour around it as a peer that may draw nothing, which is what one is. Only of that shape: any childless peer
 * asked so, a white row over a white card would read as the card's content on top (the lab's chooser-over-list, a flat
 * list, never asked).
 * docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md (its A230 amendment)
 */
export function judgeWrapper(png: RgbaImage, scale: number, pair: OrderPair, bands: readonly EdgeBounds[], around: readonly EdgeBounds[]): Seen | undefined {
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
  return { seen: 'over', overlap: rgbToHex(own), own: rgbToHex(own), other: rgbToHex(ground) };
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

/** The pixels of `bounds` outside every one of `except` that lie further than EYES_APART_DE from every one of `plain`: how many, and the commonest of their colours (`plain`'s first when none). */
function inkApart(png: RgbaImage, bounds: EdgeBounds, plain: readonly [Rgb, ...Rgb[]], except: readonly EdgeBounds[]): { readonly colour: Rgb; readonly count: number } {
  const kept = colourCounts(png, bounds, except).filter(([rgb]) => plain.every((p) => distance(rgb, p) > EYES_APART_DE));
  return { colour: commonest(kept) ?? plain[0], count: kept.reduce((sum, [, n]) => sum + n, 0) };
}
