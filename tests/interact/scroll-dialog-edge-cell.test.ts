import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everyNode, type Rect, type UiNode } from '../../src/adapters/types.js';
import type { RoundRules } from '../../src/interact/scroll-rounds.js';
import { dialectOf } from '../../src/ui-tree/dialect.js';
import { screenOf } from '../../src/ui-tree/geometry.js';
import { clipsOf, toldFrame } from '../../src/ui-tree/scroll-clips.js';
import type { LabState } from '../../scripts/truth/schema.js';
import { parseDump } from '../helpers/android-dumps.js';
import { failureOf, play, type Row } from '../helpers/rounds.js';

/**
 * Backlog D37, ADR 0021's dialog root edge: where uiautomator cuts a node that runs past a DIALOG's window, measured on
 * the lab cell `dialog-carousel-cut` (fixtures/apps/cells/presented.json, Presented.kt#DialogCarousel; averi_lab, API
 * 33, captured 2026-12-03). A Compose Dialog at the platform's default width — its window `[155,861][925,1359]`, the
 * dump's root — holds a told-axis carousel whose clip is `[199,1059][881,1293]`; C, as wide as the clip, is laid by the
 * app at x 463–1145: half inside the clip, past the window's right edge (925) and past the screen's (1080). The dump
 * lists C `[463,1059][925,1293]`: cut at the WINDOW's edge — not at the clip, not at the screen, not uncut. The root's
 * rect is that window, so scroll-clips.ts#cutAtScreenEdges, which reads the cut at geometry.ts#screenOf(tree), marks
 * C's right side unknown as it does a full-screen carousel's card cut at the screen: the rule holds at a dialog's right
 * edge. Its other edges are assumed alike, not measured: C lies inside the window top to bottom.
 */

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/truth/android-averi_lab-api33/${name}`, import.meta.url), 'utf8');
const C_ID = 'lab.dialog-carousel-cut.C';
const WINDOW: Rect = { x: 155, y: 861, width: 770, height: 498 };
const CLIP: Rect = { x: 199, y: 1059, width: 682, height: 234 };
/** C as the app lays it (its unclipped frame: the truth). */
const LAID: Rect = { x: 463, y: 1059, width: 682, height: 234 };
/** C as the dump lists it. */
const LISTED: Rect = { x: 463, y: 1059, width: 462, height: 234 };

const read = (): Row & { tree: UiNode; c: UiNode } => {
  const tree = parseDump(fixture('dialog-carousel-cut.xml'));
  const c = [...everyNode(tree)].find((n) => n.identifier === C_ID);
  if (c === undefined) throw new Error('no C');
  return { tree, c, found: [c] };
};

const RIGHT: RoundRules & { screen: { width: number; height: number } } = {
  direction: 'right',
  fully: false,
  maxSwipes: 6,
  timeoutMs: 15_000,
  readSettles: true,
  screen: { width: 1080, height: 2220 },
};

/** A replay over the one static tree, as many reads as the course takes to end. */
function played(rules: typeof RIGHT): ReturnType<typeof play> {
  for (let n = 1; n <= RIGHT.maxSwipes + 1; n++) {
    const reads = Array.from({ length: n }, read);
    try {
      const p = play(rules, reads);
      if (p.outcome !== undefined) return p;
    } catch (e) {
      if (!/after the stop/.test(String(e))) throw e;
    }
  }
  throw new Error('the course did not end');
}

describe('dialog-carousel-cut (D37): a node past a dialog window is cut at the window\'s edge', () => {
  it('the app lays C past the window and the screen; the window manager lays the dialog at [155,861][925,1359]', () => {
    const state = JSON.parse(fixture('dialog-carousel-cut.state.json')) as LabState;
    expect(state.frames.C).toEqual(LAID);
    expect(state.scrollViews?.carousel).toEqual(CLIP);
    expect(LAID.x + LAID.width).toBeGreaterThan(state.screen.width);
    expect(fixture('dialog-carousel-cut.windows.txt')).toContain('frame=[155,861][925,1359]');
  });

  it("the dump's root is the dialog's window, and it lists C cut at the window's right edge — not at the clip (881), the screen (1080) or uncut (1145)", () => {
    const { tree, c } = read();
    expect(tree.rect).toEqual(WINDOW);
    expect(screenOf(tree)).toEqual(WINDOW);
    expect(c.rect).toEqual(LISTED);
    expect(c.rect.x + c.rect.width).toBe(WINDOW.x + WINDOW.width);
  });

  it("the rule holds: C's right side is read as unknown (DrawnFrame.unknownPast), its frame the carousel's clip", () => {
    const { tree, c } = read();
    const d = dialectOf(tree);
    expect(d.cutsAtScreen).toBe(true);
    const drawn = toldFrame(clipsOf(tree, { ancestry: d.ancestry, unclipped: d.framesUnclipped, cutAtScreen: d.cutsAtScreen }).drawnIn(c));
    expect(drawn?.frame).toEqual(CLIP);
    expect(drawn?.unknownPast).toEqual(['right']);
  });

  it('the plain stop right: one stroke toward the unknown side, then visible, its share an upper bound (90 %, 61 % truly)', () => {
    const p = played(RIGHT);
    expect(p.steps.map((s) => s.do)).toEqual(['stroke', 'stop']);
    expect(p.outcome).toMatchObject({ kind: 'visible', swipes: 1, judged: { standing: { facts: { unknownPast: ['right'], clipped: ['right'] } } } });
    // The truth's share: what of C the clip shows, 881 - 463 of 682.
    expect(Math.round(((CLIP.x + CLIP.width - LAID.x) / LAID.width) * 100)).toBe(61);
  });

  it("`fully: true` right over the unmoving tree: the clip sentence says \"at most\" — and names the window's edge, here the dialog's", () => {
    const p = played({ ...RIGHT, fully: true });
    expect(failureOf(p, `id:"${C_ID}"`).message).toContain(
      "CLIPPED at right by its scroll view scrollable (199,1059 682x234): at most 90% of it is drawn — uiautomator does not say how far it runs past the window's right edge",
    );
  });

  // Measured live (round w9, docs/truth/live-records/android-dialog-edge-w9-1.json to -3): the strokes for `down` went
  // vertically inside the carousel, the only scroll view C lies in, and each lifted off on C and pressed it — C's tap
  // logged three times a call. Now none is sent: the stop names the carousel and the way out.
  it('`fully: true` down (the truth\'s default): C read, its one scroll view told horizontal — NO stroke, the shortfall and why none was sent', () => {
    const p = played({ ...RIGHT, direction: 'down', fully: true });
    expect(p.steps.map((s) => s.do)).toEqual(['stop']);
    expect(p.outcome).toMatchObject({ kind: 'across', swipes: 0, toward: 'down', across: { rect: CLIP, axis: 'horizontal' } });
    const message = failureOf(p, `id:"${C_ID}"`).message;
    expect(message).toContain(`scroll_until id:"${C_ID}" stopped before any swipe — element is in the viewport but CLIPPED at right, at most 90% of it is in the viewport — uiautomator does not say how far it runs past the window's right edge`);
    expect(message).toContain(
      ' — its scroll view 199,1059 682x234 scrolls horizontally and the tree shows none that may scroll vertically, so a swipe down over it would move nothing but may press what it touches down on, and none was sent — scroll_until with direction left or right. Last rect ',
    );
  });

  // The cell's tree edited: C taller than the carousel, running past the window's bottom, listed cut there as
  // uiautomator was measured to cut a card at the right edge (at the window, not at its carousel's clip; the bottom
  // assumed alike), so C's BOTTOM is the side left unknown; its top 61 px inside the carousel's, room for
  // course.ts#unknownCentreNeeds's stroke. That one stroke toward the unknown side (scroll-rounds.ts#centreStroke)
  // would go down across the carousel; it is not sent, and the stop is made on the read as it stands.
  it('the plain stop down, C cut at the window\'s bottom past the carousel: no stroke toward the unknown side across the carousel, the stop made as it stands', () => {
    const edited = fixture('dialog-carousel-cut.xml').replace('bounds="[463,1059][925,1293]"', 'bounds="[300,1120][800,1359]"');
    const tree = parseDump(edited);
    const c = [...everyNode(tree)].find((n) => n.identifier === C_ID);
    if (c === undefined) throw new Error('no C');
    const p = play({ ...RIGHT, direction: 'down' }, [{ tree, found: [c] }]);
    expect(p.steps.map((s) => s.do)).toEqual(['stop']);
    expect(p.outcome).toMatchObject({ kind: 'visible', swipes: 0, judged: { standing: { facts: { unknownPast: ['bottom'] } } } });
  });
});
