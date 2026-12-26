import { z } from 'zod';
import { elementSpecSchema, type ElementSpec } from '../ui-tree/element-spec.js';
import { durationSchema } from '../util/duration.js';
import { regexSource } from '../util/regex.js';

export interface ElementAssert {
  element: ElementSpec;
  absent?: boolean;
  text?: string;
  match?: string;
  error?: string;
  timeout?: string | number;
}

export const elementAssertSchema: z.ZodType<ElementAssert> = z
  .object({
    element: elementSpecSchema,
    absent: z.boolean().optional(),
    text: z.string().optional(),
    match: regexSource().optional(),
    error: z.string().optional(),
    timeout: durationSchema.optional(),
  })
  .strict()
  .superRefine((a, ctx) => {
    const checks = [a.text, a.match, a.error].filter((v) => v !== undefined).length;
    const message =
      a.absent && checks > 0 ? 'absent cannot be combined with text/match/error'
      : checks > 1 ? 'an element assert checks one of text, match, error — write a separate assert for each'
      : undefined;
    if (message !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  });
