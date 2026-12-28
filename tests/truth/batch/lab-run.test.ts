import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeFs } from '../../../scripts/truth/batch/io.js';
import { cleanState, DEV_CASES, LAB_RUN_STANDING, labRun, leftLine, LIVE_SECS, stateHand } from '../../../scripts/truth/batch/lab-run.js';
import type { LiveCases, LiveTable } from '../../../scripts/truth/batch/live-table.js';
import type { StartOptions } from '../../../scripts/truth/batch/proc.js';
import { groupsOf, KNOBS, onlyWith, STANDING_EXIT as LAB_RUN_EXIT } from '../../../scripts/truth/batch/standing.js';
import { LIVE_GOLDEN_HEADER } from '../../../scripts/truth/batch/steps.js';
import { CATALOG, FakeSeam, FOCUS_CHOOSER, LAB_SERIAL, LAB_SERIAL37, labWorld, PREFERRED_WITH_DEFAULT, rejudgeWith, RELEASE_DUMP, until, type Answer, type LabWorld, type Rejudged, type WorldOptions } from './lab-fakes.js';

// Keep live-cases.ts out of the imports: every mutant of the lab group would pay for its load (docs/adr/0038).

const HEAD = 'a'.repeat(40);
const ID = '20261111-101500-4242';
const clock = () => new Date(2026, 10, 11, 10, 15, 0);

const GROUP_CASES: Record<string, string[]> = { chooser: ['lc1', 'lc2'], forms: ['f1'], visibility: ['v1', 'v2', 'v3'], ensure: ['e1'], carousel: ['c1', 'c2'] };
const OUTSIDE = ['forms', 'visibility', 'ensure', 'carousel'];
const RN = 'react-native';
const DEV = 'react-native-dev';
const RN_GROUPS = OUTSIDE.join(',');
const RN_CASES = ['rn1', 'rn2'];
const idsOf = (group: string): string[] => (group === RN ? RN_CASES : group === DEV ? [...DEV_CASES] : GROUP_CASES[group]);

interface LiveScript {
  code?: number;
  rejudge?: Rejudged;
  noRecord?: boolean;
  logLine?: string;
  during?: (w: LabWorld) => void;
}

class RunSeam extends FakeSeam {
  stopFailsOnce = false;
  live: Record<string, LiveScript> = {};
  guardAnswers = Infinity;
  private guardReads = 0;
  private readonly asked = new Map<string, string>();
  constructor(world: LabWorld) {
    super(world, HEAD);
  }
  protected answer(cmd: string, args: readonly string[], options: StartOptions): Answer | undefined {
    if (cmd === process.execPath && args.some((a) => a.endsWith('live.ts'))) {
      const at = (flag: string) => args[args.indexOf(flag) + 1];
      const rn = (args.includes('--rejudge') ? at('--rejudge') : at('--record')).includes(DEV) ? DEV : RN;
      const group = at('--groups') === RN_GROUPS ? rn : at('--groups');
      const script = this.live[group] ?? {};
      if (args.includes('--rejudge')) return rejudgeWith(args, script.rejudge ?? { code: 0, out: summaryOf(idsOf(group)), failures: [] });
      this.asked.set(at('--record'), group);
      script.during?.(this.world);
      if (script.noRecord === true) return { code: script.code ?? 0, out: '', err: '' };
      writeFileSync(at('--record'), '{"results":[]}');
      return { code: script.code ?? 0, out: `${script.logLine === undefined ? '' : `${script.logLine}\n`}${summaryOf(idsOf(group))}`, err: '' };
    }
    if (cmd === 'adb' && args.slice(2).join(' ') === 'emu avd name' && ++this.guardReads > this.guardAnswers) {
      return { code: 1, out: '', err: 'error: no emulator' };
    }
    if (cmd.endsWith('gradlew') && args.includes('--stop') && this.stopFailsOnce) {
      this.stopFailsOnce = false;
      return { code: 1, out: '', err: 'Could not stop the daemon' };
    }
    return this.world.answer(cmd, args, { cwd: options.cwd });
  }
}
const summaryOf = (ids: readonly string[]) => [`${LIVE_GOLDEN_HEADER} ${ids.length} cases, ${ids.length} ok`, '', '## uiautomator', ...ids.map((id) => `- ok ${id} open: says — fine`), ''].join('\n');

const table: LiveTable = async () =>
  ({
    selectCases: async (s) => (s.app === RN ? [...RN_CASES, ...DEV_CASES].filter((id) => s.only !== undefined || RN_CASES.includes(id)) : s.groups.flatMap((g) => GROUP_CASES[g] ?? [])).filter((id) => s.only === undefined || s.only.includes(id)).map((id) => ({ id })),
  }) satisfies LiveCases;

let root: string;
let repo: string;
let out: string;
let seam: RunSeam;
let world: LabWorld;
const printed: string[] = [];
const noWait = async () => {};
let node: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'batch-lab-run-')));
  repo = join(root, 'repo');
  out = join(root, 'out');
  for (const app of ['android', 'rn/android']) mkdirSync(join(repo, 'fixtures', 'apps', app), { recursive: true });
  writeFileSync(join(repo, 'fixtures', 'apps', 'cells.json'), CATALOG);
  world = labWorld({ dir: root });
  seam = new RunSeam(world);
  printed.length = 0;
  node = '22.13.0';
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  expect(world.violations).toEqual([]);
});
const fresh = (o: Omit<WorldOptions, 'dir'>) => (seam.world = world = labWorld({ dir: root, ...o }));

const dirOf = (block: string) => join(out, block, `run-${ID}`);
const summary = () => readFileSync(join(dirOf('meta'), 'summary.txt'), 'utf8').split('\n').slice(0, -1);
const io = () => ({ fs: nodeFs, seam, terminal: (t: string) => void printed.push(t), clock, pid: 4242, table, graceMs: 5 });
const go = (argv: readonly string[] = [], env: Record<string, string> = {}): Promise<number> =>
  labRun({ argv: ['--out', out, '--repo', repo, '--serial', LAB_SERIAL, '--serial37', LAB_SERIAL37, ...argv], env, io: io(), wait: noWait, node });
const liveGroups = () =>
  seam.words.filter((w) => w.includes('live.ts') && !w.includes('--rejudge')).map((w) => (w.includes('--dev-build') ? DEV : w.includes(`--app ${RN} --groups ${RN_GROUPS} `) ? RN : w.split(' ')[w.split(' ').indexOf('--groups') + 1]));
const outText = () => readFileSync(join(dirOf('meta'), 'lab-run.out'), 'utf8');
const dirtyState = (): string => {
  const file = join(out, 'chooser', 'run-20261110-090000-1', 'state.json');
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, '{"dirty":true}');
  return file;
};
const callAt = (text: string, from = 0) => seam.words.findIndex((w, i) => i >= from && w.includes(text));

describe('lab-run.ts: a clean run, the blocks\' order and the lab block', () => {
  it('a clean run of every group: every line in the blocks\' order, the checks around the chooser run, exit 0', async () => {
    expect(await go()).toBe(0);
    const s = summary();
    const apk = join(dirOf('lab'), 'installed.apk');
    expect(s.slice(0, 6)).toEqual([
      '======== SUMMARY',
      "OK checkout: main's HEAD aaaaaaaa, clean",
      `LAB android: OK — averi_lab emulator ${LAB_SERIAL}; this run's build installed under JDK 17: ${join(root, 'jdk17')} (from java_home); the APK's assets/cells.json is main's (pulled: ${apk}); handlers: averilab://shared/open 2, averilab://cell/open 1`,
      'LAB handlers: OK — handlers as expected: averilab://shared/open 2, averilab://cell/open 1',
      `LAB android-rn: OK — averi_lab emulator ${LAB_SERIAL}; the React Native app built from the checkout under test under JDK 17: ${join(root, 'jdk17')} (from java_home) and installed; the APK on the device is the one built (pulled: ${join(dirOf('lab'), 'installed-rn.apk')})`,
      expect.stringMatching(new RegExp(`^LAB android-rn-dev: OK — averi_lab37 emulator ${LAB_SERIAL37}; the React Native app's development build built from .*; its DebuggingOverlay in the dump, drawn over the cell$`)),
    ]);
    const after = s.slice(6);
    expect(after[0]).toBe('lab check: PASS — every lab need met: android, handlers (each one\'s LAB line above)');
    expect(after[1]).toMatch(/^chooser check before: OK — chooser no; preferred read \(1 user\); lab entries 0 \(defaults 0, last-chosen 0\)$/);
    expect(after[2]).toMatch(/^chooser check after: OK — chooser no; preferred read \(1 user\); lab entries 0 /);
    expect(after[3]).toMatch(/^chooser verdict: PASS — android-chooser: main's rejudge exit 0 \(# Live golden: 2 cases, 2 ok\)$/);
    expect(after.slice(4, 10)).toEqual([
      "forms verdict: PASS — android-forms: main's rejudge exit 0 (# Live golden: 1 cases, 1 ok)",
      "visibility verdict: PASS — android-visibility: main's rejudge exit 0 (# Live golden: 3 cases, 3 ok)",
      "ensure verdict: PASS — android-ensure: main's rejudge exit 0 (# Live golden: 1 cases, 1 ok)",
      "carousel verdict: PASS — android-carousel: main's rejudge exit 0 (# Live golden: 2 cases, 2 ok)",
      "react-native verdict: PASS — android-react-native: main's rejudge exit 0 (# Live golden: 2 cases, 2 ok)",
      "react-native-dev verdict: PASS — android-react-native-dev: main's rejudge exit 0 (# Live golden: 11 cases, 11 ok)",
    ]);
    expect(after[10]).toBe('RESTORE: none — everything dirty was put back and verified');
    expect(callAt('assembleDebug')).toBeGreaterThan(callAt('emu avd name'));
    const before = callAt('dumpsys package preferred', callAt('query-activities'));
    const chooser = callAt('--groups chooser');
    const check = callAt('dumpsys package preferred', chooser);
    const forms = callAt('--groups forms');
    expect([before, chooser, check, forms].every((n) => n >= 0)).toBe(true);
    expect(before < chooser && chooser < check && check < forms).toBe(true);
    expect(liveGroups()).toEqual(['chooser', ...OUTSIDE, RN, DEV]);
    for (const g of OUTSIDE) {
      expect(JSON.parse(readFileSync(join(dirOf(g), `android-${g}.cases`), 'utf8'))).toEqual({ platform: 'android', app: 'native', sources: ['uiautomator'], cases: [], groups: [g] });
      expect(seam.words.filter((w) => w.includes(`--groups ${g} `))).toEqual([
        `node --import tsx ${join(repo, 'scripts/truth/live.ts')} --serial ${LAB_SERIAL} --groups ${g} --record ${join(dirOf(g), `android-${g}.json`)}`,
        `node --import tsx ${join(repo, 'scripts/truth/live.ts')} --rejudge ${join(dirOf(g), `android-${g}.json`)} --groups ${g} --failures ${join(dirOf(g), `android-${g}.rejudge.json`)}`,
      ]);
    }
    expect(JSON.parse(readFileSync(join(dirOf('chooser'), 'android-chooser.cases'), 'utf8'))).toEqual({ platform: 'android', app: 'native', sources: ['uiautomator'], cases: [], groups: ['chooser'] });
    expect(seam.words.find((w) => w.includes('--groups chooser') && !w.includes('--rejudge'))).toBe(
      `node --import tsx ${join(repo, 'scripts/truth/live.ts')} --serial ${LAB_SERIAL} --groups chooser --record ${join(dirOf('chooser'), 'android-chooser.json')}`,
    );
    expect(JSON.parse(readFileSync(join(dirOf('chooser'), 'state.json'), 'utf8'))).toEqual({ dirty: false });
    expect(seam.exits).toEqual([]);
  });

  it('the agent\'s sandbox: java_home finds no JDK, one in a JVM folder builds — the android line WARNs naming both, the lab check PASS, exit 0', async () => {
    fresh({ buildFails: 'java' });
    const jvms = join(root, 'jvms');
    const zulu = join(jvms, 'zulu-17.jdk', 'Contents', 'Home');
    mkdirSync(join(zulu, 'bin'), { recursive: true });
    writeFileSync(join(zulu, 'release'), 'JAVA_VERSION="17.0.12"\n');
    writeFileSync(join(zulu, 'bin', 'javac'), '');
    const argv = ['--out', out, '--repo', repo, '--serial', LAB_SERIAL, '--groups', 'forms'];
    expect(await labRun({ argv, env: {}, io: io(), wait: noWait, jvms: [join(root, 'none'), jvms] })).toBe(0);
    const s = summary();
    const jdk = `JDK 17: ${zulu} (from JavaVirtualMachines)`;
    const passed = `java_home -v 17 → nothing: exit 1 Unable to find any JVMs matching version "17"; ${join(root, 'none')}: no *.jdk (or unreadable)`;
    expect(s.find((l) => l.startsWith('LAB android:'))).toBe(
      `LAB android: WARN — ${passed} — the build used the one from JavaVirtualMachines: averi_lab emulator ${LAB_SERIAL}; this run's build installed under ${jdk}; the APK's assets/cells.json is main's (pulled: ${join(dirOf('lab'), 'installed.apk')}); handlers: averilab://shared/open 2, averilab://cell/open 1`,
    );
    expect(s.find((l) => l.startsWith('lab check:'))).toMatch(/^lab check: PASS — /);
    expect(seam.words.find((w) => w.endsWith('assembleDebug'))).toBeDefined();
  });

  it('no JDK 17 anywhere: nothing built, the android line WARNs (not rebuilt), the lab check WARNs naming every source, exit 3', async () => {
    fresh({ buildFails: 'java' });
    const none = join(root, 'none');
    const argv = ['--out', out, '--repo', repo, '--serial', LAB_SERIAL, '--groups', 'forms'];
    expect(await labRun({ argv, env: {}, io: io(), wait: noWait, jvms: [none] })).toBe(LAB_RUN_EXIT.unproven);
    const s = summary();
    const why = `no JDK 17 (JAVA_HOME unset; java_home -v 17 → nothing: exit 1 Unable to find any JVMs matching version "17"; ${none}: no *.jdk (or unreadable))`;
    expect(s.find((l) => l.startsWith('LAB android:'))).toBe(
      `LAB android: WARN — ${why}; the app already installed is used: averi_lab emulator ${LAB_SERIAL}; not rebuilt; the APK's assets/cells.json is main's (pulled: ${join(dirOf('lab'), 'installed.apk')}); handlers: averilab://shared/open 2, averilab://cell/open 1`,
    );
    expect(s.find((l) => l.startsWith('lab check:'))).toBe(`lab check: WARN — the lab devices checked, but this run's build failed (android-build: ${why}): the app already installed is used`);
    expect(seam.words.some((w) => w.includes('gradlew'))).toBe(false);
  });

  it('this run\'s build failing: the lab check WARNs naming it; the live groups run on the APK already installed; unproven, exit 3', async () => {
    fresh({ buildFails: 'gradlew' });
    expect(await go(['--groups', 'forms'])).toBe(LAB_RUN_EXIT.unproven);
    const s = summary();
    expect(s.find((l) => l.startsWith('lab check:'))).toMatch(/^lab check: WARN — the lab devices checked, but this run's build failed \(android-build: the Android build failed/);
    expect(s.find((l) => l.startsWith('forms verdict:'))).toMatch(/^forms verdict: PASS/);
  });

  it('the run\'s output is lab-run\'s: meta/lab-run.out', async () => {
    expect(await go(['--groups', 'forms'])).toBe(0);
    expect(existsSync(join(dirOf('meta'), 'lab-run.out'))).toBe(true);
  });

  it('a Gradle daemon its build could not stop: stopped by the run\'s last step, said so', async () => {
    seam.stopFailsOnce = true;
    expect(await go(['--groups', 'forms'])).toBe(0);
    expect(seam.words.filter((w) => w.includes('gradlew') && w.includes('--stop'))).toHaveLength(2);
    expect(outText()).toContain("lab android: the Gradle daemon stopped at the run's end (its --stop failed: exit 1)");
  });
});

describe('--groups: a selection, as ONLY= is — every block stays the batch\'s', () => {
  it('--groups forms: no chooser block, no handlers need, no --check, no chooser run', async () => {
    expect(await go(['--groups', 'forms'])).toBe(0);
    const s = summary();
    expect(s).toContain("lab check: PASS — every lab need met: android (each one's LAB line above)");
    expect(s.some((l) => l.startsWith('chooser') || l.startsWith('LAB handlers'))).toBe(false);
    expect(s.find((l) => l.startsWith('forms verdict:'))).toMatch(/^forms verdict: PASS/);
    expect(liveGroups()).toEqual(['forms']);
    expect(seam.words.some((w) => w.includes('dumpsys package preferred'))).toBe(false);
    expect(existsSync(join(out, 'chooser'))).toBe(false);
  });

  it('--groups chooser: the chooser group alone, between its checks', async () => {
    expect(await go(['--groups', 'chooser'])).toBe(0);
    expect(liveGroups()).toEqual(['chooser']);
    expect(summary().some((l) => l.startsWith('forms'))).toBe(false);
  });

  it('--groups forms,chooser: both, in the batch\'s order (chooser first)', async () => {
    expect(await go(['--groups', 'forms,chooser'])).toBe(0);
    expect(liveGroups()).toEqual(['chooser', 'forms']);
  });

  it('--groups carousel,visibility (A22): those blocks alone, in the batch\'s order; no chooser block, no handlers need', async () => {
    expect(await go(['--groups', 'carousel,visibility'])).toBe(0);
    expect(liveGroups()).toEqual(['visibility', 'carousel']);
    const s = summary();
    expect(s.filter((l) => / verdict: /.test(l))).toEqual([
      "visibility verdict: PASS — android-visibility: main's rejudge exit 0 (# Live golden: 3 cases, 3 ok)",
      "carousel verdict: PASS — android-carousel: main's rejudge exit 0 (# Live golden: 2 cases, 2 ok)",
    ]);
    expect(s.some((l) => l.startsWith('LAB handlers') || l.startsWith('chooser'))).toBe(false);
  });

  it.each([
    [['--groups', 'dismissal'], "--groups names 'dismissal', which is no group of lab-run (chooser, forms, visibility, ensure, carousel, react-native, react-native-dev)"],
    [['--groups'], '--groups needs a value (chooser, forms, visibility, ensure, carousel, react-native, react-native-dev, or several joined by commas)'],
    [['--groups', '--udid'], '--groups needs a value (chooser, forms, visibility, ensure, carousel, react-native, react-native-dev, or several joined by commas)'],
    [['--groups', 'forms', '--groups', 'chooser'], '--groups is given twice'],
  ])('%j is refused: exit 2, nothing done', async (argv, why) => {
    expect(await go(argv)).toBe(2);
    expect(printed.join('')).toContain(why);
    expect(seam.words).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  it('a group refused with the config\'s own error: both said', async () => {
    expect(await labRun({ argv: ['--repo', repo, '--groups', 'x'], env: {}, io: io() })).toBe(2);
    expect(printed.join('')).toMatch(/no out folder[\s\S]*--groups names 'x'/);
  });

  it('the refusal holds its own lines only: a bad group alone, the config\'s error alone', async () => {
    expect(await go(['--groups', 'x'])).toBe(2);
    expect(printed.join('').split('\n').filter((l) => l !== '')).toHaveLength(1);
    printed.length = 0;
    expect(await labRun({ argv: ['--repo', repo, '--groups', 'forms'], env: {}, io: io() })).toBe(2);
    const lines = printed.join('').split('\n').filter((l) => l !== '');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('no out folder');
  });

  it('--groups forms over a dirty chooser state file: refused naming it, exit 2, nothing done', async () => {
    const file = dirtyState();
    expect(await go(['--groups', 'forms'])).toBe(2);
    expect(printed.join('')).toContain(`${file} is dirty (the chooser window not put back):`);
    expect(seam.words).toEqual([]);
  });

  it('ONLY= and --groups together: the blocks both name; none left is refused', async () => {
    expect(await go(['--groups', 'chooser,forms'], { ONLY: 'forms' })).toBe(0);
    expect(liveGroups()).toEqual(['forms']);
    printed.length = 0;
    expect(await go(['--groups', 'chooser'], { ONLY: 'forms' })).toBe(2);
    expect(printed.join('')).toContain('ONLY=forms and --groups chooser leave no block of lab-run to run');
  });

  it.each([
    [[], { ONLY: 'lab' }, 'ONLY=lab'],
    [['--groups', 'forms'], { ONLY: 'lab' }, 'ONLY=lab --groups forms'],
    [['--groups', 'chooser,forms'], { ONLY: 'lab' }, 'ONLY=lab --groups chooser,forms'],
  ])('%j with %j selects no live group: refused up front, named, exit 2, nothing done', async (argv, env, said) => {
    expect(await go(argv, env)).toBe(LAB_RUN_EXIT.nothingDone);
    expect(printed.join('')).toContain(`${said} selects no live group of lab-run (chooser, forms, visibility, ensure, carousel, react-native, react-native-dev): a standing run that runs none proves nothing`);
    expect(seam.words).toEqual([]);
  });

  describe('onlyWith and groupsOf: --groups as ONLY=', () => {
    it('no --groups: ONLY as given', () => {
      expect(onlyWith(undefined, undefined, LAB_RUN_STANDING)).toStrictEqual({});
      expect(onlyWith(undefined, 'forms', LAB_RUN_STANDING)).toStrictEqual({ only: 'forms' });
      expect(groupsOf(['--out', '/x'], LAB_RUN_STANDING)).toStrictEqual({ rest: ['--out', '/x'], errors: [] });
    });
    it('--groups alone: the lab block and the groups', () => {
      expect(onlyWith(['forms'], undefined, LAB_RUN_STANDING)).toEqual({ only: 'lab,forms' });
      expect(onlyWith(['chooser', 'forms'], '', LAB_RUN_STANDING)).toEqual({ only: 'lab,chooser,forms' });
    });
    it('with ONLY: the names both allow, a name that is no block kept for the runner\'s WARN; none left refused', () => {
      expect(onlyWith(['chooser', 'forms'], 'forms  lab,nope', LAB_RUN_STANDING)).toEqual({ only: 'forms,lab,nope' });
      expect(onlyWith(['forms'], 'chooser,forms', LAB_RUN_STANDING)).toEqual({ only: 'forms' });
      expect(onlyWith(['chooser'], 'forms,nope', LAB_RUN_STANDING)).toEqual({ why: expect.stringContaining('ONLY=forms,nope and --groups chooser leave no block of lab-run to run') });
      expect(onlyWith(['chooser', 'forms'], 'nope', LAB_RUN_STANDING)).toEqual({ why: expect.stringContaining('ONLY=nope and --groups chooser,forms leave no block') });
    });
  });
});

describe('the React Native block: last, its app built, installed and proven for it alone', () => {
  const rnDir = () => join(repo, 'fixtures/apps/rn');
  const lineOf = (label: string) => summary().find((l) => l.startsWith(`${label}:`));

  it('one live run of that app over every group but the chooser, after every native block; its app built only then', async () => {
    expect(await go()).toBe(0);
    expect(liveGroups().at(-2)).toBe(RN);
    const record = join(dirOf(RN), 'android-react-native.json');
    expect(seam.words.filter((w) => w.includes(record))).toEqual([
      `node --import tsx ${join(repo, 'scripts/truth/live.ts')} --serial ${LAB_SERIAL} --app react-native --groups ${RN_GROUPS} --record ${record}`,
      `node --import tsx ${join(repo, 'scripts/truth/live.ts')} --rejudge ${record} --groups ${RN_GROUPS} --failures ${join(dirOf(RN), 'android-react-native.rejudge.json')}`,
    ]);
    expect(JSON.parse(readFileSync(join(dirOf(RN), 'android-react-native.cases'), 'utf8'))).toEqual({ platform: 'android', app: RN, sources: ['uiautomator'], cases: [], groups: OUTSIDE });
    expect(outText()).toContain(`== react-native live android-react-native (bound ${KNOBS.counts.B_LIVE.default} s; log: `);
    const order = ['--groups carousel --record', 'npm ci', 'assembleRelease', 'rn/android/gradlew --stop', 'app-release.apk', 'cmp ', '--app react-native', '-PlabDev', 'app-debug.apk', 'uiautomator dump', '--dev-build'].map((t) => callAt(t));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('its app: the lockfile\'s packages installed anew, the JS bundled again whatever Gradle holds', async () => {
    mkdirSync(join(rnDir(), 'node_modules/react-native'), { recursive: true });
    expect(await go(['--groups', RN])).toBe(0);
    expect(seam.words.filter((w) => w.startsWith('npm '))).toEqual(['npm ci --prefer-offline --no-audit --no-fund']);
    expect(seam.words.filter((w) => w.includes('assembleRelease'))).toEqual([`${join(rnDir(), 'android/gradlew')} --console=plain :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease`]);
  });

  it('--groups react-native: its run alone; the native app neither built nor installed', async () => {
    expect(await go(['--groups', RN])).toBe(0);
    expect(liveGroups()).toEqual([RN]);
    expect(seam.words.some((w) => w.includes('assembleDebug') || w.includes('query-activities'))).toBe(false);
    expect(summary().filter((l) => / verdict: /.test(l))).toEqual(["react-native verdict: PASS — android-react-native: main's rejudge exit 0 (# Live golden: 2 cases, 2 ok)"]);
  });

  it('a run without it never touches the React Native app', async () => {
    expect(await go(['--groups', 'forms'])).toBe(0);
    expect(seam.words.some((w) => w.startsWith('npm ') || w.includes('/rn/'))).toBe(false);
  });

  it.each([
    ['npm', /npm ci failed \(exit 1; .*rn-build\.log\)/],
    ['gradlew', /the React Native app: the build failed \(exit 1; .*rn-build\.log\)/],
    ['no-apk', /left no APK at .*app-release\.apk/],
    ['install', /not installed \(adb install -r: exit 1 adb: failed to install/],
    ['missing', /not installed \(pm path\)/],
    ['pull', /not pulled \(exit 1 adb: error/],
    ['other-apk', /the APK on the device is not the one built/],
    ['cmp', /not compared \(cmp: exit 2 cmp: EOF\)/],
  ] as const)('%s: that block alone INCONCLUSIVE, no live run of it, every native verdict kept; exit 3', async (rnFails, why) => {
    fresh({ rnFails });
    world.st.rnApk = 'AN OLDER RN APK';
    if (rnFails === 'missing') world.st.rnApk = undefined;
    expect(await go()).toBe(LAB_RUN_EXIT.unproven);
    expect(lineOf('react-native verdict')).toMatch(/^react-native verdict: INCONCLUSIVE — android-rn: /);
    expect(lineOf('react-native verdict')).toMatch(why);
    expect(liveGroups()).toEqual(['chooser', ...OUTSIDE, ...(rnFails === 'npm' || rnFails === 'gradlew' || rnFails === 'no-apk' || rnFails === 'cmp' ? [] : [DEV])]);
    for (const g of ['chooser', ...OUTSIDE]) expect(lineOf(`${g} verdict`)).toMatch(/: PASS — /);
    expect(lineOf('lab check')).toMatch(/: PASS — /);
  });

  it('a tracked file edited during the last block: every verdict kept, the checkout INCONCLUSIVE, exit 3', async () => {
    seam.live[RN] = { during: () => void (seam.porcelain = ' M src/a.ts\0') };
    expect(await go()).toBe(LAB_RUN_EXIT.unproven);
    expect(lineOf('react-native verdict')).toMatch(/: PASS — /);
    expect(lineOf('checkout')).toMatch(/^checkout: INCONCLUSIVE — main's HEAD aaaaaaaa, clean, at the start; then: the checkout has 1 modified tracked file/);
  });

  it('HEAD and main both moved during the native blocks: no app of another commit built; that block alone INCONCLUSIVE, exit 3', async () => {
    seam.live.carousel = { during: () => void (seam.head = 'b'.repeat(40)) };
    expect(await go()).toBe(LAB_RUN_EXIT.unproven);
    expect(lineOf('react-native verdict')).toBe("react-native verdict: INCONCLUSIVE — the checkout's HEAD (bbbbbbbb) is not the commit the run started on (aaaaaaaa) — rerun");
    expect(seam.words.some((w) => w.startsWith('npm ') || w.includes('assembleRelease'))).toBe(false);
    expect(liveGroups()).toEqual(['chooser', ...OUTSIDE]);
    for (const g of ['chooser', ...OUTSIDE]) expect(lineOf(`${g} verdict`)).toMatch(/: PASS — /);
  });

  it.each([[[]], [['--groups', RN]], [['--groups', `forms,${RN}`]], [['--groups', DEV]]])('a Node React Native does not take, %j: refused before any block, exit 2, nothing done', async (argv) => {
    node = '22.12.0';
    expect(await go(argv)).toBe(LAB_RUN_EXIT.nothingDone);
    expect(printed.join('')).toContain('node 22.12.0: the React Native app builds under node 22.13 or newer');
    expect(seam.words).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  it('that Node without the block asked for: the run goes', async () => {
    node = '22.12.0';
    expect(await go(['--groups', 'forms'])).toBe(0);
    expect(liveGroups()).toEqual(['forms']);
  });

  it('an abort during its build: both apps\' Gradle daemons stopped', async () => {
    seam.hang = 'assembleRelease';
    const done = go();
    await until(() => seam.words.some((w) => w.includes('assembleRelease')));
    seam.handlers!.signal('SIGINT');
    expect(await done).toBe(LAB_RUN_EXIT.interrupted);
    expect(seam.words.filter((w) => w.endsWith('gradlew --stop'))).toEqual(['android', 'rn/android'].map((d) => `${join(repo, 'fixtures/apps', d, 'gradlew')} --stop`));
    expect(outText()).toContain("lab android-rn: the Gradle daemon stopped at the run's end (its build was cut short)");
  });
});

describe('the development block: last, on the API 37 emulator alone', () => {
  const lineOf = (label: string) => summary().find((l) => l.startsWith(`${label}:`));
  const NATIVE_AND_RN = ['chooser', ...OUTSIDE, RN];
  const kept = () => {
    expect(liveGroups()).toEqual(NATIVE_AND_RN);
    for (const g of NATIVE_AND_RN) expect(lineOf(`${g} verdict`)).toMatch(/: PASS — /);
  };

  it('--groups react-native-dev: its case list by name with --dev-build; nothing asked of the other emulator', async () => {
    expect(await go(['--groups', DEV])).toBe(0);
    const record = join(dirOf(DEV), 'android-react-native-dev.json');
    expect(seam.words.find((w) => w.includes('--dev-build'))).toBe(
      `node --import tsx ${join(repo, 'scripts/truth/live.ts')} --serial ${LAB_SERIAL37} --dev-build --app react-native --groups ${RN_GROUPS} --cases ${DEV_CASES.join(',')} --record ${record}`,
    );
    expect(seam.words.some((w) => w.includes(`-s ${LAB_SERIAL} `))).toBe(false);
    expect(lineOf('lab check')).toBe("lab check: PASS — every lab need met: android-rn-dev (each one's LAB line above)");
  });

  it('both React Native blocks alone: the lab block takes the first one\'s need, so the second\'s failing costs the first nothing', async () => {
    fresh({ avd37: 'averi_lab' });
    expect(await go(['--groups', `${RN},${DEV}`])).toBe(LAB_RUN_EXIT.unproven);
    expect(lineOf('lab check')).toBe("lab check: PASS — every lab need met: android-rn (each one's LAB line above)");
    expect(lineOf('react-native verdict')).toMatch(/: PASS — /);
  });

  const WARNED = 'WARN no API 37 lab emulator serial given (--serial37 or AVERI_LAB_SERIAL37): the react-native-dev block will be INCONCLUSIVE\n';
  it('no --serial37 and a run refused up front: the refusal alone, no warning', async () => {
    node = '20.19.0';
    expect(await labRun({ argv: ['--out', out, '--repo', repo, '--serial', LAB_SERIAL], env: {}, io: io(), wait: noWait, node })).toBe(LAB_RUN_EXIT.nothingDone);
    expect(printed.join('')).toContain('node 20.19.0');
    expect(printed.join('')).not.toContain('--serial37');
  });

  it('no --serial37: INCONCLUSIVE saying so, exit 3, every other verdict kept', async () => {
    expect(await labRun({ argv: ['--out', out, '--repo', repo, '--serial', LAB_SERIAL], env: {}, io: io(), wait: noWait, node })).toBe(LAB_RUN_EXIT.unproven);
    expect(lineOf('react-native-dev verdict')).toBe('react-native-dev verdict: INCONCLUSIVE — android-rn-dev: no API 37 lab emulator serial given (--serial37 or AVERI_LAB_SERIAL37)');
    kept();
    const log = outText();
    expect(log).toContain(WARNED);
    expect(log.indexOf(WARNED)).toBeLessThan(log.indexOf('OK checkout: '));
  });

  it('--serial37 given, or the block not asked for: no such warning', async () => {
    await go(['--groups', DEV]);
    expect(outText()).not.toContain('--serial37 or');
    await labRun({ argv: ['--out', out, '--repo', repo, '--serial', LAB_SERIAL, '--groups', 'ensure'], env: {}, io: { ...io(), pid: 4243 }, wait: noWait, node });
    expect(readFileSync(join(out, 'lab-run.out'), 'utf8')).not.toContain('--serial37 or');
  });

  it('another AVD on --serial, averi_lab37 on --serial37: each guard stops its own blocks, so only this one runs, exit 3', async () => {
    fresh({ avd: 'averi_lab37' });
    expect(await go()).toBe(LAB_RUN_EXIT.unproven);
    expect(liveGroups()).toEqual([DEV]);
    expect(lineOf('react-native-dev verdict')).toMatch(/: PASS — /);
    for (const g of [...OUTSIDE, RN]) expect(lineOf(`${g} verdict`)).toMatch(/: INCONCLUSIVE — /);
  });

  it.each<[string, Omit<WorldOptions, 'dir'>, RegExp]>([
    ['averi_lab on --serial37', { avd37: 'averi_lab' }, /is AVD "averi_lab", not the lab's averi_lab37: refused$/],
    ['a build without the overlay', { devDumps: [RELEASE_DUMP] }, /shows no DebuggingOverlay drawn over the cell/],
  ])('%s: INCONCLUSIVE, exit 3, every other verdict kept', async (_, o, why) => {
    fresh(o);
    expect(await go()).toBe(LAB_RUN_EXIT.unproven);
    expect(lineOf('react-native-dev verdict')).toMatch(/^react-native-dev verdict: INCONCLUSIVE — /);
    expect(lineOf('react-native-dev verdict')).toMatch(why);
    kept();
  });

  it('an abort during its build stops its Gradle daemon', async () => {
    seam.hang = '-PlabDev';
    const done = go(['--groups', DEV]);
    await until(() => seam.words.some((w) => w.includes('-PlabDev')));
    seam.handlers!.signal('SIGINT');
    expect(await done).toBe(LAB_RUN_EXIT.interrupted);
    expect(outText()).toContain("lab android-rn-dev: the Gradle daemon stopped at the run's end (its build was cut short)");
  });
});

describe('the refusals and the lab guard: nothing done to a device that is not the lab emulator', () => {
  it('no serial: refused before anything is done, exit 2', async () => {
    expect(await labRun({ argv: ['--out', out, '--repo', repo], env: {}, io: io() })).toBe(2);
    expect(printed.join('')).toContain('no lab emulator serial given (--serial or AVERI_LAB_SERIAL): lab-run runs on the lab emulator only');
    expect(seam.words).toEqual([]);
  });

  it('the serial from AVERI_LAB_SERIAL is taken', async () => {
    expect(await labRun({ argv: ['--out', out, '--repo', repo, '--groups', 'forms'], env: { AVERI_LAB_SERIAL: LAB_SERIAL }, io: io(), wait: noWait })).toBe(0);
  });

  it('an emulator that is not the lab AVD: refused by the lab guard, every block INCONCLUSIVE, no live run, exit 2', async () => {
    fresh({ avd: 'Pixel_7' });
    expect(await go(['--groups', ['chooser', ...OUTSIDE, RN].join(',')])).toBe(2);
    const why = `the lab guard refused ${LAB_SERIAL} (nothing was done to it): ${LAB_SERIAL} is AVD "Pixel_7", not the lab's averi_lab: refused`;
    const s = summary();
    expect(s).toContain(`chooser verdict: INCONCLUSIVE — android: ${why}; handlers: ${why}`);
    expect(s).toContain(`forms verdict: INCONCLUSIVE — android: ${why}`);
    expect(liveGroups()).toEqual([]);
    expect(new Set(world.calls.filter((c) => c.startsWith('adb ')).map((c) => c.split(' ').slice(3).join(' ')))).toEqual(new Set(['emu avd name']));
    expect(seam.words.some((w) => w.includes('gradlew') || w.includes('catalog.ts'))).toBe(false);
  });

  it('a live group\'s own bound (A34): visibility\'s, sized from its run on the lab, above B_LIVE\'s default (so B_LIVE can only raise it) and within its rule', () => {
    const { max, default: byDefault } = KNOBS.counts.B_LIVE;
    expect(LIVE_SECS).toEqual({ visibility: 3000 });
    for (const secs of Object.values(LIVE_SECS)) expect(secs > byDefault && secs <= max).toBe(true);
  });

  const liveBounds = () => [...outText().matchAll(/^== (\w+) live android-\w+ \(bound (\d+) s; log: /gm)].map((m) => [m[1], Number(m[2])]);

  it('the bound each live.ts run is given: visibility its own 3000 s, forms B_LIVE\'s 1800 s — each named in its header', async () => {
    expect(await go(['--groups', 'forms,visibility'])).toBe(0);
    expect(liveBounds()).toEqual([
      ['forms', 1800],
      ['visibility', 3000],
    ]);
    expect(outText()).toContain(`== visibility live android-visibility (bound 3000 s; log: ${join(dirOf('visibility'), 'android-visibility.log')}) ==`);
  });

  it('B_LIVE given: every group with no bound of its own takes it; visibility the larger of the two — B_LIVE raises it, never lowers it', async () => {
    expect(await go(['--groups', 'forms,visibility'], { B_LIVE: '600' })).toBe(0);
    expect(liveBounds()).toEqual([
      ['forms', 600],
      ['visibility', 3000],
    ]);
  });

  it('B_LIVE given above visibility\'s own: every group takes it', async () => {
    expect(await go(['--groups', 'forms,visibility'], { B_LIVE: '3600' })).toBe(0);
    expect(liveBounds()).toEqual([
      ['forms', 3600],
      ['visibility', 3600],
    ]);
  });

  const buildSecs = () =>
    readFileSync(join(dirOf('lab'), 'android-calls.jsonl'), 'utf8')
      .split('\n')
      .filter((l) => l !== '')
      .map((l) => JSON.parse(l) as { cmd: string; args: string[]; secs: number })
      .filter((c) => c.cmd === 'gradlew' && c.args.includes('assembleDebug'))
      .map((c) => c.secs);

  it('the Android build\'s bound: B_BUILD\'s default, or B_BUILD given — read before the build is asked', async () => {
    expect(await go(['--groups', 'forms'])).toBe(0);
    expect(buildSecs()).toEqual([KNOBS.counts.B_BUILD.default]);
    rmSync(out, { recursive: true, force: true });
    expect(await go(['--groups', 'forms'], { B_BUILD: '900' })).toBe(0);
    expect(buildSecs()).toEqual([900]);
  });

  it('a bad knob refuses the run: exit 2', async () => {
    expect(await go([], { B_LIVE: '5' })).toBe(2);
    expect(seam.words).toEqual([]);
  });
});

describe('the chooser block\'s own open: the emulator gone after its needs were met', () => {
  it('the guard refusing the block\'s open: the block INCONCLUSIVE in the open\'s own words, no --check, no chooser run; exit 3', async () => {
    seam.guardAnswers = 4;
    expect(await go(['--groups', 'chooser'])).toBe(3);
    const s = summary();
    expect(s.filter((l) => l.startsWith('chooser verdict:'))).toEqual([
      `chooser verdict: INCONCLUSIVE — the lab guard refused ${LAB_SERIAL} (nothing was done to it): ${LAB_SERIAL} is no emulator adb can name (adb: error: no emulator), not the lab's averi_lab: refused`,
    ]);
    expect(liveGroups()).toEqual([]);
    expect(seam.words.filter((w) => w.includes('emu avd name'))).toHaveLength(5);
    expect(s.some((l) => l.includes('rechecked before'))).toBe(false);
    expect(seam.words.some((w) => w.includes('dumpsys package preferred'))).toBe(false);
  });
});

describe('the --check before: read only, in its own words; only a default goes to RESTORE', () => {
  it('a default before the run: the chooser group not run, the before line FAIL with its hand line in RESTORE; forms still runs; exit 1', async () => {
    fresh({ preferred: PREFERRED_WITH_DEFAULT });
    expect(await go()).toBe(1);
    const s = summary();
    expect(s.find((l) => l.startsWith('chooser check before:'))).toMatch(/^chooser check before: FAIL — a lab default \(mAlways=true\) is set before the run — the chooser group not run: chooser no; /);
    expect(s).toContain("chooser verdict: INCONCLUSIVE — the lab not proven clean before the chooser group (chooser check before's line) — not run");
    expect(s.some((l) => l.startsWith('chooser check after') || l.startsWith('chooser left'))).toBe(false);
    expect(s).toContain(`RESTORE: state not provably put back — ${join(out, 'RESTORE.txt')}:`);
    expect(readFileSync(join(out, 'RESTORE.txt'), 'utf8')).toContain(
      `adb -s ${LAB_SERIAL} uninstall dev.averi.lab && adb -s ${LAB_SERIAL} install ${join(dirOf('lab'), 'installed.apk')} (clears it; wipes the lab's data); then: adb -s ${LAB_SERIAL} shell dumpsys package preferred`,
    );
    expect(liveGroups()).toEqual([...OUTSIDE, RN, DEV]);
    expect(world.calls.some((c) => / (uninstall|shell input) /.test(c))).toBe(false);
    expect(existsSync(join(dirOf('chooser'), 'state.json'))).toBe(false);
  });

  it('a chooser in front before the run: ERROR in the before check\'s own words, nothing pressed, no RESTORE; unproven, exit 3', async () => {
    fresh({ focus: FOCUS_CHOOSER });
    expect(await go()).toBe(LAB_RUN_EXIT.unproven);
    const s = summary();
    expect(s.find((l) => l.startsWith('chooser check before:'))).toMatch(/^chooser check before: ERROR — a chooser is in front before the run \(read only: nothing pressed\) — the chooser group not run: chooser yes \(/);
    expect(s).toContain('RESTORE: none — everything dirty was put back and verified');
    expect(existsSync(join(out, 'RESTORE.txt'))).toBe(false);
    expect(world.calls.some((c) => c.includes('keyevent'))).toBe(false);
    expect(liveGroups()).toEqual([...OUTSIDE, RN, DEV]);
  });

  it('the preferred block unread before the run: ERROR, no RESTORE; exit 3', async () => {
    fresh({ preferred: 'nothing here\n' });
    expect(await go(['--groups', 'chooser'])).toBe(LAB_RUN_EXIT.unproven);
    expect(summary().find((l) => l.startsWith('chooser check before:'))).toMatch(/^chooser check before: ERROR — the preferred activities or the focus not proven clean \(read only: nothing pressed\) — the chooser group not run: /);
    expect(existsSync(join(out, 'RESTORE.txt'))).toBe(false);
  });

  it('a last-chosen entry before and after: WARN lines only, the chooser group run, exit 0', async () => {
    fresh({ preferred: PREFERRED_WITH_DEFAULT.replace('mAlways=true', 'mAlways=false') });
    expect(await go(['--groups', 'chooser'])).toBe(0);
    const s = summary();
    expect(s.find((l) => l.startsWith('chooser check before:'))).toMatch(/^chooser check before: WARN — a last-chosen entry \(mAlways=false: no default; no reinstall clears it\): chooser no; /);
    expect(liveGroups()).toEqual(['chooser']);
  });
});

describe('the --check after and the chooser block\'s state file', () => {
  it('a default the chooser group left: the after check FAILs, the reinstall clears it, the run FAILs by name, exit 1; the state file clean', async () => {
    seam.live.chooser = { during: (w) => void (w.st.preferred = PREFERRED_WITH_DEFAULT) };
    expect(await go()).toBe(1);
    const s = summary();
    expect(s.find((l) => l.startsWith('chooser check before:'))).toMatch(/^chooser check before: OK — /);
    const afterLine = s.find((l) => l.startsWith('chooser check after:'))!;
    expect(afterLine).toMatch(/^chooser check after: FAIL — the chooser group's run left a lab default \(mAlways=true\) — chooser check before found none: chooser no; .*; cleared: uninstalled and reinstalled from /);
    expect(afterLine).not.toContain('predates');
    expect(s).toContain('chooser left a default: FAIL — the chooser group\'s run left a lab default (mAlways=true): chooser check before found none, chooser check after found one');
    expect(s).toContain('RESTORE: none — everything dirty was put back and verified');
    expect(s.find((l) => l.startsWith('forms verdict:'))).toMatch(/^forms verdict: PASS/);
    expect(world.st.preferred).not.toContain('mAlways=true\n          Selected from:\n            dev.averi.lab');
    expect(JSON.parse(readFileSync(join(dirOf('chooser'), 'state.json'), 'utf8'))).toEqual({ dirty: false });
  });

  it('a default the chooser group left that the reinstall does not clear: the after line says so, NOT cleared, its hand line in RESTORE; exit 1', async () => {
    seam.live.chooser = { during: (w) => void ((w.st.preferred = PREFERRED_WITH_DEFAULT), (w.st.apkCells = '{"cells":[]}\n')) };
    expect(await go(['--groups', 'chooser'])).toBe(1);
    const afterLine = summary().find((l) => l.startsWith('chooser check after:'))!;
    expect(afterLine).toMatch(/^chooser check after: FAIL — the chooser group's run left a lab default \(mAlways=true\) — chooser check before found none: chooser no; [^]*; NOT cleared: the reinstall not proven: /);
    expect(afterLine.match(/cleared: /g)).toHaveLength(1);
    expect(existsSync(join(out, 'RESTORE.txt'))).toBe(true);
  });

  it('the --check after not proving the lab: its ERROR and hand line in RESTORE, the state file left dirty; the next run refused naming it', async () => {
    seam.live.chooser = { during: (w) => void (w.st.preferred = 'no preferred block here\n') };
    expect(await go(['--groups', 'chooser'])).toBe(1);
    const s = summary();
    expect(s.find((l) => l.startsWith('chooser check after:'))).toMatch(/^chooser check after: ERROR — the preferred activities or the focus not proven clean/);
    const state = join(dirOf('chooser'), 'state.json');
    expect(JSON.parse(readFileSync(state, 'utf8'))).toMatchObject({ dirty: true });
    expect(s).not.toContain('chooser left a default: FAIL');
    rmSync(join(out, 'RESTORE.txt'));
    printed.length = 0;
    seam.words.length = 0;
    expect(await labRun({ argv: ['--out', out, '--repo', repo, '--serial', LAB_SERIAL], env: {}, io: { ...io(), clock: () => new Date(2026, 10, 11, 11, 0, 0) } })).toBe(2);
    const said = printed.join('');
    expect(said).toContain(`${state} is dirty (the chooser window not put back):`);
    const apk = join(dirOf('lab'), 'installed.apk');
    expect(said).toContain(
      `  → adb -s ${LAB_SERIAL} shell dumpsys package preferred: a lab entry with mAlways=true left, ` +
        `adb -s ${LAB_SERIAL} uninstall dev.averi.lab && adb -s ${LAB_SERIAL} install ${apk}; ` +
        `a chooser in front, adb -s ${LAB_SERIAL} shell input keyevent KEYCODE_BACK; ` +
        `adb -s ${LAB_SERIAL} shell pm path dev.averi.lab (installed); then: printf '%s\\n' '{"dirty":false}' > ${state}`,
    );
    expect(seam.words).toEqual([]);
  });

  it('leftLine: the cleanup\'s tail by search; a line holding none is kept whole, its label and verdict still the after check\'s', () => {
    const check = { exit: 1 as const, focus: { state: 'read' as const, chooser: undefined }, preferred: { state: 'unread' as const, why: 'r' } };
    const said = 'the chooser group\'s run left a lab default (mAlways=true) — chooser check before found none: chooser no; preferred unread (r)';
    expect(leftLine({ line: 'chooser check after: FAIL — words; first: x; cleared: done', check })).toBe(`chooser check after: FAIL — ${said}; cleared: done`);
    expect(leftLine({ line: 'chooser check after: FAIL — w; NOT cleared: no; cleared: inner', check })).toBe(`chooser check after: FAIL — ${said}; NOT cleared: no; cleared: inner`);
    expect(leftLine({ line: 'chooser check after: FAIL — another wording', check })).toBe('chooser check after: FAIL — another wording');
    expect(leftLine({ line: '; cleared: done', check })).toBe(`chooser check after: FAIL — ${said}; cleared: done`);
  });

  it('stateHand: the chooser state file\'s hand line — the serial given, or where to give it; the run\'s pulled APK; the file written clean last', () => {
    const file = '/out/chooser/run-20261111-101500-4242/state.json';
    const tail = (s: string) =>
      `adb -s ${s} shell dumpsys package preferred: a lab entry with mAlways=true left, adb -s ${s} uninstall dev.averi.lab && adb -s ${s} install /out/lab/run-20261111-101500-4242/installed.apk; ` +
      `a chooser in front, adb -s ${s} shell input keyevent KEYCODE_BACK; adb -s ${s} shell pm path dev.averi.lab (installed); then: printf '%s\\n' '{"dirty":false}' > ${file}`;
    expect(stateHand('emulator-5554', file)).toBe(`  → ${tail('emulator-5554')}`);
    expect(stateHand(undefined, file)).toBe(`  → ${tail("'<the lab emulator: --serial or AVERI_LAB_SERIAL>'")}`);
  });

  it('cleanState: the file written `{"dirty":false}` whole, said so; its hand command writes the same', async () => {
    const file = join(root, 'state.json');
    writeFileSync(file, '{"dirty":true,"kept":1}');
    const r = cleanState(nodeFs, file);
    expect(await r.restore(async () => ({ code: 0, timedOut: false, signal: null, out: '', err: '' }))).toEqual({ ok: true, how: 'lab-run keeps no lab data: its state file written clean' });
    expect(readFileSync(file, 'utf8')).toBe('{"dirty":false}\n');
    expect(r.command).toBe(`printf '%s\\n' '{"dirty":false}' > ${file}`);
  });
});

describe('each live block\'s verdict: main\'s rejudge exit code, its FAIL naming the failure reasons the rejudge wrote (A21)', () => {
  const header = `${LIVE_GOLDEN_HEADER} 3 cases, 1 ok, 1 loud, 1 mismatches (1 not known), 0 skipped`;
  const failed = [header, '', '## uiautomator', '- MISMATCH (tap-claim) lc1 open: says — x', '- LOUD (x) lc9 open: says — y', '- ok lc2 open: says — fine', ''].join('\n');

  it('a rejudge exit 1: the block FAILs naming the reasons its rejudge wrote, in their order — never what its summary\'s prose seems to say', async () => {
    seam.live.chooser = { code: 1, rejudge: { code: 1, out: failed, failures: ['MISMATCH lc1', 'MISMATCH (hedged ceiling): hedged 3 of 3 — the run fails'] } };
    expect(await go()).toBe(1);
    expect(summary().find((l) => l.startsWith('chooser verdict:'))).toBe(
      `chooser verdict: FAIL — android-chooser: main's rejudge exit 1 — MISMATCH lc1; MISMATCH (hedged ceiling): hedged 3 of 3 — the run fails (${header})`,
    );
  });

  it('the failure reasons not written beside the summary: INCONCLUSIVE, unproven (3) — never read as "no failure"', async () => {
    seam.live.forms = { rejudge: { code: 0, out: summaryOf(GROUP_CASES.forms) } };
    expect(await go(['--groups', 'forms'])).toBe(LAB_RUN_EXIT.unproven);
    expect(summary().find((l) => l.startsWith('forms verdict:'))).toBe(
      "forms verdict: INCONCLUSIVE — android-forms: main's rejudge exit 0, its failure reasons unread (android-forms.rejudge.json): read android-forms.rejudge.txt",
    );
  });

  it('a live run past its bound: no record, the block INCONCLUSIVE from the backstop (its run not complete)', async () => {
    seam.live.forms = { code: 142, noRecord: true };
    expect(await go(['--groups', 'forms'])).toBe(LAB_RUN_EXIT.unproven);
    expect(summary().find((l) => l.startsWith('forms verdict:'))).toMatch(/^forms verdict: INCONCLUSIVE/);
  });

  it('a live run writes its outcome beside its record, and its rejudge its failure reasons', async () => {
    expect(await go(['--groups', 'forms'])).toBe(0);
    expect(JSON.parse(readFileSync(join(dirOf('forms'), 'android-forms.outcome.json'), 'utf8'))).toEqual({ live: { word: 'OK', why: 'exit 0' }, rejudge: { word: 'OK', why: 'exit 0' } });
    expect(readFileSync(join(dirOf('forms'), 'android-forms.rejudge.json'), 'utf8')).toBe('{"failures":[]}\n');
  });
});

describe('the exit code (standing.ts#STANDING_EXIT, over the SUMMARY runBatch returns): 0 only when every selected block PASSed', () => {
  it('the codes', () => {
    expect(LAB_RUN_EXIT).toEqual({ ok: 0, failed: 1, nothingDone: 2, interrupted: 130, unproven: 3 });
  });

  it('a SIGINT during the forms run: exit 130, the chooser block judged from its folder by the abort (PASS), forms INTERRUPTED', async () => {
    seam.hang = '--groups forms --record';
    const done = go();
    await until(() => seam.words.some((w) => w.includes('--groups forms --record')));
    seam.handlers!.signal('SIGINT');
    expect(await done).toBe(LAB_RUN_EXIT.interrupted);
    expect(seam.exits).toEqual([130]);
    const s = summary();
    expect(s.find((l) => l.startsWith('chooser verdict:'))).toMatch(/^chooser verdict: PASS — android-chooser: main's rejudge exit 0/);
    expect(s.find((l) => l.startsWith('forms:'))).toMatch(/^forms: INTERRUPTED — not judged/);
  });

  it('an earlier run\'s clean SUMMARY beside it is never read: this run unproven, exit 3; neither run exits by itself (the CLI entry does)', async () => {
    expect(await go(['--groups', 'forms'])).toBe(0);
    seam.live.forms = { code: 142, noRecord: true };
    const later = { ...io(), clock: () => new Date(2026, 10, 11, 12, 0, 0) };
    expect(await labRun({ argv: ['--out', out, '--repo', repo, '--serial', LAB_SERIAL, '--groups', 'forms'], env: {}, io: later, wait: noWait })).toBe(LAB_RUN_EXIT.unproven);
    expect(seam.exits).toEqual([]);
  });

  it('an ERROR line in a live run\'s log, every block PASS: the SUMMARY\'s ERROR section makes it unproven, exit 3', async () => {
    seam.live.forms = { logLine: 'ERROR the lab app crashed once' };
    expect(await go(['--groups', 'forms'])).toBe(LAB_RUN_EXIT.unproven);
    expect(seam.exitCodes).toEqual([0, LAB_RUN_EXIT.unproven]);
    expect(summary()).toContain('ERROR the lab app crashed once');
    expect(summary().find((l) => l.startsWith('forms verdict:'))).toMatch(/^forms verdict: PASS/);
  });

  it('a line in a live run\'s log that does not start with ERROR (`x ERROR y`): no ERROR section, exit 0', async () => {
    seam.live.forms = { logLine: 'x ERROR y' };
    expect(await go(['--groups', 'forms'])).toBe(0);
    expect(summary().some((l) => l.includes('x ERROR y'))).toBe(false);
  });
});
