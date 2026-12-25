import { flowIsDestructive, flowItselfIsDestructive, stepsAreDestructive, type AveriConfig, type Step } from './config.js';

/**
 * "Is a wipe ahead?" for the reach ladder (docs/adr/0033-a-held-rendered-no-ends-the-second-look-before-a-cheap-rung.md).
 * The second look before a cheap rung may end on a held rendered "no" only when no wipe lies ahead: a loading screen
 * that happens to hold still must not lead to a wipe, and a wipe AFTER the cheap rung is led to as surely as one before
 * it (D2: `[dismiss_prompts, fresh_launch]` on a cold launch onto a "Loading" label — the hold would end the look,
 * the cheap rung's re-check would read the same screen as a rendered "no" and fresh_launch would wipe).
 *
 * "Ahead" is two things:
 * - in the rest of this ladder, the running rung included — TRANSITIVE (flow/config.ts#flowIsDestructive, which follows
 *   `requires:` into other ladders and calls a cycle or an unknown flow destructive), so a `requires:` into a
 *   `clearState` ladder counts. Not `flowItselfIsDestructive`: that one answers the pre-flight warning's narrower
 *   question about the rung's own steps; do not unify the two;
 * - after the running rung of every enclosing ladder: a cheap ladder entered through a rung's `requires:` (`outer:
 *   [via_inner, fresh_launch]`) would otherwise hold, fail its cheap rung on a loading screen, and hand the outer ladder
 *   the same immediate wipe. `running` keeps that count.
 *
 * A read saved asks more (`noneAfterRunning`, `noneAfterRung`;
 * docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md, amendment A247): a wipe the run
 * comes to outside the ladders counts too — the request's flow while its state is ensured (`beforeFlow`), and a flow's
 * own later steps (`beforeStepsOf`, `inFlow`, `beforeSteps`: a `branch:` arm that wipes is chosen on a look like any
 * other). The hold does not ask these: ADR 0033 weighed ladders only.
 *
 * One per engine run, like the run's other state.
 */
export class WipesAhead {
  /** How many enclosing ladders have a wipe after their running rung. */
  private enclosing = 0;
  /** How many of the flows and step lists being run have a wipe still to come outside every ladder. */
  private later = 0;
  /** How many ladders are looking at the screen between their rungs with a wipe among those to come. */
  private looking = 0;

  constructor(private readonly cfg: AveriConfig) {}

  /** No wipe in rungs[i..] (transitive) and none ahead in any enclosing ladder. */
  noneAheadOf(rungs: readonly string[], i: number): boolean {
    return this.enclosing === 0 && !this.wipeAmong(rungs.slice(i));
  }

  /** No wipe can follow what is running now: none after the running rungs, none later in the flows and the request. */
  noneAfterRunning(): boolean {
    return this.enclosing === 0 && this.later === 0;
  }

  /**
   * A wipe can follow the look being taken now, whoever would run it: what a tree read is asked `unhurried` for
   * (flow/unhurried.ts). Wider than `noneAfterRunning` by a ladder's own looks (`lookingBefore`), which take what they
   * take of a kept read by `noneAfterRung`.
   */
  isAhead(): boolean {
    return this.looking > 0 || !this.noneAfterRunning();
  }

  /** Runs fn, a ladder's look at the screen with rungs[i..] still to run. Restores on throw. */
  async lookingBefore<T>(rungs: readonly string[], i: number, fn: () => Promise<T>): Promise<T> {
    const wipe = this.wipeAmong(rungs.slice(i));
    if (wipe) this.looking++;
    try {
      return await fn();
    } finally {
      if (wipe) this.looking--;
    }
  }

  /** `noneAfterRunning`, asked between rung i, which has ended, and the rungs after it. */
  noneAfterRung(rungs: readonly string[], i: number): boolean {
    return this.later === 0 && this.noneAheadOf(rungs, i + 1);
  }

  /** Runs fn with flow `name` still to run after it, its `requires:` included (none: nothing follows). */
  beforeFlow<T>(name: string | undefined, fn: () => Promise<T>): Promise<T> {
    return this.before(name !== undefined && this.wipeAmong([name]), fn);
  }

  /** Runs fn, flow `name`'s `requires:`, with the flow's own steps still to run after it. */
  beforeStepsOf<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.before(flowItselfIsDestructive(this.cfg, name), fn);
  }

  /**
   * Runs fn, the steps of flow `name`. One marked `destructive: true` does not say which step cannot be undone, so all
   * of them have it ahead.
   */
  inFlow<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.before(this.cfg.flows[name]?.destructive === true, fn);
  }

  /** Runs fn with `steps` still to run after it. */
  beforeSteps<T>(steps: Step[], fn: () => Promise<T>): Promise<T> {
    return this.before(stepsAreDestructive(steps), fn);
  }

  /** Runs rung i through fn; every ladder entered inside fn sees rungs[i+1..]'s wipes as ahead. Restores on throw. */
  async running<T>(rungs: readonly string[], i: number, fn: () => Promise<T>): Promise<T> {
    const wipeAfter = this.wipeAmong(rungs.slice(i + 1));
    if (wipeAfter) this.enclosing++;
    try {
      return await fn();
    } finally {
      if (wipeAfter) this.enclosing--;
    }
  }

  /** Runs fn with a wipe still to come after it, or not. Restores on throw. */
  private async before<T>(wipe: boolean, fn: () => Promise<T>): Promise<T> {
    if (wipe) this.later++;
    try {
      return await fn();
    } finally {
      if (wipe) this.later--;
    }
  }

  private wipeAmong(rungs: readonly string[]): boolean {
    return rungs.some((r) => flowIsDestructive(this.cfg, r));
  }
}
