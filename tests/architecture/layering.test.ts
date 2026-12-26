import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The order and each row's exceptions are ARCHITECTURE.md's; a module or directory not named here fails until it is
 * placed.
 */

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');
const ADAPTERS = join(SRC, 'adapters');
const adapter = (name: string): string => join(ADAPTERS, name);

interface Edge {
  readonly from: string;
  readonly to: string;
  readonly why: string;
}

interface Layer {
  readonly dir: string;
  readonly exempt: ReadonlyMap<string, string>;
  readonly neutral: ReadonlyMap<string, string>;
  readonly exceptions: readonly Edge[];
}

const MCP = join(SRC, 'mcp');
const INTERACT = join(SRC, 'interact');
const FLOW = join(SRC, 'flow');
const VERIFY = join(SRC, 'verify');
const UI_TREE = join(SRC, 'ui-tree');
const RUN = join(SRC, 'run');
const COMPOSITION_ROOT = join(MCP, 'registry.ts');
const TYPES = 'the DeviceAdapter interface, its types and the constants both sides quote';

const MCP_LAYER: Layer = {
  dir: MCP,
  exempt: new Map([[COMPOSITION_ROOT, 'the composition root: it chooses the adapter by platform']]),
  neutral: new Map([[adapter('types.ts'), TYPES]]),
  exceptions: [],
};

const typesOnly = (dir: string, exceptions: readonly Edge[] = []): Layer => ({
  dir,
  exempt: new Map(),
  neutral: new Map([[adapter('types.ts'), TYPES]]),
  exceptions,
});

const INTERACT_LAYER: Layer = {
  dir: INTERACT,
  exempt: new Map(),
  neutral: new Map([
    [adapter('types.ts'), TYPES],
    [
      adapter('typeable.ts'),
      "DeviceAdapter.typeable's shape and refusalOf, its one reader (ADR 0037), a leaf importing nothing",
    ],
  ]),
  exceptions: [
    {
      from: join(INTERACT, 'type-text.ts'),
      to: adapter('input-text.ts'),
      why: "Android's `input text` control-character vocabulary, which the refusal words before any device call",
    },
  ],
};

const CONFIG_CHOOSES = 'pure; the config chooses by platform';

const FLOW_LAYER = typesOnly(FLOW, [
  {
    from: join(FLOW, 'config.ts'),
    to: adapter('ios-node.ts'),
    why: `the iOS tree source's kinds and default, \`app.ios.treeSource\`'s enum (${CONFIG_CHOOSES})`,
  },
  {
    from: join(FLOW, 'tool-config.ts'),
    to: adapter('ios-node.ts'),
    why: `the iOS tree source's kind, the type a tool's config answers (${CONFIG_CHOOSES})`,
  },
]);

const VERIFY_LAYER = typesOnly(VERIFY, [
  {
    from: join(VERIFY, 'ocr.ts'),
    to: adapter('exec.ts'),
    why: "the host's OCR recognizer runs as a host process, not a device command",
  },
  {
    from: join(VERIFY, 'shot.ts'),
    to: adapter('png-encode.ts'),
    why: 'a raw capture encoded on the host where a PNG leaves the process (the codec split, backlog A5)',
  },
]);

const UI_TREE_LAYER = typesOnly(UI_TREE);
const RUN_LAYER = typesOnly(RUN);

const LAYERS: readonly Layer[] = [MCP_LAYER, RUN_LAYER, FLOW_LAYER, INTERACT_LAYER, VERIFY_LAYER, UI_TREE_LAYER];

const ORDER: readonly string[] = ['mcp', 'run', 'flow', 'interact', 'verify', 'ui-tree', 'adapters'];
const LEAF = 'util';
const SKIPS: readonly Edge[] = [
  {
    from: 'interact',
    to: 'verify',
    why: 'verify/ stays reachable from both engines without knowing how an element is acted on (ARCHITECTURE.md §2)',
  },
];

const layerOf = (file: string): string => relative(SRC, file).split(sep)[0]!;

function againstOrder(file: string, target: string): boolean {
  const from = layerOf(file);
  const to = layerOf(target);
  if (from === to || to === LEAF) return false;
  if (from === LEAF) return true;
  const rankFrom = ORDER.indexOf(from);
  const rankTo = ORDER.indexOf(to);
  if (rankFrom < 0 || rankTo < 0) return true;
  return rankTo < rankFrom || SKIPS.some((s) => s.from === from && s.to === to);
}

const breaks = (layer: Layer, file: string, target: string): boolean =>
  target.startsWith(ADAPTERS + sep) &&
  !layer.neutral.has(target) &&
  !layer.exceptions.some((e) => e.from === file && e.to === target);

/** Not read: require, a template-literal import, createRequire. An import quoted in a comment counts. */
function specifiers(source: string): string[] {
  const found: string[] = [];
  const named = /\bfrom\s+(['"])([^'"]+)\1|\bimport\s+(['"])([^'"]+)\3|\bimport\s*\(\s*(['"])([^'"]+)\5\s*\)/g;
  for (const m of source.matchAll(named)) found.push(m[2] ?? m[4] ?? m[6]!);
  return found;
}

const importsIn = (file: string, source: string): string[] =>
  specifiers(source)
    .filter((s) => s.startsWith('.'))
    .map((s) => resolve(dirname(file), s).replace(/\.js$/, '.ts'));

const importsOf = (file: string): string[] => importsIn(file, readFileSync(file, 'utf8'));

const rel = (file: string): string => relative(SRC, file);

const modulesOf = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join(dir, f));

const edgesWhere = (modules: readonly string[], breaksRule: (file: string, target: string) => boolean): string[] =>
  modules.flatMap((m) =>
    importsOf(m)
      .filter((target) => breaksRule(m, target))
      .map((target) => `${rel(m)} -> ${rel(target)}`),
  );

const offending = (layer: Layer): string[] =>
  edgesWhere(
    modulesOf(layer.dir).filter((m) => !layer.exempt.has(m)),
    (m, target) => breaks(layer, m, target),
  );

const againstTheOrder = (): string[] =>
  edgesWhere(modulesOf(SRC), (m, target) => target.startsWith(SRC + sep) && againstOrder(m, target));

const ORDER_TITLE = `dependencies point one way only: ${ORDER.join(' → ')}, ${LEAF}/ a leaf (ARCHITECTURE.md §2, A24)`;
describe(ORDER_TITLE, () => {
  it('every src/ module lives in a layer the order names', () => {
    const entries = readdirSync(SRC, { withFileTypes: true });
    expect(entries.filter((e) => !e.isDirectory()).map((e) => e.name)).toEqual([]);
    const placed: readonly string[] = [...ORDER, LEAF];
    const unplaced = entries.filter((e) => e.isDirectory() && !placed.includes(e.name)).map((e) => e.name);
    expect(
      unplaced,
      unplaced
        .map((d) => `src/${d} is not in ARCHITECTURE.md §2's order — place it in ORDER (and the doc) or move its modules`)
        .join('; '),
    ).toEqual([]);
    // Also catches a placed layer gone missing.
    expect(entries.map((e) => e.name).sort()).toEqual([...placed].sort());
  });

  it('the check sees what it guards: down and into util/ pass; up, a skip, out of util/ or an unplaced layer fail', () => {
    expect(againstOrder(join(MCP, 'tools.ts'), join(RUN, 'verify.ts'))).toBe(false);
    expect(againstOrder(join(FLOW, 'engine.ts'), join(VERIFY, 'capture.ts'))).toBe(false);
    expect(againstOrder(join(UI_TREE, 'geometry.ts'), adapter('types.ts'))).toBe(false);
    expect(againstOrder(adapter('ios.ts'), join(SRC, 'util', 'sleep.ts'))).toBe(false);
    expect(againstOrder(join(VERIFY, 'shot.ts'), join(VERIFY, 'png.ts'))).toBe(false);

    expect(againstOrder(adapter('ios.ts'), join(UI_TREE, 'geometry.ts'))).toBe(true);
    expect(againstOrder(join(VERIFY, 'eyes.ts'), join(INTERACT, 'resolve.ts'))).toBe(true);
    expect(againstOrder(join(RUN, 'verify.ts'), join(MCP, 'tools.ts'))).toBe(true);
    expect(againstOrder(join(INTERACT, 'resolve.ts'), join(VERIFY, 'eyes.ts'))).toBe(true);
    expect(againstOrder(join(SRC, 'util', 'sleep.ts'), adapter('types.ts'))).toBe(true);
    expect(againstOrder(join(SRC, 'cli', 'main.ts'), adapter('types.ts'))).toBe(true);
    expect(againstOrder(join(VERIFY, 'eyes.ts'), join(SRC, 'cli', 'main.ts'))).toBe(true);
  });

  it('a planted source is read end to end: its upward imports, in any form, are the ones flagged', () => {
    const file = join(VERIFY, 'planted.ts');
    const source = [
      `import { a } from '../ui-tree/geometry.js';`,
      `import type { B } from "../adapters/types.js";`,
      `import { sleep } from '../util/sleep.js';`,
      `import { c } from './png.js';`,
      `export { d } from "../interact/resolve.js";`,
      `const e = () => import('../flow/engine.js');`,
      `import '../mcp/tools.js';`,
    ].join('\n');
    const flagged = importsIn(file, source)
      .filter((target) => againstOrder(file, target))
      .map(rel);
    expect(flagged).toEqual(['interact/resolve.ts', 'flow/engine.ts', 'mcp/tools.ts']);
  });

  it('no src/ module imports against the order', () => {
    expect(modulesOf(SRC).length).toBeGreaterThan(100);
    const found = againstTheOrder();
    expect(
      found,
      `${found.join(', ')}: against ARCHITECTURE.md §2's order — move what both need down a layer (as ` +
        `ui-tree/geometry.ts holds the absent-in-viewport rule for interact/ and verify/), or hand it in at a ` +
        `composition root`,
    ).toEqual([]);
  });
});

const TITLE = 'a layer above adapters/ imports only the adapters/ modules its row allows (ARCHITECTURE.md, A16, A18, A24)';
describe(TITLE, () => {
  it('every layer the order places above adapters/ has a row', () => {
    const rows = LAYERS.map((layer) => layerOf(layer.dir));
    const missing = ORDER.filter((name) => name !== 'adapters' && !rows.includes(name));
    expect(missing, `${missing.join(', ')}: no adapters/ row in this test's LAYERS — add one`).toEqual([]);
    expect([...rows].sort()).toEqual(ORDER.filter((name) => name !== 'adapters').sort());
  });

  it('the check sees what it guards: the composition root imports the platform adapters, each of them flagged', () => {
    expect(modulesOf(MCP)).toContain(COMPOSITION_ROOT);
    const platform = importsOf(COMPOSITION_ROOT)
      .filter((t) => breaks(MCP_LAYER, COMPOSITION_ROOT, t))
      .map(rel);
    expect(platform).toEqual(
      expect.arrayContaining(['adapters/ios.ts', 'adapters/android.ts', 'adapters/discovery.ts']),
    );
    expect(breaks(MCP_LAYER, join(MCP, 'tools.ts'), adapter('ios-foreground.ts'))).toBe(true);
    expect(breaks(MCP_LAYER, join(MCP, 'tools.ts'), adapter('discovery.ts'))).toBe(true);
    expect(breaks(MCP_LAYER, join(MCP, 'tools.ts'), adapter('types.ts'))).toBe(false);
  });

  it('type-text.ts alone may import input-text.ts; any other importer is flagged', () => {
    expect(breaks(INTERACT_LAYER, join(INTERACT, 'type-text.ts'), adapter('input-text.ts'))).toBe(false);
    expect(breaks(INTERACT_LAYER, join(INTERACT, 'fill-type.ts'), adapter('input-text.ts'))).toBe(true);
    expect(breaks(MCP_LAYER, join(MCP, 'tools.ts'), adapter('input-text.ts'))).toBe(true);
    expect(breaks(INTERACT_LAYER, join(INTERACT, 'type-text.ts'), adapter('android.ts'))).toBe(true);
    expect(breaks(INTERACT_LAYER, join(INTERACT, 'type-text.ts'), join(SRC, 'ui-tree', 'geometry.ts'))).toBe(false);
  });

  it('a specifier is read in either quote style', () => {
    const source = [
      `import { a } from "../adapters/ios.js";`,
      `import b from '../adapters/android.js';`,
      `const c = import("../adapters/idb.js");`,
    ].join('\n');
    expect(specifiers(source)).toEqual([
      '../adapters/ios.js',
      '../adapters/android.js',
      '../adapters/idb.js',
    ]);
  });

  it.each(LAYERS.map((layer) => [rel(layer.dir), layer] as const))(
    '%s imports no other adapters/ module',
    (_name, layer) => {
      const found = offending(layer);
      expect(
        found,
        `${found.join(', ')}: a platform module, by ARCHITECTURE.md's "Device Adapter" layering — ` +
          `move what is shared into a neutral adapters/ leaf, or name the exception there and in this test's LAYERS`,
      ).toEqual([]);
    },
  );

  it.each(LAYERS.flatMap((layer) => layer.exceptions.map((e) => [rel(e.from), rel(e.to), e] as const)))(
    'the exception %s -> %s still holds (a stale one is removed, here and in ARCHITECTURE.md)',
    (_from, _to, e) => {
      expect(importsOf(e.from)).toContain(e.to);
    },
  );
});
