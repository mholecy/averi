import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { hostPaths } from '../release/clean-log.js';
import { isMain } from '../is-main.js';
import { AndroidReader, boundedExec, boundsOf, buildReader, compareTrees, QUIET_MS, READER_PROCESS, ReaderFailure, ReaderRun, spawnReader, treeText, type Comparison, type TreeRead } from './android-reader.js';
import { STANDING_EXIT } from './batch/standing.js';
import { failsIn, firstLineOf, messageOf, parseVerdictLine, SUMMARY_MARKER, verdictLine, type Verdict } from './batch/words.js';
import { captureRefusal, loadCatalog } from './catalog.js';
import { AndroidLab, LAB_APP, LAB_AVDS, pause } from './lab-device.js';
import { centreOf, rawNode } from './measure-android.js';
import { keepBetter } from './measure-records.js';
import { LAB_APPS, labId, type LabApp, type LabState } from './schema.js';

/**
 * Backlog A251's spike on a running lab emulator: does a process that holds UiAutomation (android-reader.ts) replace
 * `uiautomator dump`, safely? One command, run by the owner with the emulator up and both lab apps on it:
 *
 *   npm run truth:measure:android-reader -- --serial <lab emulator> [--out <dir>]
 *
 * `ONLY=trees,stale` runs those legs. Each leg is bounded, keeps its answer.json in `--out` and in the repo under
 * READER_RECORDS, and gets one line of the SUMMARY; the go rule is the section "A251" of
 * docs/plans/2026-10-30-performance-backlog.md. It starts, restarts and wipes no device, installs no app, touches the
 * screen only by lab-device.ts#AndroidLab, and leaves no reader and no pushed file behind, on a Ctrl-C too.
 * emulator-5554 is taken only when `--serial` names it: it may be somebody's.
 *
 * Exit 0: every leg judged PASSed; 1 a FAIL; 2 refused; 3 a leg could not tell; 130 interrupted.
 */
export const READER_RECORDS = 'docs/truth/live-records/android-reader';
const REMOTE = '/data/local/tmp/averi-reader-spike.jar';
/** The emulator never taken unasked. */
const NOT_UNASKED = 'emulator-5554';

/** Each leg and its bound in seconds: past it the leg stops, what it had not read is missing. */
export const LEGS = { connect: 90, timing: 150, release: 120, killed: 60, holder: 60, stale: 300, settles: 330, held: 120, trees: 660 } as const;
export type Leg = keyof typeof LEGS;

/** The go rule's numbers. */
export const GO = { connects: 20, walkMs: 150, changes: 200, trials: 60, dumps: 20, goneMs: 1_000 } as const;

// --- the command line ---

export type Asked = { ok: true; serial?: string; out?: string; legs: Leg[] } | { ok: false; why: string };

export function askedOf(argv: readonly string[], only: string | undefined): Asked {
  let values: { serial?: string; out?: string };
  try {
    ({ values } = parseArgs({ args: [...argv], options: { serial: { type: 'string' }, out: { type: 'string' } } }));
  } catch (e) {
    return { ok: false, why: messageOf(e) };
  }
  if (values.out !== undefined && !isAbsolute(values.out)) return { ok: false, why: `--out ${values.out} is not an absolute path` };
  const all = Object.keys(LEGS) as Leg[];
  const named = (only ?? '').split(/[\s,]+/).filter((n) => n !== '');
  const unknown = named.filter((n) => !(all as string[]).includes(n));
  if (unknown.length > 0) return { ok: false, why: `ONLY names ${unknown.join(', ')}, no leg (${all.join(', ')})` };
  return { ok: true, ...values, legs: named.length === 0 ? all : all.filter((l) => named.includes(l)) };
}

/** The emulator to take: the one named, else the only one running beside emulator-5554. */
export function serialOf(named: string | undefined, adbDevices: string): { serial: string } | { why: string } {
  if (named !== undefined) return { serial: named };
  const running = [...adbDevices.matchAll(/^(emulator-\d+)\tdevice\b/gm)].map((m) => m[1]);
  const free = running.filter((s) => s !== NOT_UNASKED);
  if (free.length === 1) return { serial: free[0] };
  if (free.length > 1) return { why: `several emulators run (${free.join(', ')}): name one with --serial` };
  return { why: running.length === 0 ? 'no emulator runs: start the lab emulator, then run this again' : `only ${NOT_UNASKED} runs, which is taken only when named: --serial ${NOT_UNASKED}` };
}

// --- the legs' ground ---

export type LegLab = Pick<AndroidLab, 'adb' | 'launch' | 'state' | 'tap' | 'swipe'>;
export interface Ground {
  labs: Record<LabApp, LegLab>;
  run: Pick<ReaderRun, 'start' | 'end'>;
  /** The lab cells each app builds on this device. */
  cells: Record<LabApp, readonly string[]>;
  /** Whether the leg's bound has passed. */
  over(): boolean;
  pause(ms: number): Promise<unknown>;
  /** Keeps a file beside the leg's answer. */
  write(file: string, text: string): void;
  /** Starts a process of the host that holds a reader (`holdMain`). */
  hold(reading: boolean): Promise<HeldHost>;
  /** Whether an own process of the host is there. */
  hostHas(pid: number): boolean;
}
/** A host process holding a reader: the pids of its own, of its adb and of the reader on the device. */
export interface HeldHost {
  adb: number;
  reader: number;
  kill(who: 'host' | 'adb'): void;
}

export interface Reading {
  readings: unknown[];
  /** What the leg could not read, each with why. */
  missing: string[];
}
export interface Judged {
  verdict: Extract<Verdict, 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'OBSERVED'>;
  why: string;
}

const dumpOf = async (lab: LegLab): Promise<string> => (await lab.adb('exec-out', 'uiautomator', 'dump', '/dev/tty')).stdout;
const why = (e: unknown): string => firstLineOf(e instanceof ReaderFailure ? e.message : messageOf(e));

/** `work` with a reader that is ended whatever it does. */
async function withReader<T>(g: Pick<Ground, 'run'>, work: (r: AndroidReader) => Promise<T>, idleMs?: number): Promise<T> {
  const reader = await g.run.start(idleMs);
  try {
    return await work(reader);
  } finally {
    await g.run.end(reader);
  }
}

export function median(ns: readonly number[]): number {
  if (ns.length === 0) return NaN;
  const s = [...ns].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
/** PASS when all of it was read and nothing is wrong; what is wrong is a FAIL whatever else is missing. */
export function judge(wrong: number, read: number, wanted: number, said: string, missing: readonly string[]): Judged {
  if (wrong > 0) return { verdict: 'FAIL', why: said };
  if (read < wanted || missing.length > 0) return { verdict: 'INCONCLUSIVE', why: `${said}; ${read} of ${wanted} read${missing.length === 0 ? '' : `, first missing: ${missing[0]}`}` };
  return { verdict: 'PASS', why: said };
}

const timesOf = (r: TreeRead) => ({ hostMs: r.hostMs, quiet: r.quiet, walk: r.walk, during: r.during, connect: r.connect });

// --- connect: a fresh process takes UiAutomation, 20 times ---

async function connect(g: Ground): Promise<Reading> {
  const readings: unknown[] = [];
  const missing: string[] = [];
  await g.labs.native.launch('open');
  for (let i = 1; i <= GO.connects; i++) {
    if (g.over()) {
      missing.push(`start ${i}: past the leg's bound`);
      break;
    }
    const from = performance.now();
    try {
      readings.push(
        await withReader(g, async (r) => {
          const startMs = Math.round(performance.now() - from);
          const connectMs = Number((await r.ask('connect')).facts.connect);
          // Told apart from the connection: AOSP waits before its first read, as the policy does and this does not.
          const first = await r.read(0).then((x) => (treeText(x.xml) === undefined ? 'no tree' : 'a tree'), why);
          return { ok: true, startMs, connectMs, first };
        }),
      );
    } catch (e) {
      readings.push({ ok: false, why: why(e) });
    }
  }
  return { readings, missing };
}
function judgeConnect({ readings, missing }: Reading): Judged {
  const rs = readings as { ok: boolean; why?: string; startMs: number; connectMs: number; first: string }[];
  const good = rs.filter((r) => r.ok);
  const bad = rs.find((r) => !r.ok);
  return judge(rs.length - good.length, rs.length, GO.connects, `connected ${good.length} of ${rs.length}${bad === undefined ? '' : ` (${bad.why})`}, start ${median(good.map((r) => r.startMs))} ms, connect ${median(good.map((r) => r.connectMs))} ms; a read at once gave a tree ${good.filter((r) => r.first === 'a tree').length} times`, missing);
}

// --- timing: quiet, and right after a tap, the reader beside the dump ---

const TIMED = 10;
/** The dumps of a quiet screen, a cell: two cells make ten. */
const QUIET_DUMPS = 5;
async function timing(g: Ground): Promise<Reading> {
  const lab = g.labs.native;
  const readings: unknown[] = [];
  const missing: string[] = [];
  const timed = async (what: string, by: 'reader' | 'dump', once: () => Promise<Record<string, unknown>>, times = TIMED) => {
    for (let i = 0; i < times; i++) {
      if (g.over()) return void missing.push(`${what} by the ${by}: ${times - i} past the leg's bound`);
      try {
        readings.push({ what, by, ...(await once()) });
      } catch (e) {
        missing.push(`${what} by the ${by}: ${why(e)}`);
      }
    }
  };
  const dumped = async () => {
    const from = performance.now();
    if (treeText(await dumpOf(lab)) === undefined) throw new Error('the dump gave no tree');
    return { hostMs: Math.round(performance.now() - from) };
  };
  for (const cell of ['open', 'form-basic']) {
    await lab.launch(cell);
    await timed(`quiet ${cell}`, 'dump', dumped, QUIET_DUMPS);
    await withReader(g, async (r) => {
      await r.read();
      await timed(`quiet ${cell}`, 'reader', async () => timesOf(await r.read()));
      await timed(`at once ${cell}`, 'reader', async () => timesOf(await r.read(0)));
    });
  }
  const key = keyCentre(await lab.launch('keypad-static'));
  await timed('after a tap', 'dump', async () => {
    await lab.tap(key.x, key.y);
    return dumped();
  });
  await withReader(g, async (r) => {
    await r.read();
    await timed('after a tap', 'reader', async () => {
      await lab.tap(key.x, key.y);
      r.acted();
      return timesOf(await r.read());
    });
  });
  return { readings, missing };
}
function judgeTiming({ readings, missing }: Reading): Judged {
  const rs = readings as { what: string; by: string; hostMs: number; quiet: number }[];
  const of = (what: string, by: string) => rs.filter((r) => r.what.startsWith(what) && r.by === by);
  // Walk and transfer: all of the host's time but the wait. Each cell for itself, so a small tree hides no large one.
  const costs = ['quiet open', 'quiet form-basic'].map((w) => median(of(w, 'reader').map((r) => r.hostMs - r.quiet)));
  const worst = Math.max(...costs);
  const ms = (what: string, by: string) => Math.round(median(of(what, by).map((r) => r.hostMs)));
  const said = `walk and transfer ${costs.join(' and ')} ms (at most ${GO.walkMs}); quiet ${ms('quiet', 'reader')} ms against the dump's ${ms('quiet', 'dump')}, after a tap ${ms('after', 'reader')} against ${ms('after', 'dump')}`;
  return judge(worst > GO.walkMs ? 1 : 0, rs.length, 6 * TIMED + 2 * QUIET_DUMPS, said, missing);
}

// --- release: let go, then a dump by the command line ---

const SHORT_IDLE_MS = 400;
async function release(g: Ground): Promise<Reading> {
  const lab = g.labs.native;
  const readings: unknown[] = [];
  const missing: string[] = [];
  await lab.launch('open');
  await withReader(
    g,
    async (r) => {
      for (let i = 0; i < GO.dumps; i++) {
        if (g.over()) return void missing.push(`${GO.dumps - i} dumps past the leg's bound`);
        const by = i % 2 === 0 ? 'asked' : 'idle';
        await r.read(0).catch((e: unknown) => void missing.push(`read ${i + 1}: ${why(e)}`));
        if (by === 'asked') await r.release();
        else await g.pause(SHORT_IDLE_MS + 300);
        const holds = by === 'idle' && (await r.holds());
        const raw = await dumpOf(lab).catch(why);
        const ok = treeText(raw) !== undefined;
        readings.push({ by, holds, ok, ...(!ok && { said: firstLineOf(raw) }) });
      }
    },
    SHORT_IDLE_MS,
  );
  return { readings, missing };
}
function judgeRelease({ readings, missing }: Reading): Judged {
  const rs = readings as { by: string; holds: boolean; ok: boolean; said?: string }[];
  const bad = rs.filter((r) => !r.ok || r.holds);
  return judge(bad.length, rs.length, GO.dumps, `${rs.filter((r) => r.ok).length} of ${rs.length} dumps after it let go${bad.length === 0 ? '' : ` (${bad[0].by}: ${bad[0].holds ? 'it still held' : bad[0].said})`}`, missing);
}

// --- killed: the host or its adb gone, the reader with it ---

const KILLS = [['host', false], ['host', false], ['host', true], ['host', true], ['adb', false], ['adb', true]] as const;
/** Ends when the process has gone, `gone`, or after about 5 s, `there`; `none` when there was none to begin with. */
export const watchCommand = (pid: number): string => {
  const alive = `grep -q ${READER_PROCESS} /proc/${pid}/cmdline 2>/dev/null`;
  return `${alive} || { echo none; exit; }; i=0; while ${alive}; do i=$((i+1)); [ $i -gt 250 ] && { echo there; exit; }; sleep 0.02; done; echo gone`;
};
async function killed(g: Ground): Promise<Reading> {
  const lab = g.labs.native;
  const readings: unknown[] = [];
  const missing: string[] = [];
  await lab.launch('open');
  for (const [who, reading] of KILLS) {
    if (g.over()) {
      missing.push(`${who} killed: past the leg's bound`);
      continue;
    }
    try {
      const held = await g.hold(reading);
      try {
        const watched = lab.adb('shell', watchCommand(held.reader)).then((r) => r.stdout.trim(), why);
        await g.pause(500);
        const from = performance.now();
        held.kill(who);
        const end = await watched;
        const ms = Math.round(performance.now() - from);
        await g.pause(200);
        readings.push({ who, reading, end, ms, adbLeft: g.hostHas(held.adb) });
      } finally {
        held.kill('host');
        held.kill('adb');
      }
    } catch (e) {
      missing.push(`${who} killed: ${why(e)}`);
    }
  }
  const raw = await dumpOf(lab).catch(why);
  readings.push({ who: 'dump after', end: treeText(raw) === undefined ? firstLineOf(raw) : 'gone', ms: 0, adbLeft: false });
  return { readings, missing };
}
function judgeKilled({ readings, missing }: Reading): Judged {
  const rs = readings as { who: string; end: string; ms: number; adbLeft: boolean }[];
  // `none`: the watch found no reader before the kill, so nothing was measured.
  const read = rs.filter((r) => r.end !== 'none');
  const bad = read.filter((r) => r.end !== 'gone' || r.ms > GO.goneMs || r.adbLeft);
  return judge(bad.length, read.length, KILLS.length + 1, `gone after ${read.filter((r) => r.who !== 'dump after').map((r) => (r.end === 'gone' ? r.ms : r.end)).join(', ')} ms (at most ${GO.goneMs})${bad.length === 0 ? '' : `; ${bad[0].who}: ${bad[0].end}${bad[0].adbLeft ? ', its adb left' : ''}`}`, missing);
}

// --- holder: another one has UiAutomation ---

const HOLDERS_COMMAND = "ps -A -o PID,ARGS | grep -E 'uiautomator|app_process|AveriReader' | grep -v grep";
async function holder(g: Ground): Promise<Reading> {
  const lab = g.labs.native;
  const readings: unknown[] = [];
  const missing: string[] = [];
  await lab.launch('open');
  const told = async (r: AndroidReader): Promise<{ kind: string; said: string }> =>
    r.ask('connect').then(
      () => ({ kind: 'connected', said: '' }),
      (e: unknown) => ({ kind: e instanceof ReaderFailure ? e.kind : 'failed', said: why(e) }),
    );
  await withReader(g, async (first) => {
    await first.ask('connect');
    await withReader(g, async (second) => {
      for (let i = 0; i < 3; i++) readings.push({ holder: 'a reader', ...(await told(second)) });
      const holders = (await lab.adb('shell', HOLDERS_COMMAND).catch(() => ({ stdout: '' }))).stdout.trim().split('\n').map((l) => l.replaceAll(REMOTE, '<the reader>'));
      readings.push({ note: 'a dump while a reader holds', said: firstLineOf(await dumpOf(lab).catch(why)), holders });
      await first.release();
      readings.push({ holder: 'none', ...(await told(second)) });
      await second.release();
      // The dump holds it only for a part of its run: asked again and again until it is met.
      let dumping = true;
      const dump = dumpOf(lab).catch(why).finally(() => (dumping = false));
      let met: { kind: string; said: string } | undefined;
      while (dumping && met?.kind !== 'busy') {
        await g.pause(300);
        met = await told(second);
        if (met.kind === 'connected') await second.release();
      }
      readings.push({ note: 'a reader while a dump holds', ...met, dump: treeText(await dump) === undefined ? 'no tree' : 'a tree' });
    });
  });
  return { readings, missing };
}
function judgeHolder({ readings, missing }: Reading): Judged {
  const rs = readings as { holder?: string; note?: string; kind?: string; said?: string }[];
  const held = rs.filter((r) => r.holder === 'a reader');
  const free = rs.filter((r) => r.holder === 'none');
  const bad = [...held.filter((r) => r.kind !== 'busy'), ...free.filter((r) => r.kind !== 'connected')];
  const during = rs.find((r) => r.note === 'a reader while a dump holds')?.kind ?? 'not asked';
  return judge(bad.length, held.length + free.length, 4, `${held.filter((r) => r.kind === 'busy').length} of ${held.length} named the other holder, then ${free[0]?.kind ?? 'not asked'}; during a dump: ${during}${bad.length === 0 ? '' : ` (${bad[0].kind}: ${bad[0].said})`}`, missing);
}

// --- stale: what the app says it holds against what the tree shows ---

/** The quiet the reads are given first: less than the policy's, so a stale read has less time to put itself right. */
const HARSH_QUIET_MS = 250;
const KEY = '5';
const TYPED = 'a';
function keyCentre(s: LabState): { x: number; y: number } {
  const f = s.frames[KEY];
  if (f === undefined) throw new Error(`the app reports no frame of the key ${KEY}`);
  return { x: f.x + f.width / 2, y: f.y + f.height / 2 };
}
/** The keypad's dots, one a digit received, as the tree shows them; undefined when it does not list them. */
export function dotsIn(xml: string, cell: string): number | undefined {
  const text = / text="([^"]*)"/.exec(rawNode(xml, labId(cell, 'dots')) ?? '')?.[1];
  return text === undefined ? undefined : [...text].filter((c) => c === '●').length;
}
/** The two screens whose text the leg changes: a Compose text, and a classic view's own. */
const CHANGED = [
  { cell: 'keypad-static', field: 'pin', changes: 160, each: 20, shown: (xml: string) => dotsIn(xml, 'keypad-static') },
  { cell: 'views-autocomplete', field: 'name', changes: 40, each: 20, shown: (xml: string) => / text="(a*)"/.exec(rawNode(xml, labId('views-autocomplete', 'name')) ?? '')?.[1].length },
] as const;

async function stale(g: Ground): Promise<Reading> {
  const lab = g.labs.native;
  const readings: unknown[] = [];
  const missing: string[] = [];
  await withReader(g, async (r) => {
    for (const c of CHANGED) {
      let at = { x: 0, y: 0 };
      for (let i = 0; i < c.changes; i++) {
        if (g.over()) {
          missing.push(`${c.cell}: ${c.changes - i} changes past the leg's bound`);
          break;
        }
        const n = (i % c.each) + 1;
        try {
          if (n === 1) {
            const s = await lab.launch(c.cell);
            if (c.field === 'pin') at = keyCentre(s);
            else {
              at = centreOf(rawNode((await r.read()).xml, labId(c.cell, c.field)) ?? '');
              await lab.tap(at.x, at.y);
              r.acted();
              await r.read();
            }
          }
          if (c.field === 'pin') await lab.tap(at.x, at.y);
          else await lab.adb('shell', 'input', 'text', TYPED);
          r.acted();
          let holds = -1;
          for (let polls = 0; polls < 20 && holds !== n; polls++) {
            if (polls > 0) await g.pause(100);
            holds = (await lab.state())?.fields?.[c.field]?.value.length ?? -1;
          }
          if (holds !== n) throw new Error(`the app holds ${holds} characters, ${n} given`);
          const first = await r.read(HARSH_QUIET_MS);
          const reading: Record<string, unknown> = { cell: c.cell, holds, shown: c.shown(first.xml), quiet: first.quiet, walk: first.walk };
          if (reading.shown !== holds) {
            const again = await r.read(QUIET_MS);
            reading.shownByPolicy = c.shown(again.xml);
            g.write(`${c.cell}.${i}.xml`, first.xml);
          }
          readings.push(reading);
        } catch (e) {
          missing.push(`${c.cell} change ${i + 1}: ${why(e)}`);
          // The count is off from here: the next cell's launch starts it again.
          i += c.each - n;
        }
      }
    }
  });
  return { readings, missing };
}
function judgeStale({ readings, missing }: Reading): Judged {
  const rs = readings as { holds: number; shown?: number; shownByPolicy?: number }[];
  const early = rs.filter((r) => r.shown !== r.holds);
  const wrong = early.filter((r) => r.shownByPolicy !== r.holds);
  return judge(wrong.length, rs.length, GO.changes, `${wrong.length} stale in ${rs.length} text changes; ${early.length - wrong.length} wrong after ${HARSH_QUIET_MS} ms of quiet and right after ${QUIET_MS}`, missing);
}

// --- settles: a read of a moving screen, against the screen at rest ---

const EACH_MOTION = 20;
const MOST_TRIALS = 25;
const REST_MS = 500;
const FLING_MS = 120;
const MOTIONS = [
  { cell: 'keypad-slide', view: undefined },
  { cell: 'scroll-collapsing', view: 'list' },
  { cell: 'carousel-in-list', view: 'page' },
] as const;

async function settles(g: Ground): Promise<Reading> {
  const lab = g.labs.native;
  const readings: unknown[] = [];
  const missing: string[] = [];
  await withReader(g, async (r) => {
    for (const m of MOTIONS) {
      let moving = 0;
      try {
        let s = await lab.launch(m.cell);
        await r.read();
        for (let i = 0; i < MOST_TRIALS && moving < EACH_MOTION; i++) {
          if (g.over()) break;
          if (m.view === undefined) {
            const key = keyCentre(s);
            await lab.tap(key.x, key.y);
          } else {
            const v = s.scrollViews?.[m.view];
            if (v === undefined) throw new Error(`the app reports no scroll view ${m.view}`);
            const [low, high] = [v.y + v.height * 0.7, v.y + v.height * 0.4];
            const x = v.x + v.width / 2;
            await lab.swipe({ x, y: i % 2 === 0 ? low : high }, { x, y: i % 2 === 0 ? high : low }, FLING_MS);
          }
          r.acted();
          const early = await r.read(0);
          const settled = await r.read();
          const offset = m.view === undefined ? undefined : (await lab.state())?.offsets?.[m.view];
          await g.pause(REST_MS);
          const rest = await r.read(0);
          s = (await lab.state()) ?? s;
          const seenMoving = boundsOf(early.xml) !== boundsOf(rest.xml);
          const restOffset = m.view === undefined ? undefined : s.offsets?.[m.view];
          const wrong = boundsOf(settled.xml) !== boundsOf(rest.xml) || offset !== restOffset;
          if (seenMoving) moving++;
          readings.push({ cell: m.cell, seenMoving, wrong, quiet: settled.quiet, ...(offset !== undefined && { offset, restOffset }) });
          if (wrong) {
            g.write(`${m.cell}.${i}.settled.xml`, settled.xml);
            g.write(`${m.cell}.${i}.rest.xml`, rest.xml);
          }
        }
      } catch (e) {
        missing.push(`${m.cell}: ${why(e)}`);
      }
      if (moving < EACH_MOTION) missing.push(`${m.cell}: ${moving} of ${EACH_MOTION} trials seen moving`);
    }
  });
  return { readings, missing };
}
function judgeSettles({ readings, missing }: Reading): Judged {
  const rs = readings as { cell: string; seenMoving: boolean; wrong: boolean; quiet: number }[];
  const wrong = rs.filter((r) => r.wrong);
  const moving = rs.filter((r) => r.seenMoving);
  return judge(wrong.length, moving.length, GO.trials, `${wrong.length} wrong settles in ${moving.length} trials seen moving, waited ${median(moving.map((r) => r.quiet))} ms${wrong.length === 0 ? '' : ` (${wrong[0].cell})`}`, missing);
}

// --- held: does the app show something else while accessibility is on? ---

const HELD_CELLS: readonly (readonly [LabApp, string])[] = [['native', 'form-basic'], ['native', 'form-keyboard'], ['native', 'views-banner'], ['native', 'carousel-recycler'], ['react-native', 'rn-field'], ['react-native', 'rn-banner']];
async function held(g: Ground): Promise<Reading> {
  const readings: unknown[] = [];
  const missing: string[] = [];
  for (const [app, cell] of HELD_CELLS) {
    if (g.over()) {
      missing.push(`${cell}: past the leg's bound`);
      continue;
    }
    const lab = g.labs[app];
    try {
      const under = await withReader(g, async (r) => {
        await r.ask('connect');
        const state = await lab.launch(cell);
        return { state, xml: (await r.read()).xml };
      });
      const state = await lab.launch(cell);
      const bare = await dumpOf(lab);
      const tree = compareTrees(bare, under.xml);
      const framesSame = JSON.stringify(state.frames) === JSON.stringify(under.state.frames);
      readings.push({ cell, app, ...tree, framesSame });
      if (!tree.equal) {
        g.write(`${cell}.bare.xml`, bare);
        g.write(`${cell}.held.xml`, under.xml);
      }
    } catch (e) {
      missing.push(`${cell}: ${why(e)}`);
    }
  }
  return { readings, missing };
}
/** No go rule asks it: what was seen is said. */
function judgeHeld({ readings, missing }: Reading): Judged {
  const rs = readings as { cell: string; equal: boolean; framesSame: boolean }[];
  const off = rs.filter((r) => !r.equal || !r.framesSame);
  if (rs.length === 0) return { verdict: 'INCONCLUSIVE', why: `no cell read, first missing: ${missing[0] ?? 'none'}` };
  return { verdict: 'OBSERVED', why: `launched while held, ${off.length} of ${rs.length} cells differ from a launch without${off.length === 0 ? '' : ` (${off.map((r) => r.cell).join(', ')})`}${missing.length === 0 ? '' : `; ${missing.length} not read, first: ${missing[0]}`}` };
}

// --- trees: the reader's tree is the dump's, on every lab cell ---

/** One reader for them all, holding through each launch as a server's would, and let go for each dump. */
async function trees(g: Ground): Promise<Reading> {
  const readings: unknown[] = [];
  const missing: string[] = [];
  await withReader(g, async (r) => {
    for (const app of LAB_APPS) {
      const lab = g.labs[app];
      for (const cell of g.cells[app]) {
        if (g.over()) {
          missing.push(`${cell}: past the leg's bound`);
          continue;
        }
        const pair = async (): Promise<Comparison & { dump: string; read: string }> => {
          const read = (await r.read()).xml;
          await r.release();
          const dump = await dumpOf(lab);
          return { ...compareTrees(dump, read), dump, read };
        };
        try {
          await r.ask('connect');
          await lab.launch(cell);
          const { dump, read, ...first } = await pair();
          if (first.equal) {
            readings.push({ cell, app, ...first });
            continue;
          }
          // A cell that changes by itself (a held one's phases) differs between two reads of any kind: once more, at rest.
          const second = await pair();
          readings.push({ cell, app, ...first, equal: second.equal, again: { equal: second.equal, differences: second.differences, count: second.count } });
          g.write(`${cell}.dump.xml`, dump);
          g.write(`${cell}.reader.xml`, read);
        } catch (e) {
          missing.push(`${cell}: ${why(e)}`);
        }
      }
    }
  });
  return { readings, missing };
}
function judgeTrees({ readings, missing }: Reading): Judged {
  const rs = readings as { cell: string; equal: boolean; verbatim: boolean; again?: unknown }[];
  const off = rs.filter((r) => !r.equal);
  const twice = rs.filter((r) => r.equal && r.again !== undefined);
  return judge(off.length, rs.length, rs.length + missing.length, `${rs.length - off.length} of ${rs.length} cells the same as averi reads them, ${rs.filter((r) => r.verbatim).length} character for character${twice.length === 0 ? '' : `, on the second pair: ${twice.map((r) => r.cell).join(', ')}`}${off.length === 0 ? '' : `; differ: ${off.map((r) => r.cell).join(', ')}`}`, rs.length === 0 && missing.length === 0 ? ['no cell of the catalog'] : missing);
}

export const LEG_RUNS: Record<Leg, { run(g: Ground): Promise<Reading>; judge(r: Reading): Judged }> = {
  connect: { run: connect, judge: judgeConnect },
  timing: { run: timing, judge: judgeTiming },
  release: { run: release, judge: judgeRelease },
  killed: { run: killed, judge: judgeKilled },
  holder: { run: holder, judge: judgeHolder },
  stale: { run: stale, judge: judgeStale },
  settles: { run: settles, judge: judgeSettles },
  held: { run: held, judge: judgeHeld },
  trees: { run: trees, judge: judgeTrees },
};

/** The run's exit code from its verdict lines (batch/standing.ts#STANDING_EXIT). */
export function exitOf(lines: readonly string[]): number {
  if (lines.some(failsIn)) return STANDING_EXIT.failed;
  const told = lines.map((l) => parseVerdictLine(l)?.verdict);
  return told.length > 0 && told.every((v) => v === 'PASS' || v === 'OBSERVED' || v === 'OK') ? STANDING_EXIT.ok : STANDING_EXIT.unproven;
}

// --- the host process that holds a reader, to be killed ---

const HOLD = '--hold-for-the-killed-leg';
async function holdMain(serial: string, reading: boolean): Promise<void> {
  const child = spawnReader(serial, REMOTE, 60_000);
  const reader = await AndroidReader.over(child);
  await reader.ask('connect');
  // A wait that no screen ends within the leg: the kill meets a read under way.
  if (reading) void reader.read(9_000).catch(() => undefined);
  console.log(JSON.stringify({ adb: child.pid, reader: reader.devicePid }));
  setInterval(() => undefined, 1_000);
}

/** That process started, and heard; one that says nothing in time is killed. */
function holdHost(serial: string, hosts: Set<ChildProcess>, run: Pick<ReaderRun, 'owns'>) {
  return (reading: boolean): Promise<HeldHost> =>
    new Promise((resolve, reject) => {
      const host = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), HOLD, serial, String(reading)], { stdio: ['ignore', 'pipe', 'inherit'] });
      hosts.add(host);
      const timer = setTimeout(() => host.kill('SIGKILL'), 15_000);
      host.on('exit', () => {
        clearTimeout(timer);
        hosts.delete(host);
        reject(new Error('the host process ended before it held a reader'));
      });
      host.on('error', reject);
      let said = '';
      host.stdout.on('data', (chunk: Buffer) => {
        said += chunk.toString('utf8');
        if (!said.includes('\n')) return;
        clearTimeout(timer);
        const { adb, reader } = JSON.parse(said) as { adb: number; reader: number };
        run.owns(reader);
        resolve({ adb, reader, kill: (who) => (who === 'host' ? host.kill('SIGKILL') : killPid(adb)) });
      });
    });
}
const pidThere = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const killPid = (pid: number): void => {
  if (pidThere(pid)) process.kill(pid, 'SIGKILL');
};

// --- the run ---

async function main(): Promise<number> {
  const refused = (said: string): number => {
    console.error(`ERROR ${said} — nothing was done`);
    return STANDING_EXIT.nothingDone;
  };
  const asked = askedOf(process.argv.slice(2), process.env.ONLY);
  if (!asked.ok) return refused(asked.why);
  const exec = boundedExec(promisify(execFile), 60_000);
  const taken = serialOf(asked.serial, asked.serial === undefined ? (await exec('adb', ['devices'])).stdout : '');
  if ('why' in taken) return refused(taken.why);
  const { serial } = taken;
  const lab = (app: LabApp) => new AndroidLab(serial, { avds: LAB_AVDS, app, exec });
  const labs = { native: lab('native'), 'react-native': lab('react-native') };
  let device: string;
  try {
    device = await labs.native.describe();
    await labs['react-native'].guard();
  } catch (e) {
    return refused(why(e));
  }
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const out = asked.out ?? join(tmpdir(), `averi-reader-${process.pid}`);
  mkdirSync(out, { recursive: true });
  console.log(`${device}, ${serial}; ${out}`);

  const run = new ReaderRun((...args) => labs.native.adb(...args), (idleMs) => spawnReader(serial, REMOTE, idleMs), REMOTE);
  const hosts = new Set<ChildProcess>();
  let cleaned: Promise<string[]> | undefined;
  const cleanUp = () =>
    (cleaned ??= (async () => {
      for (const host of hosts) host.kill('SIGKILL');
      const left = await run.cleanUp();
      for (const l of Object.values(labs)) await l.close().catch((e: unknown) => left.push(`the lab app not stopped: ${why(e)}`));
      return left;
    })());
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(signal, () => {
      console.error(`${signal}: ending the readers and removing the pushed file`);
      void cleanUp().then((left) => {
        for (const l of left) console.error(l);
        process.exit(STANDING_EXIT.interrupted);
      });
    });
  }

  const lines: string[] = [];
  try {
    const jar = await buildReader(join(out, 'build'), (file, args, env) => promisify(execFile)(file, args, { env, timeout: 120_000 }));
    await run.push(jar);
    const catalog = await loadCatalog();
    const navigation = await labs.native.navigation();
    const cellsOf = (app: LabApp) => catalog.cells.filter((c) => captureRefusal(c, 'android', navigation) === undefined && labs[app].unsupported(c) === undefined).map((c) => c.id);
    const cells = { native: cellsOf('native'), 'react-native': cellsOf('react-native') };
    for (const app of LAB_APPS) {
      const there = await labs[app].adb('shell', 'pm', 'path', LAB_APP[app].package).then((r) => r.stdout.includes('package:'), () => false);
      if (!there) console.log(`${LAB_APP[app].name} is not installed: its cells will be missing`);
    }
    const subs = [...hostPaths({ repo, tmp: tmpdir(), home: homedir(), real: realpathSync }, [[out, '<out>']]), [REMOTE, '<the reader>'] as const];
    for (const leg of asked.legs) {
      const dir = join(out, leg);
      mkdirSync(dir, { recursive: true });
      const write = (file: string, text: string) => writeFileSync(join(dir, file), text);
      const from = performance.now();
      const ground: Ground = { labs, run, cells, over: () => performance.now() - from > LEGS[leg] * 1000, pause, write, hold: holdHost(serial, hosts, run), hostHas: pidThere };
      let judged: Judged;
      try {
        const reading = await LEG_RUNS[leg].run(ground);
        judged = LEG_RUNS[leg].judge(reading);
        write('answer.json', `${JSON.stringify({ leg, device, secs: Math.round((performance.now() - from) / 1000), judged, ...reading }, null, 1)}\n`);
        const kept = keepBetter(dir, join(repo, READER_RECORDS, `api${/API (\d+)/.exec(device)?.[1] ?? '-unknown'}`, leg), subs);
        if ('left' in kept) console.log(`${leg}: ${kept.left}`);
      } catch (e) {
        judged = { verdict: 'INCONCLUSIVE', why: `the leg broke off: ${why(e)}` };
      }
      lines.push(verdictLine(`a251 ${leg}`, judged.verdict, firstLineOf(judged.why)));
      console.log(`${lines.at(-1)} (${Math.round((performance.now() - from) / 1000)} s)`);
    }
  } catch (e) {
    lines.push(verdictLine('a251 run', 'INCONCLUSIVE', why(e)));
  }
  const left = await cleanUp();
  lines.push(verdictLine('a251 cleanup', left.length === 0 ? 'OK' : 'WARN', left.length === 0 ? 'no reader and no pushed file left' : firstLineOf(left.join('; '))));
  console.log([SUMMARY_MARKER, device, ...lines, `${SUMMARY_MARKER} end`].join('\n'));
  return exitOf(lines);
}

if (isMain(import.meta.url)) {
  const [flag, serial, reading] = process.argv.slice(2);
  if (flag === HOLD) await holdMain(serial, reading === 'true');
  else process.exit(await main());
}
