import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeReaderChild } from '../helpers/reader-child.js';
import { AFTER_ACTION_MS, AndroidReader, ANDROID_READER_CALL_END, ANDROID_READER_CALL_START, androidReaderDisabled, IDLE_MS, killAndroidReadersOnExit, READER_PATH, type AndroidReaderCall } from '../../src/adapters/android-reader.js';
import { READER_JAR_BASE64, READER_JAR_SHA256 } from '../../src/adapters/android-reader-jar.js';
import { ExecError, type ExecFn } from '../../src/adapters/exec.js';

const XML = '<hierarchy rotation="0"/>';
const answered = `ok connect=0 connection=1 quiet=0 walk=1 during=0 events=0 bytes=${XML.length}\n${XML}\n`;
const failing = (kind: string) => `error kind=${kind} bytes=1\nx\n`;
const SWITCH = process.env.AVERI_ANDROID_READER;

beforeEach(() => {
  delete process.env.AVERI_ANDROID_READER;
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  if (SWITCH === undefined) delete process.env.AVERI_ANDROID_READER;
  else process.env.AVERI_ANDROID_READER = SWITCH;
});

/** A device of API `sdk` with the reader's file `there` or not; each start takes the next of `children`. */
function setup(o: { serial?: string; sdk?: number; booted?: () => boolean; there?: boolean; children?: (() => FakeReaderChild)[]; exec?: ExecFn } = {}) {
  const calls: string[] = [];
  const stdins: (string | undefined)[] = [];
  const said: string[] = [];
  const started: FakeReaderChild[] = [];
  const children = o.children ?? [() => new FakeReaderChild({ read: answered, release: 'ok bytes=0\n\n' })];
  const exec: ExecFn = o.exec ?? (async (_cmd, args, opts) => {
    calls.push(args.slice(3).join(' '));
    stdins.push(opts?.stdin);
    return { stdout: Buffer.from(args[3].startsWith('getprop') ? `${o.sdk ?? 33}\n${o.booted?.() === false ? '' : '1'}\n${o.there === false ? 'absent' : 'there'}\n` : ''), stderr: '' };
  });
  const reader = new AndroidReader({
    serial: o.serial ?? 'S',
    exec,
    spawn: () => {
      const child = children[Math.min(started.length, children.length - 1)]();
      started.push(child);
      return child;
    },
    log: (line) => said.push(line),
  });
  const dump = vi.fn(async () => 'dumped');
  /** A read, and what of the start or the end it set off. */
  const read = async (opts?: Parameters<AndroidReader['tree']>[1]) => {
    const answer = reader.tree(dump, opts);
    await vi.advanceTimersByTimeAsync(0);
    const { said, byReader } = await answer;
    expect(byReader).toBe(said !== 'dumped');
    return said;
  };
  return { reader, dump, read, calls, stdins, said, started };
}

describe('the start', () => {
  it('is set off by the first read, which the dump serves without waiting for it; the next read is the reader’s', async () => {
    const { read, calls, started, dump } = setup();
    expect(calls).toEqual([]);
    expect(await read()).toBe('dumped');
    expect(started).toHaveLength(1);
    expect(await read()).toBe(XML);
    expect(started[0].asked).toEqual(['r1 read 1000 -1 10000']);
    expect(dump).toHaveBeenCalledOnce();
  });

  it('pushes the jar, checked against its hash, only where the device lacks it', async () => {
    const there = setup();
    await there.read();
    expect(there.calls).toHaveLength(1);
    const absent = setup({ there: false });
    await absent.read();
    expect(absent.calls).toHaveLength(2);
    expect(absent.stdins).toEqual([undefined, READER_JAR_BASE64]);
    expect(there.calls[0]).toContain(`sha256sum ${READER_PATH}`);
    expect(there.calls[0]).toContain(READER_JAR_SHA256);
    for (const word of ['base64 -d', READER_JAR_SHA256, 'chmod 444', `mv -f $t ${READER_PATH}`]) expect(absent.calls[1]).toContain(word);
    expect(READER_PATH).toContain(READER_JAR_SHA256.slice(0, 16));
  });

  it('below API 33 there is none: the dump alone, asked once and silently', async () => {
    const { read, calls, started, said } = setup({ sdk: 32 });
    for (let i = 0; i < 4; i++) expect(await read()).toBe('dumped');
    expect({ calls: calls.length, started, said }).toEqual({ calls: 1, started: [], said: [] });
  });

  it('a device that does not answer is no failure: asked again at each read', async () => {
    let asked = 0;
    const { read, said } = setup({
      exec: async () => {
        asked++;
        throw new ExecError({ command: 'adb', exitCode: 1, stderr: 'error: device offline' });
      },
    });
    for (let i = 0; i < 4; i++) await read();
    expect(asked).toBe(4);
    expect(said).toEqual([]);
  });

  it('nor is one still booting: no start is tried until Android is up', async () => {
    let up = false;
    const { read, started, said } = setup({ booted: () => up });
    for (let i = 0; i < 4; i++) expect(await read()).toBe('dumped');
    expect(started).toEqual([]);
    up = true;
    await read();
    expect(await read()).toBe(XML);
    expect(said).toEqual([]);
  });

  it('off after two failed starts in a row, said once', async () => {
    const { read, started, said } = setup({ children: [() => new FakeReaderChild({}, { hello: false, deaf: true })] });
    for (let i = 0; i < 4; i++) {
      expect(await read()).toBe('dumped');
      await vi.advanceTimersByTimeAsync(15_000);
    }
    expect(started).toHaveLength(2);
    expect(started.map((c) => c.signals)).toEqual([['SIGKILL'], ['SIGKILL']]);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^averi: device S: android reader off until the device is selected again \(2 failures in a row, the last: no-answer.*uiautomator dump/);
  });
});

describe('a read', () => {
  /** `read` with the clock run until it is answered; when it was asked of the reader, from now. */
  const untilAsked = async (reader: AndroidReader, child: FakeReaderChild): Promise<{ after: number; asked: string }> => {
    const from = performance.now();
    const n = child.asked.length;
    const read = reader.tree(async () => 'dumped');
    await vi.advanceTimersByTimeAsync(0);
    while (child.asked.length === n) await vi.advanceTimersByTimeAsync(10);
    await read;
    return { after: performance.now() - from, asked: child.asked.at(-1)!.split(' ').slice(1).join(' ') };
  };

  it('snapshots 2 s after the END of the last action, a failed one too: asked a second after it, for a second of quiet', async () => {
    const { reader, read, started } = setup();
    await read();
    const [child] = started as [FakeReaderChild];
    await reader.acting(async () => void (await vi.advanceTimersByTimeAsync(700)));
    expect(await untilAsked(reader, child)).toEqual({ after: AFTER_ACTION_MS, asked: 'read 1000 0 10000' });
    await reader.acting(() => Promise.reject(new Error('x'))).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    expect(await untilAsked(reader, child)).toEqual({ after: AFTER_ACTION_MS - 300, asked: 'read 1000 0 10000' });
    await vi.advanceTimersByTimeAsync(400);
    expect(await untilAsked(reader, child)).toEqual({ after: 0, asked: 'read 1000 400 10000' });
  });

  it('counts from the end of an action still under way when it was asked, but waits 10 s for it at most', async () => {
    const { reader, read, started } = setup();
    await read();
    const [child] = started as [FakeReaderChild];
    const act = (ms: number) => reader.acting(() => new Promise<void>((r) => setTimeout(r, ms)));
    const short = act(600);
    expect(await untilAsked(reader, child)).toEqual({ after: 600 + AFTER_ACTION_MS, asked: 'read 1000 0 10000' });
    await short;
    const long = act(5_000);
    expect(await untilAsked(reader, child)).toEqual({ after: 5_000 + AFTER_ACTION_MS, asked: 'read 1000 0 10000' });
    await long;
    const install = act(60_000);
    expect(await untilAsked(reader, child)).toEqual({ after: 10_000, asked: 'read 1000 0 10000' });
    await vi.advanceTimersByTimeAsync(60_000);
    await install;
  });

  it('keeps within a caller’s own time, reader and dump together', async () => {
    const { read, started } = setup();
    await read();
    await read({ withinMs: 5_000 });
    expect(started[0].asked).toEqual(['r1 read 1000 -1 4500']);

    // No answer: over at 5 s, and the read after it waits for that reader's end.
    const hung = setup({ serial: 'BOUNDED', children: [() => new FakeReaderChild({}, { deaf: true })] });
    await hung.read();
    const over = hung.reader.tree(hung.dump, { withinMs: 5_000 }).then(() => 'answered', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await over).toMatch(/^no-answer/);
    expect(hung.dump).toHaveBeenCalledOnce();
    const next = hung.reader.tree(hung.dump);
    await vi.advanceTimersByTimeAsync(900);
    expect(hung.dump).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(200);
    expect((await next).said).toBe('dumped');

    // A failure with time left for one is a dump, told what is left.
    const busy = setup({ children: [() => new FakeReaderChild({ read: failing('busy') })] });
    await busy.read();
    const late = busy.reader.tree(busy.dump, { withinMs: 5_000 });
    await vi.advanceTimersByTimeAsync(1_300);
    expect((await late).said).toBe('dumped');
    expect(busy.dump).toHaveBeenLastCalledWith(3_800);
  });

  it('that finds the reader gone is a dump and no failure; the next starts after a pause that doubles', async () => {
    const { read, started, said } = setup();
    await read();
    const startsAt = async (n: number) => {
      const from = performance.now();
      while (started.length < n) {
        await vi.advanceTimersByTimeAsync(100);
        await read();
      }
      return performance.now() - from;
    };
    for (const [i, pause] of [1_000, 2_000, 4_000, 8_000].entries()) {
      started[i]!.emit('close', 255); // adb kill-server, the emulator restarted
      expect(await read()).toBe('dumped');
      expect(await startsAt(i + 2)).toBeCloseTo(pause, -1);
      expect(await read()).toBe(XML);
    }
    expect(said).toEqual([]);
    // One that lived a minute starts the pauses over.
    await vi.advanceTimersByTimeAsync(60_000);
    started[4]!.emit('close', 255);
    await read();
    expect(await startsAt(6)).toBeCloseTo(1_000, -1);
  });

  it('without an answer, twice in a process, turns it off whatever was answered between; for a new adapter of the device too', async () => {
    const deaf = () => {
      let n = 0;
      const c = new FakeReaderChild({ read: answered }, { deaf: true });
      const write = c.stdin.write;
      c.stdin.write = (line: string) => (++n % 2 === 0 ? undefined : write(line));
      return c;
    };
    const { reader, dump, started, said } = setup({ serial: 'HANGS', children: [deaf] });
    const from = performance.now();
    for (let i = 0; i < 12; i++) {
      const answer = reader.tree(dump);
      await vi.advanceTimersByTimeAsync(0);
      let over = false;
      void answer.then(() => (over = true));
      while (!over) await vi.advanceTimersByTimeAsync(100);
    }
    expect(performance.now() - from).toBeLessThanOrEqual(2 * (15_000 + 3_000) + 1_000);
    expect(started).toHaveLength(2);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('off for this process (2 reads without an answer, the last: no-answer');
    const again = setup({ serial: 'HANGS' });
    for (let i = 0; i < 3; i++) expect(await again.read()).toBe('dumped');
    expect(again.started).toEqual([]);
  });

  it('what the reader could not read is said in the dump’s words, and is no failure', async () => {
    for (const [kind, words] of [['null-root', 'ERROR: null root node returned by UiTestAutomationBridge.'], ['not-quiet', 'ERROR: could not get idle state.']]) {
      const { read, dump, said } = setup({ children: [() => new FakeReaderChild({ read: failing(kind) })] });
      await read();
      for (let i = 0; i < 3; i++) expect(await read()).toBe(words);
      expect(dump).toHaveBeenCalledOnce();
      expect(said).toEqual([]);
    }
  });

  it('that fails is a dump, the reader ended before it; two in a row turn it off', async () => {
    const events: string[] = [];
    const child = () => {
      const c = new FakeReaderChild({ read: failing('failed') });
      c.on('close', () => events.push('ended'));
      return c;
    };
    const { reader, dump, read, started, said } = setup({ children: [child] });
    dump.mockImplementation(async () => (events.push('dump'), 'dumped'));
    for (let i = 0; i < 6; i++) expect(await read()).toBe('dumped');
    // Start, fail, start, fail, then the dump alone.
    expect(events).toEqual(['dump', 'ended', 'dump', 'dump', 'ended', 'dump', 'dump', 'dump']);
    expect(started).toHaveLength(2);
    expect(said).toHaveLength(1);
    await reader.dispose();
  });

  it('an answer between two failures keeps it on', async () => {
    let n = 0;
    const flaky = () => {
      const c = new FakeReaderChild({ read: answered });
      const write = c.stdin.write;
      c.stdin.write = (line: string) => (++n % 2 === 0 ? c.emit('close', 137) : write(line));
      return c;
    };
    const { read, said } = setup({ children: [flaky] });
    for (let i = 0; i < 12; i++) expect(['dumped', XML]).toContain(await read());
    expect(n).toBeGreaterThan(5);
    expect(said).toEqual([]);
  });

  it('with no answer in its bound kills the reader, on the device too, then dumps', async () => {
    const { reader, dump, read, started, calls } = setup({ children: [() => new FakeReaderChild({}, { deaf: true })] });
    await read();
    const hung = reader.tree(dump);
    await vi.advanceTimersByTimeAsync(14_900);
    expect(dump).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1_200);
    expect((await hung).said).toBe('dumped');
    expect(started[0].signals).toEqual(['SIGKILL']);
    expect(calls.at(-1)).toBe('grep -q AveriReader /proc/41/cmdline && kill -9 41');
  });

  it('with UiAutomation held by another process waits past an idle reader’s hold, then dumps, and never turns the reader off', async () => {
    const { reader, dump, read, said, started } = setup({ children: [() => new FakeReaderChild({ read: failing('busy') })] });
    for (let i = 0; i < 4; i++) {
      await read();
      const calls = dump.mock.calls.length;
      const busy = reader.tree(dump);
      await vi.advanceTimersByTimeAsync(IDLE_MS);
      expect(dump).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(500);
      expect((await busy).said).toBe('dumped');
    }
    expect(started).toHaveLength(4);
    expect(said).toEqual([]);
  });

  it('waits for the one before it: no dump beside a read, no read beside a dump', async () => {
    const { reader, read, started } = setup({ children: [() => new FakeReaderChild({})] });
    await read();
    let dumped!: (s: string) => void;
    const slow = reader.tree(() => new Promise((r) => (dumped = r)), { byDump: true });
    const next = reader.tree(async () => 'never');
    await vi.advanceTimersByTimeAsync(0);
    expect(started[0].asked).toEqual(['r1 release']);
    started[0].say('averi r1 ok bytes=0\n\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(started[0].asked).toHaveLength(1);
    dumped('dumped');
    expect((await slow).said).toBe('dumped');
    await vi.advanceTimersByTimeAsync(0);
    started[0].say(`averi r2 ${answered}`);
    expect((await next).said).toBe(XML);
  });

  it('rejects as its dump does, and the next is read', async () => {
    const { reader, read } = setup();
    await expect(reader.tree(() => Promise.reject(new Error('dump')))).rejects.toThrow('dump');
    expect(await read()).toBe(XML);
  });

  it('by the dump lets UiAutomation go first and keeps the reader', async () => {
    const { read, started, dump } = setup();
    await read();
    expect(await read({ byDump: true })).toBe('dumped');
    expect(started[0].asked).toEqual(['r1 release']);
    expect(await read()).toBe(XML);
    expect(dump).toHaveBeenCalledTimes(2);
    expect(started).toHaveLength(1);
  });

  it('is published for whoever counts reads, with whether it was answered', async () => {
    const seen: string[] = [];
    const [start, end] = [() => seen.push('start'), (m: unknown) => seen.push(`end ${(m as AndroidReaderCall).ok}`)];
    ANDROID_READER_CALL_START.subscribe(start);
    ANDROID_READER_CALL_END.subscribe(end);
    try {
      const { read } = setup({ children: [() => new FakeReaderChild({ read: answered }), () => new FakeReaderChild({ read: failing('failed') })] });
      await read();
      await read();
      const failed = setup({ children: [() => new FakeReaderChild({ read: failing('failed') })] });
      await failed.read();
      await failed.read();
    } finally {
      ANDROID_READER_CALL_START.unsubscribe(start);
      ANDROID_READER_CALL_END.unsubscribe(end);
    }
    expect(seen).toEqual(['start', 'end true', 'start', 'end false']);
  });
});

describe('the end', () => {
  it('neither the child nor its pipes keep the server from exiting', async () => {
    const child = new FakeReaderChild({ read: answered });
    const held = [child, child.stdin, child.stdout, child.stderr].map((o) => Object.assign(o, { unref: vi.fn() }));
    await setup({ children: [() => child] }).read();
    for (const o of held) expect(o.unref).toHaveBeenCalledOnce();
  });

  it('AVERI_ANDROID_READER=off, read at each call: nothing is started, a reader that runs is ended before the dump', async () => {
    expect(androidReaderDisabled({ AVERI_ANDROID_READER: 'off' })).toBe(true);
    process.env.AVERI_ANDROID_READER = 'off';
    const { read, calls, started } = setup();
    expect(await read()).toBe('dumped');
    expect(calls).toEqual([]);
    delete process.env.AVERI_ANDROID_READER;
    await read();
    const closed = vi.fn();
    started[0].on('close', closed);
    process.env.AVERI_ANDROID_READER = 'off';
    expect(await read()).toBe('dumped');
    expect(closed).toHaveBeenCalledOnce();
  });

  it('dispose ends the reader, and one still starting; none is started after', async () => {
    const { reader, read, started } = setup();
    const closed = vi.fn();
    await read();
    started[0].on('close', closed);
    await reader.dispose();
    expect(closed).toHaveBeenCalledOnce();
    expect(await read()).toBe('dumped');
    expect(started).toHaveLength(1);

    const slow = setup({ children: [() => new FakeReaderChild({}, { hello: false })] });
    await slow.read();
    slow.started[0].on('close', closed);
    await slow.reader.dispose();
    slow.started[0].say('averi hello ok pid=9 sdk=33 bytes=0\n\n');
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toHaveBeenCalledTimes(2);
    expect(slow.said).toEqual([]);
  });

  it('the process’s exit kills what dispose did not reach', async () => {
    const { read, started } = setup();
    await read();
    killAndroidReadersOnExit();
    expect(started[0].signals).toEqual(['SIGKILL']);
  });
});
