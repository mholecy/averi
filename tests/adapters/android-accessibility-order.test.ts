import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { compareByLocation, type LayoutDirection } from '../../src/adapters/android-accessibility-order.js';
import { everyNode, type Rect, type UiNode } from '../../src/adapters/types.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { parseDump } from '../helpers/android-dumps.js';
import { androidTrees } from '../helpers/android-trees.js';
import { byId } from '../helpers/covers.js';

/**
 * AOSP's accessibility order of a classic ViewGroup's children (ViewGroup.java, ChildListForAccessibility.sort →
 * ViewLocationHolder.compareBoundsOfTree, COMPARISON_STRATEGY_STRIPE), as averi reads it off the dumped bounds.
 * Sign only: < 0 lists `a` first, > 0 lists `b` first, 0 is a tie the dump cannot break.
 */
const r = (left: number, top: number, right: number, bottom: number): Rect => ({ x: left, y: top, width: right - left, height: bottom - top });
/** A parent whose edges no child here lies on, so none is cut (compareByLocation's cut edge). */
const APART = r(-1000, -1000, 5000, 5000);
const sign = (a: Rect, b: Rect, within: Rect = APART, direction: LayoutDirection = 'ltr'): number => Math.sign(compareByLocation(a, b, within, direction));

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

  it('right to left, one stripe: the larger RIGHT edge first, whatever the left edges and the tops', () => {
    const [far, near] = [r(200, 20, 300, 120), r(0, 0, 250, 100)];
    expect([sign(far, near, APART, 'rtl'), sign(near, far, APART, 'rtl')]).toEqual([-1, 1]);
    expect([sign(far, near), sign(near, far)]).toEqual([1, -1]);
  });

  it('right to left, all else decides as left to right: above, then of one right edge the higher top, the taller, the wider', () => {
    const first = (a: Rect, b: Rect): void => expect([sign(a, b, APART, 'rtl'), sign(b, a, APART, 'rtl')]).toEqual([-1, 1]);
    first(r(0, 0, 100, 100), r(500, 100, 600, 200));
    first(r(50, 10, 100, 110), r(0, 20, 100, 120));
    first(r(50, 0, 100, 200), r(0, 0, 100, 100));
    first(r(0, 0, 100, 100), r(50, 0, 100, 100));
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

describe('compareByLocation, right to left: the parent\'s right and left edges swap parts', () => {
  const rtl = (a: Rect, b: Rect): number[] => [sign(a, b, P, 'rtl'), sign(b, a, P, 'rtl')];

  it('equal RIGHT edges on the parent\'s: the tops do not decide', () => {
    expect(rtl(r(150, 120, 200, 160), r(150, 130, 200, 170))).toEqual([0, 0]);
  });

  it('equal LEFT edges on the parent\'s hide nothing: the right edges, unequal, decide', () => {
    expect(rtl(r(100, 130, 180, 170), r(100, 120, 150, 160))).toEqual([-1, 1]);
  });

  it('unequal right edges, one on the parent\'s: the cut only drew them together', () => {
    expect(rtl(r(150, 130, 200, 170), r(150, 120, 190, 160))).toEqual([-1, 1]);
  });

  it('two children wholly out past the LEFT edge: the tops do not decide', () => {
    expect(rtl(r(100, 120, 100, 160), r(100, 130, 100, 170))).toEqual([0, 0]);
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

/** The dump names no direction, and each ViewGroup has its own: a run is marked when ONE direction sorts the whole of it. */
describe('parseUiautomatorXml marks a run sorted right to left too, one direction for the whole run', () => {
  const run = (id: string, bounds: string, kids: readonly string[]): string =>
    `<node class="android.widget.FrameLayout" resource-id="app:id/${id}" bounds="${bounds}">${kids.map((b) => `<node class="android.view.ViewGroup" bounds="${b}"/>`).join('')}</node>`;
  const screen = (...runs: string[]): UiNode => parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">${runs.join('')}</node></hierarchy>`);
  /** In one stripe, neither holding the other sideways: right to left lists FAR first, left to right NEAR. */
  const [FAR, NEAR] = ['[500,300][900,400]', '[100,300][600,400]'];
  /** The same pair lower down. */
  const [FAR_BELOW, NEAR_BELOW] = ['[500,600][900,700]', '[100,600][600,700]'];
  const marked = (t: UiNode, id: string): true | undefined => byId(t, id).readingOrder;

  it('one screen, a parent each way: both marked', () => {
    const t = screen(run('rtl', '[0,200][1080,500]', [FAR, NEAR]), run('ltr', '[0,520][1080,800]', [NEAR_BELOW, FAR_BELOW]));
    expect([marked(t, 'rtl'), marked(t, 'ltr')]).toEqual([true, true]);
  });

  it('a run neither direction sorts (a child listed before the wider one that holds it) is not marked', () => {
    expect(marked(screen(run('run', '[0,200][1080,800]', ['[300,300][500,400]', '[100,300][900,400]'])), 'run')).toBeUndefined();
  });

  it('a run with one pair in order right to left alone and another left to right alone is not marked, either pair first', () => {
    expect(marked(screen(run('run', '[0,200][1080,800]', [FAR, NEAR, NEAR_BELOW, FAR_BELOW])), 'run')).toBeUndefined();
    expect(marked(screen(run('run', '[0,200][1080,800]', [NEAR, FAR, FAR_BELOW, NEAR_BELOW])), 'run')).toBeUndefined();
  });

  it('a right-to-left run cut at its parent\'s right edge keeps its mark: the lower child, farther past the edge before the cut, listed first', () => {
    expect(marked(screen(run('run', '[0,200][1080,800]', ['[600,320][1080,420]', '[500,300][1080,400]'])), 'run')).toBe(true);
  });
});

describe('a classic run keeps its mark wherever its parent cuts it', () => {
  /** AOSP's comparator on the whole, uncut rects — written out here, not taken from the module under test. */
  const aosp = (direction: LayoutDirection) => (a: Rect, b: Rect): number => {
    if (a.y + a.height <= b.y) return -1;
    if (a.y >= b.y + b.height) return 1;
    const side = direction === 'ltr' ? a.x - b.x : b.x + b.width - (a.x + a.width);
    return side || a.y - b.y || b.height - a.height || b.width - a.width;
  };
  const PARENT = { left: 100, top: 100, right: 200, bottom: 200 };
  /** The bounds a dump gives a child (View.mapRectFromViewToScreenCoords): each edge cut to the parent, inverted when it lies wholly out. */
  const cut = (q: Rect): string =>
    `[${Math.max(q.x, PARENT.left)},${Math.max(q.y, PARENT.top)}][${Math.min(q.x + q.width, PARENT.right)},${Math.min(q.y + q.height, PARENT.bottom)}]`;
  const parse = (kids: readonly Rect[]): UiNode =>
    parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[100,100][200,200]">${kids.map((k) => `<node class="android.view.ViewGroup" bounds="${cut(k)}"/>`).join('')}</node></hierarchy>`);

  it.each(['ltr', 'rtl'] as const)('1500 runs, sorted %s as AOSP sorts them whole and then cut: every one is marked', (direction) => {
    let seed = 20261223;
    const below = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    // A coarse grid, so that edges tie often; from 40 before the parent's edge to 50 past the far one.
    const child = (): Rect => ({ x: 60 + below(20) * 10, y: 60 + below(20) * 10, width: 10 + below(8) * 10, height: 10 + below(8) * 10 });
    const unmarked: string[] = [];
    for (let i = 0; i < 1500; i++) {
      const run = Array.from({ length: 2 + below(3) }, child).sort(aosp(direction));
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

/**
 * From API 34 on the dump names each classic View's place in its parent's drawing order (`drawing-order`; backlog A244),
 * so there the listing's location order is no longer all that is known. The run is rn-banner's shape: a cover listed
 * before the button it is drawn over.
 */
describe('a run whose drawing order the dump names', () => {
  const run = (cover: string, button: string, cls = 'android.view.ViewGroup'): UiNode =>
    byId(
      parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="${cls}" resource-id="run" bounds="[0,0][1080,2000]">
        <node class="android.view.ViewGroup" resource-id="cover" text="Saved" bounds="[72,276][1007,419]" ${cover}/>
        <node class="android.widget.Button" resource-id="button" clickable="true" bounds="[127,303][952,479]" ${button}/>
      </node></node></hierarchy>`),
      'run',
    );
  const at = (n: number): string => `drawing-order="${n}"`;
  const read = (n: UiNode) => ({ readingOrder: n.readingOrder, told: n.drawOrderTold, drawnAt: n.children.map((c) => c.drawnAt) });

  it('listed in another order: the run is told, and each child carries its place', () => {
    expect(read(run(at(2), at(1)))).toEqual({ readingOrder: true, told: true, drawnAt: [1, 0] });
    expect(read(run(at(7), at(3)))).toEqual({ readingOrder: true, told: true, drawnAt: [1, 0] });
  });

  it('listed as drawn: the run is told, and no child carries a place', () => {
    expect(read(run(at(1), at(2)))).toEqual({ readingOrder: true, told: true, drawnAt: [undefined, undefined] });
  });

  it.each([
    ['none named (API 33)', '', ''],
    ['one child without', at(2), ''],
    ['one child 0', at(1), at(0)],
    ['two the same', at(1), at(1)],
  ])('%s: listed by location, the order untold, as before', (_, cover, button) => {
    expect(read(run(cover, button))).toEqual({ readingOrder: true, told: undefined, drawnAt: [undefined, undefined] });
  });

  it('a node provider\'s children, all 0: not marked, as before', () => {
    const tree = parseDump(`<hierarchy rotation="0"><node class="android.view.View" resource-id="run" bounds="[0,0][1080,2220]"><node class="android.view.View" bounds="[0,0][10,10]" ${at(0)}/><node class="android.view.View" bounds="[0,20][10,30]" ${at(0)}/></node></hierarchy>`);
    expect(read(byId(tree, 'run'))).toEqual({ readingOrder: undefined, told: undefined, drawnAt: [undefined, undefined] });
  });

  it('Views under a node provider\'s host (an AndroidView in Compose) are told as any', () => {
    const tree = parseDump(`<hierarchy rotation="0"><node class="android.view.View" bounds="[0,0][1080,2220]"><node class="androidx.compose.ui.viewinterop.ViewFactoryHolder" resource-id="run" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" bounds="[0,0][10,10]" ${at(2)}/><node class="android.view.ViewGroup" bounds="[0,5][10,15]" ${at(1)}/></node></node></hierarchy>`);
    expect(read(byId(tree, 'run'))).toEqual({ readingOrder: true, told: true, drawnAt: [1, 0] });
  });

  it('the draw order takes them as drawn: the cover drawn later covers, told; drawn earlier it does not', () => {
    const covers = (tree: UiNode) => drawOrder(tree).exposure(byId(tree, 'button'), tree.rect).covers.map((c) => [c.node.identifier, c.order.kind]);
    expect(covers(run(at(2), at(1)))).toEqual([['cover', 'drawn']]);
    expect(covers(run(at(1), at(2)))).toEqual([]);
    expect(covers(run('', ''))).toEqual([['cover', 'untold']]);
  });
});

describe('what a told order says of a sibling over the target (backlog A244)', () => {
  const T = '[100,600][900,1000]';
  const v = (id: string, bounds: string, order: number, more = 'clickable="true"', cls = 'android.view.ViewGroup'): string =>
    `<node class="${cls}" resource-id="${id}" bounds="${bounds}" ${more} drawing-order="${order}"/>`;
  const button = (order: number): string => v('T', T, order, 'clickable="true" text="Pay"', 'android.widget.Button');
  const judge = (...run: string[]) => {
    const tree = parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" bounds="[0,100][1080,2000]">${run.join('')}</node></node></hierarchy>`);
    const e = drawOrder(tree).exposure(byId(tree, 'T'), tree.rect);
    return { covers: e.covers.map((c) => c.node.identifier), kinds: [...new Set(e.covers.map((c) => c.order.kind))], tapAt: e.tapAt?.point, maybe: e.covers.some((c) => c.mayBeWrapper) };
  };
  const CENTRE = { x: 500, y: 800 };

  it('listed before and drawn after: a cover though it looks like the target\'s own text, and the tap moves off it', () => {
    const toast = (order: number) => v('toast', '[120,560][880,900]', order, 'text="Saved"', 'android.widget.TextView');
    expect(judge(toast(2), button(1))).toMatchObject({ covers: ['toast'], kinds: ['drawn'], tapAt: { x: 500, y: 950 } });
    expect(judge(toast(1), button(2))).toMatchObject({ covers: [], tapAt: CENTRE });
  });

  it('clear of the centre too, with no gate on it', () => {
    expect(judge(v('badge', '[60,560][300,700]', 2), button(1)).covers).toEqual(['badge']);
  });

  it.each([
    ['named', 'overlay', 'clickable="true"'],
    ['unnamed', '', 'clickable="true"'],
  ])('a %s bare layer that takes a tap, drawn over a target it holds whole: a cover, no wrapper of it', (_, id, more) => {
    const layer = (order: number) => v(id, '[50,500][1000,1100]', order, more);
    expect(judge(layer(2), button(1))).toEqual({ covers: [id === '' ? null : id], kinds: ['drawn'], tapAt: undefined, maybe: false });
    expect(judge(layer(1), button(2))).toMatchObject({ covers: [], tapAt: CENTRE });
  });

  it.each([
    ['named, holding it whole', 'deco', '[50,500][1000,1100]', ['deco']],
    ['unnamed, holding it whole', '', '[50,500][1000,1100]', []],
  ])('a bare layer that takes no tap, %s: the named one draws, being no wrapper of what is drawn before it', (_, id, bounds, covers) => {
    expect(judge(v(id, bounds, 2, ''), button(1)).covers).toEqual(covers);
  });

  it('a layer that takes a tap and reaches past the target over its centre: the tap moves off it; whole in the target it is no cover', () => {
    expect(judge(button(1), v('over', '[600,650][1000,1100]', 2), v('mid', '[450,700][940,900]', 3))).toMatchObject({ covers: ['over', 'mid'] });
    expect(judge(button(1), v('mid', '[450,700][940,900]', 2)).tapAt).not.toEqual(CENTRE);
    expect(judge(button(1), v('in', '[450,700][850,900]', 2))).toMatchObject({ covers: [], tapAt: CENTRE });
  });

  it('a scroll view that takes a tap, drawn over the target it holds, is a cover', () => {
    const list = (order: number) => `<node class="android.widget.ScrollView" resource-id="list" bounds="[50,500][1000,1500]" clickable="true" drawing-order="${order}"><node class="android.widget.TextView" text="Row" bounds="[60,1300][900,1400]" drawing-order="1"/></node>`;
    expect(judge(list(2), button(1)).covers).toEqual(['list']);
    expect(judge(list(1), button(2)).covers).toEqual([]);
  });

  it('a text under its card\'s own touch layer: the tap is the card\'s, no refusal, and its pixels are read through a named one', () => {
    const card = (id: string): UiNode => parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" bounds="[100,600][1000,800]">${v('T', '[150,650][600,720]', 1, 'text="Title"', 'android.widget.TextView')}${v(id, '[100,600][1000,800]', 2)}</node></node></hierarchy>`);
    const bare = card('');
    expect(drawOrder(bare).exposure(byId(bare, 'T'), bare.rect).covers).toEqual([]);
    const scrim = v('scrim', '[0,100][1080,2220]', 2);
    expect(judge(v('T', '[150,650][600,720]', 1, 'text="Title"', 'android.widget.TextView'), scrim).covers).toEqual(['scrim']); // the screen's size: no card's layer
    const named = card('press');
    expect(drawOrder(named).paintsOver(byId(named, 'T'), named.rect)).toEqual([]);
  });

  it.each([
    ['bare', '', []],
    ['with a text of its own', '<node class="android.widget.TextView" text="Promo" bounds="[150,740][600,790]"/>', ['over']],
  ])('pixels in a card under a touch layer %s, order named or not', (_, inside, covers) => {
    for (const order of [(n: number) => `drawing-order="${n}"`, () => '']) {
      const tree = parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" bounds="[50,500][1030,1100]"><node class="android.widget.TextView" resource-id="T" text="Title" bounds="[150,650][600,720]" ${order(1)}/><node class="android.view.ViewGroup" resource-id="over" clickable="true" bounds="[100,600][1000,1000]" ${order(2)}>${inside}</node></node></node></hierarchy>`);
      expect(drawOrder(tree).paintsOver(byId(tree, 'T'), tree.rect).map((c) => c.node.identifier)).toEqual(covers);
    }
  });

  it('an image that takes a tap paints: a pixel cover', () => {
    const tree = parseDump(`<hierarchy rotation="0"><node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]"><node class="android.view.ViewGroup" bounds="[50,500][1030,1100]">${v('T', '[150,650][600,720]', 1, 'text="Title"', 'android.widget.TextView')}${v('img', '[100,600][1000,1000]', 2, 'clickable="true"', 'android.widget.ImageView')}</node></node></hierarchy>`);
    expect(drawOrder(tree).paintsOver(byId(tree, 'T'), tree.rect).map((c) => c.node.identifier)).toEqual(['img']);
  });

  it('a screen-sized one that takes a tap is a cover; one that takes none keeps the frame excuse', () => {
    expect(judge(v('host', '[0,100][1080,2220]', 2), button(1)).covers).toEqual(['host']);
    expect(judge(v('host', '[0,100][1080,2220]', 2, ''), button(1)).covers).toEqual([]);
  });

  it('a bare named cover holding a sibling drawn before it does not wrap that one: a cover', () => {
    const banner = (order: number) => v('banner', '[50,500][1000,900]', order, '');
    const icon = (order: number) => v('icon', '[60,520][90,560]', order, '');
    expect(judge(banner(3), icon(2), button(1)).covers).toEqual(['banner']);
    expect(judge(banner(2), icon(3), button(1)).covers).toEqual([]); // the icon is its content: a wrapper
  });

  it('a moved tap keeps off a control drawn over the target, not off one beneath it', () => {
    const bar = v('bar', '[80,560][950,850]', 9, 'text="Bar"', 'android.widget.TextView');
    const low = (order: number) => v('low', '[90,870][890,1100]', order);
    const at = (order: number) => judge(bar, low(order), button(2)).tapAt;
    expect(at(1)).toEqual({ x: 500, y: 925 });
    expect(at(3)).toBeUndefined();
  });
});

// The captures of the lab's API 37 image (backlog A244), each node that draws a box judged as a target.
describe('the API 37 captures: no overlap is left untold', () => {
  it('no cover of any node is untold there, and API 33\'s of the same cells leave some', async () => {
    const untold = async (runs: RegExp): Promise<number> => {
      const cells = (await androidTrees()).filter(([name]) => runs.test(name) && /(views-banner|views-drawn-over|rn-banner|rn-wrapper|rn-row|rn-rtl)\.xml$/.test(name));
      expect(cells).toHaveLength(6);
      return cells.flatMap(([, tree]) => [...everyNode(tree)].flatMap((n) => drawOrder(tree).exposure(n, tree.rect).covers)).filter((c) => c.order.kind === 'untold').length;
    };
    expect(await untold(/-api37\//)).toBe(0);
    expect(await untold(/-api33\//)).toBeGreaterThan(0);
  });
});
