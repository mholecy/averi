import type { execFile as ExecFileFn } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import { ANDROID_READER_CALL_END, ANDROID_READER_CALL_START, type AndroidReaderCall } from '../../src/adapters/android-reader.js';
import { IDB_HELPER_CALL_END, IDB_HELPER_CALL_START, type IdbHelperCall } from '../../src/adapters/idb.js';
import { SLEEP_OWNER } from '../differential/clock.js';
import type { DeviceCall, Sleep, Window } from './stats.js';

type OpenCall = Omit<DeviceCall, 'endMs' | 'ok'> & { endMs?: number; ok?: boolean };
type OpenSleep = Omit<Sleep, 'endMs'> & { endMs?: number };

export class Recorder {
  private open = false;
  private calls: OpenCall[] = [];
  private sleeps: OpenSleep[] = [];

  constructor(private readonly now: () => number = () => performance.now()) {}

  begin(): void {
    this.open = true;
    this.calls = [];
    this.sleeps = [];
  }

  /** Copies: what finishes later must not change the window returned. */
  end(): Window {
    this.open = false;
    const at = this.now();
    return {
      calls: this.calls.map(({ endMs, ok, ...c }) => (endMs === undefined ? { ...c, endMs: at, ok: false, pending: true as const } : { ...c, endMs, ok: ok! })),
      sleeps: this.sleeps.map((s) => ({ ...s, endMs: s.endMs ?? at })),
    };
  }

  /** The wall clock is read outside the window, so a call cut off at the window's end never outlasts it. */
  async timed<T>(run: () => Promise<T>): Promise<{ value: T; window: Window; wallMs: number }> {
    const from = this.now();
    this.begin();
    const value = await run();
    const window = this.end();
    return { value, window, wallMs: this.now() - from };
  }

  /** Ended with no outcome, a call is open again: a response whose body is now being read. */
  call(kind: string, label: string, via?: 'helper'): (ok?: boolean) => void {
    if (!this.open) return () => undefined;
    const entry: OpenCall = { kind, label, startMs: this.now(), ...(via ? { via } : {}) };
    this.calls.push(entry);
    return (ok) => {
      entry.endMs = ok === undefined ? undefined : this.now();
      entry.ok = ok;
    };
  }

  sleep(ms: number, caller: string): () => void {
    if (!this.open) return () => undefined;
    const entry: OpenSleep = { ms, caller, startMs: this.now() };
    this.sleeps.push(entry);
    return () => void (entry.endMs ??= this.now());
  }
}

const UDID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

export function classify(cmd: string, args: readonly string[]): { kind: string; label: string } {
  const words = (from: readonly string[]) => {
    const out: string[] = [];
    for (let i = 0; i < from.length; i++) {
      if (from[i] === '-s' || from[i] === '--udid') {
        i++;
        continue;
      }
      for (const w of from[i].split(/\s+/)) if (w !== '' && !w.startsWith('-') && !UDID.test(w)) out.push(w);
    }
    return out;
  };
  const name = basename(cmd);
  if (name === 'adb') return { kind: 'adb', label: ['adb', ...words(args).slice(0, 3)].join(' ') };
  if (name === 'idb') return { kind: 'idb', label: ['idb', ...words(args).slice(0, 2)].join(' ') };
  if (name === 'xcrun' && args[0] === 'simctl') return { kind: 'simctl', label: ['simctl', ...words(args.slice(1)).slice(0, 2)].join(' ') };
  if (name === 'xcrun') return { kind: 'host', label: `xcrun ${args[0] ?? ''}`.trim() };
  return { kind: 'host', label: name };
}

export function recordingExecFile(original: typeof ExecFileFn, rec: Recorder): typeof ExecFileFn {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const cmd = String(args[0]);
    const argv = Array.isArray(args[1]) ? (args[1] as unknown[]).map(String) : [];
    const { kind, label } = classify(cmd, argv);
    const done = rec.call(kind, label);
    let at = args.length - 1;
    while (at >= 0 && typeof args[at] !== 'function') at--;
    if (at >= 0) {
      const callback = args[at] as (err: unknown, ...rest: unknown[]) => void;
      args[at] = (err: unknown, ...rest: unknown[]) => {
        done(err === null || err === undefined);
        callback(err, ...rest);
      };
    }
    return (original as unknown as (...a: unknown[]) => unknown).apply(this, args);
  };
  // promisify(execFile) resolves { stdout, stderr } through this symbol; a promisified wrapper would lose it.
  const custom = (original as unknown as Record<symbol, unknown>)[promisify.custom];
  if (custom !== undefined) Object.defineProperty(wrapped, promisify.custom, { value: custom });
  return wrapped as unknown as typeof ExecFileFn;
}

export const READER_LABEL = 'adb reader tree';

/** The end is published with the start's own object, so that object keys the record. */
export function recordHelperCalls(rec: Recorder): () => void {
  const open = new WeakMap<object, ReturnType<Recorder['call']>>();
  const onStart = (m: unknown) => {
    const { kind, label } = classify('idb', (m as IdbHelperCall).argv);
    open.set(m as object, rec.call(kind, label, 'helper'));
  };
  const onRead = (m: unknown) => void open.set(m as object, rec.call('adb', READER_LABEL, 'helper'));
  const onEnd = (m: unknown) => open.get(m as object)?.((m as IdbHelperCall | AndroidReaderCall).ok === true);
  IDB_HELPER_CALL_START.subscribe(onStart);
  IDB_HELPER_CALL_END.subscribe(onEnd);
  ANDROID_READER_CALL_START.subscribe(onRead);
  ANDROID_READER_CALL_END.subscribe(onEnd);
  return () => {
    IDB_HELPER_CALL_START.unsubscribe(onStart);
    IDB_HELPER_CALL_END.unsubscribe(onEnd);
    ANDROID_READER_CALL_START.unsubscribe(onRead);
    ANDROID_READER_CALL_END.unsubscribe(onEnd);
  };
}

function fetchLabel(input: unknown, init?: { method?: string }): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  const path = new URL(url).pathname.replace(/\/(session|element)\/[^/]+/g, '/$1/:id');
  return `wda ${method.toUpperCase()} ${path}`;
}

/**
 * The headers answer long before a tree's body does, so the call ends when the body has been read. averi reads bodies
 * with `json()` only.
 */
export function recordingFetch(original: typeof fetch, rec: Recorder): typeof fetch {
  return async (input, init) => {
    const done = rec.call('wda', fetchLabel(input, init));
    try {
      const r = await original(input, init);
      done(true);
      const read = r.json.bind(r) as () => Promise<unknown>;
      const json = async () => {
        done();
        try {
          const body = await read();
          done(true);
          return body;
        } catch (e) {
          done(false);
          throw e;
        }
      };
      return Object.assign(r, { json });
    } catch (e) {
      done(false);
      throw e;
    }
  };
}

const FRAME = /\(?((?:[A-Za-z]:)?[^\s()]+):(\d+):\d+\)?$/;

function sleepCaller(stack: string): string | undefined {
  const lines = stack.split('\n');
  let last = lines.length - 1;
  while (last >= 0 && !SLEEP_OWNER.test(lines[last])) last--;
  if (last < 0) return undefined;
  for (const line of lines.slice(last + 1)) {
    const m = FRAME.exec(line.trim());
    if (m === null) continue;
    const at = m[1].lastIndexOf('/src/');
    return `${at >= 0 ? m[1].slice(at + 1) : m[1]}:${m[2]}`;
  }
  return 'unknown';
}

export function recordingSetTimeout(original: typeof setTimeout, rec: Recorder, stackOf: () => string = () => new Error().stack ?? ''): typeof setTimeout {
  return function (this: unknown, fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) {
    const caller = sleepCaller(stackOf());
    if (caller === undefined) return original(fn, ms, ...args);
    const fired = rec.sleep(ms ?? 0, caller);
    return original((...a: unknown[]) => {
      fired();
      fn(...a);
    }, ms, ...args);
  } as unknown as typeof setTimeout;
}

/**
 * Call it after the harness's own imports: scripts/truth/lab-device.ts binds `promisify(execFile)` at load, and so its
 * calls stay out of the record.
 */
export function installRecorder(rec: Recorder): void {
  const cp = createRequire(import.meta.url)('node:child_process') as { execFile: typeof ExecFileFn };
  cp.execFile = recordingExecFile(cp.execFile, rec);
  syncBuiltinESMExports();
  globalThis.fetch = recordingFetch(globalThis.fetch, rec);
  globalThis.setTimeout = recordingSetTimeout(globalThis.setTimeout, rec);
  recordHelperCalls(rec);
}
