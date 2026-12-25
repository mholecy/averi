# 30. A read is handed on only as a first sample or a positive verdict

Status: accepted 2026-10-31 (performance backlog row D3, docs/plans/2026-10-30-performance-backlog.md, "Next (decided
2026-10-31 …)"; the orchestrator's decision on the owner's standing: fast AND stable — acting on a stale or still-moving
tree is unacceptable). Implemented on `perf/d3-read-handoff`: `844076de`
(the hand-off, `pollTree`'s first round, the settle's first sample), `a77c1451` (the asserts), `9461eee8` (the engine,
the `verify` leg, ARCHITECTURE.md §8), `8a76f5c5` (review: one `watching` helper, `detects`' options); measured on
the lab emulator (below).
Amended 2026-12-01 (A84, the orchestrator on the owner's delegation): the optional tap's probe produces and takes
through `forVerdict`; `branch:` produces — see "Amendment: A84" below.
Amended 2026-12-02 (A118: residual R3 stated; no behaviour change) — see "Residual accepted" below.
Amended 2026-12-25 (A247): a verdict leaves the read kept — see "Amendment: A247" below.
Amended 2026-12-25 (A249): on Android a fill and a scroll_until offer their last read to a settle only — see "Amendment: A249".
Amended 2026-12-25 (A250): pixel asserts share a settled frame — see "Amendment: A250" below.

## Context

- One `uiautomator dump` costs 2.2–2.5 s on Android (D0: 87 % of a tap, 86 % of a cold `ensure_state`). Within one
  tool call the engine reads the tree again where nothing has happened since the last read. D0's cold ensure: the
  rung's closing `wait:` read `yes` at 8511 ms, then the ladder's re-detect read the same screen at 10732 ms.
- The same shape: an assert after an assert (each `Verifier` assert polls from a fresh read), a tap after a `wait:`
  (the settle's first read is the screen the wait just read), the first element assert of a `verify` leg after the
  state's detect answered `yes`.
- A transparent cache under `uiTree` was rejected. It would answer the settle's SECOND read too, and two reads of one
  snapshot agree by construction: `resolveSettled`'s "same rect on two consecutive reads" would pass on an element
  still moving. The same for an absence: an old tree without the element says nothing about now.

## Decision

**A read is handed on only as a first sample or a positive verdict — never as a stability proof, a pixel locator or
an absence.** (Amended, A250: a pixel assert may locate its element on a handed tree, but only together with the frame
captured against that tree, and only to pass.) `ui-tree/read-handoff.ts#ReadHandOff` keeps the last read; a poll asks
for it by name, once.

- **Eligible read**, all of: taken inside a PRODUCER (`ReadHandOff.producing`: the engine's detect probe, a `wait:`
  step, every `Verifier` assert — amended, A84: the optional tap's presence probe and `branch:`'s arm poll too); no
  action since the read STARTED; at most `HANDOFF_MAX_AGE_MS` (1 s) since it ENDED
  when taken. Any read outside a producer, and any failed read, empties the slot: what is kept is the last read or
  nothing (amended, A249: on Android a fill's or a scroll_until's last read may be offered to a settle).
- **Actions**: the adapter is wrapped (`ReadHandOff.watch`, a Proxy) and every DeviceAdapter member is classified in
  `ADAPTER_SURFACE`, an exhaustive `Record<keyof DeviceAdapter, …>` — a new member fails to compile until classified.
  `uiTree` is the kept read; `screenshot`, `viewport`, `focusedWindow`, `keyboard` (its oracle's queries), `logs`,
  `isAppRunning` are reads that leave it standing (amended, A250: `screenshot` and `capture` are classed `frame`; they
  leave the kept read standing too, and are reported as the last capture); `install`, `launch`, `terminate`,
  `openDeepLink`, `tap`, `longPress`, `swipe`, `typeText`, `clearText`, `pressKey`, `dispose` — and any method the
  interface does not declare — bump an epoch before and after they run.
- **One-shot** (amended, A84, A247 and A249: a verdict takes through `forVerdict`, which leaves the slot, a settle
  through `forSettle`; with a wipe ahead the re-detect and the element assert still use `take`): `take` empties the slot
  whatever it returns. The keyboard guard's re-look inside the same tap and the late read of a run of one both read fresh.
- **`pollTree(opts.first)`**: the handed tree is round zero. Only a value ends the poll on it, and the verifier hands
  it no miss and no final miss of a handed round, so only a pass ends the poll there
  (`verify/poll-verdict.ts#pollVerdicts`). A miss, `Undecided` or a predicate's throw is discarded; `treesRead`,
  `lastTree` and `undecidedTree` count fresh reads only; the deadline is not checked, so at least one fresh read always follows; that read starts
  as if the handed read had been this poll's previous round (`pauseAfterRead` of its duration, less what has passed
  since it ended, ADR 0029). A predicate that keeps a tally across rounds is told `handedOn` and keeps the handed
  round out of it.
- **Takers** (amended, A247: also the ladder's entry detect and a `wait:`, as a `yes` only; A84: a fourth, the optional
  tap's presence probe, as a sighting only):
  1. The ladder's re-detect after a rung (`detects(state.detect, grace)`), as a `yes` only, and only when the
     detect asks no absence (`flow/condition.ts#asksAbsence`, through the states it names). The handed round never
     counts as rendered or bare, so the probe's `no`/`bare`/`unknown` — what the ladder escalates and refuses a wipe
     on — rest on fresh reads.
  2. A `Verifier` element assert (present, with or without `text`/`match`/`error`), as a pass only. Never `absent`,
     `rect`, `color`, `ocr` or `screenshot` (amended, A250: a `color` or `ocr` assert takes the round of an earlier one,
     tree and frame together, as a pass only).
  3. A flow's `tap:` and `fill:` (and a `type_pin` keypad key), as the settle's FIRST sample: `resolveSettled`
     takes the handed rect as the one the first fresh read must match; it is not a sighting, not a run, and never
     the tree returned. So the settle always needs one fresh read that agrees with it.
- **Producers** (amended, A84: also the optional tap's presence probe and `branch:`'s arm poll), so where a taker can
  find one: the detect probe — the entry probe, the second look, the post-rung
  re-detect, the salvage and recovery probes (the entry probe's read → the rung's first tap; a re-detect's `yes` →
  the flow's first tap or, in `verify`, the leg's first element assert) — a `wait:`, an assert. The ladder's final
  wait for the state after the last rung (`waitFor`, an engine poll outside `detects`) is not a producer: a state
  reached only there hands nothing on (amended, A247: it is one).
  The detect probe as a producer is one step beyond the brief's list (a tap after a `wait:`/`assert:`); its read is
  the same kind — a look at a screen with no action since — and its taker is the same first sample.
- **Scope**: one per engine run (`FlowEngine.run`), shared with that run's `assert:` steps; one per `Verifier`; one per
  `verify` leg, shared by its engine run and its asserts (`run/verify.ts`). Never module-level, never across tool
  calls: the agent acts between two calls and nothing here sees it. Not taken (amended, A84: the optional tap's
  presence probe takes, as a sighting only; A247: the entry probe and a `wait:` take, as a `yes` only): the entry
  probe, the second look, the salvage and recovery probes, a `wait:`, a `branch:`, `scroll_until`, the final frame.

## Why it is safe

Each use is one of two things.
- **A positive verdict seen after the last action.** The ladder's detect and an element assert are polls for
  something to be TRUE. A `yes` on a tree read inside a producer, with no action since, is the same evidence the
  producer itself acted on — the `wait:` already returned on it. The fresh read it replaces would have been one more
  sample of the same screen, ~2.3 s later; it could not have made a `yes` truer, only caught a screen that changed
  by itself since (R1). A `no` is never taken: an absence, a miss, a bare tree all read fresh.
- **A first sample whose fresh second read must agree.** The settle proof is two snapshots at one rect. The handed
  snapshot is OLDER than the first read it replaces, so the two are further apart than ADR 0029's argued gap, never
  closer: on Android a dump snapshots after its ~1 s idle wait inside a ~2.3 s call, so the handed snapshot is ≥
  ~1.3 s before the handed read ended and the fresh one ≥ 1 s after the fresh read starts; on idb and WDA the pause
  rule gives the fresh read at least the floor after the handed read ended, plus whatever of either read lies
  between the snapshots. An element that moved in between fails the comparison and needs a second fresh read
  (pinned). The tree the tap acts on is always the fresh one.
- **The tap point is never handed.** The guard's keyboard reading (on iOS the band is in the tree), the judgement's
  screen and the point come off the fresh settled tree, so a keyboard that rose after the handed read is seen.

## Residual accepted

- (R1) A positive verdict is up to ~2.3 s + the 1 s bound older than the fresh read it replaces (Android). A screen
  that changes by itself in that time — a state detected on a splash that then navigates away with no action — is
  reported reached where a fresh read might have seen the next screen. The producer's own `yes` already rested on
  that read; the old fresh re-detect was one more sample, not a proof of persistence.

- (R2) Concurrent tool calls on one device. The hand-off sees only actions through its own run's adapter: an MCP
  `tap` sent while a `verify` or `run_flow` call is running acts on the raw adapter, and the run may then hand on a
  read taken before that tap. This is the race every read-then-act already has between two concurrent calls (the
  run's own fresh read could have been taken just before the other call's tap), widened by at most the 1 s bound plus
  the handed snapshot's age within its read. Calls on one device are not meant to overlap; nothing here serializes
  them.

- (R3) The settle's own blind band. `interact/resolve.ts#resolveSettled` proves the target at one rect on two
  consecutive reads, and the tap follows the second snapshot: a change that lands between that snapshot and the tap
  is not seen. On Android the band is about 0.7 s, from the dump's snapshot to the tap. On a `type_pin` keypad, whose
  keys go about 4.2 s apart, it falls about 3.5–4.2 s after the previous press, so a keypad that re-lays then is
  tapped at its old coordinates. It is base's residual, older than the hand-off and not widened by it: the tap point
  comes off the fresh tree. It holds for every `tap:` and `fill:`, not only a keypad key. Inferred from A105a's
  timings (backlog A105, A118), not measured. ADR 0021 decision 7's residual, motion that outlasts a second of
  silence and is read mid-motion, is the same class on the scroll side.

## Costs accepted

- (C1) (Amended, A247: by a settle, or with a wipe ahead, only.) A handed round that does not decide pays the pause
  before the fresh read where there was none: a 0 ms detect window (the last rung's re-detect) on Android ~150 ms less
  the few ms since the read ended; on idb up to pollMs − the read (~333 ms under the engine's 500). Paid only when the
  rung's last read does not answer the detect.
- (C2) One extra predicate evaluation per handed round (CPU, sub-millisecond on a lab tree).
- (C3) Every adapter call in an engine run, a Verifier and a `verify` leg goes through a Proxy.

## Expected gain

One dump per eligible read on Android, ≈ 2.3 s: cold `ensure_state` (launch, tap, wait, re-detect) 5 → 4 dumps; a
flow `tap:` after a `wait:`/assert/detect 2 → 1 dump; each element assert after an assert, and a `verify` leg's first
element assert after its state's detect. The MCP `tap` tool, a warm ensure and the color assert are unchanged (one
call, no producer before them).

## Device measurement

2026-10-31, averi_lab AVD (Android 13, API 33), native app, `scripts/perf/baseline.ts --platform android --device
emulator-5554 --scenarios ensure-cold,ensure-warm,tap,color --repeat 5`, the branch's base `70c565e9` against
`8a76f5c5`.
Medians, ms [min–max] (host load 4.8–6.2 on the base run, 3.8–4.2 on the branch's):

| scenario | wall before | wall after | Δ wall | uiautomator dumps | dump ms |
|---|---|---|---|---|---|
| ensure_state cold | 14623 [13656–15313] | 12265 [11474–13614] | −2358 | 5.2 → 4.2 | 13018 → 10771 |
| ensure_state warm | 3296 [2815–3537] | 3352 [3228–3378] | +56 | 1 → 1 | 2237 → 2243 |
| tap | 4835 [4729–4980] | 4996 [4742–5014] | +161 | 2 → 2 | 4524 → 4596 |
| color assert | 3451 [3346–3549] | 3595 [3292–3621] | +144 | 1 → 1 | 2319 → 2349 |

- The cold ensure (launch, tap the catalog row, `wait:`, re-detect) loses the re-detect's dump: the rung's closing
  `wait:` read answers it. −2.36 s, the one dump (≈ 2.25 s) and the device calls 14 → 13; one base run and one branch
  run each read once more (16 and 15 calls: a cold launch's first read missed), the same shape on both sides. The
  rung's tap still reads twice: the `launch` before it invalidates the entry probe's read, as designed.
- Warm ensure, the MCP `tap` and the color assert have no producer before them in their call: same device calls, same
  sleeps; their wall moves by the dumps' own spread (+6…+72 ms a dump here).
- No new pause: the cold ensure's sleeps are the same 453 ms (the capture's 300, the tap settle's 150) — no handed
  round missed.
- Host CPU per call rose by 6–60 ms (color 47 → 107 ms); not investigated further — it is not in the wall-clock
  difference, which the dumps explain, and stays under D0's 133 ms per call.

Live golden, `scripts/truth/live.ts --serial emulator-5554 --groups forms` (the `forms` group holds the `run_flow`,
`wait:` and assert cases; the script has no separate flows group), base and branch: 32 cases each, 27 ok, 2 LOUD (b1d,
b7: `adb input text` refuses `Š` and `’`, known), 3 SKIP (kf1–kf3: the keyboard came up docked), 0 mismatches — every
verdict, and every reply line, the same case for case.

Raw runs: the session's `scratchpad/d3-live/` (baseline-base/branch .json and .log, live-base/branch .log).

## Amendment: A84 — the optional tap's presence probe and `branch:`'s arm poll (2026-12-01)

Decided by the orchestrator on the owner's delegation (performance backlog row A84, from the 2026-12-01 audit).

**Context.** An `optional:` tap is a presence probe (`interact/resolve.ts#resolvePresent`, one sighting within
`optionalTimeoutMs`) and then the committed tap (`resolveSettled`, two agreeing reads). The probe was neither a
producer nor a taker, and its read emptied the slot: `wait:` → `optional: [tap]` on a present element read 4 times
(wait 1, probe 1, settle 2) where the wait's read showed the element, and an optional tap as the first step read 3.
A `branch:`'s arm poll was not a producer either: `wait:` → `branch:` → `tap:` read 4. A platform override's tap
(`{android: {tap}}`) now takes the probe's path too (A84's other half, `flow/engine.ts#FlowEngine.platformVariant`),
so without this its present case went from 2 reads to 4.

**Decision.**
- **Producers** gain the optional tap's presence probe (a bare tap, or a platform override's variant for this
  platform) and `branch:`'s arm poll. Both are read-only looks with no action since; the `do:` steps of the chosen
  arm are not inside the poll.
- **Takers** gain the optional tap's presence probe, as a sighting only. A handed round ends the probe only on a
  sighting (`pollTree`'s rule); a miss, `Undecided` or a throw on it is discarded and at least one fresh read
  follows, so "(not present)" always rests on a fresh read.
- **One-shot** gains one stated exception: the probe takes through `ReadHandOff.forVerdict`, which applies `take`'s
  epoch and age checks and leaves the slot as it was. On a handed pass the probe read and sent nothing, so the handed
  read is still the last read when that same step's tap settles, and the settle's own `take` empties it. Any read or
  action in between empties or replaces it as before. Only the optional probe uses it.
- **`branch:` is never a taker.** An arm is chosen only when every earlier arm is `no`, and a `no` on a handed tree
  is an absence on an old tree. The Decision's "Not taken" list keeps `branch:` and drops the `optional:` probe.

**Expected gain** on Android (~2.3 s a dump): `wait:` → optional tap, present, 4 → 2 reads; an optional tap as the
first step, present, 3 → 2; a platform override's optional tap, present, 2 → 2 (it had read 2 through `runStep`) and
absent ~3 → 1; `wait:` → `branch:` → `tap:` 4 → 3. Pinned in tests/flow/read-handoff.test.ts and
tests/ui-tree/read-handoff.test.ts.

**Cost** (since A247 only with a wipe ahead). C1's pause, paid when the handed round misses (`wait:` → an optional tap
whose element is absent, or appears only after the wait's read).

**Residual.** R1 applies to the handed sighting: an interstitial that leaves between the wait's read and the tap is
sighted on the handed read and then not found by the settle — still a skip, worded with the tap's own timeout (the
failure came after finding). Such a skip costs the committed tap's budget (tapTimeoutMs) instead of
`optionalTimeoutMs`, as a fresh sighting that then leaves always did; the handed read widens the window in which the
interstitial can leave by up to its age.

## Amendment: A247 — verdicts share one read (2026-12-25)

From the review of the 2× plan (docs/plans/2026-12-25-perf-2x-review.md). Counted in fakes; no device run yet.

**Element asserts.** The one-shot `take` made every second passing element assert read afresh: N asserts cost ceil(N/2)
reads. The element assert now takes through `forVerdict`, as A84's optional probe does, so the element asserts that
pass within `HANDOFF_MAX_AGE_MS` of the read's end cost one read: 3 or 4 in a row, 2 → 1. A pass never extends the age.
A miss still reads fresh, and that read replaces the kept one. `absent`, `rect`, `color`, `ocr` and `screenshot`
asserts take nothing, as before (amended, A250: `color` and `ocr` take a round). The asserts of one call now judge one
screen where they judged several; R1 bounds how old it is, unchanged.

**The ladder's entry detect and `wait:`** take the kept read as a `yes` only, and only for a condition that asks no
absence (`asksAbsence`), as the re-detect after a rung does. All three take through `forVerdict`, so a `yes` leaves the
read for the next verdict or the next tap's first sample. A `no`, a bare or an undecided handed tree still reads fresh,
so every answer a rung or a wipe rests on is a fresh read's. **The ladder's final wait** produces and does not take:
the re-detect just before it has refused the kept read. The second look, the salvage and recovery probes, a `branch:`
and `scroll_until` still read fresh.

Reads: a `wait:` after a `wait:` that its read answers 2 → 1; a state ensured, then a flow that requires it and opens
with a tap 3 → 2; a tap after a state the final wait reached, 2 → 1.

**No pause after a handed miss.** The pause C1 charged keeps two snapshots apart for a settle that compares them. A
detect, a `wait:`, an element assert and the optional probe judge each tree by itself, so their fresh read now follows a
handed miss at once (`ui-tree/read-tree.ts#PollOptions.afterHandedMiss`: `read`); the settle keeps the default, `pause`.

**Never nearer to a wipe.** All of the above holds only while no wipe can follow what is running. A flow spends its time
in reads and pauses, and a state that arrives by itself in that time saves the app from the wipe: each read or pause
saved makes the last look before the wipe come sooner. With three passing asserts in a cheap rung, 2.3 s reads and a
state that arrives at 5 s, sharing alone made the last look end at 4.6 s, and the ladder wiped; before it, the
last look ended at 6.9 s and found that state. So `flow/engine.ts#FlowEngine.handed`, the one place that decides what a
look takes, what follows a miss and whether its reads are kept, gives with a wipe ahead exactly what a look had before
this amendment:

| look | no wipe ahead | a wipe ahead |
|---|---|---|
| the ladder's entry detect, a `wait:` | shared, then read at once | takes nothing |
| the re-detect after a rung, an element assert | shared, then read at once | takes it once, then the pause |
| the optional probe | shared, then read at once | shared, then the pause |
| the ladder's final wait | its read is kept | its read is not kept |
| a tap's or fill's settle | ADR 0029's amendment: no floor on Android | the floor |

`flow/wipes-ahead.ts#WipesAhead` says whether a wipe is ahead: in the rungs after the running one, in this ladder or an
enclosing one; in the request's flow, its `requires:` followed, while the request's state is ensured; in a flow's own
later steps, a `branch:` arm and an `optional:` included, also while its `requires:` is ensured; anywhere in a flow
marked `destructive: true`. A ladder's own entry detect does not count its own rungs: a `yes` there ends the ladder with
no wipe, and a miss is followed by the read it always made, at the time it always made it. What follows the run counts
for nothing: a `verify` leg's asserts and frame wipe nothing, and between two calls the agent decides. The second look,
the salvage and recovery probes and a `branch:`'s poll are handed nothing and are unchanged. The second look's hold
(ADR 0033) still asks about the ladders alone. tests/flow/wipe-timing.test.ts holds, for every way to a wipe it lists and three
costs of a read, when each read starts and when the wipe comes, as measured before this amendment.

**Accepted.** A blind step (`swipe`, `type`) after a `wait:` now goes out sooner by the reads the wait saved: up to a
dump, ~2.3 s on Android. It never had a look of its own; a flow that leaned on the wait's slowness needs a `wait:` for
what the step acts on.

## Amendment: A249 — a fill and a scroll_until offer their last read to a settle (2026-12-25)

From the same review. Counted in fakes; no device run yet.

**Context.** A `fill:` ends on the read that showed the value, a `scroll_until:` on the read it stopped on. The next tap
or fill then read the same screen twice more.

**Decision.** A kept read now says whom it may serve. A producer's serves any take. The last read of a fill whose value
landed, and of a scroll_until that found its target, is offered to the next SETTLE only
(`ui-tree/read-handoff.ts#ReadHandOff.offerToSettle`), as the first of its two samples. No verdict gets it: not a
detect, a `wait:`, an assert or an optional tap's probe. The app may put the old value back right after the read-back, and
a verdict on that read would be false. A settle needs a fresh read that shows the target at the same place, and the tap
point, the keyboard and what covers the target are judged on that fresh read. So what moved or appeared between the two
reads is seen, and costs one more read. What comes after the fresh read is not seen (Accepted, below).

**Only where the read itself waits for a quiet screen** (`treeReadSettles`: Android). Whatever comes after a settle's
last snapshot goes unseen, and a saved read moves that moment earlier. With iOS's fast reads it would fall 0.5 to 1.25 s
after the typing, where a suggestion list, a late keyboard or a re-flow appears: in the review, on idb's timing, a
keyboard rising 500 ms after the typing got a key pressed, which two fresh reads avoid. So on iOS nothing is offered,
by a fill or by a scroll_until, and both read as before. On Android a dump takes about 2.3 s and snapshots after a second
of quiet. If A251 makes Android's reads fast, this has to be weighed again.

Nothing is offered by a fill with nothing to compare, by a step that failed, or with a wipe ahead: there a tap after a
fill or a scroll reads as often, and as far apart, as before (two shapes added to tests/flow/wipe-timing.test.ts,
measured on 75c8fe91). An action drops the offered read, a `back` that hides the keyboard included, and so does the tree
read of the in-tree keyboard's dismissal. Two tool calls still share nothing.

Reads after the step before, on Android: a tap after a fill 2 → 1, a tap after a scroll_until 2 → 1, a fill after a fill one less.

**Left out: the dismissal taking the fill's read as "no keyboard here".** An app busy when the field is tapped can take
the focus late: the text lands, the read-back shows it, and only then does the keyboard come up. That read says "none";
the dismissal's own read, taken after it, can see the keyboard. Taking the first would leave the keyboard up without a
word. It was measured that typing puts the iOS keyboard away, not that none can come up after it, so the dismissal still
reads for itself.

**Accepted, on Android.** The press goes out one read, about 2.3 s, sooner. A change after the only fresh read is not
seen: a re-flow, and the press lands at the old place; a dialog, a list or a keyboard, and it is pressed instead. The
same held after the second fresh read; now it holds one read earlier. At 2.3 s a read, a suggestion list that comes by
itself is pressed from about 3.5 to 4.7 s after the typing, where it was from about 5.8 to 7 s; where in the dump the
snapshot falls decides. A new case: a spinner that shows at 2.8 s with its list 700 ms later. A tap after a `wait:` is
one read sooner too, but it is no measure for this: a wait sets nothing off, and typing does. A flow that knows of such
a list needs a `wait:` for it.
tests/flow/read-handoff.test.ts pins the gap. A target the kept read does not show at its place costs C1's pause.

## Amendment: A250 — pixel asserts share a settled frame (2026-12-25)

From the same review. Counted in fakes; no device run yet.

**What is handed on.** A `color` or `ocr` assert that passes on a frame whose whole screen held still leaves its round:
the tree, the keyboard reading and the frame (`verify/frame-handoff.ts#FrameHandOff`, one per `Verifier`). The next
`color` or `ocr` assert judges its element on it first. Only a pass counts. A miss, a cover or an error is dropped with
everything it remembered, and the assert then polls as before, with its whole timeout and its own words. The round is
at most `HANDOFF_MAX_AGE_MS` old, counted from the end of its last capture, and a pass on it does not extend that. A
tree read, an action or another capture drops it. `screenshot`, `rect` and `absent` asserts neither take nor give.
An assert proves its own round only when the next spec is a `color` or an `ocr` (below); otherwise it takes no extra
capture. A round already proven also outlives an element assert that passes on the same tree, which reads nothing: a
later `color` or `ocr` may still pass on it, within the second. That is accepted.

| Passing pixel asserts | before | after |
|---|---|---|
| one | 1 tree, 2 captures | the same |
| two in a row | 2 trees, 4 captures | 1 tree, 3 captures |
| four in a row | 4 trees, 8 captures | 1 tree, 3 captures |
| one, then `verify`'s last frame, no contract | 1 tree, 4 captures | 1 tree, 2 captures |
| two, then `verify`'s last frame, no contract | 2 trees, 6 captures | 1 tree, 3 captures |

**The keyboard.** Android's soft keyboard is in no tree, and the round read it before its frame. The next assert reads
it once more and takes the frame only when both readings agree on the state and the area; an unread state never agrees.
That costs what the round it replaces paid for its own reading.

**The capture before the tree.** A round's tree is read before its frame, so a change in between leaves the two showing
different screens. `[title, card red]`: a red banner lands there and pushes the card down. The title passes; the card,
looked up in the old tree, is measured where the banner now is and passes. Alone, the card has that window once, in its
own round; on a shared round, unproven, it would have it twice. So where the next spec is a `color` or an `ocr`, the
assert takes one capture before its first tree, and hands the round on only when that capture equals the settled frame
whole. The next assert passes on it or not; followed by another pixel assert, it leaves the same round, with no new
capture. Swept over the time the banner lands, on fakes with each source's costs, the card passes falsely exactly as
often as when each assert reads for itself: for 1400 ms of arrival times on Android, 550 on WDA, 200 on idb (steps of
50 ms). Without the capture it is about twice that. The same holds when an element assert waits for a text and the
layout shifts 300 ms later.

A capture that equals the frame does not see a screen that changed and came back. Two rules stay for that, each held by
a test: only the poll's first read is handed on, since after a miss the last tree may be of the screen in between; and
only when the first two captures agreed.

**`verify`'s last frame.** With no contract, a leg returns the frame its last pixel assert left, under the same age and
the same drops. It needs no capture before the tree: no verdict rests on it. The app's health is still asked after it,
and when the app is gone or the device cannot say, the leg captures again, so the picture is of the screen now. With a
contract the leg reads and captures as before.

**The eyes** answer both questions of one tree from one screenshot. In a flow with a wipe ahead they take one each, as
before, for A247's reason. A flow's `assert:` has no pixel asserts, so nothing else here can bring a wipe nearer.

**Residual.** (R4) What the asserts of one round share, right or wrong, where each used to look for itself:
- A change that came and went between the capture before the tree and the frame, with the tree read during it. The
  arrival times at which a layout that shifts and comes back gives a false pass can double on Android: 300 to 600 ms
  for a shift of 300 ms, 1300 to 1950 ms for one of 2 s (fakes).
- A tree that does not describe the pixels although nothing moved: iOS lists where an element will be before its
  animation starts, and a source may lag behind the screen.
- What no tree lists. A toast over the card is measured as the card, as in one assert alone. Both captures show it, so
  they agree; a later look of the card's own might have found it gone. For a toast of 2 s before two asserts in a row
  the arrival times that give a false pass are up to 250 ms wider on idb (fakes).
- A change after the frame, for up to a second (R1).
