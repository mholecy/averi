# 25. What the recognizer may read the app's copy as

Status: accepted 2026-10-20 (orchestrator's decision for round 14, lab notes OC1 and OC2, on the owner's standing:
truthful results, and no false FAIL that reads as a rendering defect on a banking app's copy). Implemented on
`bugs/r14-oc` (`3d668f1` prep, `9837ef6` OC1, `cb0b7ac` OC2). Records the fold of 35321b4 (lab note TX1), until now
recorded only in `src/verify/ocr-fold.ts`'s module doc and the TX1 note, as the base decision.
Amended 2026-12-11 (A160): a `match` pattern's class folds as a whole.
Amended 2026-12-11 (A182, A183, A194): a class folds every member it names exactly; a negated class it cannot is not
folded; a fold inside a repeated group is not folded; a group's alternative the same as an earlier one once folded is
dropped.
Amended 2026-12-11 (A195): every match of a `match` pattern, folded or not, runs under ADR 0048's time bound.
Amended 2026-12-28 (A272): `ť` may also be read `tť`.

## Context

- The `ocr` assert compares an expectation (copied from the tree: the app's copy) to what the host's recognizer read
  on the screenshot. 35321b4 (docs/bugs/2026-10-15-ocr-assert-fails-on-a-typographic-apostrophe-the-recognizer-reads-
  as-straight.md) made that comparison "equal after a per-character fold": typographic punctuation read as its ASCII
  look-alike (`’` as `'`), a Latin combining mark dropped (`ť` as `t`). The fold is symmetric — it runs either way round
  — and per character.
- docs/bugs/2026-10-16-lab-ocr-assert-fails-on-slovak-l-caron-and-l-acute-the-recognizer-reads-as-other-letters.md
  (OC1): macOS Vision reads `Ľubomír` as `L'ubomír` (iOS and Android: the caron of `Ľ ľ` is drawn as an apostrophe
  beside the letter) and `dĺžeň` as `dížeň` (Android) or `dižeň` (iOS: `ĺ` read as `í`, then `í`'s mark dropped). A
  per-character fold can only drop something OFF a character; it cannot say "read as other characters".
- docs/bugs/2026-10-16-lab-ios-ocr-assert-fails-on-an-amount-whose-nbsp-thousands-separator-the-recognizer-reads-as-
  nothing.md (OC2): on iOS Vision reads `1 234,56 €` (NBSP) as `1234,56 €` and `−12 345,00 EUR` (narrow NBSP) as
  `-12345,00 EUR` — SF's narrow gap is no word break to it (on macOS 27.3 the NBSP is read as a
  space, the narrow one still not). A fold never drops a space.
- The recognizer's languages are no lever (measured in OC1's note on macOS 27.0.1): `sk-SK` is not among Vision's
  languages, and `cs-CZ` or `["cs-CZ", "en-US"]` read exactly what `en-US` reads, OC2's amount included.
- Neither difference can be made symmetric safely: a canonical `L' → L` passes expected `L'Oréal` on a reading
  `LOréal`; a canonical `ĺ → i` fails `ĺ` read as `l` (passing today) and passes expected `í` on a drawn `ĺ`; a
  canonical "drop a space between digits" passes `12 34` (two numbers) on `1234`.

## Decision

`src/verify/ocr-fold.ts` stays the one owner of "what a text recognizer cannot tell apart" (ARCHITECTURE.md), and
gets the directional concept: **what the recognizer may read the app's copy as** — `readingDifference(copy, read)`,
returning `RecognizerDifference { pairs, reason }` (the differing spans, the copy's side first, and why they are
forgiven) or undefined. It replaces `differsOnlyByOcrFold` and `foldDifference` in all four callers: the ocr assert
(the expectation is the copy), the parity drift against the contract (the contract is the copy), android vs iOS
readings (neither is the copy: either may stand for it, pairs named android first), and the element assert's
not-found hint (the node is the copy, the expectation the reading; pairs printed expectation first).

The copy is split into units, one per composed code point, each offering the ways it may be read; the units are
matched left to right against the folded reading by a set of reachable positions (no backtracking, no pattern built
from the text); copy and reading are then walked side by side into minimal aligned spans, and each span that differs
is named. A unit's ways:

- **B (base, 35321b4, TX1): its own fold.** Symmetric, per character, as before — so with no other way the relation
  is exactly the old one (the prep commit changed no golden reply).
- **D1 — direction.** Every other way runs copy → reading ONLY. Expected `L'` or `L'Oréal` never matches a drawn `Ľ`,
  nor expected `L` a reading `L'`; expected `í` never matches `ĺ` or `l`; expected `1234` never matches `1 234`.
- **D4 — the letter table (`MISREADINGS`, OC1).** Exactly the letters whose diacritic is drawn as an apostrophe beside
  the letter, `Ľ ľ ď ť` (Unicode's "caron with vertical comma form": a typographic class, not a guess per language),
  each read as the letter and `'`; and `Ĺ ĺ`, read as `Í í`. Measured: `Ľ`, `ľ` (the same glyph), `ĺ`; `ď`, `ť` are the
  same glyph class (`ť` is read `ť` or `t` on the lab app — still passing by the fold). `Ď` and `Ť` take a normal caron
  above: not listed. No `I`/`1`/`l` confusion is listed — unmeasured. A misreading is folded in turn (`ĺ` → `í` → `i`),
  and named with its own reason: "a letter from the look-alike it is read as". So a drawn `ĺ` read `i` passes, as iOS
  reads `dĺžeň` (`dižeň`), and so does `Ĺ` read `I` — unmeasured for the capital, accepted as the same glyph class: an
  `i` where the copy has `ĺ` is never a FAIL.
  Since 2026-12-28 (A272) `ť` alone is also read as `tť`, its caron taken for a second `t`. Measured on `ť` only, so
  `ď`, `ľ` and `Ľ` have no such reading. A reading is compared folded, so a `ť` read `tt` passes too: accepted. Copy
  `tť` or `tt` read `ť` or `t` still fails (D1).
- **D2 — a grouped number, not "a space between digits" (`GROUPED_NUMBER`, OC2).** A space may be read as nothing
  only inside a run of the copy that is wholly a grouped number: 1–3 digits, then one or more ` ddd` groups, no digit
  before it nor a digit and a space nor a digit and a decimal mark, no digit after it nor a space and a digit. So
  `1 234`, `12 345,00` and `1 234 567` pass read without any of their separators; `12 34`, `1 2345`, `1234 567`,
  `12 34 567`, `1 234 56`, `1,234 567` and `0.123 456` (a fraction's digits, then another number), an IBAN's groups of
  four, `ab 123` and `a b` stay strict. Leaving a thousands separator out changes no digit nor its
  place; a space between two numbers not in grouped shape stays. Named as the whole number (`12 345 vs 12345`), never as
  an invisible space, with the reason "a thousands separator between digit groups from no space". OC2's note asked
  for "a space between two digits"; this is narrower on purpose.
- **D3 — which space.** Decided on the copy as compared, whitespace collapsed (`normalizeText`): an ASCII space a test
  author typed counts like the app's NBSP, narrow NBSP or figure space (authors type ASCII; the `text` assert already
  collapses whitespace, and an `ocr` assert is copied from it). The shape (D2), not the code point, is the guard.
- **D5 — scope.** `text` expectations of the ocr assert, the parity drift and the hint. Not `match` patterns, and not
  the parity table's UNREAD guard (residuals R1, R2).

## Residuals

1. **R1 — `match` patterns.** A pattern naming `Ľ` keeps the mark-only fold (`ocrFoldPattern`): it fails on a reading
   `L'…`. Remedy: write `L'?` in the pattern, or assert `text`. No measured row.
2. **R2 — the UNREAD guard.** The parity table's guard (`text-parity.ts#looseForm`, containment on a lossy form) has
   the fold only — no misreadings, no dropped separators: a single-part row whose `Ľ` is read `L'` or whose `ĺ` is
   read `í`, and a single-part amount read without its thousands separator (`12 345,00` read `12345,00` — on iOS,
   an amount with a narrow NBSP, and before macOS 27.3 one with an NBSP), read OCCLUDED before the drift check is reached (the `Ľ` row and the amount pinned in
   tests/verify/text-parity.test.ts). It fails safe — UNREAD, never a false pass — but the copy goes unchecked. A
   combined row with another part read whole reaches the drift check, which forgives it. Fix when a row is measured.
3. **R3 — two numbers side by side, each in grouped shape** — a phone number in groups of three (`+421 905 123
   456`), `iPhone 15 128 GB`, a model code `X5 100` — pass read run together (`15 128` as `15128`): the same digits
   in the same order, and Vision cannot see SF's narrow gap anyway. Accepted.

## Consequences

- Golden with OCR against `73549ce7`: exactly ten rows turn green (text-sample B and C on idb, WDA and Android; H and
  I on idb and WDA); nothing else changed. calibrate: OC1 and OC2 CALIBRATED. Since 2026-12-24 OC2 is calibrated on I
  alone: Vision on macOS 27.3 reads H's NBSP as a space, where 27.0.1 read nothing.
- `ocr-fold.ts`'s exported surface shrinks: two functions out (`differsOnlyByOcrFold`, `foldDifference`), one in
  (`readingDifference`, with its type `RecognizerDifference`); `ocrFold`, `ocrFoldPattern`, `foldFree`, `readingFolds`,
  `foldReason` and `namePairs` were then unchanged in use (`namePairs` of no pair names the composed-vs-decomposed
  case) — until A148, below.
- A new measured misreading is one entry in `MISREADINGS`, with its note; a new forgivable shape is one more way of a
  unit, one way, named with its reason.
- 2026-12-03 (A148, the decision applied, not reopened): the `match` answer is the fold's too.
  src/verify/ocr-fold.ts#readingMatch, beside `readingDifference`, owns the attempt order (as read, then the folded
  pattern on the folded reading, then a fold-free pattern as written on the folded reading) and the rule that a folded
  attempt the engine cannot run is no match, never a throw; the ocr assert only words its answer. `ocrFoldPattern`,
  `foldFree`, `readingFolds` and `foldReason` became private to ocr-fold.ts, and tests/verify/ocr-fold.test.ts tests
  the fold over strings. R1 stands.
- 2026-12-11 (A160, the decision applied, not reopened): a `match` pattern's class folds as a whole. A class listing
  a fold character admits a reading of that character's fold on the folded reading whether it lists the fold too or
  not: `^x[–-]y$` passes on a reading `x—y` as `^x[–]y$` does, its note naming `– vs -`. Before, a class whose fold
  characters' folds were all listed folded nothing, so the pattern had no fold of its own, and naming a fold character
  it was not run as written on the folded reading either: no attempt was left. A negated class refuses the fold on
  the folded reading either way (`[^–-]` fails a reading `x-y`); as read, every pattern keeps its own meaning. The
  fold is added beside the class even when the class admits it already, which changes nothing — the class's members
  cannot tell (a range's `-` in `[a-z–]`, the digits of `\xe0` in `[^\xe0é]` list no character). Range
  endpoints, members written as an escape (`[\u2013]`) and a fold of more than one character (`[…]`) stay as
  written, as `ocrFoldPattern` then said — until A182, below.
- 2026-12-11 (A182, A183, the decision applied, not reopened; on the goal that a false pass is worse than a lost fold):
  a class member is read as the engine reads it in a pattern without the `u` flag
  (src/verify/ocr-fold.ts#classMemberAt), a whole escape one member: `[\u2013]`, `[\xe9]` and `[\351]` fold as `[–]` and
  `[é]` do, and `[\u2013]` admits a reading `x—y`; `\u{e9}` stays the literal `u{e9}` it is. A member whose fold is
  longer than one character stands beside the class with that fold (`[…]` admits `...`), or, negated, refuses it by a
  lookahead; a mark's fold, nothing, is an empty alternative. So a lone combining mark in a class lets the class match
  nothing on the folded reading: `^Prihl[á]sit$`, its `á` written decomposed (`a` and a combining acute, two members),
  passes on `Prihlsit`. That is sound: the class as written admits the mark alone, `Prihl` + mark + `sit` matches the
  pattern, and its fold, the mark dropped, is `Prihlsit`. Written composed, `[á]` admits `a` and not nothing. A positive
  class too is kept off its folds by a lookahead (`[.…]` is `(?:(?!\.\.\.)[.…]|\.\.\.)`), so a place in the reading
  matches one way: as two alternatives, a failing run of what the class admits both ways (`^[.…]+$` on `…` and sixty
  dots, then `!`) was tried every way it splits, over a minute inside the assert. It admits no more than the two
  alternatives did. It admits less where the class could match its character and a fold could start at the same place:
  `^[….]\.\.\.$` on a reading `.…` (folded `....`, which the pattern accepts as `.` and `...`) is no match, the
  lookahead making the class take `...`; that split is a lost fold, never a false pass. Range endpoints stay as written,
  never expanded: a positive class admits fewer folds. A negated class must refuse on the folded reading every fold of
  what it refuses as read; one that cannot name every fold character it refuses — a range reaching past ASCII (`[^à-ÿ]`,
  `[^\xe0-\xff]`), `\D`, `\W` or `\S` (each holds fold characters, the marks among them), or a mark, whose fold is gone
  from the folded reading — makes the pattern unfolded: `^x[^à-ÿ]’$` on a reading `xé’` was a pass with `é` read as `e`,
  and is now no match. A pattern with nothing of its own to fold is run as written on the folded reading
  (src/verify/ocr-fold.ts#foldFree), and there the same holds: a negated class with a range reaching past ASCII
  (`^x[^¿-ſ]'$` on `xé'`, `^x[^×-÷]y$` on `xéy`) refuses `é` and would admit its `e`, so such a pattern is not run on
  the folded reading either; `[^\W]`, which is `\w`, still is. Such a NO MATCH carries no note that the fold was not
  tried, as none does for a lookaround or a word boundary. Golden Changed 0.
- 2026-12-11 (A194, the same goal: a verdict that blocks the MCP server is no reliable verdict): a literal fold outside
  a class could give one place two ways to match where the pattern as written had one: `^(?:’|')+$` folded is
  `^(?:'|')+$`, and a reading of forty `'` then `!` took 71 s inside the assert. A194 refuses the folds that make a
  repeated group ambiguous by the fold's own doing: a pattern with a fold inside a group that may match more than once —
  `*`, `+`, or `{…}` with an upper bound over 1 — is not folded (src/verify/ocr-fold.ts#repeats), and the reading as
  read decides, as for a lookaround. That covers a class's fold beside its ASCII twin in such a group (`(?:[’]|')+`),
  and folds what is left: a group matched once at most, a repeated group with no fold inside, a fold repeated on its own
  (`’+`). It widens nothing; it loses the fold of a repeated group (`^(?:’)+$` on `''`). A group's alternative whose
  folded literal text an earlier alternative of it has is dropped, which matches the same: `(?:’|')` written out
  twenty-six times took 1.5 s on twenty-six `'` then `a`. A group opened by a `(?` other than `(?:`, a lookaround or a
  named group (a modifier group, `(?i:…)`, which Node 24 compiles) is not folded: what it holds is not read. A194 does
  not close the hazard: a user's loop ambiguous as written can still go exponential on a folded reading, as on any
  reading — `^(\w+\s?)+ – \d+$` on `Prihlásiť sa do aplikácie teraz hneď – x` took 4.4 s, and the fold-free path's
  `^(\w+\s?)+$` on thirty `é` then `!` does the same. The trigger is in the reading, so no rule on the pattern can bound
  it; a time bound on every match does, backlog A195, not here. Nor does the drop close it: only literal text is
  compared, so a fold beside an ASCII twin written another way still gives a place two ways — twenty-seven `(?:’|\x27)`
  on twenty-seven `'` then `a` took 8.7 s, `(?:’|['])` 5.7 s, `(?:’|'b?)` 14.8 s, each matching one way as written; A195
  bounds that too. Golden Changed 0.
- 2026-12-11 (A195): the hazard A194 left — a user's own ambiguous loop, and a fold beside an ASCII twin written
  another way — is bounded by ADR 0048: readingMatch's three attempts compile through src/util/user-regex.ts#userRegex,
  so each of the measured cases above answers in under a millisecond on V8's linear engine. A pattern off that engine
  runs under a 100 ms budget, and one stopped there throws RegexTimeoutError from whichever attempt it was. The folded
  attempts' catches, which read an attempt the engine cannot run as no match (RegexEngineError included), let a
  RegexTimeoutError or RegexWorkerError through: a stopped match is no NO MATCH. Golden Changed 0.
- 2026-12-28 (A272): Vision on the owner's laptop, its macOS version not recorded, read the lab's `Ľubomír Šťastný` as
  `L'ubomír Stťastný` (seen 2026-12-28); macOS 27.3 on the Mac mini reads it as D4 already allowed. `tť` joins the
  readings of `ť`, and nothing else changes. Golden's two rows of it, text-sample B of ios-iphone17-ios27 on idb and
  WDA, pass on that laptop since: the owner ran tests/differential/golden.test.ts there the same day, 10 of 10.
