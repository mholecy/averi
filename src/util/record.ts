import { z } from 'zod';

export const PROTO_KEY_REFUSED = "__proto__ cannot be a name here (JavaScript reads it as the object's prototype); rename the key";

/**
 * z.record silently drops an own `__proto__` key. A preprocess, not a refinement: a refinement sees the output, where
 * the key is already gone.
 */
export const recordRefusingProto = <T extends z.ZodTypeAny>(
  value: T,
): z.ZodEffects<z.ZodRecord<z.ZodString, T>, Record<string, z.output<T>>, Record<string, z.input<T>>> =>
  z.preprocess((v, ctx) => {
    if (typeof v === 'object' && v !== null && Object.hasOwn(v, '__proto__')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['__proto__'], message: PROTO_KEY_REFUSED });
    }
    return v;
  }, z.record(value)) as z.ZodEffects<z.ZodRecord<z.ZodString, T>, Record<string, z.output<T>>, Record<string, z.input<T>>>;
