import type { execFile } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { sleep } from '../../src/util/sleep.js';
import { classify, Recorder, recordHelperCalls, recordingExecFile, recordingFetch, recordingSetTimeout } from '../../scripts/perf/instrument.js';
import type { ExecFn } from '../../src/adapters/exec.js';
import { runIdb } from '../../src/adapters/idb.js';
import { ANDROID_READER_CALL_END, ANDROID_READER_CALL_START, type AndroidReaderCall } from '../../src/adapters/android-reader.js';
import type { IdbHelper } from '../../src/adapters/idb-helper.js';

// instrument.ts: the baseline's wrappers over the process boundary (child_process.execFile, fetch) and averi's sleep
// (setTimeout called from src/util/sleep.ts). Each wrapper is checked over a fake of what it wraps and a hand-moved
// clock: it passes everything through unchanged, and records into the recorder only while a window is open.

/** A clock the test moves. */
function clock() {
  let t = 0;
  return { now: () => t, set: (ms: number) => void (t = ms) };
}

describe('classify — which device a command talks to, and the words it is grouped by', () => {
  it('drops adb\'s -s serial and keeps the first three words', () => {
    expect(classify('adb', ['-s', 'emulator-5554', 'shell', 'input', 'text', 'J'])).toEqual({ kind: 'adb', label: 'adb shell input text' });
    expect(classify('adb', ['-s', 'emulator-5554', 'exec-out', 'uiautomator', 'dump', '/dev/tty'])).toEqual({ kind: 'adb', label: 'adb exec-out uiautomator dump' });
  });
  it('splits a shell command given as one string into its words', () => {
    expect(classify('adb', ['-s', 'emulator-5554', 'shell', 'dumpsys input_method | grep -m1 -w mInputShown'])).toEqual({ kind: 'adb', label: 'adb shell dumpsys input_method' });
  });
  it('names simctl through xcrun, and drops a simulator udid and idb\'s --udid', () => {
    expect(classify('xcrun', ['simctl', 'io', 'D8DACDE6-6352-437C-AA22-86FB06275C3F', 'screenshot', '/tmp/x.png'])).toEqual({ kind: 'simctl', label: 'simctl io screenshot' });
    expect(classify('idb', ['ui', 'describe-all', '--json', '--udid', 'D8DACDE6-6352-437C-AA22-86FB06275C3F'])).toEqual({ kind: 'idb', label: 'idb ui describe-all' });
    // D26b: iOS's capture (ios.ts#screenshotVia) — stats.ts#SCREENSHOT_LABELS counts it under this label.
    expect(classify('idb', ['screenshot', '-', '--udid', 'D8DACDE6-6352-437C-AA22-86FB06275C3F'])).toEqual({ kind: 'idb', label: 'idb screenshot' });
  });
  it('calls anything else a host process, by its file name', () => {
    expect(classify('/var/folders/x/averi-ocr/recognizer-ab12', [])).toEqual({ kind: 'host', label: 'recognizer-ab12' });
    expect(classify('xcrun', ['swiftc', '--version'])).toEqual({ kind: 'host', label: 'xcrun swiftc' });
  });
});

type Callback = (err: Error | null, stdout: Buffer, stderr: Buffer) => void;

describe('recordingExecFile', () => {
  /** A fake execFile that answers when the test says, and remembers what it was asked. */
  function fakeExecFile() {
    const asked: unknown[][] = [];
    let answer: Callback | undefined;
    const child = { pid: 1 };
    const fn = ((...args: unknown[]) => {
      asked.push(args);
      answer = args.at(-1) as Callback;
      return child;
    }) as unknown as typeof execFile;
    return { fn, asked, child, answer: (err: Error | null) => answer!(err, Buffer.from('out'), Buffer.from('')) };
  }

  it('records a call inside a window with its start, end and outcome, and passes the arguments and the answer through', () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const fake = fakeExecFile();
    const wrapped = recordingExecFile(fake.fn, rec);
    const got: unknown[] = [];
    rec.begin();
    c.set(10);
    const child = (wrapped as unknown as (...a: unknown[]) => unknown)('adb', ['-s', 'e', 'shell', 'input', 'tap', '1', '2'], { timeout: 5 }, (...a: unknown[]) => got.push(a));
    c.set(70);
    fake.answer(null);
    expect(child).toBe(fake.child);
    expect(fake.asked[0].slice(0, 3)).toEqual(['adb', ['-s', 'e', 'shell', 'input', 'tap', '1', '2'], { timeout: 5 }]);
    expect(got).toEqual([[null, Buffer.from('out'), Buffer.from('')]]);
    expect(rec.end().calls).toEqual([{ kind: 'adb', label: 'adb shell input tap', startMs: 10, endMs: 70, ok: true }]);
  });

  it('records a failed call as not ok, and nothing outside a window', () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const fake = fakeExecFile();
    const wrapped = recordingExecFile(fake.fn, rec) as unknown as (...a: unknown[]) => unknown;
    wrapped('adb', ['devices'], () => undefined);
    fake.answer(null);
    rec.begin();
    wrapped('idb', ['ui', 'tap', '1', '2'], () => undefined);
    fake.answer(new Error('boom'));
    expect(rec.end().calls).toEqual([{ kind: 'idb', label: 'idb ui tap', startMs: 0, endMs: 0, ok: false }]);
  });
});

describe('Recorder — a window is a copy, closed at its end', () => {
  it('ends a call still open at the window\'s end there, marked pending, and a late answer does not change what was returned', () => {
    const c = clock();
    const rec = new Recorder(c.now);
    rec.begin();
    c.set(10);
    const done = rec.call('adb', 'adb exec-out uiautomator dump');
    c.set(50);
    const window = rec.end();
    c.set(90);
    done(true);
    expect(window.calls).toEqual([{ kind: 'adb', label: 'adb exec-out uiautomator dump', startMs: 10, endMs: 50, ok: false, pending: true }]);
    rec.begin();
    expect(rec.end().calls).toEqual([]);
  });

  it('keeps a late-firing sleep out of the window it was returned in', () => {
    const c = clock();
    const rec = new Recorder(c.now);
    rec.begin();
    const fired = rec.sleep(500, 'src/ui-tree/read-tree.ts:306');
    c.set(100);
    const window = rec.end();
    c.set(500);
    fired();
    expect(window.sleeps).toEqual([{ ms: 500, caller: 'src/ui-tree/read-tree.ts:306', startMs: 0, endMs: 100 }]);
  });
});

describe('Recorder.timed — one tool call: its value, its window and the wall clock around both', () => {
  it('never gives a window longer than the wall clock, though a call was still open when it closed', async () => {
    // A clock that moves on every read, so the order the two are read in shows.
    let t = 0;
    const rec = new Recorder(() => t++);
    const { value, window, wallMs } = await rec.timed(async () => {
      rec.call('adb', 'adb exec-out uiautomator dump');
      return 'done';
    });
    expect(value).toBe('done');
    const [{ startMs, endMs, pending }] = window.calls;
    expect(pending).toBe(true);
    expect(endMs - startMs).toBeLessThan(wallMs);
  });
});

describe('recordingFetch', () => {
  it('records a WebDriverAgent request by method and path, the session id and query dropped', async () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const wrapped = recordingFetch(async () => (c.set(40), new Response('{}')), rec);
    rec.begin();
    c.set(5);
    const r = await wrapped('http://127.0.0.1:8120/session/AB-12/source?format=json', { method: 'GET' });
    expect(await r.text()).toBe('{}');
    expect(rec.end().calls).toEqual([{ kind: 'wda', label: 'wda GET /session/:id/source', startMs: 5, endMs: 40, ok: true }]);
  });

  /** A response whose body arrives when `at` says it does, or fails there. */
  const delayed = (c: ReturnType<typeof clock>, at: number, body: string | Error) =>
    new Response(
      new ReadableStream({
        pull(controller) {
          c.set(at);
          if (body instanceof Error) return controller.error(body);
          controller.enqueue(new TextEncoder().encode(body));
          controller.close();
        },
      }, { highWaterMark: 0 }),
    );

  it('ends the call when the body has been read, not at the headers', async () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const wrapped = recordingFetch(async () => (c.set(40), delayed(c, 900, '{"value":1}')), rec);
    rec.begin();
    const r = await wrapped('http://127.0.0.1:8120/source');
    expect(await r.json()).toEqual({ value: 1 });
    expect(rec.end().calls).toMatchObject([{ startMs: 0, endMs: 900, ok: true }]);
  });

  it('records a body that failed on the way as not ok, ending where it failed, and rethrows', async () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const wrapped = recordingFetch(async () => (c.set(40), delayed(c, 700, new Error('terminated'))), rec);
    rec.begin();
    const r = await wrapped('http://127.0.0.1:8120/source');
    await expect(r.json()).rejects.toThrow('terminated');
    expect(rec.end().calls).toMatchObject([{ startMs: 0, endMs: 700, ok: false }]);
  });

  it('ends a call whose body nobody reads at its headers', async () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const wrapped = recordingFetch(async () => (c.set(40), delayed(c, 900, '{}')), rec);
    rec.begin();
    await wrapped('http://127.0.0.1:8120/status');
    c.set(500);
    expect(rec.end().calls).toEqual([{ kind: 'wda', label: 'wda GET /status', startMs: 0, endMs: 40, ok: true }]);
  });

  it('marks a call whose body was still being read when the window closed as pending', async () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const wrapped = recordingFetch(async () => (c.set(40), new Response(new ReadableStream())), rec);
    rec.begin();
    void (await wrapped('http://127.0.0.1:8120/source')).json();
    c.set(500);
    expect(rec.end().calls).toMatchObject([{ startMs: 0, endMs: 500, ok: false, pending: true }]);
  });

  it('records a rejected request as not ok and rethrows', async () => {
    const rec = new Recorder(clock().now);
    const wrapped = recordingFetch(async () => Promise.reject(new Error('ECONNREFUSED')), rec);
    rec.begin();
    await expect(wrapped('http://127.0.0.1:8120/status')).rejects.toThrow('ECONNREFUSED');
    expect(rec.end().calls).toEqual([{ kind: 'wda', label: 'wda GET /status', startMs: 0, endMs: 0, ok: false }]);
  });
});

describe('recordingSetTimeout — averi\'s sleeps, told by the frame that set the timer', () => {
  const SLEEP_STACK = [
    'Error',
    '    at globalThis.setTimeout (/r/scripts/perf/instrument.ts:1:1)',
    '    at <anonymous> (/r/src/util/sleep.ts:3:28)',
    '    at new Promise (<anonymous>)',
    '    at sleep (/r/src/util/sleep.ts:3:3)',
    '    at pollTree (/r/src/ui-tree/read-tree.ts:306:11)',
  ].join('\n');
  const OTHER_STACK = ['Error', '    at globalThis.setTimeout (/r/scripts/perf/instrument.ts:1:1)', '    at Timeout (/r/node_modules/@modelcontextprotocol/sdk/x.js:1:1)'].join('\n');

  it('records a sleep with its length and its caller, ending when it fires, and still fires it', () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const fired: string[] = [];
    let pending: (() => void) | undefined;
    const fakeSetTimeout = ((fn: () => void) => ((pending = fn), 7)) as unknown as typeof setTimeout;
    const wrapped = recordingSetTimeout(fakeSetTimeout, rec, () => SLEEP_STACK);
    rec.begin();
    c.set(100);
    expect(wrapped(() => fired.push('slept'), 500)).toBe(7);
    c.set(603);
    pending!();
    expect(fired).toEqual(['slept']);
    expect(rec.end().sleeps).toEqual([{ ms: 500, caller: 'src/ui-tree/read-tree.ts:306', startMs: 100, endMs: 603 }]);
  });

  it('leaves every other timer unrecorded, and a sleep still pending at the end of the window ends there', () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const stacks = [OTHER_STACK, SLEEP_STACK];
    const wrapped = recordingSetTimeout((() => 1) as unknown as typeof setTimeout, rec, () => stacks.shift()!);
    rec.begin();
    wrapped(() => undefined, 30_000);
    c.set(20);
    wrapped(() => undefined, 250);
    c.set(90);
    expect(rec.end().sleeps).toEqual([{ ms: 250, caller: 'src/ui-tree/read-tree.ts:306', startMs: 20, endMs: 90 }]);
  });

  it('attributes a real sleep() to its caller off a real V8 stack — the frame right after src/util/sleep.ts', async () => {
    vi.useFakeTimers();
    const saved = globalThis.setTimeout;
    try {
      const rec = new Recorder(() => Date.now());
      globalThis.setTimeout = recordingSetTimeout(saved, rec);
      rec.begin();
      const slept = sleep(250);
      await vi.advanceTimersByTimeAsync(250);
      await slept;
      const { sleeps } = rec.end();
      expect(sleeps).toHaveLength(1);
      expect(sleeps[0]).toMatchObject({ ms: 250 });
      expect(sleeps[0].endMs - sleeps[0].startMs).toBe(250);
      // This file has no /src/ in its path, so the caller is named by its whole path.
      expect(sleeps[0].caller).toMatch(/[/\\]tests[/\\]perf[/\\]instrument\.test\.ts:\d+$/);
    } finally {
      globalThis.setTimeout = saved;
      vi.useRealTimers();
    }
  });
});

describe('recordHelperCalls — a call the idb helper serves is no process, and is still counted', () => {
  it('records a helper-served describe-all as `idb ui describe-all` via the helper, and nothing after unsubscribing', async () => {
    const saved = process.env.DEVELOPER_DIR;
    process.env.DEVELOPER_DIR = '/fake/Developer'; // the Xcode probe answers without exec
    const c = clock();
    const rec = new Recorder(c.now);
    const stop = recordHelperCalls(rec);
    try {
      // A helper that takes the call and answers at 30: runIdb publishes around it.
      const answer = { kind: 'answer' as const, code: 0, stdout: Buffer.from('[]'), stderr: '' };
      const helper = { run: () => new Promise((r) => setTimeout(() => (c.set(30), r(answer)), 0)) } as unknown as IdbHelper;
      const exec: ExecFn = async () => ({ stdout: Buffer.from('cli'), stderr: '' });
      rec.begin();
      c.set(10);
      await runIdb(exec, 'D8DACDE6-6352-437C-AA22-86FB06275C3F', ['ui', 'describe-all', '--json'], { helper });
      expect(rec.end().calls).toEqual([{ kind: 'idb', label: 'idb ui describe-all', startMs: 10, endMs: 30, ok: true, via: 'helper' }]);
      stop();
      rec.begin();
      await runIdb(exec, 'D8DACDE6-6352-437C-AA22-86FB06275C3F', ['ui', 'describe-all', '--json'], { helper });
      expect(rec.end().calls).toEqual([]);
    } finally {
      stop();
      if (saved === undefined) delete process.env.DEVELOPER_DIR;
      else process.env.DEVELOPER_DIR = saved;
    }
  });

  it('records a tree the Android reader served (ADR 0050), and one it did not as not ok', () => {
    const c = clock();
    const rec = new Recorder(c.now);
    const stop = recordHelperCalls(rec);
    try {
      rec.begin();
      for (const ok of [true, false]) {
        const call: AndroidReaderCall = {};
        ANDROID_READER_CALL_START.publish(call);
        c.set(7);
        call.ok = ok;
        ANDROID_READER_CALL_END.publish(call);
      }
      const read = { kind: 'adb', label: 'adb reader tree', endMs: 7, via: 'helper' };
      expect(rec.end().calls).toEqual([{ ...read, startMs: 0, ok: true }, { ...read, startMs: 7, ok: false }]);
    } finally {
      stop();
    }
  });

  it('labels each HID call the helper serves (D7b) as its CLI call would be, and a death under one as not ok', async () => {
    const saved = process.env.DEVELOPER_DIR;
    process.env.DEVELOPER_DIR = '/fake/Developer';
    const rec = new Recorder(clock().now);
    const stop = recordHelperCalls(rec);
    try {
      const answer = { kind: 'answer' as const, code: 0, stdout: Buffer.alloc(0), stderr: '' };
      const helper = { run: () => Promise.resolve(answer) } as unknown as IdbHelper;
      const exec: ExecFn = async () => ({ stdout: Buffer.from('cli'), stderr: '' });
      const udid = 'D8DACDE6-6352-437C-AA22-86FB06275C3F';
      rec.begin();
      for (const args of [['ui', 'tap', '1', '2'], ['ui', 'tap', '1', '2', '--duration', '0.8'], ['ui', 'swipe', '1', '2', '3', '4', '--duration', '0.3'],
        ['ui', 'text', '--', 'Jan Novak'], ['ui', 'key', '40'], ['ui', 'key-sequence', '42', '42'], ['ui', 'button', 'HOME']]) {
        await runIdb(exec, udid, args, { helper });
      }
      const died = { run: () => Promise.resolve({ kind: 'died' }) } as unknown as IdbHelper;
      await runIdb(exec, udid, ['ui', 'tap', '1', '2'], { helper: died }).catch(() => undefined);
      expect(rec.end().calls.map((c) => [c.label, c.via, c.ok])).toEqual([
        ['idb ui tap', 'helper', true],
        ['idb ui tap', 'helper', true],
        ['idb ui swipe', 'helper', true],
        ['idb ui text', 'helper', true],
        ['idb ui key', 'helper', true],
        ['idb ui key-sequence', 'helper', true],
        ['idb ui button', 'helper', true],
        ['idb ui tap', 'helper', false],
      ]);
    } finally {
      stop();
      if (saved === undefined) delete process.env.DEVELOPER_DIR;
      else process.env.DEVELOPER_DIR = saved;
    }
  });
});
