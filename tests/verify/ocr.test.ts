import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExecError, type ExecFn } from '../../src/adapters/exec.js';
import { ocrEngineFor, OcrUnavailableError, ocrUnavailableReason, VisionOcr, type OcrEngine } from '../../src/verify/ocr.js';

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return { ...real, lstatSync: vi.fn(real.lstatSync) };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, writeFile: vi.fn(real.writeFile), lstat: vi.fn(real.lstat), stat: vi.fn(real.stat) };
});

const onHost = async (platform: string, body: () => void | Promise<void>) => {
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    await body();
  } finally {
    Object.defineProperty(process, 'platform', real);
  }
};

const callKind = (cmd: string, args: readonly string[]): 'version' | 'compile' | 'run' =>
  cmd !== 'swiftc' ? 'run' : args[0] === '--version' ? 'version' : 'compile';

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
  /** The toolchain string is unique per test, so the binary cache key never names a real binary. */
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
    ['was killed by a signal from outside', new ExecError({ command: 'swiftc --version', exitCode: null, stderr: 'Command failed: swiftc --version\n', signal: 'SIGKILL' })],
    // A crash's own signal reads like a kill from outside, so it is forgotten too.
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
  const REGION = [{ id: 'element', x: 0, y: 0, w: 10, h: 10 }];
  const recorder = (version: (n: number) => Promise<void>) => {
    const calls: string[] = [];
    let probes = 0;
    const toolchain = `swift-driver test ${randomUUID()}`;
    const exec: ExecFn = async (cmd, args) => {
      const kind = callKind(cmd, args);
      calls.push(kind);
      if (kind === 'version') await version(++probes);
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
        if (kind === 'compile') {
          binary = binaryOf(args[2]);
          await writeFile(args[2], '');
        }
        return { stdout: Buffer.from(kind === 'version' ? toolchain : kind === 'run' ? '{"results":[]}' : ''), stderr: '' };
      };
      try {
        await new VisionOcr(exec).recognize(Buffer.from('png'), REGION);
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
  const REGION = [{ id: 'element', x: 0, y: 0, w: 10, h: 10 }];
  const read = (ocr: VisionOcr) => ocr.recognize(Buffer.from('png'), REGION).catch((e: unknown) => e);
  const settle = () => new Promise((r) => setImmediate(r));
  /**
   * On release neither engine may still be on its way: a late one would find the published binary and the one-compile
   * assertion would pass vacuously.
   */
  const bothLookedAndMissed = async (compiles: { staging: string }[]) => {
    for (;;) {
      if (compiles.length > 0) {
        const binary = binaryOf(compiles[0].staging);
        const looks = vi.mocked(lstatSync).mock.calls.flatMap((c, i) =>
          c[0] === binary ? [vi.mocked(lstatSync).mock.results[i]] : [],
        );
        if (looks.length >= 2) {
          expect(looks.map((r) => r.value)).toEqual([undefined, undefined]);
          return;
        }
      }
      await settle();
    }
  };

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
      expect(await read(ocr)).toBeInstanceOf(OcrUnavailableError);
      expect(calls).toEqual(['version', 'compile']);
      expect(compiles[0].source).not.toBe(source);
    }));
});

describe('VisionOcr — runs only a recognizer this user compiled, from a folder of this user', () => {
  const REGION = [{ id: 'element', x: 0, y: 0, w: 10, h: 10 }];
  const me = process.geteuid!();
  let tmp: string;
  let folder: string;
  let hostTmp: string | undefined;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'averi-test-ocr-'));
    folder = join(tmp, 'averi-ocr-bin');
    hostTmp = process.env.TMPDIR;
    process.env.TMPDIR = tmp;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    process.env.TMPDIR = hostTmp;
    await rm(tmp, { recursive: true, force: true });
  });

  const compiler = () => {
    const calls: string[] = [];
    let binary = '';
    const toolchain = `swift-driver test ${randomUUID()}`;
    const exec: ExecFn = async (cmd, args) => {
      const kind = callKind(cmd, args);
      calls.push(kind);
      if (kind === 'compile') {
        binary = binaryOf(args[2]);
        await writeFile(args[2], '');
      }
      return { stdout: Buffer.from(kind === 'version' ? toolchain : kind === 'run' ? '{"results":[]}' : ''), stderr: '' };
    };
    return { calls, exec, binary: () => binary, read: () => new VisionOcr(exec).recognize(Buffer.from('png'), REGION).catch((e: unknown) => e) };
  };
  const refused = (why: string) => `${folder} ${why}, so averi neither runs a recognizer from it nor compiles one into it: remove it and retry`;

  it('makes the folder for this user alone, and closes one it finds open', () =>
    onHost('darwin', async () => {
      const { calls, read } = compiler();
      expect(await read()).toEqual([]);
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      await chmod(folder, 0o755);
      expect(await read()).toEqual([]);
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      expect(calls).toEqual(['version', 'compile', 'run', 'run']);
    }));

  it('a folder of another user is refused, nothing compiled or run; removed, the same engine reads', () =>
    onHost('darwin', async () => {
      const { calls, exec } = compiler();
      const ocr = new VisionOcr(exec);
      await mkdir(folder);
      const uid = vi.spyOn(process as { geteuid: () => number }, 'geteuid').mockReturnValue(me + 1);
      const refusal = await ocr.recognize(Buffer.from('png'), REGION).catch((e: unknown) => e);
      expect((refusal as Error).message).toBe(refused('belongs to another user'));
      expect(refusal).not.toBeInstanceOf(OcrUnavailableError);
      expect(calls).toEqual(['version']);
      uid.mockRestore();
      expect(await ocr.recognize(Buffer.from('png'), REGION)).toEqual([]);
    }));

  it.each([
    ['link', lstat],
    ['folder behind it', stat],
  ] as const)('another user\'s %s is refused, whoever owns the other', (_, asked) =>
    onHost('darwin', async () => {
      const { calls, read } = compiler();
      await mkdir(join(tmp, 'cache'));
      await symlink(join(tmp, 'cache'), folder);
      const theirs = await asked(folder);
      theirs.uid = me + 1;
      vi.mocked(asked).mockResolvedValueOnce(theirs);
      expect(((await read()) as Error).message).toBe(refused('belongs to another user'));
      expect(calls).toEqual(['version']);
    }));

  it('another user\'s file where the recognizer should be is not run: compiled again in its place', () =>
    onHost('darwin', async () => {
      const { calls, read, binary } = compiler();
      await read();
      const theirs = lstatSync(binary());
      theirs.uid = me + 1;
      vi.mocked(lstatSync).mockReturnValueOnce(theirs);
      expect(await read()).toEqual([]);
      expect(calls).toEqual(['version', 'compile', 'run', 'compile', 'run']);
    }));

  it('a file, or a link that leads to no folder, in its place is refused', () =>
    onHost('darwin', async () => {
      const { calls, read } = compiler();
      await writeFile(folder, '');
      expect(((await read()) as Error).message).toBe(refused('is no folder'));
      await rm(folder);
      await symlink(join(tmp, 'gone'), folder);
      expect(((await read()) as Error).message).toBe(refused('is no folder'));
      expect(await readdir(tmp)).not.toContain('gone');
      expect(calls).toEqual(['version']);
    }));

  it('a link of this user to a folder of this user is followed (the test run links the host\'s cache)', () =>
    onHost('darwin', async () => {
      const { calls, read } = compiler();
      await mkdir(join(tmp, 'cache'));
      await symlink(join(tmp, 'cache'), folder);
      expect(await read()).toEqual([]);
      expect((await stat(join(tmp, 'cache'))).mode & 0o777).toBe(0o700);
      expect(calls).toEqual(['version', 'compile', 'run']);
    }));

  it('a link where the recognizer should be is not run: compiled again in its place', () =>
    onHost('darwin', async () => {
      const { calls, read, binary } = compiler();
      await read();
      await rm(binary());
      await writeFile(join(tmp, 'planted'), '');
      await symlink(join(tmp, 'planted'), binary());
      expect(await read()).toEqual([]);
      expect(calls).toEqual(['version', 'compile', 'run', 'compile', 'run']);
      expect(dirname(binary())).toBe(folder);
    }));
});
