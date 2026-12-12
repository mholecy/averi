import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import type { FetchFn, SpawnFn, WdaChild } from '../../src/adapters/wda.js';
import type { ExecFn, ExecResult } from '../../src/adapters/exec.js';

/**
 * The fakes that drive WdaServer without xcodebuild, a simulator or a socket:
 * an exec that records, a fetch scripted per URL, a spawn whose child never
 * has a pid (so nothing real is ever signalled), and a DerivedData directory
 * with or without an .xctestrun, removed when the test that asked for it
 * finishes. Shared by the server's tests and the adapter's at the
 * tree-source seam that owns one, so the seam's tests exercise the REAL
 * WdaServer through the same fakes.
 */
export const WDA_STATUS = {
  value: { build: { productBundleIdentifier: 'com.facebook.WebDriverAgentRunner' } },
  sessionId: null,
};

export const IMPOSTER_STATUS = {
  value: { build: { productBundleIdentifier: 'com.example.something-else' } },
};

export function fakeExec(onCall?: (full: string) => Promise<void> | void) {
  const calls: string[] = [];
  const fn: ExecFn = async (cmd, args): Promise<ExecResult> => {
    const full = [cmd, ...args].join(' ');
    calls.push(full);
    await onCall?.(full);
    return { stdout: Buffer.alloc(0), stderr: '' };
  };
  return { fn, calls };
}

/** One request a fake fetch was sent: its URL, its method (GET when the init named none) and its body, parsed. */
export interface FakeRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: unknown;
}

/** Whether `url` is `POST /session`, the one a start opens (wda.ts#WdaServer.openSession) — for a handler to answer it. */
export const opensSession = (url: string, req: FakeRequest): boolean => req.method === 'POST' && new URL(url).pathname === '/session';

/** WDA's answer to `POST /session`, the id left to fakeFetch to make: `fake-session-1` for the first, and so on. */
export const SESSION_OPENED = { status: 200, body: { value: { capabilities: {} }, sessionId: null } } as const;

/** The id of a session the fake made: the first `fake-session-1`, then -2, and so on. */
export const fakeSessionId = (n: number): string => `fake-session-${n}`;

/**
 * handler returns 'refused' (nothing listening), 'reset' (the connection went after it was made: undici's
 * `fetch failed` with an ECONNRESET cause), 'timeout' (the request's budget ran out: a TimeoutError, as
 * AbortSignal.timeout's) or an HTTP response; it is handed the request (method and parsed body) too.
 *
 * It answers as WebDriverAgent does with a session (FBResponsePayload.m: every answer carries the active session's
 * id): a 2xx answer to `POST /session` whose body says `sessionId: null` (SESSION_OPENED) is given a new fakeSessionId,
 * and the id it then names (at its top, else under its value) is the active session; from then on an answer whose body
 * says `sessionId: null` (WDA_STATUS, the recorded `/source` envelopes) is given that id. A body that names a
 * `sessionId`, or has none (IMPOSTER_STATUS), is answered as the handler gave it. `sessions` lists the ids made.
 */
export function fakeFetch(handler: (url: string, req: FakeRequest) => 'refused' | 'reset' | 'timeout' | { status: number; body?: unknown }) {
  const urls: string[] = [];
  const requests: FakeRequest[] = [];
  const sessions: string[] = [];
  let active: string | undefined;
  const stamped = (body: unknown, id: string | undefined): unknown =>
    id !== undefined && typeof body === 'object' && body !== null && (body as { sessionId?: unknown }).sessionId === null ? { ...body, sessionId: id } : body;
  const fn: FetchFn = async (url, init) => {
    urls.push(url);
    const req: FakeRequest = {
      url,
      method: init?.method ?? 'GET',
      ...(init?.headers !== undefined && { headers: init.headers }),
      ...(init?.body !== undefined && { body: JSON.parse(init.body) as unknown }),
    };
    requests.push(req);
    const r = handler(url, req);
    if (r === 'refused') throw new Error('ECONNREFUSED');
    if (r === 'reset') throw new TypeError('fetch failed', { cause: Object.assign(new Error('other side closed'), { code: 'ECONNRESET' }) });
    if (r === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const ok = r.status >= 200 && r.status < 300;
    let body = r.body;
    if (ok && opensSession(url, req)) {
      body = stamped(body, fakeSessionId(sessions.length + 1));
      const made = body as { sessionId?: unknown; value?: { sessionId?: unknown } } | undefined;
      const id = made?.sessionId ?? made?.value?.sessionId;
      if (typeof id === 'string' && id !== '') {
        active = id;
        sessions.push(id);
      }
    } else {
      body = stamped(body, active);
    }
    return { ok, status: r.status, json: async () => body };
  };
  return { fn, urls, requests, sessions };
}

interface FakeChildListeners {
  exit: Array<() => void>;
  error: Array<(err: Error) => void>;
}

export function fakeSpawn(opts: { spawnError?: Error } = {}) {
  const spawns: { cmd: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const kills: string[] = [];
  const children: FakeChildListeners[] = [];
  const fn: SpawnFn = (cmd, args, o) => {
    const listeners: FakeChildListeners = { exit: [], error: [] };
    children.push(listeners);
    spawns.push({ cmd, args, env: o.env });
    if (opts.spawnError) {
      // node delivers ENOENT as an async 'error' EVENT, never a spawn throw.
      setTimeout(() => listeners.error.forEach((l) => l(opts.spawnError!)), 0);
    }
    const child: WdaChild = {
      // pid stays undefined so the runner's kill (wda-runner.ts#WdaRunner) never signals a real process group.
      pid: undefined,
      kill: (signal) => {
        kills.push(signal ?? 'SIGTERM');
        return true;
      },
      once: ((event: 'exit' | 'error', listener: (...args: never[]) => void) => {
        // Only the two events a ChildProcess emits for the runner: a listener under any other name would never hear
        // node's async ENOENT 'error', which, unheard, throws out of the process.
        if (event === 'exit') listeners.exit.push(listener as () => void);
        else if (event === 'error') listeners.error.push(listener as (err: Error) => void);
        else throw new Error(`fakeSpawn: a listener for '${String(event)}', which this child never emits`);
        return undefined;
      }) as WdaChild['once'],
      unref: () => undefined,
    };
    return child;
  };
  return { fn, spawns, kills, children };
}

/** A DerivedData directory in the temporary folder, removed when the calling test finishes: call it inside a test. */
export async function tempDerivedData(withXctestrun = false): Promise<{ dd: string; products: string; xctestrun: string }> {
  const dd = await mkdtemp(join(tmpdir(), 'averi-wda-test-'));
  onTestFinished(() => rm(dd, { recursive: true, force: true }));
  const products = join(dd, 'Build', 'Products');
  const xctestrun = join(products, 'WebDriverAgentRunner_iphonesimulator26.5-arm64.xctestrun');
  if (withXctestrun) {
    await mkdir(products, { recursive: true });
    await writeFile(xctestrun, '');
  }
  return { dd, products, xctestrun };
}
