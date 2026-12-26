import { mentionOf, SIGNATURE_CONTEXT_LINES, type CrashBlock, type Whose } from './crash-block.js';

const FORCE_FINISHING = /Force finishing activity/;
const ANR = /ANR in /;
const SIGNATURES = [/FATAL EXCEPTION/, ANR, FORCE_FINISHING, /native crash/i, /SIGSEGV|SIGABRT/, /\bsignal \d+ \(SIG/];
const ANR_PID = /: PID: (\d+)\s*$/;
const CRASH_REPORT = /(?:\bProcess: |\bCmdline: |>>> )([\w-]+(?:\.[\w-]+)+)/;
const SYSTEM_REPORT = /(?:\bANR in |\bForce finishing activity (?:\d+ )?(?:ActivityRecord\{\S+ \S+ )?)([\w-]+(?:\.[\w-]+)+)/;
const LOGCAT_PID = /^\S+ \S+\s+(\d+)\s+\d+ [VDIWEF] /;
const TOMBSTONE_LINE = /^\S+ \S+\s+(\d+)\s+\d+ F DEBUG\s*: ?(.*)/;
const TOMBSTONE_PID = /\bpid: (\d+), tid: /;
const TOMBSTONE_SIGNAL = /^signal \d+ /;
const TOMBSTONE_HEAD_END = /^\s+\w+\s+[\da-f]{8,16}\b|^\d+ total frames|^backtrace:/;
const TOMBSTONE_FRAME = /^\s*#\d+ pc /;
const TOMBSTONE_HEAD_LINES = 4;
/** With libc's lines before it and the activity finished after it, a native crash fills the excerpt. */
const TOMBSTONE_LINES = 12;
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

function ofSignalled(name: string, appId: string): Whose {
  if (name === appId.slice(-LIBC_NAME_CHARS)) return 'app';
  // A second process of the app is `<package>:push`: its cut name may keep too little of the package to tell.
  const [ofPackage, second] = name.split(':');
  return second !== undefined && appId.endsWith(ofPackage) ? 'unnamed' : 'another';
}

function whoseCrash(block: string[], appId: string, byPid: ReadonlyMap<string, string>): Whose {
  const writer = logcatPid(block[0]);
  const signal = FATAL_SIGNAL_PROCESS.exec(block[0]);
  const reported = [writer, signal?.[1]].flatMap((pid) => (pid === undefined ? [] : (byPid.get(pid) ?? [])));
  const named = block.flatMap((line) => processIn(line) ?? []);
  if ([...named, ...reported].includes(appId)) return 'app';
  const ofThisWriter = block.filter((line) => logcatPid(line) === writer).flatMap((line) => processIn(line) ?? []);
  // The stack of a variant (`….dev`) holds the app's own classes, so a named process goes before a mention.
  if (ofThisWriter.length > 0 || reported.length > 0) return 'another';
  if (signal !== null) return ofSignalled(signal[2], appId);
  // A stack holds the app's classes, `<package>.Main`.
  const mention = mentionOf(appId, '(?:\\.\\w+)+/');
  return block.some((line) => mention.test(line.replace(CODE_PATH_SUFFIX, '$1'))) ? 'app' : 'unnamed';
}

interface TombstoneLine {
  readonly at: number;
  readonly text: string;
}

function tombstonesByDumper(lines: string[]): Map<string, TombstoneLine[]> {
  const byDumper = new Map<string, TombstoneLine[]>();
  lines.forEach((line, at) => {
    const parts = TOMBSTONE_LINE.exec(line);
    if (parts === null) return;
    const [, dumper, text] = parts;
    const tombstone = byDumper.get(dumper);
    if (tombstone === undefined) byDumper.set(dumper, [{ at, text }]);
    else tombstone.push({ at, text });
  });
  return byDumper;
}

function tellingLines(tombstone: TombstoneLine[]): number[] {
  const signal = tombstone.findIndex(({ text }) => TOMBSTONE_SIGNAL.test(text));
  const fromSignal = signal === -1 ? [] : tombstone.slice(signal);
  const headEnd = fromSignal.findIndex(({ text }) => TOMBSTONE_HEAD_END.test(text));
  const head = fromSignal.slice(0, headEnd === -1 ? undefined : headEnd).slice(0, TOMBSTONE_HEAD_LINES);
  const backtrace = tombstone.filter(({ text }) => text.startsWith('backtrace:') || TOMBSTONE_FRAME.test(text));
  return [...head, ...backtrace].slice(0, TOMBSTONE_LINES).map(({ at }) => at);
}

/** An ANR and a finished activity are written by system_server, so their writer is not who crashed. */
function crashedPidAt(i: number, lines: string[]): string | undefined {
  const writer = logcatPid(lines[i]);
  if (FORCE_FINISHING.test(lines[i])) return undefined;
  if (!ANR.test(lines[i])) return FATAL_SIGNAL_PROCESS.exec(lines[i])?.[1] ?? writer;
  const report = lines.slice(i + 1, i + SIGNATURE_CONTEXT_LINES).filter((line) => logcatPid(line) === writer);
  return report.flatMap((line) => ANR_PID.exec(line)?.[1] ?? [])[0];
}

export function androidCrashBlocks(lines: string[], appId: string): CrashBlock[] {
  const byPid = reportedProcesses(lines);
  const blockOf = (lineIndices: number[], crashedPid: string | undefined): CrashBlock => ({
    lineIndices,
    whose: whoseCrash(lineIndices.map((i) => lines[i]), appId, byPid),
    crashedPid,
    isAftermath: FORCE_FINISHING.test(lines[lineIndices[0]]),
  });
  const blocks: CrashBlock[] = [];
  const inTombstone = new Set<number>();
  for (const [dumper, tombstone] of tombstonesByDumper(lines)) {
    const telling = tellingLines(tombstone);
    if (telling.length === 0) continue;
    for (const line of tombstone) inTombstone.add(line.at);
    const crashedPid = tombstone.flatMap(({ text }) => TOMBSTONE_PID.exec(text)?.[1] ?? [])[0];
    blocks.push(blockOf(telling, crashedPid ?? dumper));
  }
  const isSignature = (i: number): boolean => !inTombstone.has(i) && SIGNATURES.some((p) => p.test(lines[i]));
  let i = 0;
  while (i < lines.length) {
    if (!isSignature(i)) {
      i++;
      continue;
    }
    const crashedPid = crashedPidAt(i, lines);
    const startsAnotherCrash = (at: number): boolean => {
      const pid = isSignature(at) ? crashedPidAt(at, lines) : undefined;
      return pid !== undefined && pid !== crashedPid;
    };
    let end = i + 1;
    while (end < lines.length && end < i + SIGNATURE_CONTEXT_LINES && !startsAnotherCrash(end)) end++;
    const window = Array.from({ length: end - i }, (_, offset) => i + offset);
    blocks.push(blockOf(window.filter((at) => !inTombstone.has(at)), crashedPid));
    i = end;
  }
  return blocks.sort((a, b) => a.lineIndices[0] - b.lineIndices[0]);
}
