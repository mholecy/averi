import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { AndroidReader, boundsOf, compareTrees, detachedExec, Frames, jdkHome, newest, readerCommand, ReaderFailure, ReaderRun, treeText, type ReaderChild } from '../../scripts/truth/android-reader.js';

/** A child that answers what it is told to: `on` maps a request's op to its answer, none leaving it unanswered. */
class FakeChild extends EventEmitter implements ReaderChild {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly asked: string[] = [];
  readonly signals: string[] = [];
  readonly stdin;

  constructor(answers: Record<string, string>, o: { hello?: boolean; deaf?: boolean; pid?: number } = {}) {
    super();
    this.stdin = Object.assign(new EventEmitter(), {
      write: (line: string) => {
        this.asked.push(line.trim());
        const [id, op] = line.trim().split(' ');
        if (answers[op] !== undefined) this.say(`averi ${id} ${answers[op]}`);
      },
      end: () => {
        if (o.deaf !== true) queueMicrotask(() => this.emit('close', 0));
      },
    });
    if (o.hello !== false) queueMicrotask(() => this.say(`averi hello ok pid=${o.pid ?? 41} sdk=33 bytes=0\n\n`));
  }

  say(text: string): void {
    this.stdout.emit('data', Buffer.from(text));
  }

  kill(signal: 'SIGKILL'): void {
    this.signals.push(signal);
    this.emit('close', null);
  }
}

const node = (attributes: string, inside = '') => `<node class="android.widget.TextView" ${attributes}>${inside}</node>`;
const dump = (inside: string) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${inside}</hierarchy>`;
const TREE = dump(node('text="Žltý" bounds="[0,0][10,10]"'));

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

describe('AndroidReader', () => {
  it('gives a read its quiet, the age of the last action, and the device’s times', async () => {
    const child = new FakeChild({ read: `ok connect=0 connection=2 quiet=700 walk=20 during=1 events=5 bytes=${Buffer.byteLength(TREE)}\n${TREE}\n` });
    const reader = await AndroidReader.over(child);
    expect(reader.devicePid).toBe(41);
    expect(await reader.read(0)).toMatchObject({ xml: TREE, connection: 2, quiet: 700, walk: 20, during: 1 });
    expect(child.asked[0]).toBe('r1 read 0 -1 10000');
    reader.acted();
    await reader.read();
    expect(child.asked[1]).toMatch(/^r2 read 1000 \d+ 10000$/);
  });

  it('throws the reader’s own word for a failure: another holder is busy', async () => {
    const reader = await AndroidReader.over(new FakeChild({ connect: 'error kind=busy bytes=4\nheld\n' }));
    await expect(reader.ask('connect')).rejects.toMatchObject({ kind: 'busy', message: 'busy: held' });
  });

  it('a request with no answer in its bound fails, and a late answer to it is nobody’s', async () => {
    const child = new FakeChild({});
    const reader = await AndroidReader.over(child);
    await expect(reader.ask('ping', [], 5)).rejects.toMatchObject({ kind: 'no-answer' });
    child.say('averi r1 ok held=true bytes=0\n\n');
    const next = reader.ask('ping', [], 1000);
    child.say('averi r2 ok held=false bytes=0\n\n');
    expect((await next).facts.held).toBe('false');
  });

  it('the child’s end fails what waits and what is asked after, with what it said', async () => {
    const child = new FakeChild({});
    const reader = await AndroidReader.over(child);
    const waiting = reader.ask('ping');
    child.stderr.emit('data', Buffer.from('Killed'));
    child.emit('close', 137);
    await expect(waiting).rejects.toThrow('gone: the reader ended (exit 137): Killed');
    await expect(reader.ask('ping')).rejects.toBeInstanceOf(ReaderFailure);
    expect(await reader.close()).toBe('ended');
  });

  it('is ended by the end of its stdin; one that stays is killed', async () => {
    const good = new FakeChild({});
    expect(await (await AndroidReader.over(good)).close()).toBe('ended');
    expect(good.signals).toEqual([]);
    const deaf = new FakeChild({}, { deaf: true });
    expect(await (await AndroidReader.over(deaf)).close(5)).toBe('killed');
    expect(deaf.signals).toEqual(['SIGKILL']);
  });

  it('a child that says no hello is ended and the start fails', async () => {
    const child = new FakeChild({}, { hello: false });
    const ended = vi.fn();
    child.on('close', ended);
    await expect(AndroidReader.over(child, 5)).rejects.toMatchObject({ kind: 'no-answer' });
    expect(ended).toHaveBeenCalledOnce();
  });
});

describe('ReaderRun', () => {
  const runOf = (ps: string, children: (() => FakeChild)[]) => {
    const calls: string[] = [];
    const adb = async (...args: string[]) => {
      calls.push(args.join(' '));
      return { stdout: args[1]?.startsWith('ps ') ? ps : '' };
    };
    return { calls, run: new ReaderRun(adb, () => children.shift()!(), '/device/reader.jar') };
  };

  it('pushes the file so that its process cannot write it', async () => {
    const { calls, run } = runOf('', []);
    await run.push('reader.jar');
    expect(calls).toEqual(['push reader.jar /device/reader.jar', 'shell chmod 444 /device/reader.jar']);
  });

  it('ends every reader still there, removes the file, and starts none after', async () => {
    // Each child made when it is started: its hello is said once, to whoever listens then.
    let b = new FakeChild({});
    const { calls, run } = runOf('  PID ARGS\n    1 init\n', [() => new FakeChild({}), () => (b = new FakeChild({}, { pid: 42 }))]);
    const [first] = [await run.start(), await run.start()];
    await run.end(first);
    const closed = vi.fn();
    b.on('close', closed);
    expect(await run.cleanUp()).toEqual([]);
    expect(closed).toHaveBeenCalledOnce();
    expect(calls.at(-1)).toBe('shell rm -f /device/reader.jar');
    await expect(run.start()).rejects.toThrow('the run is over');
  });

  it('kills on the device a reader of its own that stayed, never another’s', async () => {
    const { calls, run } = runOf('  PID ARGS\n   41 app_process / dev.averi.reader.AveriReader 60000\n   77 app_process / dev.averi.reader.AveriReader 60000\n', []);
    run.owns(41);
    expect(await run.cleanUp()).toEqual(['a reader had to be killed on the device (pid 41)']);
    expect(calls.filter((c) => c.includes('kill'))).toEqual(['shell kill -9 41']);
  });

  it('says what it could not put right, and goes on', async () => {
    const run = new ReaderRun(async () => Promise.reject(new Error('device offline\nmore')), () => new FakeChild({}), '/device/reader.jar');
    expect(await run.cleanUp()).toEqual(['the readers on the device not looked for: device offline', 'the pushed file not removed: device offline']);
  });

  it('runs the reader in the shell’s own process, so the end of the shell is its end', () => {
    expect(readerCommand('/device/reader.jar', 400)).toBe('export CLASSPATH=/device/reader.jar; exec app_process / dev.averi.reader.AveriReader 400');
  });
});

describe('the comparison of two dumps', () => {
  it('the same but for the status line after the root: equal, and character for character', () => {
    expect(compareTrees(`${TREE}UI hierchary dumped to: /dev/tty`, TREE)).toEqual({ equal: true, verbatim: true, differences: [], count: 0 });
  });

  it('an attribute averi does not read: equal, not verbatim', () => {
    expect(compareTrees(TREE, TREE.replace('<node ', '<node NAF="true" '))).toMatchObject({ equal: true, verbatim: false });
  });

  it('names where they differ: a rect, a node one of them lacks', () => {
    const moved = compareTrees(TREE, TREE.replace('[0,0][10,10]', '[0,5][10,15]'));
    expect(moved).toMatchObject({ equal: false, count: 1 });
    expect(moved.differences[0]).toMatch(/rect\.y: 0 ≠ 5$/);
    const child = node('text="b" bounds="[0,0][5,5]"');
    expect(compareTrees(dump(node('text="a" bounds="[0,0][10,10]"', child)), dump(node('text="a" bounds="[0,0][10,10]"'))).equal).toBe(false);
  });

  it('an output with no whole tree is no tree, never an equal one', () => {
    expect(treeText('ERROR: null root node')).toBeUndefined();
    expect(treeText(TREE.slice(0, -5))).toBeUndefined();
    expect(() => compareTrees(TREE, 'Killed')).toThrow('the second holds no whole tree');
  });

  it('the bounds in their order tell a moved screen, not a changed text', () => {
    expect(boundsOf(TREE)).toBe('[0,0][10,10]');
    expect(boundsOf(TREE.replace('Žltý', 'x'))).toBe(boundsOf(TREE));
  });
});

describe('what the build runs under', () => {
  it('the newest of an SDK’s folders by number, a preview left out', () => {
    expect(newest(['android-36', 'android-37.0', 'android-9', 'android-Baklava'])).toBe('android-37.0');
    expect(newest(['35.0.0', '36.0.0', '37.0.0-rc1'])).toBe('36.0.0');
    expect(newest([])).toBeUndefined();
  });

  it('JAVA_HOME when it is a JDK, else the first of 11 or newer', () => {
    const list = () => ['zulu-21.jdk', 'zulu-17.jdk', 'zulu-8.jdk'];
    const has = (path: string) => !path.startsWith('/jre');
    expect(jdkHome('/jdk', ['/jvms'], list, has)).toBe('/jdk');
    expect(jdkHome('/jre', ['/jvms'], list, has)).toBe('/jvms/zulu-17.jdk/Contents/Home');
    expect(jdkHome(undefined, ['/jvms'], () => ['zulu-8.jdk'], has)).toBeUndefined();
  });
});

describe('the calls of the cleanup', () => {
  it('lead a process group of their own, which a terminal’s Ctrl-C does not reach', async () => {
    expect((await detachedExec(5_000)('sh', ['-c', 'kill -0 -$$ && echo leads'])).stdout).toBe('leads\n');
  });

  it('a failed one rejects with what it said; one past its bound is ended', async () => {
    await expect(detachedExec(5_000)('sh', ['-c', 'echo why >&2; exit 3'])).rejects.toMatchObject({ code: 3, stderr: 'why\n' });
    await expect(detachedExec(50)('sleep', ['5'])).rejects.toThrow('past its bound');
  });
});
