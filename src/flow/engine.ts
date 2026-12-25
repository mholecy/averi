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
import { carriable, lastReadOf, missCarried, MissedError, missNote, missOf, missUndecided, READ_ADVICE, readAdviceCarried, timeoutError, unreadAdvice, unreadWords, withMissNote, type LastRead, type Miss } from '../ui-tree/miss.js';
import { isBareTreeMemo, type Verdict } from '../ui-tree/verdict.js';
import { monotonicNow } from '../util/clock.js';
import { formatSeconds, parseDuration } from '../util/duration.js';
// The engine quotes a thrown error by its first line (errorHeadline; a failed read's parenthesis joined on,
// `failureQuote`): a trace entry is a headline, and the rest of a FlowError's message is the trace it already carries —
// repeating it inside itself reads as a second failure.
import { errorHeadline, errorMessage } from '../util/error-message.js';
import { sleep } from '../util/sleep.js';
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
import { WipesAhead } from './wipes-ahead.js';
import { launchApp, launchedLine, WIPE_LABEL, type EngineSession } from './launch.js';
import { redactSecrets, resolveCredentials, type Credentials, type EnvValues, type ResolvedValue } from './credentials.js';

export interface TraceEntry {
  action: string;
  detail?: string;
}

/**
 * The one rendering of a trace. It lives here, beside the TraceEntry it
 * renders, because a FAILING flow carries its own trace in the error message
 * (FlowError) — so the formatter has to be reachable from the engine itself,
 * not from the run layer that imports the engine.
 */
export const formatTrace = (trace: TraceEntry[]): string =>
  trace.map((t) => (t.detail === undefined ? t.action : `${t.action}: ${t.detail}`)).join('\n');

/**
 * A flow failure that carries the steps that DID run.
 *
 * A successful run returns its trace; a failing one carries it too, beside
 * the final message ("Timed out after 20000ms waiting for state logged_in"),
 * because that is exactly when the trace is worth most. It is the only way to
 * see which reach flows ran, how far each got, and, with `clearState` in the
 * mix, what the attempt already cost. The trace is appended to `message` (MCP
 * surfaces only the message) and kept structured on `trace` for callers that
 * want the entries.
 */
export class FlowError extends Error {
  constructor(
    message: string,
    readonly trace: TraceEntry[],
  ) {
    super(message);
    this.name = 'FlowError';
  }
}

/**
 * A detect probe that learned nothing about the screen: `unknown` — every
 * read failed, the probe never saw the device — or `bare` — every tree it
 * read was bare (ui-tree/bare-tree.ts: only wrappers and unlabeled
 * decoration, a launch's decor or splash), so a miss in it says nothing
 * about the state. `reading` is the last bare tree's reading
 * (ui-tree/bare-tree.ts#bareReadingOf: its shape, whether it is a presented
 * layer listed alone — a rendered screen no wait changes — and what it holds
 * worded so), for the line that says so. Exported because the refusal below
 * is built from two of them.
 */
export type UnreadProbe = { answer: 'unknown'; readError: Error } | { answer: 'bare'; reading: BareReading };

/**
 * What the probe before a destructive rung and its second look learned
 * TOGETHER — the refusal's cause. The second look alone would word both
 * mixed orders wrong: a bare entry read followed by a second look whose every
 * read failed would say "never read a UI tree" (the entry had read one), and
 * a failed entry read followed by a bare second look "every read was bare"
 * (the entry's had failed). So: if the second look read a tree it was bare,
 * and it is the latest one (`bare` — "every UI TREE read was bare" stays true
 * of a failed entry read, which read no tree); if only the entry read one,
 * the cause is that reading AND the second look's failure (`bare-then-failed`);
 * only when neither read any tree is it `unknown`.
 */
type UnreadCause = UnreadProbe | { answer: 'bare-then-failed'; reading: BareReading; readError: Error };

const unreadCause = (before: UnreadProbe, secondLook: UnreadProbe): UnreadCause =>
  secondLook.answer === 'unknown' && before.answer === 'bare' ?
    { answer: 'bare-then-failed', reading: before.reading, readError: secondLook.readError }
  : secondLook;

/**
 * Whether `cause`'s last bare tree was a presented layer listed alone with no spinner (its BareReading's `cure`,
 * `closeLayer`): the screen is rendered, and no wait changes that read.
 */
const presentedCause = (cause: UnreadCause): boolean => cause.answer !== 'unknown' && cause.reading.cure === 'closeLayer';

/**
 * What a retry waits for after `cause`: the presented layer closed when its last bare tree was one listed alone
 * (`presentedCause`), else the screen rendered — `renders` the tense of the sentence it ends.
 */
const retryWhen = (cause: UnreadCause, renders: string): string => (presentedCause(cause) ? 'the layer is closed' : `the screen ${renders}`);

/**
 * What an unread probe (or the refusal's cause) learned, as one clause:
 * `last UI tree read failed: …` (ui-tree/miss.ts#unreadWords, the error's first line) or `every UI tree read was bare, the last
 * one 7 nodes (roles: …) holding nothing of the app's (only wrappers, unlabeled decoration, or iOS's status bar and launch icon)`
 * — its shape and what it holds are that tree's BareReading, so a presented
 * layer listed alone holds ui-tree/bare-tree.ts#PRESENTED_ALONE_CONTENTS. One
 * spelling for the probe's `⚠ detect` line, the no-reach SetupError, the
 * re-entry and the refusal, so they cannot drift apart; each sentence around
 * it is its own, its retry `retryWhen`'s.
 */
const describeUnreadCause = (cause: UnreadCause): string => {
  if (cause.answer === 'unknown') return unreadWords(cause.readError);
  const bare = `every UI tree read was bare, the last one ${cause.reading.shape} holding ${cause.reading.contents}`;
  return cause.answer === 'bare' ? bare : `${bare}, and every read after it failed (${unreadWords(cause.readError)})`;
};

/**
 * The ladder declined to run a DESTRUCTIVE rung because the detect probe
 * right before it never read a UI tree (docs/bugs/2026-10-06-ios-idb-empty-
 * tree-persists-on-pin-screen.md: idb returned a 0×0 Application for minutes
 * on a rendered screen, and every probe read that as "not in state") — or
 * read only BARE trees (docs/bugs/2026-10-06-second-look-reads-android-
 * decor-as-not-in-state.md: Android's decor-only tree for ~9 s of a cold
 * launch, WDA's 7-node splash). On such a device "not in state" is not
 * knowledge, and the rung's cost — a wiped app and its device registration
 * — is not undone by the tree coming back a minute later. Not a SetupError:
 * the descriptor is fine, the device was not read. Terminal like one
 * (`isTerminal`). The cause is what that probe and its second look learned
 * together (`UnreadCause`), so each kind is worded with what was read and
 * the kinds cannot be confused.
 */
export class UnreadTreeRefusal extends Error {
  /** Why, without the headline — the ladder's `⛔ reach` trace line is this, so the two cannot drift apart. */
  readonly reason: string;

  constructor(state: string, rung: string, before: UnreadProbe, secondLook: UnreadProbe) {
    const cause = unreadCause(before, secondLook);
    const lead = 'the rung is DESTRUCTIVE (it wipes app state, and any device registration with it), and the detect probe before it ';
    // The two kinds share every clause but the cause's and the retry's, in
    // a different order: the unread wording is pinned, so the parts are
    // spelled once and each kind arranges them. A bare cause that is a
    // presented layer listed alone (`presentedCause`) is a rendered screen,
    // so its read is not called unrendered.
    const unknownState = `so whether the app is in "${state}" is unknown`;
    const retry = (once: string) => `Compare with screenshot; retry once ${once}`;
    const reason =
      cause.answer === 'unknown' ?
        lead +
        `never read a UI tree, a second look included, ${unknownState} — ${describeUnreadCause(cause)}. ${retry('the tree reads')}`
      : lead +
        `never read ${presentedCause(cause) ? "a UI tree that lists the app's content" : 'a RENDERED UI tree'}, a second look included — ` +
        `${describeUnreadCause(cause)} — ${unknownState}. ` +
        `${retry(retryWhen(cause, 'has rendered'))}, or run_flow "${rung}" runs it deliberately`;
    super(`Refused to run reach flow "${rung}" for state "${state}": ${reason}`);
    this.name = 'UnreadTreeRefusal';
    this.reason = reason;
  }
}

/**
 * A state ensured again from inside its own ensure, and not detected on that
 * entry — a reach rung whose `requires:` leads back round (FlowEngine's
 * `refuseReentry`). Deliberately NOT terminal (`isTerminal` does not list
 * it): the loop is one rung's way in failing, not the descriptor being
 * broken, so the ladder logs `⚠ reach <rung>: failed — …re-entered itself…`,
 * re-checks detect and escalates to its next rung exactly as for any rung
 * that threw — a declared fallback (`reach: [login, hard_login]`) still gets
 * its turn, and a destructive one still meets the never-wipes-blind second
 * look. When the looping rung is the last, salvage and the recovery pass run
 * as usual and this, the original error, is rethrown. Termination is bounded
 * — a state is on the `ensuring` stack at most once — but the bound is the
 * product of the loop's rung counts, not their sum: every rung of every
 * state on the loop is tried at every depth (measured: n states each with
 * two rungs requiring the next costs 2^(n+2)−3 reads, 253 at n = 6). No
 * step runs in a re-entry subtree — each rung fails on its `requires:`
 * before its first step — so it costs reads only, never a tap.
 */
class ReentryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReentryError';
  }
}

/**
 * An `optional:` step whose element was PRESENT and which the interaction
 * module refused to tap (owner's decision —
 * docs/bugs/2026-10-09-android-compose-button-text-refused-as-under-its-own-button.md,
 * item 3): an error carrying interact's RefusedOnPresentElement marker (the
 * target's centre off the screen or under a node drawn over it; the soft
 * keyboard over it with nothing sent), raised by an optional tap or by a
 * nested step's tap (a fill's focus tap) — and, by the same decision, a
 * fill whose value did not land or was refused (interact/fill.ts#
 * FillValueFailure; see notSkippedWhy). `optional:` skips an ABSENT
 * element; this one is on screen, so the interstitial the step exists for IS
 * there, and skipping it ran the flow on — measured: mp-native's
 * `login_registered` rung skipped a refused `optional: tap { text: "LOGIN" }`,
 * its `wait:` failed, and the ladder went on to `login`, the rung that
 * spends a device registration. Terminal (`isTerminal`) for that reason: the
 * ladder probes `detect` once (the rung may have reached the state first —
 * then the call passes), and otherwise neither escalates past it nor
 * salvages it — even where a later rung might have cleared the screen: the
 * owner chose "never escalate past a present-but-refused element". The refusal is the
 * `cause`; the message says why it was not skipped, then quotes it.
 *
 * It is raised too (D81) for a `scroll_until` whose `within` names no scroll view for any reason but `absent`
 * (interact/within.ts#WithinRefusedError): several matches, a match in no scroll view, one that scrolls only across
 * the stroke, a tree that lists no scroll view (idb) — an authoring error no screen cures, terminal like a config
 * refusal. An `absent` one is skipped: the list, like the interstitial, may not be on this screen. One whose named
 * scroll view has no room for a swipe (`noRoom`: the keyboard over it, too little of it on screen, D80) is terminal
 * too, with its own reason: the list IS on this screen, so skipping would run on as if it had been scrolled — the room
 * is an earlier step's to make (hide the keyboard), as a refused tap's cover is. So is one lying wholly in iOS's home
 * indicator zone (`zone`, A221), which an earlier step brings above the zone's line.
 *
 * Only an `optional:` raises it. The same refusal outside one is the step's
 * plain failure and a rung that throws it escalates — the owner's decision is
 * about what `optional:` may swallow.
 */
class OptionalNotSkipped extends Error {
  constructor(refusal: NotSkippable) {
    super(`optional step not skipped: ${notSkippedWhy(refusal)} — ${refusal.message}`, { cause: refusal });
    this.name = 'OptionalNotSkipped';
  }
}

/**
 * Why OptionalNotSkipped's step was not skipped, said before the refusal it
 * quotes. A fill that failed on its value (interact/fill.ts#FillValueFailure;
 * owner's decision) is the same finding as a refused tap: its text did not
 * land after the focus tap (a half-typed login must not run on), or averi
 * refused its value before anything was typed (a broken value, not an absent
 * field — the field was never even looked for).
 */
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

/** What an enclosing `optional:` fails on instead of skipping (OptionalNotSkipped). */
type NotSkippable = (Error & (RefusedOnPresentElement | FillValueFailure)) | WithinRefusedError;

/**
 * Does an enclosing `optional:` turn `e` into OptionalNotSkipped instead of skipping it? A `within` refusal only when
 * it is not `absent` (D81). Never one a user's pattern with no verdict caused (`noVerdictIn`): no tap was refused on
 * it, and it fails the flow as it came (`isTerminal`).
 */
const notSkippable = (e: unknown): e is NotSkippable =>
  !noVerdictIn(e) &&
  (isRefusedOnPresentElement(e) ||
    e instanceof FillValueFailure ||
    (e instanceof WithinRefusedError && e.refused !== 'absent'));

/**
 * An error the ladder must NOT escalate past, nor hand to salvage: re-running
 * flows cannot fix it, and the next rung may be the destructive one. A
 * SetupError is a broken descriptor; an UnreadTreeRefusal is a nested ladder
 * (a rung's `requires:`) that already refused — escalating the OUTER ladder
 * past it would run the wipe the inner one declined; an OptionalNotSkipped
 * is a rung's interstitial that is on screen and could not be tapped — the
 * next rung would run on the screen the cheap one was written for. A
 * PersistentReadError (D21, adapters/types.ts) too — a tree read no wait cures,
 * idb's wedged accessibility service: not an absent element for `optional:`
 * to skip, and nothing a rung, a re-run or the next rung can cure (a relaunch
 * was measured 0 of 5), so the ladder stops on it, and the final wait's
 * recovery pass does not run on it either. A UserRegexError too, or an error
 * caused by one (`noVerdictIn`, ADR 0048): a user's pattern stopped at its
 * bound is no verdict, so not an absent element for `optional:` to skip, and
 * the same pattern stops again on any rung.
 */
const isTerminal = (e: unknown): boolean =>
  e instanceof SetupError ||
  e instanceof UnreadTreeRefusal ||
  e instanceof OptionalNotSkipped ||
  e instanceof PersistentReadError ||
  noVerdictIn(e);

/** Whether `e`, or an error in its `cause` chain, is a user's pattern that gave no verdict (UserRegexError). */
const noVerdictIn = (e: unknown): boolean => {
  for (let at = e, depth = 0; at instanceof Error && depth < 16; at = at.cause, depth++) {
    if (at instanceof UserRegexError) return true;
  }
  return false;
};

/**
 * What one detect probe learned. `unknown` is "every read failed — the probe
 * never saw the device"; `bare` is "every tree read was bare" (UnreadProbe).
 * `readError` is set exactly when it is unknown, `shape` exactly when it is
 * bare. `heldMs` is set exactly when a `no` ended the window early on a
 * rendered tree that held still (D2, `detects`' `holdMs`): how long that tree
 * held, for the ladder's trace line.
 */
type Detection = { answer: 'yes' } | { answer: 'no'; heldMs?: number } | UnreadProbe;

/** Who asks `FlowEngine.handed` for the kept read. */
type Look = 'entry detect' | 're-detect' | 'wait' | 'assert' | 'optional probe' | 'settle';

/** What a look takes of the kept read, for its poll's options. */
interface Handed extends HandedLook {
  /** The settle's alone (interact/resolve.ts#SettleOptions.keepFloor). */
  keepFloor?: boolean;
}

/** The answers on which the ladder will not run a destructive rung: the probe learned nothing about the screen. */
const learnedNothing = (d: Detection): d is UnreadProbe => d.answer === 'unknown' || d.answer === 'bare';

/**
 * The payload of one step kind, read off the Step union itself so a handler's
 * parameter type can never drift from the schema it is fed by.
 */
type StepPayload<K extends string> = Extract<Step, Record<K, unknown>>[K];

/**
 * What a flow step does when a selector still matches several nodes after
 * the interaction module's tie-breakers (zero-area dropped, a sole
 * interactive match preferred): pick the first. A descriptor's selectors
 * are written against a known app by someone who can see its tree, and a
 * step that must not guess can say `role:` — whereas an agent exploring
 * through the MCP tools cannot, so those refuse (interact/resolve.ts,
 * Ambiguity — mcp/tools.ts#acting). Stated once, in the engine's
 * `acting`, which every site that acts on an element is handed.
 */
const FLOW_AMBIGUITY: Ambiguity = 'first';

/**
 * What one engine run does: ensure a state, run a flow, or both — in that
 * order, the state first (a flow may depend on it). A type, not a runtime
 * check, says it names at least one: `{}` does not compile.
 */
export type RunRequest = { state: string; flow?: string } | { state?: undefined; flow: string };

/**
 * The request a caller holding two OPTIONAL names makes, or undefined when
 * it names neither (nothing for the engine to do). An empty string is
 * "none". The one place the union is built from optional strings, so no
 * caller spells the narrowing by hand.
 */
export const runRequestOf = (state?: string, flow?: string): RunRequest | undefined => {
  const s = state || undefined;
  const f = flow || undefined;
  return s !== undefined ? { state: s, flow: f } : f !== undefined ? { flow: f } : undefined;
};

/**
 * How long a state may take to appear when the caller names no
 * `ensureTimeoutMs`: the wait after the reach flows AND the second look
 * before a destructive rung (see the refusal comment in ensureStateLadder).
 */
export const DEFAULT_ENSURE_TIMEOUT_MS = 20_000;

export interface EngineOptions {
  /**
   * Poll interval for waits — and ONLY that. It is handed to the Verifier the
   * inline `assert:` steps use as its poll interval too; the stability wait
   * before a pixel reading is verify/capture.ts's own budget, which this knob
   * does not touch, so the stability wait of an assert inside a flow is the
   * MCP `assert` tool's. Tests use a few ms.
   */
  pollMs?: number;
  tapTimeoutMs?: number;
  waitTimeoutMs?: number;
  ensureTimeoutMs?: number;
  optionalTimeoutMs?: number;
  /** Grace window for the detect re-check between two reach flows (see `detects`). */
  reachRecheckMs?: number;
  /**
   * Default timeout for inline `assert:` steps (each spec can override).
   * Those steps take element asserts only — flow/config.ts validates them
   * with verify/element-assert.ts#elementAssertSchema, so no color, ocr or
   * rect assert reaches this — and set, it replaces their tree-assert
   * default; unset, the Verifier's `ASSERT_TIMEOUT_MS` (3 s, verify/assert.ts)
   * applies.
   */
  assertTimeoutMs?: number;
  /** Pause between type_pin keystrokes (auto-advancing inputs drop bulk text). */
  pinKeyDelayMs?: number;
  /**
   * Credential environment from `environments:` (see `resolveCredentials`).
   * Omit to fall back to `AVERI_ENV` then `defaultEnvironment:`.
   */
  environment?: string;
  /**
   * The hand-off of the last read (ui-tree/read-handoff.ts, docs/adr/0030-a-read-is-handed-on-only-as-a-first-sample-
   * or-a-positive-verdict.md) — set by a caller whose asserts follow this run in the same call (the `verify` tool's
   * leg), so its first element assert may take the run's last read. Unset, the run has its own, which no other run
   * and no other call ever sees.
   */
  handOff?: ReadHandOff;
  /**
   * The environment `${VAR}` values resolve from — the loader's
   * (flow/load.ts, `ProjectConfig.env`: the real environment over the
   * project's `.env.averi`). REQUIRED, not defaulted to `process.env`: read
   * at step time, `process.env` would silently depend on the right loader
   * having written the file into it first; required, a caller that has not
   * loaded the environment cannot build an engine.
   */
  env: EnvValues;
  /**
   * The session this run counts toward (see `EngineSession`). REQUIRED, like
   * `env`: optional, a caller that forgot it would silently reset the "N this
   * session" count on every call — the leak this type exists to close.
   */
  session: EngineSession;
}

/**
 * What a run-layer request carries for the engine beyond the config and the
 * adapter: the credential environment and the session. One type, so the run
 * layer declares (and documents) them once — the comments are
 * EngineOptions' own.
 */
export type EngineContext = Pick<EngineOptions, 'environment' | 'session'>;

/**
 * A wait that timed out with what its last read saw said beneath its headline (ui-tree/miss.ts, `waitTimeoutError`):
 * it carries that miss, so an optional step's one-line skip says it too (`skipReason`). A `wait:` on an element carries
 * whatever its miss is; a `wait:` on an absence or a state, and a `branch:`, carry only a `bare` one (miss.ts
 * #missUndecided) — never after a failed read (miss.ts#CarriedMiss).
 */
class WaitMissedError extends MissedError {}

/**
 * An optional tap's committed tap that met ElementNotFoundError after its presence probe sighted the element
 * (FlowEngine.probedTap): the element WAS there and left for the whole tap budget, a failure after finding, so
 * `optional:` skips it with the tap's own timeout (`skipReason`), never "(not present)". It is not an
 * ElementNotFoundError for that reason; it says the same message and carries the same miss, so the skip line quotes
 * the tap unchanged. The tap's own error is its `cause`.
 */
class LostAfterSighting extends MissedError {
  constructor(lost: ElementNotFoundError) {
    super(lost.message, lost.miss, { cause: lost });
    this.name = 'LostAfterSighting';
  }
}

/**
 * An optional step's skip reason when it is not "(not present)": the
 * headline, and — when the error is a poll timeout carrying a read error —
 * that parenthesis too, joined onto it as one line (`failureQuote`;
 * read-tree.ts#readErrorLine owns the shape, beside pollTimeoutMessage). The
 * headline alone of a wait whose last read failed is "Timed out … waiting for
 * element X to appear", which reads exactly like a slow screen;
 * ElementNotFoundError is never thrown in that case, so the skip line is what
 * tells a dead device from an absent interstitial. Only that line: a
 * FlowError's later lines are its trace, and a skip line is one line. A timeout that says what
 * its last read saw — a flow wait's (`WaitMissedError`: an element's miss, or
 * the bare note of any wait or `branch:`), and the tap's or fill's on a bare
 * read (a MissedError carrying `bare`, interact/resolve.ts#notFound) — says
 * its note after the headline the same way: the note it says beneath.
 */
const skipReason = (e: unknown): string =>
  readErrorLine(errorMessage(e)) !== undefined ? failureQuote(e) : withMissNote(errorHeadline(e), missCarried(e));

/**
 * A failure as a trace line quotes it — the `✗ <step>`, `⚠ reach <rung>` and `⚠ <label>` lines (FlowEngine
 * `logFailed`): its headline, and the read-error parenthesis of a poll timeout whose last read failed joined onto it as
 * one line (read-tree.ts#readErrorLine), as the skip line says it (`skipReason`). The headline alone is "Timed out …
 * to appear", a slow screen's words, on a device that was never read (A202). Its later lines are `logFailed`'s to say,
 * once per reply, from what the error carries.
 */
const failureQuote = (e: unknown): string => {
  const readError = readErrorLine(errorMessage(e));
  return readError === undefined ? errorHeadline(e) : `${errorHeadline(e)} ${readError}`;
};

/**
 * Interprets averi.yaml flows against a DeviceAdapter. Every action polls for
 * its precondition (waits, not sleeps). Credential values are resolved lazily
 * from env and redacted from traces and errors — the caller never sees them.
 */
export class FlowEngine {
  /** The run's trace — the whole run's, the state's lines and the flow's alike. */
  private readonly trace: TraceEntry[] = [];
  /**
   * One recovery pass per run — per tool call — across the state, the flow
   * and nested `requires` (see `recoveryPass`): the state whose ladder spent
   * it, undefined while unspent. Named so a later ladder that finds it gone
   * can say on what.
   */
  private recoverySpentOn: string | undefined;
  /**
   * The ensure chain this run is inside of, outermost first: `states.x` while
   * `ensureStateInner(x)` runs, `flows.f` while `runFlowInner(f)` ensures
   * f's `requires:`. Per run like the trace, never module-level — a second
   * run starts empty. Only NESTING counts: a state ensured again after its
   * first ensure returned (a `verify` leg's state, then its flow's
   * `requires:` naming the same state; the recovery pass re-running a rung
   * whose `requires:` was met before) is not on it any more. See
   * `refuseReentry`.
   */
  private readonly ensuring: string[] = [];
  /** The session this run counts its wipes toward (EngineOptions.session). */
  private readonly session: EngineSession;
  private secrets = new Set<string>();
  /** "Is a wipe ahead?" for the second look's hold (ADR 0033) and the shared read (`handed`), flow/wipes-ahead.ts. */
  private readonly wipes: WipesAhead;
  /** >0 while inside an `optional` block, whose failures are swallowed by design (see runStep). */
  private swallowDepth = 0;
  /** Errors that already produced a ✗ trace line — one per failure, however deep it propagates (see runStep). */
  private readonly loggedFailures = new WeakSet<object>();
  /** The read errors' later lines this run's trace has said (`advise`): each once per reply. */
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
  /**
   * How this engine acts on an element, given once: FLOW_AMBIGUITY, the poll
   * interval only when EngineOptions.pollMs pins one (ADR 0040: otherwise a
   * settle runs at the adapter's cadence, interact/resolve.ts#settleCadence,
   * and the presence probe at resolve.ts#DEFAULT_POLL_MS), and
   * `app.ios.keyboardDismiss` in interact/'s vocabulary (flow/config.ts#
   * keyboardDismissals), converted once here. Every tap, fill, presence probe
   * and post-fill dismissal gets it; a site adds only what is its own (a
   * timeout, a clear). Each callee reads its own part: the presence probe
   * (resolvePresent) only `ambiguous` and `pollMs` — it acts on nothing, so
   * the dismissals are carried, not used — and the dismissal only `ambiguous`
   * and `dismissals`. The engine never branches on the platform for the
   * dismissals: interact/ reads the list only where the adapter has no
   * keyboard oracle, so on Android it is carried and never read. And the
   * eyes' order question (`eyes`, ADR 0024), which a tap's judgement asks
   * only of a centre covered by a control the listing does not order.
   */
  private readonly acting: Omit<TapOptions, 'timeoutMs'>;
  /**
   * The eyes (verify/eyes.ts#eyesOn over the adapter the run acts through), made once per run and handed to every
   * verb that asks them — `acting`'s order question and a `scroll_until:` step's, whose two share a screenshot only
   * with no wipe ahead (`handed` says why) — wired here: interact/ may not
   * import verify/. The verbs REQUIRE them (A30; ADR 0024, amendment A30), so a site that forgot them would not
   * typecheck.
   */
  private readonly eyes: Eyes;
  /**
   * The run's hand-off of its last read (ui-tree/read-handoff.ts, ADR 0030). PRODUCERS here: the detect probe, the
   * ladder's final wait for the state, a `wait:` step, an `assert:` step (its Verifier shares this hand-off), an
   * optional tap's presence probe, a `branch:`'s arm poll. TAKERS, each only as the hand-off's rules allow:
   * - as a verdict, a `yes` only: the ladder's entry detect, its re-detect after a rung and a `wait:` (all three only
   *   on a condition that asks no absence), an `assert:` step's element asserts, an optional tap's presence probe;
   * - as the settle's first sample: a flow's tap and fill. These also take what a `fill:` and a `scroll_until:` offer
   *   them alone, on Android: the read that proved the value, the read the scroll stopped on (`offerToSettle`).
   * How each takes it, and that less is shared with a wipe ahead, is `handed`'s.
   * Nothing else is handed anything — the second look, the final wait, the salvage and recovery probes, a `branch:`
   * and a scroll read fresh.
   */
  private readonly handOff: ReadHandOff;
  /**
   * The device, as `handOff` watches it (ReadHandOff.watch): every device call of the run goes through it, so every
   * action invalidates what was kept. The adapter the run was given is never used directly.
   */
  private readonly adapter: DeviceAdapter;

  private constructor(
    private readonly cfg: AveriConfig,
    adapter: DeviceAdapter,
    opts: EngineOptions,
  ) {
    ({ handOff: this.handOff, adapter: this.adapter } = ReadHandOff.watching(adapter, opts.handOff));
    // Resolved once per engine so a run cannot type one environment's username
    // and another's password; resolved before any STEP, so a bad name never
    // fails mid-login. The refusal BEFORE any device is the run layer's
    // pre-flight (run/preflight.ts#preflight) — the engine is
    // built after the adapter and cannot give that guarantee itself.
    this.credentials = resolveCredentials(cfg, opts.env, opts.environment);
    this.pollMs = opts.pollMs ?? 500;
    this.tapTimeoutMs = opts.tapTimeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
    this.waitTimeoutMs = opts.waitTimeoutMs ?? 10_000;
    this.ensureTimeoutMs = opts.ensureTimeoutMs ?? DEFAULT_ENSURE_TIMEOUT_MS;
    this.optionalTimeoutMs = opts.optionalTimeoutMs ?? 1_500;
    this.reachRecheckMs = opts.reachRecheckMs ?? 2_000;
    this.wipes = new WipesAhead(cfg);
    this.assertTimeoutMs = opts.assertTimeoutMs;
    this.pinKeyDelayMs = opts.pinKeyDelayMs ?? 300;
    this.eyes = eyesOn(this.adapter, () => this.wipes.noneAfterRunning());
    this.acting = {
      ambiguous: FLOW_AMBIGUITY,
      // Only a pinned pollMs (tests) is the settle's: otherwise a tap's and a fill's settle runs at the adapter's
      // measured cadence (interact/resolve.ts#settleCadence, ADR 0040), and the presence probe at its own 500.
      ...(opts.pollMs !== undefined && { pollMs: opts.pollMs }),
      dismissals: keyboardDismissals(cfg),
      eyes: this.eyes,
    };
    this.session = opts.session;
  }

  /**
   * The engine's one entry: ONE run — one trace, one environment line, one
   * guard (so a failure carries everything the run did), one recovery budget.
   * `state` is ensured first (detect → reach flows → confirm; idempotent),
   * then `flow` runs. Each call builds its own engine, and the constructor is
   * private: the per-run state below cannot outlive the run or be shared
   * with another, because nothing outside can hold an engine.
   *
   * One entry, not one per request kind on a shared instance: with separate
   * entries for the state and the flow, each resetting the trace and the
   * recovery budget and logging the environment, a `verify` that calls both in
   * turn would throw, for a flow that failed after its state was ensured, a
   * FlowError holding the flow's steps only (the `state … already active`
   * line, and after a ladder the `⚠ clearState` line, gone from the FAILED
   * section), print the environment line twice, and hold "one recovery pass
   * per tool call" twice.
   */
  static run(cfg: AveriConfig, adapter: DeviceAdapter, opts: EngineOptions, request: RunRequest): Promise<TraceEntry[]> {
    // Async so a constructor throw (an unknown environment) is a rejection,
    // like every other failure of a run.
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

  /**
   * First line of every run, when an environment is active. Values stay
   * redacted, but the NAMES are the whole point: a wrong login name is rejected
   * one screen after it is typed, so without this the caller sees a credentials
   * error and has no way to tell it was really the wrong backend.
   */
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

  /** `fn` with `node` on `this.ensuring`: pushed before, popped after, however it ends. */
  private async within<T>(node: string, fn: () => Promise<T>): Promise<T> {
    this.ensuring.push(node);
    try {
      return await fn();
    } finally {
      this.ensuring.pop();
    }
  }

  /**
   * A state ensured from inside its own ensure — a reach rung whose
   * `requires:` leads back to it, directly or through other states' rungs —
   * and NOT detected on this second entry. No step ran between the two
   * entries (a rung ensures its `requires:` before its first step), so the
   * screen is the one the outer entry already judged; the nested ladder
   * would re-run the SAME first rung and come back here again, forever (the
   * awaits unwind the stack, so it does not overflow — the call hung, and on
   * a screen still rendering it ping-ponged: 7 login/logout taps measured on
   * fb171ef right after a launch).
   *
   * Not a config error (flow/config.ts, rejectDetectCycles): the mutual
   * login/logout shape — `logged_in.reach: [login]`, `login.requires:
   * login_screen`, `login_screen.reach: [logout]`, `logout.requires:
   * logged_in` — works from either state on the loop, because there the
   * nested ensure finds its state and returns before re-entering anything.
   * Only a third screen loops, and that is when this throws — a
   * ReentryError, NOT terminal: it fails the one rung whose `requires:`
   * closed the loop, and the ladder that rung belongs to escalates to its
   * next rung as for any failed rung (see ReentryError). A terminal error
   * here would kill a declared fallback (`reach: [login, hard_login]` would
   * never try `hard_login`) for a protection the ladder already has: a
   * destructive next rung still faces the never-wipes-blind check.
   *
   * Checked after the entry probe, so a state that IS detected on re-entry
   * (a cold launch rendered between the two probes) answers "already active"
   * as any ensure does. Its cost is the OUTER entry's stale read: the loop
   * unwinds through rungs the app did not need — a spurious logout and login
   * in the plain shape, and a WIPE when the unwinding rung is destructive
   * (`login_screen.reach: [reset]`, reset requiring logged_in and launching
   * with clearState: home rendering mid-way makes reset wipe a logged-in
   * app). `node` is this entry's own, already on top of the stack
   * (ensureStateInner pushed it), so an EARLIER copy is the re-entry, and the
   * loop runs from it to the top.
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
    // The probe immediately before the next rung: this entry check for rung
    // 0, then each rung's own re-check. Its answer gates a destructive rung.
    // The step before may have read this screen (a `requires:` right after the state it names was ensured, or after a
    // `wait:`): that read answers `yes` or nothing (ADR 0030), so every answer a rung runs on is a fresh read's.
    let probe = await this.detects(state.detect, 0, { handed: this.handed('entry detect', { cond: state.detect }) });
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
    // Re-detect after EVERY reach flow, not only after the last one. A reach
    // list reads as an escalation ladder — "dismiss the post-login prompt;
    // failing that, log in" — but running every rung unconditionally makes a
    // cheap prelude powerless to protect a destructive flow behind it: the
    // 2026-08-26 finding is a `launch { clearState: true }` login that burned
    // a device registration on a session that was already alive, because a
    // post-login interstitial defeated `detect` for one probe. Short-circuit
    // gives "try cheap, escalate only if it did not work" — and is a no-op for
    // the single-entry reach lists that are the overwhelming majority.
    for (const [i, flow] of state.reach.entries()) {
      const last = i === state.reach.length - 1;
      // A rung that THROWS must escalate too, not abort the ladder. "Try the
      // cheap one, fall back to login" has to hold for the way a cheap flow
      // actually fails — a `tap:` that times out because the interstitial was
      // not there — or the prelude only works on the runs that did not need
      // it. The failure is never swallowed: it goes in the trace, so a broken
      // prelude stays visible instead of being read as a slow login.
      let failed = false;
      // Pre-flight, not post-hoc. `launch { clearState: true }` already prints
      // '⚠ clearState: app state wiped', but that line arrives AFTER the
      // registration is gone. Measured 2026-08-27: an inactivity timeout
      // ("Logged out — due to your inactivity…") made the ladder escalate
      // CORRECTLY — the app really was logged out — straight into the wipe,
      // because nothing distinguishes "log in from scratch" from
      // "re-authenticate a device whose registration is still valid".
      //
      // The engine cannot tell those apart either; only the config can, by
      // declaring the recoverable screen as its own state with a PIN-login
      // reach. So this does not reorder the ladder (rung order is the config's
      // only expression of preference, and overriding it silently would be its
      // own bug) — it announces the cost while a human can still interrupt,
      // and names the missing cheap rung as the fix.
      //
      // The rung's OWN steps, not what its `requires` might pull in — the
      // recovery pass below asks a different question; see
      // `flowItselfIsDestructive` for why the two predicates must stay apart.
      const destructive = flowItselfIsDestructive(this.cfg, flow);
      // The SECOND LOOK (below, at length): before a destructive rung on any
      // probe that learned nothing, and before ANY rung on a BARE probe. A
      // bare probe read a window that has not rendered yet, and an `absent:`
      // detect is bare there rather than "yes" (flow/condition.ts), so a
      // state like `no_prompt: { detect: { id: prompt, absent: true }, reach:
      // [dismiss] }` would otherwise tap `later` on a screen with nothing on
      // it and fail with that tap's timeout once the decor outlasted
      // tapTimeoutMs. Looking again first: rendered and detected ends the
      // call; rendered and not detected runs the rung on a tree that means
      // something; still bare runs a cheap rung (it is how a ladder gets a
      // tree to read) and refuses a destructive one. An `unknown` probe —
      // every read FAILED — runs a cheap rung at once: a device that cannot
      // be read is not a screen still drawing, and a relaunch may be its
      // cure. The cost: a screen that is bare by bare-tree.ts's accepted miss
      // (a map, a camera, an identified-only icon screen) delays a cheap rung
      // by up to ensureTimeoutMs.
      //
      // The look also ends, answering `no` (D2), once one rendered tree
      // outside the state has held the same fingerprint across reads
      // spanning reachRecheckMs (2 s, the grace a rung's own re-check already
      // gives a screen to land; flow/hold-tracker.ts) — but only when no wipe
      // lies ahead (flow/wipes-ahead.ts#WipesAhead; docs/adr/0033-a-held-
      // rendered-no-ends-the-second-look-before-a-cheap-rung.md). Ending only
      // on `yes`, a cold launch whose decor turned into a settled screen
      // outside the state (a login screen for `logged_in`) would poll the
      // full 20 s before its cheap rung. A tree that shows a spinner
      // (screen-identity.ts#showsProgress) never holds — it is a screen saying it
      // still loads — and a held "no" says so in one `state` line before the
      // rung. The accepted risk: a rendered loading screen whose indicator
      // the tree source does not report as `progress` (through WDA a React
      // Native ActivityIndicator is one it does report, D27) that holds for
      // 2 s costs a cheap rung run on it, or an escalation to the next cheap
      // one. A bare or a failed read restarts the hold.
      //
      // The rung's re-detect below (the grace window after a rung) gets no
      // hold: it is not a second look. Its window IS reachRecheckMs, so a
      // hold could never end it sooner; and when it answers bare, the next
      // turn of this loop gives the next rung this very second look.
      if (probe.answer === 'bare' || (destructive && learnedNothing(probe))) {
        // The refusal's cause is what BOTH probes read (UnreadCause): a
        // bare entry read is still worth naming when every read of the
        // second look failed.
        const before = probe;
        // Transitive (WipesAhead), unlike `destructive` above (flowItselfIsDestructive). Do not unify the two.
        probe = await this.detects(state.detect, this.ensureTimeoutMs, {
          look: 'second look',
          holdMs: this.wipes.noneAheadOf(state.reach, i) ? this.reachRecheckMs : undefined,
        });
        if (probe.answer === 'yes') {
          this.log(`state ${name}`, i === 0 ? 'already active' : `reached after ${state.reach[i - 1]}`);
          return;
        }
        // A look the hold ended (D2, ADR 0033) says so: without the line, a rung that runs seconds before the window's
        // end reads as a look cut short for no reason.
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
        // ...unless the probe right before it never read a tree
        // (docs/bugs/2026-10-06-ios-idb-empty-tree-persists-on-pin-screen.md)
        // or read only BARE ones (docs/bugs/2026-10-06-second-look-reads-
        // android-decor-as-not-in-state.md). Then "not in state" is not
        // knowledge — the measured cases are idb returning a 0×0 Application
        // for minutes on a RENDERED screen, where mp-native's ladder would
        // have wiped a registered app, and a cold launch's decor or splash
        // read as "not logged out" on an app whose login screen was seconds
        // away — so the rung is refused rather than announced. Only the probe
        // immediately before counts: a later probe that READ a rendered tree
        // and missed is real knowledge, and an earlier readable one is stale.
        // Cheap rungs still run on an unknown probe at once, and on a bare one
        // after the same second look (above) — they are how a ladder gets a
        // tree to read — and only a ladder
        // applies the rule: `run_flow` never refuses the flow's OWN body (the
        // caller's own decision), though a `requires:` inside it runs a ladder
        // that does; the recovery pass never runs a destructive rung at all.
        //
        // One SECOND LOOK first: the entry probe is a single read (so the
        // warm path stays one read), and both of these are what a cold
        // launch looks like for a while — an agent may call ensure_state
        // right after launch_app (skill/references/averi-yaml.md says it is
        // safe). Measured 2026-10-06 on finportal (Android 13 emulator, RN
        // debug build): null root to
        // ~+3 s, the decor alone (android:id/content, action_bar_root)
        // +5.3…+13.8 s, `login_screen` at +18.3 s; through WDA the 7-node
        // splash is read at +0.3 s. A window of the settle budget
        // (`tapTimeoutMs`, 5 s) ended on the decor, read that as "no", and
        // wiped an app that was already logged out — three runs of three; and
        // with no second look, under WDA the ENTRY probe read the splash as
        // "no". So the window is `ensureTimeoutMs` (20 s by default), the
        // budget that already means "how long a state may take to appear" —
        // the final wait below uses it — and one loop with one deadline rides
        // out null root → decor → rendered as the one transient it is. A
        // second look that reads the state ends the call; one whose window
        // held a rendered tree outside the state runs the rung, warning as
        // usual (it polls to its deadline first, as every detect window does —
        // at most 20 s, only after a cold-launch probe, in front of a rung
        // that costs a wipe and a login; a look with no wipe ahead ends on a
        // held rendered "no" instead, ADR 0033, but this one — and any before
        // a cheap rung with a wipe after it — keeps the whole window); one
        // that still read nothing rendered is refused. It cannot outlast the
        // measured idb episode (minutes), so that is still refused; a
        // transient longer than the window is refused too, and retrying the
        // call — or run_flow of the rung — is the fix. (The look itself is
        // above, shared with the bare probe before a cheap rung.)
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
        // A setup mistake is not something the next rung can fix — and the
        // next rung is the destructive one. Measured: a prelude naming an
        // undeclared credential escalated into a `clearState: true` login,
        // wiping app state to re-run a step that could never have worked.
        // A nested ladder's refusal (this rung's `requires:`) is terminal for
        // the same reason: escalating past it runs the wipe it declined.
        //
        // An OptionalNotSkipped is terminal too, but it is a finding about
        // the SCREEN, not the descriptor: the rung may have reached the state
        // before a trailing optional tap was refused. So the ladder's own
        // post-failure probe runs first — reached, the call passes (the ✗
        // line stays in the trace); not reached, it stops here, never
        // escalating past an interstitial that is on screen. A SetupError and
        // an UnreadTreeRefusal get no probe: a broken descriptor must fail the
        // call even on a screen that happens to be in the state, and a nested
        // refusal already looked.
        if (e instanceof OptionalNotSkipped && (await this.detects(state.detect, 0)).answer === 'yes') {
          this.logFailed(`⚠ reach ${flow}`, `failed — ${failureQuote(e)} — state reached anyway`, e);
          this.log(`state ${name}`, `reached after ${flow}`);
          return;
        }
        if (isTerminal(e)) throw e;
        const why = failureQuote(e);
        // A throwing LAST rung is not the end of the ladder's obligations, it
        // is only the end of what the ladder can escalate to. Hand it to
        // salvage, which owes the caller the same two chances the loop gives
        // every other rung, then rethrow the ORIGINAL error.
        if (last) {
          this.logFailed(`⚠ reach ${flow}`, `failed — ${why}`, e);
          if (await this.salvageThrowingLastRung(name, state, flow)) return;
          throw e;
        }
        failed = true;
        this.logFailed(`⚠ reach ${flow}`, `failed, escalating to ${state.reach[i + 1]} — ${why}`, e);
      }
      // Only a rung that completed and has something after it earns a grace
      // window: the last one falls through to waitFor below (a far more
      // generous one), and a rung that threw is not a screen still settling.
      // So this adds no latency to the single-entry case.
      const grace = last || failed ? 0 : this.reachRecheckMs;
      // Checked even after a failure: the flow may have reached the state
      // before dying on a later step, and escalating THERE is the exact
      // destructive escalation this loop exists to prevent.
      // The rung's last read may answer it (ADR 0030): a rung that ended in a `wait:` or an assert, with no action
      // since, read the screen it left — D0's cold ensure read the same screen again 2.2 s later. Taken only as a
      // `yes`, never on a detect that asks an absence; anything else reads fresh.
      probe = await this.detects(state.detect, grace, {
        handed: this.handed('re-detect', { cond: state.detect, wipeAhead: !this.wipes.noneAfterRung(state.reach, i) }),
      });
      if (probe.answer === 'yes') {
        this.log(`state ${name}`, `reached after ${flow}`);
        return;
      }
    }
    try {
      // The read that found the state is the screen the next step meets, so it may be kept for it (ADR 0030).
      const reached = (): Promise<void> => this.waitFor({ state: name }, this.ensureTimeoutMs, `state ${name} after reach flows`);
      await (this.sharesReads() ? this.handOff.producing(reached) : reached());
    } catch (e) {
      // The mirror of the escalation above, and the other half of "idempotent
      // — call it freely". The ladder is one-shot and forward-only, so the
      // LAST rung's own aftermath can produce a screen that an EARLIER rung
      // exists to clear and nothing ever re-runs it. Measured 2026-08-26: a
      // `clearState` login finished, the biometrics interstitial arrived a
      // network round-trip later — after the login flow's short `optional:`
      // windows had closed — and this wait sat on it until it timed out.
      // An immediately repeated, identical ensure_state call then passed,
      // because it restarted the ladder from rung 1. The engine already
      // contained the cure; it just never applied it inside one call.
      //
      // recoveryPass logs the rung that got there, so there is no second
      // "reached" line here. A SetupError is exempt for the same reason the
      // ladder exempts it: re-running flows cannot fix a broken descriptor.
      // The same holds (D21) for an error no rung can cure — `isTerminal`,
      // whose other members the final wait cannot raise (it never enters a
      // ladder or an `optional:`).
      if (isTerminal(e) || !(await this.recoveryPass(name, state, 'timed out'))) throw e;
      return;
    }
    this.log(`state ${name}`, 'reached');
  }

  /**
   * The last rung threw, so the ladder has nothing left to escalate to — but
   * a throw is a verdict about the FLOW, not about the state, and a bare
   * rethrow would jump over both checks every other rung gets.
   *
   * The detect first: a rung can reach the state and then die on a later step,
   * which is exactly why the ladder re-checks after a failed rung instead of
   * escalating blind. Without this the last rung alone would never get that
   * check.
   *
   * Then the recovery pass, for the shape that motivated it in the first
   * place. Real configs spell a login flow's success criterion as the flow's
   * own trailing `wait: { state: ... }`, so a late interstitial makes the LAST
   * RUNG THROW rather than the ladder's final wait time out — and that wait
   * alone would never arm the pass. Measured on device against 0.5.0: the
   * original incident failed exactly as it had pre-fix, with no `↻ recovery`
   * line in the trace. The pass is safe here for the same reason it is safe on
   * a timeout: it re-runs only provably repeatable rungs, so by construction
   * it adds no wipes, whatever made the rung throw.
   *
   * Returns whether the state was reached; on false the caller rethrows the
   * ORIGINAL error, with the salvage visible in the trace either way.
   */
  private async salvageThrowingLastRung(
    name: string,
    state: AveriConfig['states'][string],
    flow: string,
  ): Promise<boolean> {
    // No grace, for the reason the ladder gives: a rung that threw is not a
    // screen still settling.
    if ((await this.attempt(`salvage ${flow}`, () => this.detects(state.detect, 0)))?.answer === 'yes') {
      this.log(`state ${name}`, `reached after ${flow}`);
      return true;
    }
    return this.recoveryPass(name, state, `${flow} failed`);
  }

  /**
   * Last resort before failing: re-run the reach rungs that are safe to repeat,
   * once, then re-check `detect`.
   *
   * Two bounds keep this from re-opening the destructive-escalation hole the
   * ladder exists to close. The LAST rung is never re-run — it is the
   * escalation anchor, the rung the ladder climbs TO, and re-running it is how
   * a recovery pass turns into a second wipe. And every candidate must be
   * provably non-destructive (`flowIsDestructive`), because "non-last" is a
   * convention about cheap preludes, not an invariant the schema enforces:
   * nothing stops a `clearState` login from sitting at index 0 of three.
   *
   * Returns whether the state was reached; on false the caller throws the
   * error that armed the pass — the final wait's timeout, or the last rung's
   * own throw — so a genuinely stuck run fails exactly as it did before, with
   * the attempted re-pass visible in the trace.
   */
  private async recoveryPass(
    name: string,
    state: AveriConfig['states'][string],
    why: string,
  ): Promise<boolean> {
    // Per run — per tool call — not per state: `requires` can nest a state
    // inside a reach flow, and a run can ensure a state and then run a flow
    // whose `requires` ladders again (verify with both). One bounded retry
    // for the whole call is the honest read of "at most once" — neither
    // nesting nor a second leg of the run may multiply it.
    // `reach` is non-empty here — ensureStateLadder threw if it was not.
    const rungs = (state.reach ?? []).slice(0, -1).filter((f) => !flowIsDestructive(this.cfg, f));
    if (rungs.length === 0) return false;
    if (this.recoverySpentOn !== undefined) {
      // Said, not silent: a second ladder in the run — a flow's `requires:`
      // after verify's state — that WOULD have had a pass otherwise fails
      // without one, and the trace must say why, or it reads as the recovery
      // rule not applying to `requires`.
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
      // Nothing in this loop escalates, and only a user's pattern stopped at
      // its bound throws (`attempt`): the ladder is already spent and the
      // only thing after it is the original timeout, which the caller
      // rethrows untouched. A rung that fails again — or an adapter that dies
      // during the re-check — is diagnostics, not a decision, and must not
      // become the error the user sees in place of the real one.
      await this.attempt(`recovery ${flow}`, () => this.runFlowInner(flow));
      // Separate attempt, so the detect still runs after a rung that threw:
      // it may have reached the state before dying on a later step, exactly as
      // in the ladder above.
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
   * Run one probe that must not change the verdict, turning any failure into a
   * trace line. Once the ladder is spent the error the caller sees is already
   * decided — the original timeout, or the last rung's own throw — and
   * neither a rung that fails again nor an adapter that dies mid-probe may
   * take its place. But a user's pattern with no verdict (a UserRegexError, or
   * an error it caused: `noVerdictIn`, ADR 0048) propagates: swallowed, the
   * detect after it could say the state reached on a step that had no verdict.
   */
  private async attempt<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      if (noVerdictIn(e)) throw e;
      this.logFailed(`⚠ ${label}`, `failed — ${failureQuote(e)}`, e);
      return undefined;
    }
  }

  /**
   * Is `detect` satisfied, within a window? `windowMs: 0` is a single
   * probe — the entry check, which must be cheap, and the check after the last
   * reach flow, which has the ensureStateLadder wait right behind it. A rung with
   * another rung after it polls for a moment instead: a flow that just tapped
   * its way home may need one to land, and a false miss THERE is not merely
   * slow, it escalates to the next, possibly destructive, flow.
   *
   * An unreadable tree is not "in this state", and must not throw either:
   * right after a cold launch/reinstall (no window yet) is exactly when the
   * reach flows are needed. The one exception (D21): a read no wait cures
   * (adapters/types.ts#PersistentReadError — idb's wedged accessibility
   * service) throws out of the probe, from pollTree's first round that met
   * it — no reach flow can cure it, and `isTerminal` stops the ladder on it.
   * But it is not "not in this state" either: a probe that never read a tree
   * answers `unknown` (Detection), and one that read only bare trees answers
   * `bare` — the ladder alone tells either from `no`, and refuses a
   * destructive rung on them. The window is a grace window (`reachRecheckMs`)
   * after a rung, and the second look (`ensureTimeoutMs`) before a
   * destructive one.
   *
   * `look` names a probe whose `⚠ detect` line would otherwise repeat the
   * one before it word for word: the second look after a bare or unread
   * entry probe reads the same decor and would say the same sentence, two
   * identical lines that do not tell the entry read from the window behind
   * it (round-3 device check, 2026-10-08). Its line says `(second look over
   * 20 s)` — the window it polled, which an unanswered look spent whole.
   *
   * `handed` is a read handed on to the probe (ADR 0030; the ladder's
   * entry check and its re-detect after a rung pass one, as the method
   * `handed` decides): it may answer `yes` and nothing else, see below.
   *
   * `holdMs` (D2, docs/adr/0033-a-held-rendered-no-ends-the-second-look-
   * before-a-cheap-rung.md; passed only by the second look when no wipe lies
   * ahead, as reachRecheckMs) ends the window early on a settled "no": every
   * fresh read that is not `yes` goes to a `holdTracker(holdMs)`
   * (flow/hold-tracker.ts — same fingerprint across reads spanning `holdMs`;
   * a fingerprint change, a bare tree, a spinner or a failed read starts it
   * over), and once it says held the probe answers `no` without polling to
   * its deadline. A spinner or a bare tree is otherwise counted as it is
   * without `holdMs` (a spinner tree still counts as rendered). A handed-on
   * read is never shown to it (it may only answer `yes`); a failed read is,
   * through pollTree's observer below (pollTree shows the predicate trees
   * only): the same tree on both sides of reads that saw nothing did not
   * provably hold. Without `holdMs` a `no` still waits for the deadline. A held `no` carries
   * `heldMs`, how long its tree held, for the ladder's trace line.
   */
  private async detects(
    cond: Condition,
    windowMs: number,
    { look, handed, holdMs }: { look?: 'second look'; handed?: HandedLook; holdMs?: number } = {},
  ): Promise<Detection> {
    const subject = `${describeCondition(cond)} treated as not detected${look === undefined ? '' : ` (${look} over ${formatSeconds(windowMs)})`}`;
    // Trees that held something rendered, and the last bare one's shape —
    // asked only of a round that is not `yes`. `yes` is the condition
    // module's three-valued answer (flow/condition.ts), which gives an
    // `absent: true` leaf `unknown` on a bare tree rather than `yes`, so
    // "nothing in the decor matches" does not make an absent detect "already
    // active" on a cold launch. A round that is not `yes` on a bare tree
    // counts as bare whether the module said `unknown` or `no` (an absent
    // leaf whose element the decor does show, `absent: { id: content }`): the
    // probe's rule is that a bare tree is not knowledge, and it is the side
    // that never wipes.
    let rendered = 0;
    let lastBareTree: UiNode | undefined;
    const hold = holdMs === undefined ? undefined : holdTracker(holdMs);
    // A handed-on round (`handed`, ADR 0030) may only answer `yes`: it never counts as rendered or bare, so the
    // probe's `no`, `bare` and `unknown` — the answers the ladder escalates and refuses a wipe on — rest on fresh
    // reads alone. And the probe produces: its reads may be handed to the next step.
    const outcome = await this.handOff.producing(() =>
      pollTree(
        this.adapter,
        async (tree, { handedOn }) => {
          if ((await this.evaluate(cond, tree)) === 'yes') return 'yes' as const;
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
          // A failed read restarts the hold (HoldTracker.observe): pollTree shows the predicate only the reads that
          // returned a tree, and tells its observer of the others (A31, ui-tree/read-tree.ts#PollObserver).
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
    // `yes`, or — with `holdMs` — `no` on a rendered tree that held still (above), with how long it held.
    if (!outcome.timedOut) return outcome.value === 'yes' ? { answer: 'yes' } : { answer: 'no', heldMs: outcome.value.heldMs };
    // Trees were read and none was rendered: the probe's answer is `bare`
    // (below), and its line says so — a read error on a later round is not
    // the answer then, so it gets no line of its own.
    const allBareTree = rendered === 0 ? lastBareTree : undefined;
    // Not swallowed: a silent read error makes an adb that has gone away look
    // exactly like "not in this state", and the ladder escalate — possibly
    // into a wipe — with no line saying the device was never asked. The
    // answer is still not "yes" (an unreadable tree is not "in state"), and
    // the trace says why. Right after a cold launch (no window yet) it is the
    // normal case.
    if (outcome.readError !== undefined && allBareTree === undefined) {
      this.log('⚠ detect', `${subject} — ${unreadWords(outcome.readError)}`);
      this.advise(unreadAdvice(outcome.readError));
    }
    // A probe that read NO tree in any round is unknown, not "no" (the
    // measured incident of 2026-10-06: the idb 0×0 tree) — the ladder refuses
    // a destructive rung on it. One good read makes it "no" even if a later
    // read failed: that tree was knowledge.
    // `treesRead === 0` means every round's read failed, so the last one's
    // error is set; the second test only narrows the type.
    if (outcome.treesRead === 0 && outcome.readError !== undefined) return { answer: 'unknown', readError: outcome.readError };
    // A tree is not knowledge either when it is BARE (docs/bugs/2026-10-06-
    // second-look-reads-android-decor-as-not-in-state.md) — the decor Android
    // shows for ~9 s of a cold launch, WDA's splash. "One good read makes it
    // 'no'" means one RENDERED read: a probe whose every tree was bare
    // answers `bare`, and says so in the trace the way an unreadable one does.
    // `treesRead > 0` here, so `allBareTree` is set exactly when nothing
    // rendered was read.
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

  /** Run the steps in turn, each with those after it counted for a wipe ahead (`wipes`). */
  private async eachStep(steps: Step[]): Promise<void> {
    for (const [i, step] of steps.entries()) await this.wipes.beforeSteps(steps.slice(i + 1), () => this.runStep(step));
  }

  /**
   * Run one step; if it fails, name it in the trace — unless an enclosing `optional` will swallow it. `presenceMs` is
   * the presence window of an `optional:`'s own step (runOptionalSteps): a tap, bare or a platform override's, is then
   * probed within it before it is tapped (`probedTap`); any other step runs as it would anywhere.
   */
  private async runStep(step: Step, presenceMs?: number): Promise<void> {
    try {
      await this.dispatchStep(step, presenceMs);
    } catch (e) {
      // Steps log only once they SUCCEED, so a failing flow's trace would end
      // on the step BEFORE the culprit (measured 2026-09-17: the last line read
      // `fill: id:"login_username" = ***` while the PASSWORD fill was failing,
      // and the first hypothesis went after username resolution). Name it —
      // unless an enclosing `optional` is about to swallow it: a ✗ beside an
      // `optional: skipped` line would be two verdicts on one failure. Inside a
      // reach ladder the ✗ stays: `⚠ reach <flow>` says the rung failed, this
      // line says on WHICH step.
      // One ✗ per failure: the innermost step logs it; the enclosing `branch` /
      // platform-override / nested-flow steps that rethrow the SAME error add
      // only a vaguer label.
      // A terminal error (a config refusal) is never swallowed, even inside
      // an `optional:` (runOptionalSteps rethrows it), so it gets its ✗ on
      // the step that raised it, not on the enclosing `optional`. Nor is a
      // tap refused on a PRESENT element inside one: it becomes the terminal
      // OptionalNotSkipped here, on the innermost step — the `optional:`'s own
      // tap, bare or a platform override's, a fill's focus tap, a tap in a
      // `branch:` — nor a fill whose value did not land or was refused
      // (FillValueFailure).
      throw this.failed(step, this.swallowDepth > 0 && notSkippable(e) ? new OptionalNotSkipped(e) : e);
    }
  }

  /** runStep's ✗ line for `e` on `step`, once per failure (see there), and `e` back for the caller to throw. */
  private failed(step: Step, e: unknown): unknown {
    const seen = typeof e === 'object' && e !== null && this.loggedFailures.has(e);
    if ((this.swallowDepth === 0 || isTerminal(e)) && !seen) {
      this.logFailed(`✗ ${stepSummary(step, this.adapter.platform)}`, `failed — ${failureQuote(e)}`, e);
      if (typeof e === 'object' && e !== null) this.loggedFailures.add(e);
    }
    return e;
  }

  /**
   * Dispatch one step to its handler.
   *
   * Deliberately a flat chain of one-line delegations rather than a
   * Record<kind, handler> table: the Step union is discriminated by WHICH key
   * is present, and `'x' in step` is exactly what narrows it. A keyed table
   * would need a cast per entry and would give every handler an untyped
   * payload — the vocabulary is the valuable part, so it stays type-checked.
   *
   * `presenceMs` is the presence window of a step inside an `optional:` (runOptional): given, a tap — bare or a
   * platform override's — is probed for presence first (`probedTap`) with it as its default timeout; absent, it is
   * tapped (`tapSpec`) with the tap timeout. No other step reads it.
   */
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
    if (variant) await this.dispatchStep(variant, presenceMs); // the ✗ line is the outer step's (it names the variant)
    else this.log('skip', `no ${this.adapter.platform} variant for platform-specific step`);
  }

  /**
   * The step this platform runs for `step`: a platform override unwrapped to its variant for this platform (through
   * any override nested in it), undefined when it declares none; any other step, itself. Shared by
   * runPlatformOverride and optionalSubject, so an optional override's tap is skipped naming its selector, as a bare
   * one is.
   */
  private platformVariant(step: Step): Step | undefined {
    if (!('android' in step || 'ios' in step)) return step;
    const variant = (step as { android?: Step; ios?: Step })[this.adapter.platform];
    return variant === undefined ? undefined : this.platformVariant(variant);
  }

  private async runLaunch(spec: StepPayload<'launch'>): Promise<void> {
    const appId = appIdOf(this.cfg, this.adapter.platform);
    if (appId === undefined) throw new SetupError(`averi.yaml has no app.${this.adapter.platform} section`);
    // The launch itself — activity, adapter call, wipe count, wording — is
    // flow/launch.ts's; the step's app id is the
    // config's. Its caveat and its wipe each get a `⚠` line right under the
    // line they qualify, the caveat's read error's advice (Launched.readAdvice)
    // its `↳ read error` line once per run (`advise`).
    const launched = await launchApp(this.adapter, this.cfg, this.session, {
      ...spec,
      appId,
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
    const { value: raw } = this.resolveValue(spec.value);
    // PIN/OTP inputs are numeric; formatting in the credential ("111-111-111")
    // is display convention, not keystrokes.
    const pin = raw.replace(/\D/g, '');
    // Zero digits is refused before the first key: it would type nothing, log
    // "0 digits" and pass, and the PIN screen — or the bank, one screen later
    // — would reject it. An empty SECRET never gets here (flow/credentials.ts
    // owns "a secret is never empty"); what this catches is the PIN-specific
    // half: a value with no digit in it (`value: "abc"`, a literal "", a
    // credential holding a label instead of a code). The value itself is not
    // quoted — it may be a secret — only what the author wrote (`$pin`,
    // `${OTP}`, or the literal).
    if (pin === '') {
      throw new SetupError(
        `type_pin ${JSON.stringify(spec.value)} has no digits — a PIN is typed digit by digit and everything ` +
          'else is dropped as formatting, so nothing would be typed; give it a value with digits, and retry',
      );
    }
    const rounds = spec.twice ? 2 : 1;
    for (let round = 0; round < rounds; round++) {
      if (spec.keypad) {
        const { id_pattern, text_pattern } = spec.keypad;
        for (const digit of pin) {
          // The schema admits exactly one pattern, and one that holds `{digit}` (flow/config.ts#keypadPattern).
          const key: ElementSpec = id_pattern !== undefined
            ? { id: id_pattern.replace('{digit}', digit) }
            : { text: text_pattern!.replace('{digit}', digit) };
          await this.tapSpec(key, this.tapTimeoutMs, true);
        }
      } else {
        // One keystroke at a time: auto-advancing multi-box inputs (OTP
        // fields) move focus per digit and silently drop bulk-typed text.
        // No assertTypeable (interact/type-text.ts, ADR 0037): `\D` is
        // ASCII-only in JS, so only ASCII 0–9 are kept above — typeable everywhere.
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
    // A swipe: names the FINGER's movement. The box is the device screen
    // (interact/swipe.ts#screenBox); the note appears whenever the box was
    // not witnessed as the screen held the way it is now — the tree's window
    // stood in for the device size, or the tree could not be read and the
    // panel was taken as built (ScreenBox.note). With a note the line is
    // `⚠ swipe`, as the swipe reply puts it on a `⚠` line
    // (mcp/tool-text.ts#swipeText): the mark, not the layout, is what the
    // two share (A12).
    const { note } = await swipeScreen(this.adapter, { direction: spec.direction, meaning: 'finger', times });
    const stroke = `${spec.direction}${times > 1 ? ` ×${times}` : ''}`;
    if (note === undefined) this.log('swipe', stroke);
    else this.log('⚠ swipe', `${stroke} — ${note}`);
  }

  private async runScrollUntil(spec: ScrollUntilSpec): Promise<void> {
    const { element, timeout, ...rest } = spec;
    // The YAML's `timeout: 2s` is this layer's vocabulary; interact takes ms.
    // The pause after each swipe is interact/scroll.ts's own (400 ms): it is
    // a gesture-settle wait, not this engine's poll interval. Inside flows
    // that pause is not measured on a device: a device run should check
    // `scroll_until` steps.
    const result = await scrollUntilVisible(this.adapter, element, {
      ...rest,
      // A flow names a scroll view by element spec, never by rect (D81): a failure's way into one asks for a spec.
      remedy: 'spec',
      // The eyes a `fully visible` claim is confirmed with (ui-tree/eyes.ts): the run's own.
      eyes: this.eyes,
      timeoutMs: timeout === undefined ? undefined : parseDuration(timeout),
    });
    // The stop's read, for the next step's settle. It may show content still moving: the settle's fresh read differs
    // where the content moved between the two.
    this.offerToSettle();
    // ⚠ for a clipped stop, and for one the `unlocated` row qualifies: the
    // input method says a keyboard is up that nothing could place, so "fully
    // visible" is not established either — nor on a flush edge no
    // probe checked: both open NOT CONFIRMED (scroll-text.ts#stopHedges). The
    // `unlocated` row is asked again on its own, defensively: stopHedges says
    // nothing of a stop with a surface the eyes saw, and such a stop never
    // carries it (under fully: true a surface is no stop, and the row is
    // asked of fully: true stops only — tests/interact/scroll-eyes.test.ts
    // pins it), but the ⚠ must not hang on that. A stop judged above a docked
    // keyboard is not ⚠ on its own: the judgement already excluded it, and
    // the line says so.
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
        // The value poll is the engine's cadence, 500 in production — not the settle's (ADR 0040): its five rounds
        // are the window a late-arriving value (RN on WDA) has to land in.
        valuePollMs: this.pollMs,
        // No focus-delay knob: the 350 ms is interact/fill.ts's; the engine
        // tests mock util/sleep instead of threading a test-only option here.
      }),
    );
    // The read that proved the value, for the next step's settle alone. Offered before the dismissal below: whatever
    // that sends or reads drops it. The dismissal does not take it as "no keyboard": a keyboard still on its way up when
    // the value was read back would be left up (ADR 0030, amendment A249).
    if (filled.readBack.kind === 'landed') this.offerToSettle();
    // The words and their layout are interact/fill-text.ts's, the MCP
    // reply's beside it: what was DONE, never what was asked —
    // `(cleared N characters first)` or `(N deletes sent)` only as
    // interact/fill-verdict.ts#judgeFill's `sent` says; and a read-back
    // with nothing to compare makes the line itself `⚠ fill … —
    // NOT verified: …` (docs/bugs/2026-10-08-ios-fill-unverified-reports-
    // filled-and-cleared.md: an idb label node printed `(cleared)` on a
    // field nothing reached). Masking the value is this engine's call.
    const said = fillStepText(filled, { step: describeElementSpec(spec), shown: secret ? '***' : value });
    // The caveats (a match that is not an input, the masked-append warning)
    // are logged BEFORE the keyboard is dismissed: a dismissal that throws
    // (a `back` the device refuses, a dismissal tap that does not hide the
    // keyboard) must not take them down with it. The keyboard line
    // (tracingDismissal's) comes first: it happened first, before the focus tap.
    for (const caveat of said.caveats) this.log(caveat.action, caveat.text);
    // What the dismissal did: on the in-tree model it may tap a
    // configured element — said on the fill line, since the step did it — or
    // leave the keyboard up with a reason, a `⚠ fill` line like the
    // masked-append one, so the next step's refusal is not a surprise. On the
    // oracle model `hiddenBy` is always absent, and `warning` is set only by
    // its `unlocated` row (the input method says shown, the window state
    // gives no area, nothing was pressed). A dismissal that THROWS after
    // tapping (AfterDismissalTap) gets its `⚠ fill` line before the `✗`
    // through the guard's one catch (tracingGuardFailure) — not
    // tracingDismissal: the result has no `keyboardHidden` to trace, only
    // `hiddenBy` for the fill line.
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
    // A producer of the hand-off (ADR 0030): the read that ended the wait is the screen the next step meets. And a
    // taker: the read of the step before may already show what is waited for, and never says it is not there.
    await this.handOff.producing(() => this.waitFor(cond, timeoutMs, describeCondition(cond), this.handed('wait', { cond })));
    this.log('wait', describeCondition(cond));
  }

  /**
   * The first arm, in written order, whose `when:` is `yes` on a tree,
   * polled for. Arm i is taken only when every arm before it is `no`: an
   * earlier arm that is `unknown` (flow/condition.ts: a bare tree that
   * cannot decide it) might win once the app renders, so that round decides
   * nothing — not even a later arm that is `yes` on the same tree (an arm
   * on the decor's own `content` is) — and the poll goes on; the timeout
   * says when that was the last tree.
   *
   * The poll produces (ADR 0030, amendment A84): it is a read-only look, so
   * the read that chose the arm is the first sample of a tap that opens it.
   * It never takes: an arm is chosen only when every earlier arm is `no`, and
   * a `no` on a handed tree is an absence on an old tree. The `do:` steps are
   * not inside it.
   */
  private async runBranch(arms: StepPayload<'branch'>): Promise<void> {
    const arm = await this.handOff.producing(() =>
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
      ),
    );
    this.log('branch', `matched ${describeCondition(arm.when)}`);
    await this.eachStep(arm.do);
  }

  /**
   * Run an `optional:`'s steps under `swallowDepth`, so runStep writes no ✗ for a failure the block may skip
   * (runOptionalSteps then rethrows it or writes its skip line). Each step runs with the presence window
   * (`optionalTimeoutMs`) as its mode: a tap, bare or a platform override's, is probed for presence before it is
   * tapped (`probedTap`); any other step runs as it would anywhere. A refused tap's OptionalNotSkipped and a terminal
   * error get their ✗ line in runStep, on the step.
   */
  private async runOptional(steps: StepPayload<'optional'>): Promise<void> {
    this.swallowDepth++;
    try {
      await this.runOptionalSteps(steps);
    } finally {
      this.swallowDepth--;
    }
  }

  /** Rethrow a terminal error, or write the skip line of a step that failed (swallowDepth > 0: runStep logged no ✗). */
  private async runOptionalSteps(steps: StepPayload<'optional'>): Promise<void> {
    for (const [i, s] of steps.entries()) {
      try {
        await this.wipes.beforeSteps(steps.slice(i + 1), () => this.runStep(s, this.optionalTimeoutMs));
      } catch (e) {
        // A config refusal is not an absent interstitial: an empty secret, a
        // `type_pin` value with no digits, an undeclared credential (a
        // malformed `timeout:` never gets here: it is refused at load, A19).
        // Skipping it would let the flow run on with the login half-typed and
        // fail a screen later, the shape flow/credentials.ts exists to prevent.
        // `isTerminal` is the ladder's own "re-running cannot fix this" set: a
        // SetupError; a PersistentReadError, a tree read no wait cures — nobody
        // saw the screen, which is no absence; and an UnreadTreeRefusal, which
        // no step inside an `optional:` can raise today (only the ladder does,
        // and no step runs one) — were one ever to, a declined destructive rung
        // is not an absence either. It holds an OptionalNotSkipped too: an element that
        // was there and was refused a tap (interact's RefusedOnPresentElement
        // — off screen, under something drawn over it, or under a keyboard
        // with nothing sent) is the interstitial itself, so the step fails the
        // flow instead of being skipped; so is a fill whose value did not land
        // or was refused (FillValueFailure). runStep turned those into it and
        // gave each its ✗ line on the step (a platform override's names its
        // variant), so the enclosing step logs no `✗ optional` for it.
        if (isTerminal(e)) throw e;
        // Why it was skipped: "(not present)" only when the interaction
        // module says the element was never found (ElementNotFoundError,
        // interact/resolve.ts) — a tap's presence probe's own miss (never the
        // committed tap's once the probe sighted it: that is LostAfterSighting),
        // or a nested step's resolution or scroll_until that never saw its
        // target. Every other failure is skipped with its own headline (and
        // the read error beneath it, when the last read failed — skipReason):
        // the element WAS there (and was not refused a tap, nor a fill's value
        // — those are terminal above), or nobody could see the screen at the
        // end, or what failed was no element at all (a `wait:` or `branch:`
        // timeout says what it waited for). Nobody saw the screen, too, when
        // the last read listed a presented window ALONE (Android: a dialog or
        // a sheet, uiautomator dumping the active window only): the wait's
        // plain Error says so — "… is not in the tree, which lists only the
        // window presented on top … — close it first" (interact/resolve.ts
        // #notFound) — and the step is skipped with it, not "(not present)".
        //
        // Asked of interact, not deduced from missing evidence (a `present`
        // flag, `instanceof KeyboardGuardError` as the one failure known to
        // have found the element): that reads a fill whose field was
        // found and tapped, but whose text never landed, and a fill refused
        // for a control character, as "skipped step (not present)". A
        // KeyboardGuardError quotes its headline because it is not
        // ElementNotFoundError — even when a target that did not come back is
        // its `cause`: something was sent.
        // An absence says what its last read saw after "(not present)", the note its message says (ui-tree/miss.ts
        // #missNote): on a tree that lists the active window only the interstitial may be beneath a sheet it does not list.
        const reason = e instanceof ElementNotFoundError ? withMissNote('(not present)', e.miss) : `(${skipReason(e)})`;
        this.log('optional', `skipped ${this.optionalSubject(s)} ${reason}`);
        this.advise(readAdviceCarried(e));
      }
    }
  }

  /**
   * What an optional step's skip line names: a tap's selector — a platform override's variant's for this platform
   * (platformVariant), as a bare one's — and any other step as `step`. Called inside runOptionalSteps' `catch`, where
   * a throw would replace the error being skipped; its splitTapSpec cannot throw: durationSchema refused a malformed
   * `timeout:` when averi.yaml loaded (A19).
   */
  private optionalSubject(step: Step): string {
    const variant = this.platformVariant(step);
    return variant !== undefined && 'tap' in variant ? describeElementSpec(splitTapSpec(variant.tap).spec) : 'step';
  }

  /**
   * An `optional:`'s tap: probed for presence within `presenceMs`, then tapped. The optional budget bounds the
   * PRESENCE CHECK only, never the tap. The tap path (resolveSettled) needs the element's rect identical in two
   * consecutive tree reads, and on Android one uiautomator dump alone runs 1-3s — feeding tapSpec the tight optional
   * budget meant the deadline was spent before a second read could happen, so optional taps NEVER landed on a device
   * with realistic dump latency and were silently logged as "not present" (measured 2026-08-19/20, two independent
   * apps, 100% repro). The presence poll (resolvePresent) is immune to that: pollTree always completes at least one
   * tree read before checking its deadline, and one sighting is enough — after that the step is committed and taps
   * with the normal tap timeout, exactly as a non-optional tap would.
   *
   * A tap's own `timeout:` widens the presence window (dispatchStep: an interstitial gated on a network round-trip can
   * take far longer than the default to exist at all — measured 2026-08-20 on a login-gated biometric offer,
   * present-but-late on 2 of 3 runs). The committed tap still uses the standard tap budget: the element is already
   * sighted by then, so appearance latency is paid; only settling remains.
   *
   * Presence = "something actionable is in the tree": the same policy the committed tap will apply, one-shot per
   * round (resolvePresent), so a ghost zero-area node cannot commit a tap that then cannot land. The presence check is
   * the interaction module's, and so is the verdict on it: its ElementNotFoundError is the absence an `optional:`
   * skips "(not present)" (runOptionalSteps). An element it sighted that then leaves for the whole committed tap
   * budget WAS there: the failure came after finding, so the committed tap's ElementNotFoundError is thrown as
   * LostAfterSighting, and the skip quotes the tap's own timeout.
   *
   * The presence check shares reads with its neighbours (ADR 0030, amendment A84): a producer and a taker of the
   * hand-off, through the verdict take that leaves the read kept (`forVerdict`). A sighting on the handed read reads
   * and sends nothing, so that read is still the last one when tapSpec's settle takes it as its first sample. A miss
   * on it is discarded and a fresh read follows (pollTree), so a "(not present)" rests on a fresh read; that read is
   * kept for the settle the same way.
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

  /**
   * Wait for the element to appear AND settle, then tap its center — the
   * interaction module's policy (interact/resolve.ts), shared with the MCP
   * tap tool. The resolution note is not traced: a flow's tap line names
   * the spec the author wrote, and which of several nodes carried it is the
   * tool's concern, not the trace reader's.
   *
   * One exception: when the soft keyboard covered the target and had to be
   * hidden first (interact/keyboard.ts), a `⚠ tap` line says so — even for a
   * quiet tap (a `type_pin` keypad digit: the first digit under a keyboard
   * gets the one `⚠ tap` and the one `back`; the keyboard is then gone, so
   * the following digits are plain taps — unless the screen raises the
   * keyboard again). That is not a detail of which node was chosen: the flow
   * pressed `back` and the screen re-laid-out, and an author debugging the
   * next step needs to see it. A tap that met no keyboard gets no keyboard
   * line.
   *
   * Likewise, D66: a tapped node the tree marks disabled gets a `⚠ tap` line
   * in the MCP reply's words (interact/tap.ts#DISABLED_TAP), after the
   * keyboard's and the moved tap's; the tap was sent and the flow goes on.
   * On every tap through here — an optional step's and a type_pin keypad
   * digit's too: `quiet` suppresses the tap line, not the warning, as it
   * leaves the keyboard's `⚠ tap` line (a disabled keypad key is worth seeing).
   *
   * A control inside the target that the tap landed on (tap-judgement.ts#Aim.landsOn) is named in the tap line itself,
   * no `⚠`: a wrapper round its one control is tapped so on purpose.
   */
  private async tapSpec(spec: ElementSpec, timeoutMs: number, quiet = false): Promise<void> {
    const { disabled, landsOn } = await this.tracingDismissal('⚠ tap', describeElementSpec(spec), () =>
      tapElement(this.adapter, spec, { ...this.acting, timeoutMs, ...this.handed('settle') }),
    );
    if (disabled === true) this.log('⚠ tap', DISABLED_TAP);
    if (!quiet) this.log('tap', `${describeElementSpec(spec)}${landsOn === undefined ? '' : ` (${landsOn.said})`}`);
  }

  /**
   * The ONE place the keyboard guard's work reaches the trace, for both
   * steps that go through it. Either way the line precedes whatever the step
   * logs next:
   * - the step succeeded after the guard pressed `back`: the sentence the
   *   result carries ("…; hidden before tapping", or "…; back pressed; the
   *   keyboard's state afterwards could not be read") — or, on the in-tree
   *   model, after it tapped a configured dismissal ("…; hidden by
   *   tapping id:"login_title" before tapping");
   * - the step FAILED after it: the attempt ("…; back pressed"), BEFORE the
   *   step's `✗` line — the key press happened whether or not the step
   *   survived it, and if no keyboard was really up it navigated. Without
   *   the line the trace would show a bare timeout. The same path carries the
   *   refusal when the two keyboard sources would not agree ("…; nothing
   *   sent") — any KeyboardGuardError, its `traceLine`.
   * Beside the keyboard's lines: a tap that went off the target's centre, and what lies on the target. A step with
   * none of the three (interact/keyboard-model.ts#TapSaid) logs nothing here.
   */
  private async tracingDismissal<T extends TapSaid>(
    action: '⚠ tap' | '⚠ fill',
    what: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const result = await this.tracingGuardFailure(action, run);
    if (result.keyboardHidden !== undefined) this.log(action, result.keyboardHidden);
    // The tap went off the target's centre, a node of the app being drawn
    // over it (interact/tap-judgement.ts#TapJudge.aim): said like
    // the keyboard's line — the author's next step may depend on where.
    if (result.moved !== undefined) this.log(action, movedTapText(what, result.moved));
    // Something lies on the target that a screenshot read as its own wrapper (tap-judgement.ts#Aim.liesOn): a misread must show.
    if (result.liesOn !== undefined) this.log(action, `${what}: ${result.liesOn}`);
    return result;
  }

  /**
   * The failure half of `tracingDismissal`, on its own: any
   * KeyboardGuardError's `traceLine`, logged as `action` BEFORE the error
   * goes on to the step's `✗` line. The one catch for the guard's two steps
   * above and for the post-fill `dismissKeyboard` (runFill), whose result has
   * no `keyboardHidden` to trace.
   */
  private async tracingGuardFailure<T>(action: '⚠ tap' | '⚠ fill', run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof KeyboardGuardError) this.log(action, e.traceLine);
      throw e;
    }
  }

  /**
   * THE policy for sharing a read (ADR 0030, amendment A247): what each look of a run takes of the read before it, and
   * what follows a miss on that read. Every look that takes one asks here, so none decides for itself.
   *
   * With no wipe ahead a verdict shares (ui-tree/read-handoff.ts#ReadHandOff.sharedLook). With a wipe ahead
   * (`wipeAhead`; who counts is flow/wipes-ahead.ts#WipesAhead's) a look takes no more than it did before reads were
   * shared, and pauses as long. There a flow spends its time in reads and pauses, and the state that would save the
   * app from the wipe may arrive in that time: each one saved would make the last look before the wipe come sooner
   * (tests/flow/wipe-timing.test.ts holds the times).
   *
   * A verdict on a `cond` that asks an absence (flow/condition.ts#asksAbsence) takes nothing: a `yes` resting on
   * something being gone is read fresh.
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
        return { first: this.handOff.forSettle, keepFloor: wipeAhead };
    }
  }

  /**
   * Whether a step that kept no read before reads were shared keeps one now: the ladder's final wait (ADR 0030,
   * amendment A247), a fill and a scroll_until (`offerToSettle`). Not with a wipe ahead, for `handed`'s reason. The
   * final wait takes nothing itself: the last rung's re-detect has just refused the kept read.
   */
  private sharesReads(): boolean {
    return this.wipes.noneAfterRunning();
  }

  /**
   * The step's last read, offered to the next step's settle and never to a verdict (ReadHandOff.offerToSettle), only
   * where the tree read itself waits for a quiet screen (`treeReadSettles`: Android). What comes after a settle's last
   * snapshot goes unseen, and the read saved moves that moment earlier. A dump takes about 2.3 s and snapshots after a
   * second of quiet, so it still falls well after the typing or the stroke; a fast iOS read would put it 0.5 to 1.25 s
   * after the typing, where a suggestion list, a late keyboard or a re-flow appears. To be weighed again if Android's
   * reads become fast (backlog A251).
   */
  private offerToSettle(): void {
    if (this.adapter.treeReadSettles === true && this.sharesReads()) this.handOff.offerToSettle();
  }

  /** A state's detect, by name — a SetupError for a name the config does not declare. */
  private detectOf(name: string): Condition {
    if (!defines('state', name, this.cfg)) throw new SetupError(unknownName('state', name, this.cfg));
    return this.cfg.states[name].detect;
  }

  /**
   * One condition against one tree, three-valued — flow/condition.ts owns
   * the rule; this supplies what it needs from the run: the states (an
   * unknown name is the descriptor's fault, a SetupError, for a config
   * parseConfig did not validate) and the viewport, memoized by the adapter
   * (adapters/types.ts) — one device read per adapter, however many
   * conditions ask.
   */
  private evaluate(cond: Condition, tree: UiNode): Promise<Verdict> {
    return evaluateCondition(cond, tree, {
      detectOf: (name) => this.detectOf(name),
      viewport: () => this.adapter.viewport(),
    });
  }

  /**
   * Wait for `cond` to be `yes`. `no` and `unknown` both keep polling: the
   * screen may still change either way, and a wait on a state detected by
   * an absence must not pass on a cold launch's decor. A timeout says why
   * beneath its headline (pollUntil, of `cond`). `handed` is a read handed on
   * to the wait (the method `handed`): only its `yes` ends it.
   */
  private async waitFor(cond: Condition, timeoutMs: number, what: string, handed?: HandedLook): Promise<void> {
    await this.pollUntil(
      async (tree) => pollOnVerdict(await this.evaluate(cond, tree), true),
      timeoutMs,
      what,
      { cond, handed },
    );
  }

  /**
   * Poll the UI tree until fn returns a value; throws on timeout. The loop is
   * `pollTree` (ui-tree/read-tree.ts: a failed READ is a miss, the last read
   * error is remembered, the predicate's own errors propagate at once); what
   * this adds is the flow's verdict on a timeout — an exception, worded as
   * the step the caller was waiting on, with why its last read did not
   * answer beneath it: the read error, so a genuinely broken device stays
   * diagnosable (pollTimeoutMessage, which then drops every other note), or
   * the note of `cond`'s miss (waitTimeoutError, over ui-tree/miss.ts#missOf).
   *
   * The predicate is three-valued like the conditions it polls
   * (flow/condition.ts): a value (done), `undefined` (the tree said
   * no) or `Undecided` (the tree was bare and could not say; pollTree keeps
   * that tree as `undecidedTree` while it is the last one read). Both misses
   * keep polling. On a timeout the miss is asked of the last tree, told
   * whether that tree was undecided — the author's question is why a
   * condition that may well hold was never seen to, and on a bare tree the
   * answer is that the screen had not rendered, or that a presented layer
   * hides the screen beneath it from the read (miss.ts's `bare` and
   * `presented`). A later rendered tree that said no clears it — the note is
   * about the last tree only. The window manager's word on that tree's window
   * is asked first, for every element the wait missed (ui-tree/window-mark.ts
   * #markedForMiss), bare or not; with no element (an absence, a state, a
   * `branch:`) it is not asked.
   */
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

  /**
   * `$name` → credentials[name] → `${ENV_VAR}` expansion (flow/credentials.ts
   * owns the rule and the wording). What is the engine's: a resolved secret is
   * registered for redaction before anything can log it.
   */
  private resolveValue(raw: string): ResolvedValue {
    const resolved = this.credentials.resolve(raw);
    if (resolved.secret) this.secrets.add(resolved.value);
    return resolved;
  }

  /**
   * A read error's later lines (ui-tree/miss.ts#unreadAdvice) — what a one-line quote of it leaves out: the `optional:`
   * skip line and a failure's `✗`, `⚠ reach` or `⚠ <label>` line (`logFailed`; the words their error carries,
   * ui-tree/miss.ts#UnreadError), the `⚠ detect` line, a failed `assert` line, a launch's `⚠ launch` line — as one
   * `READ_ADVICE` line after the line, or the assert block, that first quotes it, and never again in this run (A165).
   * Every later quote of the same error is its first line alone, so a stuck idb probed ten times says its paragraph of
   * advice once. `guard` drops the line when the error a run fails on carries the same words, which its
   * message says.
   */
  private advise(advice: string | undefined): void {
    if (advice === undefined || this.advised.has(advice)) return;
    this.advised.add(advice);
    this.log(READ_ADVICE, advice);
  }

  /**
   * A failure's line (`failureQuote` says the error in it), then what that one-line quote leaves out of a read error the
   * failure carries (ui-tree/miss.ts#readAdviceCarried) as `advise` says it: once per reply, after its first quote (A202).
   */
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

  /** The trace, each line redacted with every secret resolved by now (`log` redacts with those known then). */
  private redactedTrace(): TraceEntry[] {
    return this.trace.map((t) => ({ action: this.redact(t.action), detail: t.detail === undefined ? undefined : this.redact(t.detail) }));
  }

  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      const message = this.redact(errorMessage(e));
      // An error that carries a read error's advice says it in its message (ui-tree/miss.ts#readAdviceCarried): the
      // trace's line of the same words would be their second saying (`advise`). Every line redacted again with the
      // secrets known now — one logged before a later step resolved a secret its text holds would else say it — so
      // the line and the carried words are compared as both are said.
      const carried = readAdviceCarried(e);
      const said = carried === undefined ? undefined : this.redact(carried);
      const trace = this.redactedTrace().filter((t) => t.action !== READ_ADVICE || t.detail !== said);
      // The environment line alone is not a step — do not dress it up as one.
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

/**
 * `kind target` for the ✗ trace line — WHICH step failed, never its value
 * (a `type:` payload may be a credential; `fill:`/`type_pin:` values are not
 * printed either — the successful-step lines already redact them).
 */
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
  // The selector half is rendered by the one owner of that vocabulary
  // (describeElementSpec) and selected by the one owner of the field list
  // (selectorOnly) — `value`, `clear`, `timeout` never reach the line, so a
  // `fill`'s credential cannot either. `type`/`type_pin` carry no selector and
  // print the bare kind.
  const specSource = kind === 'wait' || kind === 'scroll_until' ? p.element : kind === 'tap' || kind === 'fill' ? p : undefined;
  if (specSource !== null && typeof specSource === 'object') {
    const described = describeElementSpec(selectorOnly(specSource as Record<string, unknown>));
    if (described !== '') return `${kind} ${described}`;
  }
  if (kind === 'wait' && typeof p.state === 'string') return `wait state:${JSON.stringify(p.state)}`;
  if (kind === 'swipe' && typeof p.direction === 'string') return `swipe ${p.direction}`;
  return kind;
}

/**
 * The flow-step advice after the note of an id idb's reads never listed (ui-tree/miss.ts, `idUnlisted`): wait on an
 * id idb DOES list. Lives here, not with the miss: "wait on an id" is advice for a `wait:` step. Not after
 * `noIdListed`'s note: on a read that lists no id at all there is none to wait on, and that note names
 * `text:`/`label:` instead.
 */
const WAIT_ON_A_LISTED_ID = 'or wait on an id idb does list';

/** The element a wait on `cond` misses when it times out: one it waited to be PRESENT — not an `absent` wait's, nor a condition of no element. */
const missedElement = (cond: Condition): ElementSpec | undefined => (cond.absent ? undefined : cond.element);

/**
 * What a wait's timeout says beneath its headline, and the miss its error carries: why the last read did not answer
 * (ui-tree/miss.ts#missOf, the one decision, asked with the element the wait waited to be PRESENT — `missedElement` —
 * and told whether the poll could decide that tree, `undecided`), its note (`missNote`) — and after idb's
 * `idUnlisted` note, the flow-step advice (`WAIT_ON_A_LISTED_ID`). A wait with no such element (an `absent` wait is
 * about something that stayed; a state/any/all condition, or a `branch:` with no `cond`, is not one target's story)
 * words no not-found: it says a note only for a miss that decided nothing (miss.ts#missUndecided), never the tree's
 * window facts. The miss reads the tree source from the tree's own mark (ui-tree/dialect.ts#TreeDialect.topLayerOnly),
 * not from the adapter or averi.yaml: idb's parser marks every tree it gives (adapters/ios-tree-source.ts
 * #markIdbDialect) and no other source does; a read that failed is `unread` — its error is the story, which
 * pollTimeoutMessage says whole in the note's place.
 *
 * The miss rides on the error (`WaitMissedError`, `waitTimeoutError`) whatever its kind but `unread`, so an
 * optional step's skip line says its note — without the flow advice, which is for a failed `wait:` step.
 */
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

/**
 * The error a wait on `cond` throws at its timeout, of its last read (`last`, marked already by the window manager's
 * word): the headline, and beneath it the read error whole or the miss's note (`waitTimeoutHint`). It carries the
 * miss (`WaitMissedError`) only where that note is what the message says beneath the headline — never after a failed
 * read, which the message says whole in the note's place and whose raw error must not ride out on the error
 * (ui-tree/miss.ts#CarriedMiss, which the compiler holds; ADR 0043): that one is a ui-tree/miss.ts#UnreadError,
 * carrying only the words a one-line quote of the read error leaves out. Pure.
 */
export function waitTimeoutError(
  cond: Condition | undefined,
  what: string,
  timeoutMs: number,
  last: LastRead,
): Error {
  const { hint, miss } = waitTimeoutHint(cond, last);
  const message = pollTimeoutMessage(what, timeoutMs, last.readError, hint === undefined ? [] : [hint]);
  return miss !== undefined && carriable(miss) && hint !== undefined ? new WaitMissedError(message, miss) : timeoutError(message, last.readError);
}

/**
 * A tap step's `timeout:` is step configuration, not selector vocabulary —
 * strip it before the spec reaches findBySpec/describeElementSpec (it would match
 * nothing and leak into traces). Returns the pure ElementSpec plus the parsed
 * override, if any.
 */
function splitTapSpec(tap: TapSpec): { spec: ElementSpec; timeoutMs: number | undefined } {
  const { timeout, ...spec } = tap;
  return { spec, timeoutMs: timeout !== undefined ? parseDuration(timeout) : undefined };
}
