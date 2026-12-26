import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ExecFn } from '../../src/adapters/exec.js';
import { addRound, boundExec, disagreements, legTable, parseOptions, roundCalls, ROUND_COLUMNS, sampleLeg, summaryLines, withLeg, type Fixture, type Leg, type Round } from '../../scripts/perf/keyboard-rounds.js';
import { INPUT_SHOWN_LINE } from '../helpers/android-dumps.js';

const A215 = JSON.parse(readFileSync(new URL('../fixtures/touchable-witness-api33-docked-a215.json', import.meta.url), 'utf8')) as Fixture & { idle: Leg; live: Leg };
const SERIAL = 'emulator-5554';

const displaysLine = ([, state, band]: Round): string =>
  state === 'shown' && band !== null
    ? `        InsetsSource type=ITYPE_IME frame=[${band[0]},${band[1]}][${band[0] + band[2]},${band[1] + band[3]}] visibleFrame=[${band[0]},${band[1]}][${band[0] + band[2]},${band[1] + band[3]}] visible=true\n`
    : '        InsetsSource type=ITYPE_IME frame=[0,0][0,0] visibleFrame=[0,2088][1080,2220] visible=false\n';

describe('parseOptions: --serial, a bound, --out', () => {
  it('reads a leg bounded by seconds or rounds', () => {
    expect(parseOptions(['--serial', SERIAL, '--leg', 'idle', '--seconds', '8', '--out', 'f.json'])).toEqual({ serial: SERIAL, leg: 'idle', out: 'f.json', seconds: 8 });
    expect(parseOptions(['--serial', SERIAL, '--leg', 'live', '--rounds', '20', '--out', 'f.json', '--device', 'lab', '--note', 'n', '--replace'])).toEqual({ serial: SERIAL, leg: 'live', out: 'f.json', rounds: 20, device: 'lab', note: 'n', replace: true });
  });

  it('refuses no serial, no bound, no out, another leg, a bound that is not a positive number', () => {
    expect(() => parseOptions(['--leg', 'idle', '--seconds', '8', '--out', 'f'])).toThrow(/--serial is required/);
    expect(() => parseOptions(['--serial', SERIAL, '--leg', 'idle', '--out', 'f'])).toThrow(/--seconds or --rounds is required/);
    expect(() => parseOptions(['--serial', SERIAL, '--leg', 'idle', '--seconds', '8'])).toThrow(/--out is required/);
    expect(() => parseOptions(['--serial', SERIAL, '--leg', 'busy', '--seconds', '8', '--out', 'f'])).toThrow(/--leg must be idle or live/);
    expect(() => parseOptions(['--serial', SERIAL, '--leg', 'idle', '--seconds', '0', '--out', 'f'])).toThrow(/positive number/);
    expect(() => parseOptions(['--serial', SERIAL, '--leg', 'idle', '--rounds', '2.5', '--out', 'f'])).toThrow(/whole number/);
    expect(() => parseOptions(['--serial', SERIAL, '--leg', 'idle', '--rounds', '2', '--out', 'f', '--tap'])).toThrow();
  });
});

describe('boundExec: adb on the given serial, nothing else', () => {
  const ran: string[] = [];
  const run: ExecFn = async (cmd, args) => (ran.push([cmd, ...args].join(' ')), { stdout: Buffer.from('ok'), stderr: '' });
  const bound = boundExec(SERIAL, run);

  it('runs a call naming the serial; refuses another serial, none, and another command, unrun', async () => {
    await expect(bound('adb', ['-s', SERIAL, 'get-state'])).resolves.toMatchObject({ stderr: '' });
    await expect(bound('adb', ['-s', 'emulator-5556', 'get-state'])).rejects.toThrow(/refused: adb -s emulator-5556 get-state — this sampler calls adb on emulator-5554 only/);
    await expect(bound('adb', ['shell', 'dumpsys', 'window', 'displays'])).rejects.toThrow(/refused/);
    await expect(bound('sh', ['-c', 'adb -s emulator-5554 shell true'])).rejects.toThrow(/refused/);
    expect(ran).toEqual([`adb -s ${SERIAL} get-state`]);
  });
});

describe('roundCalls: the adapter\'s three commands, word for word', () => {
  it('as the docked replay asks them of the real AndroidAdapter (tests/integration/android-keyboard-docked.test.ts)', () => {
    const calls = roundCalls(SERIAL);
    const line = (c: keyof typeof calls) => ['adb', ...calls[c].args].join(' ');
    expect(line('state')).toBe('adb -s emulator-5554 shell dumpsys window displays');
    expect(line('panels')).toBe("adb -s emulator-5554 shell dumpsys input_method | grep -m1 -w mInputShown; dumpsys window InputMethod | grep -F 'touchable region='; true");
    expect(line('witness')).toBe('adb -s emulator-5554 shell dumpsys input_method | grep -m1 -w mInputShown');
    expect([calls.state.timeoutMs, calls.panels.timeoutMs, calls.witness.timeoutMs]).toEqual([2000, 2000, 2000]);
  });
});

describe('sampleLeg and addRound: a round as the fixtures keep it', () => {
  function replaying(leg: Leg, rounds: readonly Round[]) {
    let t = 0;
    let call = 0;
    const order = ['state', 'panels', 'witness'] as const;
    const run: ExecFn = async () => {
      const round = rounds[Math.floor(call / 3)]!;
      const which = order[call % 3];
      call += 1;
      t += which === 'state' ? round[3] : which === 'panels' ? round[4] : round[7];
      const out = which === 'state' ? displaysLine(round) : which === 'panels' ? leg.panelsOutputs[round[6]!]! : INPUT_SHOWN_LINE(round[8] === 'shown');
      return { stdout: Buffer.from(out), stderr: '' };
    };
    return { run, now: () => t };
  }

  it('the A215 live rounds 200–240 (the keyboard coming up and going) sampled back: every column but atMs as recorded', async () => {
    const rounds = A215.live.rounds.slice(200, 241);
    const { run, now } = replaying(A215.live, rounds);
    const leg = await sampleLeg(SERIAL, boundExec(SERIAL, run), (n) => n >= rounds.length, now);
    expect(leg.failures).toBeUndefined();
    expect(leg.rounds.map((r) => r.slice(1, 6).concat(r.slice(7)))).toEqual(rounds.map((r) => r.slice(1, 6).concat(r.slice(7))));
    expect(leg.rounds.map((r) => leg.panelsOutputs[r[6]!])).toEqual(rounds.map((r) => A215.live.panelsOutputs[r[6]!]));
    expect(new Set(rounds.map((r) => r[1]))).toEqual(new Set(['shown', 'hidden']));
  });

  it('Ctrl-C in the middle of a round: that round dropped, not added (its killed adb call no failure), the rounds before kept', async () => {
    const rounds = A215.live.rounds.slice(0, 5);
    const { run, now } = replaying(A215.live, rounds);
    let calls = 0;
    let stopped = false;
    const killing: ExecFn = async (cmd, args, opts) => {
      calls += 1;
      if (calls === 8) {
        stopped = true;
        throw new Error('Command failed: adb … (killed: SIGINT)');
      }
      return run(cmd, args, opts);
    };
    const leg = await sampleLeg(SERIAL, killing, (n) => n >= rounds.length, now, () => stopped);
    expect(leg.rounds).toHaveLength(2);
    expect(leg.failures).toBeUndefined();
    expect(calls).toBe(9);
  });

  it('a failed call: the state unknown, the panels output null and its word unknown, each kept in failures', () => {
    const leg: Leg = { panelsOutputs: [], rounds: [] };
    addRound(leg, 0, { state: { ms: 20, out: displaysLine([0, 'hidden', null, 0, 0, 'hidden', 0, 0, 'hidden']) }, panels: { ms: 25, out: 'mInputShown=false\n' }, witness: { ms: 18, out: 'mInputShown=false\n' } });
    const round = addRound(leg, 80.4, { state: { ms: 2000.04, error: 'timed out' }, panels: { ms: 30, error: 'device offline' }, witness: { ms: 18.26, out: 'mInputShown=true\n' } });
    expect(round).toEqual([80, 'unknown', null, 2000, 30, 'unknown', null, 18.3, 'shown']);
    expect(leg.panelsOutputs).toEqual(['mInputShown=false\n']);
    expect(leg.failures).toEqual([[1, 'state', 'timed out'], [1, 'panels', 'device offline']]);
  });
});

describe('withLeg: one fixture, one checkout on one device', () => {
  const leg: Leg = { panelsOutputs: ['x'], rounds: [[0, 'hidden', null, 20, 25, 'hidden', 0, 18, 'hidden']] };
  const meta = { commit: 'b3a34b62', device: SERIAL, note: 'how' };

  it('a new fixture in the A169/A215 shape; the other leg written beside it; a leg written again replaces it', () => {
    const idle = withLeg(undefined, 'idle', leg, meta);
    expect(idle).toEqual({ note: 'how', commit: 'b3a34b62', device: SERIAL, columns: [...ROUND_COLUMNS], idle: leg });
    expect(ROUND_COLUMNS).toEqual(A215.columns);
    const both = withLeg(idle, 'live', leg, { ...meta, note: 'ignored: the file keeps its own' });
    expect(Object.keys(both)).toEqual(Object.keys(A215));
    expect(both.note).toBe('how');
    const again: Leg = { panelsOutputs: [], rounds: [] };
    expect(() => withLeg(both, 'idle', again, meta)).toThrow(/already holds a idle leg \(1 rounds\); --replace writes over it/);
    expect(withLeg(both, 'idle', again, meta, true).idle).toBe(again);
  });

  it('refuses a fixture of another commit or device, or other columns', () => {
    const idle = withLeg(undefined, 'idle', leg, meta);
    expect(() => withLeg(idle, 'live', leg, { ...meta, commit: 'cbc7e4ef' })).toThrow(/commit b3a34b62, this checkout is cbc7e4ef/);
    expect(() => withLeg(idle, 'live', leg, { ...meta, device: 'emulator-5556' })).toThrow(/device "emulator-5554", this run of "emulator-5556"/);
    expect(() => withLeg({ ...idle, columns: ['atMs'] }, 'live', leg, meta)).toThrow(/columns/);
  });
});

describe('legTable: ADR 0027\'s A215 table, computed back from its fixture', () => {
  it('A169\'s fixture does not give its own printed table back exactly: 0.1–0.2 ms off in three cells (the ADR\'s A225 amendment)', () => {
    const A169 = JSON.parse(readFileSync(new URL('../fixtures/touchable-witness-api33-a169.json', import.meta.url), 'utf8')) as { live: Leg };
    expect(legTable(A169.live).map((r) => [r.rounds, r.panels.median, r.panels.p90])).toEqual([
      [1084, 24.6, 29.3],
      [230, 26.7, 34.1],
    ]);
  });

  it('a round whose state was not read is a row of its own, its timed-out calls not in the keyboard-down figures', () => {
    const unread: Round = [80, 'unknown', null, 2000, 3000, 'unknown', null, 3000, 'unknown'];
    const leg: Leg = { panelsOutputs: ['x'], rounds: [[0, 'hidden', null, 20, 20, 'hidden', 0, 20, 'hidden'], unread, unread] };
    expect(legTable(leg)).toEqual([
      { rows: 'keyboard down', rounds: 1, panels: { median: 20, p90: 20 }, witness: { median: 20, p90: 20 } },
      { rows: 'state not read', rounds: 2, panels: { median: 3000, p90: 3000 }, witness: { median: 3000, p90: 3000 } },
    ]);
  });

  it('band up, keyboard down (live) and idle: rounds, medians and p90s as the amendment prints them', () => {
    expect(legTable(A215.live)).toEqual([
      { rows: 'band up (state shown)', rounds: 1377, panels: { median: 25.7, p90: 32.2 }, witness: { median: 19.3, p90: 24.2 } },
      { rows: 'keyboard down', rounds: 388, panels: { median: 27.2, p90: 35.7 }, witness: { median: 20.3, p90: 25.1 } },
    ]);
    expect(legTable(A215.idle)).toEqual([{ rows: 'keyboard down', rounds: 110, panels: { median: 26.3, p90: 40 }, witness: { median: 18.8, p90: 30.7 } }]);
  });

  it('the disagreeing rounds, and the summary that prints them', () => {
    expect(disagreements(A215.live)).toEqual([219, 807, 936, 975, 1026, 1227, 1535, 1545]);
    expect(summaryLines('idle', A215.idle, 'f.json')).toEqual([
      'idle: 110 rounds into f.json, 0 failed call(s)',
      '| | rounds | TOUCHABLE_COMMAND median / p90 | INPUT_SHOWN_COMMAND median / p90 |',
      '|---|---|---|---|',
      '| keyboard down | 110 | 26.3 / 40 ms | 18.8 / 30.7 ms |',
      'words disagreeing: none',
    ]);
  });
});
