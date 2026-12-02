import { errorMessage } from './error-message.js';

/**
 * Why a file read failed, WITHOUT the path: Node's message ends in
 * `, open '<path>'` (or, for a folder at the path, names no file at all), and
 * the sentence around it names the file itself — printing it twice made the
 * one line an agent has to act on harder to read. The system's code is kept
 * (it is what a search finds), with the plain words for the common ones; an
 * error with no code keeps its whole message. A util leaf, so the contract
 * read (run/verify.ts) and the project files (flow/load.ts) word a failure
 * alike.
 */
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
