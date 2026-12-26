import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main, waitFor } from '../../scripts/truth/capture-two-display.js';

afterEach(() => {
  vi.useRealTimers();
});

const HOUR_MS = 3_600_000;

describe('capture-two-display waitFor: a 15 s deadline on the elapsed clock', () => {
  it('the wall clock stepped an hour forward after the first read: the wait goes on and takes the third read', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    let reads = 0;
    const read = async () => {
      reads++;
      if (reads === 1) vi.setSystemTime(Date.now() + HOUR_MS);
      return reads === 3 ? 'display 2' : undefined;
    };
    const waited = waitFor('the overlay display', read);
    const settled = waited.then((v) => ({ v }), (e: unknown) => ({ e }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await settled).toEqual({ v: 'display 2' });
    expect(reads).toBe(3);
  });

  it('the wall clock stepped an hour back after the first read: the wait still ends at 15 s, not an hour later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    let reads = 0;
    const read = async () => {
      reads++;
      if (reads === 1) vi.setSystemTime(Date.now() - HOUR_MS);
      return undefined;
    };
    let outcome: string | undefined;
    void waitFor('one display again', read).catch((e: unknown) => void (outcome = (e as Error).message));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(outcome).toBe('timed out (15000 ms) waiting for one display again');
  });
});

it("an emulator that is not the lab's is refused by its AVD's name: no shell line reaches it, and no folder is made", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'two-display-'));
  const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { PATH } = process.env;
  try {
    const log = join(dir, 'adb.log');
    writeFileSync(join(dir, 'adb'), `#!/bin/sh\necho "$*" >> '${log}'\ncase "$*" in *'emu avd name') printf 'Personal_Phone\\nOK\\n';; esac\n`, { mode: 0o755 });
    process.env.PATH = `${dir}${delimiter}${PATH}`;
    expect(await main(['--serial', 'emulator-5554', '--out', join(dir, 'out')])).toBe(1);
    expect(readFileSync(log, 'utf8')).toBe('-s emulator-5554 emu avd name\n');
    expect(said.mock.calls.join()).toContain('AVD "Personal_Phone"');
    expect(existsSync(join(dir, 'out'))).toBe(false);
  } finally {
    process.env.PATH = PATH;
    said.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
