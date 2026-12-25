import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { idbFallbackNote } from '../../src/adapters/auto-tree-source.js';
import { parseConfig } from '../../src/flow/config.js';
import { assertSpecSchema } from '../../src/verify/assert.js';
import { A41B_SCENARIOS } from '../../scripts/perf/a41.js';
import { assertFollows, autoFellBack, configOf, PREFLIGHT, scenariosFor, selectScenarios, toolArgs, type Target } from '../../scripts/perf/scenarios.js';
import { loadCatalog } from '../../scripts/truth/catalog.js';
import { appOf, LAB_APPS, type CatalogCell } from '../../scripts/truth/schema.js';
import { listedSurface, type ListedTool } from '../helpers/listed-tools.js';

// scenarios.ts: what the baseline runs, held to the catalog of lab cells, the tools' own schemas and averi.yaml's. What
// each scenario's call does on a captured screen is scenarios-replay.test.ts's.

const TARGETS: Target[] = LAB_APPS.flatMap((app) => [
  { platform: 'android' as const, app, treeSource: 'auto' as const },
  ...(['auto', 'idb', 'wda'] as const).map((treeSource) => ({ platform: 'ios' as const, app, treeSource })),
]);
const ids = (target: Partial<Target>, only?: string[]) => selectScenarios({ platform: 'ios', app: 'native', treeSource: 'auto', ...target }, only).map((s) => s.id);

describe('which scenarios run where', () => {
  it('leaves out, through idb, what idb lists nothing to claim by', () => {
    const lost = (app: Target['app']) => ids({ app }).filter((s) => !ids({ app, treeSource: 'idb' }).includes(s));
    expect([lost('native'), lost('react-native')]).toEqual([['fill-kbd-covered'], ['rn-fill', 'rn-fill-20', 'rn-fully-in-view']]);
    expect(ids({ treeSource: 'wda' })).toEqual(ids({}));
  });
  it('asks no tree source of Android, which has one', () => {
    expect(ids({ platform: 'android', treeSource: 'idb' })).toContain('fill-kbd-covered');
  });
  it('refuses an id that does not run on the target, naming the ones that do', () => {
    expect(() => ids({ treeSource: 'idb' }, ['fill-kbd-covered'])).toThrow(/^no native scenario fill-kbd-covered on ios through idb: tree, /);
    expect(() => ids({ platform: 'android' }, ['rn-tree'])).toThrow(/^no native scenario rn-tree on android: tree, /);
  });
  it('still runs what the A41 probe asks for, by its ids', () => {
    for (const treeSource of ['idb', 'wda'] as const) expect(ids({ treeSource }, [...A41B_SCENARIOS])).toEqual([...A41B_SCENARIOS]);
  });
});

describe('ensure-warm is measured on the screen ensure-cold left', () => {
  it('refuses it without ensure-cold, though another scenario stops the app', () => {
    expect(() => ids({}, ['launch', 'ensure-warm'])).toThrow('ensure-warm follows ensure-cold: ask for both, one right after the other');
    expect(ids({}, ['ensure-warm', 'ensure-cold'])).toEqual(['ensure-cold', 'ensure-warm']);
  });
  it('refuses a scenario between the two', () => {
    const cold = { id: 'ensure-cold', setup: 'stopped' as const };
    const warm = { id: 'ensure-warm', setup: { after: 'ensure-cold' } };
    expect(() => assertFollows([cold, { id: 'tap', setup: { cell: 'open' } }, warm])).toThrow(/^ensure-warm follows ensure-cold/);
    expect(() => assertFollows([cold, warm])).not.toThrow();
  });
});

describe('every scenario\'s call is one the tools take and the lab apps can show', () => {
  let tools: Map<string, ListedTool>;
  let close: () => Promise<void>;
  let cells: Map<string, CatalogCell>;
  beforeAll(async () => {
    ({ tools, close } = await listedSurface());
    cells = new Map((await loadCatalog()).cells.map((c) => [c.id, c]));
  });
  afterAll(async () => close());

  /** What a cell gives an identifier to: its targets (a React Native field's its `.field` too), its form's fields and submit, its picker's rows. */
  const tagsOf = ({ targets, form }: CatalogCell) => [
    ...targets.flatMap((t) => [t.tag, `${t.tag}.field`]),
    ...(form === undefined ? [] : [...form.fields, form.submit].map((f) => f.tag)),
    ...(form?.picker?.rows ?? []).map((row) => `${form!.picker!.field}.${row.code}`),
  ];
  /** Every `lab.<cell>.<tag>` in a call or a config, a pattern's `{digit}` left out. */
  const labIds = (value: unknown) => [...JSON.stringify(value).matchAll(/lab\.([a-z][a-z0-9-]*)\.([A-Za-z]+(?:\.[A-Za-z]+)?)/g)].map(([, cell, tag]) => ({ cell, tag }));

  it.each(TARGETS)('$platform, $app, $treeSource: only arguments the tool declares, each required one given', (target) => {
    for (const s of [...scenariosFor(target), { id: 'preflight', tool: 'assert', args: PREFLIGHT[target.app].args }]) {
      const { properties = {}, required = [] } = tools.get(s.tool)!.inputSchema;
      const args = toolArgs(target.platform, 'averi.yaml', s.tool, s.args);
      // A key the schema does not declare is dropped in silence by the server, so the schema's refusal would not show it.
      expect([s.id, Object.keys(args).filter((k) => !Object.hasOwn(properties, k))]).toEqual([s.id, []]);
      expect([s.id, required.filter((k) => !Object.hasOwn(args, k))]).toEqual([s.id, []]);
      for (const spec of (s.args.asserts as unknown[] | undefined) ?? []) expect(assertSpecSchema.parse(spec)).toEqual(spec);
    }
  });

  it.each(TARGETS)('$platform, $app, $treeSource: its cell is the app\'s, and every id it names is on a cell of the catalog', (target) => {
    for (const s of scenariosFor(target)) {
      const named = [...labIds(s.args), ...(typeof s.setup === 'object' && 'cell' in s.setup ? [{ cell: s.setup.cell, tag: undefined }] : [])];
      for (const { cell, tag } of named) {
        const found = cells.get(cell);
        expect([s.id, cell, found && appOf(found.family), found?.platforms?.includes(target.platform) ?? true]).toEqual([s.id, cell, target.app, true]);
        if (tag !== undefined) expect([s.id, tagsOf(found!).includes(tag)]).toEqual([s.id, true]);
      }
    }
    for (const { cell, tag } of labIds(configOf(target, scenariosFor(target)))) expect(tagsOf(cells.get(cell)!)).toContain(tag);
  });

  it.each(TARGETS)('$platform, $app, $treeSource: its averi.yaml parses, and holds every state and flow a scenario names', (target) => {
    const cfg = parseConfig(JSON.stringify(configOf(target, scenariosFor(target))));
    for (const { args } of scenariosFor(target)) {
      if (typeof args.state === 'string') expect(Object.keys(cfg.states ?? {})).toContain(args.state);
      if (typeof args.flow === 'string') expect(Object.keys(cfg.flows ?? {})).toContain(args.flow);
    }
  });
});

describe('toolArgs', () => {
  it('names the one platform to verify in its list, and to every other tool as itself', () => {
    expect(toolArgs('ios', '/c.yaml', 'verify', { flow: 'f' })).toEqual({ platforms: ['ios'], configPath: '/c.yaml', flow: 'f' });
    expect(toolArgs('ios', '/c.yaml', 'tap', { selector: 's' })).toEqual({ platform: 'ios', configPath: '/c.yaml', selector: 's' });
  });
});

describe('configOf — the keyboard dismissal', () => {
  const dismissal = (treeSource: Target['treeSource'], ...selected: string[]) =>
    (configOf({ platform: 'ios', app: 'native', treeSource }, selected.map((id) => ({ id }))).app as { ios: { keyboardDismiss?: unknown } }).ios.keyboardDismiss;
  it('comes with the covered fill alone, and never through idb', () => {
    expect(dismissal('auto', 'tap', 'fill-kbd-covered')).toEqual([{ tap: { text: 'Transfer details' } }]);
    expect([dismissal('auto', 'tap', 'fill-kbd-up'), dismissal('idb', 'fill-kbd-covered')]).toEqual([undefined, undefined]);
  });
});

describe('what a scenario\'s reply must claim', () => {
  const ok = (id: string, reply: string, app: Target['app'] = 'native') => scenariosFor({ platform: 'android', app, treeSource: 'auto' }).find((s) => s.id === id)!.ok(reply);
  it('verify-flow: its flow done and both asserts passed', () => {
    const reply = '## android\nflow fill_basic_name: start\nfill: done\nflow fill_basic_name: done\nAll 2 asserts passed\nPASS  a\nPASS  b\nappAlive: true\n[image]';
    expect(ok('verify-flow', reply)).toBe(true);
    expect(ok('verify-flow', reply.replace('All 2 asserts passed', '1/2 asserts FAILED'))).toBe(false);
    expect(ok('verify-flow', reply.replace('flow fill_basic_name: done\n', ''))).toBe(false);
  });
  it('launch: the app said to be in front, for one still waited for measured that wait', () => {
    expect(ok('launch', 'Launched dev.averi.lab on android')).toBe(true);
    expect(ok('launch', 'Launched dev.averi.lab on ios\n⚠ 3 s after launching dev.averi.lab, WebDriverAgent still read differential.app as the active app')).toBe(false);
  });
  it.each([
    ['scroll-fully', 'native', 'lab.scroll-bounded.S'],
    ['rn-fully-in-view', 'react-native', 'lab.rn-row.T'],
  ] as const)('%s: whole, not a stop that could not confirm it', (scenario, app, target) => {
    const stop = (claim: string) => ok(scenario, `Element id:"${target}" ${claim}`, app);
    expect(stop('fully visible after 0 swipes')).toBe(true);
    expect(stop('visible after 0 swipes, NOT CONFIRMED WHOLE: its bottom edge lies on its scroll container\'s')).toBe(false);
  });
  it('rn-fully-in-view: no swipe, for one would measure a scroll', () => {
    const reply = (n: number) => `Element id:"lab.rn-row.T" fully visible after ${n} swipes`;
    expect([ok('rn-fully-in-view', reply(0), 'react-native'), ok('rn-fully-in-view', reply(2), 'react-native')]).toEqual([true, false]);
  });
});

describe('autoFellBack — iOS `auto`\'s preflight', () => {
  const ask = async (reply: string) => {
    const asked: unknown[] = [];
    const fellBack = await autoFellBack('native', async (cell) => asked.push(cell), async (tool, args) => (asked.push([tool, args]), reply));
    return { asked, fellBack };
  };
  const PASSED = 'All 1 asserts passed\nPASS  element id:"lab.open.A" exists\nappAlive: true';

  it('launches the cell, then asks one assert of it', async () => {
    expect(await ask(PASSED)).toEqual({ asked: ['open', ['assert', { asserts: [{ element: { id: 'lab.open.A' } }] }]], fellBack: false });
  });
  it('reads the fallback off the note the whole reply ends with, whatever its reason and however far down', async () => {
    const reply = `${PASSED}\n${'x'.repeat(5_000)}\n⚠ ${idbFallbackNote('WDA build failed')}`;
    expect((await ask(reply)).fellBack).toBe(true);
  });
  it('throws on an assert that failed for another reason', async () => {
    await expect(ask('ERROR no booted simulator')).rejects.toThrow('preflight assert on open: ERROR no booted simulator');
  });
});

describe('a launch not seen in front is no ok run', () => {
  const okOf = (id: string) => scenariosFor({ platform: 'ios', app: 'native', treeSource: 'auto' }).find((s) => s.id === id)!.ok;
  const reached = 'launch: dev.averi.lab\nstate lab_open: reached after open_from_catalog';
  it('in ensure-cold, whose other warnings are no launch', () => {
    expect(okOf('ensure-cold')(reached)).toBe(true);
    expect(okOf('ensure-cold')(`${reached}\n⚠ frame: still moving`)).toBe(true);
    expect(okOf('ensure-cold')(`${reached}\n⚠ launch: 3 s after launching, SpringBoard is the active app`)).toBe(false);
  });
});
