import { describe, expect, it } from 'vitest';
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
const TIMED_OUT = 'ERROR scroll_until id:"lab.views-swap.goal": not found within 8000 ms';

describe('the changed cases: scroll_until for the goal on each screen-change cell, Android only, in the visibility group', () => {
  it('three cases on Android, one a cell, each one scroll_until for the goal by id', async () => {
    const cases = (await selectCases({ platform: 'android', app: 'native', groups: ['visibility'] })).filter((c) => c.id.startsWith('changed:'));
    expect(cases.map((c) => [c.id, c.cell, c.group])).toEqual([
      ['changed:views-swap', 'views-swap', 'visibility'],
      ['changed:views-actionbar-swap', 'views-actionbar-swap', 'visibility'],
      ['changed:views-dialog-swap', 'views-dialog-swap', 'visibility'],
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

  it('the swap logged and any other reply: LOUD not-reached — the change unsaid, nothing claimed', () => {
    expect(judgeChangedScroll([TIMED_OUT], swapped, launched)).toMatchObject({ outcome: 'LOUD', cls: 'not-reached' });
  });
});
