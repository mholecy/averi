import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { elapsedNow, installVirtualClock } from '../../scripts/differential/clock.js';
import { probeHarness, probeRecognizer } from '../../scripts/differential/ocr-probe.js';

const onDarwin = async (body: () => Promise<void>) => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  try {
    await body();
  } finally {
    Object.defineProperty(process, 'platform', real);
  }
};

/** A pid is reused across sandboxes sharing a temp dir, so the staging path needs the random suffix too. */
describe('probeRecognizer — per-build staging (D15)', () => {
  it('two builds stage on different paths, and a failed compile removes its staging output and source', () =>
    onDarwin(async () => {
      const toolchain = `swift-driver test ${randomUUID()}`;
      const compiles: { staging: string; source: string }[] = [];
      const exec = async (cmd: string, args: string[]) => {
        if (args[0] === '--version') return { stdout: Buffer.from(toolchain), stderr: '' };
        if (cmd === 'swiftc') {
          compiles.push({ staging: args[2], source: args[3] });
          await writeFile(args[2], 'half a binary');
          throw new Error('swiftc: error: no such module Vision');
        }
        throw new Error(`unexpected ${cmd}`);
      };
      const first = await probeRecognizer(exec, 'shot.png');
      await probeRecognizer(exec, 'shot.png');
      expect(first).toMatchObject({ run: { error: 'swiftc: error: no such module Vision' } });
      expect(compiles).toHaveLength(2);
      expect(compiles[0].staging).not.toBe(compiles[1].staging);
      expect(compiles[0].source).not.toBe(compiles[1].source);
      for (const c of compiles) {
        expect(c.staging).toMatch(new RegExp(`\\.${process.pid}\\.[0-9a-f-]{36}$`));
        expect(existsSync(c.staging)).toBe(false);
        expect(existsSync(c.source)).toBe(false);
      }
    }));
});

describe('probeHarness — Vision refused is asked again after a real wait', () => {
  it("under golden's virtual clock the second probe still comes 250 ms after the first", () =>
    onDarwin(async () => {
      installVirtualClock();
      const toolchain = `swift-driver test ${randomUUID()}`;
      const asked: number[] = [];
      const exec = async (cmd: string, args: string[]) => {
        if (args[0] === '--version') return { stdout: Buffer.from(toolchain), stderr: '' };
        if (cmd === 'swiftc') {
          await writeFile(args[2], 'a binary');
          return { stdout: Buffer.from(''), stderr: '' };
        }
        asked.push(elapsedNow());
        return { stdout: Buffer.from(asked.length === 1 ? 'ERROR Error Domain=x Code=9 "nilError"\n' : 'LOGIN\n'), stderr: '' };
      };
      expect(await probeHarness(exec)).toMatchObject({ run: { stdout: 'LOGIN\n' } });
      expect(asked).toHaveLength(2);
      expect(asked[1] - asked[0]).toBeGreaterThanOrEqual(245);
    }));
});
