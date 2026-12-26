import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// runAndroidLeg off the device, by A259's leg: the lab app that never starts, and what is on the disk meanwhile.
const world = vi.hoisted(() => ({ clock: 0, launched: () => undefined as void }));
vi.mock('../../scripts/truth/lab-device.js', async (real) => ({
  ...(await real<typeof import('../../scripts/truth/lab-device.js')>()),
  pause: async (ms: number) => void (world.clock += ms),
  AndroidLab: class {
    describe = async () => 'a lab emulator, API 33';
    guard = async () => undefined;
    close = async () => undefined;
    launch = async () => {
      world.launched();
      throw new Error('no start');
    };
  },
}));
vi.mock('../../scripts/truth/installed-apps.js', () => ({ whyRefused: async () => undefined }));
vi.mock('../../src/mcp/registry.js', () => ({ defaultFactory: () => ({}), iosAdapterFor: () => ({}) }));
vi.mock('../../scripts/truth/measure-records.js', async (real) => ({ ...(await real<typeof import('../../scripts/truth/measure-records.js')>()), keepBetter: () => ({ left: 'left' }) }));
const { focusMain } = await import('../../scripts/truth/measure-focus.js');

const out = mkdtempSync(join(tmpdir(), 'averi-android-leg-'));
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(out, { recursive: true, force: true });
});

describe('a leg of measure-android.ts', () => {
  it('leaves its answer after every trial, whole, so that one killed midway has what it read', async () => {
    vi.spyOn(performance, 'now').mockImplementation(() => world.clock);
    vi.spyOn(console, 'log').mockReturnValue();
    const file = join(out, 'a259', 'answer.json');
    const held: number[] = [];
    world.launched = () => {
      held.push(existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { uncounted: unknown[] }).uncounted.length : 0);
      expect(existsSync(`${file}.part`)).toBe(false);
    };
    expect(await focusMain({ serial: 'emulator-5554', out })).toBe(3);
    expect(held.length).toBeGreaterThan(3);
    expect(held).toEqual(held.map((_, i) => i));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ leg: 'a259', device: 'a lab emulator, API 33', judged: { verdict: 'INCONCLUSIVE' }, cut: true });
  });
});
