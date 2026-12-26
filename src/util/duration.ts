import { z } from 'zod';

const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m)$/;

/** setTimeout's own limit: a longer timer fires at once. */
export const MAX_DURATION_MS = 2 ** 31 - 1;
export const MAX_DURATION_WORDS = `at most ${MAX_DURATION_MS} ms (about 24.8 days)`;

function readDuration(value: string | number): { ms: number } | { issue: string } {
  const [shown, ms] = typeof value === 'number' ? [`${value}`, numberMs(value)] : [`"${value}"`, stringMs(value)];
  if (ms === undefined) return { issue: `Invalid duration ${shown} — use e.g. 500ms, 15s, 2m` };
  return ms <= MAX_DURATION_MS ? { ms } : { issue: `Invalid duration ${shown} — ${MAX_DURATION_WORDS}` };
}

const numberMs = (value: number): number | undefined => (Number.isFinite(value) && value >= 0 ? value : undefined);

function stringMs(value: string): number | undefined {
  const m = DURATION.exec(value);
  return m ? Number(m[1]) * (m[2] === 'ms' ? 1 : m[2] === 's' ? 1000 : 60_000) : undefined;
}

export function parseDuration(value: string | number): number {
  const read = readDuration(value);
  if ('issue' in read) throw new Error(read.issue);
  return read.ms;
}

export const durationSchema: z.ZodEffects<z.ZodUnion<[z.ZodNumber, z.ZodString]>> = z
  .union([z.number(), z.string()])
  .superRefine((value, ctx) => {
    const read = readDuration(value);
    if ('issue' in read) ctx.addIssue({ code: z.ZodIssueCode.custom, message: read.issue });
  });

export const formatSeconds = (ms: number): string => `${Math.round(ms) / 1000} s`;
