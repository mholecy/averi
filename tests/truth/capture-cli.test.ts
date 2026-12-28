import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptureResult } from '../../scripts/truth/capture-run.js';
import { main, outcome } from '../../scripts/truth/capture.js';

const manifest = { platform: 'android' as const, captures: [] };
const result = (over: Partial<CaptureResult>): CaptureResult => ({ broken: [], skipped: [], failed: [], carried: [], manifest, ...over });

describe("capture.ts's outcome: what the command line says of a run, and its exit code", () => {
  it('a clean run: nothing said, exit 0, nothing to rethrow', () => {
    expect(outcome(result({ skipped: ['x: built for ios only'] }))).toEqual({ lines: [], exitCode: 0 });
  });

  it('a failed cell is said loudly, with its reason, and fails the run — as a broken one does', () => {
    const { lines, exitCode } = outcome(result({ broken: ['open/A: no touch'], failed: [{ cell: 'carousel-lazy', reason: 'adb: device offline' }] }));
    expect(exitCode).toBe(1);
    expect(lines).toEqual([
      "\nBROKEN CELLS — the truth's sources disagree:\n  open/A: no touch",
      '\nFAILED CELLS — the capture threw; nothing of them written this run unless its reason names what was (an earlier capture, if any, kept; manifest.json lists them under `failed`):\n  carousel-lazy: adb: device offline',
    ]);
    expect(outcome(result({ failed: [{ cell: 'bad', reason: 'x' }] })).exitCode).toBe(1);
  });

  it('a halt is said after the failures, exits 1; a bug in the capture is handed back to rethrow', () => {
    const halted = outcome(result({ failed: [{ cell: 'form-k', reason: 'dock it first' }], halted: { cell: 'form-k', reason: 'dock it first' } }));
    expect(halted.exitCode).toBe(1);
    expect(halted.lines.at(-1)).toBe('\nHALTED at form-k — dock it first; the cells after it were not captured');
    expect(halted.rethrow).toBeUndefined();
    const bug = new TypeError('x is undefined');
    expect(outcome(result({ failed: [{ cell: 'bad', reason: 'TypeError: x is undefined' }], halted: { cell: 'bad', reason: 'TypeError: x is undefined', bug } })).rethrow).toBe(bug);
  });

  it("failures carried from an earlier run are said, but do not fail this one", () => {
    expect(outcome(result({ carried: [{ cell: 'carousel-lazy', reason: 'adb: device offline' }, { cell: 'b', reason: 'y' }] }))).toEqual({
      lines: ['\nstill failed from an earlier run (manifest.json `failed`): carousel-lazy: adb: device offline; b: y'],
      exitCode: 0,
    });
  });
});

describe('capture-android.ts --dev-build: the API 37 lab emulator alone', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'capture-cli-'));
    vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH ?? ''}`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  const emulator = (avd: string) => {
    writeFileSync(join(dir, 'adb'), `#!/bin/sh\ncase "$*" in *"emu avd name"*) printf '${avd}\\r\\nOK\\r\\n';; *) echo "asked: $*" >&2; exit 7;; esac\n`);
    chmodSync(join(dir, 'adb'), 0o755);
  };
  const capture = (...flags: string[]) => main('android', ['--serial', 'LAB-SERIAL', '--out', join(dir, 'out'), '--app', 'react-native', '--cells', 'rn-field', ...flags]);

  it('averi_lab: refused by its AVD, nothing else asked of it', async () => {
    emulator('averi_lab');
    await expect(capture('--dev-build')).rejects.toThrow(/averi_lab37/);
    await expect(capture()).rejects.toThrow(/asked: /);
  });
  it('averi_lab37: past the guard', async () => {
    emulator('averi_lab37');
    await expect(capture('--dev-build')).rejects.toThrow(/asked: /);
  });
});
