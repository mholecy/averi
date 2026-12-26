import type { Platform } from '../adapters/types.js';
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

function ofSignalled(name: string, appId: string): Whose {
  if (name === appId.slice(-LIBC_NAME_CHARS)) return 'app';
  // A second process of the app is `<package>:push`: its cut name may keep too little of the package to tell.
  const [ofPackage, second] = name.split(':');
  return second !== undefined && appId.endsWith(ofPackage) ? 'unnamed' : 'another';
}

function whoseCrash(block: string[], appId: string, platform: Platform, byPid: ReadonlyMap<string, string>): Whose {
  const writer = logcatPid(block[0]);
  const signal = FATAL_SIGNAL_PROCESS.exec(block[0]);
  const reported = [writer, signal?.[1]].flatMap((pid) => (pid === undefined ? [] : (byPid.get(pid) ?? [])));
  const named = block.flatMap((line) => processIn(line) ?? []);
  if ([...named, ...reported].includes(appId)) return 'app';
  const ofThisWriter = block.filter((line) => logcatPid(line) === writer).flatMap((line) => processIn(line) ?? []);
  // The stack of a variant (`….dev`) holds the app's own classes, so a named process goes before a mention.
  if (ofThisWriter.length > 0 || reported.length > 0) return 'another';
  if (signal !== null) return ofSignalled(signal[2], appId);
  // A stack on Android holds the app's classes, `<package>.Main`; on iOS what follows a dot is a longer bundle id.
  const longerId = platform === 'android' ? '(?:\\.\\w+)+/' : '\\.\\w';
  const mention = new RegExp(`(?<![\\w.-])${escapeRegExp(appId)}(?![\\w-]|${longerId})`);
  return block.some((line) => mention.test(line.replace(CODE_PATH_SUFFIX, '$1'))) ? 'app' : 'unnamed';
}

const EXCERPT_LINES = 24;

function fittedInLogOrder(blocks: string[][], preferred: string[][]): string[] {
  let room = EXCERPT_LINES;
  const taken = new Map<string[], string[]>();
  for (const block of preferred) {
    taken.set(block, block.slice(0, room));
    room -= taken.get(block)!.length;
  }
  return blocks.flatMap((block) => taken.get(block) ?? []);
}

export interface CrashExcerpt {
  heading: string;
  lines: string[];
}

export function crashExcerpt(lines: string[], platform: Platform, appId: string): CrashExcerpt {
  const blocks = crashBlocks(lines, platform);
  if (blocks.length === 0) return { heading: '(no crash signature in the last 60s of logs)', lines: [] };
  const byPid = reportedProcesses(lines);
  const whose = new Map(blocks.map((block) => [block, whoseCrash(block, appId, platform, byPid)]));
  const of = (wanted: Whose): string[][] => blocks.filter((block) => whose.get(block) === wanted);
  const own = of('app');
  // An unnamed block may be the app's too: iOS names the executable alone.
  const unnamed = own.flat().length < EXCERPT_LINES ? of('unnamed') : [];
  if (own.length === 0) {
    return {
      heading: `Crash lines from the device log (none says it is ${appId}'s, may be another process):`,
      lines: fittedInLogOrder(blocks, [...unnamed, ...of('another')]),
    };
  }
  const heading = unnamed.length > 0 ? "Crash excerpt (part of it does not name the app, so may be another's):" : 'Crash excerpt:';
  return { heading, lines: fittedInLogOrder(blocks, [...own, ...unnamed]) };
}
