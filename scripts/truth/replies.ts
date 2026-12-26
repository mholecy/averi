import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { FOCUS_TEXT_NOT_READ } from '../../src/interact/fill-text.js';
import { boundText, HEDGE_WHATS, HEDGED_LEAD, type HedgeWhat, UNTRIED_END, UNTRIED_LEAD } from '../../src/interact/scroll-text.js';
import { ACTIVE_WINDOW_HINT, COVERED_FIRST, IDB_UNLISTS, KEYBOARD_UNLISTED, NO_ID_LISTED, READ_FAILED } from '../../src/ui-tree/miss.js';
import { UNLOCATED_KEYBOARD } from '../../src/ui-tree/keyboard-cover.js';
import type { Flush } from '../../src/interact/flush-check.js';
import { untriedSideText } from '../../src/interact/target-text.js';
import { EDGE_TOWARD } from '../../src/interact/swipe.js';
import { ownContentText } from '../../src/ui-tree/listed-beside.js';
import { nodeText } from '../../src/ui-tree/node-words.js';
import { EDGES, rectText } from '../../src/ui-tree/geometry.js';
import type { Rect } from '../../src/adapters/types.js';
import type { Direction } from '../../src/ui-tree/sides.js';
import { escapeRegExp } from '../../src/util/regex.js';

/** A judge reads averi's wording through this module, so that a rewording in src is fixed in one place. */

const THROWN = 'ERROR (thrown) ';

export const HARNESS_ERROR = /^THROW |\bis not a (?:function|constructor)\b|\bCannot read properties of\b|\bis not defined\b|\bdifferential: /;

export const harnessFaultSaid = (reply: string): boolean => reply.startsWith(THROWN) || reply.split('\n').some((line) => HARNESS_ERROR.test(line));

export async function callReply(client: Client, name: string, args: Record<string, unknown>, timeoutMs = 300_000): Promise<string> {
  try {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: timeoutMs });
    const text = (r.content as { type: string; text?: string }[]).map((c) => (c.type === 'text' ? c.text ?? '' : `[${c.type}]`)).join('\n');
    return `${r.isError === true ? 'ERROR ' : ''}${text}`;
  } catch (e) {
    return `${THROWN}${(e as Error).message}`;
  }
}

export const claimsTap = (reply: string) => reply.startsWith('Tapped');

export const allPassed = (reply: string) => reply.startsWith('All 1 asserts passed');

export const ASSERTS_FAILED = /^\d+\/\d+ asserts FAILED/;

export const ASSERT_SUMMARY = /^\d+\/\d+ asserts|^All \d+ asserts/;

export const isError = (reply: string | undefined) => reply?.startsWith('ERROR') === true;

export const VISIBLE_STOP = /^Element .* visible (?:by the tree )?after /;

/** `preT17`: the opening of older committed live records, which src no longer writes. */
export interface HedgedLead {
  readonly what: HedgeWhat;
  readonly preT17: boolean;
}
const HEDGE_WHAT_PATTERN = [...HEDGE_WHATS].sort((a, b) => b.length - a.length).join('|');
const HEDGED_STOP = new RegExp(`^Element .* visible (?:by the tree )?after \\d+ swipes?, ${HEDGED_LEAD} (${HEDGE_WHAT_PATTERN}): `);
const OLD_HEDGED_STOP = /^Element .* fully visible (?:by the tree )?after \d+ swipes?[^;]*; but /;
export function hedgedLead(reply: string): HedgedLead | undefined {
  return hedged(reply)?.lead;
}

function hedged(reply: string): { lead: HedgedLead; clauses: string } | undefined {
  const lead = HEDGED_STOP.exec(reply);
  if (lead !== null) return { lead: { what: lead[1] as HedgeWhat, preT17: false }, clauses: reply.slice(lead[0].length) };
  const old = OLD_HEDGED_STOP.exec(reply);
  return old === null ? undefined : { lead: { what: 'WHOLE', preT17: true }, clauses: reply.slice(old[0].length) };
}

export const HEDGE_WHYS = ['held', 'budget', 'room', 'axis', 'tap', 'fills', 'keyboard'] as const;
export type HedgeWhy = (typeof HEDGE_WHYS)[number];
type UncheckedWhy = Extract<Flush, { checked: false }>['why'];
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Holds<T extends true> = T;
/** Compile-time only: a `why` that src adds or drops fails tsc here. */
export type HedgeWhysAreSrcs = Holds<Equals<Exclude<HedgeWhy, 'keyboard'>, UncheckedWhy>>;
const FLUSH_WHYS: readonly (readonly [UncheckedWhy, RegExp])[] = [
  ['held', /, and a swipe toward it showed \d+ px more of it, then 2 swipes after it moved nothing — the content ended there or the app did not take them/],
  ['budget', /, and no swipe or time was left to check it/],
  ['room', /, and no scroll container around it has room for a probe swipe to check it/],
  ['axis', new RegExp(`, so no probe swipe can move its (?:${EDGES.join('|')}) edge into view to check it`)],
  ['tap', /, and the probe swipe was too short to tell from a tap/],
  ['fills', /it (?:fills|spans) its scroll container /],
];
export function hedgeWhy(reply: string): HedgeWhy | undefined {
  const stop = hedged(reply);
  if (stop === undefined) return undefined;
  if (stop.lead.what === 'UNCOVERED') return stop.clauses.startsWith(UNLOCATED_KEYBOARD) ? 'keyboard' : undefined;
  const [clause, ...after] = stop.clauses.split(' — it may be cut there');
  return after.length === 0 ? undefined : FLUSH_WHYS.find(([, words]) => words.test(clause))?.[0];
}

export const fullyHedged = (reply: string) => hedgedLead(reply) !== undefined;

export const hedgesCut = (lead: HedgedLead | undefined): lead is HedgedLead & { what: Exclude<HedgeWhat, 'UNCOVERED'> } => lead !== undefined && lead.what !== 'UNCOVERED';

export const claimsVisible = (reply: string) => VISIBLE_STOP.test(reply);

/** A timeout whose hint says the selector matched only unusable nodes does not count: the target is in the tree. */
export const notInTree = (reply: string) => /waiting for element .* to appear(?![\s\S]*\(it matched only )|never appeared in the tree|not found within/.test(reply);

export const missedTarget = (reply: string) => notInTree(reply) || /^ERROR Timed out after \d+ms waiting for element /.test(reply);

export function heldStill(reply: string): { heldS: number; flow: string } | undefined {
  const m = /second look: not detected, the screen held still ([\d.]+) s — running (\S+) before /.exec(reply);
  return m === null ? undefined : { heldS: Number(m[1]), flow: m[2] };
}

/** Only the trace's first line is the entry probe's: a rung's re-check may write the same bare line later. */
export function bareEntry(reply: string): boolean {
  const first = reply.split('\n').find((line) => !line.startsWith('environment '));
  return first !== undefined && /^⚠ detect: .* treated as not detected — every UI tree read was bare\b/.test(first);
}

/** `not found` comes first: a reply that says so claims nothing, whatever it opens with. */
export type ReplyKind = 'not found' | 'Tapped' | 'visible' | 'PASS' | 'FAIL' | 'refused' | 'other';
export function replyKind(reply: string): ReplyKind {
  if (notInTree(reply)) return 'not found';
  if (claimsTap(reply)) return 'Tapped';
  if (claimsVisible(reply)) return 'visible';
  if (allPassed(reply)) return 'PASS';
  if (ASSERTS_FAILED.test(reply)) return 'FAIL';
  if (isError(reply)) return 'refused';
  return 'other';
}

export const claimsDone = (reply: string) => /^(Filled|Cleared|Tapped)/.test(reply) && !/NOT verified/.test(reply);

export const flowDone = (flow: string) => (reply: string) => !isError(reply) && new RegExp(`^flow ${escapeRegExp(flow)}: done$`, 'm').test(reply);

/** Only a ⚠ line counts: the head echoes the selector, which may hold the same words. */
export const focusTextNotReadSaid = (reply: string) =>
  claimsDone(reply) && reply.split('\n').some((line) => line.startsWith('⚠ ') && line.includes(FOCUS_TEXT_NOT_READ));

const AS_OWN_WRAPPER = (() => {
  const node = { role: 'other', label: null, identifier: null, rect: { x: 0, y: 0, width: 1, height: 1 } } as const;
  return ownContentText({ node, as: 'wrapper' }).slice(nodeText(node).length);
})();

export const ownWrapperSaid = (reply: string, id: string): boolean =>
  new RegExp(`id:${escapeRegExp(id)} \\([^()]*\\)${escapeRegExp(AS_OWN_WRAPPER)}`).test(reply);

export const firstLine = (reply: string) => {
  const lines = reply.split('\n');
  return (ASSERT_SUMMARY.test(lines[0]) && lines.length > 1 ? lines[1] : lines[0]).slice(0, 200);
};

/** Else `id:"lab.form-keyboard.vs"` would read as the word keyboard. */
export const ownWords = (reply: string) => reply.replace(/\b[a-z]+:"(?:[^"\\]|\\.)*"/gi, '<selector>');

/** Not the active-window hint (`windowHintSaid`), which says only that a window may hide the target. */
export const presentedRemedySaid = (reply: string) => /is presented over (?:it|the element)\b[^\n]*? — close it first/.test(reply);

export const windowHintSaid = (reply: string) => reply.includes(ACTIVE_WINDOW_HINT);

export const noIdListedSaid = (reply: string) => reply.includes(NO_ID_LISTED);

export const idbReasonsSaid = (reply: string) => reply.includes(IDB_UNLISTS) && reply.includes(COVERED_FIRST);

export const screenChangedSaid = (reply: string) => /stopped after \d+ swipes? — the swipe CHANGED THE SCREEN(?: inside <selector>)?: /.test(ownWords(reply));

export const scrollAdvice = (reply: string) => /scroll_until/.test(ownWords(reply));

export const namesKeyboard = (reply: string) => /\bsoft keyboard\b/i.test(ownWords(reply));

export const keyboardUnlistedSaid = (reply: string) => namesKeyboard(reply) && ownWords(reply).includes(KEYBOARD_UNLISTED.idb);

const MOVED_TAP = / at \(-?[\d.]+,-?[\d.]+\) — its centre \(-?[\d.]+,-?[\d.]+\) is .*; tapped the uncovered part \d+x\d+/;
export const movedTap = (reply: string) => MOVED_TAP.test(ownWords(reply));

const PROBES_HELD = /(a probe swipe|(\d+) probe swipes) toward it moved nothing/;

export function flushProbedSide(reply: string): 'top' | 'bottom' | 'left' | 'right' | undefined {
  return new RegExp(`its (top|bottom|left|right) edge lies on (?:its scroll container's|the edge of) .*${PROBES_HELD.source}`).exec(reply)?.[1] as 'top' | 'bottom' | 'left' | 'right' | undefined;
}

/** "a probe swipe" is the wording of older committed records. */
export function flushProbesSaid(reply: string): number | undefined {
  const m = PROBES_HELD.exec(reply);
  return m === null ? undefined : m[2] === undefined ? 1 : Number(m[2]);
}

/**
 * Read from the guard's own clause: the advice after it names a toolbar whatever covered the dismissal. A `)` earlier
 * in the clause ends the match, and no cover is named.
 */
export const dismissalCover = (reply: string): string | undefined => /none of the configured dismissals is usable[^(]*\([^)]*covered by ([a-z]+)/.exec(reply)?.[1];

export const refusedAfterDismissal = (reply: string) => /was not tapped: after .* was tapped .* to hide the soft keyboard/.test(reply);

const bound = boundText({ of: 'maxSwipes' }, 1);
export const MAX_SWIPES = bound.slice(bound.indexOf('('));

/** Each as src/interact/scroll-text.ts writes it; tests/truth/replies.test.ts holds them to that file. */
export const CAROUSEL_REPLY_WORDS = [
  'more swipes are unlikely to help',
  '— drop fully: true, or accept what it shows',
  'so it may still be cut there',
  '(the tree does not say which way it scrolls: ',
  'the content ended there or the app did not take them',
] as const;
const [UNAIMABLE, UNFIT, PROVEN_CUT, INFERRED_AXIS, HELD_CUT] = CAROUSEL_REPLY_WORDS;

export type CarouselReply = 'unaimable' | 'unfit' | 'maxSwipes-hedged' | 'fully-visible' | 'other';
export function carouselReply(reply: string): CarouselReply {
  if (isError(reply)) {
    if (reply.includes(UNAIMABLE)) return 'unaimable';
    if (reply.includes(UNFIT)) return 'unfit';
    if (reply.includes(MAX_SWIPES) && reply.includes(PROVEN_CUT)) return 'maxSwipes-hedged';
    return 'other';
  }
  return /^Element .* fully visible (?:by the tree )?after /.test(reply) && !fullyHedged(reply) ? 'fully-visible' : 'other';
}

export const heldCutHedged = (reply: string) => reply.includes(HELD_CUT);

export const inferredAxisSaid = (reply: string) => reply.includes(INFERRED_AXIS);

export function turnsSaid(reply: string): number {
  const fling = /It was turned round (\d+) times?\b/.exec(reply);
  return (fling === null ? 0 : Number(fling[1])) + (/\bso averi turned (?:up|down|left|right)\b/.test(reply) ? 1 : 0);
}

export function swipesOf(reply: string): number | undefined {
  const m = /after (\d+) swipes?/.exec(reply);
  return m === null ? undefined : Number(m[1]);
}

interface PatternCut {
  readonly at: string;
  readonly keep: boolean;
}

/**
 * Throws at module load when a stand-in or a cut is missing, so that a rewording in src never widens a pattern unseen.
 */
export function patternOf(rendered: string, from: PatternCut, to: PatternCut, stand: { readonly count?: string; readonly name?: string }): string {
  const found = (what: string, at: number): number => {
    if (at < 0) throw new Error(`scripts/truth/replies.ts#patternOf: ${JSON.stringify(what)} is not in ${JSON.stringify(rendered)}`);
    return at;
  };
  const start = found(from.at, rendered.indexOf(from.at)) + (from.keep ? 0 : from.at.length);
  const placed = [stand.count, stand.name].filter((p) => p !== undefined);
  const past = Math.max(start, ...placed.map((p) => found(p, rendered.indexOf(p, start)) + p.length));
  const end = found(to.at, rendered.indexOf(to.at, past)) + (to.keep ? to.at.length : 0);
  let source = escapeRegExp(rendered.slice(start, end));
  if (stand.count !== undefined) source = source.replace(escapeRegExp(stand.count), '(\\d+)');
  if (stand.name !== undefined) source = source.replace(escapeRegExp(stand.name), '.+');
  return source;
}

const STAND_IN = { role: '\u0000', label: null, identifier: null, rect: { x: 0, y: 0, width: 0, height: 0 } };
const STAND_IN_COUNT = 987654321;
const WAYS = Object.keys(EDGE_TOWARD) as Direction[];

export const UNCHANGED_PATTERNS = {
  lastUnchanged: WAYS.map((way) => new RegExp(patternOf(
    boundText({ of: 'exhausted', lastStroke: way, unchanged: 'tree', ends: { way, scrollView: STAND_IN, unmoved: STAND_IN_COUNT } }, 9),
    { at: '(', keep: false }, { at: ':', keep: false }, { count: String(STAND_IN_COUNT) },
  ))),
  provenEndOne: WAYS.map((way) => new RegExp(`${patternOf(
    boundText({ of: 'exhausted', lastStroke: way, unchanged: 'tree', ends: { way, scrollView: STAND_IN, unmoved: 1 } }, 1),
    { at: '(', keep: true }, { at: EDGE_TOWARD[way], keep: true }, { name: nodeText(STAND_IN) },
  )}\\b`)),
} as const;

/** One stroke counts only where the tree proved the end. */
export function screenUnchangedFor(reply: string): number | undefined {
  for (const pattern of UNCHANGED_PATTERNS.lastUnchanged) {
    const m = pattern.exec(reply);
    if (m !== null) return Number(m[1]);
  }
  return UNCHANGED_PATTERNS.provenEndOne.some((pattern) => pattern.test(reply)) ? 1 : undefined;
}

/** Each as src writes it; tests/truth/replies.test.ts#WRITTEN_IN holds them to their files. */
export const LIVE_REPLY_WORDS = [
  'Refused before anything was sent',
  'did not change',
  'scroll_until it out from under',
  'dismiss it first',
  'PARTLY UNDER a surface',
  'direction: "',
] as const;
const [UNSENT, UNCHANGED, OUT_FROM_UNDER, DISMISS_FIRST, BAND, DIRECTION] = LIVE_REPLY_WORDS;

export const refusedUnsentSaid = (reply: string) => reply.includes(UNSENT);

/**
 * Bare on purpose: it also accepts the deletes' and scroll_until's sentences, and tightening it would change the judge.
 */
export const UNCHANGED_SAID = UNCHANGED;

export const underBarRemedySaid = (reply: string) => reply.includes(OUT_FROM_UNDER) || reply.includes(DISMISS_FIRST);

const BAND_SAID = new RegExp(`\\b${escapeRegExp(BAND)}\\b`);
export const bandSaid = (reply: string) => BAND_SAID.test(reply);

export const directionNamed = (reply: string, direction: Direction) => reply.includes(`${DIRECTION}${direction}"`);

export const scrollVerdictSaid = (reply: string): boolean => /^ERROR scroll_until [^\s:]/.test(reply) && !reply.includes(READ_FAILED);

/** The refusals of a tap, a wait and a fill as src words them; scrollVerdictSaid reads scroll_until's. */
const REFUSED = [
  /\bnothing was tapped\b/i,
  /\bwas not tapped\b/,
  /\bNeither back nor the tap was sent\b/,
  /\bto hide the soft keyboard covering .*, but it is still up\b/,
  /^ERROR (?:After [^\n]*: )?Timed out after \d+ms(?::| waiting for element) /,
  /^ERROR fill: typed .* but the field shows /,
] as const;

/** False where averi could not read the tree: such a wait or assert would fail whatever lies on the screen. */
export const refusalSaid = (reply: string): boolean =>
  !reply.includes(READ_FAILED) &&
  (ASSERTS_FAILED.test(reply) || scrollVerdictSaid(reply) || (isError(reply) && (refusedUnsentSaid(reply) || REFUSED.some((words) => words.test(reply)))));

const UNTRIED_SIDES = EDGES.map(untriedSideText);
export const untriedSideSaid = (reply: string) => UNTRIED_SIDES.some((words) => reply.includes(words));

export const replyRect = rectText;

/** Bounded by UNTRIED_END, not the first dash: a node's label may hold one. */
export function namesUntried(reply: string, rect: Rect): boolean {
  const lead = reply.indexOf(UNTRIED_LEAD);
  if (lead < 0) return false;
  const from = lead + UNTRIED_LEAD.length;
  const end = reply.indexOf(UNTRIED_END, from);
  return end >= 0 && reply.slice(from, end).includes(`(${rectText(rect)})`);
}

export const failedClosedUnchecked = (reply: string) => /rendered text unchecked/.test(reply);

const READ = / read "/;

export function readingOf(reply: string): string | undefined {
  if (failedClosedUnchecked(reply)) return undefined;
  const m = / read ("(?:[^"\\]|\\.)*")/.exec(reply);
  return m === null ? undefined : (JSON.parse(m[1]) as string);
}

export const readSomething = (reply: string) => !failedClosedUnchecked(reply) && READ.test(reply);

export interface SnapshotNode {
  role: string;
  identifier: string | null;
  rect: { x: number; y: number; width: number; height: number };
  error?: string;
}

/** The array is pretty-printed, so it ends at the first line that is `]`; a note may follow it. */
export function snapshotNodes(reply: string): SnapshotNode[] | undefined {
  if (isError(reply) || !reply.startsWith('[')) return undefined;
  const end = reply.startsWith('[]') ? 2 : reply.indexOf('\n]') + 2;
  if (end < 2) return undefined;
  try {
    const nodes = JSON.parse(reply.slice(0, end)) as unknown;
    return Array.isArray(nodes) ? (nodes as SnapshotNode[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The lines of src/verify/ocr.ts for a host that cannot read at all; an OCR that read other text is a failed assert.
 */
export const OCR_FAILED_CLOSED = /OCR needs the macOS Vision framework|OCR needs the Swift compiler|the OCR recognizer did not compile|recognizer failed: /;

export const launchedAs = (reply: string): string | undefined => /^Launched (\S+) on (?:android|ios)\b/.exec(reply.split('\n')[0])?.[1];

export const chooserSaid = (reply: string): string | undefined => /\bits chooser \(([^\s()]+)\) is in front\b/.exec(reply)?.[1];

export const linkHeldSaid = (reply: string): boolean => /^Android has not opened \S+ yet: its chooser \(/.test(reply);

export const warnedSaid = (reply: string): boolean => /\n⚠ /.test(reply);
