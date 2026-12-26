import { describe, expect, it } from 'vitest';
import { endingWith, errorAfterHeadline, errorHeadline } from '../../src/util/error-message.js';

describe('errorHeadline', () => {
  it('is the first line of an Error message, the lines beneath it dropped', () => {
    expect(errorHeadline(new Error('Command failed (exit 1): idb screenshot\nstderr line\nmore'))).toBe('Command failed (exit 1): idb screenshot');
  });

  it('is the whole message when it has one line, and empty when the message is', () => {
    expect(errorHeadline(new Error('one line'))).toBe('one line');
    expect(errorHeadline(new Error(''))).toBe('');
  });

  it('reads a thrown value that is no Error as its string', () => {
    expect(errorHeadline('plain\nstring')).toBe('plain');
    expect(errorHeadline(42)).toBe('42');
    expect(errorHeadline(undefined)).toBe('undefined');
    expect(errorHeadline({ toString: () => 'custom\nrest' })).toBe('custom');
  });
});

describe('errorAfterHeadline', () => {
  it('is the lines beneath the headline, each trimmed, the empty ones dropped, as one line', () => {
    expect(errorAfterHeadline(new Error('cause\n  Reconnect it:\n\n   adb reconnect  '))).toBe('Reconnect it: adb reconnect');
  });

  it('is undefined when there are none, or only blank ones', () => {
    expect(errorAfterHeadline(new Error('cause'))).toBeUndefined();
    expect(errorAfterHeadline(new Error('cause\n  \n'))).toBeUndefined();
  });
});

describe('endingWith', () => {
  it('the same error, the line its message\'s last, in the header of its stack too', () => {
    const e = new RangeError('cause\nadvice');
    const frames = e.stack!.slice(e.stack!.indexOf('\n    at '));
    expect(endingWith(e, "costs $& and $'")).toBe(e);
    expect(e.message).toBe("cause\nadvice\ncosts $& and $'");
    expect(e.stack).toBe(`RangeError: ${e.message}${frames}`);
  });

  it('an error with no stack: its message all the same', () => {
    const e = new Error('cause');
    e.stack = undefined;
    expect((endingWith(e, 'line') as Error).message).toBe('cause\nline');
    expect(e.stack).toBeUndefined();
  });

  it('a thrown value that is no Error, as it is', () => {
    expect(endingWith('plain', 'line')).toBe('plain');
  });

  it('an error that cannot be changed is returned as it is, not replaced by a TypeError', () => {
    const e = Object.freeze(new Error('cause'));
    expect(endingWith(e, 'line')).toBe(e);
    expect(e.message).toBe('cause');
  });
});
