import { builtinModules } from 'node:module';


export interface PackageShape {
  bin?: string | Readonly<Record<string, string>>;
  files?: readonly string[];
}

/** npm packs these whatever `files` says. */
const ALWAYS = ['README.md', 'LICENSE', 'package.json'] as const;
const FORBIDDEN_TREES = ['tests', 'fixtures', 'docs', 'reports', 'src', 'scripts', 'node_modules'] as const;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]s$/;
/** Of use only beside src, which is not shipped. */
const DECLARATION_OR_MAP = /\.(?:d\.[cm]?ts|map)$/;

const strip = (path: string) => (path.startsWith('./') ? path.slice(2) : path);
const under = (path: string, tree: string) => path.startsWith(`${tree}/`);

export function packFileProblems(packed: readonly string[], pkg: PackageShape): string[] {
  const files = new Set(packed.map(strip));
  const problems: string[] = [];
  const bins: [string | undefined, string][] = typeof pkg.bin === 'string' ? [[undefined, pkg.bin]] : Object.entries(pkg.bin ?? {});
  for (const [name, target] of bins) if (!files.has(strip(target))) problems.push(`missing: ${strip(target)} (bin${name === undefined ? '' : ` ${name}`})`);
  for (const f of ALWAYS) if (!files.has(f)) problems.push(`missing: ${f}`);
  for (const entry of (pkg.files ?? []).map(strip)) {
    if ((ALWAYS as readonly string[]).includes(entry) || files.has(entry)) continue;
    if (![...files].some((f) => under(f, entry))) problems.push(`missing: anything under ${entry} (package.json files)`);
  }
  for (const f of packed.map(strip)) if (FORBIDDEN_TREES.some((t) => under(f, t)) || TEST_FILE.test(f) || DECLARATION_OR_MAP.test(f)) problems.push(`not for the package: ${f}`);
  return problems;
}

export function toolProblems(listed: readonly string[], expected: readonly string[]): string[] {
  const problems = [...expected.filter((t) => !listed.includes(t)).map((t) => `tool missing: ${t}`), ...listed.filter((t) => !expected.includes(t)).map((t) => `tool not expected: ${t}`)];
  if (problems.length === 0 && listed.join(',') !== expected.join(',')) problems.push(`tools listed in another order: ${listed.join(', ')} (expected ${expected.join(', ')})`);
  return problems;
}

const IMPORTS = [/^\s*(?:import|export)\s[^;'"]*?\bfrom\s*(['"])([^'"]+)\1/gm, /^\s*import\s*(['"])([^'"]+)\1/gm, /\bimport\(\s*(['"])([^'"]+)\1\s*\)/g];

export function bareImports(source: string): string[] {
  const found = IMPORTS.flatMap((re) => [...source.matchAll(re)].map((m) => ({ at: m.index, spec: m[2] })));
  return found
    .sort((a, b) => a.at - b.at)
    .map((f) => f.spec)
    .filter((s) => !s.startsWith('.') && !s.startsWith('/'));
}

export interface PackageDeps {
  dependencies?: Readonly<Record<string, string>>;
  optionalDependencies?: Readonly<Record<string, string>>;
  peerDependencies?: Readonly<Record<string, string>>;
}

const packageOf = (spec: string) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');

/**
 * The smoke runs over the checkout's node_modules, devDependencies too: a dev-only import starts there and fails for a
 * user.
 */
export function undeclaredImports(specifiers: readonly string[], pkg: PackageDeps): string[] {
  const declared = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]);
  const named = new Map<string, string>();
  for (const spec of specifiers) {
    if (spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0])) continue;
    const name = packageOf(spec);
    if (!declared.has(name) && !named.has(name)) named.set(name, spec);
  }
  return [...named].map(([name, spec]) => `undeclared import: ${name}${spec === name ? '' : ` (${spec})`}`);
}
