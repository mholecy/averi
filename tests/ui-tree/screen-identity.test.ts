import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Point, UiNode } from '../../src/adapters/types.js';
import {
  listedOnce,
  nodeIdentity,
  sameScreen,
  sameTreeWithinPixel,
  screenChangedUnder,
  screenIdentity,
  sheetDetent,
  showsProgress,
  treeFingerprint,
  type IdentifiedRead,
} from '../../src/ui-tree/screen-identity.js';
import { parseIdbDescribeAll } from '../../src/adapters/ios-tree-source.js';
import { parseDump, zeroAreaView } from '../helpers/android-dumps.js';

/** A touch-down far off every screen: on no node of any read, so nothing under it persists and no kept container holds it. */
const UNTOUCHED: Point = { x: -100_000, y: -100_000 };

/**
 * ANOTHER SCREEN BY IDENTITY — the first question screen-identity.ts#screenChangedUnder asks of two reads, none of
 * the one's own ids the other's — asked through screenChangedUnder itself, under a stroke that touched down on nothing
 * (UNTOUCHED): no touched node can excuse it and no kept container scopes it, so a change is told exactly when the
 * reads are another screen and some identifier the read before listed is listed no more. Every pair asked so lists
 * one gone; the one that does not (form-keyboard after back) stands on `sameScreen` and its shared own ids.
 */
const anotherScreenUnder = (before: IdentifiedRead, after: IdentifiedRead): boolean => screenChangedUnder(before, after, [UNTOUCHED]) !== undefined;

describe('treeFingerprint — the whole tree, as 8 hex digits (2026-10-09)', () => {
  const leaf = (label: string, y: number) => ({ role: 'text', label, identifier: null, value: null, rect: { x: 0, y, width: 10, height: 10 }, children: [] });
  const root = (...children: ReturnType<typeof leaf>[]) => ({ role: 'container', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 100, height: 100 }, children });
  it('the same for an unchanged tree read twice; different for a node moved, renamed, added or removed', () => {
    const f = treeFingerprint(root(leaf('a', 0), leaf('b', 10)));
    expect(f).toMatch(/^[0-9a-f]{8}$/);
    expect(treeFingerprint(root(leaf('a', 0), leaf('b', 10)))).toBe(f);
    for (const other of [root(leaf('a', 0), leaf('b', 11)), root(leaf('a', 0), leaf('c', 10)), root(leaf('a', 0)), root(leaf('a', 0), leaf('b', 10), leaf('c', 20))]) {
      expect(treeFingerprint(other)).not.toBe(f);
    }
  });
});

// The same node across reads, and the same tree within a pixel, asked directly (their callers are the motion modules,
// interact/motion-ledger.ts and motion-shown.ts).
describe('treeFingerprint — its value, pinned: FNV-1a over every character, 8 hex digits with leading zeros', () => {
  const leaf = (label: string) => ({ role: 'text', label, identifier: null, value: null, rect: { x: 0, y: 0, width: 10, height: 10 }, children: [] });
  it('a one-node tree hashes to the same 8 digits on every run and host; a hash under 0x10000000 keeps its leading zero', () => {
    expect(treeFingerprint(leaf('Home'))).toBe('36e2c122');
    expect(treeFingerprint(leaf('L7'))).toBe('09b5b3e0');
  });
});

describe('nodeIdentity, listedOnce and sameTreeWithinPixel — one node, one tree, across two reads', () => {
  const at = (role: string, label: string | null, identifier: string | null, rect: UiNode['rect'], value: string | null = null): UiNode => ({ role, label, identifier, value, rect, children: [] });
  const R = { x: 0, y: 100, width: 300, height: 40 };
  const tree = (...children: UiNode[]): UiNode => ({ role: 'container', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 400, height: 800 }, children });

  it('nodeIdentity: role, id and label make the node — not its rect, not its value', () => {
    const row = at('button', 'Pay', 'pay', R, 'a');
    expect(nodeIdentity(at('button', 'Pay', 'pay', { ...R, y: 500 }, 'b'))).toBe(nodeIdentity(row));
    for (const other of [at('text', 'Pay', 'pay', R), at('button', 'Send', 'pay', R), at('button', 'Pay', 'send', R), at('button', 'Pay', null, R)]) {
      expect(nodeIdentity(other)).not.toBe(nodeIdentity(row));
    }
  });

  it('listedOnce: each identity listed once, to its node; an identity listed twice is dropped', () => {
    const pay = at('button', 'Pay', null, R);
    const listed = listedOnce(tree(pay, at('text', 'Row', null, R), at('text', 'Row', null, { ...R, y: 200 })));
    expect([...listed.keys()]).toEqual([nodeIdentity(tree()), nodeIdentity(pay)]);
    expect(listed.get(nodeIdentity(pay))).toBe(pay);
  });

  it('sameTreeWithinPixel: true for a rect a pixel off each way, false two pixels off', () => {
    const before = tree(at('text', 'A', null, R), at('text', 'B', null, { ...R, y: 140 }));
    expect(sameTreeWithinPixel(before, tree(at('text', 'A', null, { x: 1, y: 99, width: 301, height: 39 }), at('text', 'B', null, { ...R, y: 141 })))).toBe(true);
    expect(sameTreeWithinPixel(before, tree(at('text', 'A', null, R), at('text', 'B', null, { ...R, y: 142 })))).toBe(false);
  });

  it('sameTreeWithinPixel: false for a node that says otherwise at the same rect — its label, id or value — or a node more or fewer', () => {
    const before = tree(at('text', 'A', null, R), at('text', 'B', 'b', { ...R, y: 140 }, 'v'));
    expect(sameTreeWithinPixel(before, tree(at('text', 'A', null, R), at('text', 'B', 'b', { ...R, y: 140 }, 'v')))).toBe(true);
    for (const after of [
      tree(at('text', 'A', null, R), at('text', 'C', 'b', { ...R, y: 140 }, 'v')),
      tree(at('text', 'A', null, R), at('text', 'B', 'c', { ...R, y: 140 }, 'v')),
      tree(at('text', 'A', null, R), at('text', 'B', 'b', { ...R, y: 140 }, 'w')),
      tree(at('text', 'A', null, R)),
      tree(at('text', 'A', null, R), at('text', 'B', 'b', { ...R, y: 140 }, 'v'), at('text', 'C', null, { ...R, y: 180 })),
    ]) {
      expect(sameTreeWithinPixel(before, after)).toBe(false);
    }
  });

  it('sameTreeWithinPixel: an absent label, id or value says what an empty one does', () => {
    expect(sameTreeWithinPixel(tree(at('text', null, null, R, null)), tree(at('text', '', '', R, '')))).toBe(true);
  });
});

describe('showsProgress — a progress node with area (2026-10-09)', () => {
  const n = (role: string, height: number, children: UiNode[] = []): UiNode => ({ role, label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 80, height }, children });
  it('true for a ProgressBar / Compose indicator anywhere in the tree; false for none, or one with no area', () => {
    expect(showsProgress(n('container', 100, [n('text', 10), n('container', 50, [n('progress', 80)])]))).toBe(true);
    expect(showsProgress(n('container', 100, [n('text', 10)]))).toBe(false);
    expect(showsProgress(n('container', 100, [n('progress', 0)]))).toBe(false);
  });
});

describe('showsProgress — a progress node of no width, or no height, is no spinner', () => {
  const progress = (width: number, height: number): UiNode => ({ role: 'progress', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width, height }, children: [] });
  it('false for 0×80 and 80×0; true for 80×80', () => {
    expect(showsProgress(progress(0, 80))).toBe(false);
    expect(showsProgress(progress(80, 0))).toBe(false);
    expect(showsProgress(progress(80, 80))).toBe(true);
  });
});

describe('sheetDetent — the detent a sheet\'s grabber reports', () => {
  const grabber = (value: string | null): UiNode => ({ role: 'button', label: 'Sheet Grabber', identifier: null, value, rect: { x: 152, y: 411, width: 98, height: 24 }, children: [] });
  const screen = (...children: UiNode[]): UiNode => ({ role: 'container', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 402, height: 874 }, children });

  it('reads the grabber\'s value, the top sheet\'s (the last in tree order) when sheets are stacked, with how many grabbers the tree holds', () => {
    expect(sheetDetent(screen(grabber('Half screen')))).toEqual({ detent: 'Half screen', grabbers: 1 });
    expect(sheetDetent(screen(grabber('Expanded'), screen(grabber('Half screen'))))).toEqual({ detent: 'Half screen', grabbers: 2 });
  });

  it('is undefined with no grabber, or when the top sheet\'s exposes no value — a lower sheet\'s value is not taken for it', () => {
    expect(sheetDetent(screen())).toBeUndefined();
    expect(sheetDetent(screen(grabber(null)))).toBeUndefined();
    expect(sheetDetent(screen(grabber('Expanded'), grabber(null)))).toBeUndefined();
  });
});

// THE SCREEN CHANGED UNDER THE STROKE, asked of two reads directly (ui-tree/screen-identity.ts#screenChangedUnder): the lab's
// large sheet as idb lists it (sheet-background.idb.json) and the plain host (open.idb.json), which share no id.
describe('screenChangedUnder — another screen by identity, and nothing the strokes touched down on still listed', () => {
  const TRUTH = new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url);
  const read = (cell: string): IdentifiedRead => {
    const tree = parseIdbDescribeAll(readFileSync(new URL(`${cell}.idb.json`, TRUTH), 'utf8'));
    return { tree, identity: screenIdentity(tree) };
  };
  const node = (role: string, label: string | null, identifier: string | null, rect: UiNode['rect'], children: UiNode[] = []): UiNode => ({ role, label, identifier, value: null, rect, children });
  const screen = { x: 0, y: 0, width: 402, height: 874 };
  const listRead = (from: number): IdentifiedRead => {
    const tree = node('application', 'App', null, screen, [
      node('scrollable', null, null, { x: 0, y: 100, width: 402, height: 700 }, Array.from({ length: 4 }, (_, i) => node('button', null, `row_${from + i}`, { x: 0, y: 100 + 64 * i, width: 402, height: 64 }))),
    ]);
    return { tree, identity: screenIdentity(tree) };
  };

  it("the sheet, then the host, a stroke from (201,175) on idb's screen-sized Application alone: changed, the sheet's id gone", () => {
    expect(screenChangedUnder(read('sheet-background'), read('open'), [{ x: 201, y: 175 }])).toEqual({ touchDowns: [{ x: 201, y: 175 }], gone: ['lab.sheet-background.S'] });
  });

  it("the medium-detent sheet, then the form beneath, a stroke from (201,300) above the sheet: changed — idb's Application is judged against its own 402x874 screen, a frame the stroke cannot have dragged, not against the pixel-scale PopoverDismissRegion at {-402,-874} (geometry.ts#screenOf)", () => {
    expect(screenChangedUnder(read('sheet-medium'), read('form-basic'), [{ x: 201, y: 300 }])).toEqual({ touchDowns: [{ x: 201, y: 300 }], gone: ['PopoverDismissRegion', 'lab.sheet-medium.S'] });
  });

  it('the same two reads with no stroke between them: no change told', () => {
    expect(screenChangedUnder(read('sheet-background'), read('open'), [])).toBeUndefined();
  });

  it('a list that keeps its scroll view at the very same rect while every row id changes: a scroll, not a change', () => {
    expect(screenChangedUnder(listRead(0), listRead(40), [{ x: 201, y: 600 }])).toBeUndefined();
  });
});

// ANOTHER SCREEN ON ANDROID (ui-tree/screen-identity.ts#anotherScreen): every uiautomator read lists the decor's
// android:id/content, stripped to `container:content`, on a frame the size of the screen — the lab's two forms as the
// API 33 emulator dumped them share that id and no other. That id is the platform's too, left out as such
// (UiNode.frameworkId), so form-keyboard → form-errors passes on that rule alone; the frame rule stays guarded by the
// synthetic "an id on a small node …" test below and the iOS sheet-medium pins.
describe('anotherScreen on uiautomator reads — the screen frame\'s id is every screen\'s, so it is left out', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const read = (dump: string): IdentifiedRead => {
    const tree = parseDump(readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8'));
    return { tree, identity: screenIdentity(tree) };
  };
  const keyboard = read('form-keyboard');
  const errors = read('form-errors');

  it('form-keyboard, then form-errors: another screen, though both list container:content', () => {
    expect(keyboard.identity.ids.has('container:content') && errors.identity.ids.has('container:content')).toBe(true);
    expect(anotherScreenUnder(keyboard, errors)).toBe(true);
  });

  it('form-keyboard, then the same form with the keyboard put away by back: not another screen, and still the same one', () => {
    const afterBack = read('form-keyboard.after-back');
    expect(anotherScreenUnder(keyboard, afterBack)).toBe(false);
    expect(sameScreen(keyboard.identity, afterBack.identity)).toBe(true);
    expect(keyboard.identity.ownIds.size).toBeGreaterThan(0);
    expect([...keyboard.identity.ownIds]).toEqual([...afterBack.identity.ownIds]);
  });

  it("a stroke from the title 'Transfer details' (540,143), then form-errors: changed, and the sentence quotes the form's ids, not content, which is still listed", () => {
    const change = screenChangedUnder(keyboard, errors, [{ x: 540, y: 143 }]);
    expect(change?.gone).toContain('lab.form-keyboard.reference');
    expect(change?.gone).not.toContain('content');
  });

  it("form-keyboard, then the Views full-screen dialog: another screen — by the dialog's lab id; its `content` (88.5% of the screen, no frame) is android:id/, no id of its own", () => {
    const dialog = read('dialog-views-fullscreen');
    expect(dialog.identity.ids.has('container:content')).toBe(true);
    expect(dialog.identity.ownIds.has('container:content')).toBe(false);
    expect([...dialog.identity.ownIds]).toEqual(['text:title', 'other:lab.dialog-views-fullscreen.S']);
    expect(anotherScreenUnder(keyboard, dialog)).toBe(true);
  });

  const node = (role: string, identifier: string | null, rect: UiNode['rect'], children: UiNode[] = []): UiNode => ({ role, label: null, identifier, value: null, rect, children });
  const screen = { x: 0, y: 0, width: 1080, height: 2220 };
  const small = { x: 0, y: 300, width: 1080, height: 200 };

  it('an id on a small node of the read before and on the screen frame of the read after is left out of the read after alone: another screen', () => {
    const before = node('container', 'root', screen, [node('container', 'X', small), node('container', 'A', small)]);
    const after = node('container', 'X', screen, [node('container', 'B', small)]);
    expect(anotherScreenUnder({ tree: before, identity: screenIdentity(before) }, { tree: after, identity: screenIdentity(after) })).toBe(true);
  });

  it('a screen-sized identified button or text is no frame: its id is its own', () => {
    const tree = node('container', null, screen, [node('button', 'B', screen), node('text', 'T', screen)]);
    expect([...screenIdentity(tree).ownIds]).toEqual(['button:B', 'text:T']);
  });

  it("a sheet S (other) that a stroke on it grows to the whole screen, showing Y: no change told — S is still listed, as the screen's frame now", () => {
    const sheet = { x: 0, y: 1200, width: 1080, height: 1020 };
    const before = node('container', null, screen, [node('other', 'S', sheet)]);
    const after = node('container', null, screen, [node('other', 'S', screen, [node('button', 'Y', { x: 40, y: 300, width: 1000, height: 120 })])]);
    const reads = [before, after].map((tree): IdentifiedRead => ({ tree, identity: screenIdentity(tree) }));
    expect(screenChangedUnder(reads[0], reads[1], [{ x: 540, y: 1250 }])).toBeUndefined();
  });

  it('an id kept under another role (button:X, then text:X): no change told — every id the read before listed is still listed', () => {
    const before = node('container', null, screen, [node('button', 'X', small)]);
    const after = node('container', null, screen, [node('text', 'X', small)]);
    const reads = [before, after].map((tree): IdentifiedRead => ({ tree, identity: screenIdentity(tree) }));
    expect(screenChangedUnder(reads[0], reads[1], [{ x: 540, y: 400 }])).toBeUndefined();
  });

  const identified = (tree: UiNode): IdentifiedRead => ({ tree, identity: screenIdentity(tree) });
  /** A node whose id is a framework's (`UiNode.frameworkId`: an `android:id/` resource-id). */
  const framework = (role: string, identifier: string, rect: UiNode['rect']): UiNode => ({ ...node(role, identifier, rect), frameworkId: true });

  it('a read after with no id of its own — a form opening a chooser, whose every id is the platform\'s: never another screen', () => {
    const form = node('container', null, screen, [node('button', 'A', small)]);
    const chooser = node('container', null, screen, [framework('container', 'resolver_list', small)]);
    expect(screenIdentity(chooser).ownIds.size).toBe(0);
    expect(anotherScreenUnder(identified(form), identified(chooser))).toBe(false);
  });

  it('…and a read before with none of its own, the chooser closed onto a form: never another screen either', () => {
    const chooser = node('container', null, screen, [framework('container', 'resolver_list', small)]);
    const form = node('container', null, screen, [node('button', 'A', small)]);
    expect(anotherScreenUnder(identified(chooser), identified(form))).toBe(false);
  });

  it('a touch-down on the root alone is never excused, though the root persists by role and label (a labelled text root, no frame)', () => {
    const root = (id: string): UiNode => ({ role: 'text', label: 'App', identifier: null, value: null, rect: screen, children: [node('button', id, small)] });
    expect(screenIdentity(root('A')).ownIds).toEqual(new Set(['button:A']));
    expect(screenChangedUnder(identified(root('A')), identified(root('B')), [{ x: 540, y: 1500 }])).toStrictEqual({ touchDowns: [{ x: 540, y: 1500 }], gone: ['A'] });
  });
  it('a node of no area at the touch-down is never what the stroke touched, though it persists by role and label: changed', () => {
    const at = { x: 540, y: 1500 };
    const read = (id: string, rect: UiNode['rect']): UiNode =>
      node('container', null, screen, [node('button', id, small), { role: 'text', label: 'Header', identifier: null, value: null, rect, children: [] }]);
    for (const flat of [{ ...at, width: 0, height: 0 }, { ...at, width: 100, height: 0 }, { ...at, width: 0, height: 100 }]) {
      expect(screenChangedUnder(identified(read('A', flat)), identified(read('B', flat)), [at])).toEqual({ touchDowns: [at], gone: ['A'] });
    }
    // The control: the same header with area under the touch-down persists, and excuses the stroke.
    const header = { x: 0, y: 1450, width: 1080, height: 100 };
    expect(screenChangedUnder(identified(read('A', header)), identified(read('B', header)), [at])).toBeUndefined();
    // One stroke of several that touched down on what persists excuses them all.
    expect(screenChangedUnder(identified(read('A', header)), identified(read('B', header)), [{ x: 540, y: 100 }, at])).toBeUndefined();
    expect(screenChangedUnder(identified(read('A', header)), identified(read('B', header)), [{ x: 540, y: 100 }])).toStrictEqual({ touchDowns: [{ x: 540, y: 100 }], gone: ['A'] });
  });
});

describe('sameScreen — every id of the one is the other\'s, and back', () => {
  const at = { x: 0, y: 0, width: 10, height: 10 };
  const ids = (...identifiers: string[]) =>
    screenIdentity({ role: 'container', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 400, height: 800 }, children: identifiers.map((identifier) => ({ role: 'text', label: null, identifier, value: null, rect: at, children: [] })) });

  it('the same ids: one screen; an id more on either side (an inline error label appearing): another', () => {
    expect(sameScreen(ids('a', 'b'), ids('b', 'a'))).toBe(true);
    expect(sameScreen(ids('a'), ids('a', 'error'))).toBe(false);
    expect(sameScreen(ids('a', 'error'), ids('a'))).toBe(false);
  });

  it('as many ids on each side, one of them another: another screen — every id is asked, not some (A193)', () => {
    expect(sameScreen(ids('a', 'b'), ids('a', 'c'))).toBe(false);
    expect(sameScreen(ids('a'), ids('b'))).toBe(false);
  });
});

// A136 (ADR 0018, the amendment "a framework id names no screen"; residual 22): the screen-change cells
// (Views.kt#swapScreen) as the emulator dumped them — page one, a ScrollView of identified rows, and the `-two` twin,
// the page a drag swaps in, identified as its cell's. The live `changed:` cases (scripts/truth/live-changed.ts) read
// the same pairs, and all three say the change. Each stroke starts where the live run's did, its recorded touch-down
// (docs/truth/live-records/android-changed-a136-1.json; the same in -2 and -3).
describe('screenChangedUnder on the screen-change cells — what their dumps give', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const read = (dump: string): IdentifiedRead => {
    const tree = parseDump(readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8'));
    return { tree, identity: screenIdentity(tree) };
  };
  const pair = (cell: string) => [read(cell), read(`${cell}-two`)] as const;

  it("views-swap, edge to edge, the live stroke from Row 9 (540,1833): changed — the decor's `content` is the whole screen, a frame, and no other id is shared", () => {
    const [one, two] = pair('views-swap');
    expect(anotherScreenUnder(one, two)).toBe(true);
    const change = screenChangedUnder(one, two, [{ x: 540, y: 1833 }]);
    expect(change?.gone).toEqual(expect.arrayContaining(['lab.views-swap.page1', 'lab.views-swap.list', 'lab.views-swap.row9']));
    expect(change?.gone).not.toContain('content');
  });

  it("views-actionbar-swap, under the framework ActionBar, the live stroke from Row 8 (540,1802): changed — the decor's `content` (below the bar), the bar's ids and the system-bar backgrounds are android:id/ ids, none the page's own", () => {
    const [one, two] = pair('views-actionbar-swap');
    expect(['container:action_bar', 'container:action_bar_container', 'container:content', 'other:navigationBarBackground', 'other:statusBarBackground'].every((id) => one.identity.ids.has(id) && two.identity.ids.has(id))).toBe(true);
    expect([...one.identity.ownIds].filter((id) => two.identity.ownIds.has(id))).toEqual([]);
    expect(anotherScreenUnder(one, two)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1802 }])?.gone).toEqual([
      'lab.views-actionbar-swap.page1',
      'lab.views-actionbar-swap.list',
      ...Array.from({ length: 10 }, (_, i) => `lab.views-actionbar-swap.row${i + 1}`),
    ]);
  });

  it("views-dialog-swap, a 320x560 dp dialog, the live stroke from Row 7 (540,1607): changed — uiautomator dumps the dialog's window alone, so its `content` fills the dump's screen and is a frame", () => {
    const [one, two] = pair('views-dialog-swap');
    expect(one.tree.rect).toEqual(one.tree.children[0]?.rect);
    expect(one.identity.ids.has('container:content') && !one.identity.ownIds.has('container:content')).toBe(true);
    expect(anotherScreenUnder(one, two)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1607 }])?.gone).toContain('lab.views-dialog-swap.row7');
  });

  // A139 (ADR 0018, the amendment "AppCompat's decor id names no screen"): AppCompat's sub-decor dumps in the app's
  // package, `dev.averi.lab:id/…`; the live strokes from the recorded touch-downs (android-changed-a139-1.json).
  it("views-appcompat-swap, under AppCompat's ActionBar, the live stroke from Row 8 (540,1802): changed — the sub-decor's ids, in the app's package, are none the page's own", () => {
    const [one, two] = pair('views-appcompat-swap');
    const subDecor = ['container:decor_content_parent', 'container:action_bar_container', 'container:action_bar'];
    for (const read of [one, two]) {
      expect(subDecor.filter((id) => read.identity.ids.has(id))).toEqual(subDecor);
      expect(subDecor.filter((id) => read.identity.ownIds.has(id))).toEqual([]);
    }
    expect([...two.identity.ownIds].sort()).toEqual(['text:lab.views-appcompat-swap.goal', 'text:lab.views-appcompat-swap.page2']);
    expect(anotherScreenUnder(one, two)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1802 }])?.gone).toEqual([
      'lab.views-appcompat-swap.page1',
      'lab.views-appcompat-swap.list',
      ...Array.from({ length: 10 }, (_, i) => `lab.views-appcompat-swap.row${i + 1}`),
    ]);
  });

  // A141 (ADR 0018, the amendment "a page swapped inside a kept container"): the app's own chrome kept across the swap —
  // its toolbar, the container the page is swapped in (the touch-down's), the bottom navigation and its items' ids —
  // keeps the two reads one screen by the whole screen's ids, and the comparison scoped to the container tells the page
  // replaced. The live strokes from the recorded touch-downs (android-changed-a141-1.json).
  it('views-chrome-swap, a page swapped inside kept chrome, the live stroke from (540,1635): one screen by its ids, changed inside fragment_container — the page\'s ids alone gone', () => {
    const [one, two] = pair('views-chrome-swap');
    expect(['container:toolbar', 'container:fragment_container', 'container:bottom_navigation'].every((id) => one.identity.ownIds.has(id) && two.identity.ownIds.has(id))).toBe(true);
    expect(anotherScreenUnder(one, two)).toBe(false);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1635 }])).toEqual({
      touchDowns: [{ x: 540, y: 1635 }],
      gone: ['lab.views-chrome-swap.page1', 'lab.views-chrome-swap.list', ...Array.from({ length: 9 }, (_, i) => `lab.views-chrome-swap.row${i + 1}`)],
      inside: 'fragment_container',
    });
  });

  // Its counters (ViewsChromeSwap.kt#ChromeScrollCell): a jump that carries every row the list showed out of the tree,
  // inside the same kept container — a scroll, each read the next's own ids under the container disjoint.
  it('views-chrome-fling, the live stroke from (540,1635): no change — the list it touched down on keeps its rect', () => {
    const [one, two] = pair('views-chrome-fling');
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1635 }])).toBeUndefined();
  });

  it('views-chrome-collapse, the live stroke from (540,1701): no change — the list grew as its header collapsed, and the read after still holds a scroll view under the touch-down inside the container', () => {
    const [one, two] = pair('views-chrome-collapse');
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1701 }])).toBeUndefined();
  });

  // The residual beside residual 22 (ADR 0018, its bullet "Told where it should not be"; backlog A145): the same
  // collapsing list edge to edge, in no kept container (ViewsChromeSwap.kt#ChromeScrollCell's EDGE_COLLAPSE), is asked
  // by the whole screen's ids alone, and its scroll view, grown on its top alone, does not persist under the
  // touch-down: a loud changed stop, as live (android-changed-a145-1…3.json, KNOWN). The live stroke from (540,1899).
  it('residual: views-edge-collapse, the live stroke from (540,1899): changed by the whole screen\'s ids — every row it listed gone, the list grown on its top alone', () => {
    const [one, two] = pair('views-edge-collapse');
    expect(anotherScreenUnder(one, two)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1899 }])).toEqual({
      touchDowns: [{ x: 540, y: 1899 }],
      gone: Array.from({ length: 10 }, (_, i) => `lab.views-edge-collapse.row${i + 1}`),
    });
  });

  // Its counter (Views.kt#SwapCell's LIST): views-swap's page one swapped, edge to edge, for another list under the
  // touch-down whose rect differs from page one's on the top and both sides — a screen replaced, a scroll view under the
  // touch-down in both reads. The live stroke from (540,1833) (android-changed-a145-1…3.json).
  it("views-list-swap, the live stroke from (540,1833): changed — page one's ids all gone, though a scroll view lies under the touch-down in both reads", () => {
    const [one, two] = pair('views-list-swap');
    expect(anotherScreenUnder(one, two)).toBe(true);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1833 }])).toEqual({
      touchDowns: [{ x: 540, y: 1833 }],
      gone: ['lab.views-list-swap.page1', 'lab.views-list-swap.list', ...Array.from({ length: 11 }, (_, i) => `lab.views-list-swap.row${i + 1}`)],
    });
  });

  // A143 (residual 22): a real AppCompatActivity (ViewsAppCompat.kt#AppCompatCellActivity, NoActionBar, its own Toolbar
  // dev.averi.lab:id/toolbar the support ActionBar) shows views-swap's pages under that Toolbar, which both pages keep:
  // the two reads share it, so they are one screen, and no kept container holds the list (the page's holder has no
  // id), so nothing is told — the toolbar-tied swap residual 22 states. No live case; a stroke on the list at
  // (540,1802). views-appcompat-actionmode's pages each run an action mode, whose close button and title, inflated by
  // AppCompat's ActionBarContextView in the app's package, are listed by both pages too.
  it('views-appcompat-toolbar, a stroke on the list at (540,1802): one screen by the toolbar alone, so not told', () => {
    const [one, two] = pair('views-appcompat-toolbar');
    expect([...one.identity.ownIds].filter((id) => two.identity.ownIds.has(id))).toEqual(['container:toolbar']);
    expect(anotherScreenUnder(one, two)).toBe(false);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1802 }])).toBeUndefined();
  });

  it("views-appcompat-actionmode, a stroke on the list at (540,1802): one screen by the action mode's close button and title and the toolbar, so not told", () => {
    const [one, two] = pair('views-appcompat-actionmode');
    expect([...one.identity.ownIds].filter((id) => two.identity.ownIds.has(id))).toEqual(['image:action_mode_close_button', 'text:action_bar_title', 'container:toolbar']);
    expect(anotherScreenUnder(one, two)).toBe(false);
    expect(screenChangedUnder(one, two, [{ x: 540, y: 1802 }])).toBeUndefined();
  });

  // THE COST, stated (the same amendment): a read whose only ids are the platform's and AppCompat's sub-decor's — an
  // AppCompat screen whose views carry no id of the app's — has no id of its own, so it says nothing either way.
  it("a read whose only ids are the decor's and AppCompat's sub-decor's: no id of its own, so never another screen", () => {
    const decorTree = parseDump(`<hierarchy rotation="0">
<node class="android.widget.FrameLayout" bounds="[0,0][1080,2220]">
  <node class="android.widget.LinearLayout" resource-id="com.bank.app:id/action_bar_root" bounds="[0,66][1080,2094]">
    <node class="android.widget.FrameLayout" resource-id="com.bank.app:id/action_bar_container" bounds="[0,66][1080,220]">
      <node class="android.view.ViewGroup" resource-id="com.bank.app:id/action_bar" bounds="[0,66][1080,220]" />
    </node>
    <node class="android.widget.FrameLayout" resource-id="android:id/content" bounds="[0,220][1080,2094]">
      <node class="android.widget.TextView" text="Balance" bounds="[40,300][1040,400]" />
    </node>
  </node>
</node>
</hierarchy>`);
    const decorOnly = screenIdentity(decorTree);
    expect(decorOnly.ids.size).toBe(4);
    expect([...decorOnly.ownIds]).toEqual([]);
    expect(anotherScreenUnder({ tree: decorTree, identity: decorOnly }, read('views-appcompat-swap-two'))).toBe(false);
  });

  // Not the ActionBar alone: a window under three-button navigation, or one not edge to edge, lists the system-bar
  // background behind its bar — an android:id/ id, so not its own (residual 22: read from these dumps, not run live).
  it("bands-three-button, edge to edge under three-button navigation: its own ids are its five lab rows, the navigation bar's background left out", () => {
    const bands = read('bands-three-button');
    expect(bands.identity.ids.has('other:navigationBarBackground')).toBe(true);
    expect([...bands.identity.ownIds].sort()).toEqual(['N', 'O', 'Q', 'S', 'W'].map((row) => `other:lab.bands-three-button.${row}`));
  });

  it('bands-three-button, then bottom-sheet-dialog (not edge to edge): another screen — the navigation bar background both list is no id of either', () => {
    expect(anotherScreenUnder(read('bands-three-button'), read('bottom-sheet-dialog'))).toBe(true);
  });

  // THE COST, stated (ADR 0018, the amendment "a framework id names no screen"): a read whose every id is the
  // platform's — the system's app chooser, a platform AlertDialog — has no id of its own, so it says nothing either way.
  it.each(['uiautomator-lab-resolver', 'uiautomator-lab-resolver-selected', 'uiautomator-lab-resolver-with-default-pair', 'uiautomator-lab-resolver-with-default-shared'])(
    '%s, the system chooser: every id android:id/, so no id of its own',
    (dump) => {
      const identity = screenIdentity(parseDump(readFileSync(new URL(`../fixtures/${dump}.xml`, import.meta.url), 'utf8')));
      expect(identity.ids.size).toBeGreaterThan(0);
      expect([...identity.ownIds]).toEqual([]);
    },
  );
});

// THE SCOPED COMPARISON's edges (ui-tree/screen-identity.ts#keptScope; ADR 0018, the amendment "a page swapped inside a kept
// container"): views-chrome-swap's pair, each read edited at one point, the live touch-down (540,1635) inside
// fragment_container unless said otherwise. An edit that takes the scope away, or keeps an id of the page, leaves the
// reads one screen by their ids, and no change is told; a container at half the screen exactly, and a tie shallower
// than the container, keep the scope.
describe('screenChangedUnder inside a kept container — only where one container, the same in both reads, holds the strokes', () => {
  const TRUTH = new URL('../fixtures/truth/android-averi_lab-api33/', import.meta.url);
  const xml = (dump: string): string => readFileSync(new URL(`${dump}.xml`, TRUTH), 'utf8');
  const read = (tree: UiNode): IdentifiedRead => ({ tree, identity: screenIdentity(tree) });
  const CONTAINER = /(resource-id="dev\.averi\.lab:id\/fragment_container"[^>]*bounds=")\[0,264\]\[1080,1934\]/;
  /** The dump with fragment_container laid at `bounds`. */
  const container = (dump: string, bounds: string): string => xml(dump).replace(CONTAINER, `$1${bounds}`);
  const AT = [{ x: 540, y: 1635 }];
  const changed = (before: string, after: string, touchDowns = AT) => screenChangedUnder(read(parseDump(before)), read(parseDump(after)), touchDowns);
  const ONE = xml('views-chrome-swap');
  const TWO = xml('views-chrome-swap-two');

  it('the pair as dumped: changed inside fragment_container (the control for every edit below)', () => {
    expect(changed(ONE, TWO)?.inside).toBe('fragment_container');
  });

  it('the container at half the screen exactly (1080x1110 of 1080x2220): changed; a pixel row less: no scope, no change', () => {
    const half = '[0,824][1080,1934]';
    expect(changed(container('views-chrome-swap', half), container('views-chrome-swap-two', half))?.inside).toBe('fragment_container');
    const short = '[0,825][1080,1934]';
    expect(changed(container('views-chrome-swap', short), container('views-chrome-swap-two', short))).toBeUndefined();
  });

  it('the container at another rect in the read after: no change', () => {
    expect(changed(ONE, container('views-chrome-swap-two', '[0,300][1080,1934]'))).toBeUndefined();
  });

  it("the container's id listed twice in the read after (a second, empty holder of that id, a container as the first is): no change", () => {
    const holder = zeroAreaView('dev.averi.lab:id/fragment_container', 0, 0).replace(/ \/>$/, `>${zeroAreaView('lab.views-chrome-swap.empty', 0, 0)}</node>`);
    const twice = TWO.replace('</node></hierarchy>', `${holder}</node></hierarchy>`);
    expect(twice).not.toBe(TWO);
    expect(changed(ONE, twice)).toBeUndefined();
  });

  it("the container's id listed twice in the read before (the same second holder): no change", () => {
    const holder = zeroAreaView('dev.averi.lab:id/fragment_container', 0, 0).replace(/ \/>$/, `>${zeroAreaView('lab.views-chrome-swap.empty', 0, 0)}</node>`);
    const twice = ONE.replace('</node></hierarchy>', `${holder}</node></hierarchy>`);
    expect(twice).not.toBe(ONE);
    expect(changed(twice, TWO)).toBeUndefined();
  });

  /** A container with id `id` at the rect fragment_container has, no children. */
  const twin = (id: string): string => zeroAreaView(`dev.averi.lab:id/${id}`, 0, 0).replace('bounds="[0,0][0,0]"', 'bounds="[0,264][1080,1934]"');
  /** The dump with `nodes` put just before the node whose resource-id is `id`, as its elder siblings. */
  const elderOf = (dump: string, id: string, nodes: string): string => {
    const edited = dump.replace(new RegExp(`<node [^>]*resource-id="${id.replace(/[.:/]/g, '\\$&')}"`), (node) => `${nodes}${node}`);
    expect(edited).not.toBe(dump);
    return edited;
  };

  it("a sibling of the container's, at its rect and kept as it is (the bottom navigation's elder): two at the deepest depth tie, no change", () => {
    const tied = (dump: string): string => elderOf(dump, 'dev.averi.lab:id/bottom_navigation', twin('twin'));
    expect(changed(tied(ONE), tied(TWO))).toBeUndefined();
  });

  it("…the same sibling listed before the container (its elder): still a tie, no change — whichever comes first", () => {
    const tied = (dump: string): string => elderOf(dump, 'dev.averi.lab:id/fragment_container', twin('twin'));
    expect(changed(tied(ONE), tied(TWO))).toBeUndefined();
  });

  it('two such containers tied at a shallower depth (the decor content\'s elder siblings): the deeper container still wins, changed inside fragment_container', () => {
    const shallow = (dump: string): string => elderOf(dump, 'android:id/content', twin('twin_a') + twin('twin_b'));
    expect(changed(shallow(ONE), shallow(TWO))?.inside).toBe('fragment_container');
  });

  it('touch-downs in two containers — the page, and the toolbar (540,187): no one container holds them, no change', () => {
    expect(changed(ONE, TWO, [...AT, { x: 540, y: 187 }])).toBeUndefined();
  });

  it("an id of the page kept inside the container (the read after's page frame given page one's id): no change", () => {
    expect(changed(ONE, TWO.replace('lab.views-chrome-swap.page2', 'lab.views-chrome-swap.page1'))).toBeUndefined();
  });

  /** The tree as WDA's parser marks it: no uiautomator mark, WDA's own. */
  const asWdaTree = (tree: UiNode): UiNode => {
    const { activeWindowOnly: _w, paddedTouchTargets: _p, boundsCutAtScreen: _b, ...rest } = tree;
    return { ...rest, unclippedFrames: true };
  };

  it("one read uiautomator's and the other another source's, either way: no change — both reads must be uiautomator's", () => {
    expect(screenChangedUnder(read(parseDump(ONE)), read(asWdaTree(parseDump(TWO))), AT)).toBeUndefined();
    expect(screenChangedUnder(read(asWdaTree(parseDump(ONE))), read(parseDump(TWO)), AT)).toBeUndefined();
  });

  /** fragment_container's own node in `dump`, its attributes edited by `edit`. */
  const editContainer = (dump: string, edit: (node: string) => string): string => {
    const edited = dump.replace(/<node [^>]*resource-id="dev\.averi\.lab:id\/fragment_container"[^>]*>/, edit);
    expect(edited).not.toBe(dump);
    return edited;
  };

  it('the container\'s id a framework\'s (`android:id/`): no kept container, no change', () => {
    const asFramework = (dump: string) => editContainer(dump, (n) => n.replace('dev.averi.lab:id/fragment_container', 'android:id/fragment_container'));
    expect(changed(asFramework(ONE), asFramework(TWO))).toBeUndefined();
  });

  it('the container no structural node (a Button): no kept container, no change', () => {
    const asButton = (dump: string) => editContainer(dump, (n) => n.replace('class="android.widget.FrameLayout"', 'class="android.widget.Button"'));
    expect(changed(asButton(ONE), asButton(TWO))).toBeUndefined();
  });

  it('the container one that scrolls in the read before (and no more after): a list, no kept container, no change', () => {
    expect(changed(editContainer(ONE, (n) => n.replace('scrollable="false"', 'scrollable="true"')), TWO)).toBeUndefined();
  });

  it('an ancestor of the container identified too (the chrome around it): the deeper container still holds the scope', () => {
    const chrome = (dump: string): string => {
      const edited = dump.replace(/(<node [^>]*?)resource-id=""([^>]*bounds="\[0,0\]\[1080,2220\]"[^>]*>\s*<node [^>]*resource-id="dev\.averi\.lab:id\/toolbar")/, '$1resource-id="dev.averi.lab:id/chrome"$2');
      expect(edited).not.toBe(dump);
      return edited;
    };
    expect(changed(chrome(ONE), chrome(TWO))?.inside).toBe('fragment_container');
  });

  it('one of two touch-downs on a scroll view of the page after: excused, no change', () => {
    const listed = TWO.replace(/(<node [^>]*resource-id="lab\.views-chrome-swap\.goal"[^>]*)class="android\.widget\.TextView"([^>]*)scrollable="false"([^>]*)bounds="\[127,770\]\[952,946\]"/, '$1class="android.widget.ScrollView"$2scrollable="true"$3bounds="[0,1500][1080,1934]"');
    expect(listed).not.toBe(TWO);
    expect(changed(ONE, listed, [{ x: 540, y: 350 }])?.inside).toBe('fragment_container');
    expect(changed(ONE, listed, [{ x: 540, y: 350 }, ...AT])).toBeUndefined();
  });

  it("the container's id the word `null`, unidentified FrameLayouts beside it: an id, never one of theirs — the scope holds", () => {
    const asNull = (dump: string) => editContainer(dump, (n) => n.replace('dev.averi.lab:id/fragment_container', 'null'));
    expect(asNull(ONE)).toMatch(/resource-id=""[^>]*class="android\.widget\.FrameLayout"|class="android\.widget\.FrameLayout"[^>]*resource-id=""/);
    expect(changed(asNull(ONE), asNull(TWO))?.inside).toBe('null');
  });

  it('the container gone from the read after (its id another): no kept container, no change', () => {
    expect(changed(ONE, editContainer(TWO, (n) => n.replace('fragment_container', 'fragment_holder')))).toBeUndefined();
  });

  it("the same two trees as another source gives them (WDA's root mark, no uiautomator mark): no change — the scope is uiautomator's alone", () => {
    const asWda = (tree: UiNode): UiNode => {
      const { activeWindowOnly: _w, paddedTouchTargets: _p, boundsCutAtScreen: _b, ...rest } = tree;
      return { ...rest, unclippedFrames: true };
    };
    expect(screenChangedUnder(read(asWda(parseDump(ONE))), read(asWda(parseDump(TWO))), AT)).toBeUndefined();
  });
});

// THE COST ON iOS, accepted (ADR 0018, "a screen frame's id names no screen"): UIKit's PopoverDismissRegion over the
// whole screen is a frame, so a stroke that replaces every identified row of the medium sheet as idb lists it
// (sheet-medium.idb.json, its S replaced by five rows) stops `changed` — loud, where it read a scroll before.
describe('screenChangedUnder on idb under the medium sheet — the dismiss region is a frame, so recycled rows read changed', () => {
  const TRUTH = new URL('../fixtures/truth/ios-iphone17-ios27/', import.meta.url);
  const sheet = parseIdbDescribeAll(readFileSync(new URL('sheet-medium.idb.json', TRUTH), 'utf8'));
  const rows = (from: number): UiNode[] =>
    Array.from({ length: 5 }, (_, i) => ({ role: 'button', label: null, identifier: `row_${from + i}`, value: null, rect: { x: 0, y: 500 + 52 * i, width: 402, height: 52 }, children: [] }));
  const read = (from: number): IdentifiedRead => {
    const tree: UiNode = { ...sheet, children: [...sheet.children.filter((n) => n.identifier !== 'lab.sheet-medium.S'), ...rows(from)] };
    return { tree, identity: screenIdentity(tree) };
  };

  it('rows 0–4, then rows 5–9, a stroke from a row: another screen, changed, the five rows gone and the region not', () => {
    const before = read(0);
    const after = read(5);
    expect(before.identity.ids.has('other:PopoverDismissRegion') && after.identity.ids.has('other:PopoverDismissRegion')).toBe(true);
    expect(anotherScreenUnder(before, after)).toBe(true);
    expect(screenChangedUnder(before, after, [{ x: 201, y: 600 }])).toEqual({ touchDowns: [{ x: 201, y: 600 }], gone: ['row_0', 'row_1', 'row_2', 'row_3', 'row_4'] });
  });
});
