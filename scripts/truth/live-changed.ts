import type { Case } from './live-cases.js';
import { firedSince, short, VISIBILITY_READS, type LiveVerdict } from './live-visibility.js';
import { claimsVisible, replyKind, screenChangedSaid, scrollVerdictSaid } from './replies.js';
import { labSelector, type LabState } from './schema.js';

/**
 * The live golden's changed cases (backlog A136; ADR 0018 residual 22): a `scroll_until` for a goal that no stroke can
 * bring into view, on a screen-change cell (fixtures/apps/cells/views.json, Views.kt#swapScreen) — the first drag that
 * moves its list replaces page one with page two, where the goal shows. averi's own stroke changed the screen, so the
 * answer is the changed stop (screen-identity.ts#screenChangedUnder, replies.ts#screenChangedSaid), never a stop claimed on
 * the new screen. Each cell holds one way a screen is told another on Android: edge to edge, the decor's `content` a
 * screen frame; in a dialog, its window dumped alone; under the framework ActionBar, the decor's ids all `android:id/`
 * and so no screen's own (ADR 0018, the amendment "a framework id names no screen"). Two hold ids the app's own package
 * keeps on both pages (backlog A139): under AppCompat's chrome, its sub-decor's (ViewsAppCompat.kt), no screen's own
 * either (the amendment "AppCompat's decor id names no screen"); under an app's kept chrome, its toolbar, container and
 * bottom navigation (ViewsChromeSwap.kt), which tie the two pages by the whole screen's ids, so the page inside the
 * container is compared alone (backlog A141; the amendment "a page swapped inside a kept container"). One more swaps
 * page one, edge to edge, for another list under the touch-down whose rect differs from page one's on the top and both
 * sides (backlog A145): what a rule excusing a scroll view under the touch-down in both reads would read as a scroll.
 * The app's `screen` `two` event is the premise: without it the case proved nothing. In the visibility
 * group (live-cases.ts#selectCases), Android only, as the cells are; pure, pinned without a device
 * (tests/truth/live-changed.test.ts).
 */

/**
 * The screen-change cells, in the catalog's order: edge to edge, under the framework ActionBar, in a dialog, under
 * AppCompat's chrome, inside an app's kept chrome, and edge to edge swapped for another list.
 */
export const CHANGED_CELLS = ['views-swap', 'views-actionbar-swap', 'views-dialog-swap', 'views-appcompat-swap', 'views-chrome-swap', 'views-list-swap'] as const;

/** What the swap logs (Views.kt#swapScreen). */
const SWAP = { kind: 'screen', tag: 'two' } as const;

/**
 * One scroll_until's reply against the app's log since the launch: no swap logged is LOUD `no-swap` (the drag never
 * replaced the screen, so nothing was asked); the swap logged and the changed stop said is ok; the swap logged and the
 * goal claimed visible is MISMATCH `changed-claim` (found on the screen averi's own stroke put there, and said found);
 * the swap logged and another stop of scroll_until's own (replies.ts#scrollVerdictSaid: the goal never appeared, the
 * swipe budget spent, the content exhausted) is MISMATCH `changed-unsaid` (absent or out of reach, said of the screen
 * its own stroke put there, the change unsaid); the swap logged and a reply that is no averi verdict (the client threw,
 * a timeout among them; the device failed its tree read; the arguments refused) is LOUD `not-reached` — nothing
 * claimed either way. A claim and a stop each fail the gate, as a MISMATCH no KNOWN entry holds; a LOUD `no-swap` or
 * `not-reached` is reported and fails no run (live-known.ts's convention).
 */
export function judgeChangedScroll([scroll]: readonly string[], state: LabState, launched: LabState): LiveVerdict {
  const kind = replyKind(scroll);
  if (!firedSince(state, launched).some((e) => e.kind === SWAP.kind && e.tag === SWAP.tag)) {
    return { outcome: 'LOUD', cls: 'no-swap', kind, why: `the app logged no swap: the drag never replaced the screen, so the case proved nothing — averi: ${short(scroll)}` };
  }
  if (screenChangedSaid(scroll)) return { outcome: 'ok', kind, why: `the swap logged, and averi said its swipe changed the screen: ${short(scroll)}` };
  if (claimsVisible(scroll)) return { outcome: 'MISMATCH', cls: 'changed-claim', kind, why: `averi says ${short(scroll)} — on the page its own swipe put in place, the change unsaid` };
  if (scrollVerdictSaid(scroll)) return { outcome: 'MISMATCH', cls: 'changed-unsaid', kind, why: `averi says ${short(scroll)} — a stop on the page its own swipe put in place, the change unsaid` };
  return { outcome: 'LOUD', cls: 'not-reached', kind, why: `the swap logged, and averi gave no verdict: ${short(scroll)}` };
}

/**
 * One case a cell of `cells`: `<prefix>:<cell>`, Android only, scroll_until for its goal by id (lab.<cell>.goal), no
 * direction given, its reply judged by `judge`.
 */
const goalCases = (
  prefix: string,
  cells: readonly string[],
  says: string,
  judge: (replies: readonly string[], state: LabState, launched: LabState) => LiveVerdict,
): Omit<Case, 'group'>[] =>
  cells.map((cell) => ({
    id: `${prefix}:${cell}`,
    cell,
    platforms: ['android'] as const,
    reads: VISIBILITY_READS,
    says,
    calls: [{ tool: 'scroll_until' as const, args: { selector: labSelector(cell, 'goal') } }],
    judge: (state: LabState, replies: string[], _source: string, launched: LabState) => judge(replies, state, launched),
  }));

/** One case a cell: `changed:<cell>` (`goalCases`). */
export const changedCases = (): Omit<Case, 'group'>[] =>
  goalCases('changed', CHANGED_CELLS, 'the goal only on the page the first drag swaps in: scroll_until says its swipe changed the screen, claiming nothing found', judgeChangedScroll);

/**
 * The live golden's scrolled cases (backlog A141, A145; ADR 0018 residual 22), the changed cases' counters: a
 * `scroll_until` for a goal on a list (ViewsChromeSwap.kt#chromeScrollScreen) whose first drag carries every row the
 * list showed out of the tree — the goal whole after it, the screen not replaced. The cells, in the catalog's order:
 * inside views-chrome-swap's kept chrome, the list keeping its rect, and the list growing as a header above it
 * collapses — which the comparison inside the kept container (screen-identity.ts#screenChangedUnder; ADR 0018, the amendment
 * "a page swapped inside a kept container") reads as a scroll; and the collapsing list edge to edge, in no kept
 * container, which the whole screen's ids read as another screen (screen-identity.ts#ScreenChange, RECYCLED ROWS; a KNOWN
 * entry, live-known.ts).
 */
export const SCROLLED_CELLS = ['views-chrome-fling', 'views-chrome-collapse', 'views-edge-collapse'] as const;

/** What the jump logs (ViewsChromeSwap.kt#chromeScrollScreen). */
const JUMP = { kind: 'jump', tag: 'list' } as const;

/**
 * One scroll_until's reply against the app's log since the launch: no jump logged is LOUD `no-jump` (the drag never
 * carried the list past its rows, so nothing was asked); the jump logged and the changed stop said is MISMATCH
 * `scroll-called-changed` (a scroll read as another screen); the jump logged and the goal claimed visible is ok; the
 * jump logged and another stop of scroll_until's own (replies.ts#scrollVerdictSaid) is MISMATCH `scroll-stopped` (the
 * goal lay whole on the list); a reply that is no averi verdict is LOUD `not-reached`, as judgeChangedScroll's.
 */
export function judgeScrolled([scroll]: readonly string[], state: LabState, launched: LabState): LiveVerdict {
  const kind = replyKind(scroll);
  if (!firedSince(state, launched).some((e) => e.kind === JUMP.kind && e.tag === JUMP.tag)) {
    return { outcome: 'LOUD', cls: 'no-jump', kind, why: `the app logged no jump: the drag never carried the list past its rows, so the case proved nothing — averi: ${short(scroll)}` };
  }
  if (screenChangedSaid(scroll)) return { outcome: 'MISMATCH', cls: 'scroll-called-changed', kind, why: `averi says ${short(scroll)} — of a list its swipe scrolled, the screen kept` };
  if (claimsVisible(scroll)) return { outcome: 'ok', kind, why: `the jump logged, and averi found the goal the scroll brought: ${short(scroll)}` };
  if (scrollVerdictSaid(scroll)) return { outcome: 'MISMATCH', cls: 'scroll-stopped', kind, why: `averi says ${short(scroll)} — a stop where the scroll brought the goal whole` };
  return { outcome: 'LOUD', cls: 'not-reached', kind, why: `the jump logged, and averi gave no verdict: ${short(scroll)}` };
}

/** One case a cell: `scrolled:<cell>` (`goalCases`). */
export const scrolledCases = (): Omit<Case, 'group'>[] =>
  goalCases('scrolled', SCROLLED_CELLS, 'the goal on the list the first drag scrolls past every row it showed, the screen kept: scroll_until claims it visible, no change said', judgeScrolled);
