import type { GoldenJson } from '../differential/golden.js';
import { monotonicNow } from '../../src/util/clock.js';
import { sideRunOf, WORKING_TREE, type SideRun } from './side-run.js';
import type { LoadedRun, SideCache } from './side-cache.js';

const lastLine = (stdout: string) => stdout.trim().split('\n').at(-1) ?? '';
const jsonOf = (line: string): GoldenJson | undefined => {
  try {
    return JSON.parse(line) as GoldenJson;
  } catch {
    return undefined;
  }
};

export function sideRunFromOutput(stdout: string, failure?: string): SideRun {
  const json = lastLine(stdout);
  const parsed = jsonOf(json);
  return parsed === undefined ? { error: failure ?? `no JSON from golden: ${json.slice(0, 200)}` } : sideRunOf(parsed);
}

export interface ProcessError {
  code?: number | string | null;
  signal?: string | null;
  stdout?: string;
  stderr?: string;
  message: string;
}

export function failureOf(err: ProcessError): string {
  const how =
    err.signal != null
      ? `killed by ${err.signal}`
      : typeof err.code === 'number'
        ? `exit code ${err.code}`
        : err.code != null
          ? `spawn error ${err.code}`
          : err.message.split('\n')[0];
  const lines = (err.stderr ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
  const isThrown = (l: string) => /^\w*Error\b.*:/.test(l);
  const last = lines.slice(-3);
  const thrown = last.some(isThrown) ? [] : lines.filter(isThrown).slice(-1);
  const tail = [...thrown, ...last];
  return `${how}; ${tail.length > 0 ? `stderr: ${tail.join(' | ')}` : 'no stderr'}`;
}

export interface SideDeps {
  /** Rejects with execFile's error (ProcessError). */
  golden: (args: string[]) => Promise<string>;
  args: (root: string) => string[];
  checkout: (sha: string) => { root: string; cleanup?: () => void };
}

export interface SideOutcome {
  run: SideRun;
  cleanup?: () => void;
  retried?: string;
  cached?: true;
  unkept?: string;
}

/**
 * golden exits 1 on a ratchet failure, normal for an older commit, its JSON still on stdout: only a process that
 * printed no JSON or was killed is run again.
 */
export async function runSide(side: string, repo: string, deps: SideDeps): Promise<SideOutcome> {
  let code: { root: string; cleanup?: () => void };
  try {
    code = side === WORKING_TREE ? { root: repo } : deps.checkout(side);
  } catch (e) {
    return { run: { error: `no checkout: ${(e as Error).message.replace(/\s*\n\s*/g, ' ')}` } };
  }
  const once = async (): Promise<{ run: SideRun; failed?: string }> => {
    try {
      return { run: sideRunFromOutput(await deps.golden(deps.args(code.root))) };
    } catch (e) {
      const err = e as ProcessError;
      const failure = failureOf(err);
      const stdout = err.stdout ?? '';
      return { run: sideRunFromOutput(stdout, failure), ...((err.signal != null || jsonOf(lastLine(stdout)) === undefined) && { failed: failure }) };
    }
  };
  const first = await once();
  if (first.failed === undefined) return { run: first.run, cleanup: code.cleanup };
  return { run: (await once()).run, cleanup: code.cleanup, retried: first.failed };
}

export const sideLine = (side: string, o: SideOutcome, seconds: number): string =>
  o.cached === true
    ? `calibrate: ${side} from the cache`
    : `calibrate: ${side} ${'error' in o.run ? `DID NOT LOAD — ${o.run.error}` : 'ran'} in ${seconds.toFixed(1)} s` +
      (o.retried === undefined ? '' : ` (run twice: the first golden process failed — ${o.retried})`) +
      (o.unkept === undefined ? '' : ` (not kept: ${o.unkept})`);

export async function pool<T, R>(items: readonly T[], jobs: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await task(items[i]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, worker));
  return out;
}

export interface Sides {
  run: (side: string) => Promise<SideOutcome>;
  cache: SideCache;
  keys: () => (side: string) => string | undefined;
  fits: (run: LoadedRun) => boolean;
  mode: 'reuse' | 'refresh';
  jobs: number;
  log: (line: string) => void;
}

const UNKEPT = {
  edited: "the harness or the side's src was edited while it ran",
  host: "its ocr rows were decided otherwise than this host's probe, which its key names",
} as const;

/** An edit mid-run can leave the keys underivable: the run is then not kept. */
const keyNow = (s: Sides, side: string): string | undefined => {
  try {
    return s.keys()(side);
  } catch {
    return undefined;
  }
};

/** A run is kept only under the key it was run at: after an edit mid-run it is of neither content. */
export async function runSides(sides: readonly string[], s: Sides): Promise<{ runs: Map<string, SideRun>; cleanups: (() => void)[]; cached: string[] }> {
  const cacheKeyOf = s.keys();
  const outcomes = await pool(sides, s.jobs, async (side): Promise<SideOutcome> => {
    const started = monotonicNow();
    const key = cacheKeyOf(side);
    const kept = key === undefined || s.mode === 'refresh' ? undefined : await s.cache.get(key);
    let outcome: SideOutcome = kept !== undefined ? { run: kept, cached: true } : await s.run(side);
    if (key !== undefined && outcome.cached === undefined && !('error' in outcome.run)) {
      if (!s.fits(outcome.run)) outcome = { ...outcome, unkept: UNKEPT.host };
      else if (keyNow(s, side) === key) await s.cache.put(key, outcome.run);
      else outcome = { ...outcome, unkept: UNKEPT.edited };
    }
    s.log(sideLine(side, outcome, (monotonicNow() - started) / 1000));
    return outcome;
  });
  return {
    runs: new Map(sides.map((side, i) => [side, outcomes[i].run])),
    cleanups: outcomes.flatMap((o) => (o.cleanup === undefined ? [] : [o.cleanup])),
    cached: sides.filter((_, i) => outcomes[i].cached === true),
  };
}
