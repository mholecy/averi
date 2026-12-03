import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { screenIdentity } from '../../src/ui-tree/read-tree.js';
import { parseDump } from '../helpers/android-dumps.js';
import { loadCatalog } from '../../scripts/truth/catalog.js';
import { selectCases } from '../../scripts/truth/live-cases.js';
import { CHANGED_CELLS, changedCases, judgeChangedScroll } from '../../scripts/truth/live-changed.js';
import type { LabState, ProbeEvent } from '../../scripts/truth/schema.js';

// The changed cases (scripts/truth/live-changed.ts, backlog A136; ADR 0018 residual 22): scroll_until for a goal that
// only the screen a drag puts in place shows (Views.kt#swapScreen) — averi must say its swipe changed the screen, never
// claim the goal found.

const state = (events: ProbeEvent[]): LabState =>
  ({ cell: 'views-swap', ready: true, screen: { x: 0, y: 0, width: 1080, height: 2220 }, scale: 1, frames: {}, events: events.map((e) => ({ ...e, at: 0 })) }) as LabState;
const launched = state([]);
const swapped = state([{ kind: 'touch', tag: '540,1300' }, { kind: 'screen', tag: 'two' }]);
const touchedOnly = state([{ kind: 'touch', tag: '540,1300' }]);

const CHANGED =
  'ERROR scroll_until id:"lab.views-swap.goal" stopped after 1 swipe — the swipe CHANGED THE SCREEN: none of the 12 elements the read before it listed by id (id:"lab.views-swap.page1", id:"lab.views-swap.list", id:"lab.views-swap.row1", …) is in the tree after it, and nothing it touched down on at (540,1300) is still listed — it most likely dismissed a sheet or a modal presented over the screen, or the app left the screen. The element is in the tree only after that change, on the new screen: not judged, not claimed visible, and no further swipe was sent.';
const VISIBLE = 'Element id:"lab.views-actionbar-swap.goal" visible after 1 swipe. Rect {"x":127,"y":800,"width":825,"height":176}';
// averi's own stops: the goal absent or out of reach, said of the screen its swipe put in place.
const MAX_SWIPES = 'ERROR scroll_until id:"lab.views-swap.goal" failed after 30 swipes (maxSwipes) — the element never appeared in the tree.';
const EXHAUSTED = 'ERROR scroll_until id:"lab.views-swap.goal" failed after 3 swipes — the content is exhausted: swiping up no longer changes the screen.';
// No averi verdict: the client threw (a timeout), the device failed its tree read, the arguments were refused.
const THROWN = 'ERROR (thrown) MCP error -32001: Request timed out';
const TREE_FAILED = 'ERROR scroll_until id:"lab.views-swap.goal" failed after 0 swipes — last UI tree read failed: adb exited 1';
const ARGS_REFUSED = 'ERROR scroll_until: maxSwipes must be a positive integer';

describe('the changed cases: scroll_until for the goal on each screen-change cell, Android only, in the visibility group', () => {
  it('five cases on Android, one a cell, each one scroll_until for the goal by id', async () => {
    const cases = (await selectCases({ platform: 'android', app: 'native', groups: ['visibility'] })).filter((c) => c.id.startsWith('changed:'));
    expect(cases.map((c) => [c.id, c.cell, c.group])).toEqual([
      ['changed:views-swap', 'views-swap', 'visibility'],
      ['changed:views-actionbar-swap', 'views-actionbar-swap', 'visibility'],
      ['changed:views-dialog-swap', 'views-dialog-swap', 'visibility'],
      ['changed:views-appcompat-swap', 'views-appcompat-swap', 'visibility'],
      ['changed:views-chrome-swap', 'views-chrome-swap', 'visibility'],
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

  it('CHANGED_CELLS are the views family\'s cells with a `-two` twin, in the catalog\'s order', async () => {
    const ids = (await loadCatalog()).cells.filter((c) => c.family === 'views').map((c) => c.id);
    expect([...CHANGED_CELLS]).toEqual(ids.filter((id) => ids.includes(`${id}-two`)));
    expect(changedCases().map((c) => c.cell)).toEqual([...CHANGED_CELLS]);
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

// A139 (ADR 0018, the amendment "AppCompat's decor id names no screen", and residual 22): the two pairs whose pages
// list ids in the app's own package on both, as the emulator dumped them (tests/fixtures/truth/android-averi_lab-api33,
// page one and its `-two` twin) — the ids each page lists as its own (read-tree.ts#screenIdentity: a screen frame's,
// the platform's and AppCompat's sub-decor's left out) that the other lists too. While one is shared,
// read-tree.ts#anotherScreen tells no change.
describe('A139: the own ids page one and page two share, as their dumps give them', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const ownIds = (dump: string) => screenIdentity(parseDump(readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8'))).ownIds;
  const shared = (cell: string) => {
    const [one, two] = [ownIds(cell), ownIds(`${cell}-two`)];
    return [...one].filter((id) => two.has(id)).sort();
  };

  // Under Theme.AppCompat.Light.DarkActionBar the sub-decor's root is `decor_content_parent` (no `action_bar_root`,
  // which only a NoActionBar theme's sub-decor has), and it reaches from the status bar to the navigation bar, a screen
  // frame; the bar's container and the bar itself, 154 px tall above `android:id/content`, are AppCompat's sub-decor ids
  // (android-tree-dialect.ts#APPCOMPAT_DECOR_ENTRIES): in the app's package, and neither page's own.
  it('views-appcompat-swap: none — the sub-decor ids both pages list are no own id of either', () => {
    expect(shared('views-appcompat-swap')).toEqual([]);
  });

  // Material's BottomNavigationView gives each item view its menu id (nav_home, …) and the item's parts its own ids,
  // all in the app's package: the toolbar, the container and the bottom navigation are not alone.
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
