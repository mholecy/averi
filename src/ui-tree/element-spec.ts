import { z } from 'zod';

export interface ElementSpec {
  id?: string;
  text?: string;
  role?: string;
  label?: string;
}

/** Unrefined on purpose: a refined schema has no `extend`, and step schemas extend this one. */
export const elementSpecObject = z
  .object({
    id: z.string().optional(),
    text: z.string().optional(),
    role: z.string().optional(),
    label: z.string().optional(),
  })
  .strict();

/** By field name: extended specs carry `value`, `clear` and `timeout`, which select nothing. */
export const hasSelector = (spec: ElementSpec): boolean =>
  SELECTOR_FIELDS.some((f) => spec[f] !== undefined);

export const SELECTOR_FIELDS = Object.keys(elementSpecObject.shape) as (keyof typeof elementSpecObject.shape)[];

export const selectorOnly = (payload: Record<string, unknown>): ElementSpec => {
  const spec: ElementSpec = {};
  for (const f of SELECTOR_FIELDS) if (typeof payload[f] === 'string') spec[f] = payload[f] as string;
  return spec;
};

export const elementSpecSchema: z.ZodType<ElementSpec> = elementSpecObject.refine(hasSelector, {
  message: 'element spec needs at least one of: id, text, role, label',
});

/** The selector fields alone: an extended payload's `value` may be a credential. */
export function describeElementSpec(spec: ElementSpec): string {
  const selectorFields: readonly string[] = SELECTOR_FIELDS;
  return Object.entries(spec)
    .filter(([k, v]) => selectorFields.includes(k) && v !== undefined)
    .map(([k, v]) => `${k}:${JSON.stringify(v)}`)
    .join(' ');
}
