import type { DeviceAdapter, Platform } from '../adapters/types.js';
import { appIdOf, type AveriConfig } from '../flow/config.js';
import { errorHeadline } from '../util/error-message.js';
import { escapeRegExp } from '../util/regex.js';

const CRASH_PATTERNS: Record<Platform, RegExp[]> = {
  android: [/FATAL EXCEPTION/, /ANR in /, /Force finishing activity/, /native crash/i, /SIGSEGV|SIGABRT/],
  ios: [
    /Terminating app due to uncaught exception/,
    /NSInvalidArgumentException|NSRangeException/,
    /EXC_BAD_ACCESS|EXC_CRASH/,
    /abort\(\) called/,
    /Fatal error:/,
  ],
};

function crashBlocks(lines: string[], platform: Platform): string[][] {
  const patterns = CRASH_PATTERNS[platform];
  const blocks: string[][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (patterns.some((p) => p.test(lines[i]))) {
      blocks.push(lines.slice(i, i + 8));
      i += 7;
    }
  }
  return blocks;
}

const CRASH_REPORT = /(?:\bProcess: |\bCmdline: |>>> )([\w-]+(?:\.[\w-]+)+)/;
const SYSTEM_REPORT = /(?:\bANR in |\bForce finishing activity (?:\d+ )?(?:ActivityRecord\{\S+ \S+ )?)([\w-]+(?:\.[\w-]+)+)/;
const LOGCAT_PID = /^\S+ \S+\s+(\d+)\s+\d+ [VDIWEF] /;
const TOMBSTONE_PID = /\bpid: (\d+), tid: /;
const FATAL_SIGNAL_PROCESS = /\bFatal signal .*, pid (\d+) \((.+)\)/;
/** Of a longer process name libc's `Fatal signal` line shows the end alone. */
const LIBC_NAME_CHARS = 15;
const CODE_PATH_SUFFIX = /(\/data\/app\/(?:~~[^/]+\/)?[\w.]+)-[^/\s]*/g;

const processIn = (line: string): string | undefined => (CRASH_REPORT.exec(line) ?? SYSTEM_REPORT.exec(line))?.[1];

const logcatPid = (line: string): string | undefined => LOGCAT_PID.exec(line)?.[1];

/** Who crashed, by the pid that wrote the report (a tombstone's is its dumper's) and by the crashed pid it names. */
function reportedProcesses(lines: string[]): Map<string, string> {
  const byPid = new Map<string, string>();
  for (const line of lines) {
    const process = CRASH_REPORT.exec(line)?.[1];
    if (process === undefined) continue;
    for (const pid of [logcatPid(line), TOMBSTONE_PID.exec(line)?.[1]]) if (pid !== undefined) byPid.set(pid, process);
  }
  return byPid;
}

type Whose = 'app' | 'unnamed' | 'another';

function whoseCrash(block: string[], appId: string, platform: Platform, byPid: ReadonlyMap<string, string>): Whose {
  const writer = logcatPid(block[0]);
  const signal = FATAL_SIGNAL_PROCESS.exec(block[0]);
  const reported = [writer, signal?.[1]].flatMap((pid) => (pid === undefined ? [] : (byPid.get(pid) ?? [])));
  const named = block.flatMap((line) => processIn(line) ?? []);
  if ([...named, ...reported].includes(appId)) return 'app';
  const ofThisWriter = block.filter((line) => logcatPid(line) === writer).flatMap((line) => processIn(line) ?? []);
  // The stack of a variant (`….dev`) holds the app's own classes, so a named process goes before a mention.
  if (ofThisWriter.length > 0 || reported.length > 0) return 'another';
  if (signal?.[2] === appId.slice(-LIBC_NAME_CHARS)) return 'app';
  // A stack on Android holds the app's classes, `<package>.Main`; on iOS what follows a dot is a longer bundle id.
  const longerId = platform === 'android' ? '(?:\\.\\w+)+/' : '\\.\\w';
  const mention = new RegExp(`(?<![\\w.-])${escapeRegExp(appId)}(?![\\w-]|${longerId})`);
  return block.some((line) => mention.test(line.replace(CODE_PATH_SUFFIX, '$1'))) ? 'app' : 'unnamed';
}

const EXCERPT_LINES = 24;

/** Whole blocks in the order given while there is room, the last one cut; then in the order of the log. */
function fitted(blocks: string[][], preferred: string[][]): string[] {
  let room = EXCERPT_LINES;
  const taken = new Map<string[], string[]>();
  for (const block of preferred) {
    taken.set(block, block.slice(0, room));
    room -= taken.get(block)!.length;
  }
  return blocks.flatMap((block) => taken.get(block) ?? []);
}

function crashExcerpt(lines: string[], platform: Platform, appId: string): string {
  const blocks = crashBlocks(lines, platform);
  if (blocks.length === 0) return '(no crash signature in the last 60s of logs)';
  const byPid = reportedProcesses(lines);
  const whose = new Map(blocks.map((block) => [block, whoseCrash(block, appId, platform, byPid)]));
  const of = (wanted: Whose): string[][] => blocks.filter((block) => whose.get(block) === wanted);
  const own = of('app');
  // An unnamed block may be the app's too: iOS names the executable alone.
  const unnamed = own.flat().length < EXCERPT_LINES ? of('unnamed') : [];
  if (own.length === 0) {
    return [
      `Crash lines from the device log (none says it is ${appId}'s, may be another process):`,
      ...fitted(blocks, [...unnamed, ...of('another')]),
    ].join('\n');
  }
  const heading = unnamed.length > 0 ? "Crash excerpt (part of it names no process, so may be another's):" : 'Crash excerpt:';
  return [heading, ...fitted(blocks, [...own, ...unnamed])].join('\n');
}

export interface AppHealth {
  /** `unknown`: the device could not be asked. `unnamed`: averi.yaml names no app for the platform. */
  readonly state: 'running' | 'gone' | 'unknown' | 'unnamed';
  readonly line: string;
}

/**
 * Words every device failure into the line. Any other throw is an adapter breaking its contract and must fail the call.
 * docs/adr/0039
 */
export async function appHealth(adapter: DeviceAdapter, cfg: AveriConfig): Promise<AppHealth> {
  const appId = appIdOf(cfg, adapter.platform);
  if (appId === undefined) return { state: 'unnamed', line: '' };
  let running: boolean;
  try {
    running = await adapter.isAppRunning(appId);
  } catch (e) {
    // A device under load or unreachable is not a dead app: `false` would send the caller after a crash that never
    // happened.
    const why = errorHeadline(e);
    const check = adapter.platform === 'android'
      ? 'check `adb devices` and host load'
      : 'check `xcrun simctl list devices booted` and host load (reboot the simulator if it does not answer)';
    return {
      state: 'unknown',
      line:
        `appAlive: unknown — could not ask the device whether ${appId} runs (${why}); ` +
        `the device is unreachable or under load. NOT evidence that the app died — ${check}, then retry.`,
    };
  }
  if (running) return { state: 'running', line: 'appAlive: true' };
  const gone = `appAlive: false — ${appId} is not running!`;
  let lines: string[];
  try {
    lines = await adapter.logs(60);
  } catch (e) {
    return {
      state: 'gone',
      line: `${gone}\n(could not read the last 60s of logs: ${errorHeadline(e)}; whether it crashed is unknown)`,
    };
  }
  return { state: 'gone', line: `${gone}\n${crashExcerpt(lines, adapter.platform, appId)}` };
}
