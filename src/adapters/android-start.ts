import { ExecError, type ExecResult } from './exec.js';

/**
 * `am start` exits 0 for a start that did not happen, so its output is read. `monkey`'s exit status is its verdict, but
 * it prints the reason on stdout, which an ExecError's message leaves out.
 */

export type StartCommand = 'am start' | 'monkey';

export interface StartRefused {
  readonly kind: 'refused';
  readonly command: StartCommand;
  readonly lines: readonly string[];
  readonly cause?: ExecError;
}

export type StartOutcome = { readonly kind: 'started' } | StartRefused;

export function startSaid(refused: StartRefused): string {
  return `${refused.command} said: ${refused.lines.join(' / ')}`;
}

export function causeOf(refused: StartRefused): ErrorOptions {
  return refused.cause ? { cause: refused.cause } : {};
}

/**
 * Column 0, case-sensitive and `\b` on purpose: a successful start echoes the intent, which may hold "Error", and a
 * lowercase `error:` is not am's.
 */
const AM_ERROR_LINE_RE = /^(?:Error\b|java\.lang\.\w+(?:Exception|Error)\b).*$/gm;

const MONKEY_DIAGNOSIS_LINE_RE = /^\*\* .*$/gm;

const STDOUT_TAIL_LINES = 3;

const READING: Record<StartCommand, { exit0IsVerdict: boolean; diagnosis: RegExp; stdoutIntoFailure: boolean }> = {
  'am start': { exit0IsVerdict: false, diagnosis: AM_ERROR_LINE_RE, stdoutIntoFailure: false },
  monkey: { exit0IsVerdict: true, diagnosis: MONKEY_DIAGNOSIS_LINE_RE, stdoutIntoFailure: true },
};

function startCommandOf(argv: readonly string[]): StartCommand | undefined {
  if (argv[0] === 'am' && argv[1] === 'start') return 'am start';
  if (argv[0] === 'monkey') return 'monkey';
  return undefined;
}

export async function runStart(
  argv: readonly string[],
  send: (argv: readonly string[]) => Promise<ExecResult>,
): Promise<StartOutcome> {
  const command = startCommandOf(argv);
  if (command === undefined) {
    throw new Error(`runStart reads \`am start\` and \`monkey\` only, not: ${argv.slice(0, 2).join(' ')}`);
  }
  const reading = READING[command];
  let output: string;
  let cause: ExecError | undefined;
  try {
    const { stdout, stderr } = await send(argv);
    if (reading.exit0IsVerdict) return { kind: 'started' };
    output = `${stdout.toString('utf8')}\n${stderr}`;
  } catch (e) {
    if (!(e instanceof ExecError) || e.timedOut) throw e;
    output = `${e.stdout.toString('utf8')}\n${e.stderr}`;
    cause = e;
  }
  const lines = output.match(reading.diagnosis);
  if (lines === null) {
    if (cause === undefined) return { kind: 'started' };
    throw reading.stdoutIntoFailure ? withStdoutTail(cause, command) : cause;
  }
  return { kind: 'refused', command, lines: lines.map((line) => line.trim()), ...(cause && { cause }) };
}

/** Exit 255 is also adb's own transport failure, so a non-zero exit with no diagnosis is no refusal. */
function withStdoutTail(error: ExecError, command: StartCommand): ExecError {
  const tail = error.stdout
    .toString('utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(-STDOUT_TAIL_LINES);
  if (tail.length === 0) return error;
  return error.withNote(`${command} printed: ${tail.join(' / ')}`);
}
