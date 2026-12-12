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
 * Those two run from source through the LOCAL tsx loader (a devDependency,
 * resolved from node_modules — no dist, no npx, no network): `node --import
 * tsx` is one process, so the SIGTERM below reaches the server itself rather
 * than a CLI wrapper. A third spawn starts the entry as a client does, built
 * and under plain node (A209, its describe below). The SDK transport gives
 * each child a minimal environment, so vitest's NODE_OPTIONS are not
 * inherited.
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
      // A user's pattern that does not compile is refused in the server process (util/user-regex.ts) before any device
      // is touched, and the server answers on.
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

/**
 * A209: the tests above run the source under tsx, source maps on; a client runs `node dist/mcp/server.js`, source maps
 * off. What differs between the two shows only there: a module named by its `.ts` file, a file read beside the source,
 * the V8 flags util/user-regex.ts#V8_FLAGS sets at runtime (ADR 0048) in another process. So the built entry is started
 * too, built fresh here rather than read from dist/, which may be stale or missing: the project's own
 * tsconfig.json compiled into a package folder of the run's temporary root (tests/setup/temp-root.ts), package.json
 * copied beside it (util/version.ts reads `../../package.json`), the checkout's node_modules linked in, as
 * scripts/release/pack-smoke.ts lays out the packed one. tsc takes about 1.5 s on an idle machine.
 */
describe('the built stdio entry (package.json\'s bin), as a client starts it (A209)', () => {
  // The node_modules this test resolves from: a worktree may borrow its parent checkout's.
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
    // tsc says its diagnostics on stdout, which execFile's rejection leaves out of its message.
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
    // Bounded under the test's timeout, so a server that never answers is closed here, not left past its folder.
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
    // An idle server ends on stdin's end, handled or not: the exit code is what this asks, never a crash's signal.
    expect(await exited, `the built server's stderr: ${stderr}`).toEqual({ code: 0, signal: null });
  });
});
