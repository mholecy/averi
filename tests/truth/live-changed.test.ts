import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { everyNode, type UiNode } from '../../src/adapters/types.js';
import { screenIdentity } from '../../src/ui-tree/screen-identity.js';
import { parseDump } from '../helpers/android-dumps.js';
import { loadCatalog } from '../../scripts/truth/catalog.js';
import { selectCases } from '../../scripts/truth/live-cases.js';
import { CHANGED_CELLS, SCROLLED_CELLS, changedCases, judgeChangedScroll, judgeScrolled, scrolledCases } from '../../scripts/truth/live-changed.js';
import type { LabState, ProbeEvent } from '../../scripts/truth/schema.js';

const state = (events: ProbeEvent[]): LabState =>
  ({ cell: 'views-swap', ready: true, screen: { x: 0, y: 0, width: 1080, height: 2220 }, scale: 1, frames: {}, events: events.map((e) => ({ ...e, at: 0 })) }) as LabState;
const launched = state([]);
const swapped = state([{ kind: 'touch', tag: '540,1300' }, { kind: 'screen', tag: 'two' }]);
const touchedOnly = state([{ kind: 'touch', tag: '540,1300' }]);

const CHANGED =
  'ERROR scroll_until id:"lab.views-swap.goal" stopped after 1 swipe — the swipe CHANGED THE SCREEN: none of the 12 elements the read before it listed by id (id:"lab.views-swap.page1", id:"lab.views-swap.list", id:"lab.views-swap.row1", …) is in the tree after it, and nothing it touched down on at (540,1300) is still listed — it most likely dismissed a sheet or a modal presented over the screen, or the app left the screen. The element is in the tree only after that change, on the new screen: not judged, not claimed visible, and no further swipe was sent.';
const VISIBLE = 'Element id:"lab.views-actionbar-swap.goal" visible after 1 swipe. Rect {"x":127,"y":800,"width":825,"height":176}';
const MAX_SWIPES = 'ERROR scroll_until id:"lab.views-swap.goal" failed after 30 swipes (maxSwipes) — the element never appeared in the tree.';
const EXHAUSTED = 'ERROR scroll_until id:"lab.views-swap.goal" failed after 3 swipes — the content is exhausted: swiping up no longer changes the screen.';
const THROWN = 'ERROR (thrown) MCP error -32001: Request timed out';
const TREE_FAILED = 'ERROR scroll_until id:"lab.views-swap.goal" failed after 0 swipes — last UI tree read failed: adb exited 1';
const ARGS_REFUSED = 'ERROR scroll_until: maxSwipes must be a positive integer';

describe('the changed cases: scroll_until for the goal on each screen-change cell, Android only, in the visibility group', () => {
  it('six cases on Android, one a cell, each one scroll_until for the goal by id', async () => {
    const cases = (await selectCases({ platform: 'android', app: 'native', groups: ['visibility'] })).filter((c) => c.id.startsWith('changed:'));
    expect(cases.map((c) => [c.id, c.cell, c.group])).toEqual([
      ['changed:views-swap', 'views-swap', 'visibility'],
      ['changed:views-actionbar-swap', 'views-actionbar-swap', 'visibility'],
      ['changed:views-dialog-swap', 'views-dialog-swap', 'visibility'],
      ['changed:views-appcompat-swap', 'views-appcompat-swap', 'visibility'],
      ['changed:views-chrome-swap', 'views-chrome-swap', 'visibility'],
      ['changed:views-list-swap', 'views-list-swap', 'visibility'],
    ]);
    for (const c of cases) {
      expect(c.calls).toEqual([{ tool: 'scroll_until', args: { selector: `id:"lab.${c.cell}.goal"` } }]);
      expect(c.platforms).toEqual(['android']);
    }
  });

  it('none on iOS, none in another group, and `--cells` keeps a cell\'s own', async () => {
    expect((await selectCases({ platform: 'ios', app: 'native', groups: ['visibility'] })).filter((c) => c.id.startsWith('changed:'))).toEqual([]);
    expect((await selectCases({ platform: 'android', app: 'native', groups: ['forms'] })).filter((c) => c.id.startsWith('changed:'))).toEqual([]);
    const one = await selectCases({ platform: 'android', app: 'native', groups: ['visibility'], onlyCells: ['views-swap'] });
    expect(one.filter((c) => c.id.startsWith('changed:')).map((c) => c.id)).toEqual(['changed:views-swap']);
  });

  const DUMP_ONLY = ['views-appcompat-toolbar', 'views-appcompat-actionmode'];

  it('CHANGED_CELLS and SCROLLED_CELLS are the views family\'s cells with a `-two` twin, but the dump-only ones, each in the catalog\'s order', async () => {
    const ids = (await loadCatalog()).cells.filter((c) => c.family === 'views').map((c) => c.id);
    const twinned = ids.filter((id) => ids.includes(`${id}-two`) && !DUMP_ONLY.includes(id));
    expect(DUMP_ONLY.every((id) => ids.includes(id) && ids.includes(`${id}-two`))).toBe(true);
    expect([...CHANGED_CELLS, ...SCROLLED_CELLS].sort()).toEqual([...twinned].sort());
    expect([...CHANGED_CELLS]).toEqual(twinned.filter((id) => (CHANGED_CELLS as readonly string[]).includes(id)));
    expect([...SCROLLED_CELLS]).toEqual(twinned.filter((id) => (SCROLLED_CELLS as readonly string[]).includes(id)));
    expect(changedCases().map((c) => c.cell)).toEqual([...CHANGED_CELLS]);
    expect(scrolledCases().map((c) => c.cell)).toEqual([...SCROLLED_CELLS]);
  });
});

describe('judgeChangedScroll — the swap logged is the premise, the changed stop the answer', () => {
  it('the swap logged and averi said its swipe changed the screen: ok', () => {
    expect(judgeChangedScroll([CHANGED], swapped, launched)).toMatchObject({ outcome: 'ok', kind: 'refused' });
  });

  it('the swap logged and averi claimed the goal visible: MISMATCH changed-claim — found on the screen its own stroke put there', () => {
    expect(judgeChangedScroll([VISIBLE], swapped, launched)).toMatchObject({ outcome: 'MISMATCH', cls: 'changed-claim', kind: 'visible' });
  });

  it('no swap logged: LOUD no-swap whatever averi said — the case proved nothing', () => {
    expect(judgeChangedScroll([CHANGED], touchedOnly, launched)).toMatchObject({ outcome: 'LOUD', cls: 'no-swap' });
    expect(judgeChangedScroll([VISIBLE], launched, launched)).toMatchObject({ outcome: 'LOUD', cls: 'no-swap' });
  });

  it('a swap logged before the launch\'s state is no swap of this call', () => {
    expect(judgeChangedScroll([CHANGED], swapped, swapped)).toMatchObject({ outcome: 'LOUD', cls: 'no-swap' });
  });

  it('the swap logged and averi stopped with the goal absent or out of reach: MISMATCH changed-unsaid — a stop on the screen its own stroke put there', () => {
    for (const stop of [MAX_SWIPES, EXHAUSTED]) {
      expect(judgeChangedScroll([stop], swapped, launched)).toMatchObject({ outcome: 'MISMATCH', cls: 'changed-unsaid' });
    }
  });

  it('the swap logged and a reply that claims nothing: LOUD not-reached — no averi verdict to judge', () => {
    for (const nothing of [THROWN, TREE_FAILED, ARGS_REFUSED]) {
      expect(judgeChangedScroll([nothing], swapped, launched)).toMatchObject({ outcome: 'LOUD', cls: 'not-reached' });
    }
  });
});

const jumped = state([{ kind: 'touch', tag: '540,1635' }, { kind: 'jump', tag: 'list' }]);
const FOUND = 'Element id:"lab.views-chrome-fling.goal" fully visible after 1 swipe';

describe('judgeScrolled — the jump logged is the premise, the goal claimed visible the answer', () => {
  it('the jump logged and the goal claimed visible, no change said: ok', () => {
    expect(judgeScrolled([FOUND], jumped, launched)).toMatchObject({ outcome: 'ok', kind: 'visible' });
  });

  it('the jump logged and averi said its swipe changed the screen: MISMATCH scroll-called-changed — a scroll read as another screen', () => {
    expect(judgeScrolled([CHANGED], jumped, launched)).toMatchObject({ outcome: 'MISMATCH', cls: 'scroll-called-changed' });
  });

  it('the jump logged and another stop of scroll_until\'s own: MISMATCH scroll-stopped — the goal lay whole on the list', () => {
    for (const stop of [MAX_SWIPES, EXHAUSTED]) {
      expect(judgeScrolled([stop], jumped, launched)).toMatchObject({ outcome: 'MISMATCH', cls: 'scroll-stopped' });
    }
  });

  it('no jump logged: LOUD no-jump whatever averi said — the case proved nothing', () => {
    expect(judgeScrolled([FOUND], touchedOnly, launched)).toMatchObject({ outcome: 'LOUD', cls: 'no-jump' });
    expect(judgeScrolled([CHANGED], jumped, jumped)).toMatchObject({ outcome: 'LOUD', cls: 'no-jump' });
  });

  it('the jump logged and a reply that claims nothing: LOUD not-reached', () => {
    for (const nothing of [THROWN, TREE_FAILED, ARGS_REFUSED]) {
      expect(judgeScrolled([nothing], jumped, launched)).toMatchObject({ outcome: 'LOUD', cls: 'not-reached' });
    }
  });
});

describe('the scrolled cases: scroll_until for the goal on each scroll cell, Android only, in the visibility group', () => {
  it('three cases after the changed ones, one a cell, each one scroll_until for the goal by id', async () => {
    const cases = (await selectCases({ platform: 'android', app: 'native', groups: ['visibility'] })).filter((c) => c.id.startsWith('scrolled:'));
    expect(cases.map((c) => [c.id, c.cell, c.group])).toEqual([
      ['scrolled:views-chrome-fling', 'views-chrome-fling', 'visibility'],
      ['scrolled:views-chrome-collapse', 'views-chrome-collapse', 'visibility'],
      ['scrolled:views-edge-collapse', 'views-edge-collapse', 'visibility'],
    ]);
    for (const c of cases) {
      expect(c.calls).toEqual([{ tool: 'scroll_until', args: { selector: `id:"lab.${c.cell}.goal"` } }]);
      expect(c.platforms).toEqual(['android']);
    }
    expect((await selectCases({ platform: 'ios', app: 'native', groups: ['visibility'] })).filter((c) => c.id.startsWith('scrolled:'))).toEqual([]);
    const one = await selectCases({ platform: 'android', app: 'native', groups: ['visibility'], onlyCells: ['views-chrome-collapse'] });
    expect(one.filter((c) => c.id.startsWith('scrolled:') || c.id.startsWith('changed:')).map((c) => c.id)).toEqual(['scrolled:views-chrome-collapse']);
  });
});

describe('A141: the kept-chrome scroll pairs, as their dumps give them', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const tree = (dump: string) => parseDump(readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8'));
  const scope = (t: UiNode): UiNode => [...everyNode(t)].find((n) => n.identifier === 'fragment_container')!;
  const ownIn = (t: UiNode) => new Set([...screenIdentity(scope(t)).ownIds].filter((id) => id !== 'container:fragment_container'));
  const listOf = (t: UiNode) => [...everyNode(scope(t))].filter((n) => n.role === 'scrollable').map((n) => n.rect);
  const CHROME = ['container:bottom_navigation', 'container:fragment_container', 'container:toolbar'];

  for (const [cell, keepsRect] of [['views-chrome-fling', true], ['views-chrome-collapse', false]] as const) {
    it(`${cell}: no own id shared inside the container, the chrome's shared, the list's rect ${keepsRect ? 'kept' : 'changed'}`, () => {
      const [one, two] = [tree(cell), tree(`${cell}-two`)];
      const [inOne, inTwo] = [ownIn(one), ownIn(two)];
      expect(inOne.size).toBeGreaterThan(0);
      expect(inTwo.has(`text:lab.${cell}.goal`)).toBe(true);
      expect([...inOne].filter((id) => inTwo.has(id))).toEqual([]);
      const [all1, all2] = [screenIdentity(one).ownIds, screenIdentity(two).ownIds];
      for (const id of CHROME) expect([all1.has(id), all2.has(id)]).toEqual([true, true]);
      const [r1, r2] = [listOf(one), listOf(two)];
      expect([r1.length, r2.length]).toEqual([1, 1]);
      if (keepsRect) expect(r2[0]).toEqual(r1[0]);
      else expect(r2[0]).not.toEqual(r1[0]);
    });
  }
});

describe('A145: the edge-to-edge pairs, as their dumps give them', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const tree = (dump: string) => parseDump(readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8'));
  const lists = (t: UiNode) => [...everyNode(t)].filter((n) => n.role === 'scrollable').map((n) => n.rect);
  const edges = (r: UiNode['rect']) => ({ left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height });
  const moved = (a: UiNode['rect'], b: UiNode['rect']) => (['left', 'top', 'right', 'bottom'] as const).filter((e) => edges(a)[e] !== edges(b)[e]);

  for (const [cell, touch, edgesMoved] of [
    ['views-edge-collapse', { x: 540, y: 1899 }, ['top']],
    ['views-list-swap', { x: 540, y: 1833 }, ['left', 'top', 'right']],
  ] as const) {
    it(`${cell}: no app-package id, no own id shared, one list under (${touch.x},${touch.y}) in each read, its edges moved: ${edgesMoved.join(', ')}`, () => {
      const [one, two] = [tree(cell), tree(`${cell}-two`)];
      for (const t of [one, two]) expect([...everyNode(t)].filter((n) => n.identifier !== null && n.frameworkId !== true && !n.identifier.startsWith(`lab.${cell}.`))).toEqual([]);
      const [own1, own2] = [screenIdentity(one).ownIds, screenIdentity(two).ownIds];
      expect(own2.has(`text:lab.${cell}.goal`)).toBe(true);
      expect([...own1].filter((id) => own2.has(id))).toEqual([]);
      const [r1, r2] = [lists(one), lists(two)];
      expect([r1.length, r2.length]).toEqual([1, 1]);
      for (const r of [r1[0]!, r2[0]!]) expect(touch.x >= r.x && touch.x < r.x + r.width && touch.y >= r.y && touch.y < r.y + r.height).toBe(true);
      expect(moved(r1[0]!, r2[0]!)).toEqual([...edgesMoved]);
    });
  }
});

describe('A139: the own ids page one and page two share, as their dumps give them', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const ownIds = (dump: string) => screenIdentity(parseDump(readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8'))).ownIds;
  const shared = (cell: string) => {
    const [one, two] = [ownIds(cell), ownIds(`${cell}-two`)];
    return [...one].filter((id) => two.has(id)).sort();
  };

  it('views-appcompat-swap: none — the sub-decor ids both pages list are no own id of either', () => {
    expect(shared('views-appcompat-swap')).toEqual([]);
  });

  it("views-chrome-swap: the app's toolbar, container and bottom navigation, and every navigation item's ids", () => {
    expect(shared('views-chrome-swap')).toEqual([
      'container:bottom_navigation',
      'container:fragment_container',
      'container:nav_home',
      'container:nav_profile',
      'container:nav_search',
      'container:navigation_bar_item_content_container',
      'container:navigation_bar_item_icon_container',
      'container:navigation_bar_item_inner_content_container',
      'container:navigation_bar_item_labels_group',
      'container:toolbar',
      'image:navigation_bar_item_icon_view',
      'other:navigation_bar_item_active_indicator_view',
      'text:navigation_bar_item_large_label_view',
      'text:navigation_bar_item_small_label_view',
    ]);
  });
});
