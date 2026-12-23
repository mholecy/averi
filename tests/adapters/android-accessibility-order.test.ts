import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { compareByLocation } from '../../src/adapters/android-accessibility-order.js';
import { everyNode, type Rect, type UiNode } from '../../src/adapters/types.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { parseDump } from '../helpers/android-dumps.js';
import { byId } from '../helpers/covers.js';

/**
 * AOSP's accessibility order of a classic ViewGroup's children (ViewGroup.java, ChildListForAccessibility.sort →
 * ViewLocationHolder.compareBoundsOfTree, COMPARISON_STRATEGY_STRIPE), as averi reads it off the dumped bounds.
 * Sign only: < 0 lists `a` first, > 0 lists `b` first, 0 is a tie the dump cannot break.
 */
const r = (left: number, top: number, right: number, bottom: number): Rect => ({ x: left, y: top, width: right - left, height: bottom - top });
/** A parent whose edges no child here lies on, so none is cut (compareByLocation's cut edge). */
const APART = r(-1000, -1000, 5000, 5000);
const sign = (a: Rect, b: Rect, within: Rect = APART): number => Math.sign(compareByLocation(a, b, within));

describe('compareByLocation: the stripe comparator of ViewGroup.ViewLocationHolder', () => {
  it('a wholly ABOVE b (its bottom at or above b\'s top) is first, whatever the left edges', () => {
    expect(sign(r(500, 0, 600, 100), r(0, 100, 100, 200))).toBe(-1);
    expect(sign(r(0, 100, 100, 200), r(500, 0, 600, 100))).toBe(1);
  });

  it('in one stripe (vertical extents overlap) the LEFT edge decides, before the top: rn-banner\'s cover (left 73) before its target (left 128), C\'s cover too though it starts lower', () => {
    expect(sign(r(73, 276, 1008, 419), r(128, 303, 953, 479))).toBe(-1);
    expect(sign(r(73, 1321, 1008, 1464), r(128, 1293, 953, 1469))).toBe(-1);
    expect(sign(r(128, 1293, 953, 1469), r(73, 1321, 1008, 1464))).toBe(1);
  });

  it('same stripe, same left: the higher top first', () => {
    expect(sign(r(0, 10, 100, 110), r(0, 20, 100, 120))).toBe(-1);
    expect(sign(r(0, 20, 100, 120), r(0, 10, 100, 110))).toBe(1);
  });

  it('same left and top: the TALLER first, then the WIDER', () => {
    expect(sign(r(0, 0, 100, 200), r(0, 0, 100, 100))).toBe(-1);
    expect(sign(r(0, 0, 100, 100), r(0, 0, 100, 200))).toBe(1);
    expect(sign(r(0, 0, 200, 100), r(0, 0, 100, 100))).toBe(-1);
    expect(sign(r(0, 0, 100, 100), r(0, 0, 200, 100))).toBe(1);
  });

  it('the same rect: a tie (AOSP breaks it by the children\'s bounds and the accessibility id, which the dump does not give)', () => {
    expect(sign(r(0, 0, 100, 100), r(0, 0, 100, 100))).toBe(0);
  });

  it('left-to-right is assumed: the dump names no layout direction, so a right-to-left stripe (the right edge first) reads out of order', () => {
    // Under RTL AOSP lists the larger right edge first: b (right 300) before a (right 200).
    expect(sign(r(200, 0, 300, 100), r(0, 0, 200, 100))).toBe(1);
  });
});

/** The parent whose edges may cut the children below, and what a pair says either way round: nothing, or which is first. */
const P = r(100, 100, 200, 200);
const hidden = (a: Rect, b: Rect): void => {
  expect([sign(a, b, P), sign(b, a, P)]).toEqual([0, 0]);
};
const told = (first: Rect, second: Rect): void => {
  expect([sign(first, second, P), sign(second, first, P)]).toEqual([-1, 1]);
};

/**
 * The dump cuts a child to its parent; AOSP sorted it whole. In each pair below, both edges that lie on the parent's own
 * edge may be cut there, so their being equal hides what decided the order: a tie, either way round.
 */
describe('compareByLocation: two equal edges on the parent\'s own edge decide nothing', () => {
  it('the TOP: rn-wrapper\'s slot, cut to 61 px, listed before its header, cut to 62 — their tops, not their heights, decided', () => {
    const list = r(0, 0, 1080, 2220);
    expect(sign(r(73, 0, 1008, 61), r(73, 0, 1008, 62), list)).toBe(0);
    hidden(r(120, 100, 180, 130), r(120, 100, 180, 140));
  });

  it('the LEFT, a sideways list\'s start: the tops do not decide', () => {
    hidden(r(100, 120, 150, 160), r(100, 130, 150, 170));
  });

  it('the BOTTOM: the widths do not decide', () => {
    hidden(r(120, 150, 160, 200), r(120, 150, 180, 200));
  });

  it('the RIGHT is asked last: equal, a tie as anywhere', () => {
    hidden(r(150, 120, 200, 160), r(150, 120, 200, 160));
  });

  it('a child wholly OUT (no height, on the edge it lies past) against one cut at that edge: which is above is not told', () => {
    const [outAbove, cutAbove] = [r(120, 100, 160, 100), r(110, 100, 150, 130)];
    hidden(cutAbove, outAbove);
    const [outBelow, cutBelow] = [r(110, 200, 150, 200), r(120, 170, 160, 200)];
    hidden(outBelow, cutBelow);
  });

  it('two children wholly out past the RIGHT edge: the tops do not decide', () => {
    hidden(r(200, 120, 200, 160), r(200, 130, 200, 170));
  });
});

describe('compareByLocation: every other pair of edges decides as uncut', () => {
  it('UNEQUAL edges, one of them on the parent\'s edge: the cut only drew them together', () => {
    told(r(100, 130, 150, 170), r(110, 120, 150, 160)); // left
    told(r(120, 100, 180, 130), r(120, 110, 180, 140)); // top
    told(r(120, 150, 160, 200), r(120, 150, 180, 190)); // bottom: the taller first
    told(r(120, 100, 160, 140), r(110, 150, 150, 200)); // one stripe above the other
    told(r(120, 100, 160, 100), r(110, 130, 150, 160)); // wholly out above, the other whole
    told(r(120, 130, 160, 160), r(110, 200, 150, 200)); // wholly out below, the other whole
  });

  it('EQUAL edges off the parent\'s edge hand on to the next', () => {
    told(r(120, 120, 160, 160), r(120, 130, 160, 170));
    told(r(120, 120, 160, 170), r(120, 120, 160, 160));
    told(r(120, 120, 170, 160), r(120, 120, 160, 160));
    told(r(120, 120, 160, 140), r(110, 140, 150, 160)); // stacked edge to edge
  });
});

const dump = async (dir: string, name: string): Promise<UiNode> =>
  parseDump(await readFile(new URL(`../fixtures/truth/${dir}/${name}`, import.meta.url), 'utf8'));
const parentOfId = (tree: UiNode, id: string): UiNode => [...everyNode(tree)].find((n) => n.children.some((c) => c.identifier === id))!;

describe('parseUiautomatorXml marks a parent whose children are listed in location order (UiNode.readingOrder)', () => {
  it('rn-banner: React Native\'s screen view, each cover listed before the target it is drawn over, is marked', async () => {
    const t = await dump('android-rn-averi_lab-api33', 'rn-banner.xml');
    expect(parentOfId(t, 'lab.rn-banner.T').readingOrder).toBe(true);
  });

  it('scroll-sticky: Compose\'s run (R, left 128, listed before the header, left 0, in its stripe) is out of location order — Compose supplies its own node provider — and is not marked', async () => {
    const t = await dump('android-averi_lab-api33', 'scroll-sticky.xml');
    expect(parentOfId(t, 'lab.scroll-sticky.R').readingOrder).toBeUndefined();
  });

  it('form-shared-id: a Compose run that happens to be in location order (each field, left 55, before its label drawn over its outline, left 77) is not marked either — Compose lists its own nodes, unsorted', async () => {
    const t = await dump('android-averi_lab-api33', 'form-shared-id.xml');
    const run = [...everyNode(t)].find((n) => n.children.some((c) => c.label === 'Value*'))!;
    expect(run.readingOrder).toBeUndefined();
    expect([...everyNode(t)].filter((n) => n.readingOrder)).toEqual([]);
  });

  it('form-picker: a Compose dialog (no ComposeView in its dump: a plain View with children hosts the nodes Compose lists) is not marked, its country rows in location order or not', async () => {
    const t = await dump('android-averi_lab-api33', 'form-picker.xml');
    expect([...everyNode(t)].filter((n) => n.readingOrder)).toEqual([]);
  });

  it('a classic run OUT of location order (in one stripe the child further right listed first) is not marked: its order stays draw order', () => {
    const t = parseDump(`<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
    <node class="android.widget.TextView" text="Forgot password?" bounds="[380,1180][700,1240]"/>
    <node class="android.widget.Button" text="LOG IN" bounds="[40,1150][1040,1280]"/>
  </node>
</hierarchy>`);
    expect(t.readingOrder).toBeUndefined();
  });

  it('…nor one out of order after a first pair in order: every pair is asked', () => {
    const t = parseDump(`<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
    <node class="android.widget.TextView" text="Title" bounds="[40,100][1040,200]"/>
    <node class="android.widget.TextView" text="Forgot password?" bounds="[380,1180][700,1240]"/>
    <node class="android.widget.Button" text="LOG IN" bounds="[40,1150][1040,1280]"/>
  </node>
</hierarchy>`);
    expect(t.readingOrder).toBeUndefined();
  });

  it('…nor one whose equal left edges lie on each other but not on the PARENT\'s edge: nothing there is cut, so the lower one listed first is out of order', () => {
    const t = parseDump(`<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
    <node class="android.widget.TextView" text="Lower" bounds="[40,400][1040,700]"/>
    <node class="android.widget.TextView" text="Higher" bounds="[40,300][1040,600]"/>
  </node>
</hierarchy>`);
    expect(t.readingOrder).toBeUndefined();
  });

  it('two children of one rect, either way round, are in order (a tie AOSP breaks by what the dump does not give) — marked', () => {
    const t = parseDump(`<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
    <node class="android.view.View" resource-id="app:id/a" bounds="[0,100][1080,300]"/>
    <node class="android.view.View" resource-id="app:id/b" bounds="[0,100][1080,300]"/>
  </node>
</hierarchy>`);
    expect(t.readingOrder).toBe(true);
  });

  it('a plain android.view.View with two children in location order (a provider\'s virtual nodes): it and they stay unmarked', () => {
    const t = parseDump(`<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
    <node class="android.view.View" resource-id="app:id/host" bounds="[0,0][1080,2220]">
      <node class="android.view.View" resource-id="app:id/cover" bounds="[73,276][1008,419]"/>
      <node class="android.view.View" resource-id="app:id/target" bounds="[128,303][953,479]">
        <node class="android.widget.TextView" text="one" bounds="[128,303][500,350]"/>
        <node class="android.widget.TextView" text="two" bounds="[128,360][500,400]"/>
      </node>
    </node>
  </node>
</hierarchy>`);
    expect([...everyNode(t)].filter((n) => n.readingOrder)).toEqual([]);
  });

  it('rn-banner-role: a plain android.view.View with a direct android.view.ViewGroup child (React Native\'s role container) hosts no provider — its run is marked (A42a)', async () => {
    const t = await dump('android-rn-averi_lab-api33', 'rn-banner-role.xml');
    for (const tag of ['T', 'U', 'C']) expect(parentOfId(t, `lab.rn-banner-role.${tag}`).readingOrder).toBe(true);
  });

  it('one ViewGroup child among View children is enough: the View is no provider\'s host, its run is marked', () => {
    const t = parseDump(`<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
    <node class="android.view.View" resource-id="app:id/slot" bounds="[73,276][1008,479]">
      <node class="android.view.View" resource-id="app:id/cover" bounds="[73,276][1008,419]"/>
      <node class="android.view.ViewGroup" resource-id="app:id/target" bounds="[128,303][953,479]"/>
    </node>
  </node>
</hierarchy>`);
    expect(parentOfId(t, 'cover').readingOrder).toBe(true);
  });

  it('a ViewGroup only BELOW a provider\'s virtual node does not unmark the provider: Compose\'s host with View children stays a provider, all the way down', () => {
    const t = parseDump(`<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
    <node class="android.view.View" resource-id="app:id/host" bounds="[0,0][1080,2220]">
      <node class="android.view.View" resource-id="app:id/cover" bounds="[73,276][1008,419]"/>
      <node class="android.view.View" resource-id="app:id/target" bounds="[128,303][953,479]">
        <node class="android.view.ViewGroup" resource-id="app:id/a" bounds="[128,303][500,350]"/>
        <node class="android.view.ViewGroup" resource-id="app:id/b" bounds="[128,360][500,400]"/>
      </node>
    </node>
  </node>
</hierarchy>`);
    expect([...everyNode(t)].filter((n) => n.readingOrder)).toEqual([]);
  });

  it('a one-window dump whose window root is itself a plain android.view.View (a provider\'s host): the root the parser copies from it stays unmarked', () => {
    const t = parseDump(`<hierarchy rotation="0">
  <node class="android.view.View" bounds="[0,0][1080,2220]">
    <node class="android.view.View" resource-id="app:id/cover" bounds="[73,276][1008,419]"/>
    <node class="android.view.View" resource-id="app:id/target" bounds="[128,303][953,479]"/>
  </node>
</hierarchy>`);
    expect(t.children).toHaveLength(2);
    expect(t.readingOrder).toBeUndefined();
  });

  it('the root the parser synthesizes over two windows is not marked (it is no ViewGroup), while a run in a window still is', () => {
    const t = parseDump(`<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,1000]">
    <node class="android.widget.TextView" text="a" bounds="[0,100][500,200]"/>
    <node class="android.widget.TextView" text="b" bounds="[0,300][500,400]"/>
  </node>
  <node class="android.widget.FrameLayout" bounds="[0,1000][1080,2220]">
    <node class="android.widget.TextView" text="c" bounds="[0,1100][500,1200]"/>
  </node>
</hierarchy>`);
    expect(t.children).toHaveLength(2);
    expect(t.readingOrder).toBeUndefined();
    expect(t.children[0].readingOrder).toBe(true);
  });

  it('a node with one child is not marked: there is no order to read', async () => {
    const t = await dump('android-averi_lab-api33', 'scroll-sticky.xml');
    expect(t.children).toHaveLength(1);
    expect(t.readingOrder).toBeUndefined();
  });
});

describe('a classic run keeps its mark wherever its parent cuts it', () => {
  /** AOSP's comparator on the whole, uncut rects — written out here, not taken from the module under test. */
  const aosp = (a: Rect, b: Rect): number => {
    if (a.y + a.height <= b.y) return -1;
    if (a.y >= b.y + b.height) return 1;
    return a.x - b.x || a.y - b.y || b.height - a.height || b.width - a.width;
  };
  const PARENT = { left: 100, top: 100, right: 200, bottom: 200 };
  /** The bounds a dump gives a child (View.mapRectFromViewToScreenCoords): each edge cut to the parent, inverted when it lies wholly out. */
  const cut = (q: Rect): string =>
    `[${Math.max(q.x, PARENT.left)},${Math.max(q.y, PARENT.top)}][${Math.min(q.x + q.width, PARENT.right)},${Math.min(q.y + q.height, PARENT.bottom)}]`;
  const parse = (kids: readonly Rect[]): UiNode =>
    parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[100,100][200,200]">${kids.map((k) => `<node class="android.view.ViewGroup" bounds="${cut(k)}"/>`).join('')}</node></hierarchy>`);

  it('1500 runs, sorted as AOSP sorts them whole and then cut: every one is marked', () => {
    let seed = 20261223;
    const below = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    // A coarse grid, so that edges tie often; from 40 before the parent's edge to 50 past the far one.
    const child = (): Rect => ({ x: 60 + below(20) * 10, y: 60 + below(20) * 10, width: 10 + below(8) * 10, height: 10 + below(8) * 10 });
    const unmarked: string[] = [];
    for (let i = 0; i < 1500; i++) {
      const run = Array.from({ length: 2 + below(3) }, child).sort(aosp);
      if (parse(run).readingOrder !== true) unmarked.push(run.map(cut).join(' '));
    }
    expect(unmarked).toEqual([]);
  });

  it('rn-wrapper scrolled until the list\'s top cuts L and its slot (a live dump, API 33, whole): the run is marked, and K is under K.cover, listed before it', async () => {
    const t = parseDump(await readFile(new URL('../fixtures/uiautomator-rn-wrapper-clipped.xml', import.meta.url), 'utf8'));
    expect(parentOfId(t, 'lab.rn-wrapper.K').readingOrder).toBe(true);
    const { covers } = drawOrder(t).exposure(byId(t, 'lab.rn-wrapper.K'), { x: 0, y: 0, width: 1080, height: 2220 });
    expect(covers.map((c) => [c.node.identifier, c.order.kind])).toEqual([['lab.rn-wrapper.K.cover', 'untold']]);
  });
});
