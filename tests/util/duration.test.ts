import { describe, expect, it } from 'vitest';
import { durationSchema, formatSeconds, MAX_DURATION_MS, parseDuration } from '../../src/util/duration.js';

describe('parseDuration', () => {
  it('parses ms, s, m and passes numbers through', () => {
    expect(parseDuration(250)).toBe(250);
    expect(parseDuration(0)).toBe(0);
    expect(parseDuration('500ms')).toBe(500);
    expect(parseDuration('15s')).toBe(15_000);
    expect(parseDuration('1.5s')).toBe(1_500);
    expect(parseDuration('2m')).toBe(120_000);
  });

  it('rejects garbage', () => {
    expect(() => parseDuration('soon')).toThrow('Invalid duration "soon" — use e.g. 500ms, 15s, 2m');
  });

  // A19: a number is ms, and a negative or non-finite one is no duration — refused, not turned into a budget that
  // expires before the first read or never.
  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('rejects the number %s', (n) => {
    expect(() => parseDuration(n)).toThrow(`Invalid duration ${n} — use e.g. 500ms, 15s, 2m`);
  });

  // The bound and why it is one: util/duration.ts#MAX_DURATION_MS.
  it('takes 2³¹−1 ms, written either way', () => {
    expect(parseDuration(MAX_DURATION_MS)).toBe(2_147_483_647);
    expect(parseDuration('2147483647ms')).toBe(2_147_483_647);
  });

  it.each([
    [2_147_483_648, 'Invalid duration 2147483648 — at most 2147483647 ms (about 24.8 days)'],
    ['2147483648ms', 'Invalid duration "2147483648ms" — at most 2147483647 ms (about 24.8 days)'],
    ['35792m', 'Invalid duration "35792m" — at most 2147483647 ms (about 24.8 days)'],
  ])('rejects %s, past 2³¹−1 ms', (v, message) => {
    expect(() => parseDuration(v)).toThrow(message);
  });

  it('rejects a string of digits that reads as Infinity', () => {
    const endless = `${'9'.repeat(400)}s`;
    expect(Number(endless.slice(0, -1))).toBe(Number.POSITIVE_INFINITY);
    expect(() => parseDuration(endless)).toThrow(`Invalid duration "${endless}" — at most 2147483647 ms (about 24.8 days)`);
  });
});

describe('durationSchema — the one duration every timeout field parses with', () => {
  it.each([0, 250, '500ms', '15s', '2m'])('accepts %s and keeps it as written', (v) => {
    expect(durationSchema.parse(v)).toBe(v);
  });

  it.each([
    ['5 sec', 'Invalid duration "5 sec" — use e.g. 500ms, 15s, 2m'],
    ['', 'Invalid duration "" — use e.g. 500ms, 15s, 2m'],
    ['-5s', 'Invalid duration "-5s" — use e.g. 500ms, 15s, 2m'],
    [-5, 'Invalid duration -5 — use e.g. 500ms, 15s, 2m'],
    [Number.POSITIVE_INFINITY, 'Invalid duration Infinity — use e.g. 500ms, 15s, 2m'],
    ['2592000s', 'Invalid duration "2592000s" — at most 2147483647 ms (about 24.8 days)'],
  ])('refuses %j with parseDuration\'s own message', (v, message) => {
    const r = durationSchema.safeParse(v);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toEqual([message]);
  });

  // NaN is refused by zod's number type before the duration check sees it (a YAML `.nan`): refused all the same.
  it.each([true, null, Number.NaN])('a value that is no number or string (%s) is refused as a type error', (v) => {
    const r = durationSchema.safeParse(v);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message).join()).not.toMatch(/Invalid duration/);
  });
});

describe('formatSeconds — ms said as seconds', () => {
  it('a whole-ms budget is said as it is: "5 s", "0.4 s", "0.04 s"', () => {
    expect([5_000, 400, 40, 3_000].map(formatSeconds)).toEqual(['5 s', '0.4 s', '0.04 s', '3 s']);
  });

  it('a time measured on the elapsed clock (util/clock.ts#monotonicNow, in fractions of a millisecond) is said to the whole millisecond', () => {
    expect(formatSeconds(843.2123449998999)).toBe('0.843 s');
    expect(formatSeconds(1_499.5)).toBe('1.5 s');
  });
});
