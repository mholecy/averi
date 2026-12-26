# 28. A fill re-reads after focus only where focus can change the count

Status: accepted 2026-10-31 (performance backlog item D8, docs/plans/2026-10-30-performance-backlog.md; the
orchestrator's decision on the owner's standing: fast AND stable — a fill that reports success on the wrong field or
misses a transformed value is unacceptable). Implemented in 5ea9bfd2…546c8804, merged 1083523e. Amended 2026-11-01
(D31: the residuals numbered under "Residuals accepted", p5's secure field that iOS clears accepted as residual 2).
Amended 2026-11-03 (D64, docs only: the safety claim and cost C1 corrected — a focus-inserted prefix that holds the
value passes with no key landed; residual 3 accepted; follow-up D64b). Amended 2026-11-05 (D64b-3: option B3b, a
caveat where such a reading is not exactly the value; residual 3 restated). Amended 2026-11-09 (D72: Android's reading
keeps outer spaces — the ⚠ line counts what the app holds; residual 3 narrowed). Amended 2026-11-11 (A28: the gate is
a row of one table in fill-landing.ts, the held count beside it; the field's reads one module; no behaviour changed).
Amended 2026-12-01 (A88: the read after focus also feeds the rect the twin fallback looks for; the gate unaffected).
Amended 2026-12-02 (A116: WDA's `SearchField` is an input whose masking is unknown, never plain — see the amendment
below). Amended 2026-12-02 (A107: a value typed after a clear is read after focus unless the selector is a sole `id`;
one tree read per such fill — see the amendment below). Amended 2026-12-02 (A125: a value typed without a clear onto
plain text is read after focus unless the selector is a sole `id`, its count and earlier text kept before the tap; one
tree read per such fill — see the amendment below).
Amended 2026-12-26 (A259: the 350 ms after the focus tap measured again and kept).

## Context

- The post-focus re-read (`interact/fill.ts`, the `refetchNode()` after the focus tap and its 350 ms delay) exists for
  MASKED fields (`5af92b0f`, docs/bugs/2026-09-18-handoff-run5-and-finportal-login-findings.md): Android autofill
  populates a password field on focus, and a re-entry screen clears one on focus. The masked read-back is compared by
  LENGTH, so the count it starts from must be the one after focus, not the pre-tap tree's.
- It ran on every fill of a value without `clear` into a field that read empty (or masked) before the tap — so on
  every plain empty field too, where no length rule is asked. One tree read: ≈ 2.3 s on Android.
- What the re-read also feeds, besides the masked count: `lastTree`, which becomes `screenBeforeTyping` (the screen
  sameField's twin fallback must stay on after typing); `shownBeforeTyping` (the dropped-tail prior, the "did not
  change" wording); and the other inputs `whereTyped` compares (`interact/fill-type.ts`).

## Decision

**Parsers report `UiNode.secure` (`adapters/types.ts`); absent is unknown.**
- uiautomator: the `password` attribute (`"true"`/`"false"` on every node of the API 33 dump), read on text inputs only.
- WDA: the type — `SecureTextField` true, `TextField`/`TextView` false.
- idb, on a `TextField`/`TextView` only: `traits` naming `SecureTextField` or `subrole` `AXSecureTextField` true (idb
  types a secure field `TextField`); one whose traits were printed and say neither false.
- Unknown: every other role, WDA's `SearchField` (an input; its type names no masking — the A116 amendment), a source
  or dump that does not print it.
- Pinned on the lab's form-basic and form-prefilled captures, all three sources: the PIN true, the four others false
  (tests/adapters/secure-field.test.ts).

**The re-read is skipped only for a value typed without `clear` into an EMPTY input said plain (`secure === false`),
named by a sole `id` selector (`ui-tree/selectors.ts#soleIdOf`), on an adapter whose typing may arrive late
(`DeviceAdapter.typingDelivery` not `on-return`: Android).** That is the one case where nothing it feeds can change
the verdict:
- no masked count is asked — a plain field's read-back is compared by content;
- an `id` keeps matching through typing, so the twin fallback (which the skip leaves off: `screenBeforeTyping` is
  `null`) is never needed; a label, hint or value selector may stop matching once the field's text changes, so those
  keep the re-read;
- the field read empty before the tap, and the empty prior is taken as is;
- the other inputs `whereTyped` compares are read off the resolution's tree, keyed by rect. A layout that moves on
  focus (keyboard avoidance) then reads every one of them gone, `unproven`. That proof gates only the dropped tail's
  retype (docs/adr/0023-fill-types-a-dropped-tail-again.md), which only an `on-return` adapter does: so **iOS keeps the
  re-read** (pinned: tests/interact/fill.test.ts "kept on-return: a layout that moves on focus…" — rects up 100 on
  focus, the first typing keeping 3 of 9: "landed, retyped [6]" with the re-read, "typed 9 characters but the field
  shows 3" without), and Android, which never retypes a tail, loses nothing.

Everything else is read as before: a masked pre-read, a secure field, an unknown one, any selector but a sole `id`,
`clear`, iOS. `screenBeforeTyping` is NOT seeded from the pre-tap tree: a field's own clear button appearing on focus
changes that screen's identity (docs/bugs/2026-10-09-ios-fill-screen-changed-from-fields-own-clear-button.md). The
pre-tap tree only WORDS a field lost after typing: compared with the screen it was resolved on, `screen-changed` (a
code box that navigates on its last digit) or `unmatched`; the twin fallback stays off.

**A field said plain that reads as bullets FAILS unless it shows exactly the typed length.** Where the re-read was
skipped, what the field held after focus was never read, so the length rule's `held + typed` would start from 0: five
autofilled bullets and two dropped keys of `password` (5 + 6 = 11 ≥ 8) would pass. Instead any other length is a
mismatch whose error says the field masks though its source said plain, and to retry with `clear: true`.

The 350 ms focus delay stays.

## Why it is safe (priority 1 first)

- The skip adds no way for a fill to pass that the re-read would have failed, except the residual (R1) below. A plain
  read-back is compared to the value from fresh reads of the field found by its id, as before (the pre-typing count
  is not part of that comparison). A masked read-back passes only at exactly the typed length — the one reading that
  needs no count. A dropped tail is never retyped on Android, so `whereTyped` decides nothing there. See the D64
  amendment below.
- A wrong `false` (a source that says plain of a field that masks) turns the masked-append warning the re-read would
  have given into a failure — fail-safe, except (R1).

## Costs accepted

- (C1) A plain field that INSERTS text on focus (a `+421 ` prefix) and takes none of the typing is reported as a
  length mismatch, not as "the field did not change" (`shownBeforeTyping` was the empty pre-tap reading). Every key
  landing still passes (`includes`), with a ⚠ line since D64b-3. See the D64 and D64b-3 amendments below.
- (C2) An autofilled field said plain fails where the re-read would have passed it with the masked-append warning.

## Residual

- (R1) A source that WRONGLY says plain of a masking field (a Compose field with a custom `VisualTransformation`
  dumps `password="false"`), an autofill of N bullets on focus, and exactly N dropped keys: the field shows the typed
  length and the fill passes silently, where the re-read (held N, so `N + typed` expected) would have failed it. No
  read-back can tell it apart: bullets carry no content. Accepted: it needs a wrong source word, an autofill and a
  coincidental drop count at once. Pinned as such: tests/interact/fill.test.ts "accepted residual (R1)…".
- React Native's `secureTextEntry` on iOS: unmeasured on WDA and idb — no captured fixture holds an RN secure field —
  so whether either source names it secure is unknown. It concerns only the parsers' word, not the skip: iOS keeps the
  re-read whatever the word. On Android an RN secure `TextInput` dumps as an `EditText`; its `password` attribute is
  likewise unmeasured, and a `false` there would meet the bullets rule above.

## Measured

2026-10-31, the `averi_lab` AVD (Android 13, API 33), `scripts/perf/baseline.ts --platform android --scenarios
fill,fill-20 --repeat 5`, main (`429da60d`) against this branch (`f8eb77b5`), wall clock median [min–max]:

| scenario | main | branch | saved |
| --- | --- | --- | --- |
| `fill` (form-basic name, `Jan`) | 11735 ms [11609–12104], 4 dumps | 9322 ms [9009–9469], 3 dumps | 2413 ms (21 %) |
| `fill-20` (the same field, 20 characters) | 17363 ms [16221–17638], 4 dumps | 15153 ms [14241–15179], 3 dumps | 2210 ms (13 %) |

The saving is the one `uiautomator dump` (≈ 2.3–2.5 s); everything else (taps, typing, sleeps) is the same.

`scripts/truth/live.ts --serial emulator-5554` (the `forms` group, uiautomator), main against branch: 32 cases each,
27 ok, 2 LOUD, 0 mismatches, 3 skipped — every verdict and every reply line the same, the skip path's b1, b2, b5 and
the kept path's b6, p5, p6 included. b1d and b7 are LOUD on both (`adb shell input text` refuses `Š` and `’`: not this
change); kf1–kf3 skipped on both (the keyboard docked).

## Gain

One tree read saved per Android fill into an empty plain field named by id, ≈ 2.3 s per such fill. None on iOS.

## Amendment: the gate's clauses from their owners, the failure from the landing (2026-11-01, A2)

The gate (`interact/fill.ts`, `skipped`) asks its clauses of their owners: whether the field can hold bullets to count
from is `interact/fill-landing.ts#needsHeldCount`, whether the adapter retypes a tail `interact/fill-type.ts#retypesTail`
(ADR 0023's retype condition); the empty value, `clear` and the sole id stay fill.ts's own. Its premise is unchanged:
the post-focus re-read is never made for a non-empty plain field (until A107 and A125, the amendments below: by any
selector but a sole `id` it is).

A skipped fill tells the typing its held count is `'unread'` (fill-landing.ts#Expectation) instead of fill.ts
overriding the typing's outcome. The landing rule then says `said-plain` for a masked reading longer than typed —
final, the poll stops on it as it stopped on the landed reading fill.ts overrode — and `differenceOf` builds
`masked-said-plain` for it and for a shorter one, which still polls the whole budget (its keys may be late). Timing
and every reply are unchanged (pinned: tests/interact/fill.test.ts counts the tree reads of both).

## Amendment: the residuals numbered, and the secure field iOS clears (2026-11-01, D31)

The live golden's KNOWN (scripts/truth/live-known.ts) files a forms case by a decision's numbered residual, as it files
a visibility case; this ADR's are numbered below. "Residual" above stands as written: (R1) is residual 1; the React
Native secure field is no residual — unmeasured, it concerns the parsers' word only.

Residual 2 is the lab's p5 (`live.ts`, form-prefilled): a fill without `clear` of `1` into the secure PIN that holds
`2580`. iOS clears a secure field when typing resumes in it, so the field holds `1`, not `25801`. iOS keeps the
post-focus re-read (Decision): it read 4 bullets after focus, the length rule expects 5, the field shows 1, and the
fill fails saying so — `typed 1 character but the field shows 1 (masked field — compared by length; it held 4 after
focus)`. LOUD under idb and WDA in every iOS forms run (docs/truth/live-ios-2026-10-18-visibility.md; D40's
docs/truth/live-records/ios-forms-d40-1.json). What iOS clears no typing can keep; the remedy is the whole value with
`clear: true` (p6, ok).

## Amendment: a focus-inserted prefix that holds the value passes (2026-11-03, D64, docs only)

**Context.** D64's analysis (2026-11-03; ADR 0034's residual 8 B). Where the re-read is skipped, the field's text when
typing began is the pre-tap reading of the empty field, `''` (`interact/fill.ts`, `shownBeforeTyping`), and the typing
is told so (`before: ''`, `held: 'unread'`). A plain field that inserts text on focus and takes none of the keys reads
only that text. "Why it is safe" and (C1) hold where that text does not hold the value — tests/interact/fill.test.ts
pins (C1) with `903123456` after an inserted `+421 `, a length mismatch. Where it does hold it, the reading passes: the
earlier text is `''`, so the whole reading is the typing (fill-landing.ts#showsExactly; ADR 0034's D64 amendment), and
`+421 ` holds a typed `421`. The re-read would have read `+421 ` as `before` and failed the same reading as "did not
change" (ADR 0034's D63 amendment). So the skip adds a second way to pass that the re-read would have failed, beside
(R1). uiautomator only: iOS keeps the re-read, so idb and wda never skip.

**Corrections.** "Why it is safe", its first bullet: the skip adds a second way for a fill to pass that the re-read
would have failed, beside (R1) — a prefix inserted on focus that holds the value passes with none of the typing
landed (residual 3 below). (C1): a plain field that inserts text on focus and takes none of the typing is worded as a
length mismatch only where the inserted text does not hold the value; one that holds it passes with no key landed
(residual 3 below).

**Decision.** No code change. The landing rule takes a `before` of `''` at its word — an eager formatter can turn a
typed `421` into `+421 ` from a truly empty field, and that reading has landed — so a fix, if one is needed, is the
gate's (fill.ts), not the landing's. Accepted as residual 3 below and pinned as today's behaviour:
tests/interact/fill.test.ts "accepted residual 3 (ADR 0028's D64 amendment)…", and fill-landing.test.ts's residual 8
(B). Follow-up: backlog row D64b, which waits for a measurement — a lab field that inserts a prefix on focus while
empty, and two Android cases: every key landing (ok today) and none (the false Filled).

**Consequences.**
- A fill into an empty plain field by sole id on Android, whose field inserts on focus a text that holds the typed
  value and takes none of the keys, replies Filled, verified. No lab field does so (Forms.kt, Forms.swift and the RN
  app's focus hooks only report focus), and no live record shows it; real apps insert a dial code on focus, but one
  that also refuses every key has not been seen.
- D64b's options, with their costs: re-read always (+1 dump, about 2.3–2.5 s on every skipped fill: this ADR's gain
  given back; about 2.0 s with the read replacing the 350 ms focus delay, unmeasured whether `uiautomator dump`'s idle
  wait covers the keyboard), or land such a reading with a caveat line that the field's text after focus was not read
  (no device cost; a new fill fact across four modules).
- (C1)'s other half is unchanged: an inserted prefix that does not hold the value, no key landed, is still worded as a
  length mismatch.

Residuals, stated: residual 3 below. Wider, on every source and not D64's: a NON-empty plain field's `before` is its
pre-tap reading, never re-read (fill.ts), so a field that inserts on focus a prefix holding the value has the same hole
there; noted for D64b.

## Amendment: the said-plain landing carries its difference (2026-11-05, A9)

`landingOf`'s `said-plain` now holds `differs: { kind: 'masked-said-plain' }` (fill-landing.ts#Landing) and fill-type.ts
fails with it, still before `reportDroppedTail`; a shorter masked reading gets the same difference from `readingOf`'s
miss. A2's amendment above names `differenceOf`, now private. Timing and every reply are unchanged.

## Amendment: text around the value, the re-read skipped, is said (2026-11-05, D64b-3)

**Context.** D64b-2's measurement (2026-11-05), on emulator-5554 (averi_lab, API 33) at main 5e54f9e1, three runs each, the same bytes
every run:
- fp1 (keys land): ok, `Filled id:"lab.form-focus-prefix.dialLands" (3 characters)`;
- fp2 (keys refused): MISMATCH `fill-claim`, known as residual 3, `Filled id:"lab.form-focus-prefix.dialRefuses" (3
  characters)`, the app holding `+421 `;
- a `uiautomator dump` costs a median 1985 ms right after the tap, 1972 ms after the tap and 350 ms, 1979 ms settled.

**Decision: B3b, not B1c.** B1c (always re-read, the read replacing the 350 ms focus delay) nets about +1.6 s, about +23 %
on a 7245 ms skipped fill (form-basic), every skipped fill paying it for a field no real app has been seen to be. The
row's condition, "B1c only if the dump is far cheaper", fails: the dump is as dear at every moment measured. B3b costs
no device call, no sleep and no change of order.

Where the re-read was skipped (`held: 'unread'`, which fill.ts sets on that one condition and `said-plain` reads too)
and a reading lands holding the value among other text, the closed answer says so:
`fill-landing.ts#Landing`'s `landed` carries `focusUnread: { shows }`, no new question beside `readingOf`. fill-type.ts
hands it on, `FillResult.focusUnread`, `judgeFill`'s caveat `focus-unread`, fill-text.ts's words, the head still Filled,
on both media:

    ⚠ the field shows 8 characters for the 3 typed, and its text after focus was not read, so that text may not all come from these keys (a field can insert text on focus): check its value with ui_snapshot

The number is what the read that landed saw, fp1's 8 in all its three runs here, no fixed property of the field: the poll
stops at the first landing (`pollValue`, older than this amendment), so keys arriving after a read could leave fp1 landing
on the prefix alone and saying 4 (inferred, not seen).

Lengths only: a fill's sentences never carry the field's text, which may be a credential (fill-text.ts). A caveat and no
reason, so not "NOT verified": the same reading is what a field that takes the keys after its prefix shows (fp1), or a
field that adds a mark of its own to a truly empty one, and the tree cannot tell them apart.

What keeps its bytes, no `focusUnread`:
- a reading exactly the value, the common path;
- a masked reading, which lands at the typed length alone (`said-plain` takes every other): no text beside the value;
- a `reformatted` landing: it holds the typed characters and separators alone, and the aside already says what the field
  shows. An inserted text would have to be the value with separators, the shape of the exact reading below;
- the `placeholder` kind; every fill whose re-read ran; every clear fill (no skip); iOS, which never skips.

**Consequences.**
- fp2 now replies Filled with the ⚠ line. Its judge (`refusedOnFocus`, scripts/truth/live-forms.ts) takes that, under uiautomator alone,
  as an honest hedge: ok, counted under this residual (`LiveVerdict.accepted`, as the carousel's hedged maxSwipes), and
  the case is struck off live-known.ts. A plain Filled over `+421 `, or a hedge from idb or wda, is a MISMATCH `fill-claim`
  nothing files: the judge is stricter than the KNOWN entry was.
- fp1's reading gets the same line, true of it: the text before the keys is the field's. `holds` asks the model, as ever.
- Device reading: the Android parser trims attribute values (fast-xml-parser's default), so `+421 ` is read as `+421`
  and fp2's line says 4 characters where the app holds 5 (pinned in tests/adapters/android.test.ts). Not this amendment's
  to change: the line says what averi read, and `ui_snapshot` reads through the same parser. The trim also silences the
  line: a typed `+421` into a field that inserted `+421 ` and refused every key reads as exactly the value, so it replies a
  plain Filled while the app holds 5 characters (residual 3; the trim's own false failures are backlog D72). Since D72
  (ADR 0034's D72 amendment) the parser keeps a value's outer spaces: fp2's line says 5, and the typed `+421` gets it.
- A field that adds a mark to a truly empty field (`50%` for `50`, `+421903123456` for `421903123456`) gets the line too on
  Android, a caveat true of it, at no cost to the fill.

**Left open, stated.** Residual 3 as restated below. The wider sibling stays a named residual, not covered here: on every
source, a NON-empty plain field's `before` is its pre-tap reading, never re-read (fill.ts), so a field that inserts on
focus a text holding the value has the same hole, and no caveat, since `held` is not `'unread'` there. iOS: the owner's
batch (rebuild the lab app, fp1 and fp2 three times, a forms regression) is still to be read; no change is expected, as
the re-read runs there.

## Amendment: the read after focus one table, the field's reads one module (2026-11-11, A28)

Architecture review 2026-11-11 (docs/architecture-reviews/2026-11-11-ten-agent-review.html, card 10; backlog A28). No
behaviour, timing or wording changed: the same reads at the same moments, in the same number.

- **The read after the focus tap is one pure table**, `interact/fill-landing.ts#postFocusReadOf`, from the value,
  `clear`, the field as resolved, a sole `id` and `retypesTail`, answering what fill.ts needs: `reads` (the field is
  read after the tap) and `count`, where the masked rule's count comes from (`HeldFrom`: `after-focus`, `before-tap`,
  or `unread` — the skip; absent when nothing is typed). Until A28 fill.ts decided it in four places: this ADR's gate,
  the masked count's re-read, a clear alone's re-read (inside the clear branch), and the `held` it handed the typing.
  The gate is the table's `unread` row, its clauses unchanged (`needsHeldCount`, the sole id, `retypesTail`, no
  `clear`, a value); the decision above stands as written, only the place it is written moved. fill.ts reads the
  answer's fields and switches on no kind of its own. The table is pinned row by row in
  tests/interact/fill-landing.test.ts.
- **The held count is fill-landing.ts's** (`heldCountOf(from, held)`, beside `needsHeldCount`), which finishes A2: the
  bullets-only count the masked rule starts from (`Expectation.held`, `'unread'` on the skipped row) and the
  masked-append warning (bullets seen `after-focus`) were derived in fill.ts, inputs of the landing rule outside the
  landing module. fill.ts performs the read the table names and passes the count on; a fill that types nothing gets no
  count at all.
- **The field's reads are one module**, `interact/fill-refetch.ts` (`fieldRefetch`: `read`, `typingStarts`,
  `lastTree`): the selector first, else `sameField`'s twin under the screen guard (`TwinGuard` — before typing freely;
  after it only on the pre-typing read's screen; never when typing began with no read), else why it was lost
  (`findAgain`, pure, one switch over the guard's phase; the screen the field was resolved on words a `lost` on the
  skipped row, as before). Each read
  answers the node or the why (`fill-facts.ts#FieldRead`). `FieldIo.read` (fill-type.ts, ADR 0023) answers the same,
  so the typing's `unread` carries the last read's `lost`, and fill.ts's mutable `lostOnLastRead`, which the read-back
  read off the closure while the clear got `{ lost }` explicitly, is gone. What a node shows is
  `fill-facts.ts#shownText` (an input's null is ""), one rule for fill.ts and the typing; it takes the matched node's
  input-ness as the boolean `Expectation.isInput` already is, so the typing's reading cannot follow a re-read node's
  role.
- **The adapter tests fill through fillField** (the Android parser's D72/D71/D64b-3 cases, in
  tests/adapters/android-tree-dialect.test.ts since A27,
  ios-tree-source.test.ts's D51 mask): they no longer re-wire fill.ts's glue by hand (`FieldIo`, `clearStep`,
  `landingOf`'s `Expectation`), so a fault in the glue fails them. The Android dump says `password="false"` as
  uiautomator does, so a sole `id` skips the re-read there as on a device.

Proof: unit tests only — the golden replay never types (Changed 0 by construction); every existing fill test kept green,
unchanged but for fill-type.test.ts's scripted reads now answering a node, and one test there split in two: "a field
whose text is withheld (or not found) on two reads running is unread" became "a field not found on two reads running is
unread, said why (`lost`)" and "a non-input that withholds its text on two reads running is unread, no `lost`". Two
tests were added there: "A28: `lost` is the LAST read's" (lost then withheld is no `lost`; withheld then lost is) and
"an input whose value is null reads empty, not withheld" (fill-facts.ts#shownText through the poll). New:
tests/interact/fill-refetch.test.ts, and fill-landing.test.ts's `postFocusReadOf` and `heldCountOf` tables.
fill-refetch.ts joins the mutation scope's core group (ADR 0038).

Mutation: the full cold core group run is recorded at merge, on main, in the `docs: A28 done` commit. This branch ran
the fill modules narrowed and cold (other agents' runs overlapping, load 50–64): fill-refetch 100 % (floor 98),
fill-landing 98.83 % alone (floor 95 → 96), fill-type 93.83 % (floor 91), fill-reformat 94.80 % alone (floor 92),
fill-verdict 99.35 % (floor 97). A module's narrowed figure moves with the tests that share its run: fill-landing
scored 99.52 % and fill-reformat 97.98 % with all five fill modules' tests in one run, figures their floors do not rest
on (scripts/mutation/scope.json). A forms A/B on a device, which the review card
recommends for FK2, is not run here.

## Amendment: the twin follows the field until typing starts (2026-12-01, A88)

Audit 2026-12-01 (docs/architecture-reviews/2026-12-01-ten-agent-audit.md, B-29 #1; backlog A88). A field that
keyboard avoidance moves on focus, named by a `value:` or `text:` selector, was reported "could not be found again" on
a fill that landed: once typing (or a clear's delete) changed its text the selector stopped matching, and `sameField`
looked for the twin at the pre-tap rect.

- **What the read after focus feeds, one more thing:** besides the count, the screen of the twin's guard and the rest
  listed under Context, the field it finds is now the identity the twin fallback looks for. `fieldRefetch` follows the
  newest field a read finds before typing (the node chosen at focus until one does) and freezes it when typing starts;
  a read that loses the field keeps the identity it had.
- **The gate is unaffected.** The skipped row is a sole `id` selector, which keeps matching through typing, and with no
  read before typing the twin is off (`typing-unread`): the identity it would have fed is never asked there.
- **Not covered:** a value typed after a clear. That row of `postFocusReadOf` reads nothing after focus (the clear
  counts off the pre-tap read), so no read finds the moved field before its value changes, and the read-back stays
  `lost`. A field moved by the delete itself, or once typing started, is not followed either. The first sentence closed
  by A107 (the amendment below): that row reads after focus unless the selector is a sole `id`.

Proof: unit tests — tests/interact/fill-refetch.test.ts ("the identity follows the field until typing starts"), and
fill.test.ts's "a field that MOVED on focus" cases (a placeholder `text:` selector typed without a clear, and a clear
alone, now verified; a value after a clear still `lost` — verified since A107, the amendment below). The golden replay
never types: Changed 0.

## Amendment: a search field is an input, of unknown masking (2026-12-02, A116)

WDA types a search bar's field `SearchField` (mp-native's Account Detail,
tests/fixtures/wda-capture-account-detail-bar-shown.json), and adapters/ios-node.ts#IOS_ROLE_MAP now reads it
`textfield`, as idb's `TextField` for the same field already was (tests/fixtures/idb-modal-listed-before-content.json).
Its type names no masking, so `secure` stays absent: unknown, never plain. The gate's skipped row needs `secure ===
false` on Android, so it is never taken for a search field; the Decision's "Unknown" line says so. Proof:
tests/interact/fill.test.ts ("clear + value on WDA's empty search field"), tests/adapters/ios-tree-source.test.ts (the
`SearchField` row, through both parsers). Golden: Changed 0.

## Amendment: a value typed after a clear is read after focus, unless by a sole id (2026-12-02, A107)

From A88's loop (backlog A107). A value typed after a clear (`clear: true`) into a field keyboard avoidance moved on
focus, named by a `value:` or `text:` selector, still read "Typed … NOT verified: could not be found again": that row
of `interact/fill-landing.ts#postFocusReadOf` read nothing after focus, so the clear counted its deletes off the pre-tap
node, its first read (after the deletes) no longer matched the selector, and the twin fallback looked for the field at
the pre-tap rect.

- **The table's typed-with-clear row splits on the selector.** A sole `id` (ui-tree/selectors.ts#soleIdOf) keeps
  matching while the clear and the typing change the text: no read, as before. Any other selector reads the field
  after the tap, before the clear: the field found there is the identity the twin fallback follows (A88's amendment),
  the screen it is read on guards the twin after typing, and the clear counts its deletes off what the field holds
  after focus (an autofill on focus is deleted too, where the pre-tap count would have left it).
- **The count stays `before-tap`, on both rows.** With clear the masked rule compares a reading to the typed length
  alone, so no count is asked; `before-tap` keeps the masked-append warning off, the clear having deleted what the
  field held.
- **Cost.** One tree read per fill of a value after a clear by any selector but a sole `id` (`label:`, `text:`,
  `value:`, `role:`, an `id` with anything else); none on any other row, none with a sole `id`. Counted in
  tests/interact/fill.test.ts ("a value after a clear: …", the device calls between the focus tap and the typing): an
  empty field by a label goes from no read to one; a field holding text from delete, read to read, delete, read; by a
  sole `id`, unchanged. On Android one read is one `uiautomator dump`, ≈ 2.0–2.5 s: a median 1985 ms right after the
  tap (D64b-3's Context, above), 2.3–2.5 s in the fill scenarios' saving (Measured, above); on iOS one WebDriverAgent
  or idb tree read, not measured here.
- **A field holding plain text, typed without a clear, stays as it was:** that row reads nothing after focus (an append
  is judged by where the value lies, never by a count), so nothing is read before typing, the twin guard is
  `typing-unread` and the twin is off: by a `value:` or `text:` selector the field, moved or not, is not found again
  once the typing changes its text, and the fill is never verified (fill.test.ts's "the identity fallback is not asked
  after typing when nothing was read before it", renamed in A125 when it flipped). Not this row's change: backlog A125,
  closed by the A125 amendment below.

Proof: unit tests — tests/interact/fill.test.ts's "a field that MOVED on focus" case of a value after a clear by its
old value flips from `lost` to landed (cleared 2), a sole `id` beside it stays landed with no read, and the read-cost
cases above; fill-landing.test.ts's `postFocusReadOf` table, the typed-with-clear rows by a sole `id` and not. The
golden replay never types: Changed 0. iOS forms A/B on a device are not run here (no simulator in this sandbox): the
release's Gate C idb and WDA forms blocks cover them.

## Amendment: a value typed onto plain text is read after focus, unless by a sole id (2026-12-02, A125)

From A107's loop (backlog A125). A value typed without a clear into a field holding plain text, named by a `value:` or
`text:` selector, was never verified, moved on focus or not: that row of `interact/fill-landing.ts#postFocusReadOf`
read nothing after focus, so the twin guard was `typing-unread`, the twin fallback was off, and once the typing
changed the text the selector matched the read-back read `lost` (`unmatched`). The same split as A107's:

- **The table's plain-content row splits on the selector.** A sole `id` keeps matching while the typing changes the
  text: no read, as before. Any other selector reads the field after the tap: the field found there is the identity
  the twin fallback follows (A88's amendment), and the screen it is read on guards the twin after typing (and is the
  screen `whereTyped`'s other inputs are taken from, as on every row that reads).
- **The count and the earlier text stay `before-tap`.** The masked count and the text the typing is judged after
  (`Expectation.before`) are the field's as resolved before the tap, by any selector (`interact/fill.ts#fillField`,
  the field the typing starts from: the read after focus only where the count is `after-focus`, after a clear the
  clear's last read). So a fill by a `label:` that reads after focus gets the verdict and the wording a sole `id` gets
  from the field's text; what focus changed in it is not newly judged. `HeldFrom` says so.
- **Not a sole `id`'s verdict in every case: `whereTyped`.** The read's screen is the one `whereTyped`
  (interact/fill-type.ts) takes the other inputs from, keyed by rect, with the field's own key from the same tree;
  with no read they come from the resolution's tree. That proof gates only the dropped tail's retype on an adapter
  that types one again (iOS, `on-return`) and the `elsewhere` wording. So on iOS, with a layout moved on focus, a fill
  by a `label:` can have its dropped tail typed again and land where the same fill by a sole `id` stays `unproven` and
  fails as a mismatch (tests/interact/fill.test.ts's "on-return, plain text, a layout that moves on focus" cases). The
  read is the truer one; the sole `id` row keeps its saving (the gate) and that cost, as before A125.
- **Cost.** One tree read per fill of a value onto plain text without a clear by any selector but a sole `id`; none
  with a sole `id`, none on any other row. Counted in tests/interact/fill.test.ts ("a value typed onto plain text: …",
  the device calls between the focus tap and the typing: by a label or a value selector, no read to one; by a sole
  `id`, none). On Android one read is one `uiautomator dump`, ≈ 2.0–2.5 s (A107's amendment, above); on iOS one
  WebDriverAgent or idb tree read, not measured here.

Proof: unit tests — tests/interact/fill.test.ts's "the identity fallback is asked after typing onto plain text by a
value selector" flips from `lost` to landed (it pinned the hole as "the identity fallback is not asked after typing
when nothing was read before it"); "a field that MOVED on focus"'s case of a value typed onto plain text without a
clear by its old value, verified; "typed onto plain text that focus …" (a field reformatted or masked on focus whose
typing never lands: the reply by a `label:` is the one by a sole `id`); "on-return, plain text, a layout that moves on
focus" (by a sole `id` a mismatch, by a `label:` landed with the tail typed again: the `whereTyped` bullet); the
read-cost cases above; fill-landing.test.ts's `postFocusReadOf` table, the plain-content rows by a sole `id` and not.
The golden replay never types: Changed 0. iOS forms A/B on a device are not run here (no simulator in this sandbox):
the release's Gate C idb and WDA forms blocks cover them.

## Amendment: the 350 ms after the focus tap stay (2026-12-26, A259)

Asked whether 200 ms would do. For the keys, yes: typed through averi's adapters into plain, secure and self-formatting
fields, the keyboard down and already up, none was lost, doubled or misplaced in 300 trials after 200 ms, nor in 300
after 100, over API 33, API 37 and iOS (docs/truth/live-records/android-measure/a259-api33 and a259-api37,
ios-measure/a259). The wait is not for the keys alone:

- **The read after focus**, which most fills on iOS make. An app that fills or clears a masked field 200 to 350 ms after
  the focus would be read too early: two characters inserted and two keys dropped then pass by length, where 350 ms sees
  it (reproduced on a fake). How late an app does that is the app's own, so no lab run can bound it. The frames of that
  read may be of a layout a rising keyboard still moves, too; not measured.
- **A dismissal after an empty fill** (`value: ''`, no `clear`): nothing but this wait lies between the tap and the
  question whether a keyboard is up. At 200 ms it can be answered no, and the keyboard then comes up.
- **A wipe ahead** would need the 350 ms in any case (ADR 0030, amendment A247).

Used only where the keys follow the tap at once, 200 ms would serve Android's fills by a sole `id`, 150 ms of about
5.3 s, and few of iOS's. Not worth a second constant.

## Amendment: the selector's match must be able to be the field (2026-12-26)

Every re-read took whatever node the selector matched. A heading that repeats the field's text or hint (`text:"Email"`)
is the only match left once that text changes, and its missing value was read as an empty field: a clear cut short was
said done, and a value that had landed was failed, with `clear` after typing it twice. `fill-refetch.ts#canBeField` now
drops a match before the ambiguity rule unless its role is the chosen node's, an input's (a search button that becomes
a field on focus), or both are `container` or `other`. With none left, the twin or its why answers as before. A secure
or plain toggle keeps the role `textfield` on every source, and the iOS source is chosen once a session, so neither
loses the field. Residuals: a field first read as plain text is still taken from a heading of the same role; and the
role check applies to a match by `id` too, so a non-input that on focus becomes another role that is no input (a
`button` turned `container`) is now lost, where it was found.

## Residuals accepted

1. **A source that wrongly says plain of a masking field**, an autofill of N bullets on focus and exactly N dropped
   keys: the fill passes silently ((R1) above).
2. **iOS clears a secure field when typing resumes.** A no-clear fill into a prefilled secure field leaves only what
   was typed; the read-back's length rule fails it and averi says so (LOUD, the amendment above). Filed in
   live-known.ts as `ios idb|wda p5` (`loud-changed` on `refused`).
3. **A prefix inserted on focus that holds the value passes the skipped re-read** (the D64 amendment, restated by
   D64b-3's): on Android, an empty plain field by sole id that shows `+421 ` once focused and takes none of a typed `421`
   replies Filled — the re-read would have read `+421 ` first and failed it as "did not change" — now with a ⚠ line that
   its text after focus was not read (measured: live cases fp1, fp2). Silent only where the inserted text IS the value as
   read, exactly or with separators (`421`, `4 21`): no reading tells that from the typing. (Until D72 also with outer
   spaces the dump's parser trimmed — `+421 ` for a typed `+421`, the app holding 5 characters; since ADR 0034's D72
   amendment the reading keeps them, so that case gets the ⚠ line, pinned in tests/adapters/android.test.ts.) Filed by
   fp2's judge (`FOCUS_UNREAD_HEDGE`), no more in live-known.ts.
