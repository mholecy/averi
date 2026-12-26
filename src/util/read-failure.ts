import { errorMessage } from './error-message.js';

/** Without the path Node's message ends in: the sentence around this one names the file. */
const READ_FAILURES: Readonly<Record<string, string>> = {
  ENOENT: 'no such file',
  EISDIR: 'it is a directory, not a file',
  EACCES: 'permission denied',
};

export function readFailure(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code !== 'string') return errorMessage(e);
  return Object.hasOwn(READ_FAILURES, code) ? `${code} (${READ_FAILURES[code]})` : code;
}
