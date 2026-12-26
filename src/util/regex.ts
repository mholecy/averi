import { z } from 'zod';
import { errorMessage } from './error-message.js';
import { userRegex } from './user-regex.js';

/** `flags` must be the ones the consumer compiles with. */
export const regexSource = (flags = ''): z.ZodEffects<z.ZodString> =>
  z.string().superRefine((source, ctx) => {
    try {
      userRegex(source, flags);
    } catch (e) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `not a valid regular expression — ${errorMessage(e)}` });
    }
  });

/** For use outside a character class only. `-` stays as it is: escaped, it is a syntax error under the u flag. */
export const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
