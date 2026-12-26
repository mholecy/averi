import { z } from 'zod';
import type { LaunchIntent, Platform, Rect } from '../adapters/types.js';
import { DEFAULT_IOS_TREE_SOURCE, IOS_TREE_SOURCE_SETTINGS, type IosTreeSourceSetting } from '../adapters/ios-node.js';
import {
  elementSpecObject,
  elementSpecSchema,
  hasSelector,
  type ElementSpec,
} from '../ui-tree/element-spec.js';
import { INTERACTIVE_ROLES } from '../ui-tree/selectors.js';
import { durationSchema } from '../util/duration.js';
import { recordRefusingProto } from '../util/record.js';
import { elementAssertSchema, type ElementAssert } from '../verify/element-assert.js';
import type { KeyboardDismissal } from '../interact/keyboard.js';
import { conditionStateRefs, type Condition } from './condition.js';
import { parseYamlText } from './yaml-text.js';

export type { Condition } from './condition.js';

interface FillSpec extends ElementSpec {
  value: string;
  clear?: boolean;
  dismissKeyboard?: boolean;
}

/**
 * The keyboard's return key submits the form, so only a named neutral element or the accessory toolbar's trailing
 * button may hide it. Entries are tried in order: docs/adr/0022.
 */
type KeyboardDismissStrategy = { tap: ElementSpec } | { accessory: true };

export function inertKeyboardDismissNote(cfg: AveriConfig): string | undefined {
  const ios = cfg.app.ios;
  if (ios?.keyboardDismiss === undefined) return undefined;
  const kind: IosTreeSourceSetting = ios.treeSource ?? DEFAULT_IOS_TREE_SOURCE;
  if (kind !== 'idb') return undefined;
  return (
    `app.ios.keyboardDismiss is set but app.ios.treeSource is ${kind}: ` +
    `the ${kind} tree marks no node as the keyboard (on iOS 27 it lists the keys, as plain buttons), so no guard hides it before a tap and the list is inert (a tap whose centre lies under its band, read by shape, is refused instead) — set treeSource: wda for it to apply`
  );
}

export interface TapSpec extends ElementSpec {
  /** Overrides the tap budget; inside `optional:` it overrides the presence window instead. */
  timeout?: string | number;
}

export interface ScrollUntilSpec {
  element: ElementSpec;
  /** Which way the CONTENT comes into view: down reveals content below. */
  direction?: 'up' | 'down' | 'left' | 'right';
  maxSwipes?: number;
  fully?: boolean;
  timeout?: string | number;
  within?: ElementSpec;
}

export type Step =
  | { launch: { clearState?: boolean; activity?: string; intent?: LaunchIntent } }
  | { tap: TapSpec }
  | { type: { value: string } }
  | {
      type_pin: {
        value: string;
        keypad?: { id_pattern?: string; text_pattern?: string };
        twice?: boolean;
      };
    }
  | { swipe: { direction: 'up' | 'down' | 'left' | 'right'; times?: number } }
  | { scroll_until: ScrollUntilSpec }
  | { fill: FillSpec }
  | { assert: ElementAssert[] }
  | { wait: { element?: ElementSpec; state?: string; timeout?: string | number } }
  | { branch: { when: Condition; do: Step[] }[] }
  | { optional: Step[] }
  | { android?: Step; ios?: Step };

const condition: z.ZodType<Condition> = z.lazy(() =>
  z
    .object({
      element: elementSpecSchema.optional(),
      absent: z.boolean().optional(),
      state: z.string().optional(),
      // An empty `all:` would hold on every screen, an empty `any:` on none.
      any: z.array(condition).min(1, 'any needs at least one condition').optional(),
      all: z.array(condition).min(1, 'all needs at least one condition').optional(),
    })
    .strict()
    .refine((c) => [c.element, c.state, c.any, c.all].filter((v) => v !== undefined).length === 1, {
      message: 'condition must have exactly one of: element, state, any, all',
    })
    .refine((c) => c.absent === undefined || c.element !== undefined, {
      message: 'absent is only valid together with element',
    }),
);

/**
 * One object, not a z.union of the two shapes: a union reports every bad entry as a bare "Invalid input", losing each
 * field's message and path.
 */
const keyboardDismissStrategy = z
  .object({
    tap: elementSpecObject
      .refine(hasSelector, { message: 'tap needs at least one of: id, text, role, label' })
      .refine((s) => s.role === undefined || !INTERACTIVE_ROLES.has(s.role), {
        message: `a keyboard dismissal must be a non-interactive element (a title, a label) — role: ${[...INTERACTIVE_ROLES].join('/')} names a control the tap would press`,
      })
      .optional(),
    accessory: z
      .literal(true, { errorMap: () => ({ message: 'accessory takes only true (the entry is opt-in; false reads like an override and would be none)' }) })
      .optional(),
  })
  .strict()
  .refine((e) => (e.tap === undefined) !== (e.accessory === undefined), {
    message: 'each entry is { tap: <element spec> } or { accessory: true }',
  })
  .transform((e): KeyboardDismissStrategy => (e.tap !== undefined ? { tap: e.tap } : { accessory: true }));

const launchIntent: z.ZodType<LaunchIntent> = z
  .object({
    action: z.string().optional(),
    data: z.string().optional(),
    mimeType: z.string().optional(),
    categories: z.array(z.string()).optional(),
    extras: recordRefusingProto(z.string()).optional(),
  })
  .strict();

const RECT_SIDES = ['x', 'y', 'width', 'height'] as const satisfies readonly (keyof Rect)[];

const WITHIN_NO_RECT = 'within takes an element spec (id, text, role, label) of the scroll view or of an element inside it, not a rect: a rect is device-specific';

const WITHIN_NO_STRING = 'within takes an element spec ({ id: … }), as the step\'s element does, not a selector string';

/** The refusal pipes, so the spec schema's "Unrecognized key(s)" is not said beside it. */
const withinSpec: z.ZodType<ElementSpec> = z
  // `any`, not `unknown`: the step's schema input must type as `Step`.
  .any()
  .superRefine((v, ctx) => {
    if (typeof v === 'string') ctx.addIssue({ code: z.ZodIssueCode.custom, message: WITHIN_NO_STRING });
    else if (typeof v === 'object' && v !== null && RECT_SIDES.some((side) => Object.hasOwn(v, side))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: WITHIN_NO_RECT });
    }
  })
  .pipe(elementSpecSchema);

const PLATFORM_KEYS = ['android', 'ios'] as const;
type PlatformKey = (typeof PLATFORM_KEYS)[number];
const isPlatformKey = (k: string): k is PlatformKey => (PLATFORM_KEYS as readonly string[]).includes(k);

const keypadPattern = (key: 'id_pattern' | 'text_pattern') =>
  z.string().refine((p) => p.includes('{digit}'), {
    message: `${key} must hold {digit}, where each digit goes — without it every digit would tap the same key`,
  });

const nestedStep: z.ZodType<Step> = z.lazy(() => step);

const STEP_KINDS = {
  launch: z
    .object({
      clearState: z.boolean().optional(),
      activity: z.string().optional(),
      intent: launchIntent.optional(),
    })
    .strict(),
  tap: elementSpecObject
    .extend({ timeout: durationSchema.optional() })
    .refine(hasSelector, { message: 'tap needs at least one of: id, text, role, label' }),
  type: z.object({ value: z.string() }).strict(),
  type_pin: z
    .object({
      value: z.string(),
      keypad: z
        .object({
          id_pattern: keypadPattern('id_pattern').optional(),
          text_pattern: keypadPattern('text_pattern').optional(),
        })
        .strict()
        .refine((k) => (k.id_pattern === undefined) !== (k.text_pattern === undefined), {
          message: 'keypad needs exactly one of: id_pattern, text_pattern',
        })
        .optional(),
      twice: z.boolean().optional(),
    })
    .strict(),
  swipe: z
    .object({
      direction: z.enum(['up', 'down', 'left', 'right']),
      times: z.number().int().min(1).optional(),
    })
    .strict(),
  scroll_until: z
    .object({
      element: elementSpecSchema,
      direction: z.enum(['up', 'down', 'left', 'right']).optional(),
      maxSwipes: z.number().int().min(1).optional(),
      fully: z.boolean().optional(),
      timeout: durationSchema.optional(),
      within: withinSpec.optional(),
    })
    .strict(),
  fill: elementSpecObject
    .extend({
      value: z.string(),
      clear: z.boolean().optional(),
      dismissKeyboard: z.boolean().optional(),
    })
    .refine(hasSelector, { message: 'fill needs at least one of: id, text, role, label' }),
  assert: z.array(elementAssertSchema).min(1),
  wait: z
    .object({
      element: elementSpecSchema.optional(),
      state: z.string().optional(),
      timeout: durationSchema.optional(),
    })
    .strict()
    .refine((w) => (w.element === undefined) !== (w.state === undefined), {
      message: 'wait needs exactly one of: element, state',
    }),
  branch: z.array(z.object({ when: condition, do: z.array(nestedStep) }).strict()).min(1),
  optional: z.array(nestedStep).min(1),
} satisfies {
  [K in Exclude<StepKind, PlatformKey>]: z.ZodType<Extract<Step, Record<K, unknown>>[K], z.ZodTypeDef, unknown>;
};

const platformOverride: z.ZodType<{ android?: Step; ios?: Step }, z.ZodTypeDef, unknown> = z
  .object({ android: nestedStep.optional(), ios: nestedStep.optional() })
  .strict();

const STEP_ONE_OF = `one of: ${Object.keys(STEP_KINDS).join(', ')}, or a platform override (android and/or ios)`;

type StepRoute =
  | { schema: z.ZodTypeAny; input: unknown; path: string[]; wrap: (data: unknown) => Step }
  | { refused: string };

const overrideRoute = (v: unknown): StepRoute => ({
  schema: platformOverride,
  input: v,
  path: [],
  wrap: (data) => data as Step,
});

function routeStep(v: unknown): StepRoute {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    return { refused: `a step is a mapping of one key, ${STEP_ONE_OF} — received ${z.getParsedType(v)}` };
  }
  const keys = Object.keys(v);
  const others = keys.filter((k) => !isPlatformKey(k));
  if (keys.length > 0 && others.length === 0) return overrideRoute(v);
  if (others.length === 1 && keys.length > 1 && !Object.hasOwn(STEP_KINDS, others[0])) {
    const odd = others[0];
    return { refused: `unknown key '${odd}' beside a platform override: a platform override takes android and/or ios` };
  }
  if (keys.length !== 1) {
    const has = keys.length === 0 ? 'none' : `${keys.length}: ${keys.join(', ')}`;
    return { refused: `a step has exactly one key, ${STEP_ONE_OF}; this one has ${has}` };
  }
  const [key] = keys;
  if (!Object.hasOwn(STEP_KINDS, key)) return { refused: `unknown step '${key}': a step is ${STEP_ONE_OF}` };
  return {
    schema: STEP_KINDS[key as keyof typeof STEP_KINDS],
    input: (v as Record<string, unknown>)[key],
    path: [key],
    wrap: (data) => ({ [key]: data }) as Step,
  };
}

/**
 * Routed by the step's one key, not a z.union: there a wrong type inside a step collapses to "Unrecognized key(s)" at
 * the step. A check over a whole step belongs in validateReferences, never in a refine here or on a container: a
 * refused step's value is z.NEVER and a refine would still be handed it.
 */
const step: z.ZodType<Step> = z
  // `any`, not `unknown`: a container's schema must type as Step[] on the way in too.
  .any()
  .transform((v: unknown, ctx): Step => {
    const route = routeStep(v);
    if ('refused' in route) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: route.refused });
      return z.NEVER;
    }
    const parsed = route.schema.safeParse(route.input);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) ctx.addIssue({ ...issue, path: [...route.path, ...issue.path] });
      return z.NEVER;
    }
    return route.wrap(parsed.data);
  });

const NAME_WITHOUT_VALUE =
  'a name here has no value (not shown: it may be part of a password) — quote a value that holds a comma, or give the name its value';

/** Copied into a null-prototype object: z.record drops an entry keyed `__proto__`. */
const credentialSet: z.ZodType<Record<string, string>> = z
  .any()
  .transform((v: unknown, ctx): Record<string, string> => {
    const parsed = z.record(z.string()).safeParse(v);
    if (!parsed.success) {
      const valueless = (issue: z.ZodIssue): boolean => issue.code === 'invalid_type' && issue.received === 'null' && issue.path.length > 0;
      const { issues } = parsed.error;
      for (const issue of issues) if (!valueless(issue)) ctx.addIssue(issue);
      if (issues.some(valueless)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: NAME_WITHOUT_VALUE });
      return z.NEVER;
    }
    return Object.assign(Object.create(null) as Record<string, string>, v as Record<string, string>);
  });

const configSchema = z
  .object({
    app: z
      .object({
        android: z
          .object({
            package: z
              .string()
              .regex(/^[A-Za-z0-9_.]+$/, 'app.android.package must be a package name (letters, digits, dot, underscore)'),
            apk: z.string().optional(),
            /**
             * Without it launch uses `monkey -c LAUNCHER`, which picks arbitrarily among several launcher activities (a
             * debug build with LeakCanary has two).
             */
            activity: z.string().optional(),
          })
          .strict()
          .optional(),
        ios: z
          .object({
            bundleId: z.string(),
            app: z.string().optional(),
            /** docs/adr/0046 */
            treeSource: z.enum(IOS_TREE_SOURCE_SETTINGS).optional(),
            /** Inert under `treeSource: idb`: idb's tree marks no node as the keyboard. */
            keyboardDismiss: z.array(keyboardDismissStrategy).min(1).optional(),
          })
          .strict()
          .optional(),
      })
      .strict(),
    credentials: credentialSet.optional(),
    environments: recordRefusingProto(z.object({ credentials: credentialSet }).strict()).optional(),
    defaultEnvironment: z.string().optional(),
    states: recordRefusingProto(
      z.object({ detect: condition, reach: z.array(z.string()).optional() }).strict(),
    ).default({}),
    flows: recordRefusingProto(
      z
        .object({
          requires: z.string().optional(),
          /**
           * For what a static walk cannot see: a logout, a one-shot SMS code, a server-side delete. Only `true`:
           * `false` on a flow that wipes would read as an override and be none.
           */
          destructive: z.literal(true).optional(),
          steps: z.array(step).min(1),
        })
        .strict(),
    ).default({}),
  })
  .strict();

export type AveriConfig = z.infer<typeof configSchema>;

export const appIdOf = (cfg: AveriConfig, platform: Platform): string | undefined => {
  const app = cfg.app[platform];
  if (app === undefined) return undefined;
  return 'package' in app ? app.package : app.bundleId;
};

export function keyboardDismissals(cfg: AveriConfig | undefined): readonly KeyboardDismissal[] | undefined {
  const configured = cfg?.app.ios?.keyboardDismiss;
  if (configured === undefined) return undefined;
  return configured.map((s): KeyboardDismissal => ('tap' in s ? { kind: 'tap', target: s.tap } : { kind: 'accessory' }));
}

export function parseConfig(yamlText: string, source = 'averi.yaml'): AveriConfig {
  const result = configSchema.safeParse(parseYamlText(yamlText, source));
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid ${source}:\n${issues}`);
  }
  validateReferences(result.data, source);
  return result.data;
}

/**
 * A mistake in the config or the environment. It aborts the reach ladder: the next rung cannot fix it and may be the
 * one that wipes the app.
 */
export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupError';
  }
}

export type NameKind = 'state' | 'flow' | 'environment';

export function namesOf(kind: NameKind, cfg: AveriConfig): Readonly<Record<string, unknown>> {
  return kind === 'state' ? cfg.states : kind === 'flow' ? cfg.flows : (cfg.environments ?? {});
}

/** The name's OWN key: `in` or an index would accept `constructor`. */
export function defines(kind: NameKind, name: string, cfg: AveriConfig): boolean {
  return Object.hasOwn(namesOf(kind, cfg), name);
}

export function unknownLine(what: string, kind: NameKind, known: string[]): string {
  return `Unknown ${what} — ${known.length === 0 ? `averi.yaml defines no ${kind}s` : `known: ${known.join(', ')}`}`;
}

export function unknownName(kind: 'state' | 'flow', name: string, cfg: AveriConfig): string {
  return unknownLine(`${kind} "${name}"`, kind, Object.keys(namesOf(kind, cfg)));
}

export function childSteps(step: Step): Step[] | undefined {
  if ('android' in step || 'ios' in step) {
    const o = step as { android?: Step; ios?: Step };
    return [o.android, o.ios].filter((v): v is Step => v !== undefined);
  }
  if ('branch' in step) return step.branch.flatMap((arm) => arm.do);
  if ('optional' in step) return step.optional;
  return undefined;
}

/**
 * Whether a re-run could do what cannot be undone, `requires:` followed. Conservative: an unknown flow or a `requires`
 * cycle counts as destructive. Do not merge with `flowItselfIsDestructive`, which words a warning and must not
 * overstate.
 */
export function flowIsDestructive(
  cfg: AveriConfig,
  name: string,
  stack: Set<string> = new Set(),
): boolean {
  const flow = cfg.flows[name];
  if (flow === undefined || stack.has(`flow:${name}`)) return true;
  if (bodyIsDestructive(flow)) return true;
  const next = new Set(stack).add(`flow:${name}`);
  return flow.requires !== undefined && stateReachIsDestructive(cfg, flow.requires, next);
}

function stateReachIsDestructive(cfg: AveriConfig, name: string, stack: Set<string>): boolean {
  if (stack.has(`state:${name}`)) return true;
  const next = new Set(stack).add(`state:${name}`);
  return (cfg.states[name]?.reach ?? []).some((flow) => flowIsDestructive(cfg, flow, next));
}

/**
 * The flow's own steps only: `requires:` is not followed, as its ladder warns before its own rungs. An unknown flow is
 * not destructive here. Both platform arms are walked, so a wipe under `android:` also warns on iOS.
 */
export function flowItselfIsDestructive(cfg: AveriConfig, name: string): boolean {
  const flow = cfg.flows[name];
  return flow !== undefined && bodyIsDestructive(flow);
}

function bodyIsDestructive(flow: AveriConfig['flows'][string]): boolean {
  return flow.destructive === true || stepsAreDestructive(flow.steps);
}

type StepKind = Step extends infer S ? (S extends unknown ? keyof S : never) : never;
/**
 * A new container goes here and in `childSteps`, never in `SAFE_LEAVES`: there a `clearState` nested in it would count
 * as safe to re-run.
 */
export type ContainerKind = 'branch' | 'optional' | PlatformKey;
const SAFE_LEAVES = {
  tap: true,
  type: true,
  type_pin: true,
  swipe: true,
  scroll_until: true,
  fill: true,
  assert: true,
  wait: true,
} as const satisfies Record<Exclude<StepKind, 'launch' | ContainerKind>, true>;

/**
 * Every safe leaf is named and anything left over is destructive, so a step kind added without a case costs a skipped
 * recovery, never a second wipe.
 */
export function stepsAreDestructive(steps: Step[]): boolean {
  return steps.some((step) => {
    if ('launch' in step) return step.launch.clearState === true;
    const children = childSteps(step);
    if (children !== undefined) return stepsAreDestructive(children);
    return !Object.keys(step).some((kind) => Object.hasOwn(SAFE_LEAVES, kind));
  });
}

function validateReferences(cfg: AveriConfig, source: string): void {
  const fail = (msg: string): never => {
    throw new Error(`Invalid ${source}: ${msg}`);
  };
  const checkCondition = (c: Condition, where: string): void => {
    const unknown = conditionStateRefs(c).find((ref) => !defines('state', ref, cfg));
    if (unknown !== undefined) fail(`${where} references unknown state "${unknown}"`);
  };
  const checkSteps = (steps: Step[], where: string): void => {
    for (const s of steps) {
      if ('wait' in s && s.wait.state !== undefined && !defines('state', s.wait.state, cfg)) {
        fail(`${where} waits for unknown state "${s.wait.state}"`);
      }
      if ('branch' in s) s.branch.forEach((arm) => checkCondition(arm.when, where));
      const children = childSteps(s);
      if (children !== undefined) checkSteps(children, where);
    }
  };
  if (cfg.defaultEnvironment !== undefined && !defines('environment', cfg.defaultEnvironment, cfg)) {
    fail(
      unknownLine(
        `environment "${cfg.defaultEnvironment}" (from defaultEnvironment)`,
        'environment',
        Object.keys(namesOf('environment', cfg)),
      ),
    );
  }
  for (const [name, state] of Object.entries(cfg.states)) {
    checkCondition(state.detect, `states.${name}.detect`);
    for (const flow of state.reach ?? []) {
      if (!defines('flow', flow, cfg)) fail(`states.${name}.reach references unknown flow "${flow}"`);
    }
  }
  for (const [name, flow] of Object.entries(cfg.flows)) {
    if (flow.requires !== undefined && !defines('state', flow.requires, cfg)) {
      fail(`flows.${name}.requires references unknown state "${flow.requires}"`);
    }
    checkSteps(flow.steps, `flows.${name}`);
  }
  rejectDetectCycles(cfg, fail);
}

/**
 * Conditions are evaluated through the named state's detect, so a cycle never finishes. A cycle through `requires:` is
 * not rejected: a mutual login/logout pair works from either of its screens, and
 * flow/engine.ts#FlowEngine.refuseReentry stops the rest.
 */
function rejectDetectCycles(cfg: AveriConfig, fail: (msg: string) => never): void {
  const cycle = findCycle(Object.keys(cfg.states), (state) => conditionStateRefs(cfg.states[state].detect));
  if (cycle !== undefined) {
    fail(
      `states.${cycle[0]}.detect refers back to itself: ${cycle.map((s) => `states.${s}`).join(' → ')} ` +
        "(a { state: … } condition is evaluated through that state's detect, so this one would never finish)",
    );
  }
}

function findCycle(roots: string[], next: (node: string) => string[]): string[] | undefined {
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (node: string): string[] | undefined => {
    const at = path.indexOf(node);
    if (at !== -1) return [...path.slice(at), node];
    if (done.has(node)) return undefined;
    path.push(node);
    for (const n of next(node)) {
      const cycle = visit(n);
      if (cycle !== undefined) return cycle;
    }
    path.pop();
    done.add(node);
    return undefined;
  };
  for (const root of roots) {
    const cycle = visit(root);
    if (cycle !== undefined) return cycle;
  }
  return undefined;
}
