import { PersistentReadError, type DeviceAdapter, type Point, type Rect, type UiNode } from '../adapters/types.js';
import type { OrderEyes } from '../ui-tree/eyes.js';
import type { Covering, FrameVerdict, Uncovered } from '../ui-tree/keyboard-cover.js';
import { lookOn, type Look } from '../ui-tree/look.js';
import { tapPoint } from '../ui-tree/selectors.js';
import type { UsableScreen } from '../ui-tree/usable-screen.js';
import { errorMessage } from '../util/error-message.js';
import { sleep } from '../util/sleep.js';
import { UserRegexError } from '../util/user-regex.js';
import { AmbiguityRefusal, resolveSettled, type Resolved, type ResolvedSettled, type SettleOptions, type Target } from './resolve.js';
import type { LandsOn } from './tap-judgement.js';

/**
 * A floor, not the whole wait: the reads after it add theirs. Android's IME insets still carry the keyboard's full
 * frame about 0.4 s after `back`, while the hide animation runs.
 */
export const KEYBOARD_HIDE_DELAY_MS = 300;

export type KeyboardAdapter = Pick<
  DeviceAdapter,
  'uiTree' | 'treeReadSettles' | 'snapshotEndsRead' | 'lastPress' | 'tap' | 'swipe' | 'keyboard' | 'keyboardAdvice' | 'pressKey' | 'viewport' | 'settleCadenceMs'
>;

export interface TapSaid {
  keyboardHidden?: string;
  /** A clause, not a sentence: `at (201,767) — its centre (201,780) is under …`. */
  moved?: string;
  liesOn?: string;
}

export interface ResolvedClear extends Resolved, TapSaid {
  point: Point;
  landsOn?: LandsOn;
  /** Read before the tap. */
  tree: UiNode;
}

export class KeyboardGuardError extends Error {
  constructor(
    message: string,
    readonly traceLine: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** `tap` is a neutral element of the app's own: an interactive match is never tapped. */
export type KeyboardDismissal = { kind: 'tap'; target: Target } | { kind: 'accessory' };

export interface GuardOptions extends SettleOptions {
  /** In order of preference. Read by the in-tree model only. */
  dismissals?: readonly KeyboardDismissal[];
  /** Required on purpose: optional, a caller could forget them and leave the draw order untold (ADR 0024). */
  eyes: OrderEyes;
}

export type DismissOptions = Pick<GuardOptions, 'dismissals' | 'ambiguous'>;

export interface DismissResult {
  /** A fragment, not a sentence: `tapping id:"login_title"`. */
  hiddenBy?: string;
  warning?: string;
}

export interface SeenLook extends Resolved {
  readonly look: Look;
}

export function seenLook(adapter: Pick<DeviceAdapter, 'keyboard' | 'keyboardAdvice'>, resolved: ResolvedSettled): SeenLook {
  return { node: resolved.node, ...(resolved.note !== undefined && { note: resolved.note }), look: lookOn(adapter, resolved.tree) };
}

export interface ClearedLook extends SeenLook {
  keyboardHidden?: string;
}

export const withNote = (resolved: SeenLook, keyboardHidden: string): ClearedLook => ({
  node: resolved.node,
  look: resolved.look,
  note: resolved.note === undefined ? keyboardHidden : `${resolved.note}; ${keyboardHidden}`,
  keyboardHidden,
});

/** A refusal's first line is the finding and the trace's headline, so it stays first. */
export function failedLookMessage(e: unknown, refused: string, failed: (headline: string) => string): string {
  const message = errorMessage(e);
  if (e instanceof AmbiguityRefusal) return `${message}\n(${refused})`;
  const [headline, ...rest] = message.split('\n');
  return [failed(headline), ...rest].join('\n');
}

export interface LookedAgain {
  resolved: SeenLook;
  point: Point;
  verdict: FrameVerdict;
}

/**
 * A PersistentReadError and a UserRegexError pass through: neither is a target that did not come back (ADR 0036, ADR
 * 0048).
 */
export async function lookAgain(adapter: KeyboardAdapter, target: Target, opts: GuardOptions, failed: (e: unknown) => KeyboardGuardError): Promise<LookedAgain> {
  let resolved: SeenLook;
  try {
    resolved = seenLook(adapter, await resolveSettled(adapter, target, opts));
  } catch (e) {
    if (e instanceof PersistentReadError || e instanceof UserRegexError) throw e;
    throw failed(e);
  }
  const point = tapPoint(resolved.node);
  return { resolved, point, verdict: await resolved.look.reading.frameOver(point, resolved.node) };
}

export type ConfirmLook<T, S> = { gone: T } | { stillUp: S };

export async function confirmHidden<T, S>(looks: number, look: () => Promise<ConfirmLook<T, S>>): Promise<ConfirmLook<T, S> & { looks: number }> {
  for (let n = 1; ; n++) {
    await sleep(KEYBOARD_HIDE_DELAY_MS);
    const seen = await look();
    if ('gone' in seen || n >= looks) return { ...seen, looks: n };
  }
}

export interface CoveredLook {
  target: Target;
  opts: GuardOptions;
  point: Point;
  screen: UsableScreen | undefined;
  verdict: Covering;
  what: string;
  covered: string;
}

export interface Hiding {
  perform(): Promise<void>;
  /** A clause: `back was pressed to hide the soft keyboard`. */
  sent: string;
  looks: number;
  failed(e: unknown): KeyboardGuardError;
  hidden(after: Uncovered): string;
  /** Another hiding comes from the in-tree model only: the window model has nothing but its one `back`. */
  stillCovering(seen: StillCovering, looks: number): Promise<Hiding | KeyboardGuardError>;
}

export interface StillCovering {
  frame: Rect;
  point: Point;
  resolved: SeenLook;
}

export interface KeyboardModel {
  guard(covered: CoveredLook): Promise<{ cleared: ClearedLook } | { hiding: Hiding }>;
  dismiss(opts: DismissOptions): Promise<DismissResult>;
}
