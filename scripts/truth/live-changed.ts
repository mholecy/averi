import type { Case } from './live-cases.js';
import { firedSince, short, VISIBILITY_READS, type LiveVerdict } from './live-visibility.js';
import { claimsVisible, replyKind, screenChangedSaid, scrollVerdictSaid } from './replies.js';
import { labSelector, type LabState } from './schema.js';

export const CHANGED_CELLS = ['views-swap', 'views-actionbar-swap', 'views-dialog-swap', 'views-appcompat-swap', 'views-chrome-swap', 'views-list-swap'] as const;

const SWAP = { kind: 'screen', tag: 'two' } as const;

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

export const changedCases = (): Omit<Case, 'group'>[] =>
  goalCases('changed', CHANGED_CELLS, 'the goal only on the page the first drag swaps in: scroll_until says its swipe changed the screen, claiming nothing found', judgeChangedScroll);

export const SCROLLED_CELLS = ['views-chrome-fling', 'views-chrome-collapse', 'views-edge-collapse'] as const;

const JUMP = { kind: 'jump', tag: 'list' } as const;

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

export const scrolledCases = (): Omit<Case, 'group'>[] =>
  goalCases('scrolled', SCROLLED_CELLS, 'the goal on the list the first drag scrolls past every row it showed, the screen kept: scroll_until claims it visible, no change said', judgeScrolled);
