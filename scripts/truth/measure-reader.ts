import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { hostPaths } from '../release/clean-log.js';
import { isMain } from '../is-main.js';
import { READER_JAR_BASE64 } from '../../src/adapters/android-reader-jar.js';
import { QUIET_MS, READER_PROCESS, ReaderFailure, spawnReader, type TreeRead } from '../../src/adapters/android-reader-protocol.js';
import { MeasuredReader, boundedExec, boundsOf, compareTrees, detachedExec, ReaderRun, treeText, type Comparison } from './android-reader.js';
import { RN_APK_PATH } from './batch/android-rn.js';
import { STANDING_EXIT } from './batch/standing.js';
import { failsIn, firstLineOf, messageOf, parseVerdictLine, SUMMARY_MARKER, verdictLine, type Verdict } from './batch/words.js';
import { captureRefusal, loadCatalog } from './catalog.js';
import { adbSaid, AndroidLab, APK_PATH, LAB_APP, LAB_AVDS, pause, type Exec } from './lab-device.js';
import { centreOf, rawNode } from './measure-android.js';
import { keepBetter } from './measure-records.js';
import { LAB_APPS, labId, type LabApp, type LabState } from './schema.js';

/**
 * The shipped Android reader (ADR 0050, src/adapters/android-reader-jar.ts) on a running lab emulator: does it replace
 * `uiautomator dump`, safely? One command, run by the owner with the emulator up and both lab apps on it:
 *
 *   npm run truth:measure:android-reader -- --serial <lab emulator> [--out <dir>]
 *
 * `ONLY=trees,stale` runs those legs. Each leg is bounded, keeps its answer.json in `--out` and in the repo under
 * READER_RECORDS, and gets one line of the SUMMARY; the go rule is the section "A251" of
 * docs/plans/2026-10-30-performance-backlog.md. It starts, restarts and wipes no device, installs no app, touches the
 * screen only by lab-device.ts#AndroidLab, and leaves no reader and no pushed file behind, on a Ctrl-C too. It says so
 * when the device's accessibility settings are not what they were, and puts none back.
 * emulator-5554 is taken only when `--serial` names it: it may be somebody's.
 *
 * Exit 0: every leg PASSed; 1 a FAIL; 2 refused; 3 a leg could not tell, or a WARN; 130 interrupted.
 */
export const READER_RECORDS = 'docs/truth/live-records/android-reader';
const REMOTE = '/data/local/tmp/averi-reader-measured.jar';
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
  verdict: Extract<Verdict, 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'WARN'>;
  why: string;
}

const dumpOf = async (lab: LegLab): Promise<string> => (await lab.adb('exec-out', 'uiautomator', 'dump', '/dev/tty')).stdout;
const why = (e: unknown): string => firstLineOf(e instanceof ReaderFailure ? e.message : messageOf(e));

/** `work` with a reader that is ended whatever it does. */
async function withReader<T>(g: Pick<Ground, 'run'>, work: (r: MeasuredReader) => Promise<T>, idleMs?: number): Promise<T> {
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
/** The dumps, dearer: on a quiet screen, a cell, and after a tap. */
const DUMPED = 5;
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
    await timed(`quiet ${cell}`, 'dump', dumped, DUMPED);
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
  }, DUMPED);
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
  return judge(worst > GO.walkMs ? 1 : 0, rs.length, 5 * TIMED + 3 * DUMPED, said, missing);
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
        // Taken, no tree read: just after a connection an app may not have handed its window over.
        await r.ask('connect');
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
  const told = async (r: MeasuredReader): Promise<{ kind: string; said: string }> =>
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
  return judge(bad.length, held.length + free.length, 4, `${held.filter((r) => r.kind === 'busy').length} of ${held.length} refusals said another process holds UiAutomation, not which; once it let go: ${free[0]?.kind ?? 'not asked'}; during a dump: ${during}${bad.length === 0 ? '' : ` (${bad[0].kind}: ${bad[0].said})`}`, missing);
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
      /** The app's word on where its view is; undefined when it was not read, or on a cell with no view. */
      const offsetNow = async (): Promise<number | undefined> => {
        for (let tries = 0; m.view !== undefined && tries < 3; tries++) {
          const at = (await lab.state())?.offsets?.[m.view];
          if (at !== undefined) return at;
          await g.pause(100);
        }
        return undefined;
      };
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
          const offset = await offsetNow();
          await g.pause(REST_MS);
          const rest = await r.read(0);
          const restOffset = await offsetNow();
          s = (await lab.state()) ?? s;
          const seenMoving = boundsOf(early.xml) !== boundsOf(rest.xml);
          const unread = m.view !== undefined && (offset === undefined || restOffset === undefined);
          const wrong = boundsOf(settled.xml) !== boundsOf(rest.xml) || (!unread && offset !== restOffset);
          if (unread) {
            missing.push(`${m.cell}: the offset of ${m.view} was not read in trial ${i + 1}`);
            if (!wrong) continue;
          }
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
/** No go rule asks it, so a difference is no FAIL; it is no PASS either, and every cell that has one is named. */
function judgeHeld({ readings, missing }: Reading): Judged {
  const rs = readings as { cell: string; equal: boolean; framesSame: boolean }[];
  const off = rs.filter((r) => !r.equal || !r.framesSame);
  const said = `launched while held, ${off.length} of ${rs.length} cells differ from a launch without`;
  if (off.length === 0) return judge(0, rs.length, HELD_CELLS.length, said, missing);
  return { verdict: 'WARN', why: `${said}: ${off.map((r) => r.cell).join(', ')}${missing.length === 0 ? '' : `; ${missing.length} not read, first: ${missing[0]}`}` };
}

// --- trees: the reader's tree is the dump's, on every lab cell ---

/** One launch of a cell under a held reader, its tree against the dump taken once the reader had let go. */
interface Attempt extends Comparison {
  /** The connection the read came by: the one that held before the launch, or there is no attempt. */
  connection: number;
  /** Whether a tree was read by it before the launch, so that its cache had an old one to keep. */
  primed: boolean;
  /** After a difference: whether two dumps in a row differ as well. Nothing else excuses it. */
  dumpsDiffer?: boolean;
}

/** A held cell's last phase (fixtures/apps/cells/held.json), waited for by the app's own word; any other cell is there. */
async function atLastPhase(g: Ground, lab: LegLab, launched: LabState): Promise<void> {
  const phased = (s: LabState | undefined) => (s?.events ?? []).filter((e) => e.kind === 'phase');
  if (phased(launched).length === 0) return;
  for (let waited = 0; waited < 15_000; waited += 250) {
    if (phased(await lab.state()).some((e) => e.tag === 'welcome')) return;
    await g.pause(250);
  }
  throw new Error('the app did not reach its last phase within 15 s');
}

/**
 * The reader holds through each launch, as a server's would, and the tree judged is read by that same connection: a new
 * one has an empty cache and would hide a stale tree. The dump can only follow, for it needs the reader to have let go;
 * so a difference is a FAIL unless a second dump differs from the first, a cell that changes by itself, and then
 * another launch under a held reader decides. A cell excused twice is not proven.
 */
async function trees(g: Ground): Promise<Reading> {
  const readings: unknown[] = [];
  const missing: string[] = [];
  await withReader(g, async (r) => {
    const attempt = async (lab: LegLab, cell: string): Promise<{ told: Attempt; dump: string; read: string }> => {
      const holding = Number((await r.ask('connect')).facts.connection);
      const primed = await r.read(0).then(() => true, () => false);
      await atLastPhase(g, lab, await lab.launch(cell));
      const { xml: read, connection } = await r.read();
      if (connection !== holding) throw new Error(`read by connection ${connection}, the launch was held by ${holding}`);
      await r.release();
      const dump = await dumpOf(lab);
      const compared = compareTrees(dump, read);
      const told = { connection, primed, ...compared };
      return { told: compared.equal ? told : { ...told, dumpsDiffer: !compareTrees(dump, await dumpOf(lab)).equal }, dump, read };
    };
    for (const app of LAB_APPS) {
      for (const cell of g.cells[app]) {
        if (g.over()) {
          missing.push(`${cell}: past the leg's bound`);
          continue;
        }
        const attempts: Attempt[] = [];
        try {
          do {
            const { told, dump, read } = await attempt(g.labs[app], cell);
            attempts.push(told);
            if (told.equal) continue;
            g.write(`${cell}.${attempts.length}.dump.xml`, dump);
            g.write(`${cell}.${attempts.length}.reader.xml`, read);
          } while (attempts.at(-1)!.dumpsDiffer === true && attempts.length < 2);
          const { equal, verbatim, dumpsDiffer } = attempts.at(-1)!;
          if (dumpsDiffer === true) missing.push(`${cell}: its dumps differ between themselves, at two launches (${attempts.at(-1)!.differences[0]})`);
          else readings.push({ cell, app, equal, verbatim, attempts });
        } catch (e) {
          missing.push(`${cell}: ${why(e)}`);
        }
      }
    }
  });
  return { readings, missing };
}
function judgeTrees({ readings, missing }: Reading): Judged {
  const rs = readings as { cell: string; equal: boolean; verbatim: boolean; attempts: { primed: boolean }[] }[];
  const off = rs.filter((r) => !r.equal);
  const twice = rs.filter((r) => r.equal && r.attempts.length > 1);
  const unprimed = rs.filter((r) => r.attempts.at(-1)?.primed !== true).length;
  const said = [
    `${rs.length - off.length} of ${rs.length} cells the same as averi reads them, ${rs.filter((r) => r.verbatim).length} character for character, by a reader that held through the launch`,
    ...(off.length === 0 ? [] : [`differ: ${off.map((r) => r.cell).join(', ')}`]),
    ...(twice.length === 0 ? [] : [`on a second launch, two dumps having differed: ${twice.map((r) => r.cell).join(', ')}`]),
    ...(unprimed === 0 ? [] : [`${unprimed} with no tree read before the launch`]),
  ].join('; ');
  return judge(off.length, rs.length, rs.length + missing.length, said, rs.length === 0 && missing.length === 0 ? ['no cell of the catalog'] : missing);
}

export const LEG_RUNS: Record<Leg, { run(g: Ground): Promise<Reading>; judge(r: Reading): Judged; scope?: string }> = {
  connect: { run: connect, judge: judgeConnect },
  timing: { run: timing, judge: judgeTiming },
  release: { run: release, judge: judgeRelease },
  killed: { run: killed, judge: judgeKilled },
  holder: { run: holder, judge: judgeHolder },
  stale: { run: stale, judge: judgeStale, scope: `native lab app only: ${CHANGED.map((c) => c.cell).join(', ')}; no React Native text was changed` },
  settles: { run: settles, judge: judgeSettles, scope: `native lab app only: ${MOTIONS.map((m) => m.cell).join(', ')}; no React Native screen was moved` },
  held: { run: held, judge: judgeHeld },
  trees: { run: trees, judge: judgeTrees },
};

/** The run's exit code from its verdict lines (batch/standing.ts#STANDING_EXIT). */
export function exitOf(lines: readonly string[]): number {
  if (lines.some(failsIn)) return STANDING_EXIT.failed;
  const told = lines.map((l) => parseVerdictLine(l)?.verdict);
  return told.length > 0 && told.every((v) => v === 'PASS' || v === 'OK') ? STANDING_EXIT.ok : STANDING_EXIT.unproven;
}

// --- the host process that holds a reader, to be killed ---

const HOLD = '--hold-for-the-killed-leg';
async function holdMain(serial: string, reading: boolean): Promise<void> {
  const child = spawnReader(serial, REMOTE, 60_000);
  const reader = await MeasuredReader.over(child);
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

// --- before and after the legs ---

const APKS: Record<LabApp, string> = { native: APK_PATH, 'react-native': RN_APK_PATH };
/** The lab apps the legs drive. */
export const appsOf = (legs: readonly Leg[]): readonly LabApp[] => LAB_APPS.filter((app) => app === 'native' || legs.includes('trees') || legs.includes('held'));
/** Why the legs cannot start for a lab app: each a line with the command that installs it. */
export async function appsMissing(apps: readonly LabApp[], serial: string, pathOf: (pkg: string) => Promise<string>, built: (apk: string) => boolean): Promise<string[]> {
  const whys: string[] = [];
  for (const app of apps) {
    const { name, package: pkg } = LAB_APP[app];
    // `pm path` exits 1 and says nothing of a package that is not there; whatever else failed says something.
    const there = await pathOf(pkg).then((out) => out.includes('package:'), (e: { code?: unknown; stderr?: unknown }) => (e.code === 1 && e.stderr === '' ? false : adbSaid(e)));
    if (typeof there === 'string') whys.push(`whether ${name} is installed is not known: ${there}`);
    else if (!there) whys.push(`${name} is not installed: adb -s ${serial} install -r ${APKS[app]}${built(APKS[app]) ? '' : ' (not built in this checkout: run it in the one that built it)'}`);
  }
  return whys;
}

const SETTINGS = ['accessibility_enabled', 'enabled_accessibility_services'] as const;
/** The device's accessibility settings; one that was not read is left out. */
export type AccessibilitySettings = Partial<Record<(typeof SETTINGS)[number], string>>;
export async function settingsOf(get: (key: string) => Promise<string>): Promise<AccessibilitySettings> {
  const read: AccessibilitySettings = {};
  for (const key of SETTINGS) await get(key).then((v) => (read[key] = v.trim()), () => undefined);
  return read;
}
export function settingsLine(before: AccessibilitySettings, after: AccessibilitySettings): string {
  const off = SETTINGS.flatMap((key) => {
    const [was, is] = [before[key], after[key]];
    if (was === undefined || is === undefined) return [`${key} not compared (${was === undefined ? 'before' : 'after'}: not read)`];
    // Never set and off are one: Android writes 0 when the last UiAutomation lets go.
    if (key === 'accessibility_enabled' && [was, is].every((v) => v === 'null' || v === '0')) return [];
    return was === is ? [] : [`${key} was ${was}, is ${is}`];
  });
  return verdictLine('a251 accessibility settings', off.length === 0 ? 'OK' : 'WARN', off.length === 0 ? 'as before the run' : firstLineOf(off.join('; ')));
}

/** The first signal cleans up and exits; the handler stays, so that a second one ends neither. */
export function onInterrupt(proc: { on(signal: string, heard: () => void): unknown }, cleanUp: () => Promise<unknown>, exit: (code: number) => void, say: (line: string) => void, doing = 'ending the readers and removing the pushed file'): void {
  let heard = false;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    proc.on(signal, () => {
      say(heard ? `${signal}: still cleaning up` : `${signal}: ${doing}`);
      if (heard) return;
      heard = true;
      void cleanUp().finally(() => exit(STANDING_EXIT.interrupted));
    });
  }
}

// --- the run ---

async function main(): Promise<number> {
  const refused = (said: string): number => {
    console.error(`ERROR ${said} — nothing was done`);
    return STANDING_EXIT.nothingDone;
  };
  const asked = askedOf(process.argv.slice(2), process.env.ONLY);
  if (!asked.ok) return refused(asked.why);
  let ending = false;
  let interrupted = false;
  const [during, atEnd] = [boundedExec(promisify(execFile), 60_000), detachedExec(20_000)];
  const exec: Exec = (file, args) => (ending ? atEnd : during)(file, args);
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
  const absent = await appsMissing(appsOf(asked.legs), serial, async (pkg) => (await labs.native.adb('shell', 'pm', 'path', pkg)).stdout, (apk) => existsSync(join(repo, apk)));
  if (absent.length > 0) return refused(absent.join('; '));
  const settings = () => settingsOf(async (key) => (await labs.native.adb('shell', 'settings', 'get', 'secure', key)).stdout);
  const before = await settings();
  const out = asked.out ?? join(tmpdir(), `averi-reader-${process.pid}`);
  mkdirSync(out, { recursive: true });
  console.log(`${device}, ${serial}; ${out}`);

  const run = new ReaderRun((...args) => labs.native.adb(...args), (idleMs) => spawnReader(serial, REMOTE, idleMs), REMOTE);
  const hosts = new Set<ChildProcess>();
  let cleaned: Promise<string[]> | undefined;
  /** Everything ended and removed, once, whoever asks; the lines that say so. */
  const cleanUp = () =>
    (cleaned ??= (async () => {
      ending = true;
      for (const host of hosts) host.kill('SIGKILL');
      const left = await run.cleanUp();
      for (const l of Object.values(labs)) await l.close().catch((e: unknown) => left.push(`the lab app not stopped: ${why(e)}`));
      // The system writes the settings a moment after UiAutomation was let go.
      let after = await settings();
      for (let tries = 0; tries < 4 && settingsLine(before, after).includes(' was '); tries++) {
        await pause(500);
        after = await settings();
      }
      return [
        verdictLine('a251 cleanup', left.length === 0 ? 'OK' : 'WARN', left.length === 0 ? 'no reader and no pushed file left' : firstLineOf(left.join('; '))),
        settingsLine(before, after),
      ];
    })());
  const stop = async () => {
    interrupted = true;
    console.error((await cleanUp()).join('\n'));
  };
  onInterrupt(process, stop, (code) => process.exit(code), (line) => console.error(line));

  const lines: string[] = [];
  try {
    const jar = join(out, 'averi-reader.jar');
    writeFileSync(jar, Buffer.from(READER_JAR_BASE64, 'base64'));
    await run.push(jar);
    const catalog = await loadCatalog();
    const navigation = await labs.native.navigation();
    const cellsOf = (app: LabApp) => catalog.cells.filter((c) => captureRefusal(c, 'android', navigation) === undefined && labs[app].unsupported(c) === undefined).map((c) => c.id);
    const cells = { native: cellsOf('native'), 'react-native': cellsOf('react-native') };
    const subs = [...hostPaths({ repo, tmp: tmpdir(), home: homedir(), real: realpathSync }, [[out, '<out>']]), [REMOTE, '<the reader>'] as const];
    for (const leg of asked.legs) {
      if (interrupted) break;
      const dir = join(out, leg);
      mkdirSync(dir, { recursive: true });
      const write = (file: string, text: string) => writeFileSync(join(dir, file), text);
      const from = performance.now();
      const ground: Ground = { labs, run, cells, over: () => performance.now() - from > LEGS[leg] * 1000, pause, write, hold: holdHost(serial, hosts, run), hostHas: pidThere };
      let judged: Judged;
      try {
        const reading = await LEG_RUNS[leg].run(ground);
        // What an interrupt cut short is no record.
        if (interrupted) break;
        judged = LEG_RUNS[leg].judge(reading);
        write('answer.json', `${JSON.stringify({ leg, device, secs: Math.round((performance.now() - from) / 1000), judged, ...(LEG_RUNS[leg].scope !== undefined && { scope: LEG_RUNS[leg].scope }), ...reading }, null, 1)}\n`);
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
  lines.push(...(await cleanUp()));
  if (interrupted) return STANDING_EXIT.interrupted;
  console.log([SUMMARY_MARKER, device, ...lines, `${SUMMARY_MARKER} end`].join('\n'));
  return exitOf(lines);
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const [flag, serial, reading] = args;
  if (flag === HOLD) await holdMain(serial, reading === 'true');
  else process.exit(await main());
}
