import { EXCERPT_LINES, mentionOf, SIGNATURE_CONTEXT_LINES, type CrashBlock, type Whose } from './crash-block.js';

const CRASH_MESSAGES = [
  /Terminating app due to uncaught exception/,
  /NSInvalidArgumentException|NSRangeException/,
  /EXC_BAD_ACCESS|EXC_CRASH/,
  /abort\(\) called/,
  /Fatal error:/,
];
const LOG_HEADER = /^\d{4}-\d\d-\d\d [\d:.]+ \w+\s+\S.*?\[(\d+):[\da-f]+\] /;
const LAUNCHD_JOB = /\blaunchd_sim\[\d+:[\da-f]+\] \[(\S{1,512}) \[(\d{1,10})\]:\] (.*)/;
const PROCESS_HANDLE = /\b(?:app|osservice)<([\w.-]{1,255})(?:\([^\s>]{0,64}\))?>:(\d{1,10})/g;
/** Without SIGKILL and SIGTERM: averi and simctl end an app by them. */
const CRASH_EXIT = /^exited due to SIG(?:SEGV|ABRT|TRAP|BUS|ILL|FPE|SYS)\b/;

interface LogLine {
  readonly entryStart: number;
  readonly writerPid: string | undefined;
  readonly exitedAppPid: string | undefined;
}

interface LogReading {
  readonly read: LogLine[];
  readonly idByPid: Map<string, string>;
}

const idOfJob = (label: string): string =>
  label.slice(label.lastIndexOf('/') + 1).replace(/^UIKitApplication:/, '').split('[')[0];

function readLog(lines: string[], appId: string): LogReading {
  const idByPid = new Map<string, string>();
  let entryStart = -1;
  let writerPid: string | undefined;
  const read = lines.map((line, i): LogLine => {
    const pid = LOG_HEADER.exec(line)?.[1];
    if (pid !== undefined) [entryStart, writerPid] = [i, pid];
    for (const [, id, handled] of line.matchAll(PROCESS_HANDLE)) idByPid.set(handled, id);
    const [, label, jobPid, event] = LAUNCHD_JOB.exec(line) ?? [];
    if (label !== undefined) idByPid.set(jobPid, idOfJob(label));
    const isAppCrash = label !== undefined && idOfJob(label) === appId && CRASH_EXIT.test(event);
    return { entryStart, writerPid, exitedAppPid: isAppCrash ? jobPid : undefined };
  });
  return { read, idByPid };
}

function linesOfWriter(from: number, read: LogLine[]): number[] {
  const { entryStart, writerPid } = read[from];
  const indices: number[] = [];
  for (let i = from; i < read.length && i < from + EXCERPT_LINES; i++) {
    if (i >= from + SIGNATURE_CONTEXT_LINES && read[i].entryStart !== entryStart) break;
    if (read[i].writerPid === writerPid) indices.push(i);
  }
  return indices;
}

export function iosCrashBlocks(lines: string[], appId: string): CrashBlock[] {
  const { read, idByPid } = readLog(lines, appId);
  const mention = mentionOf(appId, '\\.\\w');
  const whoseMessage = (writerPid: string | undefined, block: number[]): Whose => {
    const id = writerPid === undefined ? undefined : idByPid.get(writerPid);
    if (id !== undefined) return id === appId ? 'app' : 'another';
    return block.some((i) => mention.test(lines[i])) ? 'app' : 'unnamed';
  };
  const taken = new Set<number>();
  const blocks: CrashBlock[] = [];
  read.forEach(({ writerPid, exitedAppPid }, i) => {
    if (exitedAppPid !== undefined) {
      blocks.push({ lineIndices: [i], whose: 'app', crashedPid: exitedAppPid, isLaunchdsReport: true });
      return;
    }
    if (taken.has(i) || !CRASH_MESSAGES.some((p) => p.test(lines[i]))) return;
    const lineIndices = linesOfWriter(i, read);
    for (const index of lineIndices) taken.add(index);
    blocks.push({ lineIndices, whose: whoseMessage(writerPid, lineIndices), crashedPid: writerPid });
  });
  return blocks;
}
