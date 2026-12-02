import { z } from 'zod';

/** What a record refuses a `__proto__` key with: the issue's path names where it stands. */
export const PROTO_KEY_REFUSED = "__proto__ cannot be a name here (JavaScript reads it as the object's prototype); rename the key";

/**
 * `z.record(value)` that refuses a key named `__proto__` instead of dropping it. YAML and JSON both parse
 * `__proto__:` into an own key, but z.record builds its result in a plain object and leaves that entry out, so a
 * state, flow, environment or intent extra declared under the name would vanish without a word. The raw input is
 * looked at before z.record parses it, and the key is an issue of its own at `[…path, '__proto__']`; the entries
 * are still judged by z.record, so a wrong value beside it is said too.
 *
 * A preprocess, not a pipe or a refinement: a refinement sees z.record's output, where the key is already gone, and
 * the tools/list JSON schema of a preprocess is its inner record's, so an MCP argument built from it lists as
 * `z.record(value)` would. flow/config.ts#credentialSet keeps the key instead (a credential name is the user's
 * secret's name, read into a null-prototype object); every other record refuses it here.
 *
 * A util leaf, as util/regex.ts#regexSource is, because the records live in more than one layer: averi.yaml's
 * (flow/config.ts) and launch_app's intent extras (mcp/tools.ts).
 *
 * Typed with the record as its input, as z.record is: a preprocess's input is `unknown`, which would keep a schema
 * built from it (flow/config.ts#launchIntent) from being typed `z.ZodType<LaunchIntent>`.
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
