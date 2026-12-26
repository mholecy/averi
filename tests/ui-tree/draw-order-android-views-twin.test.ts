import { describe, expect, it } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { drawOrder } from '../../src/ui-tree/draw-order.js';
import { seenOrderOf } from '../../src/ui-tree/seen-order.js';
import { byId, tagged } from '../helpers/covers.js';
import { parseDump } from '../helpers/android-dumps.js';

/** SYNTHETIC dumps, at the geometry the lab apps lay out on averi_lab (1080x2220, density 2.75). */
const PHONE = { x: 0, y: 0, width: 1080, height: 2220 };

const bannerRun = (cell: string, cls = 'android.widget.FrameLayout') => `<node class="${cls}" resource-id="lab.${cell}.run" bounds="[0,0][1080,2220]">
      <node class="android.widget.TextView" text="Saved" resource-id="lab.${cell}.T.cover" bounds="[72,276][1007,419]"/>
      <node class="android.widget.FrameLayout" resource-id="lab.${cell}.T" clickable="true" bounds="[127,303][952,479]"/>
      <node class="android.widget.FrameLayout" resource-id="lab.${cell}.U.cover" bounds="[72,771][1007,914]"/>
      <node class="android.widget.FrameLayout" resource-id="lab.${cell}.U" clickable="true" bounds="[127,798][952,974]"/>
      <node class="android.widget.FrameLayout" resource-id="lab.${cell}.C.cover" bounds="[72,1321][1007,1464]"/>
      <node class="android.widget.FrameLayout" resource-id="lab.${cell}.C" clickable="true" bounds="[127,1293][952,1469]"/>
    </node>`;

const decor = (inner: string) => `<hierarchy rotation="0">
  <node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
    <node class="android.widget.FrameLayout" resource-id="android:id/content" bounds="[0,0][1080,2220]">
      ${inner}
    </node>
  </node>
</hierarchy>`;

const interop = (inner: string) =>
  decor(`<node class="androidx.compose.ui.platform.ComposeView" bounds="[0,0][1080,2220]">
        <node class="android.view.View" bounds="[0,0][1080,2220]">
          <node class="androidx.compose.ui.viewinterop.ViewFactoryHolder" bounds="[0,0][1080,2220]">${inner}</node>
        </node>
      </node>`);

const eyes = (target: UiNode, peer: UiNode, seen: 'over' | 'under') => seenOrderOf(target, [{ peer, as: 'order', seen, overlap: '#263238', own: '#43A047', other: '#263238' }]);
const CENTRE = { T: { x: 540, y: 391 }, U: { x: 540, y: 886 }, C: { x: 540, y: 1381 } } as const;

describe('P1 views-banner hosted by setContentView: the run is marked, each cover an untold peer — refused with and without the eyes', () => {
  const cell = 'views-banner';
  const t = parseDump(decor(bannerRun(cell)));

  it('the classic FrameLayout run is marked readingOrder', () => {
    expect(byId(t, `lab.${cell}.run`).readingOrder).toBe(true);
  });

  it.each(['T', 'U', 'C'])('%s carries its cover, untold; no screenshot: no tap point — refused', (tag) => {
    const e = drawOrder(t).exposure(byId(t, `lab.${cell}.${tag}`), PHONE);
    expect(tagged(e.covers)).toEqual([{ node: byId(t, `lab.${cell}.${tag}.cover`), order: 'untold', presented: false }]);
    expect(e.tapAt).toBeUndefined();
  });

  it.each(['T', 'U', 'C'])('%s: the eyes seeing the cover drawn over it — still refused, no tap point', (tag) => {
    const target = byId(t, `lab.${cell}.${tag}`);
    const cover = byId(t, `lab.${cell}.${tag}.cover`);
    const e = drawOrder(t, eyes(target, cover, 'under')).exposure(target, PHONE);
    expect(tagged(e.covers)).toEqual([{ node: cover, order: 'seenOver', presented: false }]);
    expect(e.tapAt).toBeUndefined();
  });
});

/**
 * Pins a known wrong answer (docs/adr/0015-flat-list-reading-order-break.md): AOSP sorts the run by location, but under
 * Compose's node provider it is never marked, so the tap lands on the cover.
 */
describe('P2 the same run in Compose AndroidView interop: unmarked, tapped at the centre — LR4\'s lie survives (ADR 0015 residual)', () => {
  const cell = 'views-banner';
  const t = parseDump(interop(bannerRun(cell)));

  it('the run under the provider\'s host is not marked', () => {
    expect(byId(t, `lab.${cell}.run`).readingOrder).toBeUndefined();
  });

  it.each(['T', 'U', 'C'] as const)('%s: no cover, tapped at its centre', (tag) => {
    const e = drawOrder(t).exposure(byId(t, `lab.${cell}.${tag}`), PHONE);
    expect(e.covers).toEqual([]);
    expect(e.tapAt).toEqual({ point: CENTRE[tag], moved: false });
  });
});

/**
 * The slot encloses its cover: a slot as small as its target would clip the cover's dumped bounds, and the run would
 * fail the location check for that reason alone.
 */
describe('P3 rn-banner-role: the slot container dumps as android.view.View with ViewGroup children — marked, each cover an untold peer, refused', () => {
  const cell = 'rn-banner-role';
  const slot = (tag: string, top: number, coverTop: number) => `<node class="android.view.View" resource-id="lab.${cell}.${tag}.slot" bounds="[73,${top - 28}][1008,${top - 28 + 231}]">
        <node class="android.view.ViewGroup" resource-id="lab.${cell}.${tag}.cover" bounds="[73,${coverTop}][1008,${coverTop + 143}]"/>
        <node class="android.view.ViewGroup" resource-id="lab.${cell}.${tag}" clickable="true" bounds="[128,${top}][953,${top + 176}]"/>
      </node>`;
  const t = parseDump(
    decor(`<node class="android.view.ViewGroup" bounds="[0,0][1080,2220]">
      ${slot('T', 303, 275)}
      ${slot('U', 798, 770)}
      ${slot('C', 1293, 1320)}
    </node>`),
  );

  it.each(['T', 'U', 'C'])('%s\'s slot container is marked readingOrder', (tag) => {
    expect(byId(t, `lab.${cell}.${tag}.slot`).readingOrder).toBe(true);
  });

  it.each(['T', 'U', 'C'])('%s carries its cover, untold; no screenshot: no tap point — refused', (tag) => {
    const e = drawOrder(t).exposure(byId(t, `lab.${cell}.${tag}`), PHONE);
    expect(tagged(e.covers)).toEqual([{ node: byId(t, `lab.${cell}.${tag}.cover`), order: 'untold', presented: false }]);
    expect(e.tapAt).toBeUndefined();
  });

  it.each(['T', 'U', 'C'])('%s: the eyes seeing the cover drawn over it — still refused, no tap point', (tag) => {
    const target = byId(t, `lab.${cell}.${tag}`);
    const cover = byId(t, `lab.${cell}.${tag}.cover`);
    const e = drawOrder(t, eyes(target, cover, 'under')).exposure(target, PHONE);
    expect(tagged(e.covers)).toEqual([{ node: cover, order: 'seenOver', presented: false }]);
    expect(e.tapAt).toBeUndefined();
  });
});

describe('P4 views-drawn-over, B\'s side: A listed before and drawn over it — B refused, with and without the eyes', () => {
  const cell = 'views-drawn-over';
  const t = parseDump(
    decor(`<node class="android.widget.FrameLayout" resource-id="lab.${cell}.run" bounds="[0,0][1080,2220]">
      <node class="android.widget.FrameLayout" resource-id="lab.${cell}.A" clickable="true" bounds="[127,303][952,479]"/>
      <node class="android.widget.FrameLayout" resource-id="lab.${cell}.B" clickable="true" bounds="[182,331][1007,452]"/>
      <node class="android.widget.FrameLayout" resource-id="lab.${cell}.A2" clickable="true" bounds="[127,798][952,974]"/>
      <node class="android.widget.FrameLayout" resource-id="lab.${cell}.B2" clickable="true" bounds="[182,826][1007,947]"/>
    </node>`),
  );

  it('the run is marked', () => {
    expect(byId(t, `lab.${cell}.run`).readingOrder).toBe(true);
  });

  it.each([['B', 'A'], ['B2', 'A2']])('%s, no screenshot: %s an untold cover — refused', (b, a) => {
    const e = drawOrder(t).exposure(byId(t, `lab.${cell}.${b}`), PHONE);
    expect(tagged(e.covers)).toEqual([{ node: byId(t, `lab.${cell}.${a}`), order: 'untold', presented: false }]);
    expect(e.tapAt).toBeUndefined();
  });

  it.each([['B', 'A'], ['B2', 'A2']])('%s, the eyes seeing it under %s: refused', (b, a) => {
    const target = byId(t, `lab.${cell}.${b}`);
    const over = byId(t, `lab.${cell}.${a}`);
    const e = drawOrder(t, eyes(target, over, 'under')).exposure(target, PHONE);
    expect(tagged(e.covers)).toEqual([{ node: over, order: 'seenOver', presented: false }]);
    expect(e.tapAt).toBeUndefined();
  });
});
