import { spawn } from 'node:child_process';

/** The host's half of the protocol of adapters/android-reader/AveriReader.java. */

const MAIN = 'dev.averi.reader.AveriReader';

export interface Answer {
  id: string;
  ok: boolean;
  facts: Record<string, string>;
  body: string;
}

const HEAD = /^averi (\S+) (ok|error)((?: [a-z]+=\S*)*) bytes=(\d+)$/;

export class Frames {
  readonly noise: string[] = [];
  private rest = Buffer.alloc(0);

  push(chunk: Buffer): Answer[] {
    this.rest = Buffer.concat([this.rest, chunk]);
    const answers: Answer[] = [];
    for (;;) {
      const line = this.rest.indexOf(10);
      if (line < 0) return answers;
      const text = this.rest.toString('utf8', 0, line);
      const head = HEAD.exec(text);
      if (head === null) {
        if (text.trim() !== '') this.noise.push(text);
        this.rest = this.rest.subarray(line + 1);
        continue;
      }
      const end = line + 1 + Number(head[4]);
      if (this.rest.length < end + 1) return answers;
      const facts = Object.fromEntries(head[3].split(' ').filter((f) => f !== '').map((f) => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)]));
      answers.push({ id: head[1], ok: head[2] === 'ok', facts, body: this.rest.toString('utf8', line + 1, end) });
      this.rest = this.rest.subarray(end + 1);
    }
  }
}

export interface ReaderChild {
  readonly pid?: number;
  readonly stdin: { write(text: string): unknown; end(): unknown; on(event: 'error', heard: (e: Error) => void): unknown };
  readonly stdout: { on(event: 'data', heard: (chunk: Buffer) => void): unknown };
  readonly stderr: { on(event: 'data', heard: (chunk: Buffer) => void): unknown };
  on(event: 'close', heard: (code: number | null) => void): unknown;
  on(event: 'error', heard: (e: Error) => void): unknown;
  kill(signal: 'SIGKILL'): unknown;
}

/** Must match the words of adapters/android-reader/AveriReader.java. */
const SAID_KINDS = ['busy', 'not-quiet', 'null-root', 'connect-timeout', 'cache', 'bad-request', 'failed'] as const;
/** `gone` and `no-answer` are the host's own words: the process ended, or said nothing within the bound. */
export type FailureKind = (typeof SAID_KINDS)[number] | 'gone' | 'no-answer';
const saidKind = (said: string | undefined): FailureKind => SAID_KINDS.find((kind) => kind === said) ?? 'failed';


export class ReaderFailure extends Error {
  constructor(readonly kind: FailureKind, message: string) {
    super(`${kind}: ${message}`);
  }
}

export const readerCommand = (remote: string, idleMs: number): string => `export CLASSPATH=${remote}; exec app_process / ${MAIN} ${idleMs}`;
export const READER_PROCESS = 'AveriReader';

export const spawnReader = (serial: string, remote: string, idleMs: number): ReaderChild =>
  spawn('adb', ['-s', serial, 'shell', readerCommand(remote, idleMs)], { stdio: ['pipe', 'pipe', 'pipe'] });

/** Times in ms, measured on the device except `hostMs`; `connection` is the reader's count of its connections. */
export interface TreeRead {
  xml: string;
  connection: number;
  connect: number;
  quiet: number;
  walk: number;
  during: number;
  hostMs: number;
}

const ANSWER_MS = 10_000;
const END_MS = 2_000;
/** What `uiautomator dump` waits for: AOSP's `waitForIdle(1000, 10000)`. */
export const QUIET_MS = 1_000;
export const MAX_WAIT_MS = 10_000;
const READ_SLACK_MS = 5_000;

export class ReaderSession {
  devicePid = 0;
  private readonly frames = new Frames();
  private readonly waiting = new Map<string, { done: (a: Answer) => void; failed: (e: Error) => void; timer: NodeJS.Timeout }>();
  private readonly ended: Promise<void>;
  private gone: ReaderFailure | undefined;
  private said = '';
  private next = 0;

  constructor(readonly child: ReaderChild) {
    child.stdout.on('data', (chunk) => {
      for (const a of this.frames.push(chunk)) this.settle(a.id, (w) => w.done(a));
    });
    child.stderr.on('data', (chunk) => (this.said = (this.said + chunk.toString('utf8')).slice(-2000)));
    child.stdin.on('error', () => undefined);
    this.ended = new Promise((resolve) => {
      const over = (why: string) => {
        this.gone ??= new ReaderFailure('gone', `${why}${this.said.trim() === '' ? '' : `: ${this.said.trim()}`}${this.frames.noise.length === 0 ? '' : ` (it printed: ${this.frames.noise.slice(0, 3).join(' | ')})`}`);
        for (const id of [...this.waiting.keys()]) this.settle(id, (w) => w.failed(this.gone!));
        resolve();
      };
      child.on('close', (code) => over(`the reader ended (exit ${code})`));
      child.on('error', (e) => over(e.message));
    });
  }

  static async over<S extends ReaderSession>(this: new (child: ReaderChild) => S, child: ReaderChild, helloMs = ANSWER_MS): Promise<S> {
    const reader = new this(child);
    try {
      reader.devicePid = Number((await reader.answer('hello', helloMs)).facts.pid);
      return reader;
    } catch (e) {
      await reader.close();
      throw e;
    }
  }

  private settle(id: string, how: (w: { done: (a: Answer) => void; failed: (e: Error) => void }) => void): void {
    const w = this.waiting.get(id);
    if (w === undefined) return;
    clearTimeout(w.timer);
    this.waiting.delete(id);
    how(w);
  }

  private answer(id: string, boundMs: number): Promise<Answer> {
    if (this.gone !== undefined) return Promise.reject(this.gone);
    return new Promise((done, failed) => {
      const timer = setTimeout(() => this.settle(id, (w) => w.failed(new ReaderFailure('no-answer', `nothing for ${id} in ${boundMs} ms`))), boundMs);
      this.waiting.set(id, { done, failed, timer });
    });
  }

  async ask(op: string, args: readonly number[] = [], boundMs = ANSWER_MS): Promise<Answer> {
    const id = `r${++this.next}`;
    const heard = this.answer(id, boundMs);
    if (this.gone === undefined) this.child.stdin.write(`${[id, op, ...args].join(' ')}\n`);
    const a = await heard;
    if (!a.ok) throw new ReaderFailure(saidKind(a.facts.kind), a.body);
    return a;
  }

  /** `sinceMs`: how long ago the quiet may start counting at the earliest; -1 for no such limit. */
  async read(quietMs = QUIET_MS, sinceMs = -1, maxMs = MAX_WAIT_MS, boundMs = maxMs + READ_SLACK_MS): Promise<TreeRead> {
    const from = performance.now();
    const { facts, body } = await this.ask('read', [quietMs, Math.floor(sinceMs), maxMs], boundMs);
    const n = (key: string) => Number(facts[key]);
    return { xml: body, connection: n('connection'), connect: n('connect'), quiet: n('quiet'), walk: n('walk'), during: n('during'), hostMs: Math.round(performance.now() - from) };
  }

  get isGone(): boolean {
    return this.gone !== undefined;
  }

  async release(): Promise<void> {
    await this.ask('release');
  }

  async holds(): Promise<boolean> {
    return (await this.ask('ping')).facts.held === 'true';
  }

  async close(endMs = END_MS): Promise<'ended' | 'killed'> {
    if (this.gone !== undefined) return 'ended';
    this.child.stdin.end();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), endMs)));
    const how = await Promise.race([this.ended, late]);
    clearTimeout(timer);
    if (how !== 'late') return 'ended';
    this.child.kill('SIGKILL');
    return 'killed';
  }
}
