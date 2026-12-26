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
  .refine(
    (a) => !(a.absent && (a.text !== undefined || a.match !== undefined || a.error !== undefined)),
    { message: 'absent cannot be combined with text/match/error' },
  );
