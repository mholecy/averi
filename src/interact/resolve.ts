import { everyNode, type DeviceAdapter, type Point, type UiNode } from '../adapters/types.js';
import { describeElementSpec } from '../ui-tree/element-spec.js';
import { containsPoint } from '../ui-tree/geometry.js';
import { lookOn } from '../ui-tree/look.js';
import { listedText, type NamingPolicy } from '../ui-tree/node-words.js';
import { dialectOf } from '../ui-tree/dialect.js';
import { KEYBOARD_UNLISTED, MissedError, missNote, missOf, missSawScreen, missUndecided, presentedAloneHeadline, timeoutError, type Miss } from '../ui-tree/miss.js';
import { pollTimeoutMessage, pollTree, readTreeOrMiss, type FirstSample, type PollOptions } from '../ui-tree/read-tree.js';
import { treeFingerprint } from '../ui-tree/screen-identity.js';
import { findTarget, preferInteractive, withArea, type Target } from '../ui-tree/selectors.js';
import { markedForMiss } from '../ui-tree/window-mark.js';
import { monotonicNow } from '../util/clock.js';
import { sleep } from '../util/sleep.js';
import { keyboardMayCoverText, keyboardUp } from './target-text.js';

export { findTarget, type Target } from '../ui-tree/selectors.js';

export const describeTarget = (target: Target): string =>
  typeof target === 'string' ? target : describeElementSpec(target);

export function preferred(found: readonly UiNode[]): { chosen: UiNode; note?: string } | { survivors: UiNode[] } {
  const survivors = withArea(found);
  if (survivors.length === 1) return { chosen: survivors[0] };
  const pick = survivors.length > 1 ? preferInteractive(survivors) : undefined;
  return pick === undefined ? { survivors } : { chosen: pick.node, note: pick.note };
}

/** The same node the next tap acts on when the preference picks one, so a stop and that tap judge the same match. */
export function matchesToJudge(tree: UiNode, target: Target): UiNode[] {
  const found = findTarget(tree, target);
  const pick = preferred(found);
  return 'chosen' in pick ? [pick.chosen] : found;
}

export interface Resolved {
  node: UiNode;
  note?: string;
}

export const DEFAULT_SETTLE_TIMEOUT_MS = 5_000;

export const DEFAULT_POLL_MS = 500;

/** docs/adr/0040-the-settle-cadence-is-the-tree-sources.md */
export const settleCadence = (adapter: Pick<DeviceAdapter, 'settleCadenceMs'>, opts: Pick<SettleOptions, 'pollMs'>): number =>
  opts.pollMs ?? adapter.settleCadenceMs ?? DEFAULT_POLL_MS;

/** No default on purpose: a flow may take the first match, an agent typing a password must be stopped. */
export type Ambiguity = 'first' | 'refuse';

/** Its first line is the finding and must stay the headline of any error that wraps it. */
export class AmbiguityRefusal extends Error {}

/**
 * Proven absence only: a flow's optional step says "(not present)" on exactly this class. A wait whose last read
 * failed, was bare, or listed only a presented layer must not throw it.
 */
export class ElementNotFoundError extends MissedError {}

export interface ResolveOptions {
  ambiguous: Ambiguity;
  /** `every-label` where any label may hold the text being typed, which must not be quoted. */
  naming?: NamingPolicy;
  /** A match it refuses counts as none, not as one more of an ambiguity. */
  canBe?: (match: UiNode) => boolean;
}

export interface SettleOptions extends ResolveOptions {
  timeoutMs?: number;
  /** The caller can set no `timeoutMs`, so a miss must not advise a longer one. */
  timeoutFixed?: true;
  pollMs?: number;
  /** docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-or-a-positive-verdict.md */
  first?: FirstSample;
  /** `resolvePresent` only. */
  afterHandedMiss?: PollOptions['afterHandedMiss'];
  keepFloor?: boolean;
  /** The next press may mean the same node again: a PIN digit pressed twice. */
  samePlaceAgain?: true;
}

/**
 * A press on a screen that shows no answer to the last one may be that press again, a form sent twice.
 * docs/adr/0050-a-reader-on-the-device-answers-androids-trees.md
 */
export const PRESS_ANSWER_MS = 4_000;

/** By role and id, not by place: a banner may have moved the node since the press. */
const pressedAs = (tree: UiNode, at: Point, node: UiNode): boolean =>
  [...everyNode(tree)].some((n) => n.role === node.role && n.identifier === node.identifier && (n.identifier !== null || n.label === node.label) && containsPoint(n.rect, at));

function unansweredMs(adapter: Pick<DeviceAdapter, 'snapshotEndsRead' | 'lastPress'>, samePlaceAgain: boolean): (tree: UiNode, node: UiNode) => number {
  const press = adapter.lastPress?.();
  if (press === undefined) return () => 0;
  const { at, on } = press;
  let pressedOn: string | undefined;
  return (tree, node) => {
    const left = PRESS_ANSWER_MS - (monotonicNow() - press.endedAt);
    if (left <= 0 || adapter.snapshotEndsRead?.(tree) !== true) return 0;
    if (on === undefined || (!samePlaceAgain && at !== undefined && (containsPoint(node.rect, at) || pressedAs(on, at, node)))) return left;
    return treeFingerprint(tree) === (pressedOn ??= treeFingerprint(on)) ? left : 0;
  };
}

export function resolveNow(tree: UiNode, target: Target, opts: ResolveOptions): Resolved | undefined {
  const { canBe = () => true } = opts;
  const pick = preferred(findTarget(tree, target).filter(canBe));
  if ('chosen' in pick) return { node: pick.chosen, ...(pick.note !== undefined && { note: pick.note }) };
  const candidates = pick.survivors;
  if (candidates.length === 0) return undefined;
  const SHOWN = 5;
  const more = candidates.length - SHOWN;
  const summary = (sep: string) =>
    [
      ...candidates.slice(0, SHOWN).map((n) => `${n.role} id=${n.identifier} label=${listedText(n, n.label, opts.naming)}`),
      ...(more > 0 ? [`…and ${more} more`] : []),
    ].join(sep);
  if (opts.ambiguous === 'refuse') {
    throw new AmbiguityRefusal(
      `Selector matches ${candidates.length} elements: ${describeTarget(target)}\n  ${summary('\n  ')}` +
        `\nNarrow it (add role:, id: or an exact text:) so exactly one element matches`,
    );
  }
  return {
    node: candidates[0],
    note: `${candidates.length} matches, none uniquely interactive; picked the first (${summary('; ')})`,
  };
}

export interface ResolvedSettled extends Resolved {
  tree: UiNode;
}

/**
 * Two consecutive reads must agree on the rect: a tap in mid-animation lands on whatever moved in. A handed-on `first`
 * is only a rect to match, never a sighting or the tree returned.
 * docs/bugs/2026-10-09-hold-still-timeout-after-one-read-blames-a-moving-element.md
 */
export async function resolveSettled(
  adapter: Pick<DeviceAdapter, 'uiTree' | 'treeReadSettles' | 'snapshotEndsRead' | 'lastPress' | 'focusedWindow' | 'keyboard' | 'keyboardAdvice' | 'settleCadenceMs'>,
  target: Target,
  opts: SettleOptions,
): Promise<ResolvedSettled> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
  let lastRect: string | undefined;
  let sighted = false;
  let sightings = 0;
  let run = 0; // consecutive reads that resolved it
  const unanswered = unansweredMs(adapter, opts.samePlaceAgain === true);
  let last: { tree: UiNode; node: UiNode } | undefined;
  let agreed = false; // two reads in a row have agreed on its place, too soon after a press
  let waited = false;
  const outcome = await pollTree(
    adapter,
    (tree, { handedOn }) => {
      const resolved = resolveNow(tree, target, opts);
      if (handedOn) {
        lastRect = resolved === undefined ? undefined : JSON.stringify(resolved.node.rect);
        return undefined;
      }
      if (resolved === undefined) {
        lastRect = undefined;
        run = 0;
        return undefined;
      }
      last = { tree, node: resolved.node };
      sighted = true;
      sightings++;
      run++;
      const rect = JSON.stringify(resolved.node.rect);
      if (rect === lastRect) {
        if (unanswered(tree, resolved.node) <= 0) return { ...resolved, tree };
        agreed = waited = true;
      }
      lastRect = rect;
      return undefined;
    },
    {
      timeoutMs,
      pollMs: settleCadence(adapter, opts),
      floorByRead: opts.keepFloor !== true,
      ...(opts.first !== undefined && { first: opts.first }),
    },
  );
  if (!outcome.timedOut) return outcome.value;
  let { readError } = outcome;
  // One read past the budget, so that a single sighting is not reported as movement; more only where the last press was
  // still unanswered.
  let moved = false;
  while (last !== undefined && run > 0 && (run === 1 || waited)) {
    // After a read whose snapshot was its end, a second one on a quiet screen answers at once: hold the two apart.
    const left = unanswered(last.tree, last.node);
    waited ||= left > 0;
    if (adapter.snapshotEndsRead?.(last.tree) === true) await sleep(Math.max(settleCadence(adapter, opts), left));
    const late = await readTreeOrMiss(adapter);
    readError = late.error;
    const resolved = late.tree === undefined ? undefined : resolveNow(late.tree, target, opts);
    if (late.tree === undefined || resolved === undefined) {
      const found = sightings === 1 ? 'found once' : 'found on the last read';
      const after =
        late.tree !== undefined
          ? `${found}; the one read after the budget did not find it again`
          : agreed
            ? `${found}, but the read after the wait for the last press to be answered failed`
            : `${found}, but no second read came within the budget to confirm its position`;
      throw timeoutError(pollTimeoutMessage(`element ${describeTarget(target)} to hold still (${after})`, timeoutMs, readError), readError);
    }
    const rect = JSON.stringify(resolved.node.rect);
    sightings++;
    if (rect === lastRect) {
      if (unanswered(late.tree, resolved.node) <= 0) return { ...resolved, tree: late.tree };
      agreed = waited = true;
    } else if (waited && !moved) moved = true;
    else break;
    lastRect = rect;
    last = { tree: late.tree, node: resolved.node };
  }
  if (sighted) {
    const how = agreed ? 'found, but it did not stay where it was until the last press had its time to be answered' : 'found, but never at the same position in two consecutive reads';
    throw timeoutError(pollTimeoutMessage(`element ${describeTarget(target)} to hold still (${how})`, timeoutMs, readError), readError);
  }
  throw await notFound(adapter, target, { timeoutMs, timeoutFixed: opts.timeoutFixed }, outcome);
}

export interface WaitEvidence {
  sighted: boolean;
  treesRead: number;
  readError?: Error;
  miss?: Miss;
}

export function absenceError(message: string, seen: WaitEvidence): Error {
  const miss = seen.miss ?? { of: 'none' };
  const absent = !seen.sighted && seen.treesRead > 0 && seen.readError === undefined && missSawScreen(miss);
  return absent ? new ElementNotFoundError(message, miss) : new Error(message);
}

async function notFound(
  adapter: Pick<DeviceAdapter, 'focusedWindow' | 'keyboard' | 'keyboardAdvice'>,
  target: Target,
  { timeoutMs, timeoutFixed }: { timeoutMs: number; timeoutFixed?: true },
  outcome: { readError?: Error; treesRead: number; lastTree?: UiNode },
): Promise<Error> {
  const tree = await markedForMiss(adapter, outcome, target);
  const miss = missOf({ tree, readError: outcome.readError, target, timeoutFixed });
  if (miss.of === 'presented') return new Error(`Timed out after ${timeoutMs}ms: ${presentedAloneHeadline(`element ${describeTarget(target)}`, miss)}`);
  const keyboard = tree === undefined || miss.of === 'zeroArea' || missUndecided(miss) ? undefined : keyboardMissNote(adapter, tree);
  const hints = [keyboard, missNote(miss)].filter((h) => h !== undefined);
  const message = pollTimeoutMessage(`element ${describeTarget(target)} to appear`, timeoutMs, outcome.readError, hints);
  if (miss.of === 'bare') return new MissedError(message, miss);
  if (outcome.readError !== undefined) return timeoutError(message, outcome.readError);
  return absenceError(message, { sighted: false, ...outcome, miss });
}

/** idb lists nothing beneath the keyboard, so the keyboard may hide the target; WDA and uiautomator do list it. */
function keyboardMissNote(adapter: Pick<DeviceAdapter, 'keyboard' | 'keyboardAdvice'>, tree: UiNode): string | undefined {
  const source = dialectOf(tree).topLayerOnly;
  if (source === undefined) return undefined;
  const look = lookOn(adapter, tree);
  const keyboard = keyboardUp(look.keyboard.line(), look.reading.remedy);
  return keyboard === undefined ? undefined : keyboardMayCoverText(keyboard, KEYBOARD_UNLISTED[source]);
}

/** No settle: it needs two reads, and one Android dump alone can outlast an optional step's budget. */
export async function resolvePresent(
  adapter: Pick<DeviceAdapter, 'uiTree' | 'focusedWindow' | 'keyboard' | 'keyboardAdvice'>,
  target: Target,
  opts: SettleOptions,
): Promise<Resolved> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
  const outcome = await pollTree(adapter, (tree) => resolveNow(tree, target, opts), {
    timeoutMs,
    pollMs: opts.pollMs ?? DEFAULT_POLL_MS,
    ...(opts.first !== undefined && { first: opts.first, afterHandedMiss: opts.afterHandedMiss }),
  });
  if (!outcome.timedOut) return outcome.value;
  throw await notFound(adapter, target, { timeoutMs, timeoutFixed: opts.timeoutFixed }, outcome);
}

/**
 * A flow's optional step fails on this marker instead of being skipped. Not for AfterKeyboardDismissal or
 * AfterDismissalTap: after those, whether the element is still there is unknown.
 * docs/bugs/2026-10-09-android-compose-button-text-refused-as-under-its-own-button.md
 */
export interface RefusedOnPresentElement {
  readonly refusedOnPresentElement: boolean;
}

export const isRefusedOnPresentElement = (e: unknown): e is Error & RefusedOnPresentElement =>
  e instanceof Error && (e as Partial<RefusedOnPresentElement>).refusedOnPresentElement === true;
