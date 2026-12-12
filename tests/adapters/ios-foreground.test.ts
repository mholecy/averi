import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IosAdapter } from '../../src/adapters/ios.js';
import { IdbTreeSource, type ApplicationLabel, type IosTreeSource } from '../../src/adapters/ios-tree-source.js';
import { awaitForeground, FOREGROUND_POLL_MS } from '../../src/adapters/ios-foreground.js';
import { FOREGROUND_WAIT_MS } from '../../src/adapters/types.js';
import { Verifier } from '../../src/verify/assert.js';
import type { ExecFn, ExecResult } from '../../src/adapters/exec.js';
import { resetSleeps, sleeps } from '../helpers/sleep-recorder.js';
import { appinfo } from '../helpers/simctl-appinfo.js';
import { launchText } from '../../src/mcp/tool-text.js';
import { EngineSession, launchApp } from '../../src/flow/launch.js';
import { appHolderText } from '../../src/interact/app-holder-text.js';
import { launchTextOf } from '../helpers/app-holder.js';
import { IDB_TYPING } from '../helpers/ios-typing.js';
import { useVirtualTime } from '../helpers/virtual-time.js';
import { execErrorLikeExec } from '../helpers/exec-error.js';
import { FakeAdapter, screen } from '../helpers/fake.js';
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine } from '../../src/flow/engine.js';

// The one sleep owner, recorded and not waited on; under virtual time
// (tests/helpers/virtual-time.ts) each recorded sleep moves both clocks by
// its length, so the wait's deadline plays out in virtual time.
vi.mock('../../src/util/sleep.js', () => import('../helpers/sleep-recorder.js'));

// docs/bugs/2026-10-09-ios-launch-app-reads-previous-apps-tree.md, measured
// on iOS 27.0 with idb: `launch_app com.apple.MobileAddressBook` from the
// bank app returned in 0.8 s, and the next two describe-all reads were still
// the bank app's whole tree — headed by an Application labelled "Skeleton
// Internal" — with Contacts' from the third. An `absent:` assert right after
// passed on the bank's tree, 3 of 3. The payloads below are shaped like
// those reads (and like the triage repro that pinned the bug at c11d179).
const f = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const BANK = JSON.stringify([
  { type: 'Application', AXLabel: 'Skeleton Internal', frame: f(0, 0, 402, 874) },
  { type: 'TextField', AXLabel: 'Search', AXUniqueId: 'accounts.detail.search_field', frame: f(16, 120, 370, 40) },
  { type: 'StaticText', AXLabel: 'Something went wrong', frame: f(16, 200, 370, 20) },
  { type: 'Button', AXLabel: 'Accounts', frame: f(0, 790, 100, 50) },
]);
const CONTACTS = JSON.stringify([
  { type: 'Application', AXLabel: 'Contacts', frame: f(0, 0, 402, 874) },
  { type: 'Other', AXLabel: 'New Contact', AXUniqueId: 'New Contact', frame: f(0, 78, 402, 54) },
  { type: 'Button', AXLabel: 'Cancel', frame: f(16, 90, 60, 30) },
]);
/** SpringBoard during a cold launch (2026-10-08): its Application is labelled ' '. */
const SPRINGBOARD = JSON.stringify([
  { type: 'Application', AXLabel: ' ', frame: f(0, 0, 402, 874) },
  { type: 'StaticText', AXLabel: '18:29', frame: f(50, 22, 48, 22) },
  { type: 'Button', AXLabel: 'Contacts', AXUniqueId: 'Contacts', frame: f(-2, 234, 406, 406) },
]);
/** idb's launch transient: a lone 0×0 Application — IdbEmptyTreeError. */
const EMPTY = JSON.stringify([{ type: 'Application', AXLabel: 'Contacts', frame: f(0, 0, 0, 0) }]);

const CONTACTS_INFO = appinfo('Contacts', 'Contacts');
/** The bank app's names, as `simctl appinfo com.finshape.dbosbanking` would list them (the measured label). */
const BANK_INFO = appinfo('"Skeleton Internal"', 'Runner');
/** appinfo per bundle: the bank app's for its id, Contacts' for every other. */
const perBundle = (bundle: string) => (bundle === 'com.finshape.dbosbanking' ? BANK_INFO : CONTACTS_INFO);

/**
 * An exec whose describe-all answers in turn from `reads` (the last repeats),
 * and whose `simctl appinfo` answers `info` (an Error rejects; a function
 * answers per bundle id). Every command line is recorded. `took` is how long
 * a read or an appinfo takes, in virtual time; `stepWall` sets the wall
 * clock alone by its ms (a wall clock set under the process) inside the
 * n-th describe-all (from 0) or the appinfo.
 */
function device(
  reads: string[],
  info: string | Error | ((bundle: string) => string) = CONTACTS_INFO,
  took: { readMs?: number; appinfoMs?: number } = {},
  stepWall: { read?: number; appinfo?: true; ms: number } | undefined = undefined,
) {
  const calls: string[] = [];
  /** The virtual time each describe-all STARTED at, on the elapsed clock. */
  const readStarts: number[] = [];
  let read = 0;
  const fn: ExecFn = async (cmd, args): Promise<ExecResult> => {
    const full = [cmd, ...args].join(' ');
    calls.push(full);
    const out = (s: string) => ({ stdout: Buffer.from(s), stderr: '' });
    if (full.startsWith('idb ui describe-all')) {
      readStarts.push(performance.now());
      if (took.readMs !== undefined) vi.advanceTimersByTime(took.readMs);
      if (stepWall?.read === read) vi.setSystemTime(Date.now() + stepWall.ms);
      return out(reads[Math.min(read++, reads.length - 1)]);
    }
    if (full.startsWith('xcrun simctl appinfo') && took.appinfoMs !== undefined) vi.advanceTimersByTime(took.appinfoMs);
    if (full.startsWith('xcrun simctl appinfo') && stepWall?.appinfo === true) vi.setSystemTime(Date.now() + stepWall.ms);
    if (full.startsWith('idb describe --json')) return out(JSON.stringify({ screen_dimensions: { width_points: 402, height_points: 874 } }));
    if (full.startsWith('xcrun simctl appinfo')) {
      if (info instanceof Error) throw info;
      return out(typeof info === 'function' ? info(args.at(-1)!) : info);
    }
    return out('');
  };
  const adapter = new IosAdapter({ udid: 'AAAA-1111', exec: fn, treeSource: new IdbTreeSource({ udid: 'AAAA-1111', exec: fn }) });
  return {
    adapter,
    describeAlls: () => calls.filter((c) => c.startsWith('idb ui describe-all')).length,
    appinfos: () => calls.filter((c) => c.startsWith('xcrun simctl appinfo')),
    calls,
    readStarts,
  };
}

/**
 * An IosAdapter over a WDA-kind source whose applicationLabel answers in turn
 * from `answers` (the last repeats; an Error rejects) — WdaTreeSource's
 * answers, WdaServer's fakes being wda-tree-source.test.ts's. Every exec
 * command line is recorded.
 */
function wdaDevice(answers: Array<ApplicationLabel | Error>) {
  const calls: string[] = [];
  let asked = 0;
  const source: IosTreeSource = {
    kind: 'wda',
    read: () => Promise.reject(new Error('unused')),
    applicationLabel: async () => {
      const a = answers[Math.min(asked++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return a;
    },
    dispose: () => Promise.resolve(),
    ...IDB_TYPING,
  };
  const exec: ExecFn = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    return { stdout: Buffer.alloc(0), stderr: '' };
  };
  return { adapter: new IosAdapter({ udid: 'AAAA-1111', exec, treeSource: source }), calls, asks: () => asked };
}

const LAB: ApplicationLabel = { kind: 'bundle', bundleId: 'dev.averi.lab' };
const CONTACTS_APP: ApplicationLabel = { kind: 'bundle', bundleId: 'com.apple.MobileAddressBook' };
const SPRINGBOARD_APP: ApplicationLabel = { kind: 'bundle', bundleId: 'com.apple.springboard' };

beforeEach(() => {
  resetSleeps();
  useVirtualTime();
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // the accessibility-write announcement
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('IosAdapter.launch waits until the tree is the launched app\'s', () => {
  it('the bound and the pause are the documented ones: 3 s, 200 ms', () => {
    expect(FOREGROUND_WAIT_MS).toBe(3_000);
    expect(FOREGROUND_POLL_MS).toBe(200);
  });

  it('already in front at the first read: one describe-all, one appinfo, no wait, no note', async () => {
    const d = device([CONTACTS]);
    expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'none' });
    expect(d.describeAlls()).toBe(1);
    expect(d.appinfos()).toEqual(['xcrun simctl appinfo AAAA-1111 com.apple.MobileAddressBook']);
    expect(sleeps).toEqual([]);
    // after the launch itself, never before it
    const launchedAt = d.calls.indexOf('xcrun simctl launch AAAA-1111 com.apple.MobileAddressBook');
    expect(launchedAt).toBeGreaterThanOrEqual(0);
    expect(launchedAt).toBeLessThan(d.calls.findIndex((c) => c.startsWith('idb ui describe-all')));
  });

  it("the measured switch — the previous app's tree for two reads — is waited out: three reads, two pauses, no note", async () => {
    const d = device([BANK, BANK, CONTACTS]);
    expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'none' });
    expect(d.describeAlls()).toBe(3);
    expect(sleeps).toEqual([FOREGROUND_POLL_MS, FOREGROUND_POLL_MS]);
    expect(d.appinfos()).toHaveLength(1); // looked up once per wait, not per read
  });

  it('SpringBoard (a cold launch, its Application labelled " ") is waited out the same way', async () => {
    const d = device([SPRINGBOARD, CONTACTS]);
    expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'none' });
    expect(d.describeAlls()).toBe(2);
  });

  it("idb's empty tree (the launch transient) is a miss, not a stop: read on until the app's tree", async () => {
    const d = device([EMPTY, EMPTY, CONTACTS]);
    expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'none' });
    expect(d.describeAlls()).toBe(3);
  });

  it('CFBundleName counts as the app\'s name too', async () => {
    const d = device([BANK, CONTACTS], appinfo('"Kontakte"', 'Contacts'));
    expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'none' });
    expect(d.describeAlls()).toBe(2);
  });

  /**
   * docs/bugs/2026-10-09-ios-launch-give-up-note-says-ignore-when-tree-is-stale.md (11:25:29, at 347e70d) — THE MEASURED
   * CASE: the session's first launch, the bank app in front since before the server started (never launched by it, so its
   * names are unknown here); the screenshot showed Contacts while idb served "Skeleton Internal" >= 4.5 s after the launch and
   * Contacts' only by ~15 s. The old note said "If the screenshot shows com.apple.MobileAddressBook … this can be ignored":
   * the screenshot did, and ignoring it was the wrong-app read. The note: the previous app's until proven otherwise,
   * and the localized reading only past a 20 s re-read — never on the screenshot alone.
   */
  it('never in front, the label no app averi launched (the measured case): reads until the bound and no longer, then a note: the previous app\'s tree until a read says otherwise, a localized name only past 20 s', async () => {
    const d = device([BANK]);
    const started = performance.now();
    const outcome = await d.adapter.launch('com.apple.MobileAddressBook');
    // Instant reads: one every pause, the last one STARTED a pause before the deadline — no pause is taken that would end on it.
    const rounds = FOREGROUND_WAIT_MS / FOREGROUND_POLL_MS - 1;
    expect(sleeps).toEqual(Array(rounds).fill(FOREGROUND_POLL_MS));
    expect(d.describeAlls()).toBe(rounds + 1);
    expect(d.readStarts.at(-1)! - started).toBe(FOREGROUND_WAIT_MS - FOREGROUND_POLL_MS);
    expect(launchTextOf(outcome)).toBe(
      '3 s after launching com.apple.MobileAddressBook ("Contacts"), the UI tree was still the app labelled "Skeleton Internal" — ' +
        "iOS can hand idb the previous app's tree for a second or more after an app switch, so a read now may judge the wrong app " +
        '(an absent check passes on it). Treat the tree as the previous app\'s until a read is labelled "Contacts": after an app ' +
        "switch idb was measured serving the previous app's tree for 4.5 s and more. Only if a read 20 s or more after the launch is " +
        'still labelled "Skeleton Internal" while the screenshot shows com.apple.MobileAddressBook is that label its on-screen ' +
        'name (a localized display name its Info.plist does not carry), and this note can be ignored. The screenshot alone ' +
        "cannot tell them apart: it shows the launched app before idb's tree does",
    );
  });

  /**
   * The same switch when averi itself launched the app being left (a flow or session that opened the bank app first):
   * its names are cached, so the label is known to be ANOTHER app's — the note says whose tree it is and nothing else.
   */
  it('never in front, the label the name of an app averi launched earlier: the note says the tree is still that app\'s — no localized-name reading, no screenshot test', async () => {
    const d = device([BANK], perBundle);
    expect(await d.adapter.launch('com.finshape.dbosbanking')).toEqual({ holder: 'none' }); // its names now known to the adapter
    const outcome = await d.adapter.launch('com.apple.MobileAddressBook');
    expect(launchTextOf(outcome)).toBe(
      '3 s after launching com.apple.MobileAddressBook ("Contacts"), the UI tree was still the app labelled "Skeleton Internal" — ' +
        "iOS can hand idb the previous app's tree for a second or more after an app switch, so a read now may judge the wrong app " +
        '(an absent check passes on it). "Skeleton Internal" is the name of com.finshape.dbosbanking, which averi ' +
        "launched, opened a link to or checked the liveness of earlier, not of com.apple.MobileAddressBook: the tree is " +
        "still that app's, even if the screenshot already shows " +
        "com.apple.MobileAddressBook (it switches before idb's tree does) — read again before trusting what the tree says",
    );
    expect(launchTextOf(outcome)).not.toMatch(/localized|can be ignored/);
  });

  it('a known name is matched by any of that app\'s names — its CFBundleName too', async () => {
    const d = device([BANK.replace('Skeleton Internal', 'Runner')], perBundle);
    await d.adapter.launch('com.finshape.dbosbanking'); // "Runner" is its CFBundleName: a match, names cached
    expect(launchTextOf(await d.adapter.launch('com.apple.MobileAddressBook'))).toContain(
      '"Runner" is the name of com.finshape.dbosbanking, which averi launched, opened a link to or checked the liveness ' +
        'of earlier',
    );
  });

  it('reads that take time: no read STARTS at or after the deadline', async () => {
    const d = device([BANK], CONTACTS_INFO, { readMs: 150 });
    const started = performance.now();
    await d.adapter.launch('com.apple.MobileAddressBook');
    expect(d.readStarts.length).toBeGreaterThan(1);
    for (const at of d.readStarts) expect(at - started).toBeLessThan(FOREGROUND_WAIT_MS);
    // and the window was used: the last read started within one read-and-pause of its end
    expect(d.readStarts.at(-1)! - started).toBeGreaterThanOrEqual(FOREGROUND_WAIT_MS - 150 - FOREGROUND_POLL_MS);
  });

  it("a slow appinfo is added to the window, not taken from it: the stale window is still waited out", async () => {
    const d = device([BANK, BANK, CONTACTS], CONTACTS_INFO, { appinfoMs: 5_000 });
    expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'none' });
    expect(d.describeAlls()).toBe(3);
  });

  // The wait's window is on the elapsed clock (util/clock.ts#monotonicNow): a wall clock set under the process — NTP,
  // a user, a VM resumed — neither cuts it nor stretches it, and a slow appinfo is added on the same clock.
  it('a wall clock set forward a day during the first read cuts nothing: the stale window is still waited out', async () => {
    const d = device([BANK, BANK, CONTACTS], CONTACTS_INFO, {}, { read: 0, ms: 86_400_000 });
    expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'none' });
    expect(d.describeAlls()).toBe(3);
  });

  it('a wall clock set back an hour during the first read stretches nothing: reads until the bound and no longer', async () => {
    // Contacts from the 41st read on: a wait an hour long would end matched, not on its 3 s bound.
    const d = device([...Array<string>(40).fill(BANK), CONTACTS], CONTACTS_INFO, {}, { read: 0, ms: -3_600_000 });
    const outcome = await d.adapter.launch('com.apple.MobileAddressBook');
    expect(d.describeAlls()).toBe(FOREGROUND_WAIT_MS / FOREGROUND_POLL_MS);
    expect(launchTextOf(outcome)).toMatch(/^3 s after launching com\.apple\.MobileAddressBook \("Contacts"\), the UI tree was still the app labelled "Skeleton Internal"/);
  });

  // The two appinfo cases pin that the appinfo's extension is measured on the deadline's own clock: a wait all on the
  // wall clock passes them too (its `+= now − asked` moved with a step as its deadline check did), one that mixes fails.
  it('a wall clock set back an hour during the appinfo takes nothing from the window: the stale window is still waited out', async () => {
    const d = device([BANK, BANK, CONTACTS], CONTACTS_INFO, {}, { appinfo: true, ms: -3_600_000 });
    expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'none' });
    expect(d.describeAlls()).toBe(3);
  });

  it('a wall clock set forward a day during the appinfo adds nothing to the window: reads until the bound and no longer', async () => {
    const d = device([...Array<string>(40).fill(BANK), CONTACTS], CONTACTS_INFO, {}, { appinfo: true, ms: 86_400_000 });
    const outcome = await d.adapter.launch('com.apple.MobileAddressBook');
    expect(d.describeAlls()).toBe(FOREGROUND_WAIT_MS / FOREGROUND_POLL_MS);
    expect(launchTextOf(outcome)).toMatch(/^3 s after launching com\.apple\.MobileAddressBook/);
  });

  it("never past SpringBoard: the note calls it SpringBoard's, not \" \"", async () => {
    const outcome = await device([SPRINGBOARD]).adapter.launch('com.apple.MobileAddressBook');
    expect(launchTextOf(outcome)).toMatch(/the UI tree was still SpringBoard's \(the home screen or the launch animation\) — /);
    // never "a localized display name": SpringBoard is not the app under another name
    expect(launchTextOf(outcome)).toMatch(
      /\(an absent check passes on it\)\. Read again before trusting a read \(the screenshot switches before the tree\)\. A screenshot does tell one thing here: whether a system alert is in front \(answer it\) or the home screen still is$/,
    );
  });

  it('a check whose names() lists none (the ForegroundCheck contract allows it): the note quotes no empty name — "labelled with one of its names", never "labelled :"', async () => {
    const note = launchTextOf(await awaitForeground({
      bundleId: 'com.apple.MobileAddressBook',
      label: async () => ({ kind: 'label', label: 'Skeleton Internal' }),
      names: async () => [],
      ownerOf: () => undefined,
      source: 'idb',
    }));
    expect(note).toMatch(/^3 s after launching com\.apple\.MobileAddressBook, the UI tree/);
    expect(note).toMatch(/Treat the tree as the previous app's until a read is labelled with one of com\.apple\.MobileAddressBook's names: after/);
    expect(note).not.toMatch(/labelled :/);
  });

  it('empty for the whole bound: a note that nothing was checked', async () => {
    const outcome = await device([EMPTY]).adapter.launch('com.apple.MobileAddressBook');
    expect(launchTextOf(outcome)).toBe(
      "idb's tree stayed empty for the 3 s averi waited after launching com.apple.MobileAddressBook, so which app is in " +
        'front was not checked — read again before trusting a read (the screenshot switches before the tree)',
    );
  });

  it('a stale label, then empty to the bound: the note names the stale label, the last thing actually read', async () => {
    const outcome = await device([BANK, EMPTY]).adapter.launch('com.apple.MobileAddressBook');
    expect(launchTextOf(outcome)).toMatch(/the UI tree was still the app labelled "Skeleton Internal"/);
  });
});

describe('IosAdapter.launch — the wait fails open: it never fails a launch and never waits on what it cannot tell', () => {
  it('a read error other than the empty tree: stops at once, with a note quoting its first line', async () => {
    const source: IosTreeSource = {
      kind: 'idb',
      read: () => Promise.reject(new Error('unused')),
      applicationLabel: () => Promise.reject(new Error('idb: connection refused\nstack…')),
      dispose: () => Promise.resolve(),
      ...IDB_TYPING,
    };
    const outcome = await new IosAdapter({ udid: 'AAAA-1111', exec: async () => ({ stdout: Buffer.alloc(0), stderr: '' }), treeSource: source }).launch('com.app');
    expect(launchTextOf(outcome)).toBe(
      'could not check that com.app is in front (idb: connection refused) — for a moment after an app switch iOS can hand ' +
        "idb the previous app's tree; read again before trusting a read (the screenshot switches before the tree)",
    );
    expect(sleeps).toEqual([]);
  });

  // A203: the note quotes a read error's first line; its later lines ride on the answer as data, and the launch's
  // reply says them once on A165's `↳ read error` line beneath the note.
  const failingRead = (message: string) =>
    new IosAdapter({
      udid: 'AAAA-1111',
      exec: async () => ({ stdout: Buffer.alloc(0), stderr: '' }),
      treeSource: {
        kind: 'idb',
        read: () => Promise.reject(new Error('unused')),
        applicationLabel: () => Promise.reject(new Error(message)),
        dispose: () => Promise.resolve(),
        ...IDB_TYPING,
      },
    });
  const NOTE =
    'could not check that com.app is in front (idb: connection refused) — for a moment after an app switch iOS can hand ' +
    "idb the previous app's tree; read again before trusting a read (the screenshot switches before the tree)";

  it("a read error with later lines: the note quotes its first line, the rest carried, said on the reply's `↳ read error` line", async () => {
    const adapter = failingRead('idb: connection refused\nRestart idb:\n  idb kill');
    expect(await adapter.launch('com.app')).toEqual({ holder: 'unknown', wait: 'unchecked', app: 'com.app', detail: NOTE, readAdvice: 'Restart idb: idb kill' });
    const launched = await launchApp(adapter, undefined, new EngineSession(), { appId: 'com.app' });
    expect(launchText('ios', launched)).toBe(`Launched com.app on ios\n⚠ ${NOTE}\n↳ read error: Restart idb: idb kill`);
  });

  it('…and one of one line carries none: the reply is the note alone', async () => {
    const adapter = failingRead('idb: connection refused');
    expect(await adapter.launch('com.app')).not.toHaveProperty('readAdvice');
    const launched = await launchApp(adapter, undefined, new EngineSession(), { appId: 'com.app' });
    expect(launchText('ios', launched)).toBe(`Launched com.app on ios\n⚠ ${NOTE}`);
  });

  it('appinfo fails: stops after one read WITH a note quoting it — and the next launch asks again (a failure is not cached)', async () => {
    const d = device([BANK], new Error('Command failed: xcrun simctl appinfo\nmore'));
    const outcome = await d.adapter.launch('com.apple.MobileAddressBook');
    expect(launchTextOf(outcome)).toMatch(/^could not check that com\.apple\.MobileAddressBook is in front \(.*Command failed: xcrun simctl appinfo\) — /);
    // No tree read failed: appinfo's later lines are no read error's advice (A203).
    expect(outcome).not.toHaveProperty('readAdvice');
    expect(d.describeAlls()).toBe(1);
    expect(sleeps).toEqual([]);
    await d.adapter.launch('com.apple.MobileAddressBook');
    expect(d.appinfos()).toHaveLength(2);
  });

  // A208: an appinfo that exec failed is quoted by what failed first (ExecError.causeFirst), never by its argv — under
  // simctl's header, the line after it; its later lines go on no line of their own: the advice is the note's, read again.
  const APPINFO_ARGV = 'xcrun simctl appinfo AAAA-1111 com.apple.MobileAddressBook';
  const appinfoNote = (why: string) =>
    `could not check that com.apple.MobileAddressBook is in front (${why}) — for a moment after an app switch iOS can ` +
    "hand idb the previous app's tree; read again before trusting a read (the screenshot switches before the tree)";
  const SIM_ERROR = 'An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):';

  it('appinfo exits non-zero (A208): the note quotes simctl and the cause under its header, no argv and no `↳` line, in launch_app\'s reply and a flow\'s trace', async () => {
    const d = device([BANK], execErrorLikeExec(APPINFO_ARGV, 149, `${SIM_ERROR}\nUnable to lookup in current state: Shutdown\n`));
    const note = appinfoNote('simctl exited 149: Unable to lookup in current state: Shutdown (com.apple.CoreSimulator.SimError, code 405)');
    expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'unknown', wait: 'unchecked', app: 'com.apple.MobileAddressBook', detail: note });
    const launched = await launchApp(d.adapter, undefined, new EngineSession(), { appId: 'com.apple.MobileAddressBook' });
    expect(launchText('ios', launched)).toBe(`Launched com.apple.MobileAddressBook on ios\n⚠ ${note}`);
    const flow = parseConfig('app: { ios: { bundleId: com.apple.MobileAddressBook } }\nflows:\n  f:\n    steps:\n      - launch: {}\n');
    const fake = new FakeAdapter({ s: screen() }, 's');
    fake.platform = 'ios';
    fake.launch = () => d.adapter.launch('com.apple.MobileAddressBook');
    const trace = await FlowEngine.run(flow, fake, { session: new EngineSession(), env: {} }, { flow: 'f' });
    expect(trace.slice(1, -1)).toEqual([
      { action: 'launch', detail: 'com.apple.MobileAddressBook' },
      { action: '⚠ launch', detail: note },
    ]);
  });

  it('appinfo times out (A208): `simctl timed out`, not the argv', async () => {
    const d = device([BANK], execErrorLikeExec(APPINFO_ARGV, null, '', { timedOut: true }));
    expect(launchTextOf(await d.adapter.launch('com.apple.MobileAddressBook'))).toBe(appinfoNote('simctl timed out'));
  });

  it('appinfo lists neither name nor Path (a format drift, or not installed): a note saying so, not a silent pass — and asked again next launch', async () => {
    const d = device([BANK], '');
    expect(launchTextOf(await d.adapter.launch('com.apple.MobileAddressBook'))).toBe(
      'could not check that com.apple.MobileAddressBook is in front (simctl appinfo listed neither CFBundleDisplayName nor ' +
        "CFBundleName) — for a moment after an app switch iOS can hand idb the previous app's tree; " +
        'read again before trusting a read (the screenshot switches before the tree)',
    );
    expect(d.describeAlls()).toBe(1);
    expect(launchTextOf(await d.adapter.launch('com.apple.MobileAddressBook'))).toMatch(/listed neither CFBundleDisplayName nor CFBundleName/);
    expect(d.appinfos()).toHaveLength(2);
  });

  it('appinfo lists a Path but no name: the note on every launch, from the cache (D33: the liveness check uses that Path)', async () => {
    const d = device([BANK], appinfo(undefined, undefined, { path: '/x/AAAA-1111/data/Containers/Bundle/Application/G/C.app' }));
    expect(launchTextOf(await d.adapter.launch('com.apple.MobileAddressBook'))).toMatch(/listed neither CFBundleDisplayName nor CFBundleName/);
    expect(launchTextOf(await d.adapter.launch('com.apple.MobileAddressBook'))).toMatch(/listed neither CFBundleDisplayName nor CFBundleName/);
    expect(d.appinfos()).toHaveLength(1);
  });

  it('names found are cached per bundle: a second launch of the same bundle asks appinfo nothing', async () => {
    const d = device([CONTACTS]);
    await d.adapter.launch('com.apple.MobileAddressBook');
    await d.adapter.launch('com.apple.MobileAddressBook');
    expect(d.appinfos()).toHaveLength(1);
  });

  // A read that cannot say whose tree it is (no Application,
  // or an unlabelled one — unmeasured, and possibly idb's full-frame launch
  // transient) is a poll miss, not a stop, so a cold launch keeps its wait.
  const BUTTON = { type: 'Button', AXLabel: 'Cancel', frame: f(16, 90, 60, 30) };
  const UNSAYABLE = [
    JSON.stringify([BUTTON]),
    JSON.stringify([{ type: 'Application', frame: f(0, 0, 402, 874) }, BUTTON]),
    JSON.stringify([{ type: 'Application', AXLabel: '', frame: f(0, 0, 402, 874) }, BUTTON]),
  ];

  it('an unlabelled read, then the app\'s: read on, match, no note — the unlabelled read cost one pause', async () => {
    for (const payload of UNSAYABLE) {
      resetSleeps();
      const d = device([payload, CONTACTS]);
      expect(await d.adapter.launch('com.apple.MobileAddressBook')).toEqual({ holder: 'none' });
      expect(d.describeAlls()).toBe(2);
      expect(d.appinfos()).toHaveLength(1); // asked only once a label could be compared
    }
  });

  it('unlabelled to the deadline: never silent — a note saying it could not check; no appinfo asked', async () => {
    for (const payload of UNSAYABLE) {
      const d = device([payload]);
      expect(launchTextOf(await d.adapter.launch('com.apple.MobileAddressBook'))).toBe(
        "could not check that com.apple.MobileAddressBook is in front (the tree's Application element had no label, or there " +
          "was none, for the 3 s averi waited) — for a moment after an app switch iOS can hand idb the previous app's tree; " +
          'read again before trusting a read (the screenshot switches before the tree)',
      );
      expect(d.describeAlls()).toBe(FOREGROUND_WAIT_MS / FOREGROUND_POLL_MS);
      expect(d.appinfos()).toEqual([]);
    }
  });

  it('a stale label outranks a later unlabelled read in the note: the last real label read is named', async () => {
    const outcome = await device([BANK, UNSAYABLE[1]]).adapter.launch('com.apple.MobileAddressBook');
    expect(launchTextOf(outcome)).toMatch(/the UI tree was still the app labelled "Skeleton Internal"/);
  });

  it('an unlabelled read, then only empty trees: the note is the unlabelled one — the most telling thing read', async () => {
    const outcome = await device([UNSAYABLE[1], EMPTY]).adapter.launch('com.apple.MobileAddressBook');
    expect(launchTextOf(outcome)).toMatch(/^could not check that .* \(the tree's Application element had no label/);
  });

  it('a WDA source that is not up: no ask beyond the declined one, no appinfo, no note', async () => {
    const d = wdaDevice([{ kind: 'declined' }]);
    const answer = await d.adapter.launch('dev.averi.lab');
    expect(answer).toEqual({ holder: 'unknown', wait: 'not-asked', app: 'dev.averi.lab' });
    expect(launchTextOf(answer)).toBeUndefined();
    expect(d.asks()).toBe(1);
    expect(d.calls.filter((c) => c.includes('appinfo') || c.startsWith('idb'))).toEqual([]);
    expect(sleeps).toEqual([]);
  });

  // D49a: only a link to the project's own scheme waits (tests/adapters/ios-deep-link.test.ts); one opened with no project app reads nothing.
  it('a deep link with no project app does not wait — it may legitimately bring another app forward', async () => {
    const d = device([BANK]);
    await d.adapter.openDeepLink('contacts://new');
    expect(d.describeAlls()).toBe(0);
    expect(d.appinfos()).toEqual([]);
  });
});

// D48 (batch-2 D, 2026-11-02, main 39c1fcda): on the WDA source `launch_app`
// waited for nothing, and in 2 of 5 runs the `ui_snapshot` right after it read
// Contacts' whole tree. WebDriverAgent's sessionless /source reads the app AX
// lists as active, which lags the switch like idb's; the launch asks WDA
// which app that is (/wda/activeAppInfo, by bundle id) once WDA is up.
describe('IosAdapter.launch on the WDA source waits until WebDriverAgent names the launched bundle (D48)', () => {
  it("the launched bundle on the first ask: one ask, no pause, no note — and simctl appinfo never asked", async () => {
    const d = wdaDevice([LAB]);
    expect(await d.adapter.launch('dev.averi.lab')).toEqual({ holder: 'none' });
    expect(d.asks()).toBe(1);
    expect(sleeps).toEqual([]);
    expect(d.calls.filter((c) => c.includes('appinfo'))).toEqual([]);
  });

  it('Contacts for two asks, then the launched bundle: waited out, asks spaced by the poll, no note, no appinfo', async () => {
    const d = wdaDevice([CONTACTS_APP, CONTACTS_APP, LAB]);
    expect(await d.adapter.launch('dev.averi.lab')).toEqual({ holder: 'none' });
    expect(d.asks()).toBe(3);
    expect(sleeps).toEqual([FOREGROUND_POLL_MS, FOREGROUND_POLL_MS]);
    expect(d.calls.filter((c) => c.includes('appinfo'))).toEqual([]);
  });

  // T4: batch-4's D48 Q2 runs (tests/fixtures/ios-launch-d48-stale-reads-b4.json; its `source` says what was kept). The
  // PRE-FIX record: before D48 (9d8b57dc) the launch asked nothing and replied "Launched dev.averi.lab on ios" while the
  // snapshot right after it was rooted at Contacts, 4 of 10 — the reply was wrong. D48's fix (code done, ADR 0032's D48
  // amendment) changed what follows the reply, not its words: after it (7e6d2d47) every launch asked WDA and the
  // snapshot was the lab's, 10 of 10, under the same reply — the reply today, pinned below on the asks such a switch gives.
  it('the pre-fix record (batch-4 D48 Q2): the same "Launched" reply over Contacts\' tree 4/10 before; asked, and the lab\'s tree 10/10, after', () => {
    type Run = { reply: string; root: string; labTree: boolean; warned: boolean; asks: number; treeHead: string };
    const record = JSON.parse(readFileSync(new URL('../fixtures/ios-launch-d48-stale-reads-b4.json', import.meta.url), 'utf8')) as {
      sides: Record<'before' | 'main', { commit: string; runs: Run[] }>;
    };
    const { before, main } = record.sides;
    expect([before.commit, main.commit]).toEqual(['9d8b57dc', '7e6d2d47']);
    for (const side of [before, main]) {
      expect(side.runs).toHaveLength(10);
      expect(new Set(side.runs.map((r) => r.reply))).toEqual(new Set(['Launched dev.averi.lab on ios']));
      expect(side.runs.some((r) => r.warned)).toBe(false);
    }
    const stale = before.runs.filter((r) => !r.labTree);
    expect(stale.map((r) => [r.root, r.asks])).toEqual(Array.from({ length: 4 }, () => ['"Contacts"', 0]));
    for (const r of stale) expect(r.treeHead).toMatch(/^\{\n {2}"role": "container",\n {2}"label": "Contacts",/);
    expect(main.runs.every((r) => r.labTree && r.root === '"AveriLab"' && r.asks >= 1)).toBe(true);
  });

  it('on the asks a switch like it gives (Contacts, then the lab): the wait, then batch-4 main\'s reply byte for byte', async () => {
    const d = wdaDevice([CONTACTS_APP, LAB]);
    const outcome = await d.adapter.launch('dev.averi.lab');
    expect(outcome).toEqual({ holder: 'none' });
    expect(launchText('ios', { app: 'dev.averi.lab' })).toBe('Launched dev.averi.lab on ios');
    expect(d.asks()).toBe(2);
  });

  it('another bundle throughout: asks until the bound and no longer, then a note naming the app WebDriverAgent still reads — no localized-name reading', async () => {
    const d = wdaDevice([CONTACTS_APP]);
    const outcome = await d.adapter.launch('dev.averi.lab');
    expect(launchTextOf(outcome)).toBe(
      '3 s after launching dev.averi.lab, WebDriverAgent still read com.apple.MobileAddressBook as the active app — ' +
        "a ui_snapshot now reads that app's tree, on which an absent check passes. Read again; if it repeats, take a screenshot",
    );
    expect(d.asks()).toBe(FOREGROUND_WAIT_MS / FOREGROUND_POLL_MS);
    expect(launchTextOf(outcome)).not.toMatch(/locali[sz]ed|idb/);
    expect(d.calls.filter((c) => c.includes('appinfo'))).toEqual([]);
  });

  it('SpringBoard throughout: named as what it is, not by its bundle id', async () => {
    const outcome = await wdaDevice([SPRINGBOARD_APP]).adapter.launch('dev.averi.lab');
    expect(launchTextOf(outcome)).toMatch(
      /^3 s after launching dev\.averi\.lab, WebDriverAgent still read SpringBoard \(the home screen, the launch animation or a system alert\) as the active app — /,
    );
    expect(launchTextOf(outcome)).not.toMatch(/com\.apple\.springboard/);
  });

  it('the ask fails: a "could not check" note at once, quoting its first line, worded for WebDriverAgent', async () => {
    const d = wdaDevice([new Error('WDA /wda/activeAppInfo request failed on port 8100 (udid AAAA-1111): ECONNREFUSED — xcodebuild log: /tmp/x.log\nstack…')]);
    const outcome = await d.adapter.launch('dev.averi.lab');
    expect(launchTextOf(outcome)).toBe(
      'could not check that dev.averi.lab is in front (WDA /wda/activeAppInfo request failed on port 8100 (udid AAAA-1111): ' +
        'ECONNREFUSED — xcodebuild log: /tmp/x.log) — for a moment after an app switch WebDriverAgent can still read the ' +
        'previous app; read again before trusting a read (the screenshot switches before the tree)',
    );
    expect(d.asks()).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('no bundle id to the bound (unlabelled): never silent — a note saying WebDriverAgent named none, not an Application element', async () => {
    const outcome = await wdaDevice([{ kind: 'unlabelled' }]).adapter.launch('dev.averi.lab');
    expect(launchTextOf(outcome)).toBe(
      "could not check that dev.averi.lab is in front (WebDriverAgent's active app carried no bundle id for the 3 s averi " +
        'waited) — for a moment after an app switch WebDriverAgent can still read the previous app; ' +
        'read again before trusting a read (the screenshot switches before the tree)',
    );
  });

  it('a stale bundle outranks a later unlabelled answer: the note names the last app actually named', async () => {
    const outcome = await wdaDevice([CONTACTS_APP, { kind: 'unlabelled' }]).adapter.launch('dev.averi.lab');
    expect(launchTextOf(outcome)).toMatch(/WebDriverAgent still read com\.apple\.MobileAddressBook as the active app/);
  });

  it('a stale bundle, then the launched one after an unlabelled answer: matched, no note', async () => {
    expect(await wdaDevice([CONTACTS_APP, { kind: 'unlabelled' }, LAB]).adapter.launch('dev.averi.lab')).toEqual({ holder: 'none' });
  });
});

// The triage repro (scratchpad triage-launch, at c11d179), as a regression
// test through the real adapter and the real verifier: before the fix the
// absent assert PASSED on the bank app's tree, and so did a presence assert
// on the bank's own field.
describe('regression: an assert right after launch_app judges the launched app, not the one it covered', () => {
  it("absent: on an element the launched app shows does not pass on the previous app's tree", async () => {
    const d = device([BANK, BANK, CONTACTS]);
    await d.adapter.launch('com.apple.MobileAddressBook');
    const verifier = new Verifier(d.adapter, { pollMs: 5, timeoutMs: 500 });
    const r = await verifier.assert({ element: { id: 'New Contact' }, absent: true, timeout: 500 });
    expect(r.pass).toBe(false);
  });

  it("a presence assert on the previous app's own field does not pass either", async () => {
    const d = device([BANK, BANK, CONTACTS]);
    await d.adapter.launch('com.apple.MobileAddressBook');
    const verifier = new Verifier(d.adapter, { pollMs: 5, timeoutMs: 500 });
    const r = await verifier.assert({ element: { id: 'accounts.detail.search_field' }, timeout: 500 });
    expect(r.pass).toBe(false);
  });
});

describe('the launch and the liveness check share one appinfo per bundle (D33)', () => {
  it('an idb launch, then isAppRunning: one appinfo in all, and the check asks pgrep with its Path', async () => {
    const info = appinfo(undefined, 'Contacts', {
      path: '/Users/me/Library/Developer/CoreSimulator/Devices/AAAA-1111/data/Containers/Bundle/Application/G/Contacts.app',
    });
    const d = device([CONTACTS], info);
    await d.adapter.launch('com.apple.MobileAddressBook');
    expect(await d.adapter.isAppRunning('com.apple.MobileAddressBook')).toBe(true);
    expect(d.appinfos()).toHaveLength(1);
    expect(d.calls.filter((c) => c.startsWith('/usr/bin/pgrep'))).toHaveLength(1);
    expect(d.calls.filter((c) => c.includes('launchctl'))).toEqual([]);
  });
});

// D54: the WDA alert read (ForegroundCheck.alert) is asked only at the bound with SpringBoard last named; for a launch
// too, whose note then names the alert (ADR 0032's D56 amendment).
describe('awaitForeground — the one alert read, at the bound with SpringBoard last named (D54, D56)', () => {
  const ALERT = { title: 'Open in “AveriLab”?', buttons: [{ label: 'Open', centre: { x: 275, y: 474 } }] };
  /** D48's note for a launch that read SpringBoard to the bound — what a launch says when no alert is found. */
  const D48_SPRINGBOARD =
    '3 s after launching dev.averi.lab, WebDriverAgent still read SpringBoard (the home screen, the launch animation or ' +
    "a system alert) as the active app — a ui_snapshot now reads that app's tree, on which an absent check passes. " +
    'Read again; if it repeats, take a screenshot';
  const check = (
    link: string | undefined,
    opts: { bundles?: string[]; alert?: (() => Promise<typeof ALERT | undefined>) | null } = {},
  ) => {
    let reads = 0;
    let names = 0;
    let asked = 0;
    const bundles = opts.bundles ?? ['com.apple.springboard'];
    const alert = opts.alert === undefined ? async () => ALERT : opts.alert;
    return {
      reads: () => reads,
      names: () => names,
      check: {
        bundleId: 'dev.averi.lab',
        label: async () => ({ kind: 'bundle' as const, bundleId: bundles[Math.min(asked++, bundles.length - 1)] }),
        names: async () => (names++, ['AveriLab']),
        ownerOf: () => undefined,
        source: 'wda' as const,
        ...(alert !== null && { alert: async () => (reads++, alert()) }),
        ...(link !== undefined && { link }),
      },
    };
  };

  it('a link: read once, at the bound — the alert, marked as naming the app', async () => {
    const c = check('averilab://d54');
    expect(await awaitForeground(c.check)).toEqual({ holder: 'alert', alert: { ...ALERT, asksForApp: true } });
    expect(c.reads()).toBe(1);
  });

  it("a launch: read once, at the bound — the alert named in its note, its buttons' centres, no names asked", async () => {
    const c = check(undefined);
    const answer = await awaitForeground(c.check);
    expect(answer).toEqual({ holder: 'alert', alert: { ...ALERT, asksForApp: false } });
    expect(appHolderText({ app: 'dev.averi.lab' }, answer)).toBe(
      'iOS has not brought dev.averi.lab forward yet: a system alert is up, "Open in “AveriLab”?" — button "Open" at ' +
        '(275, 474). Answer it with tap text:"<label>" for the button you mean, or a tap at its x and y (averi taps ' +
        'nothing itself); every launch stays behind the alert until it is answered — then read again before trusting a read',
    );
    expect(c.reads()).toBe(1);
    expect(c.names()).toBe(0);
  });

  it("a launch whose alert read throws: fails open — D48's note, byte-identical", async () => {
    const c = check(undefined, { alert: () => Promise.reject(new Error('WDA /source request failed: ECONNRESET')) });
    expect(launchTextOf(await awaitForeground(c.check))).toBe(D48_SPRINGBOARD);
    expect(c.reads()).toBe(1);
  });

  it("a launch whose alert read finds none: D48's note, byte-identical", async () => {
    const c = check(undefined, { alert: async () => undefined });
    expect(launchTextOf(await awaitForeground(c.check))).toBe(D48_SPRINGBOARD);
    expect(c.reads()).toBe(1);
  });

  it('a launch that read another app to the bound: no alert read — its note names that app', async () => {
    const c = check(undefined, { bundles: ['com.apple.MobileAddressBook'] });
    expect(launchTextOf(await awaitForeground(c.check))).toMatch(/^3 s after launching dev\.averi\.lab, WebDriverAgent still read com\.apple\.MobileAddressBook/);
    expect(c.reads()).toBe(0);
  });

  it('a launch that matches after SpringBoard: no alert read, no note', async () => {
    const c = check(undefined, { bundles: ['com.apple.springboard', 'dev.averi.lab'] });
    expect(await awaitForeground(c.check)).toEqual({ holder: 'none' });
    expect(c.reads()).toBe(0);
  });

  it("a launch with no alert read wired, SpringBoard to the bound: D48's note", async () => {
    const c = check(undefined, { alert: null });
    expect(launchTextOf(await awaitForeground(c.check))).toBe(D48_SPRINGBOARD);
  });
});
