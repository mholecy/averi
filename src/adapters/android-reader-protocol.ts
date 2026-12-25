import { spawn } from 'node:child_process';

/**
 * The host's half of the reader's protocol (adapters/android-reader/AveriReader.java states it): one reader's process,
 * asked through the `adb shell` child it runs in. When one is started, trusted, given up and replaced is
 * android-reader.ts#AndroidReader's; scripts/truth/measure-reader.ts measures through the same session.
 */

const MAIN = 'dev.averi.reader.AveriReader';

export interface Answer {
  id: string;
  ok: boolean;
  facts: Record<string, string>;
  body: string;
}

const HEAD = /^averi (\S+) (ok|error)((?: [a-z]+=\S*)*) bytes=(\d+)$/;

/** The answers in a reader's stdout, however its chunks fall; a line that is no answer's head is kept in `noise`. */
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

/** What the reader needs of the `adb shell` child it talks through; a ChildProcess is one. */
export interface ReaderChild {
  readonly pid?: number;
  readonly stdin: { write(text: string): unknown; end(): unknown; on(event: 'error', heard: (e: Error) => void): unknown };
  readonly stdout: { on(event: 'data', heard: (chunk: Buffer) => void): unknown };
  readonly stderr: { on(event: 'data', heard: (chunk: Buffer) => void): unknown };
  on(event: 'close', heard: (code: number | null) => void): unknown;
  on(event: 'error', heard: (e: Error) => void): unknown;
  kill(signal: 'SIGKILL'): unknown;
}

/** The words adapters/android-reader/AveriReader.java gives for a failure of its own. */
const SAID_KINDS = ['busy', 'not-quiet', 'null-root', 'connect-timeout', 'cache', 'bad-request', 'failed'] as const;
/** The reader's own word, or the host's: `gone` (its process ended), `no-answer` (nothing within the bound). */
export type FailureKind = (typeof SAID_KINDS)[number] | 'gone' | 'no-answer';
const saidKind = (said: string | undefined): FailureKind => SAID_KINDS.find((kind) => kind === said) ?? 'failed';


export class ReaderFailure extends Error {
  constructor(readonly kind: FailureKind, message: string) {
    super(`${kind}: ${message}`);
  }
}

/** The device command that runs the reader pushed to `remote`. */
export const readerCommand = (remote: string, idleMs: number): string => `export CLASSPATH=${remote}; exec app_process / ${MAIN} ${idleMs}`;
/** A process of the reader as the device's ps and /proc name it. */
export const READER_PROCESS = 'AveriReader';

export const spawnReader = (serial: string, remote: string, idleMs: number): ReaderChild =>
  spawn('adb', ['-s', serial, 'shell', readerCommand(remote, idleMs)], { stdio: ['pipe', 'pipe', 'pipe'] });

/** One read: the XML, the `connection` it came by (the reader's count of them), the device's own times (`quiet` the wait, `walk` the walk, events `during` it) and the host's whole time. */
export interface TreeRead {
  xml: string;
  connection: number;
  connect: number;
  quiet: number;
  walk: number;
  during: number;
  hostMs: number;
}

/** How long a request without a wait of its own is given, and how long the child is given to end by itself. */
const ANSWER_MS = 10_000;
const END_MS = 2_000;
/** A read's quiet and the longest it waits for it: `uiautomator dump`'s own `waitForIdle(1000, 10000)`. */
export const QUIET_MS = 1_000;
export const MAX_WAIT_MS = 10_000;
/** What a read may take beyond its wait: the reader's 2 s without a window, then the walk and the way back. */
const READ_SLACK_MS = 5_000;

/** One reader's process, from its hello to its end. */
export class ReaderSession {
  /** The reader's process on the device. */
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
    // A write to a child that has gone: its close says it.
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

  /** The child taken over and its hello heard; one that says none in time is killed. */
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

  /**
   * The tree once the screen has been quiet for `quietMs` (0 answers at once), counted from `sinceMs` ago at the
   * earliest: the end of the host's last action, none by default. Gives up its wait after `maxMs`, and the reader after
   * `boundMs`.
   */
  async read(quietMs = QUIET_MS, sinceMs = -1, maxMs = MAX_WAIT_MS, boundMs = maxMs + READ_SLACK_MS): Promise<TreeRead> {
    const from = performance.now();
    const { facts, body } = await this.ask('read', [quietMs, Math.floor(sinceMs), maxMs], boundMs);
    const n = (key: string) => Number(facts[key]);
    return { xml: body, connection: n('connection'), connect: n('connect'), quiet: n('quiet'), walk: n('walk'), during: n('during'), hostMs: Math.round(performance.now() - from) };
  }

  /** Whether its process has ended. */
  get isGone(): boolean {
    return this.gone !== undefined;
  }

  async release(): Promise<void> {
    await this.ask('release');
  }

  /** Whether it holds UiAutomation now. */
  async holds(): Promise<boolean> {
    return (await this.ask('ping')).facts.held === 'true';
  }

  /** Its stdin ended, which ends it; killed when that does not. */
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
