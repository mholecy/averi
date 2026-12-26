import type { DeviceScreen, UiNode } from '../adapters/types.js';
import { describeElementSpec, type ElementSpec } from '../ui-tree/element-spec.js';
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

export async function evaluateCondition(cond: Condition, tree: UiNode, ctx: ConditionContext): Promise<Verdict> {
  let passedOffScreen = false;
  const verdict = await judge(cond, tree, { ...ctx, onOffScreenPass: () => (passedOffScreen = true) });
  if (verdict !== 'yes' || !passedOffScreen) return verdict;
  // The held size is stale after a fold or `wm size`.
  const screen = await ctx.viewport({ fresh: true });
  return judge(cond, tree, { ...ctx, viewport: async () => screen });
}

interface JudgeContext extends ConditionContext {
  /** Called when an absence holds only because the nodes found lie off the screen. */
  onOffScreenPass?(): void;
}

async function judge(cond: Condition, tree: UiNode, ctx: JudgeContext): Promise<Verdict> {
  if (cond.element) {
    const found = findBySpec(tree, cond.element);
    if (!cond.absent) return presenceVerdict(found, tree);
    const verdict = absenceVerdict(found, await ctx.viewport(), tree);
    if (verdict === 'yes' && found.length > 0) ctx.onOffScreenPass?.();
    return verdict;
  }
  if (cond.state !== undefined) return judge(ctx.detectOf(cond.state), tree, ctx);
  if (cond.any) return combine(cond.any, 'yes', tree, ctx);
  if (cond.all) return combine(cond.all, 'no', tree, ctx);
  return 'no';
}

async function combine(arms: Condition[], decisive: 'yes' | 'no', tree: UiNode, ctx: JudgeContext): Promise<Verdict> {
  let unknown = false;
  for (const arm of arms) {
    const v = await judge(arm, tree, ctx);
    if (v === decisive) return decisive;
    if (v === 'unknown') unknown = true;
  }
  return unknown ? 'unknown' : decisive === 'yes' ? 'no' : 'yes';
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
