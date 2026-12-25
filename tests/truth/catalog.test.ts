import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { buildCatalog, captureRefusal, CATALOG_FILE, formatJson, generatedCatalog, loadCatalog, readFamilies, selectCells, type FamilyFile } from '../../scripts/truth/catalog.js';
import { FAMILIES } from '../../scripts/truth/schema.js';

// The catalog both lab apps bundle (fixtures/apps/cells.json) is generated from one file per family
// (fixtures/apps/cells/<family>.json): committed up to date, every family filed once, every cell in one family.

describe('the cell catalog', () => {
  it('the committed cells.json is what the family files generate (run scripts/truth/catalog.ts)', async () => {
    expect(await readFile(CATALOG_FILE, 'utf8')).toBe(await generatedCatalog());
  });

  it('has one file per family, named for it', async () => {
    expect((await readFamilies()).map((f) => f.family).sort()).toEqual([...FAMILIES].sort());
  });

  it('stamps each cell with its family, families in their order; the phase-1/1b cells where phase 3 put them', async () => {
    const c = await loadCatalog();
    expect(c.cells.map((x) => `${x.family}/${x.id}`)).toEqual([
      'base/open',
      'base/card-tall',
      'base/open-disabled',
      'base/bare-rows',
      'base/bare-rows-uikit',
      'base/secure-fields',
      'base/insets',
      'base/insets-landscape',
      'base/nested-controls',
      'base/top-control',
      'base/top-control-landscape',
      'presented/sheet-medium',
      'presented/alert-dim',
      'presented/sheet-medium-edges',
      'presented/sheet-background',
      'presented/sheet-long-list',
      'presented/sheet-long-list-short',
      'presented/dim-cover',
      'presented/blur-menu',
      'presented/blur-menu-grouped',
      'presented/blur-menu-stacked',
      'presented/blur-menu-unhidden',
      'presented/chooser-over-list',
      'presented/dialog-fullscreen',
      'presented/bottom-sheet-dialog',
      'presented/dialog-views-fullscreen',
      'presented/dialog-carousel-cut',
      'presented/dialog-carousel-lazy',
      'forms/form-basic',
      'forms/form-errors',
      'forms/form-keyboard',
      'forms/form-keyboard-floating',
      'forms/form-prefilled',
      'forms/form-picker',
      'forms/form-shared-id',
      'forms/form-format',
      'forms/form-grouped',
      'forms/form-focus-prefix',
      'edges/scroll-bounded',
      'edges/scroll-bounded-footer',
      'edges/scroll-sticky',
      'edges/scroll-bounded-flush',
      'edges/scroll-sticky-cut',
      'edges/scroll-sticky-rest',
      'edges/scroll-sticky-view',
      'edges/scroll-top-edge',
      'edges/scroll-top-edge-end',
      'edges/carousel-in-list',
      'edges/scroll-collapsing',
      'edges/carousel-in-list-cut',
      'edges/carousel-lazy',
      'edges/carousel-recycler',
      'edges/carousel-lazy-free',
      'edges/carousel-recycler-free',
      'bars/bands',
      'bars/bands-three-button',
      'bars/pinned-bar',
      'bars/tabbar-floating',
      'bars/tabbar-dense',
      'bars/tabbar-hidden-push',
      'bars/fab',
      'false-covers/own-parts',
      'false-covers/toolbar-dismiss',
      'false-covers/toolbar-dismiss-bar',
      'false-covers/toolbar-dismiss-short',
      'false-covers/tap-catcher-beneath',
      'false-covers/tap-catcher-stacked',
      'false-covers/tap-catcher-beneath-flat',
      'text/text-sample',
      'text/text-under-bar',
      'text/text-nav-cut',
      'react-native/rn-field',
      'react-native/rn-banner',
      'react-native/rn-format',
      'react-native/rn-format-eager',
      'react-native/rn-banner-role',
      'react-native/rn-spinner',
      'react-native/rn-disabled',
      'react-native/rn-wrapper',
      'react-native/rn-row',
      'react-native/rn-rtl',
      'react-native/rn-bare-rows',
      'react-native/rn-secure',
      'held/held-no',
      'held/held-no-spinner',
      'held/held-spinners',
      'views/views-banner',
      'views/views-drawn-over',
      'views/views-swap',
      'views/views-actionbar-swap',
      'views/views-dialog-swap',
      'views/views-swap-two',
      'views/views-actionbar-swap-two',
      'views/views-dialog-swap-two',
      'views/views-autocomplete',
      'views/views-appcompat-swap',
      'views/views-chrome-swap',
      'views/views-appcompat-swap-two',
      'views/views-chrome-swap-two',
      'views/views-chrome-fling',
      'views/views-chrome-collapse',
      'views/views-chrome-fling-two',
      'views/views-chrome-collapse-two',
      'views/views-edge-collapse',
      'views/views-list-swap',
      'views/views-edge-collapse-two',
      'views/views-list-swap-two',
      'views/views-appcompat-toolbar',
      'views/views-appcompat-actionmode',
      'views/views-appcompat-toolbar-two',
      'views/views-appcompat-actionmode-two',
      'views/views-password-reveal',
      'views/views-secure',
      'views/views-nested',
      'keypad/keypad-static',
      'keypad/keypad-shuffle',
      'keypad/keypad-shuffle-late',
      'keypad/keypad-slide',
    ]);
  });

  it('the held cells carry their phases\' lengths (Held.swift, Held.kt read them): 6 s bare; the spinner\'s 4 s on held-no-spinner alone; held-spinners none (static, iOS only)', async () => {
    const c = await loadCatalog();
    expect(c.cells.filter((x) => x.family === 'held').map((x) => [x.id, x.held])).toEqual([
      ['held-no', { bareMs: 6000 }],
      ['held-no-spinner', { bareMs: 6000, spinnerMs: 4000 }],
      ['held-spinners', undefined],
    ]);
    expect(c.cells.find((x) => x.id === 'held-spinners')).toMatchObject({ layer: 'none', targets: [], platforms: ['ios'] });
  });

  it('the keypad cells (A105a): Android only, no targets and no form, each its keypad\'s motion after a press (Keypad.kt reads it)', async () => {
    const c = await loadCatalog();
    const keypads = c.cells.filter((x) => x.family === 'keypad');
    expect(keypads.map((x) => [x.id, x.keypad])).toEqual([
      ['keypad-static', { motion: 'none' }],
      ['keypad-shuffle', { motion: 'shuffle', afterMs: 0 }],
      ['keypad-shuffle-late', { motion: 'shuffle', afterMs: 1500 }],
      ['keypad-slide', { motion: 'slide', afterMs: 0, slideMs: 600 }],
    ]);
    for (const x of keypads) expect(x).toMatchObject({ layer: 'none', targets: [], platforms: ['android'] });
  });

  const file = (family: FamilyFile['family'], ...ids: string[]): FamilyFile => ({ family, note: '', cells: ids.map((id) => ({ id, layer: 'none', targets: [] })) });
  const all = (over: FamilyFile[] = []) => FAMILIES.map((f) => over.find((o) => o.family === f) ?? file(f));

  it('refuses a cell in two families, a family named in a cell, a missing or unknown family', () => {
    expect(() => buildCatalog(all([file('base', 'x'), file('edges', 'x')]))).toThrow('cell x is in base.json and edges.json');
    expect(() => buildCatalog(all([{ family: 'bars', note: '', cells: [{ id: 'y', family: 'bars', layer: 'none', targets: [] }] }]))).toThrow('names a family');
    expect(() => buildCatalog(all().filter((f) => f.family !== 'bars'))).toThrow('no file for family bars');
    expect(() => buildCatalog([...all(), { family: 'nope' as never, note: '', cells: [] }])).toThrow('no family nope');
    const both = { tag: 'I', color: '#000000', slot: 0, declared: 'open' as const, text: 'Close', label: 'Close' };
    expect(() => buildCatalog(all([{ family: 'false-covers', note: '', cells: [{ id: 'z', layer: 'none', targets: [both] }] }]))).toThrow("cell z's I names both a text and a label");
    // An absent target's direction (CatalogTarget.toward) goes with mayBeAbsent, both ways: golden asks scroll_until it.
    const card = { tag: 'C', color: '#000000', slot: 0, declared: 'open' as const, scrollView: 'carousel' };
    expect(() => buildCatalog(all([{ family: 'false-covers', note: '', cells: [{ id: 'z', layer: 'none', targets: [{ ...card, mayBeAbsent: true }] }] }]))).toThrow("cell z's C may be absent but names no `toward`");
    expect(() => buildCatalog(all([{ family: 'false-covers', note: '', cells: [{ id: 'z', layer: 'none', targets: [{ ...card, toward: 'right' }] }] }]))).toThrow("cell z's C names `toward` but may not be absent");
  });

  it('lays out an array-free object and a plain array on one line, the rest one member per line', () => {
    expect(formatJson({ a: [{ t: 'A', e: { x: 1 } }, 2], b: ['p', 'q'], c: [] })).toBe(
      '{\n  "a": [\n    { "t": "A", "e": { "x": 1 } },\n    2\n  ],\n  "b": ["p", "q"],\n  "c": []\n}',
    );
  });

  it('selects by family, by cell, by both; a name that matches nothing is an error', async () => {
    const c = await loadCatalog();
    expect(selectCells(c, {}).length).toBe(c.cells.length);
    expect(selectCells(c, { families: ['presented'] }).map((x) => x.id)).toEqual(['sheet-medium', 'alert-dim', 'sheet-medium-edges', 'sheet-background', 'sheet-long-list', 'sheet-long-list-short', 'dim-cover', 'blur-menu', 'blur-menu-grouped', 'blur-menu-stacked', 'blur-menu-unhidden', 'chooser-over-list', 'dialog-fullscreen', 'bottom-sheet-dialog', 'dialog-views-fullscreen', 'dialog-carousel-cut', 'dialog-carousel-lazy']);
    expect(selectCells(c, { cells: ['open', 'form-picker'] }).map((x) => x.id)).toEqual(['open', 'form-picker']);
    expect(selectCells(c, { families: ['presented', 'base'], cells: ['open', 'form-picker', 'alert-dim'] }).map((x) => x.id)).toEqual(['open', 'alert-dim']);
    expect(() => selectCells(c, { families: ['edgez'] })).toThrow('no family edgez');
    expect(() => selectCells(c, { cells: ['nope'] })).toThrow('no cell nope');
    // A family with no cell yet (here: edges with its cells left out).
    expect(() => selectCells({ ...c, cells: c.cells.filter((x) => x.family !== 'edges') }, { families: ['edges'] })).toThrow('no cell selected: families edges, cells any');
  });
});

describe('D77: the native Views twin of rn-banner and rn-banner\'s role sub-case, Android only', () => {
  const of = async (id: string) => (await loadCatalog()).cells.find((c) => c.id === id)!;

  it('views-banner: T, U and C covered, as rn-banner; views-drawn-over: A and A2 open, B and B2 covered by them', async () => {
    const banner = await of('views-banner');
    expect(banner).toMatchObject({ family: 'views', layer: 'none', platforms: ['android'] });
    expect(banner.targets.map((t) => [t.tag, t.slot, t.declared])).toEqual([['T', 0, 'covered'], ['U', 1, 'covered'], ['C', 2, 'covered']]);
    const drawnOver = await of('views-drawn-over');
    expect(drawnOver).toMatchObject({ family: 'views', layer: 'none', platforms: ['android'] });
    expect(drawnOver.targets.map((t) => [t.tag, t.slot, t.declared])).toEqual([['A', 0, 'open'], ['B', 0, 'covered'], ['A2', 1, 'open'], ['B2', 1, 'covered']]);
  });

  it('A136, A139, A141, A143, A145: the screen-change and scroll cells and their `-two` twins, Android only, no targets (no golden row)', async () => {
    for (const id of ['views-swap', 'views-actionbar-swap', 'views-dialog-swap', 'views-appcompat-swap', 'views-chrome-swap', 'views-chrome-fling', 'views-chrome-collapse', 'views-edge-collapse', 'views-list-swap', 'views-appcompat-toolbar', 'views-appcompat-actionmode'].flatMap((c) => [c, `${c}-two`])) {
      expect(await of(id)).toMatchObject({ family: 'views', layer: 'none', platforms: ['android'], targets: [] });
    }
  });

  it('A83b: views-autocomplete, Android only, no targets (no golden row; the forms case ac1 fills it)', async () => {
    expect(await of('views-autocomplete')).toMatchObject({ family: 'views', layer: 'none', platforms: ['android'], targets: [] });
  });

  it('A163: views-password-reveal, Android only, no targets (no golden row; built to measure a revealed password\'s node)', async () => {
    expect(await of('views-password-reveal')).toMatchObject({ family: 'views', layer: 'none', platforms: ['android'], targets: [] });
  });

  it('rn-banner-role: rn-banner\'s targets exactly, built on Android alone (rn-banner stays on both)', async () => {
    const [role, banner] = [await of('rn-banner-role'), await of('rn-banner')];
    expect(role).toMatchObject({ family: 'react-native', layer: 'none', platforms: ['android'] });
    expect(role.targets).toEqual(banner.targets);
    expect(banner.platforms).toBeUndefined();
  });
});

describe('form-format\'s date and phone fields (D37): what f11–f14 fill', () => {
  it('date reformats as a dotted date under a mask placeholder with no letter or digit; phone does not, under a `+421` placeholder', async () => {
    const form = (await loadCatalog()).cells.find((c) => c.id === 'form-format')!.form!;
    expect(form.fields.map((f) => f.tag)).toEqual(['iban', 'amount', 'ibanShown', 'date', 'phone']);
    const field = (tag: string) => form.fields.find((f) => f.tag === tag)!;
    expect(field('date')).toMatchObject({ kind: 'text', placeholder: '__.__.____', format: 'date' });
    expect(field('phone')).toMatchObject({ kind: 'text', placeholder: '+421' });
    expect(field('phone').format).toBeUndefined();
    expect(field('date').formatIn).toBeUndefined();
  });
});

describe('L7: form-grouped and rn-format-eager, their own cells beside the captured form-format and rn-format (D60, D37 `+421`)', () => {
  it('form-grouped: ibanEager (group4eager) under form-format\'s IBAN placeholder, phoneGrouped (phone3) under a `+421` one, the submit; on both platforms', async () => {
    const cell = (await loadCatalog()).cells.find((c) => c.id === 'form-grouped')!;
    expect(cell).toMatchObject({ family: 'forms', layer: 'none', targets: [] });
    expect(cell.platforms).toBeUndefined();
    const form = cell.form!;
    expect(form.fields.map((f) => f.tag)).toEqual(['ibanEager', 'phoneGrouped']);
    const field = (tag: string) => form.fields.find((f) => f.tag === tag)!;
    expect(field('ibanEager')).toMatchObject({ kind: 'iban', placeholder: 'SK00 0000 0000 …', format: 'group4eager' });
    expect(field('phoneGrouped')).toMatchObject({ kind: 'text', placeholder: '+421', format: 'phone3' });
    expect(form.fields.map((f) => f.formatIn)).toEqual([undefined, undefined]);
    expect(form.submit).toEqual({ tag: 'submit', title: 'Send payment' });
  });

  it('rn-format-eager: E an IBAN (group4eager) and P a phone (phone3), text targets laid as rn-format\'s', async () => {
    const cell = (await loadCatalog()).cells.find((c) => c.id === 'rn-format-eager')!;
    expect(cell.family).toBe('react-native');
    expect(cell.targets.map((t) => [t.tag, t.slot, t.text, t.format, t.declared])).toEqual([
      ['E', 0, 'IBAN', 'group4eager', 'open'],
      ['P', 1, 'Phone', 'phone3', 'open'],
    ]);
  });

  it('form-format and rn-format keep their fields: the captured cells do not move', async () => {
    const cells = (await loadCatalog()).cells;
    expect(cells.find((c) => c.id === 'form-format')!.form!.fields.map((f) => [f.tag, f.format])).toEqual([['iban', 'group4'], ['amount', 'thousands'], ['ibanShown', 'group4'], ['date', 'date'], ['phone', undefined]]);
    expect(cells.find((c) => c.id === 'rn-format')!.targets.map((t) => [t.tag, t.format])).toEqual([['G', 'group4'], ['A', 'thousands']]);
  });
});

describe('D64b: form-focus-prefix, a dial code the field inserts on focus (ADR 0028 residual 3)', () => {
  it('dialLands inserts `+421 ` on focus and takes the keys; dialRefuses inserts it and refuses every key; no placeholder, no format; the submit; on both platforms', async () => {
    const cell = (await loadCatalog()).cells.find((c) => c.id === 'form-focus-prefix')!;
    expect(cell).toMatchObject({ family: 'forms', layer: 'none', targets: [] });
    expect(cell.platforms).toBeUndefined();
    const form = cell.form!;
    expect(form.fields).toEqual([
      { tag: 'dialLands', kind: 'text', title: 'Phone – dial code added', focusInsert: '+421 ' },
      { tag: 'dialRefuses', kind: 'text', title: 'Phone – dial code, no typing', focusInsert: '+421 ', keys: 'refused' },
    ]);
    expect(form.submit).toEqual({ tag: 'submit', title: 'Continue' });
    expect(form.focus).toBeUndefined();
  });

  it('no other cell inserts on focus or refuses the keys: the captured cells do not move', async () => {
    const fields = (await loadCatalog()).cells.filter((c) => c.id !== 'form-focus-prefix').flatMap((c) => c.form?.fields ?? []);
    expect(fields.filter((f) => f.focusInsert !== undefined || f.keys !== undefined)).toEqual([]);
  });
});

describe('L7: carousel-lazy and carousel-recycler (D37\'s snapping pager) and their free twins (D59), Android only', () => {
  it('each carousel-in-list\'s targets exactly (C in the carousel, B and U in the page), built on Android alone', async () => {
    const cells = (await loadCatalog()).cells;
    const of = (id: string) => cells.find((c) => c.id === id)!;
    for (const id of ['carousel-lazy', 'carousel-recycler', 'carousel-lazy-free', 'carousel-recycler-free']) {
      expect(of(id)).toMatchObject({ family: 'edges', layer: 'none', platforms: ['android'] });
      // C, the second card, may be absent (no frame, no node) at launch — the lazy list composes it only once it scrolls in
      // (CatalogTarget.mayBeAbsent: the capture records it in CellTruth.absent), right of the first (`toward`, where
      // scroll_until goes for it while it has no frame).
      expect(of(id).targets).toEqual(of('carousel-in-list').targets.map((t) => (t.tag === 'C' ? { ...t, mayBeAbsent: true, toward: 'right' } : t)));
      expect(captureRefusal(of(id), 'ios', undefined)).toBe('built for android only');
      expect(captureRefusal(of(id), 'android', 'gesture')).toBeUndefined();
    }
    expect(of('carousel-in-list').platforms).toBeUndefined();
  });

  it('only those four carousels\' C may be absent: every other target must report a frame', async () => {
    const may = (await loadCatalog()).cells.flatMap((c) => c.targets.filter((t) => t.mayBeAbsent !== undefined).map((t) => `${c.id}.${t.tag}`));
    expect(may).toEqual(['carousel-lazy.C', 'carousel-recycler.C', 'carousel-lazy-free.C', 'carousel-recycler-free.C']);
  });
});

describe('T6d: carousel-in-list-cut — carousel-in-list\'s C drawn cut by its clip on appear, Android only', () => {
  it('C alone, carousel-in-list\'s C exactly (framed at launch: never mayBeAbsent), built on Android alone', async () => {
    const cells = (await loadCatalog()).cells;
    const of = (id: string) => cells.find((c) => c.id === id)!;
    const cut = of('carousel-in-list-cut');
    expect(cut).toMatchObject({ family: 'edges', layer: 'none', platforms: ['android'] });
    expect(cut.targets).toEqual(of('carousel-in-list').targets.filter((t) => t.tag === 'C'));
    expect(captureRefusal(cut, 'ios', undefined)).toBe('built for android only');
    expect(captureRefusal(cut, 'android', 'gesture')).toBeUndefined();
  });
});

describe('captureRefusal: a cell captured only where it is built, and on Android under its navigation mode', () => {
  it('platforms, and the navigation mode on Android only', () => {
    expect(captureRefusal({}, 'ios', undefined)).toBeUndefined();
    expect(captureRefusal({ platforms: ['android'] }, 'ios', undefined)).toBe('built for android only');
    expect(captureRefusal({ platforms: ['android'] }, 'android', 'gesture')).toBeUndefined();
    expect(captureRefusal({ navigation: 'gesture' }, 'ios', undefined)).toBeUndefined();
    expect(captureRefusal({ navigation: 'gesture' }, 'android', 'gesture')).toBeUndefined();
    expect(captureRefusal({ navigation: 'gesture' }, 'android', 'three-button')).toBe('captured under gesture navigation only, the device is in three-button mode');
    expect(captureRefusal({ navigation: 'three-button' }, 'android', undefined)).toBe('captured under three-button navigation only, the device is in an unknown mode');
  });
});
