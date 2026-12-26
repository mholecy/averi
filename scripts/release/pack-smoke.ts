import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { TOOL_NAMES } from '../../tests/helpers/tool-names.js';
import { isMain } from '../is-main.js';
import { hostPaths, scrub } from './clean-log.js';
import { bareImports, packFileProblems, toolProblems, undeclaredImports, type PackageDeps, type PackageShape } from './pack-files.js';

/** The server reports the version of the package.json shipped beside it, so a version left unbumped passes here. */

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SPAWN_BOUND_MS = 30_000;

type Pkg = PackageShape & PackageDeps & { name: string; version: string };

async function jsFilesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((e) => e.isFile() && e.name.endsWith('.js')).map((e) => join(e.parentPath, e.name));
}

const binOf = (pkg: Pkg): string => (typeof pkg.bin === 'string' ? pkg.bin : Object.values(pkg.bin ?? {})[0]);

async function listTools(packageDir: string, bin: string): Promise<{ name?: string; version?: string; tools: string[] }> {
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(packageDir, bin)], cwd: packageDir, stderr: 'pipe' });
  let stderr = '';
  transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  const client = new Client({ name: 'release-smoke', version: '0' });
  let timer: NodeJS.Timeout | undefined;
  const bound = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the bin did not answer initialize and tools/list within ${SPAWN_BOUND_MS / 1000} s`)), SPAWN_BOUND_MS);
  });
  try {
    return await Promise.race([
      (async () => {
        await client.connect(transport);
        const server = client.getServerVersion();
        return { name: server?.name, version: server?.version, tools: (await client.listTools()).tools.map((t) => t.name) };
      })(),
      bound,
    ]);
  } catch (e) {
    const said = stderr.split('\n').map((l) => l.trim()).filter((l) => l !== '');
    const errors = said.filter((l) => /\bError\b|^Cannot /.test(l));
    const tail = (errors.length > 0 ? errors : said).slice(0, 3).join(' ⏎ ');
    throw new Error(`${e instanceof Error ? e.message : String(e)}${tail === '' ? '' : ` — the bin's stderr: ${tail}`}`);
  } finally {
    clearTimeout(timer);
    await client.close();
  }
}

export async function smoke(): Promise<{ lines: string[]; exitCode: 0 | 1 | 2 }> {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as Pkg;
  const bin = binOf(pkg).replace(/^\.\//, '');
  if (!existsSync(join(ROOT, 'dist'))) return { lines: ['release smoke: REFUSED — dist/ is missing; run `npm run build` first'], exitCode: 2 };
  const lines: string[] = [`release smoke: ${pkg.name}@${pkg.version}, bin ${bin}`];
  const problems: string[] = [];
  const tmp = await mkdtemp(join(tmpdir(), 'averi-release-smoke-'));
  try {
    const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', tmp], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) as { filename: string; size: number; unpackedSize: number; files: { path: string }[] }[];
    const { filename, size, unpackedSize, files } = packed[0];
    const tops = [...new Set(files.map((f) => f.path.split('/')[0]))].sort();
    lines.push(`pack: ${filename}, ${files.length} files, ${(size / 1024).toFixed(0)} kB packed, ${(unpackedSize / 1024).toFixed(0)} kB unpacked; top level: ${tops.join(', ')}`);
    const fileProblems = packFileProblems(files.map((f) => f.path), pkg);
    lines.push(`files: ${fileProblems.length === 0 ? 'ok' : `${fileProblems.length} problem(s)`}`);
    problems.push(...fileProblems);

    execFileSync('tar', ['-xzf', join(tmp, filename), '-C', tmp]);
    const packageDir = join(tmp, 'package');
    const specifiers = (await Promise.all((await jsFilesUnder(join(packageDir, 'dist'))).map(async (f) => bareImports(await readFile(f, 'utf8'))))).flat();
    const importProblems = undeclaredImports(specifiers, pkg);
    lines.push(`imports: ${[...new Set(specifiers.filter((s) => !s.startsWith('node:')))].length} bare specifiers, ${importProblems.length === 0 ? 'all declared' : `${importProblems.length} undeclared`}`);
    problems.push(...importProblems);

    if (!existsSync(join(packageDir, bin))) problems.push(`not started: package.json's bin ${bin} is not in the tarball`);
    else {
      await symlink(join(ROOT, 'node_modules'), join(packageDir, 'node_modules'), 'dir');
      try {
        const served = await listTools(packageDir, bin);
        lines.push(`server: ${served.name}@${served.version}, ${served.tools.length} tools: ${served.tools.join(', ')}`);
        if (served.name !== pkg.name || served.version !== pkg.version) problems.push(`server says ${served.name}@${served.version}, package.json ${pkg.name}@${pkg.version}`);
        problems.push(...toolProblems(served.tools, TOOL_NAMES));
      } catch (e) {
        // No host path in the output: it goes into the release record.
        const said = e instanceof Error ? e.message : String(e);
        problems.push(`not started: ${scrub(said, hostPaths({ repo: ROOT, tmp: tmpdir(), home: homedir(), real: realpathSync }, [[tmp, '<tmp>']]))}`);
      }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  lines.push(...problems.map((p) => `- ${p}`), problems.length === 0 ? 'release smoke: PASS' : `release smoke: FAIL — ${problems.length} problem(s)`);
  return { lines, exitCode: problems.length === 0 ? 0 : 1 };
}

if (isMain(import.meta.url)) {
  const { lines, exitCode } = await smoke();
  console.log(lines.join('\n'));
  process.exitCode = exitCode;
}
