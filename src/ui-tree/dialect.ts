import type { UiNode } from '../adapters/types.js';

/** Read the root's marks through here only, so what a mark means is decided in one place. */
export interface TreeDialect {
  /** False on idb's flat list, whose nodes are all siblings of one synthetic root. */
  readonly ancestry: boolean;
  /** Content keeps its laid-out rect past its scroll view's frame (WDA). */
  readonly framesUnclipped: boolean;
  /** Bounds end at the screen's edge, whatever scroll view the node lies past (uiautomator). */
  readonly cutsAtScreen: boolean;
  /**
   * Bounds are cut at what is drawn after the node (Compose). Inferred from absent marks, so an unmarked tree reads as
   * one that cuts.
   */
  readonly cutsAtLater: boolean;
  /** A control may be listed with its minimum touch target, larger than what it draws (Compose). */
  readonly padsTouchTargets: boolean;
  /** React Native mounts a row's own link beside the row; measured on uiautomator and WDA. */
  readonly listsLinksBeside: boolean;
  /** Not WDA: its visibility flags tell a wrapper from a cover. */
  readonly listsWrappersBeside: boolean;
  /** WDA and idb do not say which nodes take a click. */
  readonly tellsClicks: boolean;
  /** Set when a target missing from the tree may lie beneath a layer the source does not list. */
  readonly topLayerOnly?: TopLayerOnlySource;
  /** `mayHide`: the window may be a sheet or a dialog hiding the screen beneath. */
  readonly activeWindow?: ActiveWindow;
  /** A layer the source did not mark presented is none: infer nothing from shape. */
  readonly judgesPresentations: boolean;
}

export type TopLayerOnlySource = 'idb';

export type ActiveWindow = 'screenAlone' | 'mayHide';

/** `tree` must be the root the source gave: only the root carries the marks. */
export function dialectOf(tree: UiNode): TreeDialect {
  const ancestry = tree.flatList !== true;
  const framesUnclipped = tree.unclippedFrames === true;
  return {
    ancestry,
    framesUnclipped,
    cutsAtScreen: tree.boundsCutAtScreen === true,
    cutsAtLater: ancestry && !framesUnclipped,
    padsTouchTargets: tree.paddedTouchTargets === true,
    listsLinksBeside: tree.paddedTouchTargets === true || framesUnclipped,
    listsWrappersBeside: tree.paddedTouchTargets === true,
    tellsClicks: tree.paddedTouchTargets === true,
    ...(!ancestry && { topLayerOnly: 'idb' as const }),
    ...(tree.activeWindowOnly === true && { activeWindow: tree.windowAlone === true ? ('screenAlone' as const) : ('mayHide' as const) }),
    judgesPresentations: tree.presentationsJudged === true,
  };
}
