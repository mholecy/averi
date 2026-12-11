import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { markIdbDialect, parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseWdaSource } from '../../src/adapters/wda-source.js';
import {
  ACTIVE_WINDOW_HINT,
  missNote,
  missOf,
  missSawScreen,
  missUndecided,
  NO_ID_LISTED,
  READ_FAILED,
  TREE_SOURCE_REMEDY,
  unreadWords,
  withMissNote,
  type Miss,
} from '../../src/ui-tree/miss.js';
import { bareReadingOf } from '../../src/ui-tree/bare-tree.js';
import type { Target } from '../../src/ui-tree/selectors.js';
import { markByWindow } from '../../src/ui-tree/window-mark.js';
import { parseDump } from '../helpers/android-dumps.js';
import { emptyDialog, emptySheet, spinnerDialog, spinnerSheet } from '../helpers/bare-presented.js';
import { node, screen } from '../helpers/fake.js';

// THE decision behind every not-found (ui-tree/miss.ts): why a target is not in the last read, asked with the target,
// in one precedence — a failed read; a match only at 0×0; a bare read; a layer listed alone; the active window only; idb's dialect
// (a read that lists no identifier at all; an id set on a container is in no idb read) — and its words. Over the lab's captures (tests/fixtures/truth/): the
// iOS twins read by idb and by WDA on the same screen, and the Android dumps.

const IOS = new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url);
const ANDROID = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
/** A lab iOS capture as idb's parser gives it (flat, marked with idb's dialect). */
const idb = (cell: string): UiNode => parseIdbDescribeAll(readFileSync(new URL(`${cell}.idb.json`, IOS), 'utf8'));
/** The same screen as WDA's parser gives it (nested, every container's identifier listed). */
const wda = (cell: string): UiNode => parseWdaSource(readFileSync(new URL(`${cell}.wda.json`, IOS), 'utf8'));
/** A lab Android capture as the adapter parses it (the status line uiautomator appends cut). */
const uiautomator = (cell: string): UiNode => {
  const raw = readFileSync(new URL(`${cell}.xml`, ANDROID), 'utf8');
  return parseDump(raw.slice(0, raw.lastIndexOf('>') + 1));
};

/** A tree with one more node at its root's end. */
const plus = (tree: UiNode, ...more: UiNode[]): UiNode => ({ ...tree, children: [...tree.children, ...more] });
const ghost = (identifier: string, clippedOut?: 'top' | 'bottom'): UiNode =>
  node({ identifier, rect: { x: 0, y: 0, width: 0, height: 0 }, ...(clippedOut !== undefined && { clippedOut }) });

const R = 'id:lab.sheet-long-list.R';
const SHORT_R = 'id:lab.sheet-long-list-short.R';
const idR = (id: string): Miss => ({ of: 'idUnlisted', id });
const noId = (id: string): Miss => ({ of: 'noIdListed', id });
/** A launch-transition read idb gave: its Application root alone, nothing of the app's (ui-tree/bare-tree.ts). */
const bareIdb = (): UiNode => markIdbDialect(node({ role: 'container', identifier: null, label: null, rect: { x: 0, y: 0, width: 402, height: 874 } }));

const GONE = new Error('idb gone');
const HELD_NO = uiautomator('held-no');
/** A lone, unlabelled ProgressBar: decoration to isBareTree, a spinner to bareReadingOf's cure. */
const spinner = (): UiNode => node({ role: 'progress', rect: { x: 490, y: 1060, width: 100, height: 100 } });
const heldNoStacked = (tree: UiNode): UiNode => markByWindow(tree, { of: 'stacked', frame: tree.rect, screen: { width: 1080, height: 2220 } });

describe('missOf — (tree, target) → Miss, one table', () => {
  const rows: readonly [what: string, last: { tree?: UiNode; readError?: Error; undecided?: boolean }, target: Target | undefined, miss: Miss][] = [
    // unread outranks everything: the read's error is the story, carried for its words.
    ['a failed read', { tree: idb('sheet-long-list'), readError: GONE }, R, { of: 'unread', error: GONE }],
    ['no read at all', {}, R, { of: 'unread' }],
    ['a failed read after a bare one: the error, not the bare tree', { tree: HELD_NO, readError: GONE }, 'id:ghost', { of: 'unread', error: GONE }],

    // A bare read decides nothing (ui-tree/verdict.ts: presence `unknown`), whatever the source says of its windows.
    ['uiautomator, a launch\'s bare decor (held-no) on the active window: bare, not the active-window hint', { tree: HELD_NO }, 'id:ghost', { of: 'bare', reading: bareReadingOf(HELD_NO) }],
    ['idb, a bare launch read (held-no), an id alone: bare, not idb\'s dialect', { tree: idb('held-no') }, 'id:ghost', { of: 'bare', reading: bareReadingOf(idb('held-no')) }],
    ['a presented layer holding a spinner is still loading (idb\'s sheet): bare, awaitRender', { tree: spinnerSheet() }, 'id:login', { of: 'bare', reading: bareReadingOf(spinnerSheet()) }],
    ['…and Android\'s floating dialog with a lone ProgressBar', { tree: spinnerDialog() }, 'id:login', { of: 'bare', reading: bareReadingOf(spinnerDialog()) }],
    ['an empty presented layer, a target: the layer (idb\'s sheet)', { tree: emptySheet() }, 'id:login', { of: 'presented', layer: { kind: 'screen' }, listed: 'layer' }],
    ['…Android\'s empty dialog window', { tree: emptyDialog() }, 'id:login', { of: 'presented', layer: { kind: 'dialog' }, listed: 'window' }],
    ['an empty presented layer, no target, the reader undecided: bare, closeLayer', { tree: emptySheet(), undecided: true }, undefined, { of: 'bare', reading: bareReadingOf(emptySheet()) }],
    ['…no target, a reader that decided: the tree\'s own facts', { tree: emptySheet() }, undefined, { of: 'presented', layer: { kind: 'screen' }, listed: 'layer' }],
    ['the decor typed `stacked` by the window manager: the layer', { tree: heldNoStacked(HELD_NO) }, 'id:ghost', { of: 'presented', layer: { kind: 'screen' }, listed: 'window' }],
    ['…the same with a ProgressBar in it: still loading, bare', { tree: heldNoStacked(plus(HELD_NO, spinner())) }, 'id:ghost', { of: 'bare', reading: bareReadingOf(heldNoStacked(plus(HELD_NO, spinner()))) }],
    ['a 0×0 match on an otherwise bare tree: it IS in the tree', { tree: plus(HELD_NO, ghost('ghost')) }, 'id:ghost', { of: 'zeroArea', clippedOut: [] }],
    ['the bare decor, no target, the reader decided (an absent check a wrapper answered): the tree\'s own facts', { tree: HELD_NO }, undefined, { of: 'activeWindow' }],
    ['the bare decor, no target, undecided: bare', { tree: HELD_NO, undecided: true }, undefined, { of: 'bare', reading: bareReadingOf(HELD_NO) }],

    // The idb/WDA twins (the lab's sheet-long-list: a UITableViewController in a sheet, its rows' ids set on each cell's
    // label). idb lists no identifier on any element of the read (every AXUniqueId null) — the miss says that fact; WDA
    // lists the id, so the tree holds it.
    ['idb, a read listing no identifier at all (sheet-long-list)', { tree: idb('sheet-long-list') }, R, noId('lab.sheet-long-list.R')],
    ['WDA, the same id on the same screen: the tree holds it, nothing of idb', { tree: wda('sheet-long-list') }, R, { of: 'none' }],
    ['idb, a read listing no identifier at all (sheet-long-list-short)', { tree: idb('sheet-long-list-short') }, SHORT_R, noId('lab.sheet-long-list-short.R')],
    ['WDA, its twin', { tree: wda('sheet-long-list-short') }, SHORT_R, { of: 'none' }],
    ['WDA, an id in no tree: no dialect fact (WDA lists containers\' ids)', { tree: wda('sheet-long-list') }, 'id:lab.nowhere', { of: 'none' }],
    ['idb, an id the list holds, with area: nothing of idb\'s dialect', { tree: plus(idb('sheet-long-list'), node({ identifier: 'g' })) }, 'id:g', { of: 'none' }],
    ['idb, one identifier listed elsewhere: the id unlisted, not the read\'s fact', { tree: plus(idb('sheet-long-list'), node({ identifier: 'g' })) }, R, idR('lab.sheet-long-list.R')],
    ['idb, a flow\'s spec naming the id alone', { tree: idb('sheet-long-list') }, { id: 'lab.sheet-long-list.R' }, noId('lab.sheet-long-list.R')],
    ['idb, an alert whose buttons carry no identifier (alert-dim)', { tree: idb('alert-dim') }, 'id:lab.alert-dim.A', noId('lab.alert-dim.A')],
    ['idb, a bare launch read: it lists nothing of the app\'s, so its ids say nothing of the screen', { tree: bareIdb() }, R, { of: 'bare', reading: bareReadingOf(bareIdb()) }],

    // Only an id ALONE is a statement about the id: the fields AND, and a regex names no one id.
    ['idb, id AND text', { tree: idb('sheet-long-list') }, `${R} text:"Target R"`, { of: 'none' }],
    ['idb, a spec of id AND role', { tree: idb('sheet-long-list') }, { id: 'lab.sheet-long-list.R', role: 'button' }, { of: 'none' }],
    ['idb, a regex id', { tree: idb('sheet-long-list') }, 'id~"lab\\.sheet-long-list\\.R"', { of: 'none' }],
    ['idb, a text', { tree: idb('sheet-long-list') }, 'text:Nope', { of: 'none' }],
    ['idb, no target in hand (an assert)', { tree: idb('sheet-long-list') }, undefined, { of: 'none' }],

    // A layer listed alone outranks idb's dialect: the screen beneath is not in the list at all.
    ['idb, a sheet over the screen (its dismiss region listed)', { tree: idb('sheet-medium') }, 'id:lab.sheet-medium.A', { of: 'presented', layer: { kind: 'screen' }, listed: 'layer' }],
    ['idb, a sheet listing nothing of its own over a host (sheet-medium-edges, a bare tree): the presented layer is decided before the bare read', { tree: idb('sheet-medium-edges') }, 'id:lab.sheet-medium-edges.M', { of: 'presented', layer: { kind: 'screen' }, listed: 'layer' }],
    ['idb, a large sheet with no dismiss region, listing the sheet\'s own ids: idb\'s dialect', { tree: idb('sheet-background') }, 'id:lab.sheet-background.A', idR('lab.sheet-background.A')],

    // Android: the windows uiautomator lists.
    ['uiautomator, a dialog listed alone', { tree: uiautomator('alert-dim') }, 'id:lab.alert-dim.A', { of: 'presented', layer: { kind: 'dialog' }, listed: 'window' }],
    ['uiautomator, a sheet listed alone', { tree: uiautomator('sheet-medium') }, 'id:lab.sheet-medium.A', { of: 'presented', layer: { kind: 'screen' }, listed: 'window' }],
    ['uiautomator, a window it does not mark', { tree: uiautomator('form-picker') }, 'id:lab.form-picker.name', { of: 'activeWindow' }],
    ['uiautomator, a match with area: the tree\'s facts alone', { tree: uiautomator('form-picker') }, 'id:lab.form-picker.country.ST', { of: 'activeWindow' }],

    // A match only at 0×0 says the target IS in the tree: it outranks every fact of what the tree does not list.
    ['uiautomator, matched only clipped out above its scroll container (Settings\' collapsing bar, the lab\'s)', { tree: uiautomator('scroll-collapsing') }, 'id:lab.scroll-collapsing.A', { of: 'zeroArea', clippedOut: ['top'] }],
    ['…clipped out past two sides', { tree: plus(screen(), ghost('g', 'top'), ghost('g', 'bottom')) }, 'id:g', { of: 'zeroArea', clippedOut: ['top', 'bottom'] }],
    ['…one of them not clipped out: no side to name', { tree: plus(screen(), ghost('g', 'top'), ghost('g')) }, 'id:g', { of: 'zeroArea', clippedOut: [] }],
    ['…over a window listed alone', { tree: plus(uiautomator('alert-dim'), ghost('g')) }, 'id:g', { of: 'zeroArea', clippedOut: [] }],
    ['…in idb\'s list, by an id alone', { tree: plus(idb('sheet-long-list'), ghost('g')) }, 'id:g', { of: 'zeroArea', clippedOut: [] }],
    ['…a 0×0 match beside one with area: it is in the tree', { tree: plus(screen(), ghost('g'), node({ identifier: 'g' })) }, 'id:g', { of: 'none' }],
    ['…without the target, never', { tree: plus(screen(), ghost('g')) }, undefined, { of: 'none' }],

    ['a tree that lists every window and marks nothing', { tree: screen(node({ role: 'text', label: 'Home' })) }, 'id:x', { of: 'none' }],
    ['…the same tree with nothing of the app\'s in it: bare', { tree: screen() }, 'id:x', { of: 'bare', reading: bareReadingOf(screen()) }],
  ];

  it.each(rows)('%s', (_, last, target, miss) => {
    expect(missOf({ ...last, target })).toEqual(miss);
  });
});

describe('missNote — the words, once', () => {
  it('each kind\'s note; nothing for unread or none', () => {
    expect(missNote({ of: 'presented', layer: { kind: 'dialog' }, listed: 'window' })).toBe('a dialog is presented over it, and the tree lists only that window — close it first');
    expect(missNote({ of: 'presented', layer: { kind: 'screen' }, listed: 'layer' })).toBe('a sheet or modal is presented over it, and the tree lists only that layer — close it first');
    expect(missNote({ of: 'presented', layer: { kind: 'dialog', label: 'Delete?' }, listed: 'window' })).toBe('a dialog "Delete?" is presented over it, and the tree lists only that window — close it first');
    expect(missNote({ of: 'activeWindow' })).toBe(ACTIVE_WINDOW_HINT);
    expect(missNote({ of: 'zeroArea', clippedOut: [] })).toBe('it matched only 0×0 nodes (scrolled off screen, or collapsed) — if it is in a scroll view, scroll_until it first');
    expect(missNote({ of: 'zeroArea', clippedOut: ['top'] })).toBe('it matched only nodes clipped out above its scroll container (scrolled past it) — scroll_until it with direction: "up" first');
    expect(missNote({ of: 'zeroArea', clippedOut: ['right'] })).toBe('it matched only nodes clipped out right of its scroll container (scrolled past it) — scroll_until it with direction: "right" first');
    expect(missNote({ of: 'zeroArea', clippedOut: ['top', 'bottom'] })).toBe('it matched only nodes clipped out above or below its scroll container — scroll_until it first');
    const reasons =
      'Possible reasons: idb lists nothing beneath the keyboard or a presented sheet, alert or cover, and drops some ids, ' +
      "any set on a container and a UIKit table cell label's among them.";
    expect(missNote({ of: 'idUnlisted', id: 'amount_input' })).toBe(
      `no tree read contained id:"amount_input". ${reasons} ` +
        'If something covers it, close that first; if it is showing, set app.ios.treeSource: wda in averi.yaml',
    );
    expect(missNote({ of: 'noIdListed', id: 'lab.sheet-long-list.R' })).toBe(
      `no tree read contained id:"lab.sheet-long-list.R", and idb's read lists no id on any element. ${reasons} ` +
        'If something covers it, close that first; if it is showing, ask for it by text: or label:, or set app.ios.treeSource: wda in averi.yaml',
    );
    expect(missNote({ of: 'unread' })).toBeUndefined();
    expect(missNote({ of: 'none' })).toBeUndefined();
  });

  it('unread: the read error\'s FIRST line, the cause — never the advice paragraph after it (one-line replies)', () => {
    const idbEmpty = new Error('idb returned an empty accessibility tree (Application)\nThe app may still be rendered');
    expect(missNote({ of: 'unread', error: idbEmpty })).toBe('last UI tree read failed: idb returned an empty accessibility tree (Application)');
    expect(unreadWords(idbEmpty)).toBe(`${READ_FAILED}: idb returned an empty accessibility tree (Application)`);
    expect(missNote({ of: 'unread', error: GONE })).toBe('last UI tree read failed: idb gone');
    expect(withMissNote('not found within 1 s', { of: 'unread', error: idbEmpty })).toBe(
      'not found within 1 s (last UI tree read failed: idb returned an empty accessibility tree (Application))',
    );
  });
});

/** The bare note of an unmarked tree, or of a presented layer still loading, around `shape`. */
const loading = (shape: string): string =>
  `the last UI tree read was bare, ${shape} holding nothing of the app's (only wrappers, unlabeled decoration, ` +
  "or iOS's status bar and launch icon), so it could not decide this — the screen had not rendered by the deadline; compare with screenshot, " +
  'and a longer timeout may be all it needs';
const bareNote = (tree: UiNode): string | undefined => missNote({ of: 'bare', reading: bareReadingOf(tree) });

describe('missNote of a bare read — its shape, what it holds, and its cure', () => {
  // idb's read of a medium sheet over a scrolled host lists the Application and the sheet's two dismiss regions alone
  // (sheet-medium-edges.idb.json): its root is marked presented, so the screen is rendered and no longer poll brings
  // in what lies beneath the sheet — the note says the layer, not "had not rendered".
  it('an empty presented sheet: the presented layer listed alone, and to close it — not "a longer timeout may be all it needs"', () => {
    expect(bareNote(emptySheet())).toBe(
      'the last UI tree read was bare, 4 nodes (roles: other ×3, container ×1) holding only a presented layer, listed alone and listing nothing ' +
        'of its own (the screen beneath it is not in this read), so it could not decide this — the screen is rendered and no longer timeout ' +
        'changes this read: close the layer, or compare with screenshot',
    );
  });

  it('the same on Android: an empty floating dialog window, marked dialog, says the presented layer', () => {
    expect(bareNote(emptyDialog())).toMatch(/^the last UI tree read was bare, 2 nodes \(roles: container ×1, other ×1\) holding only a presented layer, .* close the layer, or compare with screenshot$/);
  });

  it('a presented layer holding a spinner is still loading: the idb sheet and the Android dialog keep the "had not rendered" note', () => {
    expect(bareNote(spinnerSheet())).toBe(loading('5 nodes (roles: other ×3, container ×1, progress ×1)'));
    expect(bareNote(spinnerDialog())).toBe(loading('3 nodes (roles: container ×2, progress ×1)'));
  });

  it('the root\'s mark is the switch: the same read unmarked keeps the bare note byte for byte', () => {
    const { presentation: _mark, ...unmarked } = emptySheet();
    expect(bareNote(unmarked)).toBe(loading('4 nodes (roles: other ×3, container ×1)'));
    expect(bareNote(HELD_NO)).toBe(loading('6 nodes (roles: container ×5, other ×1)'));
  });
});

/**
 * A rendered Compose lazy grid as uiautomator dumps it: an unlabelled container its source cut its content to
 * (`scrollable="true"`, clipsDescendants) holding tagged cells with no text — bare by the bare rule, yet a node that
 * scrolls (scroll-containers.ts#showsScroller), which `scroll_until` strokes rather than holds (ADR 0018's A164 decision 4).
 */
const GRID = screen(
  node({
    role: 'container',
    rect: { x: 0, y: 100, width: 1000, height: 1800 },
    clipsDescendants: true,
    children: Array.from({ length: 4 }, (_, i) => node({ identifier: `cell_${i}`, rect: { x: (i % 2) * 500, y: 100 + Math.floor(i / 2) * 600, width: 500, height: 600 } })),
  }),
);

describe('a bare tree that holds a node that scrolls, to a reader that strokes it (A184)', () => {
  it('the stroking reader\'s miss is `bare` marked `scroller`; a wait\'s, asked without `strokes`, stays the plain `bare`', () => {
    expect(missOf({ tree: GRID, target: 'id:x', strokes: true })).toEqual({ of: 'bare', reading: bareReadingOf(GRID), scroller: true });
    expect(missOf({ tree: GRID, target: 'id:x' })).toEqual({ of: 'bare', reading: bareReadingOf(GRID) });
    // A bare tree with nothing that scrolls is the plain `bare` to the stroking reader too: it was held to the deadline.
    expect(missOf({ tree: HELD_NO, target: 'id:ghost', strokes: true })).toEqual({ of: 'bare', reading: bareReadingOf(HELD_NO) });
  });

  it('its note says the swipes were not held for a render — never "had not rendered by the deadline" nor "a longer timeout"', () => {
    const note = missNote({ of: 'bare', reading: bareReadingOf(GRID), scroller: true });
    expect(note).toBe(
      "the last UI tree read was bare, 6 nodes (roles: other ×4, container ×2) holding nothing of the app's (only wrappers, unlabeled " +
        "decoration, or iOS's status bar and launch icon) but a node that scrolls, so the swipes were not held for a render, and the read " +
        'could not decide this — nothing in it tells a rendered list of textless cells (a Compose grid of tagged cells) from one still ' +
        'loading; compare with screenshot: if the list is still loading, scroll again once it shows; if the element shows, ask for it as ' +
        'ui_snapshot lists it',
    );
  });

  it('it claims no absence, as every bare miss: missSawScreen false, missUndecided true', () => {
    const miss: Miss = { of: 'bare', reading: bareReadingOf(GRID), scroller: true };
    expect(missSawScreen(miss)).toBe(false);
    expect(missUndecided(miss)).toBe(true);
  });
});

describe('the class rules: which misses saw the screen, which decided nothing', () => {
  const kinds: readonly [Miss, sawScreen: boolean, undecided: boolean][] = [
    [{ of: 'unread', error: GONE }, false, true],
    [{ of: 'zeroArea', clippedOut: [] }, true, false],
    [{ of: 'bare', reading: bareReadingOf(HELD_NO) }, false, true],
    [{ of: 'presented', layer: { kind: 'dialog' }, listed: 'window' }, false, false],
    [{ of: 'activeWindow' }, true, false],
    [{ of: 'noIdListed', id: 'x' }, true, false],
    [{ of: 'idUnlisted', id: 'x' }, true, false],
    [{ of: 'none' }, true, false],
  ];
  it.each(kinds)('%o: missSawScreen %s, missUndecided %s', (miss, sawScreen, undecided) => {
    expect(missSawScreen(miss)).toBe(sawScreen);
    expect(missUndecided(miss)).toBe(undecided);
  });
});

describe('missNote — idb\'s dialect', () => {

  it('idb\'s two notes: the read\'s fact (NO_ID_LISTED) in one phrase with no parenthesis inside, both ending on the one remedy (TREE_SOURCE_REMEDY)', () => {
    const noIdNote = missNote({ of: 'noIdListed', id: 'x' })!;
    expect(noIdNote).toContain(NO_ID_LISTED);
    for (const note of [noIdNote, missNote({ of: 'idUnlisted', id: 'x' })!]) expect(note).not.toMatch(/[()]/);
    expect(noIdNote.endsWith(TREE_SOURCE_REMEDY)).toBe(true);
    expect(missNote({ of: 'idUnlisted', id: 'x' })!.endsWith(TREE_SOURCE_REMEDY)).toBe(true);
    expect(missNote({ of: 'idUnlisted', id: 'x' })).not.toContain(NO_ID_LISTED);
  });

  it('withMissNote: the note after a one-line not-found, in a parenthesis; nothing added for none or no miss', () => {
    expect(withMissNote('not found', { of: 'activeWindow' })).toBe(`not found (${ACTIVE_WINDOW_HINT})`);
    expect(withMissNote('not found', { of: 'none' })).toBe('not found');
    expect(withMissNote('not found', undefined)).toBe('not found');
  });
});
