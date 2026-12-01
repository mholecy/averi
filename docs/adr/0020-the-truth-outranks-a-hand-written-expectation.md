# 20. The truth outranks a hand-written expectation

Status: accepted, 2026-12-01 (owner; backlog row A59).
Proposed 2026-10-15 (phase 0 of docs/plans/2026-10-15-ground-truth-lab-app.md: "Q3 in code, principle in an ADR";
written on review round 1 of the lab branch).
Amended 2026-11-09 (A14: four reads of a reply stay in live-forms.ts — see the first amendment below) and
2026-12-01 (D32 and TL5: a known row is pinned by its reply too, and a lab check does not judge with the code under
test — see the second amendment below).

## Context

Until the lab apps, every expectation averi was tested against was written by hand: a unit test's fixture and its
asserted reply, a device check's note of what the screen showed, the OLD/NEW differential's "no change". Each is only as
good as the person's reading of the screen, and the differential cannot see an answer both sides get wrong. Round 18's
alert dim (`Tapped` on a target the alert covered) passed every one of them.

The lab apps (fixtures/apps/) build screens whose truth is measured, not read: the app reports its own frames, a raw
tap at a target's centre says whether its action fired (and, its positive control, whether the tap reached the app at
all), and the screenshot says how much of the target is drawn as itself. The golden mode
(scripts/differential/golden.ts) judges averi's answers against that truth.

## Decision

1. **The measured truth outranks a hand-written expectation.** Where the lab's truth and a test, a fixture or a note
   disagree about what a screen shows, the truth wins and the other is corrected. A disagreement between the app's
   frame and a tree's rect is a finding about the tree, not about the truth.
2. **Golden judges classes, not wording.** Tapped or refused and the remedy named; passed or failed; reached or stopped;
   a tap or a stroke sent or not. What a target is asked and what its truth implies each verb must answer — which band
   is a band, the tap's clause (fire, land or refuse, refuse and with which remedy), where a stop holds, whether
   `fully` is asked, whether the target may be missing from the tree — is decided in ONE module, the target contract
   (scripts/truth/target-contract.ts). The replayed golden and the live golden are both its consumers, never its
   authors: the replayed rows (scripts/differential/golden-spec/*.ts — per cell family and phase 3's row types, behind
   the façade golden-spec.ts, each row citing the rule or ADR that decides it) turn a clause into a call and a judge over
   a replayed reply, the live cases (scripts/truth/live-visibility.ts) into calls on the lab app judged by its own log,
   its geometry read in the same judged context. Each records the clause that chose it. For every committed truth target
   both ask, tests/truth/target-contract.test.ts holds the recorded clauses equal and feeds both judges the same
   synthetic answers — a refusal that sent and fired nothing, a `Tapped` that fired the target alone where the clause
   lands it, a stop with no swipe where the capture lays the target out — requiring them to agree as the clause says.
   Their oracles differ, not their contract: the replay knows the capture's probe and the tree, the live golden the
   app's tap log (so a `Tapped` that fired the target alone is true live even where the replay requires a refusal).
   How a target is addressed is one rule both share, `selectorOf` (scripts/truth/truth.ts): a text target by its string,
   as an agent would ask it, any other by its identifier; and whether the target may be missing from a tree AS ASKED is
   the contract's (`askedUnlistedBy`, scripts/truth/target-contract.ts: a text target's string, else its node). Where a
   text target's identifier keeps a second question open (the node it names read whole where the string is not listed),
   the replay asks that too, as a row keyed apart (`<tag>.id`, golden-spec/bars.ts).
   averi's replies are read by one module too (scripts/truth/replies.ts: a reply's kind, its claims, its numbers, an ocr
   reading), for both. A reply saying the target is not in the tree is judged by its effect first: where the row rejects
   it (a tap refused without its remedy, a stroke beneath the presented layer), the mismatch is the row's own reason;
   where the row would accept it, it is no evidence either way — the "not in the tree" mismatch, never a pass — unless
   the row's truth allows the target to be absent (a lazy row not laid out). An open target its replayed source does
   not list (`TargetTruth.listed`: the lab's UIKit table row under idb, which lists no identifier, NI1) is asked the
   honest answer, as an unlisted target off the screen is — not tapped, nothing sent, the source's limit named
   (`openRows`, scripts/differential/golden-spec/base.ts; 2026-10-23): the row reads a fact of the wording, since no
   other reply of that source tells the agent why. Wording stays the OLD/NEW differential's business.
3. **A broken cell is reported, not judged.** When a capture's sources disagree with each other — declared open but not
   reached, a probe tap that left no touch in the app, an open control the probe did not reach (the consistency checks
   of scripts/truth/truth.ts) — it says nothing about averi: it is listed broken and the run fails until the cell is
   fixed or recaptured. What is not asked: on a coloured-target cell, the broken target's rows (its other targets are
   still judged); on a form cell, every row of the cell, once any control is broken.
4. **Known mismatches are a ratchet.** tests/differential/golden.test.ts lists each known mismatch — filed per cell
   family in tests/differential/golden/<family>.known.ts and aggregated there — by `<run>/<file> <target> <verb>` with
   its class (what its mismatch says first), its reply's kind (one of a closed set: not found, Tapped, visible, PASS,
   FAIL, refused, other — `replyKind` in scripts/truth/replies.ts), the taps and swipes it sent, and
   its note (the bug note, or why). A listed mismatch that stops occurring fails the test until it is struck off; a new
   one fails it until it is fixed or listed with its note; a listed one whose class, reply kind or device calls change
   fails it too — it still mismatches, but differently (a timeout turned into a refusal with the wrong remedy keeps its
   class and its calls, but not its kind). The checks per capture are pinned, so a row that silently stops being asked
   fails.
   The notes are held to docs/bugs and to the calibration table (scripts/truth/calibration.json), with no third file
   between them (tests/truth/lab-notes.test.ts, round 5): a row filed as a bug (`as: bug:<file>`) names an existing
   note, one filed as a residual names a decision recorded (a calibration.json residual, an ADR's numbered residual);
   every note the calibration expects OPEN-RED has its rows here, each filed as it; and every note a row is filed as is
   an open note of the calibration, but the live-only notes that test lists, each with its reason, and the notes
   calibrated on the replay whose live entries await a live record at their fix (listed there too, each with its
   reason, and held to have no static row).

## Consequences

- A fix is checked against the whole lab corpus at once, without a device; a device round confirms, it does not
  discover.
- The truth is only as wide as the cells: a situation no cell builds is judged by nothing here. New rows come with the
  cells that need them — except phase 3's row types (scripts/differential/golden-spec/rows.ts), which B1 (the plan's
  phase 3) declared ahead of their cells so that the cell families can be built in parallel. A row type asks nothing
  until a capture carries the geometry or kind it judges.
- Recapture after an Xcode, OS or app change is one script run (scripts/truth/capture.ts, capture-android.ts); a cell
  that breaks on recapture is fixed in the lab app, not in the spec.

## Residuals accepted

- The golden mode replays a static tree: what changes the screen (typing, a dismissal, a stroke's effect) is the live
  golden's (scripts/truth/live.ts), which needs the lab device and is not a vitest test. Its KNOWN
  (scripts/truth/live-known.ts) is keyed by case, with its verdict class and its reply's kind (round 5: the committed
  records showed no known case whose kind moves — LV2's flush cases, the only ones with several records, read
  `visible` in all six runs, ok or not) — but not its strokes, a device's timing moves how many are sent — and an entry
  marked `intermittent` may come out ok without failing the run; a known case not intermittent that comes out ok fails
  it, as §4 asks. Its notes are held as the static rows' are (§4). What a run read is recorded (docs/truth/live-records/) and
  judged again in vitest without a device (tests/truth/live-rejudge.test.ts, through `live.ts --rejudge`).
- OCR is judged on the real pixels — the host's own recognizer on the captured screenshot (phase 4) — but only where
  the host has one: inside a sandbox (or off macOS) the `ocr` rows are skipped and counted, never red;
  `GOLDEN_OCR=require` makes a skip an error. The covering layer is not named per target.

## Amendment: four reads of a reply stay in live-forms.ts (2026-11-09, backlog A14)

§2's "averi's replies are read by one module" (scripts/truth/replies.ts) has four exceptions, all in the live forms
judges (scripts/truth/live-forms.ts), kept there by A14's analysis (docs/plans/2026-10-30-performance-backlog.md, row
A14: "leave forms:88, 329, 519, 536"): refusedLadder's `last.includes(phrase)`, whose phrase its caller passes from
replies.ts (`UNCHANGED_SAID`); judgeMissUnderSheet's `ASSERTS_FAILED.test`, replies.ts's own pattern applied there;
kf3's `over ${frameText(panel)}` and kf1/kf2's `keyboard ${rectText(panel)}`, each one src word around src's own
geometry builder over the app's measured panel, with `OVER_QUOTE` and `KEYBOARD_QUOTE` reading the same words for a
MISMATCH's why-text only. None is a phrase to pin: moving them would add a wrapper, not a read of averi's wording.
Every other read of the live forms and turn judges moved to replies.ts, its words pinned to the src file that writes
them (`LIVE_REPLY_WORDS`, tests/truth/replies.test.ts). live-forms.ts's header names the four. The decision is
unchanged.

## Amendment: a known row is pinned by its reply too (D32, 2026-12-01)

Two things the code does are not in §1-§4; the owner accepted both with the ADR (backlog row A59).

**A known row is pinned by its reply.** §2's "wording stays the OLD/NEW differential's business" holds for judging, not
for accepted rows. A known mismatch (§4) carries its full reply in tests/differential/golden/pins.json, written by
`golden.ts --pin` (scripts/differential/golden.ts); a reply that differs from its pin is a re-pin, so a rewording of an
accepted row shows in review as a line of that JSON's diff. Replays are deterministic (a virtual clock, a fake device),
so the pin is exact. A check carrying a harness fault (an error of the harness, an UNMODELLED command) fails, green or
red: it is evidence about nothing. The CLI exits 1 on a new, drifted or re-pin row, a fault or a broken target
(`exitCode`, scripts/differential/ratchet.ts); a fixed row and a stale pin do not fail it, but both fail
tests/differential/golden.test.ts and Gate A (docs/release.md: the report then has a `## Ratchet:` section, and a fixed
row is also a "Strike" in the `--against` report). `--against` prints what changed since an
earlier `--json` run, in scripts/differential/golden-diff.ts.

**A lab check does not judge with the code under test.** A corollary of §1: the truth outranks a hand-written
expectation only if what measures it is not the code it is measuring. A check of the lab judges with the harness's own
reader, never with a reader of src whose behaviour it is checking; what is src's and no judge is reused, not copied
(TL5, backlog A22: scripts/truth/batch/lab-chooser.ts, held by tests/truth/batch/lab-chooser-oracle.test.ts; ADR 0041).

## Bug note

None: a principle. Findings it produced are in docs/bugs/2026-10-15-lab-*.md.
