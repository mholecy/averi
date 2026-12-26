import { flowIsDestructive, flowItselfIsDestructive, stepsAreDestructive, type AveriConfig, type Step } from './config.js';

/**
 * Whether a wipe can still follow: docs/adr/0033 (the hold) and docs/adr/0030 (shared reads). The rungs are judged by
 * the transitive `flowIsDestructive`, since a `requires:` may lead into a wiping ladder.
 */
export class WipesAhead {
  /** Enclosing ladders with a wipe after their running rung. */
  private enclosing = 0;
  /** Running flows and step lists with a wipe still to come outside every ladder. */
  private later = 0;
  /** Ladders looking at the screen between rungs with a wipe among those to come. */
  private looking = 0;

  constructor(private readonly cfg: AveriConfig) {}

  noneAheadOf(rungs: readonly string[], i: number): boolean {
    return this.enclosing === 0 && !this.wipeAmong(rungs.slice(i));
  }

  noneAfterRunning(): boolean {
    return this.enclosing === 0 && this.later === 0;
  }

  isAhead(): boolean {
    return this.looking > 0 || !this.noneAfterRunning();
  }

  async lookingBefore<T>(rungs: readonly string[], i: number, fn: () => Promise<T>): Promise<T> {
    const wipe = this.wipeAmong(rungs.slice(i));
    if (wipe) this.looking++;
    try {
      return await fn();
    } finally {
      if (wipe) this.looking--;
    }
  }

  noneAfterRung(rungs: readonly string[], i: number): boolean {
    return this.later === 0 && this.noneAheadOf(rungs, i + 1);
  }

  beforeFlow<T>(name: string | undefined, fn: () => Promise<T>): Promise<T> {
    return this.before(name !== undefined && this.wipeAmong([name]), fn);
  }

  beforeStepsOf<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.before(flowItselfIsDestructive(this.cfg, name), fn);
  }

  /** `destructive: true` does not say which step cannot be undone, so every step has it ahead. */
  inFlow<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.before(this.cfg.flows[name]?.destructive === true, fn);
  }

  beforeSteps<T>(steps: Step[], fn: () => Promise<T>): Promise<T> {
    return this.before(stepsAreDestructive(steps), fn);
  }

  async running<T>(rungs: readonly string[], i: number, fn: () => Promise<T>): Promise<T> {
    const wipeAfter = this.wipeAmong(rungs.slice(i + 1));
    if (wipeAfter) this.enclosing++;
    try {
      return await fn();
    } finally {
      if (wipeAfter) this.enclosing--;
    }
  }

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
