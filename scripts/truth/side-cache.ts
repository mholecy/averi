import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { version as osVersion } from 'node:os';
import { promisify } from 'node:util';
import ts from 'typescript';
import type { GoldenCheck } from '../differential/golden.js';
import { ocrSkip, probeHarness } from '../differential/ocr-probe.js';
import { keyOf, WORKING_TREE, type SideRun } from './side-run.js';

/**
 * The key must cover everything that a run depends on, or a stale entry stands in for a change. A side that did not
 * load is never kept: it may have failed itself.
 */

export type LoadedRun = Extract<SideRun, { checks: unknown }>;

export interface SideCache {
  get(key: string): Promise<LoadedRun | undefined>;
  put(key: string, run: LoadedRun): Promise<void>;
}

export interface Host {
  node: string;
  ocr: { skipped: string } | { asked: string };
}

export async function thisHost(exec: HostExec = processExec): Promise<Host> {
  const probe = await probeHarness(exec);
  const skipped = ocrSkip(probe);
  if (skipped !== undefined) return { node: process.version, ocr: { skipped } };
  const build = await exec('sw_vers', ['-buildVersion']).then(
    (o) => `macOS ${o.stdout.toString('utf8').trim()}`,
    () => osVersion(),
  );
  return { node: process.version, ocr: { asked: `${probe.toolchain?.trim() ?? 'swiftc'}; ${build}` } };
}

type HostExec = Parameters<typeof probeHarness>[0];
const processExec: HostExec = async (cmd, args) => {
  const { stdout, stderr } = await promisify(execFile)(cmd, args, { encoding: 'buffer' });
  return { stdout, stderr: stderr.toString('utf8') };
};

/**
 * golden probes per process, so a process may disagree with the probe that made the key: its run is then no run of that
 * key.
 */
export const decidedAsHost = (run: LoadedRun, host: Host): boolean => {
  const skip = 'skipped' in host.ocr ? host.ocr.skipped : undefined;
  return [...run.checks.values()].every((c) => c.verb !== 'ocr' || c.skipped === skip);
};

/**
 * Vision refuses now and then under load: a process that finds no recognizer must fail and be run again, not skip the
 * rows.
 */
export const goldenEnv = (host: Host, env: Record<string, string | undefined>): Record<string, string | undefined> =>
  'asked' in host.ocr ? { ...env, GOLDEN_OCR: 'require' } : { ...env };

const CHECKOUT_FILES = ['package-lock.json', 'package.json', 'tsconfig.json'] as const;

export const HARNESS_DIRS = ['scripts/differential', 'scripts/truth', 'tests/differential/golden', 'tests/fixtures'] as const;
/** calibrate judges by the table after the runs, and no run reads Markdown. */
const isInput = (file: string) => file !== 'scripts/truth/calibration.json' && !file.endsWith('.md');
const GOLDEN = 'scripts/differential/golden.ts';
/** Loads the side's src by a computed path, which the side's part of the key covers. */
const SIDE_LOADER = 'scripts/differential/side.ts';

const filesUnder = (dir: string): string[] =>
  !existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? filesUnder(join(dir, d.name)) : [join(dir, d.name)]));

function runTimeImports(file: string, computed: 'error' | 'the side'): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const literal = (e: ts.Node | undefined) => (e !== undefined && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : undefined);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly !== true) found.push(literal(node.moduleSpecifier)!);
    else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier !== undefined) found.push(literal(node.moduleSpecifier)!);
    else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) found.push(literal(node.moduleReference.expression)!);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const specifier = literal(node.arguments[0]);
      if (specifier === undefined && computed === 'the side') return ts.forEachChild(node, visit);
      if (specifier === undefined) throw new Error(`side-cache: ${file} loads a module it computes (${node.getText(source).slice(0, 80)}) — the cache key cannot follow it`);
      found.push(specifier);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.filter((s) => s.startsWith('./') || s.startsWith('../'));
}

export function harnessImports(repo: string, entry = GOLDEN): string[] {
  const seen = new Set([resolve(repo, entry)]);
  const queue = [...seen];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    for (const specifier of runTimeImports(file, file === resolve(repo, SIDE_LOADER) ? 'the side' : 'error')) {
      const target = resolve(dirname(file), specifier.replace(/\.js$/, '.ts'));
      if (!seen.has(target) && existsSync(target) && statSync(target).isFile()) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return [...seen].map((f) => relative(repo, f)).sort();
}

function digestOf(repo: string, files: Iterable<string>, extra: readonly string[] = []): string {
  const hash = createHash('sha256');
  for (const f of [...new Set(files)].sort()) hash.update(`${f}\0`).update(createHash('sha256').update(readFileSync(join(repo, f))).digest('hex')).update('\n');
  for (const line of extra) hash.update(`${line}\n`);
  return hash.digest('hex');
}

export function harnessDigest(repo: string, corpus: string, host: Host): string {
  const dirs = [...HARNESS_DIRS, corpus].flatMap((d) => filesUnder(join(repo, d)).map((f) => relative(repo, f)));
  const own = CHECKOUT_FILES.filter((f) => existsSync(join(repo, f)));
  return digestOf(
    repo,
    [...dirs.filter(isInput), ...harnessImports(repo), ...own],
    [`node ${host.node}`, 'asked' in host.ocr ? `ocr asked: ${host.ocr.asked}` : `ocr skipped: ${host.ocr.skipped}`],
  );
}

export function sideKeys(repo: string, harness: string, commitOf: (side: string) => string | undefined): (side: string) => string | undefined {
  let workingTree: string | undefined;
  return (side) => {
    const identity = side === WORKING_TREE ? `working tree ${(workingTree ??= digestOf(repo, filesUnder(join(repo, 'src')).map((f) => relative(repo, f))))}` : commitOf(side);
    return identity === undefined ? undefined : createHash('sha256').update(`${identity}\n${harness}`).digest('hex');
  };
}

/** Staged and renamed: several sides finish at once, two of one key among them. */
export function sideCache(dir: string): SideCache {
  const path = (key: string) => join(dir, `${key}.json`);
  let staged = 0;
  return {
    async get(key) {
      try {
        const { checks } = JSON.parse(await readFile(path(key), 'utf8')) as { checks: GoldenCheck[] };
        return { checks: new Map(checks.map((c) => [keyOf(c), c])) };
      } catch {
        return undefined; // none kept, or not whole: run the side again
      }
    },
    async put(key, run) {
      await mkdir(dir, { recursive: true });
      const staging = `${path(key)}.${process.pid}.${staged++}`;
      await writeFile(staging, JSON.stringify({ checks: [...run.checks.values()] }));
      await rename(staging, path(key));
    },
  };
}
