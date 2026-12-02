import { z } from 'zod';

/**
 * Timeouts are written the way a human would in averi.yaml ("15s") and the way
 * a caller would in a tool argument (a number of ms). One parser for both,
 * owned here because several layers read one, and none of them owns the
 * notion of a duration.
 */

const DURATION = /^(\d+(?:\.\d+)?)(ms|s|m)$/;

/**
 * The longest duration, 2³¹−1 ms (about 24.8 days, setTimeout's own limit). A budget past it is a typo; a string of
 * digits too long for a double reads as Infinity, a deadline ui-tree/read-tree.ts#pollTree never reaches, so the call
 * would poll until cancelled.
 */
export const MAX_DURATION_MS = 2 ** 31 - 1;
/** How a refusal past MAX_DURATION_MS says the bound, its scale beside the number. */
export const MAX_DURATION_WORDS = `at most ${MAX_DURATION_MS} ms (about 24.8 days)`;

/**
 * A duration read: its ms, or why it is no duration — one reading, so parseDuration throws and durationSchema
 * refuses in the same words. A number is ms as it is; a negative or non-finite one is no duration, and neither is one
 * past MAX_DURATION_MS, a string's Infinity among them.
 */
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

/**
 * "15s" | "500ms" | "2m" | number(ms) → ms. Every value that reaches it from averi.yaml or a tool argument passed
 * durationSchema, so there it cannot throw.
 */
export function parseDuration(value: string | number): number {
  const read = readDuration(value);
  if ('issue' in read) throw new Error(read.issue);
  return read.ms;
}

/**
 * The one schema of a duration field. A value parseDuration would refuse is refused here, with its message, so
 * averi.yaml fails at load naming the field (`flows.f.steps.0.wait.timeout: Invalid duration "5 sec" — …`) and a tool
 * call fails before a device is bound — never a plain Error mid-flow, which a reach rung would escalate past and an
 * `optional:` would log as skipped. The value is kept as written, not turned into ms: the spec types stay
 * `string | number` for the code and tests that build specs directly, and each consumer converts with parseDuration,
 * which a value that passed here cannot make throw — util/regex.ts#regexSource's shape.
 */
export const durationSchema: z.ZodEffects<z.ZodUnion<[z.ZodNumber, z.ZodString]>> = z
  .union([z.number(), z.string()])
  .superRefine((value, ctx) => {
    const read = readDuration(value);
    if ('issue' in read) ctx.addIssue({ code: z.ZodIssueCode.custom, message: read.issue });
  });

/**
 * ms → "N s", the way a tool description or a message quotes a budget
 * ("5 s", "0.4 s"). The inverse direction of parseDuration for the one
 * place a default is SHOWN rather than read: the MCP tool descriptions cite
 * each module's exported default through it, so the number an agent reads
 * has the module's constant as its one owner. A time measured on the elapsed
 * clock (util/clock.ts#monotonicNow) comes in fractions of a millisecond —
 * verify/pixel-poll.ts's slowest round, the flow engine's held-still time —
 * and is said to the whole millisecond; a whole-ms input is said as it is.
 */
export const formatSeconds = (ms: number): string => `${Math.round(ms) / 1000} s`;
