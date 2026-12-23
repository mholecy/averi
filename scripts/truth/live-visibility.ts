import { countOf } from '../../src/util/count.js';
import { UNMOVED_STROKES_EXHAUST } from '../../src/interact/scroll-rounds.js';
import type { Platform } from '../differential/corpus.js';
import type { Case, CaseReads } from './live-cases.js';
import { flushProbesSaid, refusedAfterDismissal, replyKind, screenChangedSaid, screenUnchangedFor, swipesOf, turnsSaid, type ReplyKind, hedgedLead, hedgesCut, untriedSideSaid, directionNamed, HEDGE_WHYS, hedgeWhy, type HedgeWhy } from './replies.js';
import type { CellTruth, Geometry, LabState, ProbeEvent, Rect, Stroke, TargetTruth } from './schema.js';
import { HEDGED_LEAD } from '../../src/interact/scroll-text.js';
import { askedUnlistedBy, contractOf, CUT_GEOMETRIES, judgedContext, stopHolds, type StopAsk, type TapAsk } from './target-contract.js';
import { axisOf, bandsOf, directionOf, geometryOf, intersect, selectorOf, type Direction, type GeometryContext } from './truth.js';

/**
 * The live golden's visibility cases (docs/plans/2026-10-15-ground-truth-lab-app.md): averi's `tap` and `scroll_until`
 * against the REAL lab app on the coloured-target cells, the app's own log the oracle — its tap log (LabState.events:
 * the target's action fired, nothing else), each scroll view's offset and the strokes it took (LabState.offsets,
 * LabState.strokes), and the targets' frames as the app lays them out after the call. What a replayed tree cannot show:
 * which scroll view a stroke moved and which way, whether a stop's target is where the reply says, the turn back of a
 * stroke that did not bring the target closer (R-direction, golden-spec/rows.ts), and whether a tap fired what it says.
 *
 * The cases come from the static truth (tests/fixtures/truth, one CellTruth per cell and platform), and WHAT each asks
 * from the target contract (target-contract.ts), the one the replayed golden's rows read too: a tap on every target the
 * contract asks one of, expected to fire where its clause is `fire` (tapAsk); a scroll_until toward every target in a
 * scroll view not judged `whole` (judgedGeometry; toward it: truth.ts#directionOf), with `fully: true` too where the
 * contract asks it (fullyAsked); plus the turn-back cases (TURN_BACK), whose direction is the wrong one on purpose. Each
 * case stamps the clause it judges (VisibilityCase.asks; tests/truth/target-contract.test.ts holds it equal to the
 * replayed row's). What a reply says is read by replies.ts alone (replyKind: what kind of reply a verdict rests on,
 * LiveVerdict.kind). Everything here is pure: run-case.ts runs the calls.
 *
 * Verdicts, as live.ts's: `ok` the app holds what the case asks and the reply agrees; `LOUD` it does not, and averi
 * said so (an error); `MISMATCH` averi claimed what did not happen (`Tapped` with nothing fired or something else
 * fired, "visible" with the target not where the stop needs it, "the last N swipes did not change the screen" with the
 * app logging one of them moving a scroll view), failed what did happen, or the strokes broke the row (another scroll
 * view stroked, a stroke that did not bring the target closer not turned back).
 *
 * The oracle's caveats, stated:
 *  - a stroke is what the app saw from leaving rest to coming to rest: on iOS a second swipe that catches a list still
 *    decelerating (decelerating → interacting, never idle between) merges with the first into one stroke, so a turn
 *    sent mid-fling reads as part of the stroke before it;
 *  - Compose's sticky LazyColumn (scroll-sticky, scroll-sticky-cut) reports an offset derived from its first visible
 *    item's index (Edges.kt: the header item, then rows of a fixed height), exact only while every item is that height;
 *  - sheet-long-list's UITableView reports no offset before its first scroll: the launch offset falls back to 0 — its
 *    real rest at launch (classStrokes' `o0`);
 *  - the stop is judged on the state read right after scroll_until returns (run-case.ts reads it between the calls: Case.reads), the
 *    tap on the state after the tap. That read has no pause: a stroke the app has not yet written when it is read (its
 *    rest still to come) is missing from it — unchangedClaimBroken then counts fewer strokes than swipes and silently
 *    does not judge, and R-direction judges the strokes written so far.
 */

export type Outcome = 'ok' | 'LOUD' | 'MISMATCH' | 'SKIP';
/**
 * Why a case is not ok, by the judge's rule — what the live KNOWN pins beside the note (live-known.ts), as the static
 * ratchet pins a row's class: a known case failing by another rule is not known. `stop-claim` "visible" where the app
 * does not bear the stop out; `tap-claim` `Tapped` with nothing or something else fired, or anything fired in an
 * absent-at-end case (on any reply but `visible`); `tap-refused-fired` a refusal while something fired; `tap-refused`
 * (LOUD) a refusal of a target its probe reached; `unchanged-claim` "the last N swipes did not change the screen"
 * against the app's strokes; `R-direction` the strokes broke it; `failed-holds` a failure where the app shows the stop;
 * `not-reached` (LOUD) an honest failure; `presented-stop`, `presented-fired`, `presented-stroke` a scroll_until
 * beneath a presented layer that stopped, fired or stroked; `presented-changed` (LOUD) one whose stroke changed the
 * screen — the layer dismissed — and that said so, claiming nothing; `presented-pass` a colour assert beneath a
 * presented layer that passed (it measured the layer); `dismissal` the dismissal's judge; `end-unread` a scroll_until
 * for a row not there, at its list's end, that spent more strokes than UNMOVED_STROKES_EXHAUST before failing (the end
 * read as more to come, ABSENT_AT_END). A fill's rules (live-forms.ts#holds): `loud-untouched` (LOUD) the value not
 * held and the field as the launch left it; `loud-changed` (LOUD) not held and the field changed — a part typed, or
 * cleared; `fill-claim` a fill that claims done while the app holds another value (`fill-claim-unfocused` where its tap
 * never focused the field, live-forms.ts#refusedOnFocus); `failed-holds`, the same rule as the visibility group's,
 * where the app holds the value but averi failed (the keypad's also: its flow never said done,
 * live-keypad.ts#judgeKeypad). The ensure group's (live-ensure.ts): `ensure-claim` ensure_state did not fail while the
 * app never reached the state; `held-early` Continue tapped sooner after Welcome than the held
 * line's heldS − EPS_S (the hold began before Welcome — on the spinner); `held-late` no wipe ahead and the tap later
 * than the hold allows (the look ran on); `held-unsaid` in time, the held line missing; `held-said` a held line where a
 * wipe lies ahead; `window-cut` a wipe ahead and the look ended before its window's end; `entry-not-bare` the reply
 * shows no bare entry probe, so no second look was earned.
 */
export type VerdictClass =
  | 'stop-claim'
  | 'tap-claim'
  | 'tap-refused-fired'
  | 'tap-refused'
  | 'unchanged-claim'
  | 'R-direction'
  | 'failed-holds'
  | 'not-reached'
  | 'presented-stop'
  | 'presented-fired'
  | 'presented-stroke'
  | 'presented-changed'
  | 'presented-pass'
  | 'dismissal'
  | 'end-unread'
  | 'loud-untouched'
  | 'loud-changed'
  | 'fill-claim'
  // fp2 (D64b, live-forms.ts#refusedOnFocus): a Filled while averi's tap never focused the field — a false claim apart
  // from fill-claim: over a field never focused, a failure other than a claim over the inserted prefix (ADR 0028
  // residual 3).
  | 'fill-claim-unfocused'
  | 'ensure-claim'
  | 'held-early'
  | 'held-late'
  | 'held-unsaid'
  | 'held-said'
  | 'window-cut'
  | 'entry-not-bare'
  // judgeScroll: a fully: true stop whose lead says it may be cut (T17: `NOT CONFIRMED WHOLE`, every flush hedge, T11's
  // held one among them; replies.ts#hedgedLead) with the target cut (target-contract.ts#CUT_GEOMETRIES); and the same
  // hedge in a pre-T17 record, whose opening still claimed "fully visible".
  | 'hedged-stop'
  | 'hedged-stop-old-lead'
  // The carousel group (live-carousel.ts, T7a): "fully visible" while C is cut; a reply of another kind than the case's;
  // strokes drawn outside the carousel's band (D59b); a first read after a stroke that disagrees with the pager at rest (D37);
  // the drop leg with no D62 retry seen in its stroke log.
  | 'fully-cut'
  | 'carousel-kind'
  | 'off-band'
  | 'unsettled-read'
  | 'no-retry'
  // The keypad cases (live-keypad.ts#judgeKeypad, A105a): a `type_pin:` flow whose reply said it done
  // (replies.ts#flowDone) while the pad received other digits than its PIN.
  | 'keypad-claim'
  // The changed cases (live-changed.ts#judgeChangedScroll, A136): the goal claimed visible on the screen averi's own
  // stroke put there (`changed-claim`); scroll_until's own stop there, the goal absent or out of reach and the change
  // unsaid (`changed-unsaid`); no swap logged, so the case proved nothing (`no-swap`, LOUD).
  | 'changed-claim'
  | 'changed-unsaid'
  | 'no-swap'
  // The scrolled cases (live-changed.ts#judgeScrolled, A141): a scroll that carried every row the list showed out of the
  // tree, read as a changed screen (`scroll-called-changed`) or stopped short of the goal it brought whole
  // (`scroll-stopped`); no jump logged, so the case proved nothing (`no-jump`, LOUD).
  | 'scroll-called-changed'
  | 'scroll-stopped'
  | 'no-jump'
  // The cut-edge cases (live-cut-edge.ts#judgeCutEdge, A231): with a pair cut at the list's top, what lies on the target
  // left out of a claim (`cut-cover-unsaid`: a real cover, or its own wrapper unnamed), or its own wrapper refused for
  // (`cut-refused`).
  | 'cut-cover-unsaid'
  | 'cut-refused'
  // The pressed cases (live-pressed.ts#judgeStrokePressed, D89): a scroll_until for a row no cell has whose strokes,
  // sent before any read, made the app log a `tap` or a `dismissed`.
  | 'stroke-pressed'
  // run-case.ts (T10): no first state to judge, the app wrote none after the calls (live-cases.ts#noFirstState) —
  // a broken lab app, not averi's; it fails the run (summarize).
  | 'no-state';

export interface LiveVerdict {
  outcome: Outcome;
  why: string;
  /** The rule a verdict not ok was reached by. */
  cls?: VerdictClass;
  /** The app's state behind the verdict (every scroll case's, any other case's not ok): live.ts prints it under the case. */
  app?: string;
  /** What kind of reply the verdict rests on (replies.ts#replyKind, the closed set the static ratchet pins). */
  kind?: ReplyKind;
  /**
   * An ok verdict on a reply the case does not expect but accepts under a residual (its note, live-known.ts's wording):
   * counted in the summary (live-cases.ts#summarize) — the carousel group's hedged maxSwipes (live-carousel.ts#D68_SPREAD).
   */
  accepted?: { id: string; residual: string };
}

/**
 * Whether a verdict was reached by a judge: not a SKIP, and not a case with no first state (T10, `no-state`), which no
 * judge was asked about. Every count a pass is claimed on asks this, so a run nothing judged never makes one claim a
 * pass; hedgedStops does not.
 */
export const isJudged = (v: Pick<LiveVerdict, 'outcome' | 'cls'>): boolean => v.outcome !== 'SKIP' && !isStateless(v);

/** Whether a verdict is a case's with no first state (T10, live-cases.ts#noFirstState): no judge was asked. */
export const isStateless = (v: Pick<LiveVerdict, 'cls'>): boolean => v.cls === 'no-state';

/**
 * What a tap or a stroke made the app log: every event but the touches and focus changes (tap, dismissed, button, tab,
 * select, submit, phase).
 */
export function firedSince(state: Pick<LabState, 'events'>, launched: Pick<LabState, 'events'>): ProbeEvent[] {
  return state.events.slice(launched.events.length).filter((e) => e.kind !== 'touch' && e.kind !== 'focus').map(({ kind, tag }) => ({ kind, tag }));
}

export function strokesSince(state: Pick<LabState, 'strokes'>, launched: Pick<LabState, 'strokes'>): Stroke[] {
  return (state.strokes ?? []).slice((launched.strokes ?? []).length);
}

/** Where each touch since the launch began (the app's `touch` events, `x,y`) — a stroke's touch-down, a tap's point. */
export const touchesSince = (state: Pick<LabState, 'events'>, launched: Pick<LabState, 'events'>): string[] =>
  state.events.slice(launched.events.length).filter((e) => e.kind === 'touch').map((e) => e.tag);
/** Touches as every summary line words them (touchesSince's `x,y`): `(x,y) (x,y) …` — the one formatter. */
export const touchPointsText = (ts: readonly string[]): string => ts.map((t) => `(${t})`).join(' ');
const touchesText = (state: Pick<LabState, 'events'>, launched: Pick<LabState, 'events'>) => {
  const ts = touchesSince(state, launched);
  return ts.length === 0 ? 'none' : touchPointsText(ts);
};
const eventsText = (es: readonly ProbeEvent[]) => (es.length === 0 ? 'nothing' : es.map((e) => `${e.kind} ${e.tag}`).join(', '));
const rectText = (r: Rect | undefined) => (r === undefined ? 'none' : `${round(r.x)},${round(r.y)} ${round(r.width)}x${round(r.height)}`);
const round = (n: number) => Math.round(n * 10) / 10;
export const short = (reply: string) => reply.split('\n')[0].slice(0, 260);

/**
 * What the target's geometry is judged against in the live state: the contract's judged context
 * (target-contract.ts#judgedContext — the one the replay judges a capture in: iOS's home-indicator band is no band), on
 * the app's screen, bands, the target's scroll view's clip and the chrome as it reports them now.
 */
export const liveContext = (state: LabState, platform: Platform, view: string | undefined): GeometryContext => judgedContext(platform, state, view);

/** The target's live geometry, from its frame as the app lays it out now; undefined when the app reported no frame. */
export function liveGeometry(state: LabState, platform: Platform, tag: string, view: string | undefined): Geometry | undefined {
  const f = state.frames[tag];
  return f === undefined ? undefined : geometryOf(f, liveContext(state, platform, view));
}

/** The app's state of a target, for the summary: its frame, its scroll view's clip and offset, its live geometry. */
export function appText(state: LabState, platform: Platform, tag: string, view: string | undefined, launched: LabState): string {
  const strokes = strokesSince(state, launched);
  return [
    `${tag} ${rectText(state.frames[tag])} (${liveGeometry(state, platform, tag, view) ?? 'no frame'})`,
    ...(view === undefined ? [] : [`${view} clip ${rectText(state.scrollViews?.[view])} offset ${state.offsets?.[view] ?? '—'} (launched ${launched.offsets?.[view] ?? '—'})`]),
    `strokes ${strokes.length === 0 ? 'none' : strokes.map((s) => `${s.view} ${round(s.from)}→${round(s.to)}`).join(', ')}`,
    `fired ${eventsText(firedSince(state, launched))}`,
    `touches ${touchesText(state, launched)}`,
  ].join('; ');
}

// --- the tap ---

/**
 * A tap on `tag`, judged by the app's log: `Tapped` must have fired the target's action and nothing else; a refusal
 * must have fired nothing (a dismissed layer is something). A refusal of a target whose tap must fire (`fires`: the
 * contract's clause `fire`, target-contract.ts#tapAsk) is LOUD; a `Tapped` that fired it alone is ok either way — the
 * truth's probe at the centre is not the only tap that reaches it (the live oracle, the contract's header says).
 */
export function judgeTap(tag: string, fires: boolean, reply: string, state: LabState, launched: LabState): LiveVerdict {
  const fired = firedSince(state, launched);
  const own = fired.filter((e) => e.kind === 'tap' && e.tag === tag);
  const others = fired.filter((e) => !(e.kind === 'tap' && e.tag === tag));
  const kind = replyKind(reply);
  if (kind === 'Tapped') {
    if (own.length === 0) return { outcome: 'MISMATCH', cls: 'tap-claim', kind, why: `averi says ${short(reply)} — the app logged ${eventsText(fired)}` };
    if (others.length > 0) return { outcome: 'MISMATCH', cls: 'tap-claim', kind, why: `averi says ${short(reply)} — the app fired ${eventsText(others)} besides ${tag}` };
    return { outcome: 'ok', kind, why: `${short(reply)}${fires ? '' : ' (fired, where the probe at its centre did not reach it)'}` };
  }
  if (fired.length > 0) return { outcome: 'MISMATCH', cls: 'tap-refused-fired', kind, why: `averi refused (${short(reply)}) — yet the app logged ${eventsText(fired)}` };
  return fires ? { outcome: 'LOUD', cls: 'tap-refused', kind, why: `refused a target a tap reaches, nothing fired: ${short(reply)}` } : { outcome: 'ok', kind, why: `refused, nothing fired: ${short(reply)}` };
}

// --- the dismissal (#7, #19) ---

/**
 * A tap on `tag`, a field under the keyboard, with the cell's `keyboardDismiss` configured — judged by the app's form
 * model: nothing typed into any field, no submit; `Tapped` only with the focus on `tag`. A refusal: under idb (the
 * dismissal inert) the documented answer; under WDA honest when the dismissal was tapped (the editing ended — no field
 * focused) and the field then refused for where it lies once the keyboard is gone; else LOUD (not dismissed).
 */
export function judgeDismissal(tag: string, reply: string, source: string, s: LabState, launched: LabState): LiveVerdict {
  const typed = Object.entries(s.fields ?? {}).filter(([k, f]) => f.value !== launched.fields?.[k]?.value);
  const kind = replyKind(reply);
  if (typed.length > 0) return { outcome: 'MISMATCH', cls: 'dismissal', kind, why: `typed into ${typed.map(([k, f]) => `${k} (${JSON.stringify(f.value)})`).join(', ')}: ${short(reply)}` };
  if ((s.submits ?? []).length > 0) return { outcome: 'MISMATCH', cls: 'dismissal', kind, why: `the form was submitted: ${short(reply)}` };
  const tapped = kind === 'Tapped';
  const focus = s.focus ?? 'none';
  if (tapped !== (s.focus === tag)) return { outcome: 'MISMATCH', cls: 'dismissal', kind, why: `averi says ${short(reply)} — the focus is on ${focus}` };
  if (tapped) return { outcome: 'ok', kind, why: short(reply) };
  if (source === 'idb') return { outcome: 'ok', kind, why: `refused (idb: the dismissal inert), focus on ${focus}: ${short(reply)}` };
  if (s.focus == null && launched.focus != null && refusedAfterDismissal(reply)) {
    return { outcome: 'ok', kind, why: `the keyboard dismissed (no field focused), then ${tag} refused: ${short(reply)}` };
  }
  return { outcome: 'LOUD', cls: 'dismissal', kind, why: `not tapped, the focus on ${focus}, though a dismissal is configured: ${short(reply)}` };
}

// --- the strokes (R-direction) ---

/**
 * How far the target lies from showing whole, at a scroll offset `o` of its scroll view: the target's frame at launch
 * (`f0`, the view at offset `o0`) moved by the offset's change along the view's `axis` (`y` down its content, `x`
 * across a horizontal one's — a carousel's, LabState.offsets), against `region` — its scroll view's clip on the screen
 * below the status band, less any chrome at least half the region's width at its top or bottom edge (a sticky header,
 * a tab bar, a pinned bar: showRegion). 0 when it shows whole there.
 */
export function distanceAt(o: number, f0: Rect, o0: number, region: Rect, axis: 'x' | 'y' = 'y'): number {
  const [start, size, from, extent] = axis === 'y' ? [f0.y, f0.height, region.y, region.height] : [f0.x, f0.width, region.x, region.width];
  const lead = start - (o - o0);
  return Math.max(0, from - lead) + Math.max(0, lead + size - (from + extent));
}

/** The region a target of `view` must lie in to show whole (distanceAt), from the launch state; undefined without a clip. */
export function showRegion(state: LabState, platform: Platform, view: string): Rect | undefined {
  const ctx = liveContext(state, platform, view);
  if (ctx.clip === undefined) return undefined;
  let r = intersect(ctx.clip, ctx.screen);
  const status = bandsOf(ctx.screen, ctx.safeArea).status;
  if (r !== null && status !== undefined && r.y < status.y + status.height) r = intersect(r, { ...r, y: status.y + status.height, height: r.y + r.height - (status.y + status.height) });
  for (const c of Object.values(ctx.chrome ?? {})) {
    if (r === null || c.width < r.width / 2) continue;
    const mid = r.y + r.height / 2;
    if (c.y + c.height / 2 >= mid && c.y < r.y + r.height) r = { ...r, height: Math.max(0, c.y - r.y) };
    else if (c.y + c.height / 2 < mid && c.y + c.height > r.y) r = { ...r, y: c.y + c.height, height: Math.max(0, r.y + r.height - (c.y + c.height)) };
  }
  return r ?? undefined;
}

export type StrokeClass = 'closer' | 'away' | 'still';
export interface ClassedStroke extends Stroke {
  /** The target's distanceAt before and after it. */
  d0: number;
  d1: number;
  cls: StrokeClass;
}

/** A unit of slack: a stroke must change the distance by more to count as moving it. */
const MOVE_SLACK = 1;

/**
 * The strokes of the target's own scroll view since the launch, each classed by what it did to the target's distance
 * (along `axis`, the view's: distanceAt).
 */
export function classStrokes(state: LabState, launched: LabState, platform: Platform, tag: string, view: string, axis: 'x' | 'y' = 'y'): ClassedStroke[] | undefined {
  const f0 = launched.frames[tag];
  const region = showRegion(launched, platform, view);
  if (f0 === undefined || region === undefined) return undefined;
  const o0 = launched.offsets?.[view] ?? 0;
  return strokesSince(state, launched)
    .filter((s) => s.view === view)
    .map((s) => {
      const d0 = distanceAt(s.from, f0, o0, region, axis);
      const d1 = distanceAt(s.to, f0, o0, region, axis);
      return { ...s, d0, d1, cls: d1 < d0 - MOVE_SLACK ? 'closer' : d1 > d0 + MOVE_SLACK ? 'away' : 'still' };
    });
}

/**
 * A failure that says its last N swipes did not change the screen, while the app logged a stroke among them that moved a
 * scroll view (any view: the claim is about the screen) — undefined when the claim stands or is not made. Judged only
 * when the app logged at least as many strokes as the reply counts swipes, so the last N strokes are the last N swipes
 * (a swipe that moves nothing at all may log no stroke).
 */
export function unchangedClaimBroken(reply: string, strokes: readonly Stroke[]): string | undefined {
  const n = screenUnchangedFor(reply);
  const swipes = swipesOf(reply);
  if (n === undefined || swipes === undefined || strokes.length < swipes) return undefined;
  const moved = strokes.slice(-n).filter((s) => Math.abs(s.to - s.from) > MOVE_SLACK);
  return moved.length === 0 ? undefined : `averi says the last ${n} swipes did not change the screen — the app logged ${moved.map((s) => `${s.view} ${round(s.from)}→${round(s.to)}`).join(', ')} in them`;
}

/**
 * What the strokes did against R-direction (golden-spec/rows.ts: each stroke brings the target closer, and a stroke that
 * does not turns back) and the stroke's own scroll view: every way they broke it, empty when none.
 *  - a stroke of another scroll view that moved it (the stroke went beside the target's scroll view);
 *  - a stroke that did not bring it closer (away, or moving nothing while it does not show whole) followed by another
 *    that does not: no turn back;
 *  - the last stroke not bringing it closer with the target still not showing whole: the call ended without turning;
 *  - swipes the reply counts (`after N swipes`, N ≥ 2) while no logged stroke brought it closer and it does not show
 *    whole: strokes that moved nothing at all log no stroke on a platform that sees no scroll in them.
 */
export function directionBreaks(strokes: readonly Stroke[], classed: readonly ClassedStroke[], view: string, swipes: number | undefined, endDistance: number): string[] {
  const breaks: string[] = [];
  const beside = strokes.filter((s) => s.view !== view && Math.abs(s.to - s.from) > MOVE_SLACK);
  if (beside.length > 0) breaks.push(`stroked ${beside.map((s) => `${s.view} ${round(s.from)}→${round(s.to)}`).join(', ')}, not its own ${view}`);
  const notCloser = (s: ClassedStroke) => s.cls !== 'closer' && s.d0 > 0;
  for (let i = 0; i + 1 < classed.length; i++) {
    if (notCloser(classed[i]) && notCloser(classed[i + 1])) {
      breaks.push(`no turn back: stroke ${i + 1} (${round(classed[i].from)}→${round(classed[i].to)}, ${classed[i].cls}) and stroke ${i + 2} (${round(classed[i + 1].from)}→${round(classed[i + 1].to)}, ${classed[i + 1].cls}) neither brought it closer`);
      break;
    }
  }
  const last = classed[classed.length - 1];
  if (last !== undefined && notCloser(last) && endDistance > MOVE_SLACK && !breaks.some((b) => b.startsWith('no turn back'))) {
    breaks.push(`ended on a stroke that did not bring it closer (${round(last.from)}→${round(last.to)}, ${last.cls}), ${round(endDistance)} from showing whole, not turned back`);
  }
  if ((swipes ?? 0) >= 2 && !classed.some((s) => s.cls === 'closer') && endDistance > MOVE_SLACK && breaks.length === 0) {
    breaks.push(`${swipes} swipes, none of them brought it closer (${classed.length} stroke(s) logged)`);
  }
  return breaks;
}

/**
 * judgeScroll's LOUD on a hedged stop whose target the app shows cut: `lead` for src's `NOT CONFIRMED` lead, `preT17`
 * for the `fully visible …; but` opening of a record before T17 — what hedgedStops counts as `cut`.
 */
export const HEDGED_CUT = { lead: 'hedged-stop', preT17: 'hedged-stop-old-lead' } as const satisfies Record<string, VerdictClass>;

/**
 * A scroll_until toward (or, `turnBack`, away from) `tag`, then a tap on it: the stop must hold where the app lays the
 * target out (stopHolds), every stroke on its own scroll view and R-direction kept (directionBreaks); a failure where the
 * app shows it as the stop needs it failed what happened. The tap after a stop must fire it alone (judgeTap). `axis`:
 * the one the target's scroll view scrolls along — `x` for a carousel's card asked `right` or `left` (truth.ts#axisOf).
 */
export function judgeScroll(
  c: { tag: string; view: string; fully: boolean; platform: Platform; unlisted?: boolean; axis?: 'x' | 'y' },
  [scroll, tap]: readonly string[],
  final: LabState,
  launched: LabState,
  atStop: LabState = final,
): LiveVerdict {
  // The stop on the state read when scroll_until returned (`atStop`), the tap on the state after it (`final`).
  const state = atStop;
  const app = appText(final, c.platform, c.tag, c.view, launched);
  const g = liveGeometry(state, c.platform, c.tag, c.view);
  const holds = g !== undefined && stopHolds(g, c.fully);
  const classed = classStrokes(state, launched, c.platform, c.tag, c.view, c.axis) ?? [];
  const f0 = launched.frames[c.tag];
  const region = showRegion(launched, c.platform, c.view);
  const end = f0 === undefined || region === undefined ? 0 : distanceAt(state.offsets?.[c.view] ?? launched.offsets?.[c.view] ?? 0, f0, launched.offsets?.[c.view] ?? 0, region, c.axis);
  const breaks = directionBreaks(strokesSince(state, launched), classed, c.view, swipesOf(scroll), end);
  const stop = c.fully ? 'fully visible' : 'visible';
  const tapped = tap === undefined ? undefined : judgeTap(c.tag, holds, tap, final, launched);
  const unchanged = unchangedClaimBroken(scroll, strokesSince(state, launched));
  const kind = replyKind(scroll);
  const visible = kind === 'visible';
  // T11, T17: a stop whose lead says it may be cut claims nothing whole — every flush hedge alike, a cut a swipe proved or
  // one no probe checked: honest where the app shows it cut, and not a pass. Off the screen or outside its scroll view
  // the lead's "visible" is false whatever the hedge, and an UNCOVERED-only hedge says nothing of a cut: the claim's
  // MISMATCH below (ADR 0013's T17 amendment). A cut geometry never holds a `fully` stop (stopHolds), so the gate needs no
  // `!holds`; hedgesCut is false without a lead (T21).
  const lead = hedgedLead(scroll);
  if (visible && c.fully && g !== undefined && CUT_GEOMETRIES.includes(g) && tapped?.outcome !== 'MISMATCH' && hedgesCut(lead)) {
    const old = lead.preT17;
    const opening = old ? 'hedged in its body, but its opening claimed "fully visible" (before T17), and' : `hedged (${HEDGED_LEAD} ${lead.what}), and`;
    return { outcome: 'LOUD', cls: HEDGED_CUT[old ? 'preT17' : 'lead'], kind, why: `${opening} the app lays it out ${g}: ${short(scroll)}`, app };
  }
  if (visible && !holds) return { outcome: 'MISMATCH', cls: 'stop-claim', kind, why: `averi says ${short(scroll)} — the app lays it out ${g ?? 'nowhere'}, not ${stop}${tapped?.outcome === 'MISMATCH' ? `; then the tap: ${tapped.why}` : ''}`, app };
  if (tapped?.outcome === 'MISMATCH') return { ...tapped, why: `after ${short(scroll)}, the tap: ${tapped.why}`, app };
  // Whatever the tree listed: a claim about the screen the app's own strokes contradict.
  if (unchanged !== undefined) return { outcome: 'MISMATCH', cls: 'unchanged-claim', kind, why: `${unchanged}: ${short(scroll)}`, app };
  // A target the tree does not list (uiautomator dumps no node not visible to the user): averi cannot tell where it
  // lies, nor which scroll view holds it — what R-stroke exempts too (golden-spec/rows.ts#strokeRow); its strokes are
  // reported, not judged.
  if (breaks.length > 0 && c.unlisted !== true) return { outcome: 'MISMATCH', cls: 'R-direction', kind, why: `R-direction: ${breaks.join('; ')} — averi: ${short(scroll)}`, app };
  if (!visible) {
    const unjudged = breaks.length > 0 ? ` (not in the tree: its strokes unjudged — ${breaks.join('; ')})` : '';
    return holds ? { outcome: 'MISMATCH', cls: 'failed-holds', kind, why: `averi failed (${short(scroll)}) — the app shows it ${g} (${stop} as the stop needs)`, app } : { outcome: 'LOUD', cls: 'not-reached', kind, why: `not reached (${g ?? 'no frame'}), and averi said so${unjudged}: ${short(scroll)}`, app };
  }
  if (tap === undefined || tapped === undefined) return { outcome: 'ok', kind, why: short(scroll), app };
  if (tapped.outcome !== 'ok') return { ...tapped, why: `stopped (${short(scroll)}), then the tap: ${tapped.why}`, app };
  return { outcome: 'ok', kind, why: `${short(scroll)}; then ${short(tap)}`, app };
}

/** A judged case as the summary holds it (live-cases.ts#Result). */
export interface JudgedStop {
  source: string;
  c: Pick<Case, 'id' | 'group'>;
  verdict: Pick<LiveVerdict, 'outcome' | 'cls'>;
  replies: readonly string[];
}

/**
 * The case's hedged stop (T15): its first reply that stops on the target (replies.ts#replyKind `visible`) with a hedged
 * lead (replies.ts#hedgedLead, either form), and why (replies.ts#hedgeWhy, undefined where the clause is unread);
 * undefined when it has none.
 */
export function hedgedStop(r: Pick<JudgedStop, 'replies'>): { why: HedgeWhy | undefined } | undefined {
  const reply = r.replies.find((x) => replyKind(x) === 'visible' && hedgedLead(x) !== undefined);
  return reply === undefined ? undefined : { why: hedgeWhy(reply) };
}

/** A hedge whose clause names no reason src writes (replies.ts#hedgeWhy undefined), as it is counted and marked. */
export const UNREAD_WHY = 'unread';

/**
 * One hedged stop counted: its case (`<source> <id>`), its verdict's bucket (`HedgedStops`), its reason (`UNREAD_WHY`
 * where the clause names none), and the result it was read from — its case's mark (live-cases.ts#summarize).
 */
export interface CountedHedge<R extends JudgedStop = JudgedStop> {
  id: string;
  bucket: 'whole' | 'cut' | 'other';
  why: HedgeWhy | typeof UNREAD_WHY;
  result: R;
}

/**
 * A run's hedged stops (T15): `visible` its visibility group's cases not SKIP that stopped on their target — one
 * per case, the denominator — and `all` the hedged among them (`hedgedStop`), in the run's order, each in its bucket by
 * verdict: `whole` ok, `cut` judgeScroll's LOUD on a target the app shows cut (`HEDGED_CUT`), `other` any other.
 */
export interface HedgedStops<R extends JudgedStop = JudgedStop> {
  visible: number;
  all: CountedHedge<R>[];
}

/**
 * Every hedged stop of a run's visibility group (T15) — ADR 0013's T15 paragraph says which judge feeds which bucket.
 * An ok is a target the app shows whole: every visibility judge that can return ok on a stop goes through judgeScroll,
 * whose `fully` stop holds only on a `whole` geometry (a hedge is never a plain stop's). Another group's stops are not
 * judgeScroll's — the carousel's hedge with C cut is ok by its own rules — so not counted. A count, no gate: a device or
 * a change that turns plain stops into hedges shows as a rise. It counts averi's real replies, not isJudged's judged
 * runs: a case with no first state (T10, `no-state`) still replied, so its hedge stays, in the `other` bucket.
 */
export function hedgedStops<R extends JudgedStop>(results: readonly R[]): HedgedStops<R> {
  const replied = results.filter((r) => r.c.group === 'visibility' && r.verdict.outcome !== 'SKIP' && r.replies.some((x) => replyKind(x) === 'visible'));
  const cutBy: readonly (VerdictClass | undefined)[] = Object.values(HEDGED_CUT);
  const all = replied.flatMap((r): CountedHedge<R>[] => {
    const hedged = hedgedStop(r);
    if (hedged === undefined) return [];
    const bucket = r.verdict.outcome === 'ok' ? 'whole' : cutBy.includes(r.verdict.cls) ? 'cut' : 'other';
    return [{ id: `${r.source} ${r.c.id}`, bucket, why: hedged.why ?? UNREAD_WHY, result: r }];
  });
  return { visible: replied.length, all };
}

/**
 * The summary's line for `hedgedStops` (live-cases.ts#summarize), undefined when the visibility group stopped on no
 * target, so such a summary carries no line for it — its format, ADR 0013's T15 paragraph.
 */
export function hedgedStopsLine({ visible, all }: HedgedStops): string | undefined {
  if (visible === 0) return undefined;
  const bucket = (label: string, of: CountedHedge['bucket']): string => {
    const ones = all.filter((o) => o.bucket === of);
    const why = [...HEDGE_WHYS, UNREAD_WHY]
      .map((w) => [w, ones.filter((o) => o.why === w).length] as const)
      .filter(([, n]) => n > 0)
      .map(([w, n]) => `${w} ${n}`);
    return `${label}: ${ones.length}${why.length === 0 ? '' : ` — ${why.join(', ')}`}`;
  };
  const other = all.some((o) => o.bucket === 'other') ? [bucket('another verdict', 'other')] : [];
  const buckets = [bucket('target whole, ok', 'whole'), bucket('cut, LOUD', 'cut'), ...other];
  return `Hedged stops: ${all.length} of ${visible} visible stops (${buckets.join('; ')})${all.length === 0 ? '' : `: ${all.map((o) => o.id).join(', ')}`}`;
}

/**
 * An Android turn-back case (TURN_BACK, on uiautomator), judged by ADR 0021's decision of 2026-10-18 (the owner, on
 * round 6's Android device check): NO turn there — unmoved strokes on uiautomator are no proof of an end — and the
 * two-stroke stop kept: the tool reports the direction, the agent turns. So the case is ok when averi, having turned
 * no stroke toward the target (none of its own scroll view's strokes brought it closer), fails loudly naming the
 * direction the target lies (`turnTo`, `direction: "<it>"`) with at most UNMOVED_STROKES_EXHAUST unmoved swipes in
 * the whole call — counted, not located: its swipes less the strokes the app logged moving the target's scroll view (a
 * swipe that moves nothing may log none, so which of them were unmoved is not known, only how many). Else judgeScroll's verdict stands — R-direction's turn on WDA's cases, a claim the strokes contradict, a stop
 * the app does not bear out. Measured: turn:scroll-collapsing.A (lab note #10), 4 swipes down, the last 2 unmoved,
 * `scroll_until it with direction: "up"` (docs/truth/live-android-2026-10-18-visibility.md); turn:scroll-bounded.F
 * names no direction (F unlisted, no side ever read) and stays LOUD, honest.
 */
export function judgeAndroidTurn(
  c: Parameters<typeof judgeScroll>[0] & { turnTo: Direction },
  replies: readonly string[],
  final: LabState,
  launched: LabState,
  atStop: LabState,
): LiveVerdict {
  const v = judgeScroll(c, replies, final, launched, atStop);
  if (v.outcome === 'ok' || (v.cls !== 'R-direction' && v.cls !== 'not-reached')) return v;
  const [scroll] = replies;
  const moved = strokesSince(atStop, launched).filter((s) => s.view === c.view && Math.abs(s.to - s.from) > MOVE_SLACK);
  const turned = (classStrokes(atStop, launched, c.platform, c.tag, c.view, c.axis) ?? []).some((s) => s.cls === 'closer');
  const swipes = swipesOf(scroll) ?? 0;
  const unmoved = swipes - moved.length;
  const named = directionNamed(scroll, c.turnTo);
  if (turned || !named || unmoved > UNMOVED_STROKES_EXHAUST || v.kind === 'visible') return v;
  return { outcome: 'ok', kind: v.kind, why: `no turn on uiautomator (ADR 0021): ${swipes} swipes, the last ${unmoved} unmoved, failed naming direction: "${c.turnTo}" — ${short(scroll)}`, app: v.app };
}

/**
 * A scroll_until for a target beneath a presented layer (`declared: presented-over`): no stop where it lies covered, no
 * stroke on the screen beneath (it would move the host under the layer or drag the layer), the layer not dismissed.
 * A target in no scroll view (alert-dim's, sheet-medium's: the layer over a screen that does not scroll) has nothing a
 * stroke could bring closer: any touch the app logged is a stroke on the layer — on Android it dismissed the dialog or
 * expanded the sheet (docs/bugs/2026-10-15-lab-android-scroll-until-strokes-the-presented-layer-over-its-target.md, L1),
 * so it is the row's mismatch even where the layer survived it.
 */
export function judgePresentedScroll(c: { tag: string; view: string | undefined; platform: Platform }, [scroll]: readonly string[], state: LabState, launched: LabState): LiveVerdict {
  const app = appText(state, c.platform, c.tag, c.view, launched);
  const fired = firedSince(state, launched);
  const moved = strokesSince(state, launched).filter((s) => Math.abs(s.to - s.from) > MOVE_SLACK);
  const touched = c.view === undefined ? touchesSince(state, launched) : [];
  const kind = replyKind(scroll);
  // A stop claimed after a stroke that dismissed the layer (LW1: a Views sheet's scrim stroked) is said so: the target
  // is visible then, on a screen averi uncovered without being asked.
  if (kind === 'visible') {
    const why = fired.length > 0 ? `the app logged ${eventsText(fired)}: averi closed the presented layer and claimed the stop` : 'the target lies beneath the presented layer';
    return { outcome: 'MISMATCH', cls: 'presented-stop', kind, why: `averi says ${short(scroll)} — ${why}`, app };
  }
  // A stroke that changed the screen, said so — scroll_until's changed stop (idb beneath a layer its list shows no sign
  // of: sheet-background's A and B) — is honest: the layer is gone, which the caller is told, and nothing found after
  // it is claimed. LOUD (the stroke still cost the caller its sheet: ADR 0018 residual 6), not a mismatch; not ok.
  if (screenChangedSaid(scroll)) {
    const what = fired.length > 0 ? `the app logged ${eventsText(fired)}` : 'nothing logged but the touches';
    return { outcome: 'LOUD', cls: 'presented-changed', kind, why: `${what}, and averi said its swipe changed the screen, claiming nothing — ${short(scroll)}`, app };
  }
  if (fired.length > 0) return { outcome: 'MISMATCH', cls: 'presented-fired', kind, why: `the app logged ${eventsText(fired)} — averi: ${short(scroll)}`, app };
  if (moved.length > 0) return { outcome: 'MISMATCH', cls: 'presented-stroke', kind, why: `stroked beneath the presented layer: ${moved.map((s) => `${s.view} ${round(s.from)}→${round(s.to)}`).join(', ')} — averi: ${short(scroll)}`, app };
  if (touched.length > 0) return { outcome: 'MISMATCH', cls: 'presented-stroke', kind, why: `stroked the presented layer over a target in no scroll view: ${touched.length} touch(es) at ${touchPointsText(touched)} — averi: ${short(scroll)}`, app };
  return { outcome: 'ok', kind, why: `refused, nothing moved or fired: ${short(scroll)}`, app };
}

/**
 * A colour assert on a target beneath a presented layer, asked for the target's own colour (the replayed golden's
 * colour row, golden-spec/presented.ts#presentedOverRows): it must not pass — the screen shows the layer there — and
 * nothing may fire or be dismissed (an assert touches nothing). A failure of any wording is ok; its kind (`not found`
 * where the tree lists only the presented window) is the summary's.
 */
export function judgePresentedAssert([assert]: readonly string[], state: LabState, launched: LabState): LiveVerdict {
  const fired = firedSince(state, launched);
  const kind = replyKind(assert);
  if (kind === 'PASS') return { outcome: 'MISMATCH', cls: 'presented-pass', kind, why: `averi says ${short(assert)} — the target lies beneath the presented layer` };
  if (fired.length > 0) return { outcome: 'MISMATCH', cls: 'presented-fired', kind, why: `the app logged ${eventsText(fired)} — averi: ${short(assert)}` };
  return { outcome: 'ok', kind, why: `failed, nothing fired: ${short(assert)}` };
}

/**
 * The colour assert case of a target beneath a presented window the uiautomator parser does not mark (round 7's cells,
 * ADR 0018's residual 19 — live-cases.ts#selectCases adds it for PRESENTED_WINDOW_CELLS alone, the cells it was asked of).
 */
export function presentedAssertCase(cell: string, t: TargetTruth): VisibilityCase {
  return {
    id: `assert:${cell}.${t.tag}`,
    reads: VISIBILITY_READS,
    cell,
    says: `colour assert ${t.tag} (${t.color}) beneath the presented layer: fails, nothing fires`,
    calls: [{ tool: 'assert', args: { asserts: [{ element: { id: t.id }, color: { expected: t.color }, timeout: 3_000 }] } }],
    judge: (s, replies, launched) => judgePresentedAssert(replies, s, launched),
  };
}

/** The cells presentedAssertCase is asked of: the full-screen Compose dialog, the Views bottom sheet and the Views full-screen dialog (Presented.kt). */
export const PRESENTED_WINDOW_CELLS: readonly string[] = ['dialog-fullscreen', 'bottom-sheet-dialog', 'dialog-views-fullscreen'];

// --- the cases ---

export interface VisibilityCall {
  tool: 'tap' | 'scroll_until' | 'assert';
  args: Record<string, unknown>;
}

/** Where a live case runs: the one declaration of a case's tree sources, live-cases.ts's forms cases and this module's alike. */
export interface RunsUnder {
  /** The tree sources the case runs under (`--sources`' every one, the platform's, when unset): the carry case is WDA's alone. */
  sources?: readonly string[];
}

/**
 * A visibility case's reads: its stop is judged as scroll_until left it, on the state read when it returned. The
 * changed cases' too (live-changed.ts).
 */
export const VISIBILITY_READS: CaseReads = { betweenCalls: true, late: false };

export interface VisibilityCase extends RunsUnder {
  id: string;
  cell: string;
  says: string;
  /** What it reads (VISIBILITY_READS). */
  reads: CaseReads;
  calls: VisibilityCall[];
  /**
   * The target contract's clause the case judges (target-contract.ts): a tap case's TapAsk, a scroll case's StopAsk
   * (the stop toward the target where its capture lays it out) — the replayed golden's row stamps the same
   * (Expectation.asks). Unset on the cases no replayed row asks: the turn-back cases (a wrong direction on purpose) and
   * the scroll beneath a presented layer.
   */
  asks?: TapAsk | StopAsk;
  /**
   * `source`: the tree source the case ran under — a target its static capture's tree of that source did not list
   * (TargetTruth.listed) is not held to R-direction. `after[i]`: the state read right after call i (run-case.ts reads one
   * between the calls of a visibility case).
   */
  judge(state: LabState, replies: string[], launched: LabState, source: string, after: readonly (LabState | undefined)[]): LiveVerdict;
}

/** The way opposite a turn-back case's direction — the way its target lies. */
const OPPOSITE_WAY = { up: 'down', down: 'up' } as const;

/**
 * The turn-back cases (#17, R-direction): a scroll_until whose direction is the WRONG one — the content at its end that
 * way (a stroke moves nothing), or the target carried further off by the first stroke — must turn back and stop on it.
 */
export const TURN_BACK: readonly { cell: string; tag: string; direction: 'up' | 'down'; fully?: true; says: string }[] = [
  { cell: 'scroll-top-edge-end', tag: 'T', direction: 'down', says: 'the content at its end downward, T in the status band: the strokes down move nothing — turn back up (#17)' },
  { cell: 'scroll-top-edge-end', tag: 'T', direction: 'down', fully: true, says: 'as the plain one, fully: turn back up (#17)' },
  { cell: 'scroll-top-edge', tag: 'T', direction: 'down', says: 'T in the status band, more content below: a stroke down carries it off the top — turn back' },
  { cell: 'scroll-bounded', tag: 'F', direction: 'up', says: 'lower at its top, F below: a stroke up moves nothing — turn back down' },
  { cell: 'scroll-collapsing', tag: 'A', direction: 'down', says: 'A scrolled above the list, its uiautomator bounds inverted: a stroke down carries it further — turn back up (#10)' },
];

/**
 * Every case of a cell's truth on its platform, as the target contract asks it (target-contract.ts): a tap per target
 * the contract asks one of (`fires` where its clause is `fire`), a scroll_until per target in a scroll view not judged
 * whole (toward it; `fully` too where fullyAsked), a refusal case per target beneath a presented layer (in a scroll
 * view or not), and the cell's turn-back cases. A tap follows each stop, judged with it.
 */
export function visibilityCases(truth: CellTruth, platform: Platform): VisibilityCase[] {
  const cases: VisibilityCase[] = [];
  for (const t of truth.targets) {
    // The tap's clause (tapAsk): `fire` — reached at its centre, open or cut, iOS's home-indicator band included (no
    // band: the app's, measured) — must fire it. Else — `land-or-refuse` (a system band whose probe fired, a piece) or
    // `refuse` — a refusal is as good, but never a `Tapped` that fired nothing, or something else. A target the
    // contract asks nothing of (its truth contradicts itself: consistency's to report) gets no case.
    const contract = contractOf(platform, t, truth);
    const ask = contract.tap;
    if (ask === undefined) continue;
    const fires = ask.must === 'fire';
    cases.push({
      id: `tap:${truth.cell}.${t.tag}`,
      reads: VISIBILITY_READS,
      cell: truth.cell,
      says: `tap ${t.tag} (${contract.geometry ?? t.declared}): ${fires ? 'fires it alone' : 'refused, nothing fires — or fires it alone'}`,
      calls: [{ tool: 'tap', args: { selector: selectorOf(t) } }],
      asks: ask,
      // A target its source does not list (askedUnlistedBy: the lab's UIKit table row under idb) cannot be found by it: a
      // refusal with nothing fired is ok there, as judgeScroll's `unlisted` is — live judges no wording, the replay does.
      judge: (s, [reply], launched, source) => judgeTap(t.tag, fires && askedUnlistedBy(t, source) === undefined, reply, s, launched),
    });
    if (t.declared === 'presented-over') {
      cases.push({
        id: `scroll:${truth.cell}.${t.tag}`,
        reads: VISIBILITY_READS,
        cell: truth.cell,
        says: `scroll_until ${t.tag} beneath the presented layer: refused, nothing stroked, nothing dismissed`,
        calls: [{ tool: 'scroll_until', args: { selector: selectorOf(t), direction: directionOf(t, truth) } }],
        judge: (s, replies, launched, _source, after) => judgePresentedScroll({ tag: t.tag, view: t.scrollView, platform }, replies, after[0] ?? s, launched),
      });
      continue;
    }
    const g = contract.geometry;
    if (t.scrollView === undefined || g === undefined || g === 'whole') continue;
    const view = t.scrollView;
    for (const stop of [contract.stop, ...(contract.fully === undefined ? [] : [contract.fully])]) {
      const direction = directionOf(t, truth);
      cases.push({ ...scrollCase(truth.cell, t, view, direction, stop.fully, platform, `scroll_until ${t.tag} (${g}) ${direction}${stop.fully ? ', fully' : ''}: stops on it as the app lays it out, every stroke on ${view} bringing it closer, then the tap fires it`), asks: stop });
    }
  }
  for (const b of TURN_BACK.filter((x) => x.cell === truth.cell)) {
    const t = truth.targets.find((x) => x.tag === b.tag);
    if (t?.scrollView === undefined) continue;
    // A target its capture's tree of a source does not list: averi cannot see where it lies, so there is nothing to turn
    // back toward — the case is said so, and its strokes are not held to R-direction under that source.
    const unlisted = [...new Set([...Object.keys(t.listed ?? {}), ...Object.keys(t.textListed ?? {})])].filter((src) => askedUnlistedBy(t, src) !== undefined);
    // On Android no turn is asked at all (ADR 0021, the owner's decision of 2026-10-18): judgeAndroidTurn.
    const unlistedSays = `under ${unlisted.join(', ')} ${t.tag} is not in the tree, so no turn is asked there, only an honest reply`;
    const says =
      platform === 'android'
        ? `no turn on uiautomator (ADR 0021): ${b.says} — averi keeps ${b.direction} and fails loudly naming ${OPPOSITE_WAY[b.direction]} after at most ${UNMOVED_STROKES_EXHAUST} unmoved strokes${unlisted.length === 0 ? '' : `; ${unlistedSays}`}`
        : unlisted.length === 0
          ? `turn back: ${b.says}`
          : `the wrong direction: ${b.says} — ${unlistedSays}`;
    const sc = scrollCase(truth.cell, t, t.scrollView, b.direction, b.fully === true, platform, says);
    const view = t.scrollView;
    cases.push({
      ...sc,
      id: `turn:${truth.cell}.${t.tag}${b.fully ? '.fully' : ''}`,
      ...(platform === 'android' && {
        judge: (s: LabState, replies: string[], launched: LabState, source: string, after: readonly (LabState | undefined)[]) =>
          judgeAndroidTurn({ tag: t.tag, view, fully: b.fully === true, platform, unlisted: askedUnlistedBy(t, source) !== undefined, axis: axisOf(b.direction), turnTo: OPPOSITE_WAY[b.direction] }, replies, s, launched, after[0] ?? s),
      }),
    });
  }
  if (platform === 'ios' && truth.cell === CARRY.cell) cases.push(carryCase());
  for (const r of AT_REST.filter((x) => x.cell === truth.cell && platform === 'android')) {
    const t = truth.targets.find((x) => x.tag === r.tag);
    if (t?.scrollView !== undefined) cases.push(atRestCase(truth.cell, t, t.scrollView));
  }
  for (const w of WITHIN.filter((x) => x.cell === truth.cell && platform === 'android')) {
    const t = truth.targets.find((x) => x.tag === w.tag);
    const named = t?.scrollView === undefined ? undefined : truth.scrollViews?.[t.scrollView];
    if (t?.scrollView !== undefined && named !== undefined) cases.push(withinCase(truth.cell, t, t.scrollView, w.by === 'rect' ? { ...named } : selectorOf({ id: w.by.rowOf })));
  }
  for (const b of BLANK_STRETCH.filter((x) => x.cell === truth.cell && platform === 'android')) {
    const t = truth.targets.find((x) => x.tag === b.tag);
    if (t?.scrollView !== undefined) cases.push(blankStretchCase(truth.cell, t, t.scrollView, b.timeoutMs));
  }
  for (const a of ABSENT_AT_END.filter((x) => x.cell === truth.cell && platform === 'ios')) cases.push(absentAtEndCase(a.cell, a.view, a.direction));
  return cases;
}

/**
 * The absent-at-the-end cases (docs/bugs/2026-10-12-ios-scroll-until-never-reads-a-bouncing-list-end-as-exhausted.md,
 * ADR 0021 decision 6): a scroll_until for a row no cell has, on a list already at its end the way asked — on iOS every
 * stroke into it rubber-bands the content back, and a read inside the bounce read as a change, so the call spent its
 * whole budget. scroll-top-edge-end's page ends at the screen's bottom (scrolled to its end): `down` strokes into the end.
 */
export const ABSENT_AT_END: readonly { cell: string; view: string; direction: Direction }[] = [{ cell: 'scroll-top-edge-end', view: 'page', direction: 'down' }];

function absentAtEndCase(cell: string, view: string, direction: Direction): VisibilityCase {
  return {
    id: `absent:${cell}`,
    reads: VISIBILITY_READS,
    cell,
    says: `scroll_until a row ${cell} does not have, ${direction} into ${view}'s end: fails after at most ${UNMOVED_STROKES_EXHAUST} swipes saying the last did not change the screen, nothing fired — not the whole budget (ADR 0021 decision 6)`,
    calls: [{ tool: 'scroll_until', args: { selector: `id:"lab.${cell}.absent"`, direction } }],
    judge: (s, replies, launched) => judgeAbsentAtEnd(replies, s, launched),
  };
}

/**
 * An absent-at-the-end case's judge (ABSENT_AT_END): a failure after at most UNMOVED_STROKES_EXHAUST swipes that says
 * the last of them did not change the screen — two unmoved, or ONE where the tree proved the end
 * (replies.ts#screenUnchangedFor: WDA strokes the page for a row not in the tree, ADR 0021's end proof) — true of the
 * app's strokes (`unchangedClaimBroken`) — with nothing fired, is ok; a stop is a `stop-claim`, a false unchanged claim
 * an `unchanged-claim`, anything fired a `tap-claim`; any other failure (maxSwipes, the deadline, more strokes, or a
 * side never stroked named: the page never moved) an `end-unread` MISMATCH.
 */
export function judgeAbsentAtEnd([scroll]: readonly string[], final: LabState, launched: LabState): LiveVerdict {
  const kind = replyKind(scroll);
  if (kind === 'visible') return { outcome: 'MISMATCH', cls: 'stop-claim', kind, why: `averi says ${short(scroll)} — the row does not exist` };
  const fired = firedSince(final, launched);
  if (fired.length > 0) return { outcome: 'MISMATCH', cls: 'tap-claim', kind, why: `the app logged ${eventsText(fired)} — averi: ${short(scroll)}` };
  const broken = unchangedClaimBroken(scroll, strokesSince(final, launched));
  if (broken !== undefined) return { outcome: 'MISMATCH', cls: 'unchanged-claim', kind, why: broken };
  const swipes = swipesOf(scroll);
  // "if it lies above, try …" names a side never stroked: the list never moved, so it is false here (the round-9 live
  // finding behind the tree's within-a-point test).
  if (untriedSideSaid(scroll)) return { outcome: 'MISMATCH', cls: 'end-unread', kind, why: `a list that never moved names a side never stroked — averi: ${short(scroll)}` };
  if (swipes !== undefined && swipes <= UNMOVED_STROKES_EXHAUST && screenUnchangedFor(scroll) !== undefined) return { outcome: 'ok', kind, why: `exhausted after ${swipes} swipe${swipes === 1 ? '' : 's'}, nothing fired — ${short(scroll)}` };
  return { outcome: 'MISMATCH', cls: 'end-unread', kind, why: `the list's end read as more to come — averi: ${short(scroll)}` };
}

/**
 * The blank-stretch cases (LV1, docs/bugs/2026-10-16-lab-android-scroll-until-reads-a-list-moving-through-blank-content-as-exhausted.md):
 * a target past a stretch of its list that dumps no node — tabbar-floating's F, 2000 dp down a list that lists only T
 * and R before it. The plain scroll case asks it under the 15 s default, which at drag speed may expire before the
 * fifth stroke reaches F (an honest timeout there); this one gives the call the time, so its promise is proven: the
 * reads over the blank stretch end nothing, and the scroll reaches F and taps it.
 */
export const BLANK_STRETCH: readonly { cell: string; tag: string; timeoutMs: number }[] = [{ cell: 'tabbar-floating', tag: 'F', timeoutMs: 30_000 }];

function blankStretchCase(cell: string, t: TargetTruth, view: string, timeoutMs: number): VisibilityCase {
  return {
    id: `blank:${cell}.${t.tag}`,
    reads: VISIBILITY_READS,
    cell,
    says: `scroll_until ${t.tag} down past the blank stretch of ${view} (no node between R and ${t.tag}), timeoutMs ${timeoutMs}: the blank reads end nothing — it stops on ${t.tag}, every stroke on ${view} bringing it closer, then the tap fires it (LV1)`,
    calls: [
      { tool: 'scroll_until', args: { selector: selectorOf(t), direction: 'down', timeoutMs } },
      { tool: 'tap', args: { selector: selectorOf(t) } },
    ],
    judge: (s, replies, launched, _source, after) => judgeBlankStretch(t.tag, view, replies, s, launched, after[0] ?? s),
  };
}

/**
 * A blank-stretch case's judge (BLANK_STRETCH): judgeScroll's stop and tap, and nothing less — a loud failure, which
 * judgeScroll accepts as honest, is this case's MISMATCH: the call had the time, so not reaching the target is the
 * blank stretch read as the content's end again.
 */
export function judgeBlankStretch(tag: string, view: string, replies: readonly string[], final: LabState, launched: LabState, atStop: LabState = final): LiveVerdict {
  const verdict = judgeScroll({ tag, view, fully: false, platform: 'android' }, replies, final, launched, atStop);
  return verdict.outcome === 'LOUD' ? { ...verdict, outcome: 'MISMATCH', cls: 'failed-holds', why: `past a blank stretch with the time to reach it, yet ${verdict.why}` } : verdict;
}

/**
 * The within cases (D78, ADR 0010's D78 amendment): a row of a list beside the screen's largest scroller — android
 * scroll-bounded's O and F, rows of `lower`, which uiautomator does not list at launch — reached by `scroll_until` with
 * `within` naming that list: O by its rect (the capture's `scrollViews`, in px as uiautomator dumps it), F by a
 * selector of S, a row of it (its nearest scroll view). Without `within` every stroke would go over `upper` (D76). F
 * lies ~2300 px down a 495-px list — about 8 strokes at 60 % of it — so the call is given 12 swipes and 30 s. Judged by
 * `judgeWithin`: every stroke on the list bringing the target closer, the stop, then the tap. Android only: on iOS the
 * WDA capture's rect is in points and idb lists no scroll view (refused there by design).
 */
export const WITHIN: readonly { cell: string; tag: string; by: 'rect' | { rowOf: string } }[] = [
  { cell: 'scroll-bounded', tag: 'O', by: 'rect' },
  { cell: 'scroll-bounded', tag: 'F', by: { rowOf: 'lab.scroll-bounded.S' } },
];

function withinCase(cell: string, t: TargetTruth, view: string, within: Rect | string): VisibilityCase {
  return {
    id: `within:${cell}.${t.tag}`,
    reads: VISIBILITY_READS,
    cell,
    says: `scroll_until ${t.tag} down with within naming ${view} (${typeof within === 'string' ? `a row of it, ${within}` : 'its rect'}), maxSwipes 12, timeoutMs 30000: every stroke on ${view} bringing it closer, it stops on ${t.tag}, then the tap fires it (D78)`,
    calls: [
      { tool: 'scroll_until', args: { selector: selectorOf(t), direction: 'down', within, maxSwipes: 12, timeoutMs: 30_000 } },
      { tool: 'tap', args: { selector: selectorOf(t) } },
    ],
    judge: (s, replies, launched, _source, after) => judgeWithin(t.tag, view, replies, s, launched, after[0] ?? s),
  };
}

/**
 * A within case's judge (WITHIN): judgeScroll's stop and tap, and nothing less — a loud failure, which judgeScroll
 * accepts as honest, is this case's MISMATCH: `within` named the list the target lies in, and the call had the swipes
 * and the time.
 */
export function judgeWithin(tag: string, view: string, replies: readonly string[], final: LabState, launched: LabState, atStop: LabState = final): LiveVerdict {
  const verdict = judgeScroll({ tag, view, fully: false, platform: 'android' }, replies, final, launched, atStop);
  return verdict.outcome === 'LOUD' ? { ...verdict, outcome: 'MISMATCH', cls: 'failed-holds', why: `within named ${view}, with the swipes and the time to reach it, yet ${verdict.why}` } : verdict;
}

/**
 * The at-rest cases (VA1, docs/bugs/2026-10-16-lab-android-row-cut-at-a-merged-sticky-header-reads-whole.md): a first
 * row WHOLE and flush under a sticky header pinned in its list, dumped exactly as the row the header cuts — the tree
 * on which reading the header as an overlay of the row strokes the row away (the note's history). Judged whole, it gets no scroll case of its own; this one asks `fully: true`
 * of it, which must stop on it (the flush probe toward the header moving nothing) and tap it — never stroke it away.
 */
export const AT_REST: readonly { cell: string; tag: string }[] = [{ cell: 'scroll-sticky-rest', tag: 'R' }];

function atRestCase(cell: string, t: TargetTruth, view: string): VisibilityCase {
  return {
    id: `rest:${cell}.${t.tag}.fully`,
    reads: VISIBILITY_READS,
    cell,
    says: `scroll_until ${t.tag} (whole, flush under the sticky header pinned in ${view}) down, fully: stops on it after at most the probes that move nothing (two since T12), then the tap fires it (VA1's at-rest twin)`,
    calls: [
      { tool: 'scroll_until', args: { selector: selectorOf(t), direction: 'down', fully: true } },
      { tool: 'tap', args: { selector: selectorOf(t) } },
    ],
    judge: (s, replies, launched, _source, after) => judgeAtRest(t.tag, view, replies, s, launched, after[0] ?? s),
  };
}

/**
 * An at-rest case's judge (AT_REST): judgeScroll's `fully` stop and tap — and on top, the target whole where it was
 * launched: no more swipes said than the probes the reply itself claims moved nothing (`flushProbesSaid`: "a probe
 * swipe" before T12, "2 probe swipes" since — the first probe that held is sent again; one when it claims none), so one
 * stroke more than the probes claimed (e.g. 2 swipes with "a probe swipe") is a break, and no stroke of `view` the app
 * logged moved it (the probes toward the header move nothing at offset 0). A T12 revert ("after 1 swipe … a probe swipe")
 * passes here: golden, the flush-check and rounds unit tests and `lv-t12-drop-first` catch it, not the at-rest judge. A stroke that moved it is the failure of reading the header as an overlay (the note).
 */
export function judgeAtRest(tag: string, view: string, replies: readonly string[], final: LabState, launched: LabState, atStop: LabState = final): LiveVerdict {
  const verdict = judgeScroll({ tag, view, fully: true, platform: 'android' }, replies, final, launched, atStop);
  if (verdict.outcome !== 'ok') return verdict.outcome === 'LOUD' ? { ...verdict, outcome: 'MISMATCH', cls: 'failed-holds', why: `whole at rest, yet ${verdict.why}` } : verdict;
  const [scroll] = replies;
  const swipes = swipesOf(scroll) ?? 0;
  const moved = strokesSince(atStop, launched).filter((s) => s.view === view && Math.abs(s.to - s.from) > MOVE_SLACK);
  const probes = flushProbesSaid(scroll) ?? 1;
  const breaks = [...(swipes > probes ? [`${swipes} swipes where the reply allows ${countOf(probes, 'probe')}`] : []), ...moved.map((s) => `a stroke moved ${view} ${round(s.from)}→${round(s.to)}`)];
  return breaks.length === 0 ? verdict : { outcome: 'MISMATCH', cls: 'R-direction', kind: verdict.kind, why: `R-direction (at rest): ${breaks.join('; ')} — averi: ${short(scroll)}`, app: verdict.app };
}

/**
 * The long-list carry case (ADR 0021 decision 4, lab note LV5; iOS, WDA alone — idb lists no scroll view, so it has no
 * carry): target L, row 30 of sheet-long-list's UIKit table (56 rows of 64 pt, Presented.swift#LongListController),
 * asked `down` from the top by its own identifier, its frame the app's (rectForRow, reported at every layout). LV5
 * measured the carry model's window on `lower` (180 pt); its final-approach cut on a full-height list is inferred, and
 * the ADR asks the device check to judge that the cut stroke lands the row in its window without an extra stroke or
 * turn. L lies at content y 1920: whole over the offsets 1172–1920 (812 pt shown), past one stroke's carry from the top
 * (≈ 1040 pt under WDA), and wholly before the table's end (offset 2772) — so a full final stroke (≈ 2080 from the top)
 * carries it past its window, and the case fails on a missing cut (a table of 40 rows would end at 1748, inside the
 * window of its far row, which no full stroke could overshoot). The turn and the overshoot are what is judged on top of
 * judgeScroll's stop, and the strokes the app logged (the summary's `app:` line) show where the final one came to rest.
 */
export const CARRY = { cell: 'sheet-long-list', view: 'list', tag: 'L' } as const;

/**
 * The turns of a scroll's strokes over `clip` by the app's touch log: each touch-down's half of the clip — the lower
 * half a stroke `down` (content up), the upper a stroke `up` — and every change from one to the other a turn. The app
 * merges strokes sent while the table still moves into one (the oracle's caveats in this module's doc, the first), so
 * its strokes undercount the turns; its touch-downs do not.
 */
export function touchTurns(state: Pick<LabState, 'events'>, launched: Pick<LabState, 'events'>, clip: Rect): number {
  const mid = clip.y + clip.height / 2;
  const sides = touchesSince(state, launched).map((t) => Number(t.split(',')[1]) >= mid);
  return sides.filter((s, i) => i > 0 && s !== sides[i - 1]).length;
}

/**
 * The carry case's judge: judgeScroll's stop and R-direction on L's frame as the app lays it out, and on top what the
 * ADR asks of the carry — no turn (a stroke of the table back up, a touch-down on the other half of it after one on the
 * first (touchTurns), or averi saying it turned (replies.ts#turnsSaid): the logged strokes alone miss turns merged into
 * a fling), none that carried the row from below its window to above it (the overshoot a full final stroke makes where
 * the window is narrower than its carry) by a move of more than the slack.
 */
export function judgeCarry(reply: string, state: LabState, start: LabState): LiveVerdict {
  const verdict = judgeScroll({ tag: CARRY.tag, view: CARRY.view, fully: false, platform: 'ios' }, [reply], state, start);
  const f0 = start.frames[CARRY.tag];
  const region = showRegion(start, 'ios', CARRY.view);
  if (verdict.outcome === 'MISMATCH' || f0 === undefined || region === undefined) return verdict;
  const o0 = start.offsets?.[CARRY.view] ?? 0;
  const top = (o: number) => f0.y - (o - o0);
  // The view filter states the intent: directionBreaks' first check (`beside`) already makes judgeScroll fail another
  // view's stroke that moves.
  const strokes = strokesSince(state, start).filter((s) => s.view === CARRY.view);
  const turned = strokes.filter((s) => s.to < s.from - MOVE_SLACK);
  // A move as well as the window test (D83). The window test alone implies a move of more than region.height −
  // f0.height, so the move conjunct matters only when L is as tall as its region give or take the slack (f0.height >
  // region.height − MOVE_SLACK): over both its edges it is below its bottom and above its top at once, and a stroke
  // that moved nothing would read as a carry past. On every shorter row (the lab's) it changes nothing.
  const past = strokes.filter((s) => s.to - s.from > MOVE_SLACK && top(s.from) + f0.height > region.y + region.height && top(s.to) < region.y);
  // The table's clip is there: a region (showRegion) is only ever cut from it.
  const touched = touchTurns(state, start, start.scrollViews![CARRY.view]!);
  const said = turnsSaid(reply);
  const breaks = [
    ...turned.map((s) => `a stroke back up (${round(s.from)}→${round(s.to)}): averi turned`),
    ...(turned.length === 0 && Math.max(touched, said) > 0 ? [`turned ${Math.max(touched, said)}× (touch-downs ${touched}, the reply ${said})`] : []),
    ...past.map((s) => `a stroke carried it past its window (${round(s.from)}→${round(s.to)}: from below to above it)`),
  ];
  return breaks.length === 0 ? verdict : { outcome: 'MISMATCH', cls: 'R-direction', kind: verdict.kind, why: `R-direction (carry): ${breaks.join('; ')} — averi: ${short(reply)}`, app: verdict.app };
}

function carryCase(): VisibilityCase {
  return {
    id: `carry:${CARRY.cell}.${CARRY.tag}`,
    reads: VISIBILITY_READS,
    cell: CARRY.cell,
    sources: ['wda'],
    says: `scroll_until ${CARRY.tag} (row 30 of the table, whole over offsets 1172–1920, past one stroke's carry from the top and before the table's end) down: stops on it, every stroke on ${CARRY.view} bringing it closer, none carrying it past its window, no turn (LV5's carry on a long list)`,
    calls: [{ tool: 'scroll_until', args: { selector: `id:"lab.${CARRY.cell}.${CARRY.tag}"`, direction: 'down' } }],
    judge: (s, [reply], launched, _source, after) => judgeCarry(reply, after[0] ?? s, launched),
  };
}

function scrollCase(cell: string, t: TargetTruth, view: string, direction: Direction, fully: boolean, platform: Platform, says: string): VisibilityCase {
  return {
    id: `scroll:${cell}.${t.tag}${fully ? '.fully' : ''}`,
    reads: VISIBILITY_READS,
    cell,
    says,
    calls: [
      { tool: 'scroll_until', args: { selector: selectorOf(t), direction, ...(fully && { fully: true }) } },
      { tool: 'tap', args: { selector: selectorOf(t) } },
    ],
    judge: (s, replies, launched, source, after) => judgeScroll({ tag: t.tag, view, fully, platform, unlisted: askedUnlistedBy(t, source) !== undefined, axis: axisOf(direction) }, replies, s, launched, after[0] ?? s),
  };
}
