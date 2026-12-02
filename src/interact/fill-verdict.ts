/**
 * What a fill's facts MEAN, decided once, as codes — never as sentences.
 *
 * interact/fill.ts measures (`FillResult`: what the clear deleted, how the
 * read-back went, what the node is, what the masked field held). Two media
 * report it: the MCP type_text reply and the flow's `fill` trace line. Each
 * asking the facts its own questions, the two drifted: a clear alone that
 * was not verified read `(N deletes sent)` on one and `cleared N characters
 * first` on the other
 * (docs/bugs/2026-10-08-ios-fill-unverified-reports-filled-and-cleared.md).
 *
 * The split is three-way, each part with one owner:
 * - facts — interact/fill-facts.ts#FillResult, measured by fill.ts, never
 *   worded;
 * - judgement — `judgeFill` here: the head verb (`did`), what the clear
 *   sent and how to count it (`sent`), WHY the fill is not verified
 *   (`reasons`, codes) and what else the caller must hear (`caveats`,
 *   codes). Pure, total, no I/O; the tests of the judgement assert codes,
 *   never wording;
 * - words — interact/fill-text.ts's, all of them: the sentence tables
 *   (one row per code, exhaustive, so a new code without its sentence does
 *   not compile) and the layout of both media beside them. The same rule as
 *   scroll_until's (interact/scroll-rounds.ts judges into typed outcomes,
 *   interact/scroll-text.ts says every sentence): the judge emits codes, the
 *   renderer owns the words.
 *
 * The verdict's invariants (pinned in tests/interact/fill-verdict.test.ts):
 * - `did === 'filled'` ⇔ `reasons.length === 0` — "Filled" is the only
 *   verified head, and an unverified fill always says why.
 * - Unverified: `did` is `'typed'` ⇔ `typed > 0`; with `typed === 0` it is
 *   `'cleared'` ⇔ a delete went out (`sent` present), else `'focused'`.
 * - `sent` is present ⇔ there is something true to say, in characters or
 *   in deletes: `judgeFill`'s rule, stated there.
 * - `reasons` order is render order: the read-back's reason (`no-value`,
 *   `not-taken`, `lost`, `placeholder`) first, then the clear's
 *   (`clear-unmeasured`, `clear-unchanged`, `clear-no-length` — at most
 *   one), never when the read-back `landed` — with clear, `landed` is "the
 *   field shows the value, exactly or reformatted by the field (D18)", which
 *   is what the clear was for. A clear ALONE (nothing typed, read-back
 *   `nothing-typed`) that stopped on unchanged deletes is therefore
 *   unverified: `cleared` in deletes, its reason the only one.
 * - `caveats` order: the not-an-input finding, then the masked-append
 *   warning, then a reformat's added point, then text around the value
 *   unread. Two can come together: not-input with masked-append (a node of
 *   another role that showed bullets after focus, whose read-back did not
 *   land), and masked-append with a reformatted point, without clear, when
 *   the reading keeps the bullets the field held after focus and shows the
 *   typing after them with an added point (`••••1.234` for `1234`: the
 *   bullets are the earlier text, `priorsOf`); a plain reading of such a
 *   field (`1.234`) does not land. The other pairs exclude each other: a
 *   reformatted point and a focus-unread need a landed read-back, which a
 *   not-input finding never has; a focus-unread needs the post-focus re-read
 *   skipped, so there is no held count to warn of; and a landing is
 *   reformatted or focus-unread, never both (fill-landing.ts#landingOf).
 *
 * It judges facts, never a reading: what a read-back that missed the value
 * differs by (`Difference`) is interact/fill-landing.ts#readingOf's,
 * carried in the mismatch FillFailure (A2).
 *
 * Its one import is the facts (interact/fill-facts.ts, a leaf). It imports
 * neither fill.ts, which measures, nor fill-text.ts, which reads the
 * verdict — the graph is fill.ts → fill-facts.ts ← fill-verdict.ts ←
 * fill-text.ts, and fill.ts → fill-text.ts for its errors' words.
 */

import { hasPoint, type ClearFacts, type FillResult, type LostWhy, type NearbyInput, type PointedReformat, type Reformat } from './fill-facts.js';

/**
 * Why a fill is NOT verified — one code per reason, in render order:
 * - `no-value`: the node was found, is not an input, and exposed no value
 *   on the last read; nothing was compared (ReadBack `no-value`).
 * - `not-taken`: the node is not an input and its value never showed the
 *   text — not the field (ReadBack `not-taken`).
 * - `lost`: the field itself was not found again, `why` says how; said as
 *   the field's absence, never as the node's lack of a value — the node may
 *   well hold the text (ReadBack `lost`).
 * - `clear-unmeasured`: the clear sent no delete because the node is not
 *   the input, so its length is not the field's (`clear: 'unmeasured'`).
 * - `clear-no-length`: the clear sent no delete because the node gave no
 *   length at all (ClearFacts `cleared` and `deletes` both 0 on a
 *   `no-value` read-back).
 * - `placeholder`: the field shows exactly its named placeholder — empty,
 *   or holding that very text: the read-back after typing (ReadBack
 *   `placeholder`), or a clear alone that ended on it without seeing the
 *   field empty (ClearFacts `end` `empty` with `placeholder` `shown` or
 *   `prefix`; never `other`).
 * - `clear-unchanged`: the clear's last deletes left the field showing the
 *   same `shows` characters (ClearFacts `end` `unchanged`) — its hint or placeholder
 *   on an empty field, or a field ignoring deletes; nothing saw it empty.
 */
export type Reason =
  | { code: 'no-value'; role: string }
  | { code: 'not-taken'; role: string }
  | { code: 'lost'; why: LostWhy }
  | { code: 'clear-unmeasured'; role: string }
  | { code: 'placeholder' }
  | { code: 'clear-no-length' }
  | { code: 'clear-unchanged'; shows: number };

/** What the clear SENT — never what was asked — and in which unit it is said (see the module header's invariants). */
export interface Sent {
  what: 'characters' | 'deletes';
  n: number;
}

/**
 * What the caller must hear beside the verdict, on lines of their own:
 * - `not-input`: the matched node is not a textfield and the read-back did
 *   not show the text in it; `input` is the nearest input (`none`: the
 *   screen has none; `unread`: the tree to look in could not be read);
 *   `typed`: whether anything was typed (a focus-and-clear alone says what
 *   was NOT deleted instead of where typing went).
 * - `masked-append`: a masked field held `held` characters after focus and
 *   clear was off — the length rule cannot tell the append from a correct
 *   fill (finportal 2026-09-17: backend `invalid_grant`).
 * - `reformatted-point` (D18):
 *   the field showed the typing reformatted with an added `.` or `,` — a
 *   thousands separator by its place, but the reading cannot tell it from a
 *   decimal point (`1.234` for `1234`: de-DE, or a three-decimal mask). The
 *   fill passes, the reformat said here instead of the aside.
 * - `focus-unread` (D64b-3, FillResult.focusUnread): the field shows `shows`
 *   characters for the `typed` ones, the value among them, and its text after
 *   focus was never read: they may not all come from the keys, possibly none
 *   (ADR 0028 residual 3). The fill passes, as a caveat and not a reason: a
 *   field that adds a mark or takes keys after an inserted prefix is the
 *   common reading, and the tree cannot tell the two.
 */
export type Caveat =
  | { code: 'not-input'; role: string; typed: boolean; input: NearbyInput | 'none' | 'unread' }
  | { code: 'masked-append'; held: number }
  | { code: 'reformatted-point'; reformat: PointedReformat }
  | { code: 'focus-unread'; shows: number; typed: number };

/** A fill, judged. Built only by `judgeFill`; its invariants are the module header's. */
export interface FillVerdict {
  /** The head verb: what the fill can be said to have done. */
  did: 'filled' | 'typed' | 'cleared' | 'focused';
  /** The length of the text typed — a length, never content. */
  typed: number;
  /** What the clear sent, in characters or deletes, or absent: `judgeFill`'s rule. */
  sent?: Sent;
  /** `[]` ⇔ `did === 'filled'` — the only way to say "verified". */
  reasons: Reason[];
  caveats: Caveat[];
  /** The dropped tails typed again before the read-back landed, by length (FillResult.retyped); absent when none. */
  retyped?: number[];
  /**
   * The field showed the typing reformatted, separators of its own added (FillResult.reformatted, D18): still filled.
   * Only a reformat without a `point` — one with is the `reformatted-point` caveat instead.
   */
  reformatted?: Reformat;
  /** The resolution note (resolve.ts#resolveNow), carried for the MCP reply; the flow line prints none. */
  note?: string;
}

/**
 * Judge a fill from its facts. Pure, total, O(1): it runs once per fill,
 * after every device read is done. The one place that decides "verified",
 * the head verb and the deletes-vs-characters unit — renderers read the
 * result and decide none of it.
 *
 * What the clear SENT (`sent`), and in which unit — the one statement of
 * the rule; the clear's facts, the words and the flow point here:
 * - characters only when a read saw the clear end empty: ClearFacts
 *   `cleared`, what the field held when the clear began, is 0 otherwise
 *   (fill-clear.ts#clearStep) — a lost field, deletes that stopped changing
 *   it, deletes into a placeholder the reading started with. Said of a fill
 *   that typed or was verified.
 * - deletes only on an unverified fill: every delete that went out, all
 *   rounds (ClearFacts `deletes`), when there are no characters
 *   or nothing was typed — always for a clear alone (`did ===
 *   'cleared'`: nothing typed after it and nothing seen empty, so "cleared
 *   … first" would claim both a result and a sequel that never came).
 * - nothing otherwise: no delete went out, or the fill is verified and its
 *   clear was not seen to end empty — the read-back proved the field, and
 *   the success line stays quiet.
 * Before A104 (2026-12-02) a lost clear, or one unchanged after its first
 * round, still counted what the field held: "cleared 7 characters first"
 * was said of a field lost after 5 of its 7 deletes had landed, `XX` still
 * in it (found by the 2026-12-01 audit).
 */
export function judgeFill(r: FillResult): FillVerdict {
  const { readBack, role, typed } = r;
  // The clear's facts, absent without a clear and on an `unmeasured` one: no character seen deleted, no delete sent.
  const clear = r.clear === 'unmeasured' ? undefined : r.clear;
  const characters = clear?.cleared ?? 0;
  const deletes = clear?.deletes ?? 0;
  const reasons: Reason[] = [];
  if (readBack.kind === 'no-value') reasons.push({ code: 'no-value', role });
  if (readBack.kind === 'not-taken') reasons.push({ code: 'not-taken', role });
  if (readBack.kind === 'lost') reasons.push({ code: 'lost', why: readBack.why });
  if (readBack.kind === 'placeholder' || (readBack.kind === 'nothing-typed' && clearSawNoEmpty(clear?.end))) reasons.push({ code: 'placeholder' });
  if (readBack.kind !== 'landed') {
    if (r.clear === 'unmeasured') reasons.push({ code: 'clear-unmeasured', role });
    else if (clear?.end.kind === 'unchanged') reasons.push({ code: 'clear-unchanged', shows: clear.end.shows });
    else if (clear?.cleared === 0 && clear.deletes === 0 && readBack.kind === 'no-value') reasons.push({ code: 'clear-no-length' });
  }
  const verified = reasons.length === 0;
  const sent: Sent | undefined =
    characters > 0 && (typed > 0 || verified)
      ? { what: 'characters', n: characters }
      : deletes > 0 && !verified
        ? { what: 'deletes', n: deletes }
        : undefined;
  const caveats: Caveat[] = [];
  if (r.notInput !== undefined) caveats.push({ code: 'not-input', role, typed: readBack.kind !== 'nothing-typed', input: r.notInput.input });
  if (r.maskedAppend !== undefined) caveats.push({ code: 'masked-append', held: r.maskedAppend.held });
  const { reformatted } = r;
  if (reformatted !== undefined && hasPoint(reformatted)) caveats.push({ code: 'reformatted-point', reformat: reformatted });
  if (r.focusUnread !== undefined) caveats.push({ code: 'focus-unread', shows: r.focusUnread.shows, typed });
  return {
    did: verified ? 'filled' : typed > 0 ? 'typed' : sent !== undefined ? 'cleared' : 'focused',
    typed,
    sent,
    reasons,
    caveats,
    ...(r.retyped !== undefined && r.retyped.length > 0 && { retyped: r.retyped }),
    ...(reformatted !== undefined && !hasPoint(reformatted) && { reformatted }),
    note: r.note,
  };
}

/**
 * A clear that ended on exactly the named placeholder did NOT see the field
 * empty when the placeholder was there before any delete (`shown`: nothing
 * was deleted, so nothing was seen go) or the last deletes went into a
 * reading that started with its text (`prefix`: deletes go from the end, so
 * `Companyabc` with 3 of 10 landing leaves `Company`). From any
 * other reading (`other`) the placeholder can only be the field showing
 * empty, and the clear is verified. Only a clear alone asks (read-back
 * `nothing-typed`): with a value, the exact read-back decides.
 */
const clearSawNoEmpty = (end: ClearFacts['end'] | undefined): boolean => end?.kind === 'empty' && (end.placeholder === 'shown' || end.placeholder === 'prefix');
