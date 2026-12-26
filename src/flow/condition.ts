import type { DeviceScreen, UiNode } from '../adapters/types.js';
import { describeElementSpec, type ElementSpec } from '../ui-tree/element-spec.js';
import { ScreenSizeUnread } from '../ui-tree/miss.js';
import { screenSizeFor } from '../ui-tree/read-tree.js';
import { findBySpec } from '../ui-tree/selectors.js';
import { absenceVerdict, presenceVerdict, type Verdict } from '../ui-tree/verdict.js';

/**
 * Three-valued (Kleene): `unknown` means the tree is bare and cannot decide. Never treat it as `yes`: an `absent: true`
 * condition would then hold on a cold launch's empty tree.
 */

export interface Condition {
  element?: ElementSpec;
  absent?: boolean;
  state?: string;
  any?: Condition[];
  all?: Condition[];
}

export interface ConditionContext {
  detectOf(state: string): Condition;
  viewport(opts?: { fresh?: boolean }): Promise<DeviceScreen>;
}

/** Throws a `ScreenSizeUnread` when only a size that could not be read leaves it undecided. */
export async function evaluateCondition(cond: Condition, tree: UiNode, ctx: ConditionContext): Promise<Verdict> {
  let judged = await judge(cond, tree, { detectOf: ctx.detectOf, viewport: () => screenSizeFor(ctx.viewport) });
  if (judged.verdict === 'yes' && judged.offScreen === true) {
    // The held size is stale after a fold or `wm size`.
    let again: Promise<DeviceScreen> | undefined;
    judged = await judge(cond, tree, { detectOf: ctx.detectOf, viewport: () => (again ??= screenSizeFor(ctx.viewport, { fresh: true })) });
  }
  if (judged.verdict === 'unknown' && judged.unsized !== undefined) throw judged.unsized;
  return judged.verdict;
}

interface Judged {
  verdict: Verdict;
  /** Where the verdict is `yes`: nodes were found, and it holds because they lie off the screen. */
  offScreen?: boolean;
  unsized?: ScreenSizeUnread;
}

async function judge(cond: Condition, tree: UiNode, ctx: ConditionContext): Promise<Judged> {
  if (cond.element) {
    const found = findBySpec(tree, cond.element);
    if (!cond.absent) return { verdict: presenceVerdict(found, tree) };
    try {
      return { verdict: absenceVerdict(found, await ctx.viewport(), tree), offScreen: found.length > 0 };
    } catch (e) {
      if (e instanceof ScreenSizeUnread) return { verdict: 'unknown', unsized: e };
      throw e;
    }
  }
  if (cond.state !== undefined) return judge(ctx.detectOf(cond.state), tree, ctx);
  if (cond.any) return combine(cond.any, 'yes', tree, ctx);
  if (cond.all) return combine(cond.all, 'no', tree, ctx);
  return { verdict: 'no' };
}

async function combine(arms: Condition[], decisive: 'yes' | 'no', tree: UiNode, ctx: ConditionContext): Promise<Judged> {
  let unknown = false;
  let offScreen = false;
  let unsized: ScreenSizeUnread | undefined;
  for (const arm of arms) {
    const judged = await judge(arm, tree, ctx);
    if (judged.verdict === decisive) return judged;
    if (judged.verdict === 'unknown') unknown = true;
    offScreen ||= judged.offScreen === true;
    unsized ??= judged.unsized;
  }
  return { verdict: unknown ? 'unknown' : decisive === 'yes' ? 'no' : 'yes', offScreen, ...(unsized !== undefined && { unsized }) };
}

export function describeCondition(cond: Condition): string {
  if (cond.element) return `element ${describeElementSpec(cond.element)}${cond.absent === true ? ' absent' : ''}`;
  if (cond.state) return `state ${cond.state}`;
  if (cond.any) return `any(${cond.any.map(describeCondition).join(', ')})`;
  if (cond.all) return `all(${cond.all.map(describeCondition).join(', ')})`;
  return '(empty)';
}

export function conditionStateRefs(c: Condition): string[] {
  return [
    ...(c.state !== undefined ? [c.state] : []),
    ...[...(c.any ?? []), ...(c.all ?? [])].flatMap(conditionStateRefs),
  ];
}

/**
 * A `yes` that rests on an absence must not be reused from an earlier read: a late prompt may have appeared since. ADR
 * 0030.
 */
export function asksAbsence(c: Condition, detectOf: (state: string) => Condition): boolean {
  if (c.element !== undefined) return c.absent === true;
  if (c.state !== undefined) return asksAbsence(detectOf(c.state), detectOf);
  return [...(c.any ?? []), ...(c.all ?? [])].some((arm) => asksAbsence(arm, detectOf));
}
