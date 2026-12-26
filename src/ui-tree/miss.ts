import { everyNode, type UiNode } from '../adapters/types.js';
import type { Edge } from './geometry.js';
import { presentedAloneOf, type MarkedLayer } from './presentation.js';
import { dialectOf, type TopLayerOnlySource } from './dialect.js';
import { clips, showsScroller } from './scroll-containers.js';
import { findTarget, hasArea, soleIdOf, type Target } from './selectors.js';
import { clippedOutText, revealText } from './sides.js';
import { presentedLayerName, presentedRemedy } from './remedy-text.js';
import { bareReadingOf, type BareReading } from './bare-tree.js';
import { isBareTreeMemo } from './verdict.js';
import { errorAfterHeadline, errorHeadline, errorMessage } from '../util/error-message.js';

export type Miss =
  | { readonly of: 'unread'; readonly error?: Error }
  | { readonly of: 'zeroArea'; readonly clippedOut: readonly Edge[] }
  | { readonly of: 'bare'; readonly reading: BareReading; readonly scroller?: true; readonly timeoutFixed?: true }
  | { readonly of: 'presented'; readonly layer: MarkedLayer; readonly listed: ListedAs; readonly mayLieIn?: InPresentedWindow }
  | { readonly of: 'activeWindow' }
  | { readonly of: 'noIdListed'; readonly id: string }
  | { readonly of: 'idUnlisted'; readonly id: string }
  | { readonly of: 'none' };

export const TOP_LAYER_ONLY_HINT: Record<TopLayerOnlySource, string> = {
  idb: 'idb lists only what a presented sheet, alert or cover leaves to accessibility: if the element lies beneath one, close it first',
};

export const KEYBOARD_UNLISTED: Record<TopLayerOnlySource, string> = { idb: 'idb lists nothing beneath it' };

export const ACTIVE_WINDOW_HINT = 'the tree lists only the active window: if a sheet or a dialog is open over the screen, close it first';

export type ListedAs = 'window' | 'layer';

export type InPresentedWindow = 'itsScrollView';

const PRESENTED_ALONE: Record<ListedAs, string> = {
  window: 'lists only the window presented on top (the tree source lists the active window alone)',
  layer: 'lists only the layer presented on top (the tree source lists nothing beneath a presented layer)',
};

export interface LastRead {
  readonly tree?: UiNode;
  readonly readError?: Error;
  readonly undecided?: boolean;
}

export const lastReadOf = (
  outcome: { readonly readError?: Error; readonly undecidedTree?: UiNode; readonly lastTree?: UiNode },
  tree: UiNode | undefined = outcome.lastTree,
): LastRead => ({ tree, readError: outcome.readError, undecided: outcome.undecidedTree !== undefined });

/** The order of the checks is the precedence of the reasons (ADR 0018, decision 5). */
export function missOf({
  tree,
  readError,
  target,
  scrolled,
  strokes,
  timeoutFixed,
  undecided,
}: LastRead & {
  readonly target?: Target;
  readonly scrolled?: boolean;
  readonly strokes?: boolean;
  readonly timeoutFixed?: boolean;
}): Miss {
  if (readError !== undefined || tree === undefined) return { of: 'unread', ...(readError !== undefined && { error: readError }) };
  const matched = target === undefined ? [] : findTarget(tree, target);
  if (matched.length > 0 && !matched.some(hasArea)) return { of: 'zeroArea', clippedOut: clippedOutOf(matched) };
  if (target !== undefined && matched.length === 0) {
    const reading = awaitingRender(tree);
    if (reading !== undefined) {
      const scroller = strokes === true && showsScroller(tree);
      return { of: 'bare', reading, ...(scroller && { scroller: true as const }), ...fixed(timeoutFixed) };
    }
  }
  if (undecided === true) {
    const reading = bareReadingOf(tree);
    if (reading.cure === 'awaitRender' || target === undefined) return { of: 'bare', reading, ...fixed(timeoutFixed) };
  }
  const dialect = dialectOf(tree);
  const alone = presentedAloneOf(tree);
  if (alone !== undefined) {
    const listed: ListedAs = dialect.activeWindow !== undefined ? 'window' : 'layer';
    // `clips`, not `scrolls`: a ScrollView whose content fits (an AlertDialog's message) is no list to look in.
    const ownList = listed === 'window' && scrolled !== true && [...everyNode(tree)].some(clips);
    return { of: 'presented', layer: alone, listed, ...(ownList && { mayLieIn: 'itsScrollView' as const }) };
  }
  if (dialect.activeWindow === 'mayHide') return { of: 'activeWindow' };
  const id = dialect.topLayerOnly === 'idb' && target !== undefined && matched.length === 0 ? soleIdOf(target) : undefined;
  if (id === undefined) return { of: 'none' };
  return listsNoId(tree) ? { of: 'noIdListed', id } : { of: 'idUnlisted', id };
}

const fixed = (timeoutFixed: boolean | undefined): { timeoutFixed?: true } => (timeoutFixed === true ? { timeoutFixed: true } : {});

export const awaitingRender = (tree: UiNode): BareReading | undefined => {
  if (!isBareTreeMemo(tree)) return undefined;
  const reading = bareReadingOf(tree);
  return reading.cure === 'awaitRender' ? reading : undefined;
};

function listsNoId(tree: UiNode): boolean {
  for (const n of everyNode(tree)) if (n.identifier !== null) return false;
  return true;
}

function clippedOutOf(matched: readonly UiNode[]): Edge[] {
  const sides = new Set(matched.map((n) => n.clippedOut));
  return sides.has(undefined) ? [] : ([...sides] as Edge[]);
}

export const ONLY_ZERO_AREA = 'only 0×0 nodes (scrolled off screen, or collapsed)';

const ZERO_AREA_HINT = `it matched ${ONLY_ZERO_AREA} — if it is in a scroll view, scroll_until it first`;

function zeroAreaNote([only, ...more]: readonly Edge[]): string {
  if (only === undefined) return ZERO_AREA_HINT;
  if (more.length > 0) return `it matched only nodes ${clippedOutText([only, ...more])} — scroll_until it first`;
  return `it matched only nodes ${clippedOutText([only])} (scrolled past it) — ${revealText(only)} first`;
}

export const TREE_SOURCE_REMEDY = 'set app.ios.treeSource: wda in averi.yaml';

export const NO_ID_LISTED = "idb's read lists no id on any element";

/**
 * Every reason is only possible: the read cannot tell which holds. No parenthesis inside, as `withMissNote` wraps the
 * note in one.
 */
export const IDB_UNLISTS =
  'idb lists nothing beneath the keyboard or a presented sheet, alert or cover, and drops some ids, ' +
  "any set on a container and a UIKit table cell label's among them";

export const COVERED_FIRST = 'If something covers it, close that first; if it is showing,';

const noIdListedNote = (id: string): string =>
  `no tree read contained id:${JSON.stringify(id)}, and ${NO_ID_LISTED}. Possible reasons: ${IDB_UNLISTS}. ` +
  `${COVERED_FIRST} ask for it by text: or label:, or ${TREE_SOURCE_REMEDY}`;

const idUnlistedNote = (id: string): string =>
  `no tree read contained id:${JSON.stringify(id)}. Possible reasons: ${IDB_UNLISTS}. ${COVERED_FIRST} ${TREE_SOURCE_REMEDY}`;

export const saysTopLayerOnly = (miss: Miss): boolean => miss.of === 'noIdListed' || miss.of === 'idUnlisted';

export const READ_FAILED = 'last UI tree read failed';

/** Quotes the error's scrubbed `message` alone, never its `stderr` or `cause` (ADR 0043). */
export const unreadWords = (error: Error): string =>
  error instanceof ScreenSizeUnread ? errorHeadline(error) : `${READ_FAILED}: ${errorHeadline(error)}`;

export const SIZE_UNREAD = 'the screen size could not be read';

/** Costs a poll the round, as a failed tree read does: the tree was read, but an absence on it cannot be judged. */
export class ScreenSizeUnread extends Error {
  constructor(cause: unknown, again: boolean) {
    super(`${SIZE_UNREAD}${again ? ' again' : ''}, so the absence is not verified: ${errorMessage(cause)}`, { cause });
    this.name = 'ScreenSizeUnread';
  }
}

export const unreadAdvice = (error: Error): string | undefined => errorAfterHeadline(error);

export const READ_ADVICE = '↳ read error';

export const readAdviceLine = (advice: string): string => `${READ_ADVICE}: ${advice}`;

export class UnreadError extends Error {
  readonly readAdvice: string | undefined;

  constructor(message: string, readError: Error, options?: ErrorOptions) {
    super(message, options);
    this.readAdvice = unreadAdvice(readError);
  }
}

/** Walks the `cause` chain, as a wrapper's message may repeat its cause's later lines. Bounded, as a chain may loop. */
export const readAdviceCarried = (e: unknown): string | undefined => {
  for (let at = e, depth = 0; at instanceof Error && depth < 16; at = at.cause, depth++) {
    if (at instanceof UnreadError) return at.readAdvice;
  }
  return undefined;
};

export const timeoutError = (message: string, readError: Error | undefined): Error =>
  readError === undefined ? new Error(message) : new UnreadError(message, readError);

export const withReadAdvice = (message: string, readError: Error): UnreadError => {
  const advice = unreadAdvice(readError);
  return new UnreadError(advice === undefined ? message : `${message}\n${readAdviceLine(advice)}`, readError);
};

const TIMED_ASSERT_FIRST = 'asserting it present with a longer timeout first';

export const bareNote = ({ shape, cure, contents }: BareReading, timeoutFixed = false): string =>
  `the last UI tree read was bare, ${shape} holding ${contents}, so it could not decide this — ` +
  (cure === 'closeLayer' ?
    'the screen is rendered and no longer timeout changes this read: close the layer, or compare with screenshot'
  : `the screen had not rendered by the deadline; compare with screenshot, and ${timeoutFixed ? TIMED_ASSERT_FIRST : 'a longer timeout'} may be all it needs`);

/** Not `bareNote`: the call ended at its own bound, not at a render's deadline, so a longer timeout is no advice. */
const strokedBareNote = ({ shape, contents }: BareReading): string =>
  `the last UI tree read was bare, ${shape} holding ${contents} but a node that scrolls, so it was not held for a ` +
  'render and could not decide this; compare with screenshot: if the list is still loading, scroll again once it ' +
  'shows; if the element shows, select it as ui_snapshot lists it';

export const missSawScreen = (miss: Miss): miss is Exclude<Miss, { of: 'unread' | 'bare' | 'presented' }> =>
  miss.of !== 'unread' && miss.of !== 'bare' && miss.of !== 'presented';

export const missUndecided = (miss: Miss): boolean => miss.of === 'unread' || miss.of === 'bare';

export function missNote(miss: Miss): string | undefined {
  switch (miss.of) {
    case 'unread':
      return miss.error === undefined ? undefined : unreadWords(miss.error);
    case 'zeroArea':
      return zeroAreaNote(miss.clippedOut);
    case 'bare':
      return miss.scroller === true ? strokedBareNote(miss.reading) : bareNote(miss.reading, miss.timeoutFixed === true);
    case 'presented': {
      const beneath = `${presentedLayerName(miss.layer)} is presented over it, and the tree lists only that ${miss.listed} — close it first`;
      return miss.mayLieIn === undefined ? beneath : `the tree lists only the window on top: ${scrollFirst(miss.layer)}`;
    }
    case 'activeWindow':
      return ACTIVE_WINDOW_HINT;
    case 'noIdListed':
      return noIdListedNote(miss.id);
    case 'idUnlisted':
      return idUnlistedNote(miss.id);
    case 'none':
      return undefined;
  }
}

const scrollFirst = (layer: MarkedLayer): string =>
  `scroll_until it in that window's own list first; if it is not there, ${presentedLayerName(layer)} is presented over it — close it first`;

export const presentedAloneHeadline = (subject: string, { layer, listed, mayLieIn }: Extract<Miss, { of: 'presented' }>): string =>
  `${subject} is not in the tree, which ${PRESENTED_ALONE[listed]} — ` +
  (mayLieIn === undefined ? presentedRemedy('touch', layer) : scrollFirst(layer));

export const withMissNote = (what: string, miss: Miss | undefined): string => {
  const note = miss === undefined ? undefined : missNote(miss);
  return note === undefined ? what : `${what} (${note})`;
};

/**
 * Never `unread`: its `error` may hold the device's raw output, which must not ride out on a thrown error (ADR 0043).
 */
export type CarriedMiss = Exclude<Miss, { of: 'unread' }>;

export const carriable = (miss: Miss): miss is CarriedMiss => miss.of !== 'unread';

export class MissedError extends Error {
  constructor(
    message: string,
    readonly miss: CarriedMiss,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export const missCarried = (e: unknown): CarriedMiss | undefined => (e instanceof MissedError ? e.miss : undefined);
