import type { ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { describe, expect, it } from 'vitest';
import { TOOL_NAMES } from '../helpers/tool-names.js';

/**
 * src/mcp/server.ts is the stdio entry and connects at import, so the only
 * way to test it is the way a client uses it: as a process. Two spawns pin
 * what the entry alone decides — which version it hands the server, that the
 * tools are on the server it connects, and that a signal and the client's
 * stdin EOF each meet the shutdown handlers — and that a user's pattern
 * compiles in the process. Everything a handler does is
 * tests/mcp/tools.test.ts's, in memory; the shutdown policy is
 * tests/mcp/lifecycle.test.ts's.
 *
 * Run from source through the LOCAL tsx loader (a devDependency, resolved
 * from node_modules — no dist, no npx, no network): `node --import tsx` is
 * one process, so the SIGTERM below reaches the server itself rather than a
 * CLI wrapper. The SDK transport gives the child a minimal environment, so
 * vitest's NODE_OPTIONS are not inherited.
 */

const repoFile = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
/** A preload whose referenced timer keeps the process alive, as a tool call in flight would. */
const KEEP_ALIVE = 'data:text/javascript,setInterval(()=>{},1e3)';

describe('the stdio entry (src/mcp/server.ts), as a process', () => {
  // ~0.5 s on an idle machine; the budget is for a loaded one.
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
      // The regression (a87161c): a literal here reported 0.0.1 for every release.
      expect(client.getServerVersion()).toMatchObject({ name: 'averi', version: pkg.version });
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
      // A user's pattern compiles in this process (util/user-regex.ts, which sets V8 flags as it loads: ADR 0048's
      // A206 amendment), refused here before any device is touched, and the server answers on.
      const refused = await client.callTool({
        name: 'get_logs',
        arguments: { platform: 'android', grep: 'tpm(', maxLines: 0 },
      });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain('not a valid regular expression');
      expect((await client.listTools()).tools).toHaveLength(TOOL_NAMES.length);

      // Deliberate private reach (a rename is caught only at runtime): the
      // transport exposes the pid but not the exit, and the exit is the
      // evidence. Handled → code 0, no signal (mcp/lifecycle.ts says why 0);
      // unhandled, Node dies BY the signal → code null, signal 'SIGTERM'.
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

  // The client's own close: stdin EOF first (the SDK's StdioClientTransport
  // sends SIGTERM only 2 s later). The server takes the EOF as a shutdown
  // (mcp/lifecycle.ts#installShutdownHandlers) and exits 0 inside that window.
  // The preloaded timer stands for a server busy at the EOF: without it an idle
  // server would run out of work and exit 0 on its own, handler or not; with
  // it, only the handler ends the process before the client's SIGTERM.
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
