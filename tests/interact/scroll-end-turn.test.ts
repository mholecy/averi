import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everyNode, type Rect, type UiNode, type ScrollAxis } from '../../src/adapters/types.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import type { RoundRules } from '../../src/interact/scroll-rounds.js';
import { describeScrollResult } from '../../src/interact/scroll-text.js';
import { planStroke, seeRead, startStrokes, strokedContent, strokeSent } from '../../src/interact/stroke-plan.js';
import { mainScrollerOf } from '../../src/interact/scroll-read.js';
import { sceneOf } from '../../src/ui-tree/standing.js';
import { parseDump } from '../helpers/android-dumps.js';
import { node } from '../helpers/fake.js';
import { decided, failureOf, play, resultOf, sends, strokesToward, type Row } from '../helpers/rounds.js';

/**
 * The END TURN (interact/course.ts#EndTurn; lab note LV4,
 * docs/bugs/2026-10-17-lab-ios-scroll-until-never-turns-toward-a-target-past-the-far-edge-when-no-stroke-moved-the-list.md)
 * and the end proof it rests on (#Observed.ends, interact/stroke-plan.ts#strokedContent, ui-tree/scroll-clips.ts#Clips.contentToward),
 * over the real WDA capture of the lab app's `scroll-bounded` at rest: `lower` (0,380 402x180) at its top, its content
 * listed at 0,380 402x1300, F at 51,1380 300x64 — 820 pt below what `lower` shows. A moved read is that capture with
 * `lower`'s content shifted up by the offset, as WDA lists a scrolled UIScrollView's content.
 */

const CAPTURE = parseWdaSource(readFileSync(new URL('../fixtures/wda-capture-lab-scroll-bounded.json', import.meta.url), 'utf8'));
const LOWER: Rect = { x: 0, y: 380, width: 402, height: 180 };
const F = 'lab.scroll-bounded.F';
type Rules = RoundRules & { screen: { width: number; height: number } };
const IPHONE: Rules = { direction: 'up', fully: false, maxSwipes: 6, timeoutMs: 15_000, screen: { width: 402, height: 874 } };

/** The capture with `lower` scrolled to `offset`: every node under it moved up by that much. */
function scrolled(offset: number): UiNode {
  const shift = (n: UiNode, by: number): UiNode => ({ ...n, rect: { ...n.rect, y: n.rect.y - by }, children: n.children.map((c) => shift(c, by)) });
  const walk = (n: UiNode): UiNode =>
    n.role === 'scrollable' && n.rect.y === LOWER.y && n.rect.height === LOWER.height ? { ...n, children: n.children.map((c) => shift(c, offset)) } : { ...n, children: n.children.map(walk) };
  return walk(CAPTURE);
}

/** One read of `lower` at `offset`, finding `id`. */
const at = (offset: number, id = F): Row => {
  const tree = scrolled(offset);
  return { tree, found: [...everyNode(tree)].filter((n) => n.identifier === id) };
};

describe('the end proof — the tree lists where a scroll view\'s content ends (WDA only)', () => {
  it('the capture: `lower` at rest lists nothing above its top, and 1120 pt below its bottom; scrolled 300 pt it lists content above', () => {
    const { clips } = sceneOf(CAPTURE);
    expect(clips.contentToward(LOWER, 'top')).toMatchObject({ kind: 'ends', view: { rect: LOWER } });
    expect(clips.contentToward(LOWER, 'bottom')).toEqual({ kind: 'listed' });
    expect(sceneOf(scrolled(300)).clips.contentToward(LOWER, 'top')).toEqual({ kind: 'listed' });
    // No scroll view of that rect in the tree: nothing to say.
    expect(clips.contentToward({ x: 0, y: 0, width: 10, height: 10 }, 'top')).toBeUndefined();
  });

  it('finds the scroll view by its exact rect, as its axes are found: one remembered half a pixel off proves nothing', () => {
    const { clips } = sceneOf(CAPTURE);
    const off: Rect = { ...LOWER, y: LOWER.y + 0.5 };
    expect(clips.axesOf(off)).toBeUndefined();
    expect(clips.contentToward(off, 'top')).toBeUndefined();
  });

  it('only along the axis the scroll view scrolls on: a horizontal carousel lists nothing below its bottom, and that proves no end for a vertical stroke', () => {
    const carousel: Rect = { x: 24, y: 138, width: 354, height: 85 };
    const tree = node({
      role: 'container',
      unclippedFrames: true,
      rect: { x: 0, y: 0, width: 402, height: 874 },
      children: [node({ role: 'scrollable', rect: carousel, children: [node({ role: 'other', rect: { x: 24, y: 138, width: 1416, height: 85 } })] })],
    });
    const { clips } = sceneOf(tree);
    expect(clips.contentToward(carousel, 'bottom')).toEqual({ kind: 'listed' });
    expect(clips.contentToward(carousel, 'top')).toEqual({ kind: 'listed' });
    // Along its axis it does: nothing of it left of its left edge.
    expect(clips.contentToward(carousel, 'left')).toMatchObject({ kind: 'ends', view: { rect: carousel } });
  });

  it('an EMPTY scroll view (nothing of area under it — an empty state, a lazy stack\'s unrealised stretch) proves no end: blank, as on uiautomator', () => {
    const list: Rect = { x: 0, y: 180, width: 402, height: 600 };
    const tree = node({ role: 'container', unclippedFrames: true, rect: { x: 0, y: 0, width: 402, height: 874 }, children: [node({ role: 'scrollable', rect: list, children: [node({ role: 'other', rect: { x: 0, y: 180, width: 402, height: 0 } })] })] });
    expect(sceneOf(tree).clips.contentToward(list, 'bottom')).toMatchObject({ kind: 'blank', view: { rect: list } });
  });

  it('uiautomator\'s dialect (rects cut to their clipping scroll container) never proves an end: content past the edge would read flush with it', () => {
    const list: Rect = { x: 0, y: 303, width: 1080, height: 605 };
    const tree = node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [node({ role: 'scrollable', rect: list, clipsDescendants: true, children: [node({ role: 'button', rect: { x: 128, y: 303, width: 825, height: 176 } })] })] });
    expect(sceneOf(tree).clips.contentToward(list, 'top')).toEqual({ kind: 'listed' });
  });

  it('strokedContent asks it of the scroll view the last stroke SENT went over, the edge the stroke\'s direction brings content in through', () => {
    const scene = sceneOf(CAPTURE);
    const facts = { tree: CAPTURE, scene, mainScroller: (along: ScrollAxis) => mainScrollerOf(CAPTURE, scene, () => false, along) };
    const f = [...everyNode(CAPTURE)].find((n) => n.identifier === F);
    const seen = seeRead(startStrokes(), { facts, keyboard: undefined, target: f });
    const plan = planStroke(seen, { kind: 'full', toward: 'up', reach: 1, gesture: { x: 0, y: 0, width: 402, height: 874 }, read: { facts, target: f } });
    expect(sends(plan).box).toEqual(LOWER);
    // Planned, not sent: no stroke went over anything yet.
    expect(strokedContent(plan.memory, facts, 'up')).toBeUndefined();
    const sent = strokeSent(plan.memory);
    expect(strokedContent(sent, facts, 'up')).toMatchObject({ kind: 'ends', view: { rect: LOWER } });
    expect(strokedContent(sent, facts, 'down')).toEqual({ kind: 'listed' });
  });
});

describe('round — the end turn: the caller\'s way first, proven exhausted, then once toward a target past the far edge of that scroll view', () => {
  it('F asked `up` from `lower` at its top (the live case): one stroke up moves nothing and the tree lists nothing above — turned down at full reach, and the reply says averi turned', () => {
    const rows = [at(0), at(0), at(260), at(520), at(780), at(930), at(930)];
    const played = play(IPHONE, rows);
    expect(strokesToward(played)).toEqual(['up', 'down', 'down', 'down', 'down']);
    // The turned strokes keep the full reach: no fling carried F past — it was never near.
    // (The last is shortened to what F still needs once a stroke was measured to carry it: course.ts#stillNeeds, LV5.)
    expect(played.steps.flatMap((s) => (s.do === 'stroke' ? [decided(s)] : [])).slice(0, 4)).toMatchObject([{ reach: 1 }, { reach: 1 }, { reach: 1 }, { reach: 1 }]);
    expect(played.outcome).toMatchObject({ kind: 'visible', swipes: 5, endTurn: { way: 'up', to: 'down', after: 1, unmoved: 1 } });
    expect(describeScrollResult(resultOf(played))).toBe(
      'fully visible after 5 swipes; 1 swipe up did not move it — the tree lists the content of scrollable (0,380 402x180) ending at its top — so averi turned down, as the tree places the element below it',
    );
  });

  it('a failure after the turn says so too, and counts no fling\'s turn', () => {
    const played = play({ ...IPHONE, maxSwipes: 3 }, [at(0), at(0), at(260), at(520)]);
    expect(strokesToward(played)).toEqual(['up', 'down', 'down']);
    expect(played.outcome).toMatchObject({ kind: 'bound', by: { of: 'maxSwipes' }, turns: 0 });
    const message = failureOf(played, `id:"${F}"`).message;
    expect(message).toMatch(/failed after 3 swipes \(maxSwipes\)/);
    expect(message).not.toMatch(/turned round/);
    expect(message).toMatch(/; 1 swipe up did not move it — the tree lists the content of scrollable \(0,380 402x180\) ending at its top — so averi turned down, as the tree places the element below it$/);
  });

  it('a stroke that moved nothing over a scroll view whose content runs on that way is no proof (a stroke not taken): the caller\'s way twice, no turn, the failure advising the other way', () => {
    // `lower` scrolled 300: 300 pt of its content lies above its top; F (now at 1080) still below.
    const played = play(IPHONE, [at(300), at(300), at(300)]);
    expect(strokesToward(played)).toEqual(['up', 'up']);
    expect(played.outcome).not.toHaveProperty('endTurn');
    expect(failureOf(played, `id:"${F}"`).message).toMatch(
      /failed after 2 swipes \(the last 2, swiping up, did not move it: content exhausted, or the swipes were not taken\) — .*it lay below the viewport, past the edge the swipes push it out through: scroll_until it with direction: "down"$/,
    );
  });

  it('a stroke that touched down on a node drawn over its scroll view proves nothing in one: that node may have taken it — two strokes, the failure naming it first', () => {
    const bar = node({ role: 'other', label: 'bar', rect: { x: 0, y: 400, width: 402, height: 40 } });
    const covered = (row: Row): Row => {
      const tree = row.tree as UiNode;
      return { ...row, tree: { ...tree, children: [...tree.children, bar] } };
    };
    const played = play(IPHONE, [covered(at(0)), covered(at(0)), covered(at(0))]);
    expect(strokesToward(played)).toEqual(['up', 'up']);
    expect(played.outcome).not.toHaveProperty('endTurn');
    expect(failureOf(played, `id:"${F}"`).message).toMatch(/the last 2, swiping up, did not move it: they touched down at 201,416 on other "bar"/);
  });

  it('no swipe left for the turn: the failure is the proof\'s, after the one stroke, and names the side the tree places it on', () => {
    const played = play({ ...IPHONE, maxSwipes: 1 }, [at(0), at(0)]);
    expect(strokesToward(played)).toEqual(['up']);
    expect(failureOf(played, `id:"${F}"`).message).toMatch(
      /failed after 1 swipe \(swiping up did not move it: the tree lists the content of scrollable \(0,380 402x180\) ending at its top — content exhausted\) — .*scroll_until it with direction: "down"$/,
    );
  });

  it('once only: strokes the other way that the tree then shows at that end too stop on the proof, not turn back again', () => {
    // A replayed tree never moves: down is not at its end, so the two-stroke rule ends it — no second turn.
    const played = play(IPHONE, [at(0), at(0), at(0), at(0)]);
    expect(strokesToward(played)).toEqual(['up', 'down', 'down']);
    expect(played.outcome).toMatchObject({ kind: 'bound', by: { of: 'exhausted', lastStroke: 'down' }, endTurn: { way: 'up', to: 'down' } });
  });

  it('a target not in the tree: no scroll view of its own is known, so the strokes go over the screen\'s own — on WDA the scroll view drawn largest, `upper` (A178) — and its read at its top proves the end after ONE stroke up', () => {
    const played = play(IPHONE, [at(0, 'nope'), at(0, 'nope')]);
    expect(strokesToward(played)).toEqual(['up']);
    expect(failureOf(played, 'id:"nope"').message).toContain(
      'failed after 1 swipe (swiping up did not change the screen: the tree lists the content of scrollable (0,110 402x220) ending at its top — content exhausted)',
    );
  });

  it('a target not in the tree, asked down: `upper`\'s content runs on below it, so no end proof — two unmoved strokes; the stop names `lower`, the listed scroll view along the stroke the swipes did not go over, with its rect as the next call\'s `within` and the generic causes after the else', () => {
    const played = play({ ...IPHONE, direction: 'down' }, [at(0, 'nope'), at(0, 'nope'), at(0, 'nope')]);
    expect(strokesToward(played)).toEqual(['down', 'down']);
    expect(failureOf(played, 'id:"nope"').message).toContain(
      'failed after 2 swipes (the last 2, swiping down, did not change the screen: the swipes went over the scroll view 0,110 402x220 only; the tree shows another scroll view that scrolls vertically, which the swipes did not go over: scrollable (0,380 402x180) — if the element lies in it, scroll_until it again with within: {"x":0,"y":380,"width":402,"height":180}; else: content exhausted, still loading, or the swipes were not taken)',
    );
  });

  it('a target not in the tree over an EMPTY WDA scroll view (an empty state: its scroll indicators and a wrapper of '
    + 'nothing): it is no candidate, so the strokes go over the screen box and two unchanged trees end the call',
  () => {
    const title = node({ role: 'text', label: 'Title', rect: { x: 0, y: 50, width: 402, height: 40 } });
    // As WDA lists an empty table: a wrapper at its frame, then its two scroll indicators, each with its bare thumb.
    const frame = { x: 0, y: 100, width: 402, height: 700 };
    const bar = (label: string, rect: Rect, thumb: Rect): UiNode =>
      node({ role: 'container', label, value: '0 %', rect, children: [node({ role: 'container', rect: thumb })] });
    const list = node({ role: 'scrollable', rect: frame, children: [
      node({ role: 'container', rect: frame }),
      bar('Vertical scroll bar, 1 page', { x: 369, y: 100, width: 30, height: 694 },
        { x: 393, y: 103, width: 3, height: 688 }),
      bar('Horizontal scroll bar, 1 page', { x: 0, y: 767, width: 402, height: 30 },
        { x: 3, y: 791, width: 396, height: 3 }),
    ] });
    const screen = { x: 0, y: 0, width: 402, height: 874 };
    const empty = node({ role: 'container', unclippedFrames: true, rect: screen, children: [title, list] });
    const row: Row = { tree: empty, found: [] };
    const played = play({ ...IPHONE, direction: 'down', maxSwipes: 4 }, [row, row, row]);
    // Over the screen box, not the list's 201,660 → 201,240.
    const box = { from: { x: 201, y: 699 }, to: { x: 201, y: 175 } };
    expect(played.steps.flatMap((s) => (s.do === 'stroke' ? [s.points] : []))).toEqual([box, box]);
    expect(strokesToward(played)).toEqual(['down', 'down']);
    expect(failureOf(played, 'id:"nope"').message).toContain(
      'failed after 2 swipes (the last 2, swiping down, did not change the screen: content exhausted, still loading, '
        + 'or the swipes were not taken)',
    );
  });

  it('a target not in the tree over a list of rows that name nothing (A188): stroked inside the list, which ends the '
    + 'call at its end', () => {
    // React Native's bare rows as the lab measured them, the content `up` points on.
    const listed = (up: number): Row => {
      const tree = parseWdaSource(readFileSync(new URL('../../docs/truth/live-records/ios-measure/a188/rn-bare-rows.wda.json', import.meta.url), 'utf8'));
      const list = [...everyNode(tree)].find((n) => n.role === 'scrollable')!;
      const move = (n: UiNode): void => {
        n.rect = { ...n.rect, y: n.rect.y - up };
        n.children.forEach(move);
      };
      move(list.children[0]);
      return { tree, found: [] };
    };
    const end = 2305 - 751;
    const played = play({ ...IPHONE, direction: 'down', maxSwipes: 6 }, [listed(0), listed(800), listed(end), listed(end)]);
    // The list is 0,124 402x751: over the screen box the strokes would run 201,699 → 201,175.
    const stroke = { from: { x: 201, y: 724 }, to: { x: 201, y: 274 } };
    expect(played.steps.flatMap((s) => (s.do === 'stroke' ? [s.points] : []))).toEqual([stroke, stroke, stroke]);
    expect(failureOf(played, 'id:"nope"').message).toContain('ending at its bottom — content exhausted');
  });

  it('a blank scroll view behind a list that names its rows does not take its strokes (A188): a full-screen pager of '
    + 'blank pages, or a full-screen vertical one', () => {
    const screen: Rect = { x: 0, y: 0, width: 402, height: 874 };
    const frame = (rect: Rect): UiNode => node({ role: 'container', rect });
    const pager = node({ role: 'scrollable', rect: screen, children: [0, 1, 2].map((i) => frame({ ...screen, x: i * 402 })) });
    const page = node({ role: 'scrollable', rect: screen, children: [frame({ ...screen, height: 3000 })] });
    const rows = Array.from({ length: 30 }, (_, i) => node({ role: 'text', label: `Row ${i}`, rect: { x: 0, y: 300 + i * 50, width: 402, height: 50 } }));
    const list = node({ role: 'scrollable', rect: { x: 0, y: 300, width: 402, height: 500 }, children: rows });
    for (const behind of [pager, page]) {
      const tree = node({ role: 'container', unclippedFrames: true, rect: screen, children: [behind, list] });
      const row: Row = { tree, found: [] };
      const played = play({ ...IPHONE, direction: 'down', maxSwipes: 2 }, [row, row, row]);
      const strokes = played.steps.flatMap((s) => (s.do === 'stroke' ? [s.points] : []));
      const over = { from: { x: 201, y: 700 }, to: { x: 201, y: 400 } };
      expect(strokes).toEqual([over, over]);
    }
  });

  it('a scroll view of bare rows is stroked along its own axis only (A188): across it the strokes go over the screen '
    + 'box, never refused', () => {
    const screen: Rect = { x: 0, y: 0, width: 402, height: 874 };
    const bare = (rect: Rect, content: Rect): UiNode => node({ role: 'scrollable', rect, children: [node({ role: 'container', rect: content })] });
    const carousel = (y: number, height: number) => bare({ x: 0, y, width: 402, height }, { x: 0, y, width: 1400, height });
    const list = bare({ x: 0, y: 600, width: 402, height: 200 }, { x: 0, y: 600, width: 402, height: 2000 });
    // As WDA lists UIKit's table of bare rows: nothing but a scroll bar.
    const frame = { x: 0, y: 300, width: 402, height: 574 };
    const table = node({ role: 'scrollable', scrollAxis: 'vertical', rect: frame, children: [
      node({ role: 'container', label: 'Vertical scroll bar, 3 pages', value: '0 %', rect: { x: 369, y: 300, width: 30, height: 540 },
        children: [node({ role: 'container', rect: { x: 396, y: 800, width: 3, height: 7 } })] }),
    ] });
    const strokes = (children: UiNode[], direction: 'down' | 'right') => {
      const row: Row = { tree: node({ role: 'container', unclippedFrames: true, rect: screen, children }), found: [] };
      const played = play({ ...IPHONE, direction, maxSwipes: 1 }, [row, row]);
      return played.steps.flatMap((s) => (s.do === 'stroke' ? [s.points] : []));
    };
    const down = { from: { x: 201, y: 699 }, to: { x: 201, y: 175 } };
    const right = { from: { x: 322, y: 437 }, to: { x: 80, y: 437 } };
    expect(strokes([carousel(100, 150), table], 'down')).toEqual([down]);
    expect(strokes([carousel(100, 150), table], 'right')).toEqual([{ from: { x: 322, y: 175 }, to: { x: 80, y: 175 } }]);
    expect(strokes([list], 'right')).toEqual([right]);
    // The larger carousel does not take the smaller list's strokes, nor the list the carousel's.
    expect(strokes([carousel(100, 400), list], 'down')).toEqual([{ from: { x: 201, y: 760 }, to: { x: 201, y: 640 } }]);
    expect(strokes([carousel(100, 150), list], 'right')).toEqual([{ from: { x: 322, y: 175 }, to: { x: 80, y: 175 } }]);
  });

  it('Android: a target not in the tree over an empty RecyclerView (uiautomator marks it `scrollable="false"`, so '
    + 'nothing clips): no main scroller, the screen box, and two unchanged trees end the call — as before A178', () => {
    const dump = parseDump(`<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="dev.averi.lab"
        scrollable="false" bounds="[0,0][1080,2220]">
    <node index="0" text="Inbox" resource-id="" class="android.widget.TextView" package="dev.averi.lab"
          scrollable="false" bounds="[0,100][1080,250]"/>
    <node index="1" text="" resource-id="dev.averi.lab:id/list" class="androidx.recyclerview.widget.RecyclerView"
          package="dev.averi.lab" scrollable="false" bounds="[0,250][1080,2220]"/>
  </node>
</hierarchy>`);
    const row: Row = { tree: dump, found: [] };
    const screen = { width: 1080, height: 2220 };
    const rules = { direction: 'down', fully: false, maxSwipes: 6, timeoutMs: 15_000, screen } as const;
    const played = play(rules, [row, row, row]);
    expect(strokesToward(played)).toEqual(['down', 'down']);
    expect(failureOf(played, 'id:"nope"').message).toContain(
      'failed after 2 swipes (the last 2, swiping down, did not change the screen: content exhausted, still loading, '
        + 'or the swipes were not taken)',
    );
  });

  it('a list still settling proves nothing: a read the stroke left moving (a bounce at its top) is no proof; the next read that finds it still is', () => {
    // At(-20): the content pulled 20 pt down past its top — it still lists nothing above `lower`, but it moved.
    const played = play({ ...IPHONE, maxSwipes: 8 }, [at(0), at(-20), at(0), at(0), at(260), at(520), at(780), at(930), at(930)]);
    expect(strokesToward(played)).toEqual(['up', 'up', 'up', 'down', 'down', 'down', 'down']);
    expect(played.outcome).toMatchObject({ kind: 'visible', endTurn: { way: 'up', to: 'down', after: 3, unmoved: 1 } });
    // Not "3 swipes up did not move it": the first two did (the bounce).
    expect(describeScrollResult(resultOf(played))).toMatch(/; 3 swipes up, the last of which did not move it — the tree lists the content of scrollable \(0,380 402x180\) ending at its top — so averi turned down/);
  });

  it('a read a whole point off, as WDA rounds a list resting a third of a point off its top, is a read that did not move: the end proven after ONE stroke (measured live)', () => {
    // Round 7 (A1).
    // Measured on the lab simulator, one stroke up at `lower`'s top each: F 51,1381 300x64 over content 0,381 402x1300
    // (the origin rounded up), or F 51,1380 300x65 over 0,380 402x1301 (the size rounded up) — never more than a point.
    const grown = (offset: number): Row => {
      const tree = scrolled(offset);
      const grow = (n: UiNode): UiNode => {
        const taller = n.identifier === F || (n.rect.y === LOWER.y - offset && n.rect.height === 1300);
        return { ...n, rect: taller ? { ...n.rect, height: n.rect.height + 1 } : n.rect, children: n.children.map(grow) };
      };
      const t = grow(tree);
      return { tree: t, found: [...everyNode(t)].filter((n) => n.identifier === F) };
    };
    expect(grown(0).found?.[0]?.rect).toEqual({ x: 51, y: 1380, width: 300, height: 65 });
    for (const unmoved of [at(-1), grown(0)]) {
      const played = play(IPHONE, [at(0), unmoved, at(260), at(520), at(780), at(930), at(930)]);
      expect(strokesToward(played)).toEqual(['up', 'down', 'down', 'down', 'down']);
      expect(played.outcome).toMatchObject({ kind: 'visible', endTurn: { way: 'up', to: 'down', after: 1, unmoved: 1 } });
      expect(describeScrollResult(resultOf(played))).toMatch(/; 1 swipe up did not move it — the tree lists the content of scrollable \(0,380 402x180\) ending at its top — so averi turned down/);
    }
    // Two points off is motion: no proof on that read.
    expect(strokesToward(play(IPHONE, [at(0), at(-2), at(-2), at(260)])).slice(0, 3)).toEqual(['up', 'up', 'down']);
  });

  it('uiautomator (Android): a target dumped clipped out past the far edge of a list the strokes do not move — no turn, the tree cannot list where the content ends; the strokes go the caller\'s way to the bound and the failure names the side', () => {
    const list: Rect = { x: 0, y: 297, width: 1080, height: 1923 };
    const out: Row = { found: [{ ...node({ role: 'button', identifier: 'apps', rect: { x: 198, y: 2220, width: 126, height: 0 } }), clippedOut: 'bottom' }], scroller: list };
    const played = play({ ...IPHONE, maxSwipes: 3, screen: { width: 1080, height: 2220 } }, [out, out, out, out]);
    expect(strokesToward(played)).toEqual(['up', 'up', 'up']);
    expect(played.outcome).not.toHaveProperty('endTurn');
    expect(failureOf(played, 'id:apps').message).toMatch(/clipped out below its scroll container.*direction: "down"/);
  });

  it('the target past the far edge of ANOTHER scroll view than the one proven at its end: no turn — the proof ends the scroll, naming the side', () => {
    // The second read lists F at the same rect, but under `upper` (0,110 402x220), past ITS bottom; `lower`, the one
    // the stroke went over, still lists its content ending at its top.
    const moved = (): Row => {
      const tree = scrolled(0);
      let f: UiNode | undefined;
      const strip = (n: UiNode): UiNode => ({ ...n, children: n.children.filter((c) => c.identifier !== F).map(strip) });
      const withF = (n: UiNode): UiNode => {
        if (n.role === 'scrollable' && n.rect.y === 110) {
          f = node({ role: 'button', identifier: F, label: 'Target F', rect: { x: 51, y: 1380, width: 300, height: 64 } });
          return { ...n, children: [...n.children, f] };
        }
        return { ...n, children: n.children.map(withF) };
      };
      const t = withF(strip(tree));
      return { tree: t, found: f === undefined ? [] : [f] };
    };
    const played = play(IPHONE, [at(0), moved()]);
    expect(strokesToward(played)).toEqual(['up']);
    expect(played.outcome).not.toHaveProperty('endTurn');
    expect(played.outcome).toMatchObject({ kind: 'bound', by: { of: 'exhausted', ends: { way: 'up', unmoved: 1 } } });
  });

  it('a flush probe that moves nothing is no proof of an end: the stop it checks is reported checked, never "content exhausted"', () => {
    // A clipping list (Android's mark, on a tree of unclipped frames, so both questions can be asked of one tree): its
    // first row flush with its top, the list listing nothing above it — `fully: true` probes up, and as that held, once more (T12).
    const list: Rect = { x: 0, y: 300, width: 402, height: 400 };
    const row = node({ role: 'button', identifier: 'first', rect: { x: 0, y: 300, width: 402, height: 64 } });
    const tree = node({
      role: 'container',
      unclippedFrames: true,
      rect: { x: 0, y: 0, width: 402, height: 874 },
      children: [node({ role: 'scrollable', rect: list, clipsDescendants: true, children: [node({ role: 'other', rect: { x: 0, y: 300, width: 402, height: 1200 } }), row] })],
    });
    const r: Row = { tree, found: [row] };
    const played = play({ ...IPHONE, direction: 'down', fully: true }, [r, r, r]);
    expect(played.steps[0]).toMatchObject({ do: 'stroke', probe: true, toward: 'up' });
    expect(played.steps[1]).toMatchObject({ do: 'stroke', probe: true, toward: 'up' });
    expect(played.outcome).toMatchObject({ kind: 'visible', swipes: 2, flush: { edge: 'top', checked: true } });
  });
});
