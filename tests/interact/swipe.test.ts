import { describe, expect, it, vi } from 'vitest';
import { PersistentReadError, type DeviceScreen, type UiNode } from '../../src/adapters/types.js';
import { axisOfEdge } from '../../src/ui-tree/geometry.js';
import { SIDES } from '../../src/ui-tree/sides.js';
import { scrollUntilVisible } from '../../src/interact/scroll.js';
import { axisOf, dragMs, EDGE_TOWARD, MIN_DRAG_MS, MIN_STROKE_FRACTION, sameStroke, screenBox, shortenStroke, swipeScreen, swipeVector, swipeVectorAbove, TOUCH_SLOP } from '../../src/interact/swipe.js';
import { el, FakeAdapter, node, resetLayout, screen } from '../helpers/fake.js';
import { NO_EYES } from '../helpers/eyes.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

const fresh = () => {
  resetLayout();
  return new FakeAdapter({ s: screen(el({ identifier: 'anything' })) }, 's');
};

function device(root: UiNode, viewport: DeviceScreen | Error): FakeAdapter {
  const fake = new FakeAdapter({ s: root }, 's');
  if (viewport instanceof Error) {
    fake.viewport = async () => {
      throw viewport;
    };
  } else {
    fake.viewportSize = viewport;
  }
  return fake;
}

describe('swipeScreen — a read failure no wait cures', () => {
  it('still swipes, and its note quotes the message', async () => {
    const fake = fresh();
    fake.uiTree = async () => {
      throw new PersistentReadError('the accessibility service is wedged until a reboot');
    };
    const drawn = await swipeScreen(fake, { direction: 'up', meaning: 'finger' });
    expect(fake.swipes).toHaveLength(1);
    expect(drawn.note).toContain('the accessibility service is wedged until a reboot');
  });
});

describe('swipeScreen — one table, two meanings', () => {
  it("'finger' names the finger's movement: up travels from below centre to above it, 30% either side", async () => {
    const fake = fresh();
    await swipeScreen(fake, { direction: 'up', meaning: 'finger' });
    expect(fake.swipes).toEqual([{ from: { x: 500, y: 1600 }, to: { x: 500, y: 400 } }]);
  });

  it("'content' names where the content lies: content below is reached by the finger travelling up", async () => {
    const fake = fresh();
    await swipeScreen(fake, { direction: 'down', meaning: 'content' });
    expect(fake.swipes).toEqual([{ from: { x: 500, y: 1600 }, to: { x: 500, y: 400 } }]);
  });

  it('the horizontal pair is the same table rotated', async () => {
    const fake = fresh();
    await swipeScreen(fake, { direction: 'left', meaning: 'finger' });
    await swipeScreen(fake, { direction: 'left', meaning: 'content' });
    expect(fake.swipes).toEqual([
      { from: { x: 800, y: 1000 }, to: { x: 200, y: 1000 } },
      { from: { x: 200, y: 1000 }, to: { x: 800, y: 1000 } },
    ]);
  });

  it('repeats the same gesture `times` times from one tree read, and returns the stroke it drew', async () => {
    const fake = fresh();
    let reads = 0;
    const real = fake.uiTree.bind(fake);
    fake.uiTree = async () => (reads++, real());
    const drawn = await swipeScreen(fake, { direction: 'down', meaning: 'finger', times: 3 });
    expect(fake.swipes).toHaveLength(3);
    expect(new Set(fake.swipes.map((s) => JSON.stringify(s))).size).toBe(1);
    expect(reads).toBe(1);
    expect(drawn).toEqual({ ...fake.swipes[0] });
  });
});

describe('screenBox — the device screen is the box a gesture swipes in', () => {
  it('a tree that cannot be read loses only the orientation witness: the device box still stands, and the note says so', async () => {
    const fake = device(screen(), { width: 1000, height: 2000 });
    fake.uiTree = async () => {
      throw new Error('uiautomator dump returned no XML');
    };
    const drawn = await swipeScreen(fake, { direction: 'up', meaning: 'finger' });
    expect(fake.swipes).toEqual([{ from: { x: 500, y: 1600 }, to: { x: 500, y: 400 } }]);
    expect(drawn.note).toBe(
      'the UI tree could not be read (uiautomator dump returned no XML); swiped over the device screen as built, 1000x2000',
    );
  });

  it('a banner at the origin crowned as an idb window turns the box a swipe strokes in (the usable screen\'s `oriented`), though no judgement takes that turn', async () => {
    const tree = node({ rect: { x: 0, y: 0, width: 0, height: 0 }, children: [node({ rect: { x: 0, y: 0, width: 500, height: 300 } }), node({ rect: { x: 425, y: 400, width: 50, height: 40 } })] });
    const fake = device(tree, { width: 402, height: 874 });
    await swipeScreen(fake, { direction: 'up', meaning: 'finger' });
    expect(fake.swipes).toEqual([{ from: { x: 437, y: 322 }, to: { x: 437, y: 80 } }]);
  });

  it('an unreadable device size falls back to a reliable tree window, and says so', async () => {
    const fake = device(screen(), new Error('Cannot parse wm size output: garbage'));
    const drawn = await swipeScreen(fake, { direction: 'up', meaning: 'finger' });
    expect(fake.swipes).toEqual([{ from: { x: 500, y: 1600 }, to: { x: 500, y: 400 } }]);
    expect(drawn.note).toBe(
      "the device screen size could not be read (Cannot parse wm size output: garbage); swiped over the UI tree's window, 1000x2000",
    );
  });

  it('a 0×0 device size falls back too — the WDA sheet: the screen-shaped child window, not the off-layout scrim', async () => {
    const root = node({
      rect: { x: 0, y: 0, width: 0, height: 0 },
      children: [
        node({ rect: { x: 0, y: 0, width: 402, height: 874 } }),
        node({ rect: { x: -402, y: -874, width: 1206, height: 2622 } }),
      ],
    });
    const fake = device(root, { width: 0, height: 0 });
    const drawn = await swipeScreen(fake, { direction: 'up', meaning: 'finger' });
    expect(fake.swipes).toEqual([{ from: { x: 201, y: 699 }, to: { x: 201, y: 175 } }]);
    expect(drawn.note).toBe("the device reported 0x0; swiped over the UI tree's window, 402x874");
  });

  it('a tree with no geometry and no device size is REFUSED — never a swipe from (0,0) to (0,0)', async () => {
    const fake = device(node({ rect: { x: 0, y: 0, width: 0, height: 0 } }), { width: 0, height: 0 });
    await expect(swipeScreen(fake, { direction: 'up', meaning: 'finger' })).rejects.toThrow(
      'No screen box to swipe in: the device reported 0x0, and the UI tree has no geometry — nothing was swiped.',
    );
    expect(fake.swipes).toEqual([]);
  });

  it("a walked tree is no box: its height is the lowest content edge, not a window's", async () => {
    const root = node({
      rect: { x: 0, y: 0, width: 0, height: 0 },
      children: [
        node({ rect: { x: 0, y: 100, width: 300, height: 50 } }),
        node({ rect: { x: 0, y: 750, width: 300, height: 50 } }),
      ],
    });
    const fake = device(root, new Error('idb describe returned no screen_dimensions'));
    await expect(swipeScreen(fake, { direction: 'up', meaning: 'finger' })).rejects.toThrow(
      "could not be read (idb describe returned no screen_dimensions), and the UI tree's height 800 is a content extent",
    );
    expect(fake.swipes).toEqual([]);
  });

  it('an unreliable tree is no box either, and neither is an unread one', async () => {
    const inset = node({ rect: { x: 0, y: 0, width: 0, height: 0 }, children: [node({ rect: { x: 50, y: 0, width: 300, height: 600 } })] });
    await expect(screenBox(device(inset, { width: 0, height: 0 }), { tree: inset })).rejects.toThrow(
      "the UI tree's 350x600 is not a window it can vouch for",
    );
    await expect(screenBox(device(screen(), new Error('device offline')), { error: new Error('null root node') })).rejects.toThrow(
      'No screen box to swipe in: the device screen size could not be read (device offline), and the UI tree could not be read (null root node) — nothing was swiped.',
    );
  });

  it('scroll_until draws the same stroke as a swipe: over the same box, turned the same way (content below = finger up)', async () => {
    const root = node({
      rect: { x: 0, y: 0, width: 2400, height: 1080 },
      children: [node({ identifier: 'far', rect: { x: 0, y: 90_000, width: 100, height: 10 } })],
    });
    const scrolled = device(root, { width: 1080, height: 2400 });
    await expect(scrollUntilVisible(scrolled, 'id:far', { eyes: NO_EYES, maxSwipes: 1 })).rejects.toThrow(/after 1 swipe \(maxSwipes\)/);
    const swiped = device(root, { width: 1080, height: 2400 });
    await swipeScreen(swiped, { direction: 'up', meaning: 'finger' });
    expect(scrolled.swipes).toEqual([{ from: { x: 1200, y: 864 }, to: { x: 1200, y: 216 } }]);
    expect(swiped.swipes).toEqual([{ from: { x: 1200, y: 864 }, to: { x: 1200, y: 216 } }]);
  });
});

describe('swipeVectorAbove — the touch-down placed clear of a keyboard, never higher than without one', () => {
  const IOS = { x: 0, y: 0, width: 402, height: 874 };
  const ANDROID = { x: 0, y: 0, width: 1080, height: 2220 };

  it('iOS, content UP (finger down): touches down at y 175, as without a keyboard — not at 114 in the top bar, where the stroke over the box above the pad touched down and moved nothing', () => {
    expect(swipeVectorAbove(IOS, 572, 'up', 'content')).toEqual({ from: { x: 201, y: 175 }, to: { x: 201, y: 458 } });
    expect(swipeVector({ ...IOS, height: 572 }, 'up', 'content').from.y).toBe(114);
  });

  it('content DOWN (finger up) is the uncovered box\'s own stroke, as both device checks ran it: iOS 458 → 114, Android 1118 → 280 — no length cut', () => {
    expect(swipeVectorAbove(IOS, 572, 'down', 'content')).toEqual({ from: { x: 201, y: 458 }, to: { x: 201, y: 114 } });
    expect(swipeVectorAbove(ANDROID, 1398, 'down', 'content')).toEqual({ from: { x: 540, y: 1118 }, to: { x: 540, y: 280 } });
  });

  it('Android, content UP: touches down at the keyboard-less 444, not 280', () => {
    expect(swipeVectorAbove(ANDROID, 1398, 'up', 'content')).toEqual({ from: { x: 540, y: 444 }, to: { x: 540, y: 1118 } });
  });

  it('the touch-down is never inside the clearance: a band low on the screen pulls the keyboard-less 1776 up to 0.8 of the 2100 above it', () => {
    expect(swipeVectorAbove(ANDROID, 2100, 'down', 'content').from).toEqual({ x: 540, y: 1680 });
  });

  it('left/right: along the keyboard-less centre line (y 437 on iOS, not the 286 centre of the box above the pad), pulled up to the clearance only when that line lies inside it', () => {
    expect(swipeVectorAbove(IOS, 572, 'right', 'content')).toEqual(swipeVector(IOS, 'right', 'content'));
    expect(swipeVectorAbove(IOS, 572, 'left', 'content').from.y).toBe(437);
    expect(swipeVectorAbove(IOS, 400, 'left', 'content')).toEqual({ from: { x: 80, y: 320 }, to: { x: 322, y: 320 } });
  });

  it('a keyboard over most of the screen (unmeasured): a content-up stroke left shorter than half the uncovered box\'s own falls back to that stroke — never a near-zero drag, which is a tap', () => {
    expect(swipeVectorAbove(IOS, 262, 'up', 'content')).toEqual(swipeVector({ ...IOS, height: 262 }, 'up', 'content'));
  });

  it('the fallback\'s boundary: a stroke of EXACTLY half the uncovered box\'s reach is kept', () => {
    const box = { x: 0, y: 0, width: 400, height: 1000 };
    expect(swipeVectorAbove(box, 400, 'up', 'content')).toEqual({ from: { x: 200, y: 200 }, to: { x: 200, y: 320 } });
    expect(swipeVectorAbove(box, 398, 'up', 'content')).toEqual({ from: { x: 200, y: 80 }, to: { x: 200, y: 318 } });
  });
});

describe('shortenStroke — the touch-down kept, the reach scaled, never a tap', () => {
  const down = { from: { x: 201, y: 458 }, to: { x: 201, y: 114 } };

  it('scales the reach toward the touch-down, which stays where it was placed', () => {
    expect(shortenStroke(down, 0.5, 874)).toEqual({ from: { x: 201, y: 458 }, to: { x: 201, y: 286 } });
    expect(shortenStroke(down, 1, 874)).toEqual(down);
  });

  it('never below twice TOUCH_SLOP (assumed 24) on an 874-pt iPhone, where 3 % of the side is only 26: 344 × 1/16 = 21.5 becomes 48', () => {
    expect(TOUCH_SLOP).toBe(24);
    expect(shortenStroke(down, 1 / 16, 874)).toEqual({ from: { x: 201, y: 458 }, to: { x: 201, y: 410 } });
  });

  it('never below MIN_STROKE_FRACTION (3 %) of the side along the stroke: on the 2220-px Pixel_3a 67 px, not the slop floor\'s 48', () => {
    expect(MIN_STROKE_FRACTION).toBe(0.03);
    const androidDown = { from: { x: 540, y: 1118 }, to: { x: 540, y: 280 } };
    expect(shortenStroke(androidDown, 1 / 32, 2220)).toEqual({ from: { x: 540, y: 1118 }, to: { x: 540, y: 1051 } });
    expect(shortenStroke({ from: { x: 216, y: 1110 }, to: { x: 864, y: 1110 } }, 1 / 32, 1080)).toEqual({ from: { x: 216, y: 1110 }, to: { x: 264, y: 1110 } });
  });

  it('never longer than the stroke given: a stroke already under the floor is left as it is', () => {
    const short = { from: { x: 10, y: 50 }, to: { x: 10, y: 30 } };
    expect(shortenStroke(short, 0.5, 874)).toEqual(short);
  });

  it('sideways too: along the stroke, x scaled, y kept', () => {
    expect(shortenStroke({ from: { x: 80, y: 437 }, to: { x: 322, y: 437 } }, 0.5, 402)).toEqual({ from: { x: 80, y: 437 }, to: { x: 201, y: 437 } });
  });
});

describe('sameStroke — the same touch-down and lift-off, point for point', () => {
  const s = { from: { x: 540, y: 1118 }, to: { x: 540, y: 280 } };
  it('compares points, not spelling: key order does not matter, any coordinate does', () => {
    expect(sameStroke(s, { to: { y: 280, x: 540 }, from: { y: 1118, x: 540 } })).toBe(true);
    expect(sameStroke(s, { ...s, from: { x: 541, y: 1118 } })).toBe(false);
    expect(sameStroke(s, { ...s, from: { x: 540, y: 1117 } })).toBe(false);
    expect(sameStroke(s, { ...s, to: { x: 539, y: 280 } })).toBe(false);
    expect(sameStroke(s, { ...s, to: { x: 540, y: 699 } })).toBe(false);
  });
});

describe('dragMs — a stroke\'s duration at the adapter\'s drag speed (2026-10-09)', () => {
  const PIXEL_3A = { width: 1080, height: 2220 };
  it('length ÷ (speed × the long side), in whole ms rounded up: 0.45 of 2220 is 999 px/s', () => {
    expect(dragMs({ from: { x: 540, y: 1776 }, to: { x: 540, y: 444 } }, 0.45, PIXEL_3A)).toBe(1334);
    expect(dragMs({ from: { x: 540, y: 1871 }, to: { x: 540, y: 1021 } }, 0.45, PIXEL_3A)).toBe(851);
    expect(dragMs({ from: { x: 0, y: 0 }, to: { x: 1332, y: 0 } }, 0.45, { width: 2220, height: 1080 })).toBe(1334);
  });
  it(`never under MIN_DRAG_MS (${MIN_DRAG_MS}, Android's own default): a probe or a halved stroke is not sent faster than before`, () => {
    expect(dragMs({ from: { x: 540, y: 1021 }, to: { x: 540, y: 1234 } }, 0.45, PIXEL_3A)).toBe(300);
  });
});

describe('EDGE_TOWARD — SIDES[…].reveals read the other way', () => {
  it('each direction\'s edge is the one whose `reveals` is that direction', () => {
    for (const [direction, edge] of Object.entries(EDGE_TOWARD)) expect(SIDES[edge].reveals).toBe(direction);
  });

  it('the axis of a direction is its edge\'s: up and down vertical, left and right horizontal', () => {
    expect([axisOfEdge('top'), axisOfEdge('bottom'), axisOfEdge('left'), axisOfEdge('right')]).toEqual(['vertical', 'vertical', 'horizontal', 'horizontal']);
    expect([axisOf('up'), axisOf('down'), axisOf('left'), axisOf('right')]).toEqual(['vertical', 'vertical', 'horizontal', 'horizontal']);
  });
});
