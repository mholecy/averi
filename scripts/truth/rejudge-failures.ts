/** Imports nothing, so that the batch layer does not reach live-cases.ts through it. */

export const FAILURES_SUFFIX = '.rejudge.json';

export const failuresJson = (failures: readonly string[]): string => `${JSON.stringify({ failures })}\n`;

/** Fail closed: undefined for any text that is not the shape, never "no failure". */
export function failuresOf(text: string | undefined): string[] | undefined {
  let v: unknown;
  try {
    v = JSON.parse(String(text));
  } catch {
    return undefined;
  }
  const failures = (v as { failures?: unknown } | null)?.failures;
  return Array.isArray(failures) && failures.every((f) => typeof f === 'string') ? failures : undefined;
}
