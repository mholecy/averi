import { escapeRegExp } from '../util/regex.js';

export interface CommandFailure {
  command: string;
  exitCode: number | null;
  stderr: string;
  timedOut: boolean;
  signal?: NodeJS.Signals | null;
  note?: string;
  headline?: string;
}

const howItEnded = ({ exitCode, signal }: CommandFailure): string => (signal ? `killed by ${signal}` : `exit ${exitCode}`);

/**
 * An exception group prints its traceback behind a margin of `|` and `+`; the margin's width is where its lines start.
 */
const TRACEBACK_HEADER = /^([ |+]*)(?:Exception Group )?Traceback \(most recent call last\):$/;
/** Only a frame beneath tells a header behind a log prefix from a sentence that mentions one. */
const PREFIXED_HEADER = /\bTraceback \(most recent call last\):$/;
const FRAME = /^\s+File "/;
const isHeader = (lines: readonly string[], at: number): boolean =>
  TRACEBACK_HEADER.test(lines[at]) || (PREFIXED_HEADER.test(lines[at]) && FRAME.test(lines[at + 1]));

const EXCEPTION_MAX = 300;
function bounded(exception: string): string {
  const points = [...exception];
  return points.length > EXCEPTION_MAX ? `${points.slice(0, EXCEPTION_MAX).join('')}…` : exception;
}

/**
 * The first line at the header's margin: frames are indented further. One that ends at its colon takes the next line as
 * its message only when that is indented; else it may be a log line.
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

function toolOf(command: string): string {
  const [first, second] = command.split(' ');
  return first === 'xcrun' && second !== undefined ? second : first.split('/').at(-1)!;
}

/** Scrubbed before it is bounded: a home cut short would no longer match. */
function stderrForAgent(command: string, stderr: string, host: HostPaths): string {
  const lines = stderr.split(/\r?\n/);
  const header = lines.map((_, at) => isHeader(lines, at)).lastIndexOf(true);
  if (header === -1) return stderr.trim();
  const margin = TRACEBACK_HEADER.exec(lines[header])?.[1].length ?? 0;
  const exception = exceptionUnder(lines.slice(header + 1), margin);
  return `${toolOf(command)} crashed${exception === undefined ? '' : `: ${bounded(withoutHostPaths(exception, host))}`} (Python traceback left out: run the command by hand, with the real text and paths, to see it)`;
}

const TYPED_TEXT = '<typed text>';

/** No typed text is recognised by its shape: each typing call declares its own (ADR 0043). */
export function shownCommand(cmd: string, args: readonly string[], typed: readonly number[] = []): string {
  return [cmd, ...shownArgs(args, typed)].join(' ');
}

export function shownArgs(args: readonly string[], typed: readonly number[]): string[] {
  return args.map((word, at) => (typed.includes(at) ? TYPED_TEXT : word));
}

const STOP = String.raw`\s"'` + '`' + String.raw`()\[\],<>`;
/** Never inside a word, so a device path like `/data/local/tmp/…` stays. */
const WORD_START = String.raw`(?<=^|[\s"'` + '`' + String.raw`(\[<,=]|file://)`;
const PATH_REST = `(/[^${STOP}]*)?(?![^${STOP}])`;

/** `/Users/Shared` is nobody's home. */
const ANY_HOME = new RegExp(
  String.raw`${WORD_START}/(?:Users/(?!Shared(?![^${STOP}/]))[^${STOP}/]+|home/[^${STOP}/]+|root(?![^${STOP}/]))`,
  'g',
);
const HOST_FOLDERS: readonly (readonly [RegExp, string])[] = [
  [new RegExp(String.raw`${WORD_START}/(?:private/)?(?:tmp|var/tmp|var/folders)${PATH_REST}`, 'g'), '<tmp>'],
  [new RegExp(String.raw`${WORD_START}/(?:Volumes|opt)${PATH_REST}`, 'g'), '…'],
];

export interface HostPaths {
  home: string;
  tmp: readonly string[];
}

const withoutTrailingSlashes = (folder: string): string => folder.replace(/\/+$/, '');

/** `/tmp` or `/root` may end a device path, so a one-segment folder is matched only at a word's start. */
const startOf = (folder: string): string => (folder.split('/').length > 2 ? '' : WORD_START);

/** `/opt/me.` ends the folder, `/opt/me.old` is another one. */
const FOLDER_END = String.raw`(?![\w-]|\.[\w-])`;

function withoutOwnHome(text: string, home: string): string {
  const folder = withoutTrailingSlashes(home);
  if (!folder.startsWith('/')) return text;
  return text.replace(new RegExp(`${startOf(folder)}${escapeRegExp(folder)}${FOLDER_END}`, 'gm'), '~');
}

const markWithLast =
  (mark: string) =>
  (_whole: string, rest: string | undefined): string => {
    const last = rest?.split('/').filter((part) => part !== '').at(-1);
    return last === undefined ? mark : `${mark}/${last}`;
  };

const tmpMark = markWithLast('<tmp>');

interface OwnTmp {
  whole: RegExp[];
  words: RegExp[];
}

/**
 * The root, the home and a folder that holds the home are no temporary folder: they would take the whole disk. The
 * longest goes first, since a resolved folder holds the given one's text.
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

/** What looks like a path inside a URL is the URL's; `file:` is the host's. */
const URL_WORD = /(?<![a-z0-9+.-])(?!file:)[a-z][a-z0-9+.-]*:\/\/|^(?!file:)[a-z][a-z0-9+.-]*:/i;

function wordWithoutHostFolders(word: string, own: readonly RegExp[]): string {
  if (URL_WORD.test(word)) return word;
  let out = own.reduce((replaced, folder) => replaced.replace(folder, tmpMark), word).replace(ANY_HOME, '~');
  for (const [folder, mark] of HOST_FOLDERS) out = out.replace(folder, markWithLast(mark));
  return out;
}

/** The own folders go over the whole text first, since a home may hold a space; the other rules go word by word. */
export function withoutHostPaths(text: string, host: HostPaths): string {
  const { whole, words } = ownTmp(host);
  const tmpOut = whole.reduce((out, folder) => out.replace(folder, tmpMark), text);
  return withoutOwnHome(tmpOut, host.home).replace(/\S+/g, (word) => wordWithoutHostFolders(word, words));
}

/** A near-maximal argv must not make the last resort throw as well. */
const TOOL_NAME_MAX = 256;

const toolNameOf = (command: unknown): string => toolOf(String(command).slice(0, TOOL_NAME_MAX));

/** Must not throw on any value: the error it words has to survive. */
export function lastResortText(failure: CommandFailure): string {
  try {
    const tool = toolNameOf(failure.command);
    return failure.timedOut ? `Command timed out: ${tool}` : `Command failed (${howItEnded(failure)}): ${tool}`;
  } catch {
    return 'Command failed';
  }
}

export function commandFailureText(failure: CommandFailure, host: HostPaths): string {
  const { command, stderr, timedOut, note, headline } = failure;
  const head = headline === undefined ? '' : `${headline}\n`;
  const tail = note === undefined ? '' : `\n${note}`;
  if (timedOut) return withoutHostPaths(`${head}Command timed out: ${command}${tail}`, host);
  const said = stderrForAgent(command, stderr, host);
  return withoutHostPaths(`${head}Command failed (${howItEnded(failure)}): ${command}\n${said}${tail}`, host);
}

const endedAs = ({ timedOut, signal, exitCode }: CommandFailure): string =>
  timedOut ? 'timed out'
  : signal ? `was killed by ${signal}`
  : exitCode === null ? 'failed'
  : `exited ${exitCode}`;

/** CoreSimulator puts the cause on the line after this header. */
const SIM_HEADER = /^An error was encountered processing the command \(domain=([^\s,()]+), code=(-?\d+)\):$/;

function withoutSimHeader(header: string, rest: readonly string[]): { said: string; after: readonly string[] } {
  const sim = SIM_HEADER.exec(header);
  const at = rest.findIndex((line) => line.trim() !== '');
  if (sim === null || at === -1) return { said: header, after: rest };
  return { said: `${rest[at].trim()} (${sim[1]}, code ${sim[2]})`, after: rest.slice(at + 1) };
}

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
