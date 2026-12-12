import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AndroidAdapter } from '../../src/adapters/android.js';
import type { ExecFn } from '../../src/adapters/exec.js';
import { readKeyboard } from '../../src/ui-tree/keyboard-cover.js';
import { INPUT_SHOWN_LINE, drawnOverStrip } from '../helpers/android-dumps.js';

/**
 * The docked-Gboard rounds of tests/fixtures/touchable-witness-api33-docked-a215.json (ADR 0027's A215 amendment),
 * replayed through the real AndroidAdapter and `readKeyboard`: each round's three adb answers as the device gave them
 * (the band as `dumpsys window displays` prints it, TOUCHABLE_COMMAND's output word for word, the separate witness's
 * word), and what the reading makes of them. Docked, the touchable region is one rect equal to the band, so the cover
 * is the band alone, no gap, and the panels call's own `mInputShown` is the reading's witness: covered and confirmed
 * where it said shown, denied where it said hidden, the separate witness never asked.
 */

type Word = 'shown' | 'hidden' | 'unknown';
type Round = [number, Word, [number, number, number, number] | null, number, number, Word, number, number, Word];
interface Leg { panelsOutputs: string[]; rounds: Round[] }
const FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/touchable-witness-api33-docked-a215.json', import.meta.url), 'utf8')) as { idle: Leg; live: Leg };

const STATE = 'adb -s emulator-5554 shell dumpsys window displays';
const WITNESS = 'adb -s emulator-5554 shell dumpsys input_method | grep -m1 -w mInputShown';
const TOUCHABLE = "adb -s emulator-5554 shell dumpsys input_method | grep -m1 -w mInputShown; dumpsys window InputMethod | grep -F 'touchable region='; true";
const DOCKED_BAND = { x: 0, y: 1398, width: 1080, height: 822 };

/** The `dumpsys window displays` line parseImeInsets reads for the round's state, at its band. */
const displaysLine = ([, state, band]: Round): string =>
  state === 'shown' && band !== null
    ? `        InsetsSource type=ITYPE_IME frame=[${band[0]},${band[1]}][${band[0] + band[2]},${band[1] + band[3]}] visibleFrame=[${band[0]},${band[1]}][${band[0] + band[2]},${band[1] + band[3]}] visible=true\n`
    : '        InsetsSource type=ITYPE_IME frame=[0,0][0,0] visibleFrame=[0,2088][1080,2220] visible=false\n';

/** An adapter whose adb answers one recorded round, and the commands it was asked. */
function replay(leg: Leg, round: Round): { adapter: AndroidAdapter; calls: string[] } {
  const calls: string[] = [];
  const exec: ExecFn = async (cmd, args) => {
    const full = [cmd, ...args].join(' ');
    calls.push(full);
    const out = (text: string) => ({ stdout: Buffer.from(text), stderr: '' });
    if (full === STATE) return out(displaysLine(round));
    if (full === TOUCHABLE) return out(leg.panelsOutputs[round[6]]!);
    if (full === WITNESS) return out(INPUT_SHOWN_LINE(round[8] === 'shown'));
    throw new Error(`unscripted: ${full}`);
  };
  return { adapter: new AndroidAdapter({ drawnOverStrip, serial: 'emulator-5554', exec }), calls };
}

const all = (leg: Leg) => leg.rounds;
const shown = FIXTURE.live.rounds.filter((r) => r[1] === 'shown');

describe('docked Gboard on API 33, replayed (A215)', () => {
  it('the recording: 110 idle and 1765 live rounds, every band up the docked 822 px, the two words agreeing in all but 8', () => {
    expect([all(FIXTURE.idle).length, all(FIXTURE.live).length, shown.length]).toEqual([110, 1765, 1377]);
    expect(new Set(shown.map((r) => JSON.stringify(r[2])))).toEqual(new Set([JSON.stringify([0, 1398, 1080, 822])]));
    const disagree = (leg: Leg) => leg.rounds.flatMap((r, i) => (r[5] === r[8] ? [] : [i]));
    expect(disagree(FIXTURE.idle)).toEqual([]);
    expect(disagree(FIXTURE.live)).toEqual([219, 807, 936, 975, 1026, 1227, 1535, 1545]);
  });

  it('every round with the band up: the cover is the band alone, no gap, the region admitted whole', async () => {
    for (const round of shown) {
      const cover = await readKeyboard(replay(FIXTURE.live, round).adapter).cover();
      expect(cover?.rects).toStrictEqual([DOCKED_BAND]);
      expect(cover?.top).toEqual(DOCKED_BAND);
      expect(cover?.gap).toBeUndefined();
    }
  });

  it('every round with the band up: a covered point is covered where the panels call said shown and denied where it said hidden — state and panels, no witness call', async () => {
    const said = { shown: 0, hidden: 0 };
    for (const round of shown) {
      const { adapter, calls } = replay(FIXTURE.live, round);
      const reading = readKeyboard(adapter);
      const verdict = await reading.over({ x: 540, y: 1800 });
      expect(round[5]).not.toBe('unknown');
      expect(verdict).toEqual(round[5] === 'shown' ? { kind: 'covered', frame: DOCKED_BAND, confirmed: true } : { kind: 'denied', frame: DOCKED_BAND });
      expect(await reading.corroborated()).toBe(round[5] === 'shown');
      expect(calls).toEqual([STATE, TOUCHABLE]);
      said[round[5] as 'shown' | 'hidden']++;
    }
    expect(said).toEqual({ shown: 1373, hidden: 4 });
  });

  it('the 4 stale-band rounds (127, 209, 437, 616): the band up, both words hidden, the region still the band — vetoed by the panels call alone', async () => {
    const stale = FIXTURE.live.rounds.flatMap((r, i) => (r[1] === 'shown' && r[5] === 'hidden' && r[8] === 'hidden' ? [i] : []));
    expect(stale).toEqual([127, 209, 437, 616]);
    for (const i of stale) {
      const round = FIXTURE.live.rounds[i]!;
      expect(FIXTURE.live.panelsOutputs[round[6]]).toContain('mInputShown=false\n    touchable region=SkRegion((0,1398,1080,2220))');
      const { adapter, calls } = replay(FIXTURE.live, round);
      expect(await readKeyboard(adapter).over({ x: 540, y: 1800 })).toEqual({ kind: 'denied', frame: DOCKED_BAND });
      expect(calls).toEqual([STATE, TOUCHABLE]);
    }
  });

  it('every round with the band down: no region asked, a point clear; `unlocated` is the separate witness\'s shown', async () => {
    for (const leg of [FIXTURE.idle, FIXTURE.live]) {
      for (const round of leg.rounds.filter((r) => r[1] === 'hidden')) {
        const { adapter, calls } = replay(leg, round);
        const reading = readKeyboard(adapter);
        expect(await reading.over({ x: 540, y: 1800 })).toEqual({ kind: 'clear' });
        expect(await reading.unlocated()).toBe(round[8] === 'shown');
        expect(calls).toEqual([STATE, WITNESS]);
      }
    }
  });
});
