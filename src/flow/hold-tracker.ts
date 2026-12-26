import type { UiNode } from '../adapters/types.js';
import { showsProgress, treeFingerprint } from '../ui-tree/screen-identity.js';
import { isBareTreeMemo } from '../ui-tree/verdict.js';

export interface HoldTracker {
  /**
   * How long the tree has held, once at least `holdMs`. Pass `undefined` for a read that failed: it breaks the run, as
   * a bare tree and a spinner do. docs/adr/0033
   */
  observe(tree: UiNode | undefined, nowMs: number): number | undefined;
}

export function holdTracker(holdMs: number): HoldTracker {
  let run: { fingerprint: string; since: number } | undefined;
  return {
    observe(tree, nowMs) {
      if (tree === undefined || isBareTreeMemo(tree) || showsProgress(tree)) {
        run = undefined;
        return undefined;
      }
      const fingerprint = treeFingerprint(tree);
      if (run?.fingerprint !== fingerprint) {
        run = { fingerprint, since: nowMs };
        return undefined;
      }
      const held = nowMs - run.since;
      return held >= holdMs ? held : undefined;
    },
  };
}
