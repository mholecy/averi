import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUiautomatorXml } from '../../src/adapters/android-tree-dialect.js';
import { drawnOverStrip } from '../../src/ui-tree/draw-order.js';
import { jvmDirs } from './batch/lab-lines.js';
import type { Exec } from './lab-device.js';

/**
 * The host's side of backlog A251's spike: the reader (scripts/truth/android-reader/AveriReader.java, which states the
 * protocol) built, started through `adb shell`, asked for trees, ended; and its tree compared with `uiautomator dump`'s.
 * measure-reader.ts runs the legs. Nothing here is shipped or read by src/.
 */

const SOURCE = fileURLToPath(new URL('./android-reader/AveriReader.java', import.meta.url));
const MAIN = 'dev.averi.reader.AveriReader';

// --- the build ---

/** The newest of an SDK folder's entries by their version (`android-37.0`, `36.0.0`), or undefined. */
export function newest(names: readonly string[]): string | undefined {
  const version = (n: string) => (n.match(/\d+/g) ?? []).map(Number);
  return names
    .filter((n) => /^(android-)?\d+(\.\d+)*$/.test(n))
    .sort((a, b) => {
      const [x, y] = [version(a), version(b)];
      for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
      return 0;
    })
    .pop();
}

/** The JDK d8 and javac run under: JAVA_HOME when it holds a javac, else the first of version 11 or newer in the JVM folders. */
export function jdkHome(javaHome: string | undefined, dirs: readonly string[], list: (dir: string) => readonly string[], has: (path: string) => boolean): string | undefined {
  const homes = dirs.flatMap((dir) => list(dir).filter((n) => n.endsWith('.jdk') && Number(/\d+/.exec(n)?.[0]) >= 11).sort().map((n) => join(dir, n, 'Contents', 'Home')));
  return [...(javaHome ? [javaHome] : []), ...homes].find((home) => has(join(home, 'bin', 'javac')));
}

const listed = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir) : []);

/** The reader compiled and dexed into `out`: the jar app_process loads. `run` runs a tool with an env. */
export async function buildReader(out: string, run: (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<unknown>, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const sdk = env.ANDROID_HOME || join(homedir(), 'Library', 'Android', 'sdk');
  const [platform, tools] = [newest(listed(join(sdk, 'platforms'))), newest(listed(join(sdk, 'build-tools')))];
  if (platform === undefined || tools === undefined) throw new Error('the Android SDK has no platform or no build-tools: the reader cannot be built');
  const jdk = jdkHome(env.JAVA_HOME, jvmDirs(homedir()), listed, existsSync);
  if (jdk === undefined) throw new Error('no JDK of version 11 or newer: the reader cannot be built');
  const under = { ...env, JAVA_HOME: jdk, PATH: `${join(jdk, 'bin')}:${env.PATH ?? ''}` };
  const android = join(sdk, 'platforms', platform, 'android.jar');
  const classes = join(out, 'classes');
  const jar = join(out, 'averi-reader.jar');
  mkdirSync(classes, { recursive: true });
  await run(join(jdk, 'bin', 'javac'), ['--release', '11', '-nowarn', '-cp', android, '-d', classes, SOURCE], under);
  const compiled = readdirSync(classes, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.class')).map((f) => join(classes, f));
  await run(join(sdk, 'build-tools', tools, 'd8'), ['--min-api', '33', '--lib', android, '--output', jar, ...compiled], under);
  if (!existsSync(jar)) throw new Error('d8 left no jar');
  return jar;
}

// --- the protocol ---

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

/** The reader's failure: its own word (`busy`, `not-quiet`, `null-root`, …), or the host's: `gone`, `no-answer`. */
export class ReaderFailure extends Error {
  constructor(readonly kind: string, message: string) {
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
/** The longest a read waits for a quiet screen, as `uiautomator dump` does. */
const MAX_WAIT_MS = 10_000;
/** The product's rule under test: this long without an accessibility event. */
export const QUIET_MS = 1_000;

export class AndroidReader {
  /** The reader's process on the device, and its API level. */
  devicePid = 0;
  private readonly frames = new Frames();
  private readonly waiting = new Map<string, { done: (a: Answer) => void; failed: (e: Error) => void; timer: NodeJS.Timeout }>();
  private readonly ended: Promise<void>;
  private gone: ReaderFailure | undefined;
  private said = '';
  private next = 0;
  private lastAction: number | undefined;

  private constructor(readonly child: ReaderChild) {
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
  static async over(child: ReaderChild, helloMs = ANSWER_MS): Promise<AndroidReader> {
    const reader = new AndroidReader(child);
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
    if (!a.ok) throw new ReaderFailure(a.facts.kind ?? 'failed', a.body);
    return a;
  }

  /** The host's action has just ended: the next reads count their quiet from here at the earliest. */
  acted(): void {
    this.lastAction = performance.now();
  }

  /** The tree once the screen has been quiet for `quietMs`; 0 answers at once. */
  async read(quietMs = QUIET_MS): Promise<TreeRead> {
    const from = performance.now();
    const since = this.lastAction === undefined ? -1 : Math.floor(from - this.lastAction);
    const { facts, body } = await this.ask('read', [quietMs, since, MAX_WAIT_MS], MAX_WAIT_MS + ANSWER_MS);
    const n = (key: string) => Number(facts[key]);
    return { xml: body, connection: n('connection'), connect: n('connect'), quiet: n('quiet'), walk: n('walk'), during: n('during'), hostMs: Math.round(performance.now() - from) };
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

// --- what a run leaves behind: nothing ---

/** Every reader a run starts, and the file it pushed: ended and removed together, on a failure or an interrupt too. */
export class ReaderRun {
  private readonly live = new Set<AndroidReader>();
  /** Started, their hello not heard yet. */
  private readonly starting = new Set<ReaderChild>();
  private over = false;
  private readonly pids = new Set<number>();

  constructor(private readonly adb: (...args: string[]) => Promise<{ stdout: string }>, private readonly spawnOne: (idleMs: number) => ReaderChild, readonly remote: string) {}

  async push(jar: string): Promise<void> {
    await this.adb('push', jar, this.remote);
    // Android 14 loads no dex file its process could write.
    await this.adb('shell', 'chmod', '444', this.remote);
  }

  /** A reader that lets UiAutomation go after `idleMs` without a request. */
  async start(idleMs = 60_000): Promise<AndroidReader> {
    if (this.over) throw new Error('the run is over: no reader is started');
    const child = this.spawnOne(idleMs);
    this.starting.add(child);
    try {
      const reader = await AndroidReader.over(child);
      this.live.add(reader);
      this.pids.add(reader.devicePid);
      return reader;
    } finally {
      this.starting.delete(child);
    }
  }

  /** A reader another process started: looked for at the end with this run's own. */
  owns(devicePid: number): void {
    this.pids.add(devicePid);
  }

  async end(reader: AndroidReader): Promise<void> {
    await reader.close();
    this.live.delete(reader);
  }

  /** What could not be put right, each a line; none when nothing is left. */
  async cleanUp(): Promise<string[]> {
    this.over = true;
    for (const child of this.starting) child.stdin.end();
    for (const reader of [...this.live]) await this.end(reader);
    const left: string[] = [];
    const tried = async (what: string, work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (e) {
        left.push(`${what}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
      }
    };
    await tried('the readers on the device not looked for', async () => {
      const ps = (await this.adb('shell', 'ps -A -o PID,ARGS')).stdout;
      const ours = ps.split('\n').filter((l) => l.includes(READER_PROCESS)).map((l) => Number(l.trim().split(/\s+/)[0])).filter((pid) => this.pids.has(pid));
      for (const pid of ours) {
        await this.adb('shell', 'kill', '-9', String(pid));
        left.push(`a reader had to be killed on the device (pid ${pid})`);
      }
    });
    await tried('the pushed file not removed', () => this.adb('shell', 'rm', '-f', this.remote));
    return left;
  }
}

/** execFile as the lab's Exec, each call ended at `ms`. */
export const boundedExec = (run: (file: string, args: string[], opts: { timeout: number; maxBuffer: number }) => Promise<{ stdout: string }>, ms: number): Exec =>
  (file, args) => run(file, args, { timeout: ms, maxBuffer: 64 << 20 });

/**
 * An Exec whose calls lead a process group of their own, each ended at `ms`: a terminal's Ctrl-C goes to the run's
 * group, so the cleanup's calls are not ended by a second one (execFile starts none so).
 */
export const detachedExec = (ms: number): Exec => (file, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const said = { stdout: '', stderr: '' };
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // Gone meanwhile.
      }
    }, ms);
    for (const from of ['stdout', 'stderr'] as const) child[from].setEncoding('utf8').on('data', (text: string) => (said[from] += text));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout: said.stdout });
      else reject(Object.assign(new Error(late ? `${file} past its bound of ${ms} ms` : said.stderr.trim() || `${file}: exit ${code}`), { code, stderr: said.stderr }));
    });
  });

// --- the comparison ---

/** The close of a dump's root: what follows it is the command's own status line. */
const HIERARCHY_CLOSE = '</hierarchy>';

/** The document in a dump's output, from its root to the root's close, or undefined when it holds none whole. */
export function treeText(raw: string): string | undefined {
  const [from, to] = [raw.indexOf('<hierarchy'), raw.indexOf(HIERARCHY_CLOSE)];
  return from < 0 || to < 0 ? undefined : raw.slice(from, to + HIERARCHY_CLOSE.length);
}

/** Where two values differ, each a line `<path>: <a> ≠ <b>`. */
function differing(a: unknown, b: unknown, at: string, out: string[]): void {
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) differing(x[key], y[key], Array.isArray(a) ? `${at}[${key}]` : `${at}.${key}`, out);
    return;
  }
  if (!Object.is(a, b)) out.push(`${at}: ${JSON.stringify(a)?.slice(0, 200)} ≠ ${JSON.stringify(b)?.slice(0, 200)}`);
}

export interface Comparison {
  /** averi's tree of both is the same: what the go rule asks. */
  equal: boolean;
  /** The documents are the same, character for character. */
  verbatim: boolean;
  /** The first differences of averi's trees, and how many there are. */
  differences: string[];
  count: number;
}

const SHOWN = 20;

/** Two dumps' outputs compared as averi reads them (android-tree-dialect.ts#parseUiautomatorXml). */
export function compareTrees(a: string, b: string): Comparison {
  const [x, y] = [treeText(a), treeText(b)];
  if (x === undefined || y === undefined) throw new Error(`the ${x === undefined ? 'first' : 'second'} holds no whole tree`);
  const all: string[] = [];
  differing(parseUiautomatorXml(x, drawnOverStrip), parseUiautomatorXml(y, drawnOverStrip), 'root', all);
  return { equal: all.length === 0, verbatim: x === y, differences: all.slice(0, SHOWN), count: all.length };
}

/** Every `bounds` of a dump, in its order: two reads of one still screen have the same. */
export const boundsOf = (xml: string): string => [...xml.matchAll(/ bounds="([^"]*)"/g)].map((m) => m[1]).join(' ');
