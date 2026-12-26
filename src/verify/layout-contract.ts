import { z } from 'zod';
import { errorMessage } from '../util/error-message.js';

/**
 * Fields left `unknown` are validated by their comparator, whose message names the fix; typed here, a bad colour would
 * also reject a contract used for geometry alone. Unknown fields must survive a round trip.
 */

const anchorSchema = z
  .object({
    id: z.string().min(1),
    x: z.number().optional(),
    y: z.number().optional(),
    w: z.number().optional(),
    h: z.number().optional(),
    bg: z.unknown().optional(),
    bg_dark: z.unknown().optional(),
    sample: z.unknown().optional(),
    /** A placeholder's copy needs the empty state: iOS drops its node once the field is filled. */
    text: z.unknown().optional(),
    text_dynamic: z.unknown().optional(),
    /**
     * false opts out of the shape comparison. Omitting w/h does not: the row is there to catch a height nobody pinned.
     */
    aspect: z.boolean().optional(),
  })
  .passthrough();

function uniqueIds(anchors: { id: string }[], ctx: z.RefinementCtx): void {
  const first = new Map<string, number>();
  anchors.forEach(({ id }, i) => {
    const at = first.get(id);
    if (at === undefined) first.set(id, i);
    else ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, 'id'], message: `duplicate anchor id ${JSON.stringify(id)} (anchors.${at} has it)` });
  });
}

const contractSchema = z
  .object({
    screen: z.string().optional(),
    tolerance_pct: z.number().positive().optional(),
    /** CIEDE2000. */
    tolerance_de: z.unknown().optional(),
    /** Relative % of ink height. */
    tolerance_size_pct: z.unknown().optional(),
    /** A relative % of a ratio, while `tolerance_pct` is a % of screen width. */
    tolerance_aspect_pct: z.unknown().optional(),
    figma_frame_width: z.number().positive().optional(),
    anchors: z.array(anchorSchema).min(1).superRefine(uniqueIds),
  })
  .passthrough();

export type LayoutContract = z.infer<typeof contractSchema>;
export type LayoutAnchor = z.infer<typeof anchorSchema>;

export function positiveTolerance(raw: unknown, what: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new Error(`${what} must be a positive number, got ${JSON.stringify(raw)}`);
  }
  return raw;
}

/** Only a throw that opens with `prefix` is a contract problem; any other is averi's own bug and propagates. */
export function problemsThrownBy(prefix: string, checks: (() => void)[]): string[] {
  const problems: string[] = [];
  for (const check of checks) {
    try {
      check();
    } catch (e) {
      const message = errorMessage(e);
      if (!message.startsWith(prefix)) throw e;
      problems.push(message);
    }
  }
  return problems;
}

export function parseLayoutContract(jsonText: string, source = 'layout contract'): LayoutContract {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (e) {
    throw new Error(`${source}: not valid JSON — ${errorMessage(e)}`);
  }
  return checkLayoutContract(raw, source);
}

export function checkLayoutContract(raw: unknown, source = 'layout contract'): LayoutContract {
  const result = contractSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    throw new Error(`${source}: ${issues}`);
  }
  return result.data;
}
