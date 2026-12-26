import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidAdapter } from '../../src/adapters/android.js';
import { ExecError, type ExecFn } from '../../src/adapters/exec.js';
import { FlowEngine } from '../../src/flow/engine.js';
import { parseConfig } from '../../src/flow/config.js';
import { EngineSession, launchApp } from '../../src/flow/launch.js';
import { deepLinkText, launchText, tapText } from '../../src/mcp/tool-text.js';
import { tapElement } from '../../src/interact/tap.js';
import { drawnOverStrip } from '../helpers/android-dumps.js';
import { resetSleeps } from '../helpers/sleep-recorder.js';
import { execErrorLikeExec } from '../helpers/exec-error.js';
import { NO_EYES } from '../helpers/eyes.js';

vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

beforeEach(() => {
  resetSleeps();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const fixture = (name: string) => readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

async function chooserUp(dump: string | Error = ''): Promise<AndroidAdapter> {
  const start = await fixture('am-start-p-api33-b11-chooser.txt');
  const focus = await fixture('dumpsys-window-focus-api33-b11-after-launch-intent-start.txt');
  const exec: ExecFn = async (_cmd, args) => {
    if (args.includes('uiautomator') && dump instanceof Error) throw dump;
    const stdout = args.includes('am') ? start : args.some((a) => a.startsWith('dumpsys window')) ? focus : args.includes('uiautomator') ? (dump as string) : '';
    return { stdout: Buffer.from(stdout), stderr: '' };
  };
  return new AndroidAdapter({ drawnOverStrip, serial: 'e', exec });
}

const NOTE =
  'Android has not brought dev.averi.lab forward yet: its chooser (android/com.android.internal.app.ResolverActivity) ' +
  'is in front, and dev.averi.lab is not. Take a ui_snapshot, tap the app you mean, then its "Just once" button if it ' +
  'shows one (never "Always": it changes the device\'s default for the intent it answers); press_key back drops the ' +
  'chooser. averi taps nothing itself. Naming the activity (`activity:` on the launch step / launch_app) starts it ' +
  'without the chooser.';

const LINK_FAILED_OPEN = (url: string) =>
  `Android has not opened ${url} yet: its chooser (android/com.android.internal.app.ResolverActivity) is in front, ` +
  'asking which app opens it. Take a ui_snapshot, tap the app you mean, then its "Just once" button if it shows one ' +
  '(never "Always": it changes the device\'s default for such links); press_key back drops the link. averi taps ' +
  'nothing itself.';

/**
 * As measured on API 33: without `--pct-syskeys 0` monkey exits 251 and starts nothing, with or without the chooser;
 * with it, it exits 0 and starts the app.
 */
async function adapterOverLabMonkey(focusNamesChooser: boolean): Promise<AndroidAdapter> {
  const started = await fixture('monkey-api33-d73-started-stdout.txt');
  const refused = execErrorLikeExec('adb -s e shell monkey', 251, await fixture('monkey-api33-b11-chooser-exit251-stderr.txt'), {
    stdout: await fixture('monkey-api33-b11-chooser-exit251-stdout.txt'),
  });
  const focus = await fixture(focusNamesChooser ? 'dumpsys-window-focus-api33-b11-after-launch-monkey.txt' : 'dumpsys-window-focus-api33-b10-launcher.txt');
  const before = await fixture('uiautomator-lab-resolver.xml');
  const after = await fixture('uiautomator-lab-open.xml');
  let launched = false;
  const exec: ExecFn = async (_cmd, args) => {
    if (args.includes('monkey')) {
      if (!args.join(' ').includes('--pct-syskeys 0')) throw refused;
      launched = true;
      return { stdout: Buffer.from(started), stderr: '' };
    }
    const answer = args.includes('uiautomator') ? (launched ? after : before) : args.some((a) => a.startsWith('dumpsys window')) ? focus : '';
    return { stdout: Buffer.from(answer), stderr: '' };
  };
  return new AndroidAdapter({ drawnOverStrip, serial: 'e', exec });
}

const LAB_CONFIG = `
app:
  android: { package: dev.averi.lab }
states:
  lab:
    detect: { element: { id: lab.open.A } }
    reach: [open]
flows:
  open:
    steps:
      - launch: {}
`;

describe("launch_app with no activity: the reply over the lab's monkey (D73)", () => {
  it.each([['from the launcher', false], ["a focus read would name the chooser, but monkey's success reads none", true]])('%s: Launched, no ⚠ line', async (_where, focusNamesChooser) => {
    const launched = await launchApp(await adapterOverLabMonkey(focusNamesChooser), undefined, new EngineSession(), { appId: 'dev.averi.lab' });
    expect(launchText('android', launched)).toBe('Launched dev.averi.lab on android');
  });

  it("a flow's `launch` step: one `launch` line, no `⚠ launch`, and the flow goes on", async () => {
    const trace = await FlowEngine.run(parseConfig(LAB_CONFIG), await adapterOverLabMonkey(true), { env: {}, session: new EngineSession() }, { flow: 'open' });
    expect(trace).toEqual([
      { action: 'flow open', detail: 'start' },
      { action: 'launch', detail: 'dev.averi.lab' },
      { action: 'flow open', detail: 'done' },
    ]);
  });

  it("ensure_state: the chooser's tree misses the state, the rung's launch starts, and the state is reached after it", async () => {
    const trace = await FlowEngine.run(parseConfig(LAB_CONFIG), await adapterOverLabMonkey(true), { env: {}, session: new EngineSession() }, { state: 'lab' });
    expect(trace).toEqual([
      { action: 'flow open', detail: 'start' },
      { action: 'launch', detail: 'dev.averi.lab' },
      { action: 'flow open', detail: 'done' },
      { action: 'state lab', detail: 'reached after open' },
    ]);
  });
});

describe('launch_app with no activity: a thrown monkey failure quotes the sent command (D73)', () => {
  const COMMAND = 'adb -s e shell monkey -p dev.averi.lab --pct-syskeys 0 --pct-nav 0 --pct-majornav 0 -c android.intent.category.LAUNCHER 1';
  const failingWith = (failure: (command: string) => ExecError): AndroidAdapter => {
    const exec: ExecFn = async (cmd, args) => {
      throw failure([cmd, ...args].join(' '));
    };
    return new AndroidAdapter({ drawnOverStrip, serial: 'e', exec });
  };
  const messageOf = (adapter: AndroidAdapter) =>
    launchApp(adapter, undefined, new EngineSession(), { appId: 'dev.averi.lab' }).then(() => 'launched', (e: Error) => e.message);

  it('adb gone', async () => {
    const adapter = failingWith((command) => new ExecError({ command, exitCode: 1, stderr: "adb: device 'e' not found\n" }));
    expect(await messageOf(adapter)).toBe(`Command failed (exit 1): ${COMMAND}\nadb: device 'e' not found`);
  });

  it('a timeout', async () => {
    const adapter = failingWith((command) => new ExecError({ command, exitCode: null, stderr: '', timedOut: true }));
    expect(await messageOf(adapter)).toBe(`Command timed out: ${COMMAND}`);
  });

  it("an exit with no `** ` line: monkey's stdout tail added", async () => {
    const adapter = failingWith((command) => new ExecError({ command, exitCode: 1, stderr: 'Error: something\n', stdout: Buffer.from('bash arg: 1\n') }));
    expect(await messageOf(adapter)).toBe(`Command failed (exit 1): ${COMMAND}\nError: something\nmonkey printed: bash arg: 1`);
  });
});

describe("launch_app's, the flow's and open_deep_link's replies over Android's chooser (D55b)", () => {
  it("launch_app's reply: the Launched headline, then the chooser note as its one ⚠ line", async () => {
    const launched = await launchApp(await chooserUp(), undefined, new EngineSession(), {
      appId: 'dev.averi.lab',
      intent: { action: 'android.intent.action.VIEW', data: 'averilab://shared/x' },
    });
    expect(launchText('android', launched)).toBe(`Launched dev.averi.lab on android\n⚠ ${NOTE}`);
  });

  it("a flow's launch: the `⚠ launch` line carries the chooser note, and the flow goes on", async () => {
    const cfg = parseConfig(`
app:
  android: { package: dev.averi.lab }
flows:
  open:
    steps:
      - launch:
          intent: { action: android.intent.action.VIEW, data: "averilab://shared/x" }
`);
    const trace = await FlowEngine.run(cfg, await chooserUp(), { env: {}, session: new EngineSession() }, { flow: 'open' });
    const at = trace.findIndex((t) => t.action === 'launch');
    expect(trace.slice(at, at + 2)).toEqual([
      { action: 'launch', detail: 'dev.averi.lab' },
      { action: '⚠ launch', detail: NOTE },
    ]);
    expect(trace.at(-1)).toEqual({ action: 'flow open', detail: 'done' });
  });

  it("open_deep_link's reply over the chooser is D55's, unchanged (batch-11's raise, as averi replied it)", async () => {
    const adapter = await chooserUp();
    const linked = await adapter.openDeepLink('averilab://shared/open');
    expect(deepLinkText('android', 'averilab://shared/open', linked)).toBe(LINK_FAILED_OPEN('averilab://shared/open'));
  });
});

const withDefault = (link: 'shared' | 'pair') =>
  readFileSync(new URL(`../fixtures/uiautomator-lab-resolver-with-default-${link}.xml`, import.meta.url), 'utf8');

const FAILED_DUMPS: [string, string | Error][] = [
  ['no XML', ''],
  ['"null root node"', 'ERROR: null root node returned by UiTestAutomationBridge.\n'],
  ['a failed dump', execErrorLikeExec('adb -s e exec-out uiautomator dump /dev/tty', 255, "adb: device 'e' not found\n")],
  ['a timed-out dump', execErrorLikeExec('adb -s e exec-out uiautomator dump /dev/tty', null, '', { timedOut: true })],
  ['another layout (the lab\'s own screen)', readFileSync(new URL('../fixtures/uiautomator-lab-open.xml', import.meta.url), 'utf8')],
  ['D55d: the with_default chooser of averilab://shared/open (batch-13 rerun 1)', withDefault('shared')],
  ['D55d: the with_default chooser of averilab://pair/open (batch-13 rerun 1)', withDefault('pair')],
];

describe("open_deep_link's, launch_app's and the flow's replies quote the chooser's sheet (D55c)", () => {
  const SHEET =
    'Its sheet "Open with" lists the apps "AveriLab" at (540, 1727), "AveriLab" ("AveriLab twin") at (540, 1881) and ' +
    'the buttons "Just once" at (723, 2058) (disabled), "Always" at (936, 2058) (disabled). Tap the app\'s row at its x ' +
    'and y (one tap only selects it and enables the buttons), then tap id:button_once (never id:button_always: it ' +
    'changes the device\'s default for ';
  const LINK_REPLY =
    'Android has not opened averilab://shared/open yet: its chooser (android/com.android.internal.app.ResolverActivity) ' +
    `is in front, asking which app opens it. ${SHEET}such links); press_key back drops the link. averi taps nothing ` +
    'itself.';
  const SHEET_NOTE =
    'Android has not brought dev.averi.lab forward yet: its chooser (android/com.android.internal.app.ResolverActivity) ' +
    `is in front, and dev.averi.lab is not. ${SHEET}the intent it answers); press_key back drops the chooser. averi ` +
    'taps nothing itself. Naming the activity (`activity:` on the launch step / launch_app) starts it without the ' +
    'chooser.';

  it("open_deep_link's reply: the chooser's title, its rows and buttons with their centres, then the advice", async () => {
    const adapter = await chooserUp(await fixture('uiautomator-lab-resolver.xml'));
    expect(deepLinkText('android', 'averilab://shared/open', await adapter.openDeepLink('averilab://shared/open'))).toBe(LINK_REPLY);
  });

  it("batch-11's selected chooser (a row tapped): the same reply, no \"(disabled)\"", async () => {
    const adapter = await chooserUp(await fixture('uiautomator-lab-resolver-selected.xml'));
    expect(deepLinkText('android', 'averilab://shared/open', await adapter.openDeepLink('averilab://shared/open'))).toBe(
      LINK_REPLY.replaceAll(' (disabled)', '').replace(' and enables the buttons', ''),
    );
  });

  it("launch_app's reply: Launched, then the note quoting the sheet as its one ⚠ line", async () => {
    const launched = await launchApp(await chooserUp(await fixture('uiautomator-lab-resolver.xml')), undefined, new EngineSession(), {
      appId: 'dev.averi.lab',
      intent: { action: 'android.intent.action.VIEW', data: 'averilab://shared/x' },
    });
    expect(launchText('android', launched)).toBe(`Launched dev.averi.lab on android\n⚠ ${SHEET_NOTE}`);
  });

  it("a flow's launch: the `⚠ launch` line quotes the sheet, and the flow goes on", async () => {
    const cfg = parseConfig(`
app:
  android: { package: dev.averi.lab }
flows:
  open:
    steps:
      - launch:
          intent: { action: android.intent.action.VIEW, data: "averilab://shared/x" }
`);
    const trace = await FlowEngine.run(cfg, await chooserUp(await fixture('uiautomator-lab-resolver.xml')), { env: {}, session: new EngineSession() }, { flow: 'open' });
    const at = trace.findIndex((t) => t.action === 'launch');
    expect(trace.slice(at, at + 2)).toEqual([
      { action: 'launch', detail: 'dev.averi.lab' },
      { action: '⚠ launch', detail: SHEET_NOTE },
    ]);
    expect(trace.at(-1)).toEqual({ action: 'flow open', detail: 'done' });
  });

  it.each(FAILED_DUMPS)('%s: open_deep_link\'s and launch_app\'s replies are D55\'s and D55b\'s, byte for byte', async (_dump, dump) => {
    const linked = await (await chooserUp(dump)).openDeepLink('averilab://shared/open');
    expect(deepLinkText('android', 'averilab://shared/open', linked)).toBe(LINK_FAILED_OPEN('averilab://shared/open'));
    const launched = await launchApp(await chooserUp(dump), undefined, new EngineSession(), {
      appId: 'dev.averi.lab',
      intent: { action: 'android.intent.action.VIEW', data: 'averilab://shared/x' },
    });
    expect(launchText('android', launched)).toBe(`Launched dev.averi.lab on android\n⚠ ${NOTE}`);
  });

  it.each(['shared', 'pair'] as const)("D55d: averilab://%s/open over its own with_default tree: open_deep_link's reply as batch-13 rerun 1 recorded it, byte for byte", async (link) => {
    const url = `averilab://${link}/open`;
    const adapter = await chooserUp(withDefault(link));
    expect(deepLinkText('android', url, await adapter.openDeepLink(url))).toBe(LINK_FAILED_OPEN(url));
  });
});

async function chooserTree(): Promise<{ adapter: AndroidAdapter; taps: string[] }> {
  const xml = await fixture('uiautomator-lab-resolver.xml');
  const taps: string[] = [];
  const exec: ExecFn = async (_cmd, args) => {
    const line = args.join(' ');
    if (line.includes('input tap')) taps.push(line.slice(line.indexOf('input tap')));
    return { stdout: Buffer.from(line.includes('uiautomator') ? xml : ''), stderr: '' };
  };
  return { adapter: new AndroidAdapter({ drawnOverStrip, serial: 'e', exec }), taps };
}

describe("tap's reply on Android's chooser (D66): warned on a disabled button, never refused", () => {
  const WARN = '⚠ The tree marks the target disabled, the tap may do nothing; read again before relying on it.';

  it.each([
    ['id:button_once', 'input tap 723 2058'],
    ['text:"Always"', 'input tap 936 2058'],
  ])('%s: tapped at its centre, and the ⚠ line follows the Tapped line', async (selector, sent) => {
    const { adapter, taps } = await chooserTree();
    const tapped = await tapElement(adapter, selector, { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs: 200, pollMs: 2 });
    expect(taps).toEqual([sent]);
    expect(tapText(selector, tapped)).toBe(`Tapped ${selector}\n${WARN}`);
  });

  it('a row\'s app name (enabled): the reply is the one Tapped line, nothing more', async () => {
    const { adapter, taps } = await chooserTree();
    const tapped = await tapElement(adapter, 'text:"AveriLab twin"', { eyes: NO_EYES, ambiguous: 'refuse', timeoutMs: 200, pollMs: 2 });
    expect(taps).toHaveLength(1);
    expect(tapText('text:"AveriLab twin"', tapped)).toBe('Tapped text:"AveriLab twin"');
  });
});
