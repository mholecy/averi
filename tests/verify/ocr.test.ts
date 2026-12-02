import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { ExecError, type ExecFn } from '../../src/adapters/exec.js';
import { ocrEngineFor, OcrUnavailableError, ocrUnavailableReason, VisionOcr, type OcrEngine } from '../../src/verify/ocr.js';

// Passthrough spies on the two filesystem calls these tests watch or fail, so a
// test can see an engine look for the cached binary (`existsSync`) and fail a
// source write half-way (`writeFile`). Both behave as the real ones unless a
// test says otherwise.
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return { ...real, existsSync: vi.fn(real.existsSync) };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, writeFile: vi.fn(real.writeFile) };
});

/**
 * The ONE engine-selection rule: were the `ocr` assert and the verify run's
 * text table each to write "ask the reason, then construct" themselves, a
 * drift between the two would let one caller skip a check the other refused.
 * The rule is pinned here once, and the two callers are pinned to quote the
 * same reason in tests/run/verify.test.ts.
 */
const onHost = async (platform: string, body: () => void | Promise<void>) => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    await body();
  } finally {
    Object.defineProperty(process, 'platform', real);
  }
};

/** Which of the engine's three commands a scripted exec was asked for. */
const callKind = (cmd: string, args: readonly string[]): 'version' | 'compile' | 'run' =>
  cmd !== 'swiftc' ? 'run' : args[0] === '--version' ? 'version' : 'compile';

/** The cached binary a compile's staging path (`-o <staging>`) is renamed to. */
const binaryOf = (staging: string) => staging.replace(/(recognizer-[0-9a-f]{16})\..*$/, '$1');

describe('ocrEngineFor', () => {
  it('a supplied engine is used as given — the test seam, wherever the host is', () =>
    onHost('linux', () => {
      const engine: OcrEngine = { recognize: async () => [] };
      expect(ocrEngineFor(engine)).toEqual({ engine });
    }));

  it('builds the Vision recognizer only where it can run', () =>
    onHost('darwin', () => {
      const choice = ocrEngineFor();
      expect(choice.unavailable).toBeUndefined();
      expect(choice.engine).toBeInstanceOf(VisionOcr);
    }));

  it('elsewhere: no engine, the one reason — never both, never neither', () =>
    onHost('linux', () => {
      const choice = ocrEngineFor();
      expect(choice.engine).toBeUndefined();
      expect(choice.unavailable).toBe(ocrUnavailableReason());
      expect(choice.unavailable).toBe('OCR needs the macOS Vision framework (this host is linux)');
    }));
});

describe('VisionOcr — which failures are permanent (2026-10-08)', () => {
  /**
   * The ocr assert ends at once on an `OcrUnavailableError` and polls on any
   * other throw (text-parity.ts#measureOcrAssert), so the class is the
   * contract: a missing compiler and a failed compile are this instance's
   * answer from then on (the build is memoized, rejection included); a
   * recognizer run that fails is one failed read. The toolchain string is
   * unique per test, so the binary cache key never names a real binary.
   */
  const REGION = [{ id: 'element', x: 0, y: 0, w: 10, h: 10 }];
  const scripted = (handlers: Partial<Record<'version' | 'compile' | 'run', (args: string[]) => Promise<void>>>) => {
    const calls: string[] = [];
    const toolchain = `swift-driver test ${randomUUID()}`;
    const exec: ExecFn = async (cmd, args) => {
      const kind = callKind(cmd, args);
      calls.push(kind);
      await handlers[kind]?.(args);
      return { stdout: Buffer.from(kind === 'version' ? toolchain : kind === 'run' ? '{"results":[]}' : ''), stderr: '' };
    };
    return { exec, calls };
  };

  it('no swiftc: OcrUnavailableError, and the next read gives the same answer without asking again', () =>
    onHost('darwin', async () => {
      const { exec, calls } = scripted({
        version: async () => {
          throw new Error('Command failed (exit null): swiftc --version\nspawn swiftc ENOENT');
        },
      });
      const ocr = new VisionOcr(exec);
      await expect(ocr.recognize(Buffer.from('png'), REGION)).rejects.toBeInstanceOf(OcrUnavailableError);
      // one line, as the real ExecError's two are folded for the fail-closed sentence
      await expect(ocr.recognize(Buffer.from('png'), REGION)).rejects.toThrow(
        /OCR needs the Swift compiler.*Underlying error: Command failed \(exit null\): swiftc --version — spawn swiftc ENOENT$/,
      );
      expect(calls).toEqual(['version']);
    }));

  it('a swiftc that exits non-zero on its probe is the compiler\'s answer: OcrUnavailableError, memoized', () =>
    onHost('darwin', async () => {
      const { exec, calls } = scripted({
        version: async () => {
          throw new ExecError({ command: 'swiftc --version', exitCode: 1, stderr: 'xcrun: error: invalid active developer path' });
        },
      });
      const ocr = new VisionOcr(exec);
      await expect(ocr.recognize(Buffer.from('png'), REGION)).rejects.toBeInstanceOf(OcrUnavailableError);
      await expect(ocr.recognize(Buffer.from('png'), REGION)).rejects.toBeInstanceOf(OcrUnavailableError);
      expect(calls).toEqual(['version']);
    }));

  it.each([
    ['timed out', new ExecError({ command: 'swiftc --version', exitCode: null, stderr: '', timedOut: true })],
    ['was refused with EAGAIN', new ExecError({ command: 'swiftc --version', exitCode: null, stderr: 'spawn swiftc EAGAIN' })],
    // Not its timeout (exec's `timedOut` is that kill alone), and no answer either (A93).
    ['was killed by a signal from outside', new ExecError({ command: 'swiftc --version', exitCode: null, stderr: 'Command failed: swiftc --version\n', signal: 'SIGKILL' })],
    // Its own crash's signal reads the same: the name does not tell it from an outside kill, and kept it would be the
    // process's answer for good; forgotten, a crash that repeats costs one probe per engine (A109, ADR 0043).
    ['crashed (SIGABRT)', new ExecError({ command: 'swiftc --version', exitCode: null, stderr: 'Command failed: swiftc --version\n', signal: 'SIGABRT' })],
    ['crashed (SIGSEGV)', new ExecError({ command: 'swiftc --version', exitCode: null, stderr: 'Command failed: swiftc --version\n', signal: 'SIGSEGV' })],
  ])('a probe that %s did not answer: a plain error, forgotten, so the next read probes again and can succeed', (_, failure) =>
    onHost('darwin', async () => {
      let probes = 0;
      const { exec, calls } = scripted({
        version: async () => {
          probes += 1;
          if (probes === 1) throw failure;
        },
        compile: async () => {
          throw new Error('stop here: the probe answered');
        },
      });
      const ocr = new VisionOcr(exec);
      const first = await ocr.recognize(Buffer.from('png'), REGION).catch((e: unknown) => e);
      expect(first).toBeInstanceOf(Error);
      expect(first).not.toBeInstanceOf(OcrUnavailableError);
      expect((first as Error).message).toMatch(/^the Swift compiler probe \(`swiftc --version`\) did not answer: /);
      // The second read probes again — and this time the probe answers and the build goes on to compile.
      await expect(ocr.recognize(Buffer.from('png'), REGION)).rejects.toThrow(/did not compile.*stop here/);
      expect(calls).toEqual(['version', 'version', 'compile']);
    }));

  it('a recognizer that does not compile: OcrUnavailableError naming the compile', () =>
    onHost('darwin', async () => {
      const { exec } = scripted({
        compile: async () => {
          throw new Error('error: no such module Vision');
        },
      });
      const thrown = await new VisionOcr(exec).recognize(Buffer.from('png'), REGION).catch((e: unknown) => e);
      expect(thrown).toBeInstanceOf(OcrUnavailableError);
      expect((thrown as Error).message).toBe('the OCR recognizer did not compile (swiftc -O): error: no such module Vision');
    }));

  it('a recognizer RUN that fails is a plain error — one failed read, not an unavailable engine', () =>
    onHost('darwin', async () => {
      let binary: string | undefined;
      const { exec } = scripted({
        // The compile "publishes" a binary by writing the staging path it was asked for.
        compile: async (args) => {
          binary = binaryOf(args[2]);
          await writeFile(args[2], '');
        },
        run: async () => {
          throw new Error('recognizer exited 2');
        },
      });
      try {
        const thrown = await new VisionOcr(exec).recognize(Buffer.from('png'), REGION).catch((e: unknown) => e);
        expect(thrown).toBeInstanceOf(Error);
        expect(thrown).not.toBeInstanceOf(OcrUnavailableError);
        expect((thrown as Error).message).toBe('recognizer exited 2');
      } finally {
        if (binary !== undefined) await rm(binary, { force: true });
      }
    }));
});

describe('VisionOcr — the toolchain probe runs once per process, not once per engine', () => {
  /**
   * Every Verifier builds its own VisionOcr, and every flow step and verify
   * leg builds its own Verifier — so a per-instance probe would pay `swiftc
   * --version` (0.1–0.5 s) per Verifier. The probe is memoized per ExecFn,
   * like xcode-env's: the real exec is shared by every production engine, so
   * the probe runs once per process; a test's fake exec is its own cache.
   * What the shared memo keeps is the compiler's ANSWER — its version, or its
   * refusal; a probe that did not answer is forgotten. A failed compile is
   * not the probe's business and stays per engine.
   */
  const REGION = [{ id: 'element', x: 0, y: 0, w: 10, h: 10 }];
  const recorder = (version: (n: number) => Promise<void>) => {
    const calls: string[] = [];
    let probes = 0;
    const toolchain = `swift-driver test ${randomUUID()}`;
    const exec: ExecFn = async (cmd, args) => {
      const kind = callKind(cmd, args);
      calls.push(kind);
      if (kind === 'version') await version(++probes);
      // The probe answered: stop each build at its compile, which is per engine.
      if (kind === 'compile') throw new Error('stop here: the probe answered');
      return { stdout: Buffer.from(toolchain), stderr: '' };
    };
    return { exec, calls };
  };
  const read = (ocr: VisionOcr) => ocr.recognize(Buffer.from('png'), REGION).catch((e: unknown) => e);

  it('three engines on one exec probe the toolchain once — concurrently or one after another', () =>
    onHost('darwin', async () => {
      const { exec, calls } = recorder(async () => {});
      await Promise.all([read(new VisionOcr(exec)), read(new VisionOcr(exec))]);
      await read(new VisionOcr(exec));
      // The two concurrent engines also share their compile (D15); the third compiles afresh.
      expect(calls).toEqual(['version', 'compile', 'compile']);
    }));

  it('a compiler that answered "no" is the process\'s answer: the next engine fails the same way without probing', () =>
    onHost('darwin', async () => {
      const { exec, calls } = recorder(async () => {
        throw new ExecError({ command: 'swiftc --version', exitCode: 1, stderr: 'xcrun: error: invalid active developer path' });
      });
      const first = await read(new VisionOcr(exec));
      const second = await read(new VisionOcr(exec));
      expect(first).toBeInstanceOf(OcrUnavailableError);
      expect(second).toBe(first);
      expect(calls).toEqual(['version']);
    }));

  it('a probe that did not answer is forgotten process-wide: the next engine probes again and gets the answer', () =>
    onHost('darwin', async () => {
      const { exec, calls } = recorder(async (n) => {
        if (n === 1) throw new ExecError({ command: 'swiftc --version', exitCode: null, stderr: '', timedOut: true });
      });
      const first = await read(new VisionOcr(exec));
      expect(first).not.toBeInstanceOf(OcrUnavailableError);
      expect((first as Error).message).toMatch(/did not answer/);
      expect(await read(new VisionOcr(exec))).toMatchObject({ message: expect.stringMatching(/did not compile.*stop here/) });
      // ...and that answer is now the process's: a third engine goes straight to its compile.
      await read(new VisionOcr(exec));
      expect(calls).toEqual(['version', 'version', 'compile', 'compile']);
    }));

  it('a failed compile stays the failing engine\'s answer: the next engine compiles again, without probing', () =>
    onHost('darwin', async () => {
      const { exec, calls } = recorder(async () => {});
      const ocr = new VisionOcr(exec);
      await read(ocr);
      await read(ocr);
      await read(new VisionOcr(exec));
      expect(calls).toEqual(['version', 'compile', 'compile']);
    }));

  it('an engine that finds the binary on disk runs no compile; one the OS swept out is rebuilt by the next engine, not trusted from the shared probe', () =>
    onHost('darwin', async () => {
      const calls: string[] = [];
      const toolchain = `swift-driver test ${randomUUID()}`;
      let binary: string | undefined;
      const exec: ExecFn = async (cmd, args) => {
        const kind = callKind(cmd, args);
        calls.push(kind);
        // The compile "publishes" a binary by writing the staging path it was asked for.
        if (kind === 'compile') {
          binary = binaryOf(args[2]);
          await writeFile(args[2], '');
        }
        return { stdout: Buffer.from(kind === 'version' ? toolchain : kind === 'run' ? '{"results":[]}' : ''), stderr: '' };
      };
      try {
        await new VisionOcr(exec).recognize(Buffer.from('png'), REGION);
        // A fresh engine checks the disk: the binary is there, so it only runs it.
        await new VisionOcr(exec).recognize(Buffer.from('png'), REGION);
        expect(calls).toEqual(['version', 'compile', 'run', 'run']);
        await rm(binary!, { force: true });
        await new VisionOcr(exec).recognize(Buffer.from('png'), REGION);
        expect(calls).toEqual(['version', 'compile', 'run', 'run', 'compile', 'run']);
      } finally {
        if (binary !== undefined) await rm(binary, { force: true });
      }
    }));
});

describe('VisionOcr — one compile per binary per process, on staging paths no other build shares (D15)', () => {
  /**
   * Each Verifier builds its own VisionOcr, so two engines in one process (a
   * run_flow and a tool call) can both find no cached binary. Were both to
   * write `${binary}.${pid}.swift` and compile to `${binary}.${pid}`, one
   * would truncate the other's source mid-compile (a spurious syntax error)
   * or rename the other's half-written output (a corrupt published binary).
   * Concurrent builds of one binary share ONE compile, and every build
   * stages on paths of its own.
   */
  const REGION = [{ id: 'element', x: 0, y: 0, w: 10, h: 10 }];
  const read = (ocr: VisionOcr) => ocr.recognize(Buffer.from('png'), REGION).catch((e: unknown) => e);
  const settle = () => new Promise((r) => setImmediate(r));
  /**
   * Waits until the first compile has started AND both engines have looked for
   * the binary and not found it. The join (or a second compile) is synchronous
   * after that look, so on release neither engine can still be on its way —
   * a late engine would find the published binary and make the "ONE compile"
   * assertion pass vacuously.
   */
  const bothLookedAndMissed = async (compiles: { staging: string }[]) => {
    for (;;) {
      if (compiles.length > 0) {
        const binary = binaryOf(compiles[0].staging);
        const looks = vi.mocked(existsSync).mock.calls.flatMap((c, i) =>
          c[0] === binary ? [vi.mocked(existsSync).mock.results[i]] : [],
        );
        if (looks.length >= 2) {
          expect(looks.map((r) => r.value)).toEqual([false, false]);
          return;
        }
      }
      await settle();
    }
  };

  /** A fake swiftc whose compile waits for `release()`, then writes its staging output — or fails. */
  const gatedCompiler = (outcome: 'publish' | 'fail') => {
    const calls: string[] = [];
    const compiles: { staging: string; source: string }[] = [];
    const toolchain = `swift-driver test ${randomUUID()}`;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const exec: ExecFn = async (cmd, args) => {
      const kind = callKind(cmd, args);
      calls.push(kind);
      if (kind === 'compile') {
        compiles.push({ staging: args[2], source: args[3] });
        await gate;
        await writeFile(args[2], 'half a binary');
        if (outcome === 'fail') throw new ExecError({ command: 'swiftc -O', exitCode: 1, stderr: 'error: no such module Vision' });
      }
      return { stdout: Buffer.from(kind === 'version' ? toolchain : kind === 'run' ? '{"results":[]}' : ''), stderr: '' };
    };
    return { exec, calls, compiles, release };
  };

  it('two engines that both find no binary share ONE compile, and both read with it', () =>
    onHost('darwin', async () => {
      const { exec, calls, compiles, release } = gatedCompiler('publish');
      try {
        const reads = [read(new VisionOcr(exec)), read(new VisionOcr(exec))];
        await bothLookedAndMissed(compiles);
        release();
        expect(await Promise.all(reads)).toEqual([[], []]);
        expect(calls).toEqual(['version', 'compile', 'run', 'run']);
      } finally {
        for (const c of compiles) await rm(binaryOf(c.staging), { force: true });
      }
    }));

  it('a shared compile that fails is both engines\' answer; a new engine compiles again', () =>
    onHost('darwin', async () => {
      const { exec, calls, compiles, release } = gatedCompiler('fail');
      const a = new VisionOcr(exec);
      const b = new VisionOcr(exec);
      const reads = [read(a), read(b)];
      await bothLookedAndMissed(compiles);
      release();
      const [first, second] = await Promise.all(reads);
      expect(first).toBeInstanceOf(OcrUnavailableError);
      expect(second).toBe(first);
      // ...and it sticks for each of them: neither recompiles on its next read.
      expect(await read(a)).toBe(first);
      expect(await read(b)).toBe(first);
      expect(calls).toEqual(['version', 'compile']);
      const third = await read(new VisionOcr(exec));
      expect(third).toBeInstanceOf(OcrUnavailableError);
      expect(third).not.toBe(first);
      expect(calls).toEqual(['version', 'compile', 'compile']);
    }));

  it('two builds in one process stage on different paths, and a failed one leaves no staging file behind', () =>
    onHost('darwin', async () => {
      const { exec, compiles, release } = gatedCompiler('fail');
      release();
      await read(new VisionOcr(exec));
      await read(new VisionOcr(exec));
      expect(compiles).toHaveLength(2);
      const [one, two] = compiles;
      expect(one.staging).not.toBe(two.staging);
      expect(one.source).not.toBe(two.source);
      for (const c of compiles) {
        expect(c.staging).toContain(`.${process.pid}.`);
        expect(existsSync(c.staging)).toBe(false);
        expect(existsSync(c.source)).toBe(false);
      }
    }));

  it('a source write that fails half-way (ENOSPC) leaves no partial source, and is forgotten: the next read builds again', () =>
    onHost('darwin', async () => {
      const { exec, calls, compiles, release } = gatedCompiler('fail');
      release();
      let source: string | undefined;
      const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      vi.mocked(writeFile).mockImplementationOnce(async (path) => {
        source = String(path);
        await real.writeFile(source, 'import Foun');
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      });
      const ocr = new VisionOcr(exec);
      const first = await read(ocr);
      expect(first).not.toBeInstanceOf(OcrUnavailableError);
      expect((first as Error).message).toMatch(/^ENOSPC/);
      expect(source).toMatch(new RegExp(`\\.${process.pid}\\.[0-9a-f-]{36}\\.swift$`));
      expect(existsSync(source!)).toBe(false);
      expect(calls).toEqual(['version']);
      // A disk that was full says nothing about the compiler: the same engine builds again.
      expect(await read(ocr)).toBeInstanceOf(OcrUnavailableError);
      expect(calls).toEqual(['version', 'compile']);
      expect(compiles[0].source).not.toBe(source);
    }));
});
