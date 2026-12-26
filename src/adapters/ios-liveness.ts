/**
 * A simulator app is a macOS process, so the host's pgrep can answer.
 * docs/adr/0039-ios-liveness-asks-the-hosts-process-list.md
 */
import { ExecError } from './exec.js';
import { withoutHostPaths, type HostPaths } from './failure-text.js';
import type { AppBinary } from './simctl-appinfo.js';
import { errorHeadline } from '../util/error-message.js';

/**
 * Undefined for a path outside this simulator's app containers: a system app's path is the same on every simulator of
 * the runtime, so the host's list cannot tell which one runs it. Compared without case, as APFS does.
 * Not anchored at the start: argv[0] may differ from the path in a prefix.
 */
export function hostProcessPattern(info: AppBinary, udid: string): string | undefined {
  const { path, executable } = info;
  if (path === undefined || executable === undefined || executable === '') return undefined;
  const containers = `/${udid}/data/Containers/Bundle/Application/`.toLowerCase();
  if (!path.toLowerCase().includes(containers)) return undefined;
  return `${ereEscape(path)}/${ereEscape(executable)}( |$)`;
}

/**
 * POSIX ERE, not a JS RegExp: a backslash before an ordinary character is undefined there, so
 * util/regex.ts#escapeRegExp is kept apart.
 */
function ereEscape(text: string): string {
  return text.replace(/[\\.[\]()*+?{}|^$]/g, '\\$&');
}

/**
 * pgrep exits 1 for no match, 2 for a usage or pattern error, 3 when it cannot read the process list (as in the Claude
 * Code sandbox).
 */
export function pgrepVerdict(error: unknown): 'yes' | 'no' | 'no-answer' | 'unreadable' {
  if (error === undefined) return 'yes';
  if (!(error instanceof ExecError)) return 'unreadable';
  if (error.didNotAnswer) return 'no-answer';
  return error.exitCode === 1 ? 'no' : 'unreadable';
}

/**
 * Not the error's message: its head is the whole command line. exec puts node's "Command failed:" line in an empty
 * stderr, so that line is dropped.
 */
export function pgrepReason(error: unknown, host: HostPaths): string {
  if (!(error instanceof ExecError)) return errorHeadline(error);
  const last = error.stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('Command failed:'))
    .at(-1);
  const line = last === undefined ? undefined : withoutHostPaths(last, host);
  const ended = error.timedOut
    ? 'pgrep timed out'
    : error.signal !== null
      ? `pgrep was killed by ${error.signal}`
      : error.exitCode === null
        ? undefined
        : `exit ${error.exitCode}`;
  if (ended === undefined) return line ?? 'no exit code';
  return line === undefined ? ended : `${ended}: ${line}`;
}
