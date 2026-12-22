import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeFs } from '../../../scripts/truth/batch/io.js';
import { IOS_APP_PATH } from '../../../scripts/truth/batch/lab-build.js';
import { buildSteps, labMeasureIos, MEASURED_DEVICES, RN_APP_PATH } from '../../../scripts/truth/batch/lab-measure-ios.js';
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
const catalog = (text: string) => writeFileSync(join(repo, 'fixtures/apps/cells.json'), text);
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'batch-lab-measure-ios-')));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'fixtures/apps'), { recursive: true });
  catalog(NATIVE_CATALOG);
  seam = new MeasureSeam(labWorld({ dir: root }), HEAD);
  printed.length = 0;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  // Whatever the run was: only the simulator that was there is left, and no call names it or all of idb's.
  expect([...seam.sims.keys()]).toEqual([OTHER]);
  expect(seam.words.filter((w) => w.includes(OTHER) || /^idb (kill|list-targets)/.test(w))).toEqual([]);
});

const go = (env: Record<string, string> = {}, argv: readonly string[] = []) =>
  labMeasureIos({ argv: ['--out', join(root, 'out'), '--repo', repo, ...argv], env, io: { fs: nodeFs, seam, terminal: (t: string) => void printed.push(t), clock: () => new Date(2026, 11, 23, 10, 0, 0), pid: 4242, graceMs: 5 }, wait: async () => {} });
const summary = () => readFileSync(join(root, 'out/meta/run-20261223-100000-4242/summary.txt'), 'utf8').split('\n');
const verdicts = () => summary().filter((l) => / verdict: /.test(l)).map((l) => l.replace(/ — .*/, ''));
const calls = (text: string) => seam.words.filter((w) => w.includes(text));

describe('lab-measure-ios.ts', () => {
  it("every leg measured on simulators of the run, one per device; A230 skipped while its cells are not in the catalog; exit 0", async () => {
    expect(await go()).toBe(0);
    expect(verdicts()).toEqual(['builds verdict: PASS', 'a188 verdict: PASS', 'a192 verdict: PASS', 'a219 verdict: PASS', 'a230 verdict: SKIP', 'records verdict: PASS']);
    expect(summary().find((l) => l.startsWith('a230'))).toContain('the catalog has no rn-wrapper, rn-row');
    expect(calls('simctl create')).toHaveLength(1 + MEASURED_DEVICES.length);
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
    expect(verdicts()).toEqual(['builds verdict: PASS', 'a188 verdict: FAIL', 'a192 verdict: PASS', 'a219 verdict: PASS', 'a230 verdict: SKIP', 'records verdict: PASS']);
  });

  it('the React Native app does not build: the native cells are measured all the same, and the leg says what is missing', async () => {
    seam.fails = ['AveriLabRN.xcworkspace'];
    expect(await go({ ONLY: 'a188' })).toBe(1);
    expect(calls('--leg a188')).toEqual([expect.stringMatching(/--apps native$/)]);
    expect(summary().find((l) => l.startsWith('a188'))).toContain('react-native: xcodebuild -workspace');
  });

  it('a device that does not boot is named and the next ones are measured', async () => {
    seam.fails = ['simctl bootstatus SIM-1 '];
    expect(await go({ ONLY: 'a219' })).toBe(1);
    expect(calls('--leg a219')).toHaveLength(MEASURED_DEVICES.length - 1);
    expect(summary().find((l) => l.startsWith('a219'))).toContain('iPhone 17: simctl bootstatus iPhone 17');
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

  it('ONLY=builds creates no simulator; a device given is refused before anything is done', async () => {
    expect(await go({ ONLY: 'builds' })).toBe(0);
    expect(calls('simctl create')).toEqual([]);
    seam.words.length = 0;
    expect(await go({}, ['--udid', 'X'])).toBe(2);
    expect(printed.join('')).toContain('on simulators it creates, and on no other');
    expect(seam.words.filter((w) => !w.startsWith('git '))).toEqual([]);
  });

  it('buildSteps: npm and pods only when what is installed is not what the lock says', () => {
    const cmds = (has: boolean, same: boolean) => buildSteps('react-native', () => has, () => same).map((s) => s.cmd);
    expect(cmds(true, true)).toEqual(['xcodebuild']);
    expect(cmds(false, false)).toEqual(['npm', 'pod', 'xcodebuild']);
    expect(dirname(buildSteps('native', () => true, () => true)[0].cwd)).toBe('fixtures/apps');
  });
});
