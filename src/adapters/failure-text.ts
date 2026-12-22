import { escapeRegExp } from '../util/regex.js';

/** What exec knows of a failed host command: ExecError's own fields, which keep every byte for detectors and logs. */
export interface CommandFailure {
  /** The argv as shown (shownCommand): a typed text is `<typed text>` in it already, here and in ExecError.command. */
  command: string;
  exitCode: number | null;
  stderr: string;
  timedOut: boolean;
  /** The signal that ended the command (ExecError.signal); without `timedOut`, one from outside or a crash. */
  signal?: NodeJS.Signals | null;
  /** The message's last line. */
  note?: string;
  /** The message's first line, when averi knows the cause: what failed and what to do (exec.ts#ExecError.withHeadline). */
  headline?: string;
}

/** How a failed command ended, for its first line: the signal that killed it, or its exit code. */
const howItEnded = ({ exitCode, signal }: CommandFailure): string => (signal ? `killed by ${signal}` : `exit ${exitCode}`);

/** A traceback's header on its own line, behind the margin an exception group prints; the margin's width is where its lines start. */
const TRACEBACK_HEADER = /^([ |+]*)(?:Exception Group )?Traceback \(most recent call last\):$/;
/** A header behind a log prefix (`[ERROR] Traceback …`). Only a frame beneath tells it from a sentence that mentions one. */
const PREFIXED_HEADER = /\bTraceback \(most recent call last\):$/;
const FRAME = /^\s+File "/;
const isHeader = (lines: readonly string[], at: number): boolean =>
  TRACEBACK_HEADER.test(lines[at]) || (PREFIXED_HEADER.test(lines[at]) && FRAME.test(lines[at + 1]));

/** The longest exception line a reply holds, in code points: a message can carry a whole response. */
const EXCEPTION_MAX = 300;
function bounded(exception: string): string {
  const points = [...exception];
  return points.length > EXCEPTION_MAX ? `${points.slice(0, EXCEPTION_MAX).join('')}…` : exception;
}

/**
 * The exception under a traceback's header: the first line at the header's margin, frames being indented further and an
 * exception group's rules made of `+` and `-`. A line that ends at its colon takes the next line with text as its message,
 * rules skipped, when that line is indented; one that is not may be a log line, and stays out.
 */
function exceptionUnder(below: readonly string[], margin: number): string | undefined {
  const lines = below.map((line) => line.slice(margin));
  const at = lines.findIndex((line) => line !== '' && !/^[ +-]/.test(line));
  if (at === -1) return undefined;
  const exception = lines[at].trimEnd();
  if (!exception.endsWith(':')) return exception;
  const why = lines.slice(at + 1).find((line) => line.trim() !== '' && !/^\s*[+-]/.test(line));
  return why === undefined || !/^\s/.test(why) ? exception : `${exception} ${why.trim()}`;
}

/** The tool a command line runs: its first word's last path segment, and for xcrun what it runs. */
function toolOf(command: string): string {
  const [first, second] = command.split(' ');
  return first === 'xcrun' && second !== undefined ? second : first.split('/').at(-1)!;
}

/** `stderr` as an agent reads it: trimmed, or one line when it holds a Python traceback, scrubbed before it is bounded: a cut home would no longer match. */
function stderrForAgent(command: string, stderr: string, host: HostPaths): string {
  const lines = stderr.split(/\r?\n/);
  const header = lines.map((_, at) => isHeader(lines, at)).lastIndexOf(true);
  if (header === -1) return stderr.trim();
  const margin = TRACEBACK_HEADER.exec(lines[header])?.[1].length ?? 0;
  const exception = exceptionUnder(lines.slice(header + 1), margin);
  return `${toolOf(command)} crashed${exception === undefined ? '' : `: ${bounded(withoutHostPaths(exception, host))}`} (Python traceback left out: run the command by hand, with the real text and paths, to see it)`;
}

/** What stands where a typed text stood. */
const TYPED_TEXT = '<typed text>';

/**
 * A command as a failure shows it (A17, ADR 0043's amendment): exec's own join, `cmd` and its args by spaces, with
 * `<typed text>` at each index of `args` the caller declared typed (ExecOptions.typed). No argv is recognised by its
 * shape: a typing verb that declares nothing is quoted whole, so each typing call site declares its own, and the leak
 * sweep (tests/adapters/typed-text-leak.test.ts) drives every one through every way a call fails.
 */
export function shownCommand(cmd: string, args: readonly string[], typed: readonly number[] = []): string {
  return [cmd, ...shownArgs(args, typed)].join(' ');
}

/** `args` as shownCommand shows them, word by word: what a channel or a log publishes. */
export function shownArgs(args: readonly string[], typed: readonly number[]): string[] {
  return args.map((word, at) => (typed.includes(at) ? TYPED_TEXT : word));
}

/** Where a path word ends: the marks around a path in a message, whitespace. */
const STOP = String.raw`\s"'` + '`' + String.raw`()\[\],<>`;
/** Where a host path may start: a line's or word's start, after an opening mark, `=` or `file://`. So `/data/local/tmp/…`, inside a word, never matches. */
const WORD_START = String.raw`(?<=^|[\s"'` + '`' + String.raw`(\[<,=]|file://)`;
const PATH_REST = `(/[^${STOP}]*)?(?![^${STOP}])`;

/** Any macOS or Linux home at a word's start. `/Users/Shared` is nobody's home. */
const ANY_HOME = new RegExp(
  String.raw`${WORD_START}/(?:Users/(?!Shared(?![^${STOP}/]))[^${STOP}/]+|home/[^${STOP}/]+|root(?![^${STOP}/]))`,
  'g',
);
/** Folders only a host has, each reduced to a mark and the path's last word. */
const HOST_FOLDERS: readonly (readonly [RegExp, string])[] = [
  [new RegExp(String.raw`${WORD_START}/(?:private/)?(?:tmp|var/tmp|var/folders)${PATH_REST}`, 'g'), '<tmp>'],
  [new RegExp(String.raw`${WORD_START}/(?:Volumes|opt)${PATH_REST}`, 'g'), '…'],
];

/**
 * The host's own folders, as the machine says them: the home, and the temporary folder as `os.tmpdir()` gives it and as
 * it resolves (macOS's `/var/folders/…` is `/private/var/folders/…`). exec.ts#hostPaths reads them; this file reads
 * nothing, so it stays pure.
 */
export interface HostPaths {
  home: string;
  tmp: readonly string[];
}

const withoutTrailingSlashes = (folder: string): string => folder.replace(/\/+$/, '');

/** A folder of two segments or more is the user's alone, so it goes anywhere; `/tmp` or `/root` may end any device path, so it goes at a word's start. */
const startOf = (folder: string): string => (folder.split('/').length > 2 ? '' : WORD_START);

/**
 * Where an own folder ends when no path goes on under it: at the text's end or before a character outside `[\w-]`, a dot
 * only when no word character or `-` follows it (`/opt/me.` goes, `/opt/me.old` stays).
 */
const FOLDER_END = String.raw`(?![\w-]|\.[\w-])`;

function withoutOwnHome(text: string, home: string): string {
  const folder = withoutTrailingSlashes(home);
  if (!folder.startsWith('/')) return text;
  return text.replace(new RegExp(`${startOf(folder)}${escapeRegExp(folder)}${FOLDER_END}`, 'gm'), '~');
}

/** The replacer of a folder that PATH_REST ends: `mark`, and the path's last word under it when there is a path. */
const markWithLast =
  (mark: string) =>
  (_whole: string, rest: string | undefined): string => {
    const last = rest?.split('/').filter((part) => part !== '').at(-1);
    return last === undefined ? mark : `${mark}/${last}`;
  };

/** What stands for an own temporary folder and what is under it, as HOST_FOLDERS gives the known ones. */
const tmpMark = markWithLast('<tmp>');

/** The host's own temporary folders, as the rules that take them out: over the whole text, or word by word. */
interface OwnTmp {
  whole: RegExp[];
  words: RegExp[];
}

/**
 * Each own temporary folder as a rule: the folder with what stands under it, or the bare folder, which ends where the own
 * home does (FOLDER_END: `/scratch/T: denied` and `/scratch/T.` go, `/scratch/T2` and `/scratch/T.old` stay). The
 * root, a folder that is the home and one that holds it are no temporary folder: they would take the whole disk, or all of home. The longest goes first, since a resolved folder holds
 * the given one's text (`/private/var/…` holds `/var/…`). Two segments or more go over the whole text, as the home does; a
 * one-segment one (`/tmp`) goes word by word, behind the URL rule.
 */
function ownTmp({ home, tmp }: HostPaths): OwnTmp {
  const own = withoutTrailingSlashes(home);
  const folders = tmp.map(withoutTrailingSlashes).filter((folder) => folder.startsWith('/') && folder !== own && !own.startsWith(`${folder}/`));
  const rules = [...new Set(folders)]
    .sort((a, b) => b.length - a.length)
    .map((folder) => ({ folder, rule: new RegExp(`${startOf(folder)}${escapeRegExp(folder)}(?:${PATH_REST}|${FOLDER_END})`, 'gm') }));
  const whole = (folder: string): boolean => startOf(folder) === '';
  return { whole: rules.filter((r) => whole(r.folder)).map((r) => r.rule), words: rules.filter((r) => !whole(r.folder)).map((r) => r.rule) };
}

/** A word holding `scheme://` or starting `scheme:`: what looks like a path inside it is the URL's. `file:`'s is the host's. */
const URL_WORD = /(?<![a-z0-9+.-])(?!file:)[a-z][a-z0-9+.-]*:\/\/|^(?!file:)[a-z][a-z0-9+.-]*:/i;

function wordWithoutHostFolders(word: string, own: readonly RegExp[]): string {
  if (URL_WORD.test(word)) return word;
  let out = own.reduce((replaced, folder) => replaced.replace(folder, tmpMark), word).replace(ANY_HOME, '~');
  for (const [folder, mark] of HOST_FOLDERS) out = out.replace(folder, markWithLast(mark));
  return out;
}

/**
 * `text` with its host paths out: the rule of every quote of a host command's words, a reader that quotes `stderr`
 * itself included. The own temporary folder goes first, then the own home, each over the whole text, since a home may hold
 * a space (a one-segment temporary folder goes word by word, with the rules below); every other rule goes word by word.
 */
export function withoutHostPaths(text: string, host: HostPaths): string {
  const { whole, words } = ownTmp(host);
  const tmpOut = whole.reduce((out, folder) => out.replace(folder, tmpMark), text);
  return withoutOwnHome(tmpOut, host.home).replace(/\S+/g, (word) => wordWithoutHostFolders(word, words));
}

/** The longest a tool's name is read: a near-maximal argv must not make the last resort throw as well. */
const TOOL_NAME_MAX = 256;

/** The tool's name, all that `lastResortText` and `causeFirstText` read of a failure's `command` (`toolOf`, bounded). */
const toolNameOf = (command: unknown): string => toolOf(String(command).slice(0, TOOL_NAME_MAX));

/**
 * The words when commandFailureText threw: only the tool and its exit (or the signal that killed it), or the timeout, so
 * nothing it takes out can stand here; a headline is left out with the rest. It cannot throw itself, on any value: the
 * error it words must survive.
 */
export function lastResortText(failure: CommandFailure): string {
  try {
    const tool = toolNameOf(failure.command);
    return failure.timedOut ? `Command timed out: ${tool}` : `Command failed (${howItEnded(failure)}): ${tool}`;
  } catch {
    return 'Command failed';
  }
}

/**
 * The message of a failed host command (D70, ADR 0043). exec's shape, `Command failed (exit N): <argv>⏎<stderr>` (or
 * `(killed by SIGNAL)` for a command another signal ended, from outside or a crash, A93) or `Command timed out:
 * <argv>`, byte for byte, except that a Python traceback shrinks to one line and host paths leave the whole text. A
 * `headline` stands above it and a `note` beneath, under the same scrub. The argv is quoted as given: a typed text is out
 * of it already (shownCommand, A17). `host` is a parameter so this stays pure: ExecError passes the host's (HostPaths).
 */
export function commandFailureText(failure: CommandFailure, host: HostPaths): string {
  const { command, stderr, timedOut, note, headline } = failure;
  const head = headline === undefined ? '' : `${headline}\n`;
  const tail = note === undefined ? '' : `\n${note}`;
  if (timedOut) return withoutHostPaths(`${head}Command timed out: ${command}${tail}`, host);
  const said = stderrForAgent(command, stderr, host);
  return withoutHostPaths(`${head}Command failed (${howItEnded(failure)}): ${command}\n${said}${tail}`, host);
}

/** How a failed command ended, as the first line of causeFirstText says it (after the tool's name, unless stderr names it). */
const endedAs = ({ timedOut, signal, exitCode }: CommandFailure): string =>
  timedOut ? 'timed out'
  : signal ? `was killed by ${signal}`
  : exitCode === null ? 'failed'
  : `exited ${exitCode}`;

/**
 * simctl's header on a failure's first stderr line (CoreSimulator's, measured on `simctl openurl`, ADR 0043): the domain
 * and the code, and the cause on the next line. Matched whole, so a line that only mentions it is no header.
 */
const SIM_HEADER = /^An error was encountered processing the command \(domain=([^\s,()]+), code=(-?\d+)\):$/;

/**
 * The stderr line causeFirstText puts first, and the lines that stay beneath: under simctl's header (`SIM_HEADER`),
 * the next line with text, the domain and code after it in short form (`<cause> (<domain>, code N)`), header and cause
 * line out of the lines beneath (ADR 0043's A208 amendment); a header with no line after it, or any other line, as it is.
 */
function withoutSimHeader(header: string, rest: readonly string[]): { said: string; after: readonly string[] } {
  const sim = SIM_HEADER.exec(header);
  const at = rest.findIndex((line) => line.trim() !== '');
  if (sim === null || at === -1) return { said: header, after: rest };
  return { said: `${rest[at].trim()} (${sim[1]}, code ${sim[2]})`, after: rest.slice(at + 1) };
}

/**
 * A failed command's `message` (commandFailureText's, or lastResortText's) with what failed first (A166, ADR 0043's
 * amendment "What failed first"): `<tool> exited N: <stderr's first line>` — `was killed by SIGNAL`, `timed out`, or
 * `failed` with no exit — then the message's own lines, its argv first, less that stderr line. Under simctl's header, the
 * line after it is that line, with the header's domain and code (`withoutSimHeader`). A stderr that said nothing
 * (empty, or node's own `Command failed: <argv>` line in its place) gives how it ended alone. A stderr line that opens
 * with the tool's name and a space or a colon (`idb crashed: …`, `adb: device offline`) names the tool itself: the line
 * is `exited N: <stderr's first line>`, the stderr whole and the name said once. Every word but the tool's name is the
 * message's, already scrubbed, so what may ride out is what the message lets out; the name is all that is read of
 * `command` (`toolNameOf`). For a failure whose readers quote one line: exec's first line is the argv, which names the
 * command but not what failed.
 */
export function causeFirstText(failure: CommandFailure, message: string): string {
  const [commandLine, ...below] = message.split('\n');
  const tool = toolNameOf(failure.command);
  const ended = `${tool} ${endedAs(failure)}`;
  if (failure.timedOut) return [ended, commandLine, ...below].join('\n');
  const [header = '', ...rest] = below;
  const { said, after } = withoutSimHeader(header, rest);
  const cause = said.trim() === '' || said.startsWith('Command failed:') ? undefined : said;
  const first =
    cause === undefined ? ended
    : cause.startsWith(`${tool} `) || cause.startsWith(`${tool}:`) ? `${endedAs(failure)}: ${cause}`
    : `${ended}: ${cause}`;
  return [first, commandLine, ...after].join('\n');
}
