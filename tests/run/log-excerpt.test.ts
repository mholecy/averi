import { describe, expect, it } from 'vitest';
import { formatLogExcerpt, LOG_MAX_LINES, redactedLogExcerpt } from '../../src/run/log-excerpt.js';
import { RegexTimeoutError } from '../../src/util/user-regex.js';

describe('formatLogExcerpt', () => {
  const lines = (n: number, prefix = 'line'): string[] =>
    Array.from({ length: n }, (_, i) => `${prefix} ${i}`);

  it('passes short unfiltered output through with no header', () => {
    expect(formatLogExcerpt(['a', 'b'], undefined)).toBe('a\nb');
  });

  it('reports what the grep matched, including nothing', () => {
    const out = formatLogExcerpt(['ERROR boom', 'info ok'], 'error');
    expect(out).toBe('[grep /error/i matched 1 of 2 lines]\nERROR boom');
    expect(formatLogExcerpt(['info ok'], 'crash')).toBe('[grep /crash/i matched 0 of 1 lines]');
  });

  it('keeps LOG_MAX_LINES lines when the caller names no budget', () => {
    const out = formatLogExcerpt(lines(LOG_MAX_LINES + 1), undefined).split('\n');
    expect(out[0]).toBe(`[truncated: showing last ${LOG_MAX_LINES} of ${LOG_MAX_LINES + 1} lines]`);
    expect(out).toHaveLength(LOG_MAX_LINES + 1);
  });

  it('keeps the TAIL when truncating and admits it', () => {
    const out = formatLogExcerpt(lines(5), undefined, 2).split('\n');
    expect(out[0]).toBe('[truncated: showing last 2 of 5 lines]');
    expect(out.slice(1)).toEqual(['line 3', 'line 4']);
  });

  it('counts against the filtered set, not the raw one', () => {
    const out = formatLogExcerpt([...lines(3, 'keep'), ...lines(50, 'drop')], 'keep', 2);
    expect(out).toContain('[grep /keep/i matched 3 of 53 lines]');
    expect(out).toContain('[truncated: showing last 2 of 3 lines]');
    expect(out).toContain('keep 2');
    expect(out).not.toContain('drop');
  });

  it('a grep stopped at its bound throws, naming the line, never "matched 0"', () => {
    const slow = `${'e'.repeat(30)}!`;
    expect(() => formatLogExcerpt(['ok', slow], String.raw`^(\w+\s?)+$`)).toThrow(RegexTimeoutError);
    expect(() => formatLogExcerpt(['ok', slow], String.raw`^(\w+\s?)+$`)).toThrow(JSON.stringify(slow));
  });
});

describe('redactedLogExcerpt', () => {
  const LOG = [
    'I ActivityManager: Start proc 8123:com.bank.demo/u0a190',
    'E AndroidRuntime: Process: com.bank.demo, PID: 8123',
    'I chatty: uid=1000 expire 3 lines *** end',
  ];

  it('a grep for what a credential hides reads "matched 0", so the header counts the lines the stars are in', () => {
    const secrets = { values: new Set(['demo']) };
    expect(redactedLogExcerpt(LOG, secrets, 'com\\.bank\\.demo')).toBe(
      '[*** hides configured credentials in 2 of 3 lines]\n[grep /com\\.bank\\.demo/i matched 0 of 3 lines]',
    );
    expect(redactedLogExcerpt(LOG, secrets, 'chatty')).toMatch(/^\[\*\*\* hides configured credentials in 2 of 3 lines\]\n/);
    expect(redactedLogExcerpt(LOG, { values: new Set(['Zlat0']) }, undefined)).toBe(LOG.join('\n'));
  });

  it("a grep stopped at its bound quotes a log line: where that is not redacted, the error says so", () => {
    const slow = [`${'e'.repeat(30)}!`];
    const grep = String.raw`^(\w+\s?)+$`;
    const notRedacted = '[not redacted: no averi.yaml at /p/averi.yaml]';
    expect(() => redactedLogExcerpt(slow, { notRedacted }, grep)).toThrow(RegexTimeoutError);
    expect(() => redactedLogExcerpt(slow, { notRedacted }, grep)).toThrow(`\n${notRedacted}`);
    expect(() => redactedLogExcerpt(slow, { values: new Set() }, grep)).not.toThrow('not redacted');
  });
});
