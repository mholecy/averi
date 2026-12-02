import { describe, expect, it } from 'vitest';
import { readFailure } from '../../src/util/read-failure.js';

const failed = (code: string | undefined, message = 'raw message'): Error =>
  Object.assign(new Error(message), code === undefined ? {} : { code });

describe('readFailure — why a file read failed, without the path', () => {
  it('a known code: the code and its plain words', () => {
    expect(readFailure(failed('ENOENT'))).toBe('ENOENT (no such file)');
    expect(readFailure(failed('EISDIR'))).toBe('EISDIR (it is a directory, not a file)');
    expect(readFailure(failed('EACCES'))).toBe('EACCES (permission denied)');
  });

  it('another code: the code alone, never the message that names the path', () => {
    expect(readFailure(failed('EMFILE', "EMFILE: too many open files, open '/p'"))).toBe('EMFILE');
    // a code an object inherits is a code like any other, not a word
    expect(readFailure(failed('constructor'))).toBe('constructor');
  });

  it('no code: the whole message, or what was thrown', () => {
    expect(readFailure(failed(undefined, 'boom'))).toBe('boom');
    expect(readFailure('plain')).toBe('plain');
    expect(readFailure(undefined)).toBe('undefined');
  });
});
