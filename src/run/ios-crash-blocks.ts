import { EXCERPT_LINES, mentionOf, SIGNATURE_CONTEXT_LINES, type CrashBlock } from './crash-block.js';

const CRASH_MESSAGES = [
  /Terminating app due to uncaught exception/,
  /NSInvalidArgumentException|NSRangeException/,
  /EXC_BAD_ACCESS|EXC_CRASH/,
  /abort\(\) called/,
  /Fatal error:/,
];
const LOG_HEADER = /^\d{4}-\d\d-\d\d [\d:.]+ \w+\s+\S.*?\[(\d+):[\da-f]+\] /;
const LAUNCHD_JOB = /\blaunchd_sim\[\d+:[\da-f]+\] \[\S+\/(?:UIKitApplication:)?([^\s/[]+)\S* \[(\d+)\]:\] (.*)/;
const PROCESS_HANDLE = /\b(?:app|osservice)<([\w.-]+)(?:\([^\s>]*\))?>:(\d+)/g;
/** Without SIGKILL and SIGTERM: averi and simctl end an app by them. */
const CRASH_EXIT = /^exited due to SIG(?:SEGV|ABRT|TRAP|BUS|ILL|FPE|SYS)\b/;

interface LogReading {
  /** By line: the index of the header line of its entry. */
  readonly entry: number[];
  /** By line: the pid that wrote its entry. */
  readonly writer: (string | undefined)[];
  readonly idByPid: Map<string, string>;
  /** By line: the pid of the app whose crash launchd reports there. */
  readonly crashExit: Map<number, string>;
}

function readLog(lines: string[], appId: string): LogReading {
  const reading: LogReading = { entry: [], writer: [], idByPid: new Map(), crashExit: new Map() };
  let entry = -1;
  let writer: string | undefined;
  lines.forEach((line, i) => {
    const pid = LOG_HEADER.exec(line)?.[1];
    if (pid !== undefined) [entry, writer] = [i, pid];
    reading.entry.push(entry);
    reading.writer.push(writer);
    for (const [, id, handled] of line.matchAll(PROCESS_HANDLE)) reading.idByPid.set(handled, id);
    const job = LAUNCHD_JOB.exec(line);
    if (job === null) return;
    const [, id, jobPid, event] = job;
    reading.idByPid.set(jobPid, id);
    if (id === appId && CRASH_EXIT.test(event)) reading.crashExit.set(i, jobPid);
  });
  return reading;
}

function linesOfWriter(from: number, { entry, writer }: LogReading): number[] {
  const at: number[] = [];
  for (let i = from; i < entry.length && i < from + EXCERPT_LINES; i++) {
    if (i >= from + SIGNATURE_CONTEXT_LINES && entry[i] !== entry[from]) break;
    if (writer[i] === writer[from]) at.push(i);
  }
  return at;
}

export function iosCrashBlocks(lines: string[], appId: string): CrashBlock[] {
  const reading = readLog(lines, appId);
  const mention = mentionOf(appId, '\\.\\w');
  const taken = new Set<number>();
  const blocks: CrashBlock[] = [];
  lines.forEach((line, i) => {
    const exited = reading.crashExit.get(i);
    if (exited !== undefined) {
      blocks.push({ at: [i], whose: 'app', crashedPid: exited, isAftermath: false });
      return;
    }
    if (taken.has(i) || !CRASH_MESSAGES.some((p) => p.test(line))) return;
    const at = linesOfWriter(i, reading);
    for (const index of at) taken.add(index);
    const writer = reading.writer[i];
    const id = writer === undefined ? undefined : reading.idByPid.get(writer);
    const named = id === undefined ? at.some((index) => mention.test(lines[index])) : id === appId;
    blocks.push({
      at,
      whose: named ? 'app' : id === undefined ? 'unnamed' : 'another',
      crashedPid: writer,
      isAftermath: false,
    });
  });
  return blocks;
}
