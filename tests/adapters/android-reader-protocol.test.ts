import { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { FakeReaderChild } from '../helpers/reader-child.js';
import { Frames, readerCommand, ReaderFailure, ReaderSession } from '../../src/adapters/android-reader-protocol.js';

const TREE = '<hierarchy rotation="0"><node text="Žltý" /></hierarchy>';

describe('the reader’s answers in its stdout', () => {
  const body = 'á\nb';
  const bytes = Buffer.from(`averi r1 ok quiet=3 walk=9 bytes=${Buffer.byteLength(body)}\n${body}\naveri r2 error kind=busy bytes=2\nno\n`);

  it('are told apart by their length in bytes, whatever the chunks and the body’s own line breaks', () => {
    const whole = new Frames().push(bytes);
    expect(whole).toEqual([
      { id: 'r1', ok: true, facts: { quiet: '3', walk: '9' }, body },
      { id: 'r2', ok: false, facts: { kind: 'busy' }, body: 'no' },
    ]);
    const frames = new Frames();
    expect([...bytes].flatMap((b) => frames.push(Buffer.from([b])))).toEqual(whole);
  });

  it('a line that is no answer is kept as noise, and hides none after it', () => {
    const frames = new Frames();
    expect(frames.push(Buffer.from('WARNING: linker\naveri r1 ok bytes=0\n\n')).map((a) => a.id)).toEqual(['r1']);
    expect(frames.noise).toEqual(['WARNING: linker']);
  });
});

describe('ReaderSession', () => {
  it('gives a read its quiet, the age of the last action, and the device’s times', async () => {
    const child = new FakeReaderChild({ read: `ok connect=0 connection=2 quiet=700 walk=20 during=1 events=5 bytes=${Buffer.byteLength(TREE)}\n${TREE}\n` });
    const reader = await ReaderSession.over(child);
    expect(reader.devicePid).toBe(41);
    expect(await reader.read(0)).toMatchObject({ xml: TREE, connection: 2, quiet: 700, walk: 20, during: 1 });
    expect(child.asked[0]).toBe('r1 read 0 -1 10000');
    await reader.read(undefined, 12.7, 5_000);
    expect(child.asked[1]).toBe('r2 read 1000 12 5000');
  });

  it('throws the reader’s own word for a failure: another holder is busy', async () => {
    const reader = await ReaderSession.over(new FakeReaderChild({ connect: 'error kind=busy bytes=4\nheld\n' }));
    await expect(reader.ask('connect')).rejects.toMatchObject({ kind: 'busy', message: 'busy: held' });
    const odd = await ReaderSession.over(new FakeReaderChild({ connect: 'error kind=new-word bytes=1\nx\n' }));
    await expect(odd.ask('connect')).rejects.toMatchObject({ kind: 'failed' });
  });

  it('a request with no answer in its bound fails, and a late answer to it is nobody’s', async () => {
    const child = new FakeReaderChild({});
    const reader = await ReaderSession.over(child);
    await expect(reader.ask('ping', [], 5)).rejects.toMatchObject({ kind: 'no-answer' });
    child.say('averi r1 ok held=true bytes=0\n\n');
    const next = reader.ask('ping', [], 1000);
    child.say('averi r2 ok held=false bytes=0\n\n');
    expect((await next).facts.held).toBe('false');
  });

  it('the child’s end fails what waits and what is asked after, with what it said', async () => {
    const child = new FakeReaderChild({});
    const reader = await ReaderSession.over(child);
    const waiting = reader.ask('ping');
    child.stderr.emit('data', Buffer.from('Killed'));
    child.emit('close', 137);
    await expect(waiting).rejects.toThrow('gone: the reader ended (exit 137): Killed');
    await expect(reader.ask('ping')).rejects.toBeInstanceOf(ReaderFailure);
    expect(await reader.close()).toBe('ended');
  });

  it('is ended by the end of its stdin; one that stays is killed', async () => {
    const good = new FakeReaderChild({});
    expect(await (await ReaderSession.over(good)).close()).toBe('ended');
    expect(good.signals).toEqual([]);
    const deaf = new FakeReaderChild({}, { deaf: true });
    expect(await (await ReaderSession.over(deaf)).close(5)).toBe('killed');
    expect(deaf.signals).toEqual(['SIGKILL']);
  });

  it('a child that says no hello is ended and the start fails', async () => {
    const child = new FakeReaderChild({}, { hello: false });
    const ended = vi.fn();
    child.on('close', ended);
    await expect(ReaderSession.over(child, 5)).rejects.toMatchObject({ kind: 'no-answer' });
    expect(ended).toHaveBeenCalledOnce();
  });

  it('runs the reader in the shell’s own process, so the end of the shell is its end', () => {
    expect(readerCommand('/device/reader.jar', 400)).toBe('export CLASSPATH=/device/reader.jar; exec app_process / dev.averi.reader.AveriReader 400');
  });

  it('a write to a child that has gone is told by its end, not thrown at the server', async () => {
    const thrown: unknown[] = [];
    const heard = (e: unknown) => void thrown.push(e);
    process.prependListener('uncaughtException', heard);
    try {
      // It closes its stdin and lives on for a moment: the write fails first (EPIPE), the end comes after.
      const child = spawn(process.execPath, ['-e', "require('fs').closeSync(0); process.stdout.write('averi hello ok pid=7 sdk=33 bytes=0\\n\\n'); setTimeout(() => {}, 300)"], { stdio: 'pipe' });
      const reader = await ReaderSession.over(child);
      await expect(reader.read()).rejects.toMatchObject({ kind: 'gone' });
      expect(thrown).toEqual([]);
    } finally {
      process.off('uncaughtException', heard);
    }
  });
});
