import { ExecError } from '../../src/adapters/exec.js';
import { typingExecError } from '../helpers/exec-error.js';
import { noLinkHandler } from '../../src/adapters/ios-link-failure.js';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { spinnerDialog } from '../helpers/bare-presented.js';
import { IDB_SETTLE_CADENCE_MS, IdbEmptyTreeError, IdbNoFrontmostError } from '../../src/adapters/ios-tree-source.js';
import type { Device, Platform, UiNode } from '../../src/adapters/types.js';
import { AdapterRegistry, type AdapterFactory } from '../../src/mcp/registry.js';
import { discoveryOver } from '../../src/adapters/discovery.js';
import { createAveriServer } from '../../src/mcp/tools.js';
import { DEFAULT_FOCUS_DELAY_MS } from '../../src/interact/fill.js';
import { TOOL_CONFIG } from '../../src/mcp/config-policy.js';
import { el, FakeAdapter, hidesKeyboardOn, idbFloatingLabelFake, iosLoginFake, lateTyping, node, resetLayout, screen } from '../helpers/fake.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { boundReads } from '../helpers/terminal-read.js';
import { TOOL_NAMES } from '../helpers/tool-names.js';
import { IDB_TYPEABLE, WDA_TYPEABLE } from '../../src/adapters/ios-typing.js';
import { escapeRegExp } from '../../src/util/regex.js';
import { PROTO_KEY_REFUSED } from '../../src/util/record.js';

/**
 * The MCP layer through its interface: every call here goes client →
 * in-memory transport → the real McpServer → the registered handler, so what
 * is pinned is what an MCP client sees (tool names, response content,
 * `isError`), not how a handler is written. The one seam used is the
 * registry's AdapterFactory; averi.yaml and contract files are real files in
 * a temp dir, passed as `configPath`/`contract` the way a user passes them.
 *
 * Why these and not all 18 tools: each test below is a decision the handler
 * makes that no lower layer can make for it — which ambiguity mode, a
 * settled frame rather than a bare screenshot, when the config is consulted
 * and when its absence or invalidity is tolerated, what is loaded before a
 * device is touched. The one-line delegations (terminate_app, press_key, …)
 * get one call each in the adapter-binding tests below, which pin only that
 * the call succeeds on the bound adapter.
 */

// The one sleep owner (util/sleep.ts) is recorded, not waited on — as in
// tests/verify/capture.test.ts. Yields a macrotask so a deadline loop on
// Date.now still advances and nothing spins.
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

// File reads are COUNTED, never changed: the real readFile answers, and the
// path of every call is kept, so "a tap reads averi.yaml once" (K3) can be
// pinned on the file system rather than on stderr, where the loader's
// once-per-file memo hides a second load.
const reads = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const readFile: typeof real.readFile = ((...args: Parameters<typeof real.readFile>) => {
    reads.paths.push(String(args[0]));
    return real.readFile(...args);
  }) as typeof real.readFile;
  return { ...real, readFile };
});
/** How many times THIS config file was read since the last reset — the exact path the tool was given, not any averi.yaml. */
const configReads = (configPath: string) => reads.paths.filter((p) => p === configPath).length;
/** How many times the .env.averi beside the test's config was read since the last reset. */
const envReads = () => reads.paths.filter((p) => p === join(dir, '.env.averi')).length;

let dir: string;
const closers: (() => Promise<void>)[] = [];
beforeEach(async () => {
  resetSleeps();
  resetLayout();
  dir = await mkdtemp(join(tmpdir(), 'averi-tools-'));
});
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  await rm(dir, { recursive: true, force: true });
});

const booted = (platform: Platform): Device => ({
  id: `${platform}-1`,
  platform,
  name: `${platform} device`,
  osVersion: '1',
  state: 'booted',
});

/**
 * A server built by the module under test, over a registry whose factory
 * hands out the test's fakes, connected to a real SDK client in memory.
 * `factoryCalls` records every adapter the registry asked for and every
 * device listing it made (an entry without a deviceId — the discovery seam)
 * — which is how "no device was touched" is asserted.
 *
 * Without arguments both platforms get a `home()` device, returned as
 * `fakes`; a test that needs a particular screen passes its own.
 */
async function connect(
  fakes: Partial<Record<Platform, FakeAdapter>> = { android: home(), ios: home() },
  version = '0.0.0-test',
) {
  const factoryCalls: { platform: Platform; deviceId?: string; treeSource?: string }[] = [];
  const discovery = discoveryOver(async (platform) => {
    factoryCalls.push({ platform });
    return [booted(platform)];
  });
  const factory: AdapterFactory = (platform, deviceId, opts) => {
    factoryCalls.push({ platform, deviceId, treeSource: opts?.treeSource });
    const fake = fakes[platform];
    if (fake === undefined) throw new Error(`test harness: no ${platform} fake`);
    fake.platform = platform;
    return fake;
  };
  const server = createAveriServer({ registry: new AdapterRegistry({ factory, discovery }), version });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'tools-test', version: '0' });
  await client.connect(clientSide);
  closers.push(async () => {
    await client.close();
    await server.close();
  });

  type Content = { type: string; text?: string; data?: string; mimeType?: string };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Content[];
    return {
      isError: result.isError === true,
      text: content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'),
      /** The text blocks one by one — `text` joins them, which hides where one ends (ui_snapshot's array + note). */
      texts: content.filter((c) => c.type === 'text').map((c) => c.text ?? ''),
      images: content.filter((c) => c.type === 'image').map((c) => Buffer.from(c.data ?? '', 'base64')),
      /** The content blocks IN ORDER, as `[type]` or `[type, mimeType]` — `text` and `images` above lose the order. */
      shape: content.map((c) => (c.mimeType === undefined ? [c.type] : [c.type, c.mimeType])),
    };
  };
  /** The adapters the registry BOUND to a device (probes excluded), in order. */
  const bound = () => factoryCalls.filter((c) => c.deviceId !== undefined);
  return { client, call, factoryCalls, bound, fakes };
}

/** Writes a file into the test's temp dir and returns its absolute path. */
async function file(name: string, content: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
}

const missing = () => join(dir, 'no-such-averi.yaml');
const validConfig = () => file('averi.yaml', VALID_CONFIG);
const invalidConfig = () => file('averi.yaml', INVALID_CONFIG);

const VALID_CONFIG = `
app:
  android: { package: md.bank.app, activity: .MainActivity }
  ios:     { bundleId: md.bank.app }
credentials:
  username: plain-user
environments:
  staging:
    credentials:
      username: staging-user
states:
  home:
    detect: { element: { id: home_root } }
flows:
  touch_home:
    steps:
      - tap: { id: home_root }
`;

/** Present, and not a config: `app` is required. */
const INVALID_CONFIG = 'flows: 12\n';

const homeScreen = (): Record<string, UiNode> => ({
  home: screen(el({ role: 'container', identifier: 'home_root' })),
});
const home = () => new FakeAdapter(homeScreen(), 'home');
/**
 * The home screen with a text of the app's on it: rendered, so a scroll_until on it strokes — the bare `home` is a
 * screen not yet rendered, which no stroke follows (ui-tree/miss.ts#awaitingRender).
 */
const renderedHome = () => new FakeAdapter({ home: screen(el({ role: 'container', identifier: 'home_root' }), el({ role: 'text', label: 'Home' })) }, 'home');

const frame = (tag: string): Buffer => Buffer.from(`frame:${tag}`);

/** Successive screenshots come from a queue; the last one repeats. */
function withFrames(fake: FakeAdapter, frames: Buffer[]): FakeAdapter {
  let i = 0;
  fake.screenshot = async () => {
    const shot = frames[Math.min(i++, frames.length - 1)];
    fake.screenshots.push(shot);
    return shot;
  };
  return fake;
}

describe('the server itself', () => {
  // A sentinel, so this is the pass-through alone. That the ENTRY hands over
  // package.json's version is tests/mcp/server.test.ts's, against the real
  // process.
  it('reports the version it was built with in serverInfo', async () => {
    const { client } = await connect({}, '9.9.9-test');
    expect(client.getServerVersion()).toMatchObject({ name: 'averi', version: '9.9.9-test' });
  });

  it('lists the 18 documented tools — the tool vocabulary', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    expect(TOOL_NAMES).toHaveLength(18);
  });

  // The policy table (mcp/config-policy.ts#TOOL_CONFIG) declares what every
  // config-reading tool reads. A tool given a `configPath` but missing from
  // the table would choose its own loader; one in the table without the
  // argument could not be pointed at a config.
  it('the tools that take a configPath are exactly the ones the config policy table declares', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const taking = tools.filter((t) => 'configPath' in (t.inputSchema.properties ?? {})).map((t) => t.name);
    expect(taking.sort()).toEqual(Object.keys(TOOL_CONFIG).sort());
  });
});

describe('tap and type_text refuse an ambiguous selector', () => {
  it('tap: two interactive matches → an error listing both, and nothing is tapped', async () => {
    const fake = new FakeAdapter(
      {
        s: screen(
          el({ role: 'button', identifier: 'dup', label: 'A' }),
          el({ role: 'button', identifier: 'dup', label: 'B' }),
        ),
      },
      's',
    );
    const { call } = await connect({ android: fake });
    const result = await call('tap', { platform: 'android', selector: 'id:dup', configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Selector matches 2 elements: id:dup');
    expect(result.text).toContain('button id=dup label="A"');
    expect(result.text).toContain('button id=dup label="B"');
    expect(fake.taps).toEqual([]);
  });

  it('type_text: two textfields → an error listing both, nothing focused and nothing typed', async () => {
    const fake = new FakeAdapter(
      {
        s: screen(
          el({ role: 'textfield', identifier: 'field', label: 'User' }),
          el({ role: 'textfield', identifier: 'field', label: 'Password' }),
        ),
      },
      's',
    );
    const { call } = await connect({ android: fake });
    const result = await call('type_text', {
      platform: 'android',
      selector: 'id:field',
      text: 'secret',
      configPath: missing(),
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Selector matches 2 elements: id:field');
    expect(result.text).toContain('textfield id=field label="User"');
    expect(result.text).toContain('textfield id=field label="Password"');
    expect(fake.taps).toEqual([]);
    expect(fake.typed).toEqual([]);
  });
});

describe('screenshot and ensure_state return a SETTLED frame', () => {
  it('screenshot: two differing captures, then a stable pair — the image is the stable one', async () => {
    const fake = withFrames(home(), [frame('a'), frame('b'), frame('c'), frame('c')]);
    const { call } = await connect({ android: fake });
    const result = await call('screenshot', { platform: 'android' });
    expect(result.isError).toBe(false);
    expect(result.images).toEqual([frame('c')]);
    expect(result.shape).toEqual([['image', 'image/png']]); // a settled frame comes alone: no note block
    expect(fake.screenshots).toEqual([frame('a'), frame('b'), frame('c'), frame('c')]);
  });

  it('screenshot: a screen that never settles returns its LAST frame with one note before the image (2026-10-05)', async () => {
    const fake = withFrames(home(), ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(frame));
    const { call } = await connect({ android: fake });
    const result = await call('screenshot', { platform: 'android' });
    expect(result.isError).toBe(false);
    expect(result.shape).toEqual([['text'], ['image', 'image/png']]);
    expect(result.text).toBe('⚠ frame: the screen did not settle: 6 captures, each different from the last, before the stability budget or the deadline ran out — an animation or live content; wait for it to finish or hide the live content and re-run — the last capture is returned as the best available');
    expect(result.images).toEqual([frame('f')]); // 6 captures: the last one
  });

  it('ensure_state: the trace, the health line, and a settled image — not the first capture', async () => {
    const fake = withFrames(home(), [frame('a'), frame('b'), frame('c'), frame('c')]);
    const { call } = await connect({ android: fake });
    const result = await call('ensure_state', {
      platform: 'android',
      state: 'home',
      configPath: await validConfig(),
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('appAlive: true');
    expect(result.images).toEqual([frame('c')]);
    expect(result.shape).toEqual([['text'], ['image', 'image/png']]); // the report first, then the frame
    expect(fake.screenshots).toEqual([frame('a'), frame('b'), frame('c'), frame('c')]);
  });
});

describe('ensure_state and run_flow — the flow tools', () => {
  it('run_flow: runs the named flow and returns its trace with the health line, as text only', async () => {
    const { call, fakes } = await connect();
    const result = await call('run_flow', { platform: 'android', flow: 'touch_home', configPath: await validConfig() });
    expect(result.isError).toBe(false);
    expect(fakes.android!.taps).toEqual(['home_root']);
    expect(result.text).toContain('home_root');
    expect(result.text).toMatch(/\nappAlive: true$/);
    expect(result.text).not.toContain('environment');
    expect(result.shape).toEqual([['text']]);
  });

  // verify takes `platforms`, the other two `platform`; each ignores the other's.
  it.each(['run_flow', 'ensure_state', 'verify'])('%s: the `environment` argument reaches the engine — the trace opens with it', async (tool) => {
    const { call } = await connect();
    const result = await call(tool, {
      platform: 'android',
      platforms: ['android'],
      flow: 'touch_home',
      state: 'home',
      environment: 'staging',
      configPath: await validConfig(),
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('environment staging');
  });

  // The pre-flight (run/preflight.ts#preflight) through the
  // protocol: each engine tool answers isError, naming the environment.
  it.each(['run_flow', 'ensure_state', 'verify'])('%s: an `environment` averi.yaml does not declare is an error naming it', async (tool) => {
    const { call, bound } = await connect();
    const result = await call(tool, {
      platform: 'android',
      platforms: ['android'],
      flow: 'touch_home',
      state: 'home',
      environment: 'nope',
      configPath: await validConfig(),
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Unknown environment "nope"');
    expect(bound()).toEqual([]); // refused before any device
  });

  it.each(['run_flow', 'ensure_state', 'verify'])('%s: a state or flow averi.yaml does not define is an error naming it, before any device', async (tool) => {
    const { call, bound } = await connect();
    const result = await call(tool, {
      platform: 'android',
      platforms: ['android'],
      flow: 'touch_hom',
      state: 'hom',
      configPath: await validConfig(),
    });
    expect(result.isError).toBe(true);
    // run_flow names only its flow and ensure_state only its state; verify takes both, in one refusal.
    if (tool !== 'run_flow') expect(result.text).toContain('Unknown state "hom"');
    if (tool !== 'ensure_state') expect(result.text).toContain('Unknown flow "touch_hom"');
    expect(result.text).toContain('Nothing was run on a device.');
    expect(bound()).toEqual([]);
  });

  // `required` + env (flow/tool-config.ts).
  it.each([
    ['run_flow', 'missing', async () => missing()],
    ['run_flow', 'invalid', invalidConfig],
    ['ensure_state', 'missing', async () => missing()],
    ['ensure_state', 'invalid', invalidConfig],
  ])('%s: a %s averi.yaml is an error naming the file, before any device is bound', async (tool, _name, path) => {
    const { call, bound } = await connect();
    const configPath = await path();
    const result = await call(tool, { platform: 'android', flow: 'touch_home', state: 'home', configPath });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(configPath);
    expect(bound()).toEqual([]);
  });

  it.each(['run_flow', 'ensure_state', 'verify'])('%s: averi.yaml and .env.averi are each read ONCE per call', async (tool) => {
    const { call } = await connect();
    const configPath = await validConfig();
    await file('.env.averi', 'AVERI_TOOLS_TEST=1\n');
    reads.paths.length = 0;
    const result = await call(tool, { platform: 'android', platforms: ['android'], flow: 'touch_home', state: 'home', configPath });
    expect(result.isError).toBe(false);
    expect(configReads(configPath)).toBe(1);
    expect(envReads()).toBe(1);
  });

  /**
   * The `⚠ clearState` line's running count is the SESSION's — the server's,
   * shared by every tool that runs the engine. A module-global count would
   * carry over from one server to the next, so a second server starting at 1
   * is pinned.
   */
  it('the clearState count belongs to the server: its three engine tools share it, both verify legs too, a second server starts at 1', async () => {
    const configPath = await file(
      'averi.yaml',
      VALID_CONFIG.replace(
        'states:\n',
        'states:\n  wiped:\n    detect: { element: { id: login_root } }\n    reach: [wipe]\n',
      ) + '  wipe:\n    steps:\n      - launch: { clearState: true }\n',
    );
    // A device whose wipe lands on the login screen, so `wiped` is reached by its one rung.
    resetLayout();
    const wipeable = () => {
      const fake = new FakeAdapter(
        {
          // Rendered, not bare: a labeled control, so the ladder may run its destructive rung.
          home: screen(el({ role: 'container', identifier: 'home_root' }), el({ role: 'button', label: 'Settings' })),
          login: screen(el({ role: 'container', identifier: 'login_root' }), el({ role: 'button', label: 'Log in' })),
        },
        'home',
      );
      const launch = fake.launch.bind(fake);
      fake.launch = async (appId, opts) => {
        const launched = await launch(appId, opts);
        if (opts?.clearState === true) fake.current = 'login';
        return launched;
      };
      return fake;
    };
    const counts = (text: string) => [...text.matchAll(/\((\d+) this session\)/g)].map((m) => Number(m[1]));
    const first = await connect({ android: wipeable(), ios: wipeable() });
    const ensured = await first.call('ensure_state', { platform: 'android', state: 'wiped', configPath });
    expect(ensured.isError).toBe(false);
    expect(counts(ensured.text)).toEqual([1]);
    const flow = await first.call('run_flow', { platform: 'android', flow: 'wipe', configPath });
    expect(counts(flow.text)).toEqual([2]);
    // Two legs, run concurrently: one wipe each, both counted in the one session.
    const verify = await first.call('verify', { platforms: ['android', 'ios'], flow: 'wipe', configPath });
    expect(counts(verify.text).sort()).toEqual([3, 4]);

    const second = await connect();
    const fresh = await second.call('run_flow', { platform: 'android', flow: 'wipe', configPath });
    expect(counts(fresh.text)).toEqual([1]);
  });

  // launch_app wipes as a flow's launch step does: the one launch
  // (flow/launch.ts) says so and counts the wipe for both.
  it('launch_app { clearState: true } is counted in the same session and replies with the flow\'s ⚠ clearState line', async () => {
    const configPath = await file('averi.yaml', VALID_CONFIG + '  wipe:\n    steps:\n      - launch: { clearState: true }\n');
    const { call } = await connect();
    const direct = await call('launch_app', { platform: 'android', appId: 'md.bank.app', clearState: true, configPath });
    expect(direct.isError).toBe(false);
    expect(direct.text).toBe(
      'Launched md.bank.app/.MainActivity on android (state cleared)\n' +
        '⚠ clearState: app state wiped (data container deleted) — anything the app persisted, ' +
        'a device registration included, is gone (1 this session)',
    );
    const flow = await call('run_flow', { platform: 'android', flow: 'wipe', configPath });
    expect(flow.text).toContain('(2 this session)');
    const again = await call('launch_app', { platform: 'ios', appId: 'md.bank.app', clearState: true, configPath });
    expect(again.text).toMatch(/\(3 this session\)$/);
    // No wipe, no line, no count.
    const warm = await call('launch_app', { platform: 'android', appId: 'md.bank.app', clearState: false, configPath });
    expect(warm.text).toBe('Launched md.bank.app/.MainActivity on android');
    const last = await call('run_flow', { platform: 'android', flow: 'wipe', configPath });
    expect(last.text).toContain('(4 this session)');
  });
});

describe('install_app — which build', () => {
  const installing = async (args: Record<string, unknown>) => {
    const { call, fakes } = await connect();
    const installed: string[] = [];
    fakes.android!.install = async (path: string) => {
      installed.push(path);
    };
    return { result: await call('install_app', { platform: 'android', ...args }), installed };
  };

  it('an explicit path is installed as given, and averi.yaml is never read — an INVALID one beside it is no error', async () => {
    const { result, installed } = await installing({ path: '/builds/explicit.apk', configPath: await invalidConfig() });
    expect(result.isError).toBe(false);
    expect(installed).toEqual(['/builds/explicit.apk']);
    expect(result.text).toBe('Installed /builds/explicit.apk on android');
  });

  it('an explicit path wins over the build averi.yaml names', async () => {
    const configPath = await file('averi.yaml', 'app:\n  android: { package: md.bank.app, apk: build/app.apk }\n');
    const { installed } = await installing({ path: '/builds/explicit.apk', configPath });
    expect(installed).toEqual(['/builds/explicit.apk']);
  });

  it("no path → averi.yaml's build, resolved against the config's own directory", async () => {
    const configPath = await file('averi.yaml', 'app:\n  android: { package: md.bank.app, apk: build/app.apk }\n');
    const { result, installed } = await installing({ configPath });
    expect(result.isError).toBe(false);
    expect(installed).toEqual([join(dir, 'build', 'app.apk')]);
    expect(result.text).toBe(`Installed ${join(dir, 'build', 'app.apk')} on android`);
  });

  it('no path and no build in averi.yaml → an error naming the missing key, nothing installed', async () => {
    const { result, installed } = await installing({ configPath: await validConfig() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('No path given and averi.yaml has no app.android build path');
    expect(installed).toEqual([]);
  });

  // `required` (flow/tool-config.ts): without a path the config is the only
  // source of the build, so neither a missing nor a broken one can be passed over.
  it.each([
    ['missing', async () => missing()],
    ['invalid', invalidConfig],
  ])('no path and a %s averi.yaml → an error naming the file, nothing installed', async (_name, path) => {
    const configPath = await path();
    const { result, installed } = await installing({ configPath });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(configPath);
    expect(installed).toEqual([]);
  });

  it('no path: averi.yaml is read once, and .env.averi beside it not at all — a build path needs no credentials', async () => {
    const configPath = await file('averi.yaml', 'app:\n  android: { package: md.bank.app, apk: build/app.apk }\n');
    await file('.env.averi', 'AVERI_TOOLS_TEST=1\n');
    reads.paths.length = 0;
    const { result } = await installing({ configPath });
    expect(result.isError).toBe(false);
    expect(configReads(configPath)).toBe(1);
    expect(envReads()).toBe(0);
  });
});

describe('launch_app — the entry activity', () => {
  const launch = async (
    args: Record<string, unknown>,
    { platform = 'android', configPath }: { platform?: Platform; configPath?: string } = {},
  ) => {
    const { call, fakes } = await connect();
    const result = await call('launch_app', { platform, configPath: configPath ?? (await validConfig()), ...args });
    expect(result.isError).toBe(false);
    return { launches: fakes[platform]!.launches, text: result.text };
  };

  it("android, no activity, averi.yaml describes this package → its activity, named in the response", async () => {
    const { launches, text } = await launch({ appId: 'md.bank.app' });
    expect(launches).toEqual([{ appId: 'md.bank.app', clearState: undefined, activity: '.MainActivity', intent: undefined }]);
    expect(text).toBe('Launched md.bank.app/.MainActivity on android');
  });

  it('another package → no activity: the config describes a different app', async () => {
    const { launches, text } = await launch({ appId: 'com.other.app' });
    expect(launches).toEqual([{ appId: 'com.other.app', clearState: undefined, activity: undefined, intent: undefined }]);
    expect(text).toBe('Launched com.other.app on android');
  });

  it('an explicit activity wins over the config', async () => {
    const { launches } = await launch({ appId: 'md.bank.app', activity: '.ShareActivity' });
    expect(launches[0].activity).toBe('.ShareActivity');
  });

  // A JSON `"__proto__"` key is an own key of the parsed arguments, which zod's record would leave out: the launch
  // would go without the extra the caller sent. The key is refused naming its path instead, and nothing is launched.
  it('an intent extra keyed __proto__ is an argument error naming its path, and nothing is launched', async () => {
    const { call, fakes } = await connect();
    const extras = JSON.parse('{"__proto__": "v", "k": "w"}') as Record<string, string>;
    const result = await call('launch_app', { platform: 'android', appId: 'md.bank.app', configPath: await validConfig(), intent: { extras } });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Invalid arguments for tool launch_app');
    expect(result.text).toMatch(/"path": \[\s*"intent",\s*"extras",\s*"__proto__"\s*\]/);
    expect(result.text).toContain(PROTO_KEY_REFUSED);
    expect(fakes.android!.launches).toEqual([]);
  });

  it('an intent alone suppresses the fallback: the launch carries the intent and no activity', async () => {
    const intent = { action: 'android.intent.action.SEND' };
    const { launches } = await launch({ appId: 'md.bank.app', intent });
    expect(launches).toEqual([{ appId: 'md.bank.app', clearState: undefined, activity: undefined, intent }]);
  });

  // One rule for both ways of launching: what is pinned is that the adapter
  // cannot tell the two callers apart, in any of the four cases — not what
  // either hands over (the tests above and tests/flow/engine.test.ts "launch
  // step" own that).
  it.each([
    ['neither', {}, '.MainActivity'],
    ['an activity', { activity: '.ShareActivity' }, '.ShareActivity'],
    ['an intent', { intent: { action: 'android.intent.action.SEND', mimeType: 'text/plain' } }, undefined],
    ['both', { activity: '.ShareActivity', intent: { action: 'android.intent.action.SEND' } }, '.ShareActivity'],
  ])('a flow launch step and launch_app hand the adapter the same launch for %s', async (_name, entry, activity) => {
    const configPath = await file(
      'averi.yaml',
      `app:\n  android: { package: md.bank.app, activity: .MainActivity }\nflows:\n  enter:\n    steps:\n      - launch: ${JSON.stringify(entry)}\n`,
    );
    const viaTool = await connect();
    expect((await viaTool.call('launch_app', { platform: 'android', appId: 'md.bank.app', configPath, ...entry })).isError).toBe(false);
    const viaFlow = await connect();
    expect((await viaFlow.call('run_flow', { platform: 'android', flow: 'enter', configPath })).isError).toBe(false);

    const [byTool] = viaTool.fakes.android!.launches;
    expect(viaFlow.fakes.android!.launches).toEqual([byTool]);
    expect(byTool).toEqual({ appId: 'md.bank.app', ...entry, activity });
  });

  // What the adapter's launch says (AppHolder's `unknown` — iOS's foreground
  // wait, adapters/ios-foreground.ts) reaches the reply.
  it("the launch's note reaches the reply as a ⚠ line; a launch with none replies with the one line", async () => {
    const ios = home();
    ios.launchDetail = '3 s after launching md.bank.app, the UI tree was still the app labelled "Contacts"';
    const { call } = await connect({ ios });
    const result = await call('launch_app', { platform: 'ios', appId: 'md.bank.app', configPath: await validConfig() });
    expect(result.isError).toBe(false);
    expect(result.text).toBe('Launched md.bank.app on ios\n⚠ 3 s after launching md.bank.app, the UI tree was still the app labelled "Contacts"');
    const { text } = await launch({ appId: 'md.bank.app' }, { platform: 'ios' });
    expect(text).toBe('Launched md.bank.app on ios');
  });

  it("a WebDriverAgent launch's note (D48) reaches the reply as its ⚠ line, verbatim", async () => {
    const ios = home();
    ios.launchDetail =
      "3 s after launching md.bank.app, WebDriverAgent still read com.apple.MobileAddressBook as the active app — a ui_snapshot now reads that app's tree, on which an absent check passes. Read again; if it repeats, take a screenshot";
    const { call } = await connect({ ios });
    const result = await call('launch_app', { platform: 'ios', appId: 'md.bank.app', configPath: await validConfig() });
    expect(result.text).toBe(`Launched md.bank.app on ios\n⚠ ${ios.launchDetail}`);
  });

  // D49a: open_deep_link hands the iOS adapter the project's app — a link to its own scheme waits until it
  // is in front (adapters/ios.ts#openDeepLink) — and the adapter's note reaches the reply as launch_app's does.
  it("open_deep_link on ios hands the adapter averi.yaml's bundle id, and the link's note reaches the reply as its ⚠ line", async () => {
    const ios = home();
    ios.deepLinkAnswer = { holder: 'unknown', wait: 'not-asked', app: 'md.bank.app' };
    const { call } = await connect({ ios });
    const result = await call('open_deep_link', { platform: 'ios', url: 'bank://home', configPath: await validConfig() });
    expect(result.isError).toBe(false);
    expect(result.text).toBe(
      'Opened bank://home on ios\n⚠ whether md.bank.app came forward after the link was not checked (WebDriverAgent is ' +
        'not running yet) — if iOS asks "Open in “…”?", answer it (a screenshot shows it)',
    );
    expect(ios.deepLinks).toEqual([{ url: 'bank://home', opts: { appId: 'md.bank.app' } }]);
  });

  it('open_deep_link with no note replies with the one line; without averi.yaml, and on android, no app is handed over', async () => {
    const ios = home();
    const android = home();
    const { call } = await connect({ ios, android });
    expect((await call('open_deep_link', { platform: 'ios', url: 'bank://home', configPath: missing() })).text).toBe('Opened bank://home on ios');
    expect((await call('open_deep_link', { platform: 'android', url: 'bank://home', configPath: await validConfig() })).text).toBe(
      'Opened bank://home on android',
    );
    expect(ios.deepLinks).toEqual([{ url: 'bank://home', opts: {} }]);
    expect(android.deepLinks).toEqual([{ url: 'bank://home', opts: {} }]);
  });

  it('ios never gets an activity from the config', async () => {
    const { launches } = await launch({ appId: 'md.bank.app' }, { platform: 'ios' });
    expect(launches[0].activity).toBeUndefined();
  });

  it('no averi.yaml → launches without an activity instead of failing (`optional`)', async () => {
    const { launches } = await launch({ appId: 'md.bank.app' }, { configPath: missing() });
    expect(launches).toHaveLength(1);
    expect(launches[0].activity).toBeUndefined();
  });

  // A catch-all launching here without the activity would start — on a debug
  // build bundling LeakCanary — the wrong app, silently.
  it('android, nothing named, an INVALID averi.yaml → an error naming the file, nothing launched, no device bound', async () => {
    const { call, fakes, bound } = await connect();
    const configPath = await invalidConfig();
    const result = await call('launch_app', { platform: 'android', appId: 'md.bank.app', configPath });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(configPath);
    expect(fakes.android!.launches).toEqual([]);
    expect(bound()).toEqual([]);
  });

  // The same broken file beside a call that would use nothing from it: not read. (iOS reads it for the tree source,
  // D41 — its own describe below.)
  it.each([
    ['android, an activity named', 'android', { activity: '.ShareActivity' }],
    ['android, an intent given', 'android', { intent: { action: 'android.intent.action.SEND' } }],
  ] as const)('%s → the invalid averi.yaml is not read, and the launch goes ahead', async (_name, platform, entry) => {
    const configPath = await invalidConfig();
    reads.paths.length = 0;
    const { launches } = await launch({ appId: 'md.bank.app', ...entry }, { platform, configPath });
    expect(launches).toHaveLength(1);
    expect(configReads(configPath)).toBe(0);
  });

  it('the fallback reads averi.yaml once, and .env.averi not at all — an activity needs no credentials', async () => {
    const configPath = await validConfig();
    await file('.env.averi', 'AVERI_TOOLS_TEST=1\n');
    reads.paths.length = 0;
    const { launches } = await launch({ appId: 'md.bank.app' }, { configPath });
    expect(launches[0].activity).toBe('.MainActivity');
    expect(configReads(configPath)).toBe(1);
    expect(envReads()).toBe(0);
  });
});

// docs/bugs/2026-10-07-ios-fill-empty-value-fails-in-idb.md: `text: ""` is a
// legal call on both of the tool's paths — with a selector it is a clear
// alone or a focus without typing; without one it is a no-op — and the
// handler hands the "" to the adapter on both, which is why the guard lives
// in IosAdapter.typeText (idb refuses `ui text ''`) and not in fillField:
// a fill-only skip would have left the selector-less path throwing idb's
// bare error. Pinned here: the response, and that "" reaches the adapter.
describe('what a failed host command replies (D70, D65; ADR 0043): the tools quote the error, no tool words it', () => {
  it('type_text: a crash, its one line, no frame, no home, no typed text', async () => {
    const ios = home();
    ios.typeText = async () => {
      throw typingExecError('idb', ['ui', 'text', '--udid', 'U', '--', 'hunter2'], [5], 1, '2026-10-19 05:39:32,796 [ERROR] - root - Exception thrown in main\nTraceback (most recent call last):\n  File "/Users/me/.local/idb/main.py", line 313, in gen_main\nException: gone\n');
    };
    const { call } = await connect({ ios });
    const result = await call('type_text', { platform: 'ios', text: 'hunter2', configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      'Command failed (exit 1): idb ui text --udid U -- <typed text>\nidb crashed: Exception: gone (Python traceback left out: run the command by hand, with the real text and paths, to see it)',
    );
  });

  it('open_deep_link on ios: no app handles the scheme, an error that says so', async () => {
    const ios = home();
    const stderr = '(domain=LSApplicationWorkspaceErrorDomain, code=115)\n';
    ios.openDeepLink = async (url) => {
      throw noLinkHandler(new ExecError({ command: `xcrun simctl openurl U ${url}`, exitCode: 115, stderr }), url);
    };
    const { call } = await connect({ ios });
    const result = await call('open_deep_link', { platform: 'ios', url: 'tel:+421900123456', configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "No app on this simulator handles tel: links, so nothing opened (simctl openurl: LSApplicationWorkspaceErrorDomain, code 115). A link to an app's own scheme needs that app installed.",
    );
  });

  it("an ordinary failure, argv and stderr, is exec's bytes", async () => {
    const android = home();
    android.tap = async () => {
      throw new ExecError({ command: 'adb -s emulator-9998 shell input tap 1 2', exitCode: 1, stderr: "adb: device 'emulator-9998' not found\n" });
    };
    const { call } = await connect({ android });
    const result = await call('tap', { platform: 'android', x: 1, y: 2, configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toBe("Command failed (exit 1): adb -s emulator-9998 shell input tap 1 2\nadb: device 'emulator-9998' not found");
  });
});

describe('type_text with an empty text', () => {
  const form = () => new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'amount_input', value: '2.50' })) }, 'form');

  it('without a selector: the adapter is handed "", and the response counts 0 characters', async () => {
    const fake = form();
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', { platform: 'ios', text: '', configPath: missing() });
    expect(result.isError).toBe(false);
    expect(result.text).toBe('Typed 0 characters');
    expect(fake.typed).toEqual(['']);
    expect(fake.taps).toEqual([]);
  });

  it('without a selector, one character is `Typed 1 character`', async () => {
    const { call } = await connect({ ios: form() });
    expect((await call('type_text', { platform: 'ios', text: 'x', configPath: missing() })).text).toBe('Typed 1 character');
  });

  it('with a selector and clear: the field is focused and cleared, the "" handed over, and the response says so', async () => {
    const fake = form();
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', { platform: 'ios', selector: 'id:amount_input', text: '', clear: true, configPath: missing() });
    expect(result.isError).toBe(false);
    expect(result.text).toBe('Filled id:amount_input (0 characters, cleared 4 characters first)');
    expect(fake.taps).toEqual(['amount_input']);
    expect(fake.deletes).toEqual([4]);
    expect(fake.typed).toEqual(['']); // deliberate: the "" reaches the adapter, whose contract makes it a no-op — fillField adds no second guard
    expect(fake.focused?.value ?? '').toBe(''); // the fake appends the "" to a cleared (null) field: nothing held
  });
});

// docs/bugs/2026-10-08-ios-fill-unverified-reports-filled-and-cleared.md:
// the measured reply was `Filled text:"IBAN*" (22 characters, cleared first)`
// with nothing cleared and nothing typed.
describe('type_text on the measured iOS idb floating label (2026-10-08)', () => {
  it('a floated label: "Typed … — NOT verified", no "cleared", and a ⚠ line naming the input', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', { platform: 'ios', selector: 'text:"IBAN*"', text: 'DE89370400440532013000', clear: true, configPath: missing() });
    expect(result.isError).toBe(false);
    expect(result.text).toBe(
      'Typed 22 characters into text:"IBAN*" — NOT verified: the matched node exposes no value (role text); ' +
        "clear sent no delete — a role text node's length is not the field's\n" +
        '⚠ the matched node is role text, not a textfield — typing goes wherever the focus tap left the focus; ' +
        'the nearest input is textfield id:"TextFieldWithComponentStyle" at 26,366 350x30 — ' +
        'select the input itself (role:textfield with its id:, or its current value: when inputs share an id)',
    );
    expect(fake.deletes).toEqual([]);
  });

  it('an empty text with clear on the label (the documented way to empty a field) is NOT verified, not "Filled … (0 characters)"', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', { platform: 'ios', selector: 'text:"IBAN*"', text: '', clear: true, configPath: missing() });
    expect(result.text.split('\n')[0]).toBe(
      "Focused text:\"IBAN*\" — NOT verified: clear sent no delete — a role text node's length is not the field's",
    );
    expect(result.text).toContain('⚠ the matched node is role text, not a textfield — nothing was deleted');
    expect(fake.deletes).toEqual([]);
  });

  it('the input itself by its old value: "Filled", verified, with the characters it cleared', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', {
      platform: 'ios',
      selector: 'role:textfield value:"XX12345"',
      text: 'DE89370400440532013000',
      clear: true,
      configPath: missing(),
    });
    expect(result.text).toBe('Filled role:textfield value:"XX12345" (22 characters, cleared 7 characters first)');
  });

  // iOS device check (2026-10-08, re-run at e9e6509): the screen's id set
  // changed during typing (`iban_input_error` went, `iban_notice` came), the
  // identity fallback rightly refused, and the reply blamed the textfield
  // for exposing no value although it held the typed text.
  it('the screen changes while typing: "the field could not be found again", not "exposes no value", and no ⚠', async () => {
    const fake = idbFloatingLabelFake('IBAN*', 'XX12345');
    const children = () => fake.live().children;
    children().push(node({ role: 'text', identifier: 'iban_input_error', rect: { x: 26, y: 400, width: 350, height: 15 } }));
    const origType = fake.typeText.bind(fake);
    fake.typeText = async (text: string) => {
      await origType(text);
      children().splice(-1, 1, node({ role: 'text', identifier: 'iban_notice', rect: { x: 26, y: 400, width: 350, height: 15 } }));
    };
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', {
      platform: 'ios',
      selector: 'role:textfield value:"XX12345"',
      text: 'DE89370400440532013000',
      clear: true,
      configPath: missing(),
    });
    expect(result.text).toBe(
      'Typed 22 characters into role:textfield value:"XX12345" (cleared 7 characters first) — ' +
        'NOT verified: the field could not be found again (the screen changed while typing)',
    );
  });
});

// interact/type-text.ts: the device check saw the tool's selector tap go out
// before the Android adapter refused a tab. The refusal comes first, on both
// platforms, with or without a selector.
describe('type_text refuses a control character before anything is sent', () => {
  const form = () => new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'amount_input', value: '2.50' })) }, 'form');

  for (const p of ['android', 'ios'] as const) {
    it(`${p}, with a selector and clear: no tap, no clear, nothing typed`, async () => {
      const fake = form();
      fake.platform = p;
      const { call } = await connect({ [p]: fake });
      const result = await call('type_text', { platform: p, selector: 'id:amount_input', text: 'tab\there', clear: true, configPath: missing() });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('cannot type U+0009');
      expect(result.text).toContain('there is no tab key');
      expect(result.text).not.toContain("pressKey('enter')"); // ENTER is a newline's and a return's remedy only
      expect(fake.taps).toEqual([]);
      expect(fake.deletes).toEqual([]);
      expect(fake.typed).toEqual([]);
    });

    it(`${p}, without a selector: nothing typed`, async () => {
      const fake = form();
      fake.platform = p;
      const { call } = await connect({ [p]: fake });
      const result = await call('type_text', { platform: p, text: 'x\x1by', configPath: missing() });
      expect(result.isError).toBe(true);
      expect(result.text).toContain('cannot type U+001B');
      expect(fake.typed).toEqual([]);
    });
  }
});

// D43a (docs/adr/0037-a-value-the-adapter-cannot-type-is-refused-before-any-device-call.md): a character the adapter
// cannot type is refused where a control character is — before the selector's tap, the clear, or any typing.
describe('type_text refuses a character the adapter cannot type before anything is sent', () => {
  const form = () => new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'amount_input', value: '2.50' })) }, 'form');

  for (const p of ['android', 'ios'] as const) {
    it(`${p}, with a selector and clear: no tap, no clear, nothing typed; the message names the character, never the value`, async () => {
      const fake = form();
      fake.platform = p;
      const { call } = await connect({ [p]: fake });
      const result = await call('type_text', { platform: p, selector: 'id:amount_input', text: 'heslo-Š-123', clear: true, configPath: missing() });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("cannot type U+0160 'Š'");
      expect(result.text).toContain('Refused before anything was sent');
      expect(result.text).not.toContain('heslo');
      expect(fake.taps).toEqual([]);
      expect(fake.deletes).toEqual([]);
      expect(fake.typed).toEqual([]);
    });

    it(`${p}, without a selector: nothing typed`, async () => {
      const fake = form();
      fake.platform = p;
      const { call } = await connect({ [p]: fake });
      const result = await call('type_text', { platform: p, text: 'O’Brien', configPath: missing() });
      expect(result.isError).toBe(true);
      expect(result.text).toContain("cannot type U+2019 '’'");
      expect(fake.typed).toEqual([]);
    });
  }
});

// D43 (ADR 0037's D43 amendment): an iOS adapter over WDA's source declares WDA_TYPEABLE — type_text types `Šťastný` and
// `O’Brien` there, with and without a selector; over idb's source the refusal stays, naming the WDA tree source.
describe('type_text with non-ASCII on iOS: typed over WDA\'s set, refused over idb\'s with the remedy', () => {
  const form = () => {
    const fake = new FakeAdapter({ form: screen(el({ role: 'textfield', identifier: 'amount_input', value: '' })) }, 'form');
    fake.platform = 'ios';
    return fake;
  };

  it('WDA, with a selector: typed and verified', async () => {
    const fake = form();
    fake.typeable = WDA_TYPEABLE;
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', { platform: 'ios', selector: 'id:amount_input', text: 'Jan Šťastný', configPath: missing() });
    expect(result.isError).toBe(false);
    expect(result.text).toBe('Filled id:amount_input (11 characters)');
    expect(fake.typed).toEqual(['Jan Šťastný']);
  });

  it('WDA, without a selector: typed into the focused field', async () => {
    const fake = form();
    fake.typeable = WDA_TYPEABLE;
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', { platform: 'ios', text: 'O’Brien', configPath: missing() });
    expect(result.isError).toBe(false);
    expect(fake.typed).toEqual(['O’Brien']);
  });

  it('idb: refused before anything was sent, naming WebDriverAgent as the tree source (`auto` or `wda`) as the way', async () => {
    const fake = form();
    fake.typeable = IDB_TYPEABLE;
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', { platform: 'ios', selector: 'id:amount_input', text: 'Jan Šťastný', configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("cannot type U+0160 'Š'");
    expect(result.text).toContain('A project whose tree source is WebDriverAgent types it (`ios.treeSource: auto`, the default, once WebDriverAgent comes up, or `wda`; ADR 0037)');
    expect(fake.taps).toEqual([]);
    expect(fake.typed).toEqual([]);
  });
});

describe('the config-optional tree tools (ui_snapshot, tap, type_text, scroll_until — and assert on ios)', () => {
  const snapshot = async (platform: Platform, configPath: string) => {
    const harness = await connect();
    const result = await harness.call('ui_snapshot', { platform, filter: 'id:home_root', configPath });
    return { result, bound: harness.bound() };
  };

  it('android: a present-but-INVALID averi.yaml is not even read — the call works', async () => {
    const { result } = await snapshot('android', await invalidConfig());
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toMatchObject([{ identifier: 'home_root' }]);
  });

  it('ios: the same invalid averi.yaml fails the call loudly, naming the file, before a device is bound', async () => {
    const configPath = await invalidConfig();
    const { result, bound } = await snapshot('ios', configPath);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(configPath);
    expect(bound).toEqual([]);
  });

  // 2026-10-06 (docs/bugs/2026-10-06-ui-snapshot-empty-right-after-launch.md):
  // `ui_snapshot { filter: role:button }` 2 s after launch_app returned `[]`
  // on a PIN screen with ten buttons. The array stays as it was — a parser
  // reading the first text block sees exactly what it saw before — and a
  // no-match or a bare tree gains a SECOND text block, the screenshot
  // tool's unsettled-note mechanism. The wording's rule is pinned in
  // tool-text.test.ts against the real tree-source shapes; here: the blocks.
  const pin = () =>
    new FakeAdapter({ pin: screen(el({ role: 'button', label: 'Forgot PIN?' }), el({ role: 'text', label: 'Enter your PIN' })) }, 'pin');
  /** idb for an app with no accessible elements yet: the synthetic root alone. */
  const launching = () => new FakeAdapter({ launching: node({ role: 'container', rect: { x: 0, y: 0, width: 0, height: 0 } }) }, 'launching');

  it('ui_snapshot: a filter that matches returns the array ALONE, byte-identical to before', async () => {
    const { call } = await connect();
    const result = await call('ui_snapshot', { platform: 'android', filter: 'id:home_root' });
    expect(result.isError).toBe(false);
    expect(result.shape).toEqual([['text']]);
    expect(result.texts[0]).toBe(
      JSON.stringify([{ role: 'container', label: null, identifier: 'home_root', value: null, rect: { x: 0, y: 20, width: 100, height: 10 } }], null, 2),
    );
  });

  it('ui_snapshot prints the mark of a presented layer\'s element (an alert WDA types `Alert`), as it prints `hidden`, so a device tree carries it', async () => {
    const alert = node({ role: 'container', label: 'Leave the form', rect: { x: 41, y: 365, width: 320, height: 172 }, presentation: 'alert', children: [node({ role: 'button', label: 'Leave', rect: { x: 205, y: 473, width: 140, height: 48 } })] });
    const { call } = await connect({ ios: new FakeAdapter({ alert: node({ role: 'container', rect: { x: 0, y: 0, width: 402, height: 874 }, children: [alert] }) }, 'alert'), android: home() });
    const result = await call('ui_snapshot', { platform: 'ios', filter: 'label:"Leave the form"', configPath: missing() });
    expect(result.texts[0]).toContain('"presentation": "alert"');
  });

  it('ui_snapshot prints the root\'s word that its source judged presented layers, and a layer marked "screen"', async () => {
    const sheet = node({ role: 'container', rect: { x: 0, y: 0, width: 402, height: 874 }, presentation: 'screen', children: [node({ role: 'button', label: 'Cancel', rect: { x: 16, y: 72, width: 70, height: 36 } })] });
    const root = node({ role: 'container', rect: { x: 0, y: 0, width: 402, height: 874 }, presentationsJudged: true, children: [node({ role: 'container', rect: { x: 0, y: 0, width: 402, height: 874 } }), sheet] });
    const { call } = await connect({ ios: new FakeAdapter({ sheet: root }, 'sheet'), android: home() });
    const result = await call('ui_snapshot', { platform: 'ios', configPath: missing() });
    expect(result.texts[0]).toContain('"presentationsJudged": true');
    expect(result.texts[0]).toContain('"presentation": "screen"');
  });

  it('ui_snapshot prints "secure": true on a secure input and nothing on a plain one — `false` is the fill\'s, not the agent\'s', async () => {
    const form = node({
      role: 'container',
      rect: { x: 0, y: 0, width: 1080, height: 2220 },
      children: [
        node({ role: 'textfield', identifier: 'pin', rect: { x: 0, y: 100, width: 1080, height: 120 }, secure: true }),
        node({ role: 'textfield', identifier: 'name', rect: { x: 0, y: 300, width: 1080, height: 120 }, secure: false }),
      ],
    });
    const { call } = await connect({ android: new FakeAdapter({ form }, 'form'), ios: home() });
    const full = await call('ui_snapshot', { platform: 'android' });
    expect(full.texts[0]).toContain('"secure": true');
    expect(full.texts[0]).not.toContain('"secure": false');
    const filtered = await call('ui_snapshot', { platform: 'android', filter: 'role:textfield' });
    expect(JSON.parse(filtered.texts[0])).toEqual([
      expect.objectContaining({ identifier: 'pin', secure: true }),
      expect.not.objectContaining({ secure: expect.anything() }),
    ]);
  });

  describe("ui_snapshot prints an input's reading masked in part as bullets, its length kept (ADR 0043, A157)", () => {
    // Android's show-the-last-character password field: the value `•••••t`, and the same text as the label of an
    // EditText with no content-desc (android-tree-dialect.ts#normalizeNode).
    const field = (over: Partial<UiNode>) => node({ role: 'textfield', label: '•••••t', value: '•••••t', rect: { x: 0, y: 100, width: 1080, height: 120 }, ...over });
    const read = async (tree: UiNode, filter?: string) => {
      const { call } = await connect({ android: new FakeAdapter({ s: tree }, 's'), ios: home() });
      return (await call('ui_snapshot', { platform: 'android', ...(filter !== undefined && { filter }) })).texts;
    };
    const form = (...children: UiNode[]) => node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children });

    it('a secure input, or one whose source says nothing, prints its value and the label that repeats it all bullets', async () => {
      for (const over of [{ identifier: 'pin', secure: true }, { identifier: 'pin' }]) {
        const [json] = await read(form(field(over)));
        expect(json).not.toContain('•t');
        expect(JSON.parse(json).children[0]).toEqual(expect.objectContaining({ label: '••••••', value: '••••••' }));
      }
    });

    it('a ● kept as it is, every other character a •, one for one (UTF-16 units, as Android masks)', async () => {
      const [json] = await read(form(field({ label: null, value: '●●a😀', secure: true })));
      expect(JSON.parse(json).children[0].value).toBe('●●•••');
    });

    it("quotes what is no reading masked in part: an input said plain, a whole mask (∙ a mask's too, masked-value.ts#isMaskedValue), a bullet outside an input, a plain input's text", async () => {
      const tree = form(
        field({ identifier: 'plain', secure: false }),
        field({ identifier: 'mask', label: null, value: '••∙∙', secure: true }),
        node({ role: 'text', identifier: 'card', label: 'Visa •••• 4321', rect: { x: 0, y: 300, width: 1080, height: 60 } }),
        field({ identifier: 'name', label: 'Jan', value: 'Jan', secure: false }),
      );
      const printed = JSON.parse((await read(tree))[0]).children as UiNode[];
      expect(printed.map((n) => [n.label, n.value])).toEqual([['•••••t', '•••••t'], [null, '••∙∙'], ['Visa •••• 4321', null], ['Jan', 'Jan']]);
    });

    it('filter matches the printed form, so it cannot probe the hidden characters: value:"•••••t" and value~"t$" match nothing', async () => {
      const tree = form(field({ identifier: 'pin', secure: true }));
      for (const filter of ['value:"•••••t"', 'value~"t$"', 'text~"t"', 'label:"•••••t"']) expect((await read(tree, filter))[0]).toBe('[]');
      const [json] = await read(tree, 'value:"••••••"');
      expect(JSON.parse(json)).toEqual([expect.objectContaining({ identifier: 'pin', label: '••••••', value: '••••••' })]);
    });
  });

  describe("ui_snapshot prints a secure input's reading with no bullet as bullets, and says so beneath (ADR 0043, A189)", () => {
    // The lab's views-password-reveal (A163): a hidden Material password field is dumped `password="true"` over its
    // plain text, and an empty one over its hint; neither has a content-desc, so the label repeats the text.
    const rect = { x: 0, y: 100, width: 1080, height: 120 };
    const field = (identifier: string, text: string, secure: boolean) => node({ role: 'textfield', identifier, label: text, value: text, secure, rect });
    const tree = node({ role: 'container', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [field('hidden', 'Secret42', true), field('empty', 'Password', true), field('shown', 'Secret42', false)] });
    const read = async (filter?: string) => {
      const { call } = await connect({ android: new FakeAdapter({ s: tree }, 's'), ios: home() });
      return (await call('ui_snapshot', { platform: 'android', ...(filter !== undefined && { filter }) })).texts;
    };
    const LINE = (id: string) =>
      `textfield id:${id} (0,100 1080x120): secure but read with no bullet, so printed as 8 bullets — an empty field reads its hint this way ` +
      "(a classic Android EditText; idb its placeholder), so 8 may be the hint's length rather than a typed one";

    it('the hidden text and the empty field\'s hint alike, label and value, each a line of the note; a field said plain as read', async () => {
      const [json, note] = await read();
      expect(JSON.parse(json).children.map((n: UiNode) => [n.identifier, n.label, n.value])).toEqual([
        ['hidden', '••••••••', '••••••••'],
        ['empty', '••••••••', '••••••••'],
        ['shown', 'Secret42', 'Secret42'],
      ]);
      expect(note).toBe([LINE('hidden'), LINE('empty')].join('\n'));
    });

    it('the filter matches the printed field, and the note lists only the fields the JSON shows', async () => {
      expect(await read('id:hidden value:"Secret42"')).toEqual(['[]', '0 matches for id:hidden value:"Secret42" in a tree of 4 nodes (roles: textfield ×3, container ×1)']);
      const [json, note] = await read('value:"••••••••" id:hidden');
      expect(JSON.parse(json)).toEqual([expect.objectContaining({ identifier: 'hidden', value: '••••••••' })]);
      expect(note).toBe(LINE('hidden'));
      expect((await read('id:shown'))[1]).toBeUndefined();
    });
  });

  it("ui_snapshot prints no `frameworkId` — screen identity's mark (types.ts#UiNode.frameworkId), not the agent's: the snapshot reads as before it", async () => {
    const plain = node({ role: 'container', identifier: 'content', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [node({ role: 'button', identifier: 'ok', rect: { x: 0, y: 100, width: 1080, height: 120 } })] });
    const marked = { ...plain, frameworkId: true as const };
    const read = async (tree: UiNode, filter?: string) => {
      const { call } = await connect({ android: new FakeAdapter({ s: tree }, 's'), ios: home() });
      return (await call('ui_snapshot', { platform: 'android', ...(filter !== undefined && { filter }) })).texts[0];
    };
    expect(await read(marked)).toBe(await read(plain));
    expect(await read(marked)).not.toContain('frameworkId');
    expect(await read(marked, 'id:content')).not.toContain('frameworkId');
  });

  it("ui_snapshot prints no `maskChar` — the placeholder rule's mark (types.ts#UiNode.maskChar), not the agent's: the snapshot reads as before it", async () => {
    const plain = node({ role: 'container', identifier: 'content', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [node({ role: 'button', identifier: 'ok', rect: { x: 0, y: 100, width: 1080, height: 120 } })] });
    const marked = { ...plain, maskChar: '•' };
    const read = async (tree: UiNode, filter?: string) => {
      const { call } = await connect({ android: new FakeAdapter({ s: tree }, 's'), ios: home() });
      return (await call('ui_snapshot', { platform: 'android', ...(filter !== undefined && { filter }) })).texts[0];
    };
    expect(await read(marked)).toBe(await read(plain));
    expect(await read(marked)).not.toContain('maskChar');
    expect(await read(marked, 'id:content')).not.toContain('maskChar');
  });

  it.each([true, false])("ui_snapshot prints no `sourceVisible` or `sourceAccessible`, draw order's evidence (types.ts#UiNode.sourceVisible): %s", async (sourceVisible) => {
    const plain = node({ role: 'container', identifier: 'content', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [node({ role: 'button', identifier: 'ok', rect: { x: 0, y: 100, width: 1080, height: 120 } })] });
    const marked = { ...plain, sourceVisible, sourceAccessible: sourceVisible };
    const read = async (tree: UiNode, filter?: string) => {
      const { call } = await connect({ android: new FakeAdapter({ s: tree }, 's'), ios: home() });
      return (await call('ui_snapshot', { platform: 'android', ...(filter !== undefined && { filter }) })).texts[0];
    };
    expect(await read(marked)).toBe(await read(plain));
    expect(await read(marked, 'id:content')).not.toMatch(/sourceVisible|sourceAccessible/);
  });

  it("ui_snapshot prints no `clickable`, the bare rule's and the stroke plan's mark (types.ts#UiNode.clickable), on any node", async () => {
    const button = node({ role: 'button', identifier: 'ok', rect: { x: 0, y: 100, width: 1080, height: 120 } });
    const plain = node({ role: 'container', identifier: 'root', rect: { x: 0, y: 0, width: 1080, height: 2220 }, children: [button] });
    const marked = { ...plain, children: [{ ...button, clickable: true as const }] };
    const read = async (tree: UiNode, filter?: string) => {
      const { call } = await connect({ android: new FakeAdapter({ s: tree }, 's'), ios: home() });
      return (await call('ui_snapshot', { platform: 'android', ...(filter !== undefined && { filter }) })).texts[0];
    };
    expect(await read(marked)).toBe(await read(plain));
    expect(await read(marked, 'id:ok')).not.toContain('clickable');
  });

  it('ui_snapshot: a filter nothing matches in a tree WITH content returns `[]` and a second block with the tree size — no warning', async () => {
    const { call } = await connect({ android: pin(), ios: home() });
    const result = await call('ui_snapshot', { platform: 'android', filter: 'role:textfield' });
    expect(result.isError).toBe(false);
    expect(result.shape).toEqual([['text'], ['text']]);
    expect(result.texts[0]).toBe('[]');
    expect(result.texts[1]).toBe('0 matches for role:textfield in a tree of 3 nodes (roles: button ×1, container ×1, text ×1)');
  });

  it('ui_snapshot: a filter on a BARE tree (idb right after launch: the synthetic root alone) returns `[]` and says the screen is probably still loading', async () => {
    const { call } = await connect({ ios: launching(), android: home() });
    const result = await call('ui_snapshot', { platform: 'ios', filter: 'role:button', configPath: missing() });
    expect(result.isError).toBe(false);
    expect(result.shape).toEqual([['text'], ['text']]);
    expect(result.texts[0]).toBe('[]');
    expect(result.texts[1]).toMatch(/^⚠ 0 matches for role:button, and the tree is bare: 1 node, nothing of the app's .*\. The accessibility tree is empty or unrendered/);
    expect(result.texts[1]).toContain('do not read the element as absent. assert polls (3 s by default');
  });

  it('ui_snapshot: unfiltered, a tree with content comes alone; a bare tree comes with the loading note after it', async () => {
    const { call } = await connect({ ios: launching(), android: pin() });
    const full = await call('ui_snapshot', { platform: 'android' });
    expect(full.shape).toEqual([['text']]);
    expect(JSON.parse(full.texts[0])).toMatchObject({ role: 'container', children: [{ label: 'Forgot PIN?' }, { label: 'Enter your PIN' }] });
    const empty = await call('ui_snapshot', { platform: 'ios', configPath: missing() });
    expect(empty.shape).toEqual([['text'], ['text']]);
    expect(JSON.parse(empty.texts[0])).toEqual({ role: 'container', label: null, identifier: null, value: null, rect: { x: 0, y: 0, width: 0, height: 0 }, children: [] });
    expect(empty.texts[1]).toMatch(/^⚠ The tree is bare: 1 node, nothing of the app's/);
  });

  // docs/bugs/2026-10-06-ios-idb-empty-tree-persists-on-pin-screen.md: idb's
  // stuck 0×0 tree is a read error at the source, so ui_snapshot does not
  // show it as a bare `[]` — the call fails, carrying the cause and the
  // advice.
  it('ui_snapshot: an idb read that returns no tree (IdbEmptyTreeError) is an error result naming the cause and the way out', async () => {
    const stuck = new FakeAdapter({}, 'none');
    stuck.uiTree = async () => {
      throw new IdbEmptyTreeError('AAAA-1111', ['Application']);
    };
    const { call } = await connect({ ios: stuck, android: home() });
    const result = await call('ui_snapshot', { platform: 'ios', filter: 'role:button', configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('idb returned an empty accessibility tree (only a 0×0 Application)');
    expect(result.text).toContain('Compare with screenshot');
    expect(result.text).toContain('app.ios.treeSource: wda');
  });

  // D21 (2026-10-31): idb's wedged accessibility service ("named no frontmost application") lasts until a reboot. A
  // tap on it fails on its first read — not after its budget — and the reply carries the cure, the bound UDID in it.
  // Both pins are bounded to the one read (D38, tests/helpers/terminal-read.ts).
  it('tap: idb\'s wedged accessibility service (IdbNoFrontmostError) fails on the first read, the reply naming the reboot', async () => {
    const wedged = new FakeAdapter({}, 'none');
    let reads = 0;
    wedged.uiTree = boundReads(1, async () => {
      reads++;
      throw new IdbNoFrontmostError('AAAA-1111');
    });
    const { call } = await connect({ ios: wedged, android: home() });
    const result = await call('tap', { platform: 'ios', selector: 'id:login_submit', configPath: missing() });
    expect(result.isError).toBe(true);
    expect(reads).toBe(1);
    expect(result.text).toContain("idb cannot read the UI tree: the simulator's accessibility service named no frontmost application");
    expect(result.text).toContain('reboot the simulator (`xcrun simctl shutdown AAAA-1111 && xcrun simctl boot AAAA-1111`)');
    expect(result.text).toContain('app.ios.treeSource: wda');
  });

  // D21: the `assert` tool is one of the two callers that ask for a FAILING result on a read no wait
  // cures (persistentRead: 'fail'): the reply is the assert's FAIL line with the error's message, after one read.
  it('assert: idb\'s wedged accessibility service fails the assert after one read — a result, not an error', async () => {
    const wedged = new FakeAdapter({}, 'none');
    let reads = 0;
    wedged.uiTree = boundReads(1, async () => {
      reads++;
      throw new IdbNoFrontmostError('AAAA-1111');
    });
    const { call } = await connect({ ios: wedged, android: home() });
    const result = await call('assert', { platform: 'ios', asserts: [{ element: { id: 'login_submit' } }], configPath: missing() });
    expect(result.isError).toBe(false);
    expect(reads).toBe(1);
    expect(result.text).toContain('FAIL');
    expect(result.text).toContain("idb cannot read the UI tree: the simulator's accessibility service named no frontmost application");
  });

  // docs/plans/2026-10-08-round3-phase2-device-check.md, finding 5:
  // ui_snapshot is the one-shot read that asks the adapter to wait out a launch
  // transient — Android's null root, iOS idb's empty tree — so it must pass
  // `settle: true`; the retry itself is the adapter's
  // (tests/adapters/ios.test.ts, tests/adapters/android.test.ts). Both
  // platforms, since the handler does not branch.
  it.each(['android', 'ios'] as const)('ui_snapshot on %s reads the tree with settle: true — the one-shot caller of the adapter\'s transient retry', async (platform) => {
    const seen: ({ settle?: boolean } | undefined)[] = [];
    const recording = home();
    const read = recording.uiTree.bind(recording);
    recording.uiTree = async (opts?: { settle?: boolean }) => {
      seen.push(opts);
      return read();
    };
    const { call } = await connect({ [platform]: recording, [platform === 'ios' ? 'android' : 'ios']: home() });
    const result = await call('ui_snapshot', { platform, configPath: missing() });
    expect(result.isError).toBe(false);
    expect(seen).toEqual([{ settle: true }]);
  });

  it('ui_snapshot: an EMPTY filter string means no filter, as it always did — the whole tree, alone', async () => {
    const { call } = await connect({ android: pin(), ios: home() });
    const result = await call('ui_snapshot', { platform: 'android', filter: '' });
    expect(result.isError).toBe(false);
    expect(result.shape).toEqual([['text']]);
    expect(JSON.parse(result.texts[0])).toMatchObject({ role: 'container', children: [{ label: 'Forgot PIN?' }, { label: 'Enter your PIN' }] });
  });

  /**
   * The same policy for every tool in the group, not only ui_snapshot: each
   * declares it in mcp/config-policy.ts#TOOL_CONFIG and reads through the one
   * loader. `assert` is in the iOS half only — on android it reads averi.yaml
   * for its health line (its own describe).
   */
  const TREE_CALLS: Record<string, Record<string, unknown>> = {
    ui_snapshot: { filter: 'id:home_root' },
    tap: { selector: 'id:home_root' },
    type_text: { text: 'x' },
    scroll_until: { selector: 'id:home_root' },
    swipe: { direction: 'up' },
    assert: { asserts: [{ element: { id: 'home_root' } }] },
  };

  it.each(Object.keys(TREE_CALLS))('ios %s: an INVALID averi.yaml fails the call naming the file, before a device is bound', async (tool) => {
    const harness = await connect();
    const configPath = await invalidConfig();
    const result = await harness.call(tool, { platform: 'ios', configPath, ...TREE_CALLS[tool] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(configPath);
    expect(harness.bound()).toEqual([]);
  });

  it.each(Object.keys(TREE_CALLS))('ios %s: a MISSING averi.yaml is the default tree source, and the call works', async (tool) => {
    const harness = await connect();
    const result = await harness.call(tool, { platform: 'ios', configPath: missing(), ...TREE_CALLS[tool] });
    expect(result.isError).toBe(false);
    expect(harness.bound()).toEqual([{ platform: 'ios', deviceId: 'ios-1', treeSource: 'auto' }]);
  });

  it.each(['ui_snapshot', 'tap', 'type_text', 'scroll_until', 'swipe'])('android %s: an INVALID averi.yaml is not read at all, and the call works', async (tool) => {
    const harness = await connect();
    const configPath = await invalidConfig();
    reads.paths.length = 0;
    const result = await harness.call(tool, { platform: 'android', configPath, ...TREE_CALLS[tool] });
    expect(result.isError).toBe(false);
    expect(configReads(configPath)).toBe(0);
  });

  it('ios: a missing averi.yaml means the default tree source (auto, A41a)', async () => {
    const { result, bound } = await snapshot('ios', missing());
    expect(result.isError).toBe(false);
    expect(bound).toEqual([{ platform: 'ios', deviceId: 'ios-1', treeSource: 'auto' }]);
  });

  it('ios: a valid averi.yaml naming treeSource: wda reaches the registry — the config IS consulted', async () => {
    const configPath = await file(
      'averi.yaml',
      'app:\n  ios: { bundleId: md.bank.app, treeSource: wda }\n',
    );
    const { result, bound } = await snapshot('ios', configPath);
    expect(result.isError).toBe(false);
    expect(bound).toEqual([{ platform: 'ios', deviceId: 'ios-1', treeSource: 'wda' }]);
  });

  // Reading no config, coordinates would stroke on another adapter than a direction in a wda project (D41).
  it('ios swipe: a direction and coordinates alike go through the configured source', async () => {
    const harness = await connect();
    const configPath = await file('averi.yaml', 'app:\n  ios: { bundleId: md.bank.app, treeSource: wda }\n');
    expect((await harness.call('swipe', { platform: 'ios', direction: 'up', configPath })).isError).toBe(false);
    expect((await harness.call('swipe', { platform: 'ios', fromX: 1, fromY: 2, toX: 3, toY: 4, configPath })).isError).toBe(false);
    expect(harness.bound()).toEqual([{ platform: 'ios', deviceId: 'ios-1', treeSource: 'wda' }]);
    expect(harness.fakes.ios!.swipes).toHaveLength(2);
  });
});

/**
 * D41: one adapter per simulator and configured tree source, for EVERY tool. Asking the registry without a kind, the
 * eight tools below would be served in a `treeSource: wda` project by a second adapter — launch_app's foreground wait
 * and terminate_app's front-app memory on the wrong adapter, a screenshot from another source than assert's frames, a
 * coordinate swipe stroked on another adapter than a direction swipe. Each reads the project's tree source like the
 * tree tools (ADR 0032, amendment D41).
 */
describe('every tool gets the project\'s adapter — one per simulator and configured tree source (D41)', () => {
  const WDA_PROJECT = 'app:\n  ios: { bundleId: md.bank.app, treeSource: wda }\n';
  /** D41's eight tools: what an iOS call of each needs, and an Android one where it differs. */
  interface DeviceCall {
    tool: string;
    label: string;
    args: Record<string, unknown>;
    androidArgs?: Record<string, unknown>;
  }
  const DEVICE_CALLS: DeviceCall[] = [
    { tool: 'install_app', label: 'install_app', args: { path: '/builds/Bank.app' }, androidArgs: { path: '/builds/app.apk' } },
    { tool: 'launch_app', label: 'launch_app', args: { appId: 'md.bank.app' } },
    { tool: 'terminate_app', label: 'terminate_app', args: { appId: 'md.bank.app' } },
    { tool: 'open_deep_link', label: 'open_deep_link', args: { url: 'bank://home' } },
    { tool: 'screenshot', label: 'screenshot', args: {} },
    { tool: 'swipe', label: 'swipe (coordinates)', args: { fromX: 1, fromY: 2, toX: 3, toY: 4 } },
    { tool: 'press_key', label: 'press_key', args: { key: 'home' } },
    { tool: 'get_logs', label: 'get_logs', args: {} },
  ];

  it('ios: all eight and a tree tool in one wda project share ONE adapter, built once', async () => {
    const harness = await connect();
    const configPath = await file('averi.yaml', WDA_PROJECT);
    for (const { tool, label, args } of DEVICE_CALLS) {
      expect((await harness.call(tool, { platform: 'ios', configPath, ...args })).isError, label).toBe(false);
    }
    expect((await harness.call('ui_snapshot', { platform: 'ios', configPath })).isError).toBe(false);
    expect(harness.bound()).toEqual([{ platform: 'ios', deviceId: 'ios-1', treeSource: 'wda' }]);
  });

  /**
   * EVERY tool that resolves a device — the policy table's tools, which tests below pin to be exactly the ones whose
   * schema takes a `configPath` — keyed by the table, so a tool added to it fails to typecheck here until it has a
   * call. Each is called in one wda project; the registry must have bound ONE adapter, of the project's kind, and
   * nothing else. This is the D41 invariant's guard, by behaviour (A30): a handler that resolves its device with the
   * WRONG kind — a `registry.get` with another kind, an aliased registry, a lazy resolver handed the wrong config —
   * binds a non-wda adapter here. A second get of the SAME kind is the registry's cached adapter and is not seen: it is
   * also not a D41 violation. One call per tool takes one branch of it: `swipe` is called twice, by direction (it
   * reads the tree) and by coordinates (D41's eighth tool); the other branches (tap and type_text with or without a
   * selector, install_app without a path) resolve through the same call (ADR 0032, amendment A30).
   */
  const EVERY_DEVICE_CALL: Record<keyof typeof TOOL_CONFIG, Record<string, unknown>> = {
    install_app: { platform: 'ios', path: '/builds/Bank.app' },
    launch_app: { platform: 'ios', appId: 'md.bank.app' },
    terminate_app: { platform: 'ios', appId: 'md.bank.app' },
    open_deep_link: { platform: 'ios', url: 'bank://home' },
    screenshot: { platform: 'ios' },
    ui_snapshot: { platform: 'ios' },
    tap: { platform: 'ios', selector: 'id:home_root' },
    type_text: { platform: 'ios', text: 'a' },
    scroll_until: { platform: 'ios', selector: 'id:home_root' },
    swipe: { platform: 'ios', direction: 'up' },
    press_key: { platform: 'ios', key: 'home' },
    get_logs: { platform: 'ios' },
    assert: { platform: 'ios', asserts: [{ element: { id: 'home_root' } }] },
    ensure_state: { platform: 'ios', state: 'home' },
    run_flow: { platform: 'ios', flow: 'touch_home' },
    verify: { platforms: ['ios'], state: 'home' },
  };

  const EVERY_CASE: [label: string, tool: string, args: Record<string, unknown>][] = [
    ...Object.entries(EVERY_DEVICE_CALL).map(([tool, args]): [string, string, Record<string, unknown>] => [tool, tool, args]),
    ['swipe (coordinates)', 'swipe', { platform: 'ios', fromX: 1, fromY: 2, toX: 3, toY: 4 }],
  ];

  it.each(EVERY_CASE)('ios %s in a treeSource: wda project binds the wda adapter alone', async (_label, tool, args) => {
    const harness = await connect();
    const configPath = await file('averi.yaml', VALID_CONFIG.replace('ios:     { bundleId: md.bank.app }', 'ios:     { bundleId: md.bank.app, treeSource: wda }'));
    const result = await harness.call(tool, { configPath, ...args });
    expect(result.isError, result.text).toBe(false);
    expect(harness.bound()).toEqual([{ platform: 'ios', deviceId: 'ios-1', treeSource: 'wda' }]);
  });

  it('ios without a project config: one auto adapter, shared by the tree tools and the rest', async () => {
    // `missing()` stands in for the default ./averi.yaml: the server's working directory is the repo, not a test's own.
    const harness = await connect();
    for (const { tool, label, args } of DEVICE_CALLS) {
      expect((await harness.call(tool, { platform: 'ios', configPath: missing(), ...args })).isError, label).toBe(false);
    }
    expect((await harness.call('ui_snapshot', { platform: 'ios', configPath: missing() })).isError).toBe(false);
    expect(harness.bound()).toEqual([{ platform: 'ios', deviceId: 'ios-1', treeSource: 'auto' }]);
  });

  /**
   * A41a: an adapter under `treeSource: auto` whose WebDriverAgent did not come up says so (DeviceAdapter.fallback) on
   * every reply that claims what it read — a tap or fill on a selector, a scroll_until, an assert, a flow, an ensure, a
   * verify — as one `⚠` line after it, and on no other reply.
   */
  const CLAIMING = new Set(['tap', 'scroll_until', 'assert', 'ensure_state', 'run_flow', 'verify']);
  it.each([...EVERY_CASE, ['type_text (fill)', 'type_text', { platform: 'ios', text: 'a', selector: 'id:home_root' }] as [string, string, Record<string, unknown>]])(
    'ios %s: the claim note of an auto adapter fallen back to idb is the reply\'s last line exactly when the reply claims a read',
    async (label, tool, args) => {
      const ios = Object.assign(home(), { fallback: { note: 'read through idb: the note' } });
      const harness = await connect({ android: home(), ios });
      const configPath = await file('averi.yaml', VALID_CONFIG);
      const result = await harness.call(tool, { configPath, ...args });
      expect(result.isError, result.text).toBe(false);
      const claims = CLAIMING.has(tool) || label === 'type_text (fill)';
      expect(result.text.endsWith('\n⚠ read through idb: the note'), result.text).toBe(claims);
      expect(result.text.split('read through idb: the note')).toHaveLength(claims ? 2 : 1);
    },
  );

  const TAP_THEN_MISS = `${VALID_CONFIG.replace('states:\n', 'states:\n  missed:\n    detect: { element: { id: nowhere } }\n    reach: [tap_then_miss]\n')}  tap_then_miss:\n    steps:\n      - tap: { id: home_root }\n      - wait: { element: { id: nowhere }, timeout: 20ms }\n`;

  it.each([
    ['run_flow', { platform: 'ios', flow: 'tap_then_miss' }],
    ['ensure_state', { platform: 'ios', state: 'missed' }],
  ] as const)('ios %s: an engine run that throws after a claimed tap carries the claim note on its error, once (A41a review M1)', async (tool, args) => {
    // Rendered, not bare (a labelled control): the ensure's ladder judges the screen at once, with no second look.
    const rendered = new FakeAdapter({ home: screen(el({ role: 'container', identifier: 'home_root' }), el({ role: 'button', label: 'Settings' })) }, 'home');
    const ios = Object.assign(rendered, { fallback: { note: 'read through idb: the note' } });
    const harness = await connect({ android: home(), ios });
    const result = await harness.call(tool, { configPath: await file('averi.yaml', TAP_THEN_MISS), ...args });
    expect(result.isError, result.text).toBe(true);
    expect(result.text).toContain('home_root');
    expect(result.text.endsWith('\n⚠ read through idb: the note'), result.text).toBe(true);
    expect(result.text.split('read through idb: the note'), result.text).toHaveLength(2);
  });

  // A flow's `fill:` of a value the fallen-back adapter cannot type is refused WITH the note (its set's own,
  // adapters/typeable.ts#Typeable.note, as AutoTreeSource.typeable's); the FlowError, the run's error and verify's reply
  // must not add it again.
  const FILL_WDA_ONLY = `${VALID_CONFIG.replace('states:\n', 'states:\n  filled:\n    detect: { element: { id: nowhere } }\n    reach: [fill_wda_only]\n')}  fill_wda_only:\n    steps:\n      - tap: { id: home_root }\n      - fill: { id: home_root, value: "Šťastný" }\n`;

  it.each([
    ['run_flow', { platform: 'ios', flow: 'fill_wda_only' }, true],
    ['ensure_state', { platform: 'ios', state: 'filled' }, true],
    ['verify', { platforms: ['ios'], flow: 'fill_wda_only' }, false],
  ] as const)('ios %s: a refused fill: after a fallback carries the claim note exactly once (review r3-1)', async (tool, args, isError) => {
    const rendered = new FakeAdapter({ home: screen(el({ role: 'container', identifier: 'home_root' }), el({ role: 'button', label: 'Settings' })) }, 'home');
    const ios = Object.assign(rendered, { fallback: { note: 'read through idb: the note' }, typeable: { ...rendered.typeable, note: 'read through idb: the note' } });
    const harness = await connect({ android: home(), ios });
    const result = await harness.call(tool, { configPath: await file('averi.yaml', FILL_WDA_ONLY), ...args });
    expect(result.isError, result.text).toBe(isError);
    expect(result.text).toContain('cannot type U+0160');
    expect(result.text.split('⚠ read through idb: the note'), result.text).toHaveLength(2);
    expect(ios.typed).toEqual([]);
  });

  it('ios verify: a flow that fails is a section of the reply, not a throw — the reply carries the note once (run/claims.ts#claimed)', async () => {
    const ios = Object.assign(home(), { fallback: { note: 'read through idb: the note' } });
    const harness = await connect({ android: home(), ios });
    const result = await harness.call('verify', { platforms: ['ios'], flow: 'tap_then_miss', configPath: await file('averi.yaml', TAP_THEN_MISS) });
    expect(result.isError, result.text).toBe(false);
    expect(result.text).toContain('home_root');
    expect(result.text.endsWith('\n⚠ read through idb: the note'), result.text).toBe(true);
    expect(result.text.split('read through idb: the note'), result.text).toHaveLength(2);
  });

  it('ios run_flow: a flow that throws on an adapter with no claim note is the error as it was', async () => {
    const harness = await connect();
    const configPath = await file('averi.yaml', `${VALID_CONFIG}  tap_then_miss:\n    steps:\n      - tap: { id: home_root }\n      - wait: { element: { id: nowhere }, timeout: 20ms }\n`);
    const result = await harness.call('run_flow', { platform: 'ios', flow: 'tap_then_miss', configPath });
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain('read through idb');
  });

  it('ios: an adapter with no claim note adds nothing to a claiming reply', async () => {
    const harness = await connect();
    const result = await harness.call('tap', { platform: 'ios', selector: 'id:home_root', configPath: missing() });
    expect(result.text).not.toContain('⚠');
  });

  it.each(DEVICE_CALLS)('ios $label: an INVALID averi.yaml fails the call naming the file, before a device is bound', async ({ tool, args }) => {
    const harness = await connect();
    const configPath = await invalidConfig();
    const result = await harness.call(tool, { platform: 'ios', configPath, ...args });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(configPath);
    expect(harness.bound()).toEqual([]);
  });

  // Android has no tree source: these tools read nothing there, so a broken file beside them is not their business.
  // launch_app is left out: with nothing named it reads the activity fallback (its own describe).
  it.each(DEVICE_CALLS.filter((c) => c.tool !== 'launch_app'))('android $label: an INVALID averi.yaml is not read at all', async ({ tool, args, androidArgs }) => {
    const harness = await connect();
    const configPath = await invalidConfig();
    reads.paths.length = 0;
    const result = await harness.call(tool, { platform: 'android', configPath, ...(androidArgs ?? args) });
    expect(result.isError).toBe(false);
    expect(configReads(configPath)).toBe(0);
  });
});

/**
 * Stage B: the tap and type_text tools hand averi.yaml's
 * `app.ios.keyboardDismiss` to the keyboard guard (flow/tool-config.ts#
 * iosToolSettings over the call's one read, which also gives the tree
 * source). The measured iOS login in points: `login_submit` under the band
 * the WDA source marks, the title above it; the fake plays the app (K5b: a
 * tap on the title hides the keyboard).
 */
describe('tap / type_text pass app.ios.keyboardDismiss to the guard', () => {
  /** The password field under the band, so type_text's focus tap is the guarded one. */
  const iosLogin = (hides = true) => iosLoginFake({ password: { x: 90, y: 600, width: 222, height: 20 }, onTap: hides ? hidesKeyboardOn('login_title') : undefined });
  const CONFIGURED = 'app:\n  ios: { bundleId: md.bank.app, treeSource: wda, keyboardDismiss: [{ tap: { id: login_title } }, { accessory: true }] }\n';

  it('tap: the configured title is tapped first, the target after it, and the response says so', async () => {
    const fake = iosLogin();
    const { call } = await connect({ ios: fake });
    const result = await call('tap', { platform: 'ios', selector: 'id:login_submit', configPath: await file('averi.yaml', CONFIGURED) });
    expect(result.isError).toBe(false);
    expect(result.text).toBe('Tapped id:login_submit (the soft keyboard covered id:login_submit; hidden by tapping id:"login_title" before tapping)');
    expect(fake.taps).toEqual(['login_title', 'login_submit']);
    expect(fake.keys).toEqual([]);
  });

  it('tap: without the key in averi.yaml the covered target is refused, saying no dismissal is configured — and nothing is tapped', async () => {
    const fake = iosLogin();
    const { call } = await connect({ ios: fake });
    const result = await call('tap', { platform: 'ios', selector: 'id:login_submit', configPath: await file('averi.yaml', 'app:\n  ios: { bundleId: md.bank.app, treeSource: wda }\n') });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('this adapter cannot hide it on its own (ADVICE), and no dismissal is configured');
    expect(fake.taps).toEqual([]);
  });

  it('tap: a dismissal that does not hide the keyboard fails the call naming the tap that was sent, and the target is not tapped', async () => {
    const fake = iosLogin(false);
    const { call } = await connect({ ios: fake });
    const result = await call('tap', { platform: 'ios', selector: 'id:login_submit', configPath: await file('averi.yaml', CONFIGURED) });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Tapped id:"login_title" at \(201,303\) to hide the soft keyboard covering id:login_submit, but it is still up/);
    expect(fake.taps).toEqual(['login_title']);
  });

  it('type_text: the focus tap on a field under the band goes through the same dismissal, then the text is typed', async () => {
    const fake = iosLogin();
    const { call } = await connect({ ios: fake });
    const result = await call('type_text', { platform: 'ios', selector: 'id:login_password', text: 'secret', configPath: await file('averi.yaml', CONFIGURED) });
    expect(result.isError).toBe(false);
    expect(result.text).toBe('Filled id:login_password (6 characters) (the soft keyboard covered id:login_password; hidden by tapping id:"login_title" before tapping)');
    expect(fake.taps).toEqual(['login_title', 'login_password']);
    expect(fake.typed).toEqual(['secret']);
    expect(fake.keys).toEqual([]); // nothing dismissed AFTER typing: the tool has no dismissKeyboard
  });

  it('android: the config is not read for the dismissals either — a present-but-invalid averi.yaml does not break an android tap, and the file is not read at all', async () => {
    const fake = home();
    const { call } = await connect({ android: fake });
    const configPath = await invalidConfig();
    reads.paths.length = 0;
    const result = await call('tap', { platform: 'android', selector: 'id:home_root', configPath });
    expect(result.isError).toBe(false);
    expect(fake.taps).toEqual(['home_root']);
    expect(configReads(configPath)).toBe(0);
  });

  /**
   * K3: the tree source and the dismissals come from ONE load per call. The
   * loader's inert-note memo would hide a second load on stderr, which is why
   * this counts reads of the file itself.
   */
  it('tap and type_text read averi.yaml ONCE per call: the tree source and the dismissals come from one load', async () => {
    const fake = iosLogin();
    const { call } = await connect({ ios: fake });
    const configPath = await file('averi.yaml', CONFIGURED);
    reads.paths.length = 0;
    expect((await call('tap', { platform: 'ios', selector: 'id:login_submit', configPath })).isError).toBe(false);
    expect(configReads(configPath)).toBe(1);
    reads.paths.length = 0;
    expect((await call('type_text', { platform: 'ios', selector: 'id:login_password', text: 'secret', configPath })).isError).toBe(false);
    expect(configReads(configPath)).toBe(1);
  });
});

describe('assert — results always, health only with a loadable averi.yaml', () => {
  const run = async (configPath: string, platform: Platform = 'android') => {
    const harness = await connect();
    const result = await harness.call('assert', { platform, asserts: [{ element: { id: 'home_root' } }], configPath });
    return { ...result, bound: harness.bound() };
  };

  it.each(['android', 'ios'] as const)('%s: no averi.yaml → the assert results and no health line', async (platform) => {
    const result = await run(missing(), platform);
    expect(result.isError).toBe(false);
    expect(result.text).toContain('home_root');
    expect(result.text).not.toContain('appAlive');
  });

  it.each(['android', 'ios'] as const)('%s: with averi.yaml → the same results with the health line appended', async (platform) => {
    const bare = await run(missing(), platform);
    const result = await run(await validConfig(), platform);
    expect(result.isError).toBe(false);
    expect(result.text).toBe(`${bare.text}\nappAlive: true`);
  });

  // One broken file, one verdict on both platforms: a catch-all that dropped the health line would pass the android
  // call while the ios call failed.
  it.each(['android', 'ios'] as const)('%s: an INVALID averi.yaml fails the call naming the file, before a device is bound', async (platform) => {
    const configPath = await invalidConfig();
    const result = await run(configPath, platform);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(configPath);
    expect(result.bound).toEqual([]);
  });

  // Device check (2026-10-08): a YAML SYNTAX error surfaced as the parser's
  // bare message, naming no file.
  it('android: an averi.yaml that is not even YAML → an error naming the file, before a device is bound', async () => {
    const configPath = await file('averi.yaml', 'app: {}\nflows: { f:\n  steps:\n    - tap: x\n}\n');
    const result = await run(configPath);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Invalid ${configPath}: `);
    expect(result.text).toMatch(/at line \d+, column \d+/);
    expect(result.bound).toEqual([]);
  });

  // Only a MISSING file means "no averi.yaml". A path the
  // file cannot be read from for another reason (here a directory) fails the
  // call, naming the file.
  it('android: a configPath that is a directory → an error (EISDIR) naming it, before a device is bound', async () => {
    const configPath = join(dir, 'averi.yaml');
    await mkdir(configPath);
    const result = await run(configPath);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(`Cannot read ${configPath}: EISDIR (it is a directory, not a file)`);
    expect(result.bound).toEqual([]);
  });

  // The ios call needs averi.yaml twice — the tree source and the health
  // line — and reads it once, without .env.averi, which the health line has
  // no use for.
  it.each(['android', 'ios'] as const)('%s: averi.yaml is read ONCE per call, and .env.averi not at all', async (platform) => {
    const configPath = await file('averi.yaml', `${VALID_CONFIG.replace('ios:     { bundleId: md.bank.app }', 'ios:     { bundleId: md.bank.app, treeSource: wda }')}`);
    await file('.env.averi', 'AVERI_TOOLS_TEST=1\n');
    reads.paths.length = 0;
    const result = await run(configPath, platform);
    expect(result.isError).toBe(false);
    expect(result.text).toContain('appAlive: true');
    expect(configReads(configPath)).toBe(1);
    expect(envReads()).toBe(0);
    // ...and that one read served the tree source too.
    expect(result.bound).toEqual([{ platform, deviceId: `${platform}-1`, treeSource: platform === 'ios' ? 'wda' : undefined }]);
  });
});

/**
 * A19: a duration is one schema (util/duration.ts#durationSchema), so a `timeout` parseDuration cannot read is refused
 * where the arguments are parsed — not thrown mid-poll, after a device was bound — in every assert kind that takes one.
 */
describe('a duration that does not parse is refused at parse, before a device is bound (A19)', () => {
  it.each([
    ['element', { element: { id: 'home_root' }, timeout: '5 sec' }],
    ['rect', { element: { id: 'home_root' }, rect: { x: 0, frameWidth: 100 }, timeout: '5 sec' }],
    ['color', { element: { id: 'home_root' }, color: { expected: '#FFFFFF' }, timeout: '5 sec' }],
    ['ocr', { element: { id: 'home_root' }, ocr: { text: 'x' }, timeout: '5 sec' }],
    ['element (negative ms)', { element: { id: 'home_root' }, timeout: -1 }],
  ])('assert: a bad timeout on an %s assert → isError naming the duration, nothing bound', async (_, bad) => {
    const { call, bound } = await connect();
    const result = await call('assert', { platform: 'android', asserts: [{ element: { id: 'home_root' } }, bad], configPath: missing() });
    expect(result.isError).toBe(true);
    // The SDK's refusal quotes zod's issues as JSON, so the string's quotes arrive escaped.
    expect(result.text).toMatch(/Invalid duration (?:\\"5 sec\\"|-1) — use e\.g\. 500ms, 15s, 2m/);
    expect(bound()).toEqual([]);
  });

  it('run_flow: averi.yaml with a bad wait timeout → a config error naming the field, nothing bound', async () => {
    const configPath = await file('averi.yaml', `${VALID_CONFIG}  waits_home:\n    steps:\n      - wait: { element: { id: home_root }, timeout: 5 sec }\n`);
    const { call, bound } = await connect();
    const result = await call('run_flow', { platform: 'android', flow: 'touch_home', configPath });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(configPath);
    expect(result.text).toContain('flows.waits_home.steps.0.wait.timeout: Invalid duration "5 sec" — use e.g. 500ms, 15s, 2m');
    expect(bound()).toEqual([]);
  });
});

/**
 * A regex field that does not compile is refused with the arguments it
 * came in — or with averi.yaml, at load — and never reaches a device.
 * Unchecked, an element assert's bad `match` would throw out of the poll
 * mid-batch, an ocr assert's poll its whole 12 s budget as "OCR failed", a
 * flow's load clean and fail mid-run, and get_logs' grep throw after the logs
 * were pulled.
 */
describe('a regex that does not compile is refused at parse, before a device is bound', () => {
  it.each([
    ['element match', { element: { id: 'home_root' }, match: '(' }],
    ['ocr match', { element: { id: 'home_root' }, ocr: { match: '(' } }],
  ])('assert: an %s → isError naming the regex error, nothing bound', async (_, bad) => {
    const { call, bound } = await connect();
    const result = await call('assert', {
      platform: 'android',
      asserts: [{ element: { id: 'home_root' } }, bad],
      configPath: missing(),
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('not a valid regular expression');
    expect(result.text).toContain('Unterminated group');
    expect(bound()).toEqual([]);
  });

  it('run_flow: averi.yaml with a bad match in an assert: step → a config error naming the step, nothing bound', async () => {
    const configPath = await file(
      'averi.yaml',
      `${VALID_CONFIG}  checks_home:\n    steps:\n      - assert:\n          - { element: { id: home_root }, match: "(" }\n`,
    );
    const { call, bound } = await connect();
    const result = await call('run_flow', { platform: 'android', flow: 'touch_home', configPath });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(configPath);
    expect(result.text).toMatch(/flows\.checks_home\.steps\.0\.assert\.0\.match: not a valid regular expression/);
    expect(bound()).toEqual([]);
  });

  it('get_logs: a grep that does not compile → isError before the device is resolved', async () => {
    const { call, factoryCalls } = await connect();
    const result = await call('get_logs', { platform: 'android', grep: 'tpm|(' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('not a valid regular expression');
    expect(factoryCalls).toEqual([]);
  });
});

// A91: the adapter is asked for the last N seconds, never a start the host clock computed — on Android the device
// counts back on its own clock (adapters/android.ts#AndroidAdapter.logs).
describe('get_logs asks the adapter for a duration', () => {
  it('sinceSeconds as given, 60 by default, whatever the host clock says', async () => {
    useVirtualTime();
    try {
      vi.setSystemTime(Date.UTC(2031, 0, 1));
      const { call, fakes } = await connect();
      fakes.android!.logLines = ['x'];
      expect((await call('get_logs', { platform: 'android', sinceSeconds: 15 })).text).toContain('x');
      await call('get_logs', { platform: 'android' });
      expect(fakes.android!.logReads).toEqual([15, 60]);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * A87: what the arguments alone show is wrong is refused before the handler's `serve` — no averi.yaml read, no device
 * listed or bound, no tree read. A selector that does not parse (its grammar, or a `~` regex that does not compile) is
 * refused by the schema (ui-tree/selectors.ts#selectorString); a combination or a sign the raw shape cannot say, by
 * the handler's first lines.
 */
describe('arguments that cannot be served are refused before anything is read or bound', () => {
  const refusedUnread = async (name: string, args: Record<string, unknown>, says: string | RegExp) => {
    const { call, factoryCalls, fakes } = await connect();
    const configPath = await validConfig();
    reads.paths.length = 0;
    // iOS: every one of these tools reads averi.yaml there (its tree source), so no read of it shows the refusal came first.
    const result = await call(name, { platform: 'ios', ...args, configPath });
    expect(result.isError, result.text).toBe(true);
    expect(result.text).toMatch(says);
    expect(factoryCalls).toEqual([]);
    expect(configReads(configPath)).toBe(0);
    expect(fakes.ios!.taps).toEqual([]);
    expect(fakes.ios!.swipes).toEqual([]);
  };
  const BAD_REGEX = 'role:button label~"Pay ("';
  /** A schema refusal as the SDK replies it: zod's issues as JSON (the message's quotes escaped), the field its path. */
  const schemaRefusal = (field: string, message: string) =>
    new RegExp(`${escapeRegExp(JSON.stringify(message).slice(1, -1))}",\\s*"path": \\[\\s*"${field}"`);

  it.each([
    ['tap', 'selector', {}],
    ['type_text', 'selector', { text: 'x' }],
    ['scroll_until', 'selector', {}],
    ['ui_snapshot', 'filter', {}],
  ])('%s: a %s whose regex does not compile, refused by the schema naming the field', async (name, field, rest) => {
    await refusedUnread(name, { ...rest, [field]: BAD_REGEX }, schemaRefusal(field, 'Invalid regular expression: /Pay (/: Unterminated group — in the selector\'s label~"Pay ("'));
  });

  it.each([
    ['tap', 'selector', {}],
    ['type_text', 'selector', { text: 'x' }],
    ['scroll_until', 'selector', {}],
    ['ui_snapshot', 'filter', {}],
  ])('%s: a %s that does not parse, refused by the schema with the grammar\'s own hint', async (name, field, rest) => {
    await refusedUnread(name, { ...rest, [field]: 'text:SIGN IN' }, schemaRefusal(field, 'did you mean text:"SIGN IN"?'));
  });

  it.each([
    ['tap', {}],
    ['type_text', { text: 'x' }],
    ['scroll_until', {}],
  ])('%s: an empty selector', async (name, rest) => {
    await refusedUnread(name, { ...rest, selector: '' }, schemaRefusal('selector', 'Empty selector'));
  });

  it('scroll_until: a within selector whose regex does not compile (the string form of the union)', async () => {
    await refusedUnread('scroll_until', { selector: 'id:x', within: BAD_REGEX }, schemaRefusal('within', 'Invalid regular expression: /Pay (/: Unterminated group — in the selector\'s label~"Pay ("'));
  });

  it('ui_snapshot: a filter of whitespace alone (only "" is no filter)', async () => {
    await refusedUnread('ui_snapshot', { filter: ' \t' }, schemaRefusal('filter', 'Empty selector'));
  });

  it.each([
    ['a selector and x and y', { selector: 'id:home_root', x: 1, y: 2 }],
    ['a selector and x', { selector: 'id:home_root', x: 1 }],
  ])('tap: %s — the coordinates are not dropped silently', async (_, args) => {
    await refusedUnread('tap', args, 'Provide either selector or x and y, not both');
  });

  it.each([
    ['nothing', {}],
    ['x alone', { x: 1 }],
  ])('tap: %s', async (_, args) => {
    await refusedUnread('tap', args, 'Provide either selector or both x and y');
  });

  it('type_text: clear without a selector', async () => {
    await refusedUnread('type_text', { text: 'x', clear: true }, 'clear requires a selector');
  });

  it('get_logs: a negative sinceSeconds', async () => {
    await refusedUnread('get_logs', { sinceSeconds: -5 }, 'sinceSeconds must be 0 or more, not -5');
  });

  it.each([
    ['a direction', { direction: 'up' }],
    ['coordinates', { fromX: 1, fromY: 2, toX: 3, toY: 4 }],
  ])('swipe: a negative durationMs with %s', async (_, args) => {
    await refusedUnread('swipe', { ...args, durationMs: -1 }, 'durationMs must be 0 or more, not -1');
  });
});

describe('scroll_until', () => {
  it('timeoutMs is plain milliseconds, passed through: the timeout error quotes it', async () => {
    const { call, fakes } = await connect();
    const fake = fakes.android!;
    // A screen that changes on every swipe (a ticking label): a static one
    // fails after 2 swipes that change nothing (the whole-tree exhaustion),
    // before any timeout — this test is about the timeout.
    const read = fake.uiTree.bind(fake);
    fake.uiTree = async () => {
      const tree = await read();
      return { ...tree, children: [...tree.children, { role: 'text', label: `tick ${fake.swipes.length}`, identifier: null, value: null, rect: { x: 0, y: 0, width: 10, height: 10 }, children: [] }] };
    };
    const result = await call('scroll_until', {
      platform: 'android',
      selector: 'id:never_there',
      timeoutMs: 7,
      // Out of reach in 7 ms (each mocked settle delay still yields a ≥1 ms
      // macrotask), yet finite: a handler that dropped or rescaled timeoutMs
      // ends at "after 200 swipes (maxSwipes)" and fails the assertion below
      // with a readable diff, instead of looping into the test timeout.
      maxSwipes: 200,
      configPath: missing(),
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/failed after \d+ms \(timeout 7ms; \d+ swipes? sent; \d+ tree reads? took \d+ms/);
    // The settle delays between swipes were recorded, not waited on.
    expect(fake.swipes.length).toBeLessThan(200);
    expect(sleeps.length).toBe(fake.swipes.length);
    expect(new Set(sleeps)).toEqual(new Set([400]));
  });

  // A19: the flow step's `timeout:` refuses a negative budget at load (durationSchema); the tool's timeoutMs refuses it
  // at parse too, before a device is bound. (Infinity cannot cross JSON; `.finite()` holds it for any other caller.)
  it('a negative timeoutMs is refused at parse, nothing bound', async () => {
    const { call, bound } = await connect();
    const result = await call('scroll_until', { platform: 'android', selector: 'id:never_there', timeoutMs: -1, configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('timeoutMs');
    expect(result.text).toContain('Number must be greater than or equal to 0');
    expect(bound()).toEqual([]);
  });

  // A99: past 2³¹−1 ms is no duration (util/duration.ts#MAX_DURATION_MS), at parse as at load; 2³¹−1 itself passes.
  it('a timeoutMs past 2³¹−1 ms is refused at parse, nothing bound', async () => {
    const { call, bound } = await connect({ android: renderedHome() });
    const result = await call('scroll_until', { platform: 'android', selector: 'id:never_there', timeoutMs: 2 ** 31, configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('timeoutMs');
    expect(result.text).toContain('at most 2147483647 ms (about 24.8 days)');
    expect(bound()).toEqual([]);
    const atMost = await call('scroll_until', { platform: 'android', selector: 'id:never_there', timeoutMs: 2 ** 31 - 1, configPath: missing() });
    expect(atMost.text).not.toContain('at most 2147483647 ms');
  });
});

// A165's review (M2): scroll_until quotes a failed read on one line in its sentence; the read error's later lines are
// said once, on a `↳ read error` line beneath it (ui-tree/miss.ts#withReadAdvice).
describe('scroll_until on reads that fail with advice beneath their first line', () => {
  it('says the advice once, on a `↳ read error` line after its sentence', async () => {
    const { call, fakes } = await connect();
    fakes.android!.uiTree = async () => {
      throw new Error('device offline\nReconnect it: adb reconnect');
    };
    const result = await call('scroll_until', { platform: 'android', selector: 'id:never_there', timeoutMs: 20, configPath: missing() });
    expect(result.isError).toBe(true);
    const lines = result.text.split('\n');
    expect(lines[0]).toMatch(/^scroll_until id:never_there failed .* — no UI tree read succeeded, .* — last UI tree read failed: device offline/);
    expect(lines.filter((l) => l.startsWith('↳ read error'))).toEqual(['↳ read error: Reconnect it: adb reconnect']);
    expect(result.text.match(/Reconnect it/g)).toHaveLength(1);
  });

  it('a one-line read error adds no line', async () => {
    const { call, fakes } = await connect();
    fakes.android!.uiTree = async () => {
      throw new Error('device offline');
    };
    const result = await call('scroll_until', { platform: 'android', selector: 'id:never_there', timeoutMs: 20, configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).not.toContain('↳ read error');
  });
});

describe('scroll_until within (D78) — a selector or a rect, passed through; a malformed rect refused by the schema', () => {
  it('a selector: resolved on the first read — one that matches nothing stops before any swipe', async () => {
    const { call, fakes } = await connect({ android: renderedHome() });
    const result = await call('scroll_until', { platform: 'android', selector: 'id:never_there', within: 'id:no_list', configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('scroll_until id:never_there stopped before any swipe — within id:no_list matches nothing in the tree');
    expect(fakes.android!.swipes).toEqual([]);
  });

  it('a rect: the scroll view of exactly that rect — none, refused naming it as given', async () => {
    const { call, fakes } = await connect({ android: renderedHome() });
    const result = await call('scroll_until', { platform: 'android', selector: 'id:never_there', within: { x: 1, y: 2, width: 3, height: 4 }, configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('stopped before any swipe — within {"x":1,"y":2,"width":3,"height":4} is the rect of no scroll view in the tree');
    expect(fakes.android!.swipes).toEqual([]);
  });

  it.each([
    ['a rect missing its height', { x: 1, y: 2, width: 3 }],
    ['a rect of strings', { x: '1', y: 2, width: 3, height: 4 }],
    ['a number', 7],
  ])('%s is refused before a device is bound', async (_, within) => {
    const { call, bound } = await connect();
    const result = await call('scroll_until', { platform: 'android', selector: 'id:x', within, configPath: missing() });
    expect(result.isError).toBe(true);
    expect(bound()).toEqual([]);
  });
});

describe('swipe — by direction or by coordinates, exactly one (2026-10-08)', () => {
  it('direction swipes the finger over the device screen, as a flow swipe: step does, and the reply gives the stroke', async () => {
    const { call, fakes } = await connect();
    fakes.android!.viewportSize = { width: 1080, height: 2400 }; // the panel, not the 1000x2000 tree root
    const result = await call('swipe', { platform: 'android', direction: 'up' });
    expect(result.isError).toBe(false);
    expect(fakes.android!.swipes).toEqual([{ from: { x: 540, y: 1920 }, to: { x: 540, y: 480 } }]);
    expect(result.text).toBe('Swiped up (540,1920) → (540,480)');
  });

  it('durationMs is handed to the adapter', async () => {
    const { call, fakes } = await connect();
    await call('swipe', { platform: 'android', direction: 'left', durationMs: 750 });
    await call('swipe', { platform: 'android', fromX: 1, fromY: 2, toX: 3, toY: 4, durationMs: 120 });
    expect(fakes.android!.swipes.map((s) => s.durationMs)).toEqual([750, 120]);
  });

  it('a device size that cannot be read: the tree window stands in and the reply carries the ⚠ note', async () => {
    const { call, fakes } = await connect();
    fakes.android!.viewport = async () => {
      throw new Error('Cannot parse wm size output: nope');
    };
    const result = await call('swipe', { platform: 'android', direction: 'up' });
    expect(result.isError).toBe(false);
    expect(result.text).toBe(
      "Swiped up (500,1600) → (500,400)\n⚠ the device screen size could not be read (Cannot parse wm size output: nope); swiped over the UI tree's window, 1000x2000",
    );
  });

  it('a direction with no usable screen box is refused and nothing is swiped', async () => {
    const blank = new FakeAdapter({ s: node({ rect: { x: 0, y: 0, width: 0, height: 0 } }) }, 's');
    const { call } = await connect({ android: blank });
    const result = await call('swipe', { platform: 'android', direction: 'down' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('No screen box to swipe in');
    expect(blank.swipes).toEqual([]);
  });

  it('coordinates starting in iOS\'s home-indicator zone are sent as given, with a ⚠ line (A201); Android has no such zone', async () => {
    const { call, fakes } = await connect();
    fakes.ios!.viewportSize = { width: 402, height: 874, statusBand: 62, gestureBand: { upright: 840, sideways: 382 } };
    const zone = await call('swipe', { platform: 'ios', fromX: 201, fromY: 860, toX: 201, toY: 400 });
    expect(fakes.ios!.swipes).toEqual([{ from: { x: 201, y: 860 }, to: { x: 201, y: 400 } }]);
    expect(zone.text).toBe("Swiped (201,860) → (201,400)\n⚠ the start (201,860) lies in iOS's home-indicator zone (y ≥ 840), where iOS may take the drag as a system gesture");
    expect((await call('swipe', { platform: 'ios', fromX: 201, fromY: 800, toX: 201, toY: 400 })).text).toBe('Swiped (201,800) → (201,400)');
    // Held sideways, a coordinate past the upright width says so (A219).
    fakes.ios!.viewportSize = { width: 402, height: 874, statusBand: 62, gestureBand: { upright: 840, sideways: 382 } };
    expect((await call('swipe', { platform: 'ios', fromX: 437, fromY: 390, toX: 437, toY: 200 })).text).toContain('(y ≥ 382)');
    fakes.android!.viewportSize = { width: 402, height: 874, gestureBand: { upright: 840, sideways: 382 } };
    expect((await call('swipe', { platform: 'android', fromX: 201, fromY: 860, toX: 201, toY: 400 })).text).toBe('Swiped (201,860) → (201,400)');
  });

  it('coordinates moving inward from an Android side gesture inset are sent as given, with a ⚠ line (A228); vertical there, none', async () => {
    const { call, fakes } = await connect();
    const asked: unknown[] = [];
    fakes.android!.sideGestureInsets = async (stroke) => {
      asked.push(stroke);
      return { left: 82, right: 998 };
    };
    const back = await call('swipe', { platform: 'android', fromX: 1040, fromY: 1150, toX: 760, toY: 1150 });
    expect(fakes.android!.swipes).toEqual([{ from: { x: 1040, y: 1150 }, to: { x: 760, y: 1150 }, durationMs: undefined }]);
    expect(asked).toEqual([{ from: { x: 1040, y: 1150 }, to: { x: 760, y: 1150 } }]);
    expect(back.text).toBe(
      "Swiped (1040,1150) → (760,1150)\n⚠ the start (1040,1150) lies in Android's right side gesture inset (x ≥ 998) and the drag moves inward, which Android takes as the back gesture",
    );
    expect((await call('swipe', { platform: 'android', fromX: 40, fromY: 1400, toX: 40, toY: 900 })).text).toBe('Swiped (40,1400) → (40,900)');
    fakes.android!.sideGestureInsets = async () => undefined; // no candidate, or a turned display / 3-button navigation
    expect((await call('swipe', { platform: 'android', fromX: 40, fromY: 1150, toX: 320, toY: 1150 })).text).toBe('Swiped (40,1150) → (320,1150)');
  });

  it('insets that cannot be read after the stroke cost the note, never the reply', async () => {
    const { call, fakes } = await connect();
    fakes.android!.sideGestureInsets = async () => {
      throw new Error('Cannot parse wm size output: nope');
    };
    const result = await call('swipe', { platform: 'android', fromX: 40, fromY: 1150, toX: 320, toY: 1150 });
    expect(result.isError).toBe(false);
    expect(result.text).toBe('Swiped (40,1150) → (320,1150)');
  });

  it('coordinates are sent as given', async () => {
    const { call, fakes } = await connect();
    const result = await call('swipe', { platform: 'android', fromX: 10, fromY: 900, toX: 10, toY: 100 });
    expect(result.isError).toBe(false);
    expect(fakes.android!.swipes).toEqual([{ from: { x: 10, y: 900 }, to: { x: 10, y: 100 } }]);
    expect(result.text).toBe('Swiped (10,900) → (10,100)');
  });

  it.each([
    ['both', { direction: 'up', fromX: 1, fromY: 2, toX: 3, toY: 4 }, 'not both'],
    ['neither', {}, 'Provide either direction (up/down/left/right) or all four of fromX, fromY, toX, toY'],
    ['some of the coordinates', { fromX: 1, fromY: 2, toX: 3 }, 'Coordinates need all four'],
  ])('%s is refused before a device is bound', async (_, args, message) => {
    const { call, bound } = await connect();
    const result = await call('swipe', { platform: 'android', ...args });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(message);
    expect(bound()).toEqual([]);
  });
});

describe('verify', () => {
  it("a typo'd contract path fails before any device is touched", async () => {
    const harness = await connect();
    const contract = join(dir, 'no-such-contract.json');
    const result = await harness.call('verify', {
      configPath: await validConfig(),
      contract,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('no-such-contract.json');
    expect(harness.factoryCalls).toEqual([]); // not even a device probe
  });

  // A bad field VALUE is the same class of mistake as a typo'd path:
  // unchecked, it would cost both legs before it surfaced as `FAILED:` in the
  // color table. The handler only delegates; what an MCP client sees is pinned.
  it('a contract with an invalid colour field is refused, naming the field, before any device is touched', async () => {
    const harness = await connect();
    const { android, ios } = harness.fakes;
    const contract = await file(
      'layout-contract.json',
      JSON.stringify({ screen: 'home', anchors: [{ id: 'home_root', x: 0, w: 100, bg: '#white' }] }),
    );
    const result = await harness.call('verify', { configPath: await validConfig(), contract });
    expect(result.isError).toBe(true);
    // Names the file as the user passed it, like a parse error does.
    expect(result.text).toContain(`the layout contract ${contract} has 1 invalid field`);
    expect(result.text).toContain("color parity: anchor home_root: 'bg' value '#white' is neither #RRGGBB(AA) nor");
    expect(result.text).toContain('Fix the contract and re-run; nothing was run on a device.');
    expect(result.images).toEqual([]);
    expect(harness.factoryCalls).toEqual([]); // not even a device probe
    expect([android!.screenshots.length, ios!.screenshots.length]).toEqual([0, 0]);
  });

  it('control for the above: the same contract with the fill fixed reaches both devices', async () => {
    const harness = await connect();
    const result = await harness.call('verify', {
      configPath: await validConfig(),
      contract: await file(
        'layout-contract.json',
        JSON.stringify({ screen: 'home', anchors: [{ id: 'home_root', x: 0, w: 100, bg: '#FFFFFF' }] }),
      ),
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('## color parity');
    expect(harness.bound().map((c) => c.platform).sort()).toEqual(['android', 'ios']);
  });

  it("control for the typo'd path: without the contract the same call reaches both devices", async () => {
    const harness = await connect();
    harness.fakes.android!.nextScreenshot = frame('android');
    harness.fakes.ios!.nextScreenshot = frame('ios');
    // Input order reversed on purpose: the tool description promises the
    // legs — sections and images — android first regardless.
    const result = await harness.call('verify', { platforms: ['ios', 'android'], configPath: await validConfig() });
    expect(result.isError).toBe(false);
    expect(result.shape).toEqual([['text'], ['image', 'image/png'], ['image', 'image/png']]);
    expect(result.images).toEqual([frame('android'), frame('ios')]);
    expect(result.text.indexOf('## android')).toBeLessThan(result.text.indexOf('## ios'));
    expect(harness.bound().map((c) => c.platform).sort()).toEqual(['android', 'ios']);
  });
});

describe('tap and type_text under the Android soft keyboard', () => {
  const KEYBOARD = { x: 0, y: 1285, width: 1080, height: 935 };
  /** The measured login screen (see tests/interact/keyboard-window.test.ts); back hides the keyboard and the button moves down. */
  function loginFake() {
    const submit = nodeAt('button', 'login_submit', { x: 99, y: 1400, width: 300, height: 132 });
    const otp = nodeAt('textfield', 'login_otp', { x: 99, y: 1600, width: 882, height: 132 });
    const fake = new FakeAdapter({ login: { ...screen(submit, otp), rect: { x: 0, y: 0, width: 1080, height: 2220 } } }, 'login');
    fake.attachKeyboard({ state: 'shown', frame: KEYBOARD });
    fake.onKey = (key, self) => {
      if (key === 'back') for (const n of self.live().children) n.rect.y += 300;
    };
    return fake;
  }
  const nodeAt = (role: string, identifier: string, rect: UiNode['rect']): UiNode => ({ ...el({ role, identifier }), rect });

  it('tap by selector: the response carries the note, and the tap landed on the re-resolved point', async () => {
    const fake = loginFake();
    const { call } = await connect({ android: fake });
    const result = await call('tap', { platform: 'android', selector: 'id:login_submit', configPath: missing() });
    expect(result.isError).toBe(false);
    expect(result.text).toBe('Tapped id:login_submit (the soft keyboard covered id:login_submit; hidden before tapping)');
    expect(fake.keys).toEqual(['back']);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1766 }]);
  });

  // D66: the mark read is the node the guard hands back after hiding the keyboard, not the first look's.
  it('tap under the keyboard: the node found again after back carries the mark → the ⚠ line, tapped at the re-resolved point', async () => {
    const fake = loginFake();
    fake.onKey = (key, self) => {
      if (key !== 'back') return;
      for (const n of self.live().children) n.rect.y += 300;
      self.live().children[0].disabled = true;
    };
    const { call } = await connect({ android: fake });
    const result = await call('tap', { platform: 'android', selector: 'id:login_submit', configPath: missing() });
    expect(result.text).toBe('Tapped id:login_submit (the soft keyboard covered id:login_submit; hidden before tapping)\n⚠ The tree marks the target disabled, the tap may do nothing; read again before relying on it.');
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1766 }]);
  });

  it('tap under the keyboard: marked on the first look, unmarked once found again after back → no ⚠ line', async () => {
    const fake = loginFake();
    fake.live().children[0].disabled = true;
    fake.onKey = (key, self) => {
      if (key !== 'back') return;
      for (const n of self.live().children) n.rect.y += 300;
      delete self.live().children[0].disabled;
    };
    const { call } = await connect({ android: fake });
    const result = await call('tap', { platform: 'android', selector: 'id:login_submit', configPath: missing() });
    expect(result.text).toBe('Tapped id:login_submit (the soft keyboard covered id:login_submit; hidden before tapping)');
  });

  // D66: the handler hands the tapped node's mark to the reply (tool-text.ts#tapText); the tap is sent either way.
  it('tap by selector on a node marked disabled: tapped all the same, the reply\'s ⚠ line says the tree marks it so', async () => {
    const fake = new FakeAdapter({ s: screen(node({ role: 'button', identifier: 'go', rect: { x: 100, y: 200, width: 40, height: 20 }, disabled: true })) }, 's');
    const { call } = await connect({ android: fake });
    const result = await call('tap', { platform: 'android', selector: 'id:go', configPath: missing() });
    expect(result.isError).toBe(false);
    expect(result.text).toBe('Tapped id:go\n⚠ The tree marks the target disabled, the tap may do nothing; read again before relying on it.');
    expect(fake.tapPoints).toEqual([{ x: 120, y: 210 }]);
  });

  it('tap by COORDINATES on a node marked disabled: no ⚠ line — the caller chose the point, no node was resolved', async () => {
    const fake = new FakeAdapter({ s: screen(node({ role: 'button', identifier: 'go', rect: { x: 100, y: 200, width: 40, height: 20 }, disabled: true })) }, 's');
    const { call } = await connect({ android: fake });
    expect((await call('tap', { platform: 'android', x: 120, y: 210 })).text).toBe('Tapped (120, 210)');
    expect(fake.tapPoints).toEqual([{ x: 120, y: 210 }]);
  });

  it('tap by selector on an unmarked node: the one-line reply', async () => {
    const fake = new FakeAdapter({ s: screen(node({ role: 'button', identifier: 'go', rect: { x: 100, y: 200, width: 40, height: 20 } })) }, 's');
    const { call } = await connect({ android: fake });
    expect((await call('tap', { platform: 'android', selector: 'id:go', configPath: missing() })).text).toBe('Tapped id:go');
    expect(fake.tapPoints).toEqual([{ x: 120, y: 210 }]);
  });

  it('tap by COORDINATES is not guarded: no keyboard query, no key — the caller chose the point', async () => {
    const fake = loginFake();
    const { call } = await connect({ android: fake });
    const result = await call('tap', { platform: 'android', x: 249, y: 1466 });
    expect(result.text).toBe('Tapped (249, 1466)');
    expect(fake.attachedKeyboard.windowAnswers.queries).toBe(0);
    expect(fake.keys).toEqual([]);
    expect(fake.tapPoints).toEqual([{ x: 249, y: 1466 }]);
  });

  it('type_text with a selector: the response carries the note too', async () => {
    const fake = loginFake();
    const { call } = await connect({ android: fake });
    const result = await call('type_text', { platform: 'android', selector: 'id:login_otp', text: '123456', configPath: missing() });
    expect(result.text).toBe('Filled id:login_otp (6 characters) (the soft keyboard covered id:login_otp; hidden before tapping)');
    expect(fake.tapPoints).toEqual([{ x: 540, y: 1966 }]);
  });

  it('the two keyboard sources never agree: an error response saying neither back nor the tap was sent', async () => {
    const fake = loginFake();
    fake.attachedKeyboard.witnessAnswers.current = 'hidden';
    const { call } = await connect({ android: fake });
    const result = await call('tap', { platform: 'android', selector: 'id:login_submit', configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('but the input method says no keyboard is shown, and the two still disagreed after 3000ms. Neither back nor the tap was sent');
    expect(result.text).toContain('From the MCP tools: look at the screen (ui_snapshot / screenshot), then tap again, or press_key back yourself if a keyboard is visibly up');
    expect(fake.keys).toEqual([]);
    expect(fake.taps).toEqual([]);
  });

  it('a keyboard that stays is an error response naming the recovery, and nothing is tapped', async () => {
    const fake = loginFake();
    fake.onKey = (_key, self) => {
      self.attachedKeyboard.windowAnswers.current = { state: 'shown', frame: KEYBOARD };
    };
    const { call } = await connect({ android: fake });
    const result = await call('tap', { platform: 'android', selector: 'id:login_submit', configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Pressed back to hide the soft keyboard covering id:login_submit, but back did not close it');
    expect(result.text).toContain('inspect the screen with ui_snapshot, then press_key back once more or tap a control above the keyboard');
    expect(fake.taps).toEqual([]);
  });
});

/**
 * A dead device's capture fails the `screenshot` tool: unrefused, `adb
 * exec-out screencap -p` exiting 0 with nothing would come back as a SETTLED
 * 0-byte image with no note. The adapter refuses it, naming its device and
 * command (adapters/screenshot-bytes.ts); the capture refuses an adapter that
 * returns 0 bytes anyway.
 */
describe('screenshot: an empty capture is an error, not an image', () => {
  it('the adapter\'s refusal reaches the agent as isError, with no image', async () => {
    const fake = home();
    fake.screenshot = async () => {
      throw new Error('`adb -s emulator-5554 exec-out screencap -p` on device emulator-5554 returned 0 bytes — not a PNG, though the command reported success');
    };
    const { call } = await connect({ android: fake });
    const result = await call('screenshot', { platform: 'android' });
    expect(result.isError).toBe(true);
    expect(result.images).toEqual([]);
    expect(result.text).toContain('`adb -s emulator-5554 exec-out screencap -p` on device emulator-5554 returned 0 bytes — not a PNG');
  });

  it('an adapter that returns 0 bytes anyway is refused by the capture', async () => {
    const fake = withFrames(home(), [Buffer.alloc(0)]);
    const { call } = await connect({ android: fake });
    const result = await call('screenshot', { platform: 'android' });
    expect(result.isError).toBe(true);
    expect(result.images).toEqual([]);
    expect(result.text).toContain('the device adapter returned an empty screenshot (0 bytes)');
  });
});

/** ensure_state and verify after a refused final capture: the report stands, no image block (run/run-reply.ts#finalFrame). */
describe('ensure_state and verify: a refused final screenshot is a ⚠ line, not an image or an error', () => {
  const refusing = () => {
    const fake = home();
    fake.screenshot = async () => {
      throw new Error('`adb -s emulator-5554 exec-out screencap -p` on device emulator-5554 returned 0 bytes — not a PNG');
    };
    return fake;
  };

  it('ensure_state: the report alone, with the ⚠ line', async () => {
    const { call } = await connect({ android: refusing() });
    const result = await call('ensure_state', { platform: 'android', state: 'home', configPath: await validConfig() });
    expect(result.isError).toBe(false);
    expect(result.shape).toEqual([['text']]);
    expect(result.text).toMatch(/\n⚠ screenshot: `adb -s emulator-5554 exec-out screencap -p`[^\n]*\nappAlive: true$/);
  });

  it('verify: the leg\'s section with the ⚠ line, and no image for it', async () => {
    const { call } = await connect({ android: refusing() });
    const result = await call('verify', { platforms: ['android'], state: 'home', configPath: await validConfig() });
    expect(result.isError).toBe(false);
    expect(result.shape).toEqual([['text']]);
    expect(result.text).toContain('## android\n');
    expect(result.text).toContain('⚠ screenshot: `adb -s emulator-5554 exec-out screencap -p`');
    expect(result.text).not.toContain('FAILED');
  });
});

/**
 * The assert tool on a device whose capture is refused: that assert fails closed, the rest is evaluated
 * (pixel-poll.ts's header).
 */
describe('assert: a refused capture is one failed assert, not a failed call', () => {
  it('the color assert FAILs with the transport message; the element assert beside it PASSes', async () => {
    const fake = home();
    fake.screenshot = async () => {
      throw new Error('`adb -s emulator-5554 exec-out screencap -p` on device emulator-5554 returned 0 bytes — not a PNG');
    };
    const { call } = await connect({ android: fake });
    const result = await call('assert', {
      platform: 'android',
      asserts: [{ element: { id: 'home_root' }, color: { expected: '#FFFFFF' }, timeout: '50ms' }, { element: { id: 'home_root' } }],
      configPath: missing(),
    });
    expect(result.text).toContain('1/2');
    expect(result.text).toContain('screenshot failed: `adb -s emulator-5554 exec-out screencap -p` on device emulator-5554 returned 0 bytes — not a PNG; failing closed, color unchecked');
    expect(result.text).toContain('PASS  element id:"home_root" exists');
  });
});

// D35 → L5 (ADR 0040): the tools pin no settle cadence, so an idb-wired adapter's fact (300) is the settle's, while
// type_text's value poll keeps its own 400 (fill.ts#DEFAULT_VALUE_POLL_MS). On virtual time: a fake read costs 0 ms.
describe('tap and type_text settle at the adapter\'s cadence (ADR 0040)', () => {
  beforeEach(() => {
    useVirtualTime();
  });
  afterEach(() => vi.useRealTimers());

  /** An iOS fake as the registry wires IosAdapter over IdbTreeSource: no oracle, the source's 300 as its fact. */
  const idbWired = () => {
    resetLayout();
    const fake = new FakeAdapter(
      { s: screen(el({ role: 'button', identifier: 'go' }), el({ role: 'textfield', identifier: 'amount' })) },
      's',
    );
    fake.platform = 'ios';
    fake.keyboardAdvice = 'ADVICE';
    fake.settleCadenceMs = IDB_SETTLE_CADENCE_MS;
    return fake;
  };

  it('tap: the settle pauses 300 between its two reads', async () => {
    const { call } = await connect({ ios: idbWired(), android: home() });
    resetSleeps();
    const result = await call('tap', { platform: 'ios', selector: 'id:go', configPath: missing() });
    expect(result.isError).toBe(false);
    expect(sleeps).toEqual([300]);
  });

  it('type_text with a selector: the settle pauses 300, and the value poll after a late typing stays 400', async () => {
    const fake = idbWired();
    lateTyping(fake);
    const { call } = await connect({ ios: fake, android: home() });
    resetSleeps();
    const result = await call('type_text', { platform: 'ios', selector: 'id:amount', text: 'abc', configPath: missing() });
    expect(result.isError).toBe(false);
    expect(fake.typed).toEqual(['abc']);
    expect(sleeps).toEqual([300, DEFAULT_FOCUS_DELAY_MS, 400]); // the settle, the focus delay, one value-poll round
  });
});

// A167: the bare note's "a longer timeout may be all it needs" is a flow step's and an assert's advice, each of which
// takes a timeout. The MCP tap and type_text take none: theirs says what the caller can do instead — assert the target
// present with a longer timeout first (ui-tree/miss.ts#bareNote).
describe('tap and type_text on a bare read: the bare note says what a call without a timeout can do (A167)', () => {
  beforeEach(() => {
    useVirtualTime();
  });
  afterEach(() => vi.useRealTimers());

  const NO_TIMEOUT_TAIL =
    'the screen had not rendered by the deadline; compare with screenshot, and asserting it present with a longer timeout first may be all it needs)';

  it.each([
    ['tap', {}],
    ['type_text', { text: 'abc' }],
  ])('%s on a dialog holding only a spinner', async (name, rest) => {
    const fake = new FakeAdapter({ s: spinnerDialog() }, 's');
    const { call } = await connect({ android: fake, ios: home() });
    const result = await call(name, { platform: 'android', selector: 'id:login', ...rest, configPath: missing() });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^Timed out after \d+ms waiting for element id:login to appear\n {2}\(the last UI tree read was bare, /);
    expect(result.text.endsWith(NO_TIMEOUT_TAIL)).toBe(true);
    expect(result.text).not.toContain('a longer timeout may be all it needs');
  });
});

