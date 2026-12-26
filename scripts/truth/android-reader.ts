import { spawn } from 'node:child_process';
import { parseUiautomatorXml } from '../../src/adapters/android-tree-dialect.js';
import { READER_PROCESS, ReaderSession, type ReaderChild, type TreeRead } from '../../src/adapters/android-reader-protocol.js';
import { drawnOverStrip } from '../../src/ui-tree/draw-order.js';
import type { Exec } from './lab-device.js';

export class MeasuredReader extends ReaderSession {
  private lastAction: number | undefined;

  acted(): void {
    this.lastAction = performance.now();
  }

  override read(quietMs?: number): Promise<TreeRead> {
    return super.read(quietMs, this.lastAction === undefined ? undefined : performance.now() - this.lastAction);
  }
}

export class ReaderRun {
  private readonly live = new Set<MeasuredReader>();
  private readonly starting = new Set<ReaderChild>();
  private over = false;
  private readonly pids = new Set<number>();

  constructor(private readonly adb: (...args: string[]) => Promise<{ stdout: string }>, private readonly spawnOne: (idleMs: number) => ReaderChild, readonly remote: string) {}

  async push(jar: string): Promise<void> {
    await this.adb('push', jar, this.remote);
    // Android 14 loads no dex file its process could write.
    await this.adb('shell', 'chmod', '444', this.remote);
  }

  async start(idleMs = 60_000): Promise<MeasuredReader> {
    if (this.over) throw new Error('the run is over: no reader is started');
    const child = this.spawnOne(idleMs);
    this.starting.add(child);
    try {
      const reader = await MeasuredReader.over(child);
      this.live.add(reader);
      this.pids.add(reader.devicePid);
      return reader;
    } finally {
      this.starting.delete(child);
    }
  }

  owns(devicePid: number): void {
    this.pids.add(devicePid);
  }

  async end(reader: MeasuredReader): Promise<void> {
    await reader.close();
    this.live.delete(reader);
  }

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

export const boundedExec = (run: (file: string, args: string[], opts: { timeout: number; maxBuffer: number }) => Promise<{ stdout: string }>, ms: number): Exec =>
  (file, args) => run(file, args, { timeout: ms, maxBuffer: 64 << 20 });

/**
 * A process group of its own for each call: a terminal's Ctrl-C reaches the run's group, and must not end the cleanup's
 * calls.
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

/** What follows the root's close is the command's own status line. */
const HIERARCHY_CLOSE = '</hierarchy>';

export function treeText(raw: string): string | undefined {
  const [from, to] = [raw.indexOf('<hierarchy'), raw.indexOf(HIERARCHY_CLOSE)];
  return from < 0 || to < 0 ? undefined : raw.slice(from, to + HIERARCHY_CLOSE.length);
}

function differing(a: unknown, b: unknown, at: string, out: string[]): void {
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
    for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) differing(x[key], y[key], Array.isArray(a) ? `${at}[${key}]` : `${at}.${key}`, out);
    return;
  }
  if (!Object.is(a, b)) out.push(`${at}: ${JSON.stringify(a)?.slice(0, 200)} ≠ ${JSON.stringify(b)?.slice(0, 200)}`);
}

export interface Comparison {
  equal: boolean;
  verbatim: boolean;
  differences: string[];
  count: number;
}

const SHOWN = 20;

export function compareTrees(a: string, b: string): Comparison {
  const [x, y] = [treeText(a), treeText(b)];
  if (x === undefined || y === undefined) throw new Error(`the ${x === undefined ? 'first' : 'second'} holds no whole tree`);
  const all: string[] = [];
  differing(parseUiautomatorXml(x, drawnOverStrip), parseUiautomatorXml(y, drawnOverStrip), 'root', all);
  return { equal: all.length === 0, verbatim: x === y, differences: all.slice(0, SHOWN), count: all.length };
}

export const boundsOf = (xml: string): string => [...xml.matchAll(/ bounds="([^"]*)"/g)].map((m) => m[1]).join(' ');
