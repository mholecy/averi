import { execFile, type ChildProcess } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_NAMES } from '../helpers/tool-names.js';

const repoFile = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const KEEP_ALIVE = 'data:text/javascript,setInterval(()=>{},1e3)';

describe('the stdio entry (src/mcp/server.ts), as a process', () => {
  it('reports package.json\'s version, serves the 18 tools, compiles a pattern, and exits 0 on SIGTERM', { timeout: 30_000 }, async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', tsxLoader, repoFile('src/mcp/server.ts')],
      stderr: 'pipe',
    });
    const client = new Client({ name: 'server-test', version: '0' });
    try {
      await client.connect(transport);

      const pkg = JSON.parse(await readFile(repoFile('package.json'), 'utf8')) as { version: string };
      expect(client.getServerVersion()).toMatchObject({ name: 'averi', version: pkg.version });
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
      const refused = await client.callTool({
        name: 'get_logs',
        arguments: { platform: 'android', grep: 'tpm(', maxLines: 0 },
      });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain('not a valid regular expression');
      expect((await client.listTools()).tools).toHaveLength(TOOL_NAMES.length);

      // Deliberate private reach: the transport does not expose the exit. An unhandled SIGTERM gives code null, signal
      // 'SIGTERM'.
      const child = (transport as unknown as { _process: ChildProcess })._process;
      expect(child, 'StdioClientTransport._process renamed?').toBeDefined();
      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      child.kill('SIGTERM');
      expect(await exited).toEqual({ code: 0, signal: null });
    } finally {
      await client.close();
    }
  });

  // The SDK's transport sends SIGTERM only 2 s after stdin EOF. The preloaded timer keeps the server busy: an idle one
  // would exit 0 on its own, handler or not.
  it('a server busy at the client\'s stdin close exits 0 on the EOF, before any signal', { timeout: 30_000 }, async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', tsxLoader, '--import', KEEP_ALIVE, repoFile('src/mcp/server.ts')],
      stderr: 'pipe',
    });
    const client = new Client({ name: 'server-test', version: '0' });
    await client.connect(transport);
    const child = (transport as unknown as { _process: ChildProcess })._process;
    expect(child, 'StdioClientTransport._process renamed?').toBeDefined();
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    const t0 = Date.now();
    await client.close();
    expect(await exited).toEqual({ code: 0, signal: null });
    expect(Date.now() - t0, 'exited on the SIGTERM, not the EOF').toBeLessThan(1_500);
  });
});

/**
 * Built fresh, since dist/ may be stale or missing. `node dist/mcp/server.js` runs without tsx and source maps, so a
 * file named by its `.ts` path fails only there.
 */
describe('the built stdio entry (package.json\'s bin), as a client starts it (A209)', () => {
  const nodeModules = (() => {
    const typescript = createRequire(import.meta.url).resolve('typescript');
    return typescript.slice(0, typescript.lastIndexOf(`${sep}node_modules${sep}`) + `${sep}node_modules`.length);
  })();
  let packageDir = '';
  let pkg: { version: string; bin: Record<string, string> };

  beforeAll(async () => {
    packageDir = await mkdtemp(join(tmpdir(), 'averi-built-server-'));
    pkg = JSON.parse(await readFile(repoFile('package.json'), 'utf8')) as typeof pkg;
    await copyFile(repoFile('package.json'), join(packageDir, 'package.json'));
    await symlink(nodeModules, join(packageDir, 'node_modules'), 'dir');
    // tsc prints its diagnostics on stdout, which execFile's rejection leaves out of its message.
    await promisify(execFile)(process.execPath, [join(nodeModules, 'typescript', 'bin', 'tsc'), '-p', repoFile('tsconfig.json'), '--outDir', join(packageDir, 'dist')]).catch(
      (e: { stdout?: string; stderr?: string }) => {
        throw new Error(`tsc failed:\n${e.stdout ?? ''}${e.stderr ?? ''}`, { cause: e });
      },
    );
  }, 120_000);

  afterAll(async () => {
    if (packageDir !== '') await rm(packageDir, { recursive: true, force: true });
  });

  it('answers initialize and tools/list, refuses a grep that does not compile and answers on, and exits 0 when the client closes', { timeout: 30_000 }, async () => {
    const bin = Object.values(pkg.bin);
    expect(bin).toEqual(['dist/mcp/server.js']);
    const transport = new StdioClientTransport({ command: process.execPath, args: [join(packageDir, bin[0])], cwd: packageDir, stderr: 'pipe' });
    let stderr = '';
    transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const client = new Client({ name: 'server-test-built', version: '0' });
    let exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('the built server did not answer within 20 s')), 20_000);
    });
    try {
      await Promise.race([client.connect(transport), bound]);
      const child = (transport as unknown as { _process: ChildProcess })._process;
      expect(child, 'StdioClientTransport._process renamed?').toBeDefined();
      exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));

      expect(client.getServerVersion()).toMatchObject({ name: 'averi', version: pkg.version });
      expect((await Promise.race([client.listTools(), bound])).tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
      const refused = await Promise.race([client.callTool({ name: 'get_logs', arguments: { platform: 'android', grep: 'tpm(', maxLines: 0 } }), bound]);
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain('not a valid regular expression');
      expect((await Promise.race([client.listTools(), bound])).tools).toHaveLength(TOOL_NAMES.length);
    } catch (e) {
      throw new Error(`${e instanceof Error ? e.message : String(e)} — the built server's stderr: ${stderr}`, { cause: e });
    } finally {
      clearTimeout(timer);
      await client.close();
    }
    expect(await exited, `the built server's stderr: ${stderr}`).toEqual({ code: 0, signal: null });
  });
});
