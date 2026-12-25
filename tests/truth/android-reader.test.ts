import { describe, expect, it, vi } from 'vitest';
import { FakeReaderChild } from '../helpers/reader-child.js';
import { MeasuredReader, boundsOf, compareTrees, detachedExec, ReaderRun, treeText } from '../../scripts/truth/android-reader.js';

const node = (attributes: string, inside = '') => `<node class="android.widget.TextView" ${attributes}>${inside}</node>`;
const dump = (inside: string) => `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${inside}</hierarchy>`;
const TREE = dump(node('text="Žltý" bounds="[0,0][10,10]"'));

describe('the runner’s own actions', () => {
  it('are what its reads count their quiet from', async () => {
    const child = new FakeReaderChild({ read: `ok connect=0 connection=1 quiet=0 walk=1 during=0 events=0 bytes=${Buffer.byteLength(TREE)}\n${TREE}\n` });
    const reader = await MeasuredReader.over(child);
    await reader.read(0);
    reader.acted();
    await reader.read();
    expect(child.asked).toEqual([expect.stringMatching(/^r1 read 0 -1 10000$/), expect.stringMatching(/^r2 read 1000 \d+ 10000$/)]);
  });
});

describe('ReaderRun', () => {
  const runOf = (ps: string, children: (() => FakeReaderChild)[]) => {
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
    let b = new FakeReaderChild({});
    const { calls, run } = runOf('  PID ARGS\n    1 init\n', [() => new FakeReaderChild({}), () => (b = new FakeReaderChild({}, { pid: 42 }))]);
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
    const run = new ReaderRun(async () => Promise.reject(new Error('device offline\nmore')), () => new FakeReaderChild({}), '/device/reader.jar');
    expect(await run.cleanUp()).toEqual(['the readers on the device not looked for: device offline', 'the pushed file not removed: device offline']);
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

describe('the calls of the cleanup', () => {
  it('lead a process group of their own, which a terminal’s Ctrl-C does not reach', async () => {
    expect((await detachedExec(5_000)('sh', ['-c', 'kill -0 -$$ && echo leads'])).stdout).toBe('leads\n');
  });

  it('a failed one rejects with what it said; one past its bound is ended', async () => {
    await expect(detachedExec(5_000)('sh', ['-c', 'echo why >&2; exit 3'])).rejects.toMatchObject({ code: 3, stderr: 'why\n' });
    await expect(detachedExec(50)('sleep', ['5'])).rejects.toThrow('past its bound');
  });
});
