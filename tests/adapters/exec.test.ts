import { afterEach, describe, expect, it, vi } from 'vitest';
import { homedir, tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { exec, ExecError, hostHome, hostPaths, hostPathsOut } from '../../src/adapters/exec.js';

// os.homedir() reads the process's own $HOME, which a worker thread's process.env is a copy of: under Stryker's
// thread pool a `vi.stubEnv('HOME', …)` never reaches it. Read it from process.env, as it is read on POSIX, so the
// stubs below hold in either pool (ADR 0038's A98 amendment).
vi.mock('node:os', async (real) => {
  const os = await real<typeof import('node:os')>();
  return { ...os, homedir: () => process.env.HOME ?? os.homedir() };
});

describe('exec', () => {
  it('captures stdout as a Buffer', async () => {
    const result = await exec('printf', ['hello']);
    expect(Buffer.isBuffer(result.stdout)).toBe(true);
    expect(result.stdout.toString('utf8')).toBe('hello');
  });

  it('captures stderr as a string on success', async () => {
    const result = await exec('sh', ['-c', 'echo warn >&2; echo out']);
    expect(result.stderr.trim()).toBe('warn');
    expect(result.stdout.toString('utf8').trim()).toBe('out');
  });

  it('rejects with ExecError carrying exit code and stderr', async () => {
    await expect(exec('sh', ['-c', 'echo boom >&2; exit 3'])).rejects.toMatchObject({
      name: 'ExecError',
      exitCode: 3,
      stderr: expect.stringContaining('boom'),
    });
  });

  // A166: a quote that takes the first line says what failed, not the argv (adapters/failure-text.ts#causeFirstText).
  it('ExecError.causeFirst says what failed first, the message beneath', async () => {
    const err = await exec('sh', ['-c', 'echo boom >&2; exit 3']).then(() => undefined, (e: unknown) => e as InstanceType<typeof ExecError>);
    expect(err?.causeFirst()).toBe(`sh exited 3: boom\n${err?.message.split('\n')[0]}`);
  });

  it('ExecError keeps what the command printed to STDOUT (xcodebuild puts diagnostics there)', async () => {
    const err = await exec('sh', ['-c', 'echo "error: details on stdout"; echo trailer >&2; exit 65'])
      .then(() => undefined, (e: unknown) => e as InstanceType<typeof ExecError>);
    expect(err).toBeInstanceOf(ExecError);
    expect(err?.stdout.toString('utf8')).toContain('error: details on stdout');
    expect(err?.stderr).toContain('trailer');
  });

  it('rejects with ExecError for a missing binary', async () => {
    await expect(exec('definitely-not-a-real-binary-xyz', [])).rejects.toBeInstanceOf(ExecError);
  });

  it('kills the process and flags timedOut when the timeout elapses', async () => {
    await expect(exec('sleep', ['5'], { timeoutMs: 100 })).rejects.toMatchObject({
      name: 'ExecError',
      timedOut: true,
      signal: 'SIGKILL',
    });
  });

  it('a child that closes its stdin unread is answered by its exit: a 1 MB stdin\'s EPIPE takes nothing down (A93)', async () => {
    const uncaught = vi.fn();
    process.prependListener('uncaughtException', uncaught);
    try {
      await expect(exec('sh', ['-c', 'exec 0<&-; exit 3'], { stdin: 'x'.repeat(1024 * 1024) })).rejects.toMatchObject({
        name: 'ExecError',
        exitCode: 3,
      });
      await new Promise((settle) => setImmediate(settle));
      expect(uncaught).not.toHaveBeenCalled();
    } finally {
      process.removeListener('uncaughtException', uncaught);
    }
  });

  it('a child killed from outside is no timeout: its stderr stays and the signal is named (A93)', async () => {
    const err = await exec('sh', ['-c', 'echo said >&2; kill -9 $$']).then(() => undefined, (e: unknown) => e as ExecError);
    expect(err).toMatchObject({ timedOut: false, signal: 'SIGKILL', exitCode: null, stderr: 'said\n' });
    expect(err?.message).toBe('Command failed (killed by SIGKILL): sh -c echo said >&2; kill -9 $$\nsaid');
  });

  it('a child that exits names no signal', async () => {
    await expect(exec('sh', ['-c', 'exit 3'])).rejects.toMatchObject({ exitCode: 3, signal: null });
  });
});

describe('ExecError: its message is commandFailureText, its fields every byte (D70)', () => {
  const TRACE = `Traceback (most recent call last):\n  File "${homedir()}/idb/main.py", line 1, in m\nException: boom\n`;

  it('a crash reads one line with no home in the message, and stderr, command and stack keep what detectors and logs read', async () => {
    const script = `cat >&2 <<'T'\n${TRACE}T\nexit 1`;
    const err = await exec('sh', ['-c', script]).then(() => undefined, (e: unknown) => e as ExecError);
    expect(err?.message).toBe(`Command failed (exit 1): sh -c ${script.replace(homedir(), '~')}\nsh crashed: Exception: boom (Python traceback left out: run the command by hand, with the real text and paths, to see it)`);
    expect(err?.stderr).toBe(TRACE);
    expect(err?.command).toBe(`sh -c ${script}`);
    expect(err?.exitCode).toBe(1);
    expect(err?.stack).toContain('ExecError');
  });

  it('a word declared typed (ExecOptions.typed) is <typed text> in command, message and stack, and in node\'s own line for a silent child (A17)', async () => {
    const err = await exec('sh', ['-c', 'exit 3', 'hunter2'], { typed: [2] }).then(() => undefined, (e: unknown) => e as ExecError);
    expect(err?.command).toBe('sh -c exit 3 <typed text>');
    expect(err?.message).toBe('Command failed (exit 3): sh -c exit 3 <typed text>\nCommand failed: sh -c exit 3 <typed text>');
    expect(err?.stderr).toBe('Command failed: sh -c exit 3 <typed text>\n');
    expect(err?.stack).not.toContain('hunter2');
  });

  it('a typed word stays out of a timeout too; what the child prints is not exec\'s to mask', async () => {
    const late = await exec('sh', ['-c', 'sleep 5', 'hunter2'], { typed: [2], timeoutMs: 100 }).then(() => undefined, (e: unknown) => e as ExecError);
    expect(late?.timedOut).toBe(true);
    expect(late?.command).toBe('sh -c sleep 5 <typed text>');
    expect(`${late?.message}${late?.stack}${late?.stderr}`).not.toContain('hunter2');
    const said = await exec('sh', ['-c', 'echo "$0" >&2; exit 1', 'hunter2'], { typed: [2] }).then(() => undefined, (e: unknown) => e as ExecError);
    expect(said?.command).toBe('sh -c echo "$0" >&2; exit 1 <typed text>');
    expect(said?.stderr).toBe('hunter2\n');
  });

  it('is built from one details object: every field by name, the ones left out at their defaults (A109)', () => {
    const cause = new Error('c');
    const err = new ExecError({ command: 'adb devices', exitCode: null, stderr: 'said', stdout: Buffer.from('out'), signal: 'SIGABRT', note: 'tail', cause });
    expect(err).toMatchObject({ command: 'adb devices', exitCode: null, stderr: 'said', timedOut: false, signal: 'SIGABRT', cause });
    expect(err.stdout.toString('utf8')).toBe('out');
    expect(err.message).toBe('Command failed (killed by SIGABRT): adb devices\nsaid\ntail');
    const bare = new ExecError({ command: 'c', exitCode: 1, stderr: 's' });
    expect(bare).toMatchObject({ timedOut: false, signal: null });
    expect(bare.stdout).toEqual(Buffer.alloc(0));
    expect('cause' in bare).toBe(false);
    expect(new ExecError({ command: 'c', exitCode: null, stderr: '', timedOut: true }).message).toBe('Command timed out: c');
  });

  it('a note and a cause still go through it', () => {
    const cause = new Error('c');
    const err = new ExecError({ command: 'adb devices', exitCode: 1, stderr: 'said', note: 'tail', cause });
    expect(err.message).toBe('Command failed (exit 1): adb devices\nsaid\ntail');
    expect(err.cause).toBe(cause);
  });

  it('did not answer when its own timeout or any other signal ended it; an exit, or neither (a spawn failure), is no such case', () => {
    const failed = (more: { timedOut?: boolean; signal?: NodeJS.Signals }) => new ExecError({ command: 'c', exitCode: null, stderr: 's', ...more });
    expect(failed({ timedOut: true, signal: 'SIGKILL' }).didNotAnswer).toBe(true);
    expect(failed({ timedOut: true }).didNotAnswer).toBe(true);
    expect(failed({ signal: 'SIGKILL' }).didNotAnswer).toBe(true);
    expect(failed({ signal: 'SIGABRT' }).didNotAnswer).toBe(true);
    expect(failed({}).didNotAnswer).toBe(false);
    expect(new ExecError({ command: 'c', exitCode: 1, stderr: 's' }).didNotAnswer).toBe(false);
  });

  it('withNote: a new ExecError, every field kept, the note on its message and stack, the original its cause', () => {
    const original = new ExecError({ command: 'adb shell monkey', exitCode: null, stderr: 'said', timedOut: true, stdout: Buffer.from('out'), signal: 'SIGKILL' });
    const noted = original.withNote('monkey printed: x');
    expect(noted).not.toBe(original);
    expect(noted).toMatchObject({ command: 'adb shell monkey', exitCode: null, stderr: 'said', timedOut: true, signal: 'SIGKILL', cause: original });
    expect(noted.stdout).toBe(original.stdout);
    expect(noted.message).toBe(`${original.message}\nmonkey printed: x`);
    expect(noted.stack).toContain('monkey printed: x');
  });

  it('withHeadline: the line first, on the message and the stack, every field kept; causeFirst and withNote keep it first', () => {
    const original = new ExecError({ command: 'idb ui tap', exitCode: 1, stderr: 'said', stdout: Buffer.from('out'), signal: null });
    expect(original.headline).toBeUndefined();
    const headed = original.withHeadline('why, and what to do');
    expect(headed).toMatchObject({ command: 'idb ui tap', exitCode: 1, stderr: 'said', timedOut: false, signal: null, headline: 'why, and what to do', cause: original });
    expect(headed.stdout).toBe(original.stdout);
    expect(headed.message).toBe('why, and what to do\nCommand failed (exit 1): idb ui tap\nsaid');
    expect(headed.stack).toContain('why, and what to do');
    expect(headed.causeFirst()).toBe(headed.message);
    expect(headed.withNote('a note').message).toBe(`${headed.message}\na note`);
  });

  describe('the home it passes', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('leaves a headline too, whose field keeps every byte', () => {
      vi.stubEnv('HOME', '/opt/me');
      const headed = new ExecError({ command: 'c', exitCode: 1, stderr: 's' }).withHeadline('look in /opt/me/a');
      expect(headed.message).toBe('look in ~/a\nCommand failed (exit 1): c\ns');
      expect(headed.headline).toBe('look in /opt/me/a');
    });

    it('is the real one: the rule only an own home has, past a word\'s start, reaches it', () => {
      vi.stubEnv('HOME', '/opt/me');
      expect(new ExecError({ command: 'c', exitCode: 1, stderr: 'https://h/opt/me/a' }).message).toBe('Command failed (exit 1): c\nhttps://h~/a');
    });

    it('holds the real temporary folder, even under home or in a folder no rule knows (A94)', () => {
      vi.stubEnv('HOME', '/opt/me');
      vi.stubEnv('TMPDIR', '/opt/me/scratch/T/');
      expect(hostPaths().tmp).toContain('/opt/me/scratch/T');
      expect(hostPathsOut('see /opt/me/scratch/T/x/a.apk and /opt/me/b')).toBe('see <tmp>/a.apk and ~/b');
      vi.stubEnv('TMPDIR', '/scratch/run1/T');
      expect(hostPathsOut('/scratch/run1/T/x/a.apk')).toBe('<tmp>/a.apk');
    });

    it('holds a temporary folder that is a link as given and as resolved (A94)', () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'a94-')));
      try {
        mkdirSync(join(root, 'real', 'T'), { recursive: true });
        symlinkSync(join(root, 'real', 'T'), join(root, 'link'));
        vi.stubEnv('HOME', '/opt/me');
        vi.stubEnv('TMPDIR', join(root, 'link'));
        expect(hostPaths().tmp).toEqual([join(root, 'link'), join(root, 'real', 'T')]);
        expect(hostPathsOut(`${join(root, 'real', 'T')}/x/a.apk`)).toBe('<tmp>/a.apk');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it('hostHome reads it too, and hostPathsOut asks it', () => {
      vi.stubEnv('HOME', '/opt/me');
      expect(hostHome()).toBe('/opt/me');
      expect(hostPathsOut('https://h/opt/me/a')).toBe('https://h~/a');
    });
  });

  it('a failure to word it never destroys the error: the raw shape stands, and the fields', () => {
    const err = new ExecError({ command: 'adb devices', exitCode: 1, stderr: undefined as unknown as string, note: 'tail' });
    expect(err.message).toBe('Command failed (exit 1): adb');
    expect(err.exitCode).toBe(1);
    expect(err.stack).toContain('ExecError');
    expect(new ExecError({ command: undefined as unknown as string, exitCode: null, stderr: '', timedOut: true }).message).toBe('Command timed out: undefined');
    expect(new ExecError({ command: 'idb ui text hunter2 --udid U', exitCode: 1, stderr: undefined as unknown as string }).message).toBe('Command failed (exit 1): idb');
  });

  it('the same failure without any of it stays exec\'s bytes', () => {
    expect(new ExecError({ command: "adb -s emulator-9998 shell monkey -p dev.averi.lab", exitCode: 1, stderr: "adb: device 'emulator-9998' not found\n" }).message)
      .toBe("Command failed (exit 1): adb -s emulator-9998 shell monkey -p dev.averi.lab\nadb: device 'emulator-9998' not found");
  });
});
