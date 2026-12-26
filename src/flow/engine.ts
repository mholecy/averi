import { PersistentReadError, type DeviceAdapter, type UiNode } from '../adapters/types.js';
import { fillField, FillValueFailure } from '../interact/fill.js';
import { fillStepText } from '../interact/fill-text.js';
import { typeIntoFocused } from '../interact/type-text.js';
import { DEFAULT_SETTLE_TIMEOUT_MS, ElementNotFoundError, isRefusedOnPresentElement, resolvePresent, type Ambiguity, type RefusedOnPresentElement } from '../interact/resolve.js';
import { movedTapText } from '../interact/tap-judgement.js';
import { describeScrollResult, scrollUntilVisible, stopHedges } from '../interact/scroll.js';
import { WithinRefusedError } from '../interact/within.js';
import { eyesOn } from '../verify/eyes.js';
import { swipeScreen } from '../interact/swipe.js';
import { dismissKeyboard, KeyboardGuardError, type DismissResult, type TapSaid } from '../interact/keyboard.js';
import { DISABLED_TAP, tapElement, type TapOptions } from '../interact/tap.js';
import { describeElementSpec, selectorOnly, type ElementSpec } from '../ui-tree/element-spec.js';
import {
  pollOnVerdict,
  pollTimeoutMessage,
  pollTree,
  readErrorLine,
  Undecided,
  type HandedLook,
} from '../ui-tree/read-tree.js';
import { ReadHandOff } from '../ui-tree/read-handoff.js';
import type { Eyes } from '../ui-tree/eyes.js';
import { markedForMiss } from '../ui-tree/window-mark.js';
import { bareReadingOf, type BareReading } from '../ui-tree/bare-tree.js';
import { carriable, lastReadOf, missCarried, MissedError, missNote, missOf, missUndecided, READ_ADVICE, readAdviceCarried, ScreenSizeUnread, timeoutError, unreadAdvice, unreadWords, withMissNote, type LastRead, type Miss } from '../ui-tree/miss.js';
import { isBareTreeMemo, type Verdict } from '../ui-tree/verdict.js';
import { monotonicNow } from '../util/clock.js';
import { formatSeconds, parseDuration } from '../util/duration.js';
import { errorHeadline, errorMessage } from '../util/error-message.js';
import { sleep } from '../util/sleep.js';
import { callCancelled } from '../util/cancellation.js';
import { UserRegexError } from '../util/user-regex.js';
import { resultText, Verifier } from '../verify/assert.js';
import {
  appIdOf,
  flowIsDestructive,
  flowItselfIsDestructive,
  keyboardDismissals,
  defines,
  SetupError,
  unknownName,
  type AveriConfig,
  type Condition,
  type ScrollUntilSpec,
  type Step,
  type TapSpec,
} from './config.js';
import { asksAbsence, describeCondition, evaluateCondition } from './condition.js';
import { holdTracker } from './hold-tracker.js';
import { unhurriedBefore } from './unhurried.js';
import { WipesAhead } from './wipes-ahead.js';
import { launchApp, launchedLine, WIPE_LABEL, type EngineSession } from './launch.js';
import { redactSecrets, resolveCredentials, type Credentials, type EnvValues, type ResolvedValue } from './credentials.js';

export interface TraceEntry {
  action: string;
  detail?: string;
}

export const formatTrace = (trace: TraceEntry[]): string =>
  trace.map((t) => (t.detail === undefined ? t.action : `${t.action}: ${t.detail}`)).join('\n');

export class FlowError extends Error {
  constructor(
    message: string,
    readonly trace: TraceEntry[],
  ) {
    super(message);
    this.name = 'FlowError';
  }
}

export type UnreadProbe = { answer: 'unknown'; readError: Error } | { answer: 'bare'; reading: BareReading };

/**
 * What the entry probe and the second look learned together: when only the entry read a (bare) tree, the second look
 * alone would say no tree was ever read.
 */
type UnreadCause = UnreadProbe | { answer: 'bare-then-failed'; reading: BareReading; readError: Error };

const unreadCause = (before: UnreadProbe, secondLook: UnreadProbe): UnreadCause =>
  secondLook.answer === 'unknown' && before.answer === 'bare' ?
    { answer: 'bare-then-failed', reading: before.reading, readError: secondLook.readError }
  : secondLook;

const presentedCause = (cause: UnreadCause): boolean => cause.answer !== 'unknown' && cause.reading.cure === 'closeLayer';

const retryWhen = (cause: UnreadCause, renders: string): string => (presentedCause(cause) ? 'the layer is closed' : `the screen ${renders}`);

const describeUnreadCause = (cause: UnreadCause): string => {
  if (cause.answer === 'unknown') return unreadWords(cause.readError);
  const bare = `every UI tree read was bare, the last one ${cause.reading.shape} holding ${cause.reading.contents}`;
  return cause.answer === 'bare' ? bare : `${bare}, and every read after it failed (${unreadWords(cause.readError)})`;
};

/**
 * A probe that read no tree, or only bare ones, does not know the app is outside the state, and a wipe cannot be
 * undone.
 */
export class UnreadTreeRefusal extends Error {
  readonly reason: string;

  constructor(state: string, rung: string, before: UnreadProbe, secondLook: UnreadProbe) {
    const cause = unreadCause(before, secondLook);
    const lead = 'the rung is DESTRUCTIVE (it wipes app state, and any device registration with it), and the detect probe before it ';
    const unknownState = `so whether the app is in "${state}" is unknown`;
    const retry = (once: string) => `Compare with screenshot; retry once ${once}`;
    const reason =
      cause.answer === 'unknown' ?
        lead +
        `never read ${cause.readError instanceof ScreenSizeUnread ? 'the screen size' : 'a UI tree'}, a second look included, ${unknownState} — ${describeUnreadCause(cause)}. ${retry(cause.readError instanceof ScreenSizeUnread ? 'the size reads' : 'the tree reads')}`
      : lead +
        `never read ${presentedCause(cause) ? "a UI tree that lists the app's content" : 'a RENDERED UI tree'}, a second look included — ` +
        `${describeUnreadCause(cause)} — ${unknownState}. ` +
        `${retry(retryWhen(cause, 'has rendered'))}, or run_flow "${rung}" runs it deliberately`;
    super(`Refused to run reach flow "${rung}" for state "${state}": ${reason}`);
    this.name = 'UnreadTreeRefusal';
    this.reason = reason;
  }
}

/** Not terminal: the loop fails one rung, and a declared fallback still gets its turn. */
class ReentryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReentryError';
  }
}

/**
 * `optional:` skips an ABSENT element. One that is present but refused fails the run, or the ladder would go on to a
 * costlier rung with the interstitial still on screen.
 */
class OptionalNotSkipped extends Error {
  constructor(refusal: NotSkippable) {
    super(`optional step not skipped: ${notSkippedWhy(refusal)} — ${refusal.message}`, { cause: refusal });
    this.name = 'OptionalNotSkipped';
  }
}

const notSkippedWhy = (e: NotSkippable): string =>
  e instanceof WithinRefusedError
    ? e.refused === 'noRoom'
      ? 'its within names a scroll view on this screen with no room to swipe it, which an earlier step must make'
      : e.refused === 'zone'
        ? "its within names a scroll view lying in iOS's home-indicator zone, which an earlier step must bring above its line"
        : 'its within names no scroll view to swipe, which no screen cures'
  : !(e instanceof FillValueFailure) ? 'its element is present, but the tap was refused'
  : e.fillValue === 'did-not-land' ? 'its field is present, but its value did not land'
  : 'averi refused its value before anything was typed';

type NotSkippable = (Error & (RefusedOnPresentElement | FillValueFailure)) | WithinRefusedError;

const notSkippable = (e: unknown): e is NotSkippable =>
  !noVerdictIn(e) &&
  (isRefusedOnPresentElement(e) ||
    e instanceof FillValueFailure ||
    (e instanceof WithinRefusedError && e.refused !== 'absent'));

/**
 * What the ladder must not escalate past: re-running flows cannot fix it, and the next rung may be the destructive one.
 */
const isTerminal = (e: unknown): boolean =>
  callCancelled() ||
  e instanceof SetupError ||
  e instanceof UnreadTreeRefusal ||
  e instanceof OptionalNotSkipped ||
  e instanceof PersistentReadError ||
  noVerdictIn(e);

const noVerdictIn = (e: unknown): boolean => {
  for (let at = e, depth = 0; at instanceof Error && depth < 16; at = at.cause, depth++) {
    if (at instanceof UserRegexError) return true;
  }
  return false;
};

type Detection = { answer: 'yes' } | { answer: 'no'; heldMs?: number } | UnreadProbe;

type Look = 'entry detect' | 're-detect' | 'wait' | 'assert' | 'optional probe' | 'settle';

interface Handed extends HandedLook {
  keepFloor?: boolean;
}

const learnedNothing = (d: Detection): d is UnreadProbe => d.answer === 'unknown' || d.answer === 'bare';

type StepPayload<K extends string> = Extract<Step, Record<K, unknown>>[K];

/** A flow's selectors are written against a known app; the MCP tools refuse an ambiguous match instead. */
const FLOW_AMBIGUITY: Ambiguity = 'first';

export type RunRequest = { state: string; flow?: string } | { state?: undefined; flow: string };

export const runRequestOf = (state?: string, flow?: string): RunRequest | undefined => {
  const s = state || undefined;
  const f = flow || undefined;
  return s !== undefined ? { state: s, flow: f } : f !== undefined ? { flow: f } : undefined;
};

/** Also the second look's window. */
export const DEFAULT_ENSURE_TIMEOUT_MS = 20_000;

export interface EngineOptions {
  /** Also pins the settle's cadence, which is otherwise the adapter's (docs/adr/0040). */
  pollMs?: number;
  tapTimeoutMs?: number;
  waitTimeoutMs?: number;
  ensureTimeoutMs?: number;
  optionalTimeoutMs?: number;
  reachRecheckMs?: number;
  /** Unset: the Verifier's own default. */
  assertTimeoutMs?: number;
  pinKeyDelayMs?: number;
  environment?: string;
  /** Set by a caller whose asserts follow this run in the same call; unset, the run has its own. */
  handOff?: ReadHandOff;
  /** Required, never defaulted to process.env: that would lack .env.averi. */
  env: EnvValues;
  /** Required: a caller that forgot it would silently reset the session's wipe count. */
  session: EngineSession;
}

export type EngineContext = Pick<EngineOptions, 'environment' | 'session'>;

/** Not an ElementNotFoundError: the element WAS there, so the skip must not say "(not present)". */
class LostAfterSighting extends MissedError {
  constructor(lost: ElementNotFoundError) {
    super(lost.message, lost.miss, { cause: lost });
    this.name = 'LostAfterSighting';
  }
}

/** The read error is joined on: the headline alone reads like a slow screen on a device that was never read. */
const skipReason = (e: unknown): string =>
  readErrorLine(errorMessage(e)) !== undefined ? failureQuote(e) : withMissNote(errorHeadline(e), missCarried(e));

const failureQuote = (e: unknown): string => {
  const readError = readErrorLine(errorMessage(e));
  return readError === undefined ? errorHeadline(e) : `${errorHeadline(e)} ${readError}`;
};

export class FlowEngine {
  private readonly trace: TraceEntry[] = [];
  /** The state whose ladder spent the run's one recovery pass. */
  private recoverySpentOn: string | undefined;
  /** The states and flows being ensured, outermost first; only nesting counts. */
  private readonly ensuring: string[] = [];
  private readonly session: EngineSession;
  private secrets = new Set<string>();
  private readonly wipes: WipesAhead;
  /** Above 0 inside an `optional:`. */
  private swallowDepth = 0;
  /** One ✗ line per failure, however many steps it passes through. */
  private readonly loggedFailures = new WeakSet<object>();
  /** Read-error advice already said: once per run. */
  private readonly advised = new Set<string>();
  private readonly pollMs: number;
  private readonly tapTimeoutMs: number;
  private readonly waitTimeoutMs: number;
  private readonly ensureTimeoutMs: number;
  private readonly optionalTimeoutMs: number;
  private readonly reachRecheckMs: number;
  private readonly assertTimeoutMs: number | undefined;
  private readonly pinKeyDelayMs: number;
  private readonly credentials: Credentials;
  private readonly acting: Omit<TapOptions, 'timeoutMs'>;
  private readonly eyes: Eyes;
  /** docs/adr/0030 */
  private readonly handOff: ReadHandOff;
  /**
   * Every device call goes through this one, so each action invalidates the kept read. Never use the constructor's
   * argument directly.
   */
  private readonly adapter: DeviceAdapter;

  private constructor(
    private readonly cfg: AveriConfig,
    adapter: DeviceAdapter,
    opts: EngineOptions,
  ) {
    this.wipes = new WipesAhead(cfg);
    ({ handOff: this.handOff, adapter: this.adapter } = ReadHandOff.watching(
      unhurriedBefore(adapter, () => this.wipes.isAhead()),
      opts.handOff,
    ));
    this.credentials = resolveCredentials(cfg, opts.env, opts.environment);
    this.pollMs = opts.pollMs ?? 500;
    this.tapTimeoutMs = opts.tapTimeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
    this.waitTimeoutMs = opts.waitTimeoutMs ?? 10_000;
    this.ensureTimeoutMs = opts.ensureTimeoutMs ?? DEFAULT_ENSURE_TIMEOUT_MS;
    this.optionalTimeoutMs = opts.optionalTimeoutMs ?? 1_500;
    this.reachRecheckMs = opts.reachRecheckMs ?? 2_000;
    this.assertTimeoutMs = opts.assertTimeoutMs;
    this.pinKeyDelayMs = opts.pinKeyDelayMs ?? 300;
    this.eyes = eyesOn(this.adapter, () => this.wipes.noneAfterRunning());
    this.acting = {
      ambiguous: FLOW_AMBIGUITY,
      ...(opts.pollMs !== undefined && { pollMs: opts.pollMs }),
      dismissals: keyboardDismissals(cfg),
      eyes: this.eyes,
    };
    this.session = opts.session;
  }

  static run(cfg: AveriConfig, adapter: DeviceAdapter, opts: EngineOptions, request: RunRequest): Promise<TraceEntry[]> {
    // Async, so a constructor throw is a rejection.
    return (async () => new FlowEngine(cfg, adapter, opts).runOnce(request))();
  }

  private async runOnce({ state, flow }: RunRequest): Promise<TraceEntry[]> {
    this.logEnvironment();
    await this.guard(async () => {
      if (state !== undefined) await this.wipes.beforeFlow(flow, () => this.ensureStateInner(state));
      if (flow !== undefined) await this.runFlowInner(flow);
    });
    return this.redactedTrace();
  }

  private logEnvironment(): void {
    const { environment, overriddenNames } = this.credentials;
    if (environment === undefined) return;
    this.log(
      `environment ${environment}`,
      overriddenNames.length > 0 ? `overrides: ${overriddenNames.join(', ')}` : undefined,
    );
  }

  private ensureStateInner(name: string): Promise<void> {
    const node = `states.${name}`;
    return this.within(node, () => this.ensureStateLadder(name, node));
  }

  private async within<T>(node: string, fn: () => Promise<T>): Promise<T> {
    this.ensuring.push(node);
    try {
      return await fn();
    } finally {
      this.ensuring.pop();
    }
  }

  /**
   * No step ran between the two entries, so the nested ladder would re-run the same rung and come back here forever.
   * Checked after the entry probe: a state that is detected on re-entry is fine.
   */
  private refuseReentry(name: string, node: string, probe: Detection): void {
    const at = this.ensuring.indexOf(node);
    if (at === this.ensuring.length - 1) return;
    const loop = this.ensuring.slice(at).join(' → ');
    const why =
      learnedNothing(probe) ?
        `none of this loop's states could be read on this probe (${describeUnreadCause(probe)}), ` +
        `so its rungs can only call each other; retry once ${retryWhen(probe, 'renders')}, or drop the requires: that closes the loop`
      : 'no state on this loop is on screen, so its rungs can only call each other; ' +
        'start from a screen one of them detects, or drop the requires: that closes the loop';
    throw new ReentryError(`ensure_state ${name} re-entered itself: ${loop} — ${why}`);
  }

  private async ensureStateLadder(name: string, node: string): Promise<void> {
    if (!defines('state', name, this.cfg)) throw new SetupError(unknownName('state', name, this.cfg));
    const state = this.cfg.states[name];
    const rungs = state.reach ?? [];
    const looking = (i: number, ...look: Parameters<typeof this.detects>) => this.wipes.lookingBefore(rungs, i, () => this.detects(...look));
    let probe = await looking(0, state.detect, 0, { handed: this.handed('entry detect', { cond: state.detect }) });
    if (probe.answer === 'yes') {
      this.log(`state ${name}`, 'already active');
      return;
    }
    this.refuseReentry(name, node, probe);
    if (!state.reach || state.reach.length === 0) {
      throw new SetupError(
        learnedNothing(probe) ?
          `State "${name}" could not be checked (${describeUnreadCause(probe)}) and it has no reach flows`
        : `Not in state "${name}" and it has no reach flows`,
      );
    }
    // Re-detect after EVERY rung: a cheap prelude that worked must protect the destructive rung behind it.
    for (const [i, flow] of state.reach.entries()) {
      const last = i === state.reach.length - 1;
      let failed = false;
      const destructive = flowItselfIsDestructive(this.cfg, flow);
      // The second look: before a destructive rung when the probe learned nothing, before any rung on a bare tree,
      // which may be a launch still drawing. It ends early on a held rendered "no" only with no wipe ahead:
      // docs/adr/0033. A failed read runs a cheap rung at once, as a relaunch may cure it.
      if (probe.answer === 'bare' || (destructive && learnedNothing(probe))) {
        const before = probe;
        // Transitive, unlike `destructive` above. Do not unify the two.
        probe = await looking(i, state.detect, this.ensureTimeoutMs, {
          look: 'second look',
          holdMs: this.wipes.noneAheadOf(state.reach, i) ? this.reachRecheckMs : undefined,
        });
        if (probe.answer === 'yes') {
          this.log(`state ${name}`, i === 0 ? 'already active' : `reached after ${state.reach[i - 1]}`);
          return;
        }
        if (probe.answer === 'no' && probe.heldMs !== undefined) {
          this.log(
            `state ${name}`,
            `second look: not detected, the screen held still ${formatSeconds(probe.heldMs)} — running ${flow} before the ${formatSeconds(this.ensureTimeoutMs)} window's end`,
          );
        }
        if (destructive && learnedNothing(probe)) {
          const refusal = new UnreadTreeRefusal(name, flow, before, probe);
          this.log(`⛔ reach ${flow}`, `refused: ${refusal.reason}`);
          throw refusal;
        }
      }
      if (destructive) {
        this.log(
          `⚠ reach ${flow}`,
          'this rung is DESTRUCTIVE — it wipes app state, and any device registration with it. ' +
            'If the app is on a RECOVERABLE screen (an inactivity timeout, an expired session), a ' +
            'cheaper non-destructive rung declared BEFORE this one would restore it instead',
        );
      }
      try {
        await this.wipes.running(state.reach, i, () => this.runFlowInner(flow));
      } catch (e) {
        // An optional step's refusal is about the screen, not the descriptor, and the rung may have reached the state
        // before it: probe once. No other terminal error gets a probe.
        if (e instanceof OptionalNotSkipped && (await this.detects(state.detect, 0)).answer === 'yes') {
          this.logFailed(`⚠ reach ${flow}`, `failed — ${failureQuote(e)} — state reached anyway`, e);
          this.log(`state ${name}`, `reached after ${flow}`);
          return;
        }
        if (isTerminal(e)) throw e;
        const why = failureQuote(e);
        if (last) {
          this.logFailed(`⚠ reach ${flow}`, `failed — ${why}`, e);
          if (await this.salvageThrowingLastRung(name, state, flow)) return;
          throw e;
        }
        failed = true;
        this.logFailed(`⚠ reach ${flow}`, `failed, escalating to ${state.reach[i + 1]} — ${why}`, e);
      }
      // Only a rung that completed and has another after it gets a grace window.
      const grace = last || failed ? 0 : this.reachRecheckMs;
      // Checked even after a failure: the flow may have reached the state before dying on a later step.
      probe = await looking(i + 1, state.detect, grace, {
        handed: this.handed('re-detect', { cond: state.detect, wipeAhead: !this.wipes.noneAfterRung(state.reach, i) }),
      });
      if (probe.answer === 'yes') {
        this.log(`state ${name}`, `reached after ${flow}`);
        return;
      }
    }
    try {
      const reached = (): Promise<void> => this.waitFor({ state: name }, this.ensureTimeoutMs, `state ${name} after reach flows`);
      await (this.sharesReads() ? this.handOff.producing(reached) : reached());
    } catch (e) {
      // The last rung's aftermath can raise a screen an earlier rung exists to clear.
      if (isTerminal(e) || !(await this.recoveryPass(name, state, 'timed out'))) throw e;
      return;
    }
    this.log(`state ${name}`, 'reached');
  }

  /**
   * A throw is a verdict on the flow, not the state: it may have reached the state first, and a login ending in its own
   * `wait:` throws where the ladder's final wait would time out. On false the caller rethrows the original error.
   */
  private async salvageThrowingLastRung(
    name: string,
    state: AveriConfig['states'][string],
    flow: string,
  ): Promise<boolean> {
    if ((await this.attempt(`salvage ${flow}`, () => this.detects(state.detect, 0)))?.answer === 'yes') {
      this.log(`state ${name}`, `reached after ${flow}`);
      return true;
    }
    return this.recoveryPass(name, state, `${flow} failed`);
  }

  /** Never the last rung, nor one not provably repeatable: a recovery must not wipe. */
  private async recoveryPass(
    name: string,
    state: AveriConfig['states'][string],
    why: string,
  ): Promise<boolean> {
    // One pass per run, not per state: `requires` nests ladders.
    const rungs = (state.reach ?? []).slice(0, -1).filter((f) => !flowIsDestructive(this.cfg, f));
    if (rungs.length === 0) return false;
    if (this.recoverySpentOn !== undefined) {
      this.log(
        `↻ no recovery ${name}`,
        `${why} — the run's one recovery pass was already spent on ${this.recoverySpentOn}`,
      );
      return false;
    }
    this.recoverySpentOn = name;
    this.log(
      `↻ recovery ${name}`,
      `${why} — re-running ${rungs.join(', ')} once (a late screen may need clearing)`,
    );
    for (const flow of rungs) {
      await this.attempt(`recovery ${flow}`, () => this.runFlowInner(flow));
      const reached = await this.attempt(`recovery ${flow}`, () =>
        this.detects(state.detect, this.reachRecheckMs),
      );
      if (reached?.answer === 'yes') {
        this.log(`state ${name}`, `reached after recovery ${flow}`);
        return true;
      }
    }
    return false;
  }

  /**
   * The error the caller will see is already decided, so a failure here is only a trace line. A user's pattern with no
   * verdict still propagates: docs/adr/0048.
   */
  private async attempt<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      if (callCancelled() || noVerdictIn(e)) throw e;
      this.logFailed(`⚠ ${label}`, `failed — ${failureQuote(e)}`, e);
      return undefined;
    }
  }

  /**
   * `windowMs` 0 is a single read. A failed read is no answer and does not throw, except a PersistentReadError, which
   * no rung can cure. `holdMs` ends the window early on a rendered "no" that held still: docs/adr/0033.
   */
  private async detects(
    cond: Condition,
    windowMs: number,
    { look, handed, holdMs }: { look?: 'second look'; handed?: HandedLook; holdMs?: number } = {},
  ): Promise<Detection> {
    const subject = `${describeCondition(cond)} treated as not detected${look === undefined ? '' : ` (${look} over ${formatSeconds(windowMs)})`}`;
    // A miss on a bare tree counts as bare even when the condition said `no`: the side that never wipes.
    let rendered = 0;
    let lastBareTree: UiNode | undefined;
    const hold = holdMs === undefined ? undefined : holdTracker(holdMs);
    // A handed-on read may only answer `yes`: what the ladder escalates or wipes on rests on fresh reads.
    const outcome = await this.handOff.producing(() =>
      pollTree(
        this.adapter,
        async (tree, { handedOn }) => {
          const verdict = await this.evaluate(cond, tree).catch((e: unknown) => {
            if (e instanceof ScreenSizeUnread) hold?.observe(undefined, monotonicNow());
            throw e;
          });
          if (verdict === 'yes') return 'yes' as const;
          if (handedOn) return undefined;
          if (isBareTreeMemo(tree)) lastBareTree = tree;
          else rendered++;
          const heldMs = hold?.observe(tree, monotonicNow());
          return heldMs === undefined ? undefined : { heldMs };
        },
        {
          timeoutMs: windowMs,
          pollMs: this.pollMs,
          first: handed?.first,
          afterHandedMiss: handed?.afterHandedMiss,
          ...(hold !== undefined && {
            observer: {
              read: ({ endedAt, error }) => {
                if (error !== undefined) hold.observe(undefined, endedAt);
              },
            },
          }),
        },
      ),
    );
    if (!outcome.timedOut) return outcome.value === 'yes' ? { answer: 'yes' } : { answer: 'no', heldMs: outcome.value.heldMs };
    const allBareTree = rendered === 0 ? lastBareTree : undefined;
    if (outcome.readError !== undefined && allBareTree === undefined) {
      this.log('⚠ detect', `${subject} — ${unreadWords(outcome.readError)}`);
      this.advise(unreadAdvice(outcome.readError));
    }
    // One rendered read makes it `no`, even if a later read failed.
    if (outcome.treesRead === 0 && outcome.readError !== undefined) return { answer: 'unknown', readError: outcome.readError };
    if (allBareTree !== undefined) {
      const probe: UnreadProbe = { answer: 'bare', reading: bareReadingOf(allBareTree) };
      this.log('⚠ detect', `${subject} — ${describeUnreadCause(probe)}`);
      return probe;
    }
    return { answer: 'no' };
  }

  private async runFlowInner(name: string): Promise<void> {
    if (!defines('flow', name, this.cfg)) throw new SetupError(unknownName('flow', name, this.cfg));
    const flow = this.cfg.flows[name];
    const requires = flow.requires;
    if (requires) await this.wipes.beforeStepsOf(name, () => this.within(`flows.${name}`, () => this.ensureStateInner(requires)));
    this.log(`flow ${name}`, 'start');
    await this.wipes.inFlow(name, () => this.eachStep(flow.steps));
    this.log(`flow ${name}`, 'done');
  }

  private async eachStep(steps: Step[]): Promise<void> {
    for (const [i, step] of steps.entries()) await this.wipes.beforeSteps(steps.slice(i + 1), () => this.runStep(step));
  }

  /** `presenceMs`: the presence window of an `optional:`'s own tap. */
  private async runStep(step: Step, presenceMs?: number): Promise<void> {
    try {
      await this.dispatchStep(step, presenceMs);
    } catch (e) {
      // Steps log only on success, so the failing one is named here, unless an enclosing `optional:` will skip it. A
      // terminal error is never skipped.
      throw this.failed(step, this.swallowDepth > 0 && notSkippable(e) ? new OptionalNotSkipped(e) : e);
    }
  }

  private failed(step: Step, e: unknown): unknown {
    const seen = typeof e === 'object' && e !== null && this.loggedFailures.has(e);
    if ((this.swallowDepth === 0 || isTerminal(e)) && !seen) {
      this.logFailed(`✗ ${stepSummary(step, this.adapter.platform)}`, `failed — ${failureQuote(e)}`, e);
      if (typeof e === 'object' && e !== null) this.loggedFailures.add(e);
    }
    return e;
  }

  private async dispatchStep(step: Step, presenceMs?: number): Promise<void> {
    if ('android' in step || 'ios' in step) return this.runPlatformOverride(step, presenceMs);
    if ('launch' in step) return this.runLaunch(step.launch);
    if ('tap' in step) {
      const { spec, timeoutMs } = splitTapSpec(step.tap);
      return presenceMs === undefined ? this.tapSpec(spec, timeoutMs ?? this.tapTimeoutMs) : this.probedTap(spec, timeoutMs ?? presenceMs);
    }
    if ('type' in step) return this.runType(step.type);
    if ('type_pin' in step) return this.runTypePin(step.type_pin);
    if ('swipe' in step) return this.runSwipe(step.swipe);
    if ('scroll_until' in step) return this.runScrollUntil(step.scroll_until);
    if ('fill' in step) return this.runFill(step.fill);
    if ('assert' in step) return this.runAssert(step.assert);
    if ('wait' in step) return this.runWait(step.wait);
    if ('branch' in step) return this.runBranch(step.branch);
    if ('optional' in step) return this.runOptional(step.optional);
    throw new Error(`Unhandled step: ${JSON.stringify(step)}`);
  }

  private async runPlatformOverride(step: Step, presenceMs?: number): Promise<void> {
    const variant = this.platformVariant(step);
    if (variant) await this.dispatchStep(variant, presenceMs); // the ✗ line is the outer step's
    else this.log('skip', `no ${this.adapter.platform} variant for platform-specific step`);
  }

  private platformVariant(step: Step): Step | undefined {
    if (!('android' in step || 'ios' in step)) return step;
    const variant = (step as { android?: Step; ios?: Step })[this.adapter.platform];
    return variant === undefined ? undefined : this.platformVariant(variant);
  }

  private async runLaunch(spec: StepPayload<'launch'>): Promise<void> {
    const appId = appIdOf(this.cfg, this.adapter.platform);
    if (appId === undefined) throw new SetupError(`averi.yaml has no app.${this.adapter.platform} section`);
    const launched = await launchApp(this.adapter, this.cfg, this.session, { ...spec, appId }, (failure, wiped) => {
      this.log(WIPE_LABEL, wiped);
      return failure;
    });
    this.log('launch', launchedLine(launched));
    if (launched.note !== undefined) this.log('⚠ launch', launched.note);
    this.advise(launched.readAdvice);
    if (launched.wiped !== undefined) this.log(WIPE_LABEL, launched.wiped);
  }

  private async runType(spec: StepPayload<'type'>): Promise<void> {
    const { value, secret } = this.resolveValue(spec.value);
    await typeIntoFocused(this.adapter, value);
    this.log('type', secret ? '***' : value);
  }

  private async runTypePin(spec: StepPayload<'type_pin'>): Promise<void> {
    const { value: raw, secret } = this.resolveValue(spec.value);
    // Formatting in the credential ("111-111-111") is display, not keystrokes.
    const pin = raw.replace(/\D/g, '');
    // With no digits it would type nothing and pass. The value is not quoted: it may be a secret.
    if (pin === '') {
      throw new SetupError(
        `type_pin ${JSON.stringify(spec.value)} has no digits — a PIN is typed digit by digit and everything ` +
          'else is dropped as formatting, so nothing would be typed; give it a value with digits, and retry',
      );
    }
    if (secret) this.secrets.add(pin);
    const rounds = spec.twice ? 2 : 1;
    for (let round = 0; round < rounds; round++) {
      if (spec.keypad) {
        const { id_pattern, text_pattern } = spec.keypad;
        for (const digit of pin) {
          const key: ElementSpec = id_pattern !== undefined
            ? { id: id_pattern.replace('{digit}', digit) }
            : { text: text_pattern!.replace('{digit}', digit) };
          await this.tapSpec(key, this.tapTimeoutMs, { digit: true });
        }
      } else {
        // One keystroke at a time: auto-advancing OTP boxes drop bulk-typed text.
        for (const digit of pin) {
          await this.adapter.typeText(digit);
          await sleep(this.pinKeyDelayMs);
        }
      }
    }
    this.log('type_pin', `${pin.length} digits${rounds === 2 ? ', twice' : ''}`);
  }

  private async runSwipe(spec: StepPayload<'swipe'>): Promise<void> {
    const times = spec.times ?? 1;
    const { note } = await swipeScreen(this.adapter, { direction: spec.direction, meaning: 'finger', times });
    const stroke = `${spec.direction}${times > 1 ? ` ×${times}` : ''}`;
    if (note === undefined) this.log('swipe', stroke);
    else this.log('⚠ swipe', `${stroke} — ${note}`);
  }

  private async runScrollUntil(spec: ScrollUntilSpec): Promise<void> {
    const { element, timeout, ...rest } = spec;
    const result = await scrollUntilVisible(this.adapter, element, {
      ...rest,
      remedy: 'spec',
      eyes: this.eyes,
      timeoutMs: timeout === undefined ? undefined : parseDuration(timeout),
    });
    // The `unlocated` keyboard is asked on its own: stopHedges says nothing of a stop with a covering surface.
    const warned = result.clipped.length > 0 || result.covered !== undefined || stopHedges(result) !== undefined || result.keyboard?.state === 'unlocated';
    this.log(
      warned ? '⚠ scroll_until' : 'scroll_until',
      `${describeElementSpec(element)} ${describeScrollResult(result)}`,
    );
  }

  private async runFill(fill: StepPayload<'fill'>): Promise<void> {
    const { value: rawValue, clear, dismissKeyboard: closeKeyboard, ...spec } = fill;
    const { value, secret } = this.resolveValue(rawValue);
    const filled = await this.tracingDismissal('⚠ fill', describeElementSpec(spec), () =>
      fillField(this.adapter, spec, value, {
        ...this.acting,
        clear,
        timeoutMs: this.tapTimeoutMs,
        ...this.handed('settle'),
        // The value poll keeps the engine's cadence, not the settle's: its rounds are the window a late value has to
        // land in.
        valuePollMs: this.pollMs,
      }),
    );
    const said = fillStepText(filled, { step: describeElementSpec(spec), shown: secret ? '***' : value });
    // Logged before the keyboard is dismissed: a dismissal that throws must not take them down.
    for (const caveat of said.caveats) this.log(caveat.action, caveat.text);
    let closed: DismissResult = {};
    if (closeKeyboard) {
      closed = await this.tracingGuardFailure('⚠ fill', () =>
        dismissKeyboard(this.adapter, this.acting),
      );
    }
    if (closed.warning !== undefined) this.log('⚠ fill', `${describeElementSpec(spec)}: ${closed.warning}`);
    this.log(said.line.action, said.line.text + (closed.hiddenBy === undefined ? '' : `; keyboard hidden by ${closed.hiddenBy}`));
  }

  private async runAssert(specs: StepPayload<'assert'>): Promise<void> {
    const verifier = new Verifier(this.adapter, {
      pollMs: this.pollMs,
      timeoutMs: this.assertTimeoutMs,
      handOff: this.handOff,
      handed: this.handed('assert'),
    });
    const results = await verifier.assertAll(specs);
    for (const r of results) this.log(r.pass ? 'assert PASS' : 'assert FAIL', resultText(r));
    for (const r of results) this.advise(r.readAdvice);
    const failed = results.filter((r) => !r.pass);
    if (failed.length > 0) {
      throw new Error(
        `${failed.length}/${results.length} flow asserts failed:\n` +
          failed.map((r) => `  FAIL ${resultText(r)}`).join('\n'),
      );
    }
  }

  private async runWait(spec: StepPayload<'wait'>): Promise<void> {
    const timeoutMs = spec.timeout !== undefined ? parseDuration(spec.timeout) : this.waitTimeoutMs;
    const cond: Condition = spec.element ? { element: spec.element } : { state: spec.state };
    await this.handOff.producing(() => this.waitFor(cond, timeoutMs, describeCondition(cond), this.handed('wait', { cond })));
    this.log('wait', describeCondition(cond));
  }

  /**
   * Arm i only when every earlier arm is `no`: an undecided one might win once the app renders. It never takes a
   * handed-on read, where a `no` is an absence on an old tree.
   */
  private async runBranch(arms: StepPayload<'branch'>): Promise<void> {
    const poll = () =>
      this.pollUntil(
        async (tree) => {
          for (const a of arms) {
            const round = pollOnVerdict(await this.evaluate(a.when, tree), a);
            if (round !== undefined) return round;
          }
          return undefined;
        },
        this.waitTimeoutMs,
        `any branch condition (${arms.map((a) => describeCondition(a.when)).join(' | ')})`,
      );
    const arm = await this.wipes.beforeSteps(
      arms.flatMap((a) => a.do),
      () => this.handOff.producing(poll),
    );
    this.log('branch', `matched ${describeCondition(arm.when)}`);
    await this.eachStep(arm.do);
  }

  private async runOptional(steps: StepPayload<'optional'>): Promise<void> {
    this.swallowDepth++;
    try {
      await this.runOptionalSteps(steps);
    } finally {
      this.swallowDepth--;
    }
  }

  private async runOptionalSteps(steps: StepPayload<'optional'>): Promise<void> {
    for (const [i, s] of steps.entries()) {
      try {
        await this.wipes.beforeSteps(steps.slice(i + 1), () => this.runStep(s, this.optionalTimeoutMs));
      } catch (e) {
        if (isTerminal(e)) throw e;
        // "(not present)" only for an ElementNotFoundError; every other skip quotes its own failure.
        const reason = e instanceof ElementNotFoundError ? withMissNote('(not present)', e.miss) : `(${skipReason(e)})`;
        this.log('optional', `skipped ${this.optionalSubject(s)} ${reason}`);
        this.advise(readAdviceCarried(e));
      }
    }
  }

  private optionalSubject(step: Step): string {
    const variant = this.platformVariant(step);
    return variant !== undefined && 'tap' in variant ? describeElementSpec(splitTapSpec(variant.tap).spec) : 'step';
  }

  /**
   * `presenceMs` bounds the presence check only: settling needs two reads, and one Android dump alone can take 1-3 s.
   * Once sighted, the tap gets the normal budget.
   */
  private async probedTap(spec: ElementSpec, presenceMs: number): Promise<void> {
    await this.handOff.producing(() =>
      resolvePresent(this.adapter, spec, { ...this.acting, timeoutMs: presenceMs, ...this.handed('optional probe') }),
    );
    try {
      await this.tapSpec(spec, this.tapTimeoutMs);
    } catch (e) {
      throw e instanceof ElementNotFoundError ? new LostAfterSighting(e) : e;
    }
  }

  /** `digit` drops the tap line, never the warnings. */
  private async tapSpec(spec: ElementSpec, timeoutMs: number, { digit = false }: { digit?: boolean } = {}): Promise<void> {
    const { disabled, landsOn } = await this.tracingDismissal('⚠ tap', describeElementSpec(spec), () =>
      tapElement(this.adapter, spec, { ...this.acting, timeoutMs, ...this.handed('settle'), ...(digit && { samePlaceAgain: true }) }),
    );
    if (disabled === true) this.log('⚠ tap', DISABLED_TAP);
    if (!digit) this.log('tap', `${describeElementSpec(spec)}${landsOn === undefined ? '' : ` (${landsOn.said})`}`);
  }

  /** Logged on failure too, before the step's ✗ line: the key press happened whether or not the step survived it. */
  private async tracingDismissal<T extends TapSaid>(
    action: '⚠ tap' | '⚠ fill',
    what: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const result = await this.tracingGuardFailure(action, run);
    if (result.keyboardHidden !== undefined) this.log(action, result.keyboardHidden);
    if (result.moved !== undefined) this.log(action, movedTapText(what, result.moved));
    if (result.liesOn !== undefined) this.log(action, `${what}: ${result.liesOn}`);
    return result;
  }

  private async tracingGuardFailure<T>(action: '⚠ tap' | '⚠ fill', run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof KeyboardGuardError) this.log(action, e.traceLine);
      throw e;
    }
  }

  /**
   * With a wipe ahead a look takes no more of the kept read, and pauses as long, as without sharing: the state that
   * would save the app may arrive in that time. A condition asking an absence takes nothing. docs/adr/0030
   */
  private handed(
    look: Look,
    { cond, wipeAhead = !this.wipes.noneAfterRunning() }: { cond?: Condition; wipeAhead?: boolean } = {},
  ): Handed {
    const asksGone = cond !== undefined && asksAbsence(cond, (name) => this.detectOf(name));
    const { sharedLook } = this.handOff;
    switch (look) {
      case 'entry detect':
      case 'wait':
        return asksGone || wipeAhead ? {} : sharedLook;
      case 're-detect':
      case 'assert':
        if (asksGone) return {};
        return wipeAhead ? { first: this.handOff, afterHandedMiss: 'pause' } : sharedLook;
      case 'optional probe':
        return wipeAhead ? { ...sharedLook, afterHandedMiss: 'pause' } : sharedLook;
      case 'settle':
        return { first: this.handOff, keepFloor: wipeAhead };
    }
  }

  private sharesReads(): boolean {
    return this.wipes.noneAfterRunning();
  }

  private detectOf(name: string): Condition {
    if (!defines('state', name, this.cfg)) throw new SetupError(unknownName('state', name, this.cfg));
    return this.cfg.states[name].detect;
  }

  private evaluate(cond: Condition, tree: UiNode): Promise<Verdict> {
    return evaluateCondition(cond, tree, {
      detectOf: (name) => this.detectOf(name),
      viewport: (opts) => this.adapter.viewport(opts),
    });
  }

  private async waitFor(cond: Condition, timeoutMs: number, what: string, handed?: HandedLook): Promise<void> {
    await this.pollUntil(
      async (tree) => pollOnVerdict(await this.evaluate(cond, tree), true),
      timeoutMs,
      what,
      { cond, handed },
    );
  }

  private async pollUntil<T>(
    fn: (tree: UiNode) => Promise<T | undefined | typeof Undecided>,
    timeoutMs: number,
    what: string,
    { cond, handed }: { cond?: Condition; handed?: HandedLook } = {},
  ): Promise<T> {
    const outcome = await pollTree(this.adapter, fn, {
      timeoutMs,
      pollMs: this.pollMs,
      first: handed?.first,
      afterHandedMiss: handed?.afterHandedMiss,
    });
    if (!outcome.timedOut) return outcome.value;
    const lastTree = await markedForMiss(this.adapter, outcome, cond === undefined ? undefined : missedElement(cond));
    throw waitTimeoutError(cond, what, timeoutMs, lastReadOf(outcome, lastTree));
  }

  private resolveValue(raw: string): ResolvedValue {
    const resolved = this.credentials.resolve(raw);
    if (resolved.secret) this.secrets.add(resolved.value);
    return resolved;
  }

  private advise(advice: string | undefined): void {
    if (advice === undefined || this.advised.has(advice)) return;
    this.advised.add(advice);
    this.log(READ_ADVICE, advice);
  }

  private logFailed(action: string, detail: string, e: unknown): void {
    this.log(action, detail);
    this.advise(readAdviceCarried(e));
  }

  private log(action: string, detail?: string): void {
    this.trace.push({ action: this.redact(action), detail: detail === undefined ? undefined : this.redact(detail) });
  }

  private redact(text: string): string {
    return redactSecrets(text, this.secrets);
  }

  /** Redacted again: a line may have been logged before a later step resolved a secret in it. */
  private redactedTrace(): TraceEntry[] {
    return this.trace.map((t) => ({ action: this.redact(t.action), detail: t.detail === undefined ? undefined : this.redact(t.detail) }));
  }

  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const message = this.redact(errorMessage(e));
      // The error's message already says this advice.
      const carried = readAdviceCarried(e);
      const said = carried === undefined ? undefined : this.redact(carried);
      const trace = this.redactedTrace().filter((t) => t.action !== READ_ADVICE || t.detail !== said);
      const steps = trace.filter((t) => !t.action.startsWith('environment '));
      throw new FlowError(
        steps.length === 0 ? message : (
          `${message}\n\nSteps that ran before the failure:\n${formatTrace(trace)}`
        ),
        trace,
      );
    }
  }
}

/** Never the value: it may be a credential. */
export function stepSummary(step: Step, platform: 'android' | 'ios'): string {
  const s = step as Record<string, unknown>;
  if ('android' in s || 'ios' in s) {
    const variant = s[platform] as Step | undefined;
    return variant === undefined ? `${platform} variant (none declared)` : stepSummary(variant, platform);
  }
  const kind = Object.keys(s)[0] ?? 'step';
  const payload = s[kind];
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return kind;
  const p = payload as Record<string, unknown>;
  const specSource = kind === 'wait' || kind === 'scroll_until' ? p.element : kind === 'tap' || kind === 'fill' ? p : undefined;
  if (specSource !== null && typeof specSource === 'object') {
    const described = describeElementSpec(selectorOnly(specSource as Record<string, unknown>));
    if (described !== '') return `${kind} ${described}`;
  }
  if (kind === 'wait' && typeof p.state === 'string') return `wait state:${JSON.stringify(p.state)}`;
  if (kind === 'swipe' && typeof p.direction === 'string') return `swipe ${p.direction}`;
  return kind;
}

/** Not after the `noIdListed` note: there is no listed id to wait on. */
const WAIT_ON_A_LISTED_ID = 'or wait on an id idb does list';

const missedElement = (cond: Condition): ElementSpec | undefined => (cond.absent ? undefined : cond.element);

export function waitTimeoutHint(
  cond: Condition | undefined,
  last: LastRead,
): { hint?: string; miss?: Miss } {
  const element = cond === undefined ? undefined : missedElement(cond);
  const miss = missOf({ ...last, target: element });
  if (element === undefined && !missUndecided(miss)) return {};
  const note = missNote(miss);
  return { hint: miss.of === 'idUnlisted' ? `${note}, ${WAIT_ON_A_LISTED_ID}` : note, miss };
}

/** After a failed read the error carries no miss: docs/adr/0043. */
export function waitTimeoutError(
  cond: Condition | undefined,
  what: string,
  timeoutMs: number,
  last: LastRead,
): Error {
  const { hint, miss } = waitTimeoutHint(cond, last);
  const message = pollTimeoutMessage(what, timeoutMs, last.readError, hint === undefined ? [] : [hint]);
  return miss !== undefined && carriable(miss) && hint !== undefined ? new MissedError(message, miss) : timeoutError(message, last.readError);
}

function splitTapSpec(tap: TapSpec): { spec: ElementSpec; timeoutMs: number | undefined } {
  const { timeout, ...spec } = tap;
  return { spec, timeoutMs: timeout !== undefined ? parseDuration(timeout) : undefined };
}
