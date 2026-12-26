import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeFs } from '../../../scripts/truth/batch/io.js';
import { IOS_APP_PATH } from '../../../scripts/truth/batch/lab-build.js';
import { rnBuildSteps, labMeasureIos, MEASURED_DEVICES, RN_APP_PATH, RN_CELLS, TOP_DEVICES } from '../../../scripts/truth/batch/lab-measure-ios.js';
import type { StartOptions } from '../../../scripts/truth/batch/proc.js';
import { FakeSeam, labWorld, until, type Answer } from './lab-fakes.js';

// The owner's iOS measurement (scripts/truth/batch/lab-measure-ios.ts) under runBatch: a fake process seam that keeps
// simctl's list of simulators and answers the builds and the leg scripts, so that every run is held to leave no
// simulator of its own and to end no other's companion. No device; the leg scripts themselves are
// tests/truth/measure-ios.test.ts's.

const HEAD = 'a'.repeat(40);
const OTHER = 'THE-OWNERS';
const NATIVE_CATALOG = '{"cells":[{"id":"open"}]}\n';
const ok = (out = ''): Answer => ({ code: 0, out, err: '' });

class MeasureSeam extends FakeSeam {
  readonly sims = new Map([[OTHER, 'averi-lab iPhone 17']]);
  /** Exit 1 for a call whose words include one of these. */
  fails: string[] = [];
  /** What a fake capture.ts leaves of each cell's trees. */
  tree = (cell: string) => `[{"AXUniqueId":"lab.${cell}.P"}]`;
  /** What a fake measure-records.ts prints. */
  recorded = 'a188: 3 files\n';
  /** What a leg of A252, A253 or A259 leaves as its answer.json. */
  answered: Record<string, unknown> = { missing: [], said: 'LEAVE it: x' };
  /** How many times port 8130 still answers once a leg has failed. */
  held = 0;
  private made = 0;
  protected answer(cmd: string, args: readonly string[], options: StartOptions): Answer {
    const said = args.join(' ');
    if (this.fails.some((f) => said.includes(f))) return { code: 1, out: '', err: 'made to fail' };
    if (cmd === 'xcodebuild') {
      const app = join(repo, said.includes('AveriLabRN') ? RN_APP_PATH : IOS_APP_PATH);
      mkdirSync(app, { recursive: true });
      writeFileSync(join(app, 'cells.json'), readFileSync(join(repo, 'fixtures/apps/cells.json')));
      expect(options.cwd).toContain('fixtures/apps');
    }
    if (/--leg a25[239]/.test(said)) {
      const out = args[args.indexOf('--out') + 1];
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'answer.json'), JSON.stringify(this.answered));
      return { code: this.answered.wrong === undefined && (this.answered.missing as string[]).length === 0 ? 0 : 1, out: '', err: '' };
    }
    if (cmd === 'curl') return this.held-- > 0 ? ok() : { code: 7, out: '', err: '' };
    if (said.includes('measure-records.ts')) return ok(this.recorded);
    if (said.includes('capture.ts')) {
      const out = args[args.indexOf('--out') + 1];
      mkdirSync(out, { recursive: true });
      for (const cell of RN_CELLS) for (const t of ['wda', 'idb']) writeFileSync(join(out, `${cell}.${t}.json`), this.tree(cell));
    }
    if (cmd !== 'xcrun') return ok();
    if (said.startsWith('simctl list runtimes')) return ok(JSON.stringify({ runtimes: [{ identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-0', version: '27.0' }] }));
    if (said.startsWith('simctl list devices')) return ok(JSON.stringify({ devices: { rt: [...this.sims].map(([udid, name]) => ({ udid, name })) } }));
    if (args[1] === 'create') {
      const udid = `SIM-${++this.made}`;
      this.sims.set(udid, args[2]);
      return ok(`${udid}\n`);
    }
    if (args[1] === 'delete') this.sims.delete(args[2]);
    return ok();
  }
}

let root: string;
let repo: string;
let seam: MeasureSeam;
const printed: string[] = [];
/** The node the run sees, whichever runs the suite: the React Native build refuses one under 22. */
const versions = process.versions;
const runUnder = (node: string) => Object.defineProperty(process, 'versions', { value: { ...versions, node }, configurable: true, enumerable: true });
const catalog = (text: string) => writeFileSync(join(repo, 'fixtures/apps/cells.json'), text);
beforeEach(() => {
  runUnder('22.0.0');
  root = realpathSync(mkdtempSync(join(tmpdir(), 'batch-lab-measure-ios-')));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'fixtures/apps'), { recursive: true });
  catalog(NATIVE_CATALOG);
  seam = new MeasureSeam(labWorld({ dir: root }), HEAD);
  printed.length = 0;
});
afterEach(() => {
  Object.defineProperty(process, 'versions', { value: versions, configurable: true, enumerable: true });
  rmSync(root, { recursive: true, force: true });
  // Whatever the run was: only the simulator that was there is left, and no call names it or all of idb's.
  expect([...seam.sims.keys()]).toEqual([OTHER]);
  expect(seam.words.filter((w) => w.includes(OTHER) || /^idb (kill|list-targets)/.test(w))).toEqual([]);
});

const go = (env: Record<string, string> = {}, argv: readonly string[] = []) =>
  labMeasureIos({ argv: ['--out', join(root, 'out'), '--repo', repo, ...argv], env, io: { fs: nodeFs, seam, terminal: (t: string) => void printed.push(t), clock: () => new Date(2026, 11, 23, 10, 0, 0), pid: 4242, graceMs: 5 }, wait: async () => {} });
const summary = () => readFileSync(join(root, 'out/meta/run-20261223-100000-4242/summary.txt'), 'utf8').split('\n');
const A219 = MEASURED_DEVICES.map((d) => d.leg);
const A243 = TOP_DEVICES.map((d) => d.leg);
const A252 = ['a252-actions', 'a252-idle'];
const all = (over: Record<string, string> = {}) => ['builds', 'a188', 'a192', ...A219, 'a230', 'a245', ...A243, ...A252, 'a253-pair', 'a259', 'records'].map((b) => `${b} verdict: ${over[b] ?? (b === 'a230' ? 'SKIP' : 'PASS')}`);
const verdicts = () => summary().filter((l) => / verdict: /.test(l)).map((l) => l.replace(/ — .*/, ''));
const calls = (text: string) => seam.words.filter((w) => w.includes(text));

describe('lab-measure-ios.ts', () => {
  it("every leg measured on simulators of the run, one per device; A230 skipped while its cells are not in the catalog; exit 0", async () => {
    expect(await go()).toBe(0);
    expect(verdicts()).toEqual(all());
    expect(summary().find((l) => l.startsWith('a230'))).toContain('the catalog has no rn-wrapper, rn-row');
    expect(calls('simctl create')).toHaveLength(1 + MEASURED_DEVICES.length + TOP_DEVICES.length);
    expect(summary().find((l) => l.startsWith('a219-ipad-mini'))).toContain('insets only, no drags');
    expect(summary().find((l) => l.startsWith('a219-iphone-17'))).not.toContain('no drags');
    expect(calls('--leg a219').map((w) => w.includes('--no-drags'))).toEqual(MEASURED_DEVICES.map((d) => !d.drags));
    // Each app built once, whoever needs it.
    expect(seam.words.filter((w) => w.startsWith('xcodebuild'))).toHaveLength(2);
  });

  it("A230's cells in the catalog: captured by capture.ts on the measurement's own port", async () => {
    catalog('{"cells":[{"id":"rn-wrapper"},{"id":"rn-row"}]}\n');
    expect(await go({ ONLY: 'a230,records' })).toBe(0);
    expect(calls('capture.ts')).toEqual([expect.stringContaining('--udid SIM-1 --app react-native --cells rn-wrapper,rn-row --wda-port 8130')]);
  });

  it('a leg that fails stops no other; exit 1', async () => {
    seam.fails = ['--leg a188'];
    expect(await go()).toBe(1);
    expect(verdicts()).toEqual(all({ a188: 'FAIL' }));
  });

  it('the React Native app does not build: the native cells are measured all the same, and the leg says what is missing', async () => {
    seam.fails = ['AveriLabRN.xcworkspace'];
    expect(await go({ ONLY: 'a188' })).toBe(1);
    expect(calls('--leg a188')).toEqual([expect.stringMatching(/--apps native --unbuilt react-native$/)]);
    expect(summary().find((l) => l.startsWith('a188'))).toContain('react-native: xcodebuild -workspace');
  });

  it('under node 20 the React Native app is not built, and the leg says which node it needs', async () => {
    runUnder('20.20.2');
    expect(await go({ ONLY: 'a188' })).toBe(1);
    expect(seam.words.filter((w) => w.includes('AveriLabRN.xcworkspace'))).toEqual([]);
    expect(summary().find((l) => l.startsWith('a188'))).toContain('node 20.20.2: the React Native app builds under node 22 or newer');
  });

  it('a device that does not boot is named and the next ones are measured', async () => {
    seam.fails = ['simctl bootstatus SIM-2 '];
    expect(await go({ ONLY: 'a219' })).toBe(1);
    expect(calls('--leg a219')).toHaveLength(MEASURED_DEVICES.length - 1);
    expect(summary().find((l) => l.startsWith(A219[0]))).toContain('simctl bootstatus iPhone 17');
  });

  it('ONLY names one device of A219, or all of them by its row', async () => {
    expect(await go({ ONLY: `${A219[1]},records` })).toBe(0);
    expect(verdicts()).toEqual([`${A219[1]} verdict: PASS`, 'records verdict: PASS']);
    expect(calls('--leg a219')).toHaveLength(1);
    expect(calls('measure-records.ts')).toEqual([expect.stringMatching(new RegExp(`ios-measure ${A219[1]}=[^ ]+$`))]);
  });

  it("ONLY=a243,a245: both rows' legs and their records, on the native app alone; a leg that cannot tell is unproven and stops no other", async () => {
    expect(await go({ ONLY: 'a243,a245' })).toBe(0);
    expect(verdicts()).toEqual(['a245', ...A243, 'records'].map((b) => `${b} verdict: PASS`));
    expect(calls('AveriLabRN')).toEqual([]);
    expect(calls('--leg a243').map((w) => w.includes('--no-upright'))).toEqual(TOP_DEVICES.map((d) => !d.upright));
    expect(calls('measure-records.ts')).toEqual([expect.stringMatching(new RegExp(['a245', ...A243].map((l) => `${l}=[^ ]+`).join(' ')))]);
    rmSync(join(root, 'out'), { recursive: true });
    seam.fails = ['--leg a245'];
    expect(await go({ ONLY: 'a243,a245' })).toBe(3);
    expect(verdicts()).toEqual(['a245 verdict: INCONCLUSIVE', ...[...A243, 'records'].map((b) => `${b} verdict: PASS`)]);
  });

  it("ONLY=a252: both legs on one simulator and the native app alone, the answer in the verdict, the copies removed after the simulator's end", async () => {
    expect(await go({ ONLY: 'a252' })).toBe(0);
    expect(verdicts()).toEqual([...A252, 'records'].map((b) => `${b} verdict: PASS`));
    expect(summary().find((l) => l.startsWith('a252-actions'))).toContain('PASS — LEAVE it: x (');
    expect(calls('simctl create')).toHaveLength(1);
    expect(calls('AveriLabRN')).toEqual([]);
    expect(calls('--leg a252')).toEqual(A252.map((l) => expect.stringMatching(new RegExp(`--leg ${l} --udid SIM-1 .*--work [^ ]+/wda-work$`))));
    expect(calls('measure-records.ts')).toEqual([expect.stringMatching(/a252-actions=[^ ]+ a252-idle=[^ ]+$/)]);
    const at = (text: string) => seam.words.findIndex((w) => w.includes(text));
    expect(at('rm -rf ')).toBeGreaterThan(at('simctl delete SIM-1'));
    const works = calls('--leg a252').map((w) => /--work ([^ ]+)/.exec(w)![1]);
    expect(new Set(works).size).toBe(2);
    expect(calls('rm -rf').map((w) => w.split(' ').at(-1))).toEqual(works);
  });

  it("A252: a wrong tree is a FAIL, a leg that is not whole INCONCLUSIVE with what it read", async () => {
    seam.answered = { missing: [], said: 'CHANGE averi: x', wrong: "averi's tree is another one" };
    expect(await go({ ONLY: 'a252-actions' })).toBe(1);
    expect(summary().find((l) => l.startsWith('a252-actions'))).toContain("FAIL — averi's tree is another one");
    rmSync(join(root, 'out'), { recursive: true });
    seam.answered = { missing: ['the patch does not fit'] };
    expect(await go({ ONLY: 'a252-actions' })).toBe(3);
    expect(summary().find((l) => l.startsWith('a252-actions'))).toContain('INCONCLUSIVE — missing 1, first: the patch does not fit');
  });

  it.each(['a253-pair', 'a259'])('ONLY=%s: one simulator, the native app, the answer in the verdict and its record; not whole, INCONCLUSIVE with what it read', async (leg) => {
    seam.answered = { missing: [], said: 'the pause can be 100 ms: x' };
    expect(await go({ ONLY: leg })).toBe(0);
    expect(verdicts()).toEqual([`${leg} verdict: PASS`, 'records verdict: PASS']);
    expect(summary().find((l) => l.startsWith(leg))).toContain('PASS — the pause can be 100 ms: x (');
    expect(calls('simctl create')).toHaveLength(1);
    expect(calls('AveriLabRN')).toEqual([]);
    expect(calls('measure-records.ts')).toEqual([expect.stringMatching(new RegExp(`${leg}=[^ ]+$`))]);
    rmSync(join(root, 'out'), { recursive: true });
    seam.answered = { missing: ['0 informative trials'], said: '40 trials' };
    expect(await go({ ONLY: leg })).toBe(3);
    expect(summary().find((l) => l.startsWith(leg))).toMatch(/INCONCLUSIVE — missing 1, first: 0 informative trials; .*as far as read: 40 trials/);
  });

  it('interrupted in a leg of A252: its simulator and its copies of WebDriverAgent gone, exit 130', async () => {
    seam.hang = '--leg a252-actions';
    const run = go({ ONLY: 'a252' });
    await until(() => calls('--leg a252').length > 0);
    seam.handlers!.signal('SIGINT');
    await run;
    expect([...seam.exits, await run]).toContain(130);
    expect(calls('simctl delete')).toEqual(['xcrun simctl delete SIM-1']);
    expect(calls('rm -rf')).toEqual([expect.stringMatching(/\/wda-work$/)]);
  });

  it('idb and WebDriverAgent are tried on the first simulator before the React Native build; failing, nothing more is built or measured', async () => {
    expect(await go({ ONLY: 'builds' })).toBe(0);
    const at = (text: string) => seam.words.findIndex((w) => w.includes(text));
    expect(at('--leg drivers')).toBeGreaterThan(at('-scheme AveriLab '));
    expect(at('--leg drivers')).toBeLessThan(at('AveriLabRN.xcworkspace'));
    rmSync(join(root, 'out'), { recursive: true });
    seam.words.length = 0;
    seam.fails = ['--leg drivers'];
    expect(await go()).toBe(3);
    expect(calls('AveriLabRN')).toEqual([]);
    expect(calls('--leg a')).toEqual([]);
  });

  it("a leg killed at its bound: that simulator's WebDriverAgent ended and its port seen refused before the next leg", async () => {
    seam.fails = ['--leg a188'];
    seam.held = 2;
    await go({ ONLY: 'a188,a192' });
    const from = seam.words.findIndex((w) => w.includes('--leg a188'));
    const to = seam.words.findIndex((w) => w.includes('--leg a192'));
    const between = seam.words.slice(from + 1, to).filter((w) => /^(pkill|curl)/.test(w));
    expect(between).toEqual(['pkill -f xcodebuild .*id=SIM-1', 'pkill -f Devices/SIM-1/.*WebDriverAgentRunner', ...Array<unknown>(3).fill(expect.stringMatching(/^curl .*127\.0\.0\.1:8130\/status$/))]);
  });

  it('a port that never frees is said with the leg that left it', async () => {
    seam.fails = ['--leg a188'];
    seam.held = Infinity;
    expect(await go({ ONLY: 'a188' })).toBe(1);
    expect(summary().find((l) => l.startsWith('a188'))).toContain('port 8130 still answers');
  });

  it("a capture whose trees show none of the cell's own nodes fails", async () => {
    catalog('{"cells":[{"id":"rn-wrapper"},{"id":"rn-row"}]}\n');
    seam.tree = (cell) => (cell === 'rn-row' ? '[]' : `lab.${cell}.P`);
    expect(await go({ ONLY: 'a230' })).toBe(1);
    expect(summary().find((l) => l.startsWith('a230'))).toContain('rn-row.wda.json, rn-row.idb.json');
  });

  it('interrupted in a leg: its simulator ended, exit 130', async () => {
    seam.hang = '--leg a192';
    const run = go();
    await until(() => calls('--leg a192').length > 0);
    seam.handlers!.signal('SIGINT');
    await run;
    expect([...seam.exits, await run]).toContain(130);
    expect(calls('simctl delete')).toEqual(['xcrun simctl delete SIM-1']);
  });

  it('ONLY=builds leaves none of its one simulator; a device given is refused before anything is done', async () => {
    expect(await go({ ONLY: 'builds' })).toBe(0);
    expect(calls('simctl create')).toHaveLength(1);
    seam.words.length = 0;
    expect(await go({}, ['--udid', 'X'])).toBe(2);
    expect(printed.join('')).toContain('on simulators it creates, and on no other');
    expect(seam.words.filter((w) => !w.startsWith('git '))).toEqual([]);
  });

  it("another measurement's simulator still listed is named, not touched, and may be running", async () => {
    seam.sims.set('THEIRS', 'averi-lab measure iPhone 17 (theirs)');
    expect(await go({ ONLY: 'builds' })).toBe(0);
    expect(calls('THEIRS')).toEqual([]);
    expect(printed.join('') + readFileSync(join(root, 'out/steps.log'), 'utf8')).toMatch(/another measurement.*running.*xcrun simctl delete THEIRS/);
    seam.sims.delete('THEIRS');
  });

  it('an earlier record left in place is said, never a bare PASS', async () => {
    seam.recorded = "a188: the earlier record left (0 missing, 3 read), this run's being poorer (1 missing, 2 read)\na192: 4 files\n";
    expect(await go({ ONLY: 'a188,records' })).toBe(3);
    expect(summary().find((l) => l.startsWith('records'))).toMatch(/^records verdict: WARN — not replaced: a188: the earlier record left .*; kept: a192: 4 files/);
  });

  it("main's catalog stale: nothing built, no simulator made", async () => {
    seam.fails = ['catalog.ts --check'];
    expect(await go({ ONLY: 'builds' })).toBe(2);
    expect(summary().find((l) => l.startsWith('builds'))).toContain('nothing built');
    expect(seam.words.filter((w) => /^xcodebuild|simctl create/.test(w))).toEqual([]);
  });

  it('rnBuildSteps: npm and pods only when what is installed is not what the lock says', () => {
    const cmds = (has: boolean, same: boolean) => rnBuildSteps(() => has, () => same).map((s) => s.cmd);
    expect(cmds(true, true)).toEqual(['xcodebuild']);
    expect(cmds(false, false)).toEqual(['npm', 'pod', 'xcodebuild']);
  });
});
