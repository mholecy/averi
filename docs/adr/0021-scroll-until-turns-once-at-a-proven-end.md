# 21. `scroll_until` turns once toward the target at an end the tree proves, and a short scroll view's strokes carry it no further than it needs

Status: decisions 1–3 accepted, 2026-10-17 (owner, on lab note LV4, option (b): the three conditions and the
one-stroke stop); decision 4 (lab note LV5's carry model) implemented 2026-10-18 on `arch/r22-lv4` under the round-6
brief, device-checked 2026-10-19 (round 7: it lands the row, no extra stroke or turn) and its residual 1 accepted
2026-10-19 by the round-7 orchestrator, who holds the owner's delegation of round-7 decisions (2026-10-18); the
one-stroke stop that did not hold on iOS fixed at round 7's A1 (480660a4; decisions 2 and 5 added). The two points on
uiautomator decided 2026-10-18 (owner, on round 6's Android device check): NO turn, and the two-stroke stop KEPT —
unmoved strokes on uiautomator are no proof; the tool reports the direction, the agent turns (below). Device-checked
on iOS 2026-10-18 (round 6, WDA, below): the turn holds (once, toward the target, said); the one-stroke stop does not
(2–4 unmoved strokes before the proof held, in four runs); decision 4 holds on `lower` (F landed in its window four
times of four), its long-list half unmeasured — no lab cell can measure it yet.
Round 7 (2026-10-18, the owner's brief: "make the one-stroke stop hold on iOS"): measured live on the lab simulator,
the one-stroke stop did not hold under WDA because a list resting a fraction of a point off its end reads a whole
point off — "unmoved" is now within a point (decision 2), and 6 WDA runs of 6 (the four traced runs,
docs/truth/live-records/ios-wda-stop-carousel-r23-1…4.json, and the visibility group,
ios-vis-r23-ios-stop-e687fe83.json, at e687fe83; the scroll cells at 659fdf00, ios-wda-scroll-cells-659fdf00.json)
turn after one stroke; the carry model cuts a first stroke over each scroll view too (decision 4); a stop is judged on
the read a fling comes to rest in (decision 5).
Round 9 (2026-10-25, the owner): decision 6 (a rebound read settled, the tree unmoved within a point where strokes
fling) and residual 2 (the WDA plain stop on a centre a fraction of a point out) accepted.
2026-10-30 (the owner, performance backlog D10): decision 7 (where the tree read waits for the screen at rest, the
read after a stroke is the settled read) accepted (1a51687b, cf5c0ac0; merged 4cd4825a).
2026-11-01 (performance backlog D17): the amendment "a side uiautomator cut at the screen's edge" (below) accepted
(orchestrator, owner's mandate; f11ed5f0 … 4d07fc5c and the code review's fixes on `fix/d17-screen-edge-bounds`;
merged ee517997).
2026-11-02 (performance backlog D52): the amendment "a target too large for its scroll view" (below) accepted
(orchestrator, owner's mandate: option A of the D52 analysis; implemented on `fix/d52-unfit-fully`), and its residual,
numbered 3 under "Residuals accepted".
2026-11-05 (performance backlog D59): the amendment "an untold scroll view's axis from the call's own evidence"
(below) accepted (the coordinator's decision, owner's mandate: backlog D68's option B, its first slice;
implemented on `feat/d59`); it narrows residual 3, whose accepted text stands.
2026-11-05 (performance backlog D68): the amendment "a proven cut another swipe would most likely overshoot" (below) accepted (the
coordinator's decision, owner's mandate: backlog D68's option B, its second slice; implemented on `feat/d68`); it
narrows residual 3 again, whose accepted text stands.
2026-11-11 (performance backlog T6d): the amendment "a golden row for D52's `unfit`" (below): a lab cell, a golden row
and their pins; src's behaviour unchanged, src only exporting android-tree-dialect.ts#AXIS_BY_CLASS for the harness to
read; implemented on `feat/t6d-unfit-cell`. Its capture is the owner's.
2026-12-11 (performance backlog A178): the amendment "the end proof over WDA's main scroller" (below): WDA's
strokes go over a scroll view, so the proof applies to absent targets there; implemented on
`fix/a178-wda-main-scroll-view`. Gate C owed.
2026-12-25 (performance backlog A255, ADR 0050): Android's tree comes from a reader on the device that keeps decision 7's
rule by its own count. It answers sooner than a dump, so a read that says a stroke moved nothing has to end 2 s after the
stroke, and a presented hold's confirming read 2 s after the read it confirms (`scroll-rounds.ts#LATE_CONTENT_MS`).

## Context

- docs/bugs/2026-10-17-lab-ios-scroll-until-never-turns-toward-a-target-past-the-far-edge-when-no-stroke-moved-the-list.md
  (LV4): on the lab app's `scroll-bounded`, `scroll_until` for F with `direction: "up"`, `lower` (0,380 402x180)
  already at its top and F at content y 1380 below it, stroked up three times under WDA, moved nothing, and failed
  advising `direction: "down"`. The reply was true and knew the way; the strokes never took it. The rule behind it
  was recorded only in interact/scroll-rounds.ts's module docs (`beyondFarEdgeIn`, `nextStroke`, `Shortfall`): a
  target never sighted short of the far edge is "the caller's direction to honour", "a turn needs a sighting", and
  nothing is guessed from a screen no stroke changed — because strokes that change nothing may not have been taken.
- docs/bugs/2026-10-17-lab-ios-wda-scroll-until-overshoots-a-row-of-a-short-scroll-view-and-spends-its-budget.md
  (LV5): one 108-pt drag over `lower` moved it about 259 pt (226–263 by run), F is whole in it over a 116-pt window of
  offsets only, and one run in three carried F past the window, turned at the last swipe and failed at maxSwipes.

## Decision

1. **The end turn.** averi turns ONCE toward the target when all three hold:
   1. the strokes provably did not move the list — the content is exhausted the caller's way, proven by the reads,
      not guessed (below);
   2. the tree places the target past the opposite (far) edge of the SAME scroll view those strokes went over, inside
      it;
   3. the reply says averi turned: `; 1 swipe up did not move it — the tree lists the content of scrollable (0,380
      402x180) ending at its top — so averi turned down, as the tree places the element below it` (or `3 swipes up, the
      last of which did not move it …` when the ones before moved it) — the proof in the words of the one-stroke stop's
      failure (decision 3; scroll-text.ts#endText, one wording for both since round 6's code review).
   The caller's direction is always stroked first. The turn keeps the full reach — no fling carried the target past;
   it was never near — and is not counted among the fling's turns (`course.ts#EndTurn`).
2. **What counts as proof** (`scroll-rounds.ts#Observed.ends`, `stroke-plan.ts#strokedContent`,
   `ui-tree/scroll-clips.ts#Clips.contentToward`, its `ends`): on the read right after a stroke toward the target (never the flush probe):
   every match where it was (with no target, the whole tree unchanged), no progress node shown, the stroke touching
   down on nothing drawn over its scroll view, and the tree LISTING that scroll view's content ending at the edge the
   stroke brings content in through — no node of it past that edge — for a scroll view that scrolls along that axis
   (`scroll-containers.ts#scrollAxis`). The strokes are no proof on their own: a stroke not taken moves nothing too.
   The listing is: a stroke not taken cannot make the content end where the tree shows it ending. A read still moving
   (a bounce at the end, an earlier fling) proves nothing until one reads still.
   **Unmoved is within a point** (round 7, adapters/types.ts#sameRectWithinPixel): every match at most one unit from
   where it was on each of x, y, width and height. WDA lists frames in whole points, each of a frame's sub-point origin
   and size rounded on its own, and a list a stroke left resting a third of a point off its top (scale 3) reads a whole
   point off on one side. Measured live (round 6's iOS check, then round 7's trace of averi's reads per stroke): F at
   51,1380 300x64 before the stroke up, then 51,1381 300x64 or 51,1380 300x65 after each, `lower`'s content
   0,380 402x1300 → 0,381 402x1300 or 0,380 402x1301; the strict "under one unit" read each such read as moved, so the
   proof came on the first read that happened to round as the one before — after 2 unmoved strokes (3 runs of 4) or 4
   (1 run, budget spent). Not a read still bouncing: every read after the stroke, ~1.1 s on, was within that point.
   With one unit: every WDA run since turns after exactly one stroke — 6 of 6 (the status above names them). A real motion of one unit reads as none — no stroke moves
   content that little; two units are motion (the bounce rule above stands).
3. **The one-stroke stop.** With that proof the scroll ends after the first unmoved stroke (bound `exhausted`,
   `ends`: `(swiping up did not move it: the tree lists the content of … ending at its top — content exhausted)`),
   where `UNMOVED_STROKES_EXHAUST`'s two identical unmoved strokes stay the rule wherever the tree cannot list the end.
4. **The carry model (LV5)** (`stroke-plan.ts#carried`, `course.ts#stillNeeds`): on the same trees, the read
   after a stroke measures what it carried the target, per point of the finger's actual travel, of the same node at
   the same size, a sample past 4 × the travel (or the wrong way, or a tap's) dropped, the largest kept — kept for the
   scroll view the stroke went over: a carry measured over one is never applied to a stroke over another (the plan
   falling back to an outer scroll view), and a sample over another replaces it (round 6's code review, P5). Once the
   target lies short of its window and a stroke at the turns' reach would carry it further than the window lets it
   travel whole, the stroke's travel is cut to what brings it to the window's middle over that carry (since A200, under
   the carry's spread from that sample to UNMEASURED_CARRY: the A200 amendment below). Any window one
   stroke can skip, not only a short scroll view's: on a long WDA list the final approach is cut too (a carry of ≈ 2.4
   × a 420-pt stroke, ~1000 pt, is more than a ~650-pt slack); only a window wider than one stroke's carry keeps the
   full stroke. That final-approach cut on a long list is inferred, not measured (LV5 measured `lower`, 180 pt): the
   device check runs a long-list live case under WDA (a row far down a full-height list — the lab app's
   `sheet-long-list`, or a cell like it) beside `scroll-bounded`'s, and judges that the cut stroke lands the row in its
   window without an extra stroke or turn. Measured 2026-10-19 (round 7, once LV6 was fixed): the cut lands the row,
   but a fling varies run to run around the largest carry sampled, so the rest can fall a few points past the window
   — residual 1.
   **The first stroke too** (round 7, `stroke-plan.ts#UNMEASURED_CARRY`): until a stroke over a scroll view was measured
   (the carry is kept per scroll view, above) the carry is taken as 2.8 a point, the most any measured first WDA fling
   carried (`lower` 2.1–2.4, the SwiftUI form 2.1–2.8, sheet-long-list 2.1, the carousel 2.1–2.5); the first measured sample replaces it
   (since A200 as the spread's bottom, 2.8 staying its top: the A200 amendment, where a cut stroke carrying a fling's
   tail was measured to 3.22). Measured on `carousel-in-list`
   (docs/bugs/2026-10-18-lab-ios-wda-carousel-stop-claimed-while-the-fling-carries-the-card-past-its-centre.md): C, a
   card as wide as its 354-pt carousel, is whole at one offset (354) and has its centre inside over 177–531; the full
   212-pt stroke flung the carousel 447, 454, 495, 532 pt (one run past the window, the tap then refused). Cut to
   126 pt: 283, 289, 315, 317 pt in 4 runs of 4 — C 80–90 % drawn, "visible after 1 swipe", settled, tapped. The most,
   not a mean: shorter than needed costs a stroke, longer a turn. Where the target is far (F from `lower`'s top: 942 pt
   needed) the cut is no cut — the full stroke. Never under 108 pt (`UNMEASURED_MIN_DRAG`), the shortest drag a fling
   was measured at: below it the fling is not proportional — `scroll-bounded` S (`fully: true`), its first stroke cut
   to 41 pt, carried `lower` 36 pt (0.9 a point), and the 0.9 then measured sent the next stroke past S's window and
   back: 4 swipes where the full first stroke took 2 (the visibility run at `e687fe83`). Held at 108, S's first
   stroke is the full one again.
5. **A stop is judged on a settled read** (round 7, `scroll-rounds.ts#SETTLE_CONFIRM_READS`, `Observed.slowing`): the
   rule stays two reads agreeing (within a point, as above), and a confirming read that found the target moving less
   than the read before found it moving — a fling slowing — spends none of the SETTLE_CONFIRM_READS budget. The
   carousel's fling ran ~2.5 s; the reads, 0.47 s apart, found C moving 54, 21, 8 pt, so the third confirming read was
   still 8–10 pt from rest and the stop was claimed "still moving" — on a read with C's centre inside, in the run whose
   fling then carried it out. Now every run stops on two agreeing reads, 6 of 6 (in the traced four, C moving e.g. 44, 17, 5, then 0). An
   animation moving as much at every read still spends the budget and is reported "still moving", as before.
6. **A rebound is read settled** (owner, 2026-10-25, round 9; `motion-ledger.ts#Moved.rebounding`,
   `motion-ledger.ts#StrokePhysics`, `scroll-rounds.ts#RoundRules.strokes`): decision 2's "a read still moving proves
   nothing until one reads still" made a rule for a target NOT in the tree. Where the platform flings every stroke
   (`fling`: iOS, no drag speed), a read after a stroke that finds no match, lists content the stroke went over, and
   finds some node — listed once in both reads, at the same size — carried along the stroke's axis by more than a unit
   but none as far as the finger drew, may be a list's end rubber-banding: nothing is counted on it, and ONE more read
   after a settle — the stroke's first confirming read (`SETTLE_CONFIRM_READS`), so the round's bound holds; only while
   time is left, at maxSwipes too — answers for the stroke, compared with the read BEFORE the stroke: the same
   fingerprint, or every node within a unit. Measured
   (docs/bugs/2026-10-12-ios-scroll-until-never-reads-a-bouncing-list-end-as-exhausted.md, idb, Settings › General at
   its end, round 8's src): a 524-pt stroke dragged `About` 173 pt and back over ~0.75 s, the read after it at a
   different offset each time, so `UNMOVED_STROKES_EXHAUST`'s two unchanged reads never came and every stroke of the
   budget was spent; a fling carries content 2.1–2.8 times the drag (decision 4's samples), so it takes no extra read.
   Now the two strokes into such an end read exhausted after 2 swipes (tests/interact/scroll-rebound.test.ts), and a
   list that never moved names no side never stroked (`treeMoved` is set by the settled comparison, not by the bounce).
   WDA reads ~1.1 s after a stroke, mostly past the bounce: the rule rarely fires there. Cost: one read (and the 400 ms
   settle) per stroke after which some node, listed in both reads at its size, moved less far than the finger and the
   target is nowhere — at an end, a list's last partial page, or a pinned header pushed part-way; none on Android
   (`drag`: the content moves about the finger's travel, and a rule on it would fire on the touch slop).
   **Not caught live yet**: today's reads come ~1.2 s after a stroke under idb too (round 9's traces), past the
   bounce, so the lab case and Settings › General went green by the rule below, not by this one — the settled read is
   proven by the tests alone.
   **The tree unmoved is within a point where strokes fling** (the same round; the owner accepted it, 2026-10-25, for
   every read after a stroke on iOS — the end proof and the two-stroke stop included — not only the rebound's): with no target in the tree, a stroke
   left it unmoved when every node is where it was within a unit (`screen-identity.ts#sameTreeWithinPixel`; the same
   fingerprint says so at once) — decision 2's rule for the matches, made the tree's, on iOS only (the owner's scope;
   no Android source was measured rounding so, and its test stays the exact fingerprint). Measured live under idb (lab
   case `absent:scroll-top-edge-end`, the page at its end, no bounce caught): the first stroke left A at -283 where it
   was read at -282, the page resting a fraction of a point off; the exact fingerprint read that as motion — a third
   stroke, and "if it lies above, try direction: "up"" for a list that never moved. Settings › General the same
   (`About` 247 → 246 → 246). Now 2 swipes and no such side, under idb and WDA, twice each
   (docs/truth/live-records/ios-vis-r9-absent-*.json). That the round-8 note's six strokes were this rounding rather
   than the bounce is possible — both are fixed.
   Residuals: a settled read still inside the bounce (400 ms and a read are not always past ~0.75 s) reads the list
   moved — the strokes run on as before, and a list that never moved may name the side never stroked; a content that
   genuinely moves a unit per stroke where strokes fling reads unmoved (no stroke moves content that little); a screen
   whose content moves on its own by less than a stroke between reads takes the extra read too, and is judged as before.
7. **Where the tree read waits for the screen at rest, the read after a stroke is the settled read** (owner,
   2026-10-30, performance backlog D10; `adapters/types.ts#DeviceAdapter.treeReadSettles`,
   `scroll-rounds.ts#RoundRules.readSettles`): decision 5's two agreeing reads were made for a read that snapshots at
   once — WDA's, measured carrying a flung row 730–800 pt on after it (6f4f0baa, `SETTLE_CONFIRM_READS`). Android's
   does not: AOSP's `DumpCommand#run` (frameworks/base, cmds/uiautomator/cmds/uiautomator/src/com/android/commands/
   uiautomator/DumpCommand.java, android13-release — the lab AVD's API 33; the aosp-mirror `main` branch has the
   same call, read 2026-10-31) calls `uiAutomation.waitForIdle(1000, 1000 * 10)` before it snapshots: no
   accessibility event for 1 s, or after 10 s `ERROR: could not get idle state.` and no dump at all (a failed read,
   read again as any other). A scroll view raises scroll and content-changed events
   while its content moves, so the dump is taken after a second of stillness; and averi's Android strokes are drags
   (`dragSpeed`, ≈ 90 px of fling by AOSP's spline). Measured on the lab AVD (2026-10-30; `input swipe`, then a
   dump at once and a second dump right after, compared): the Compose picker (`form-picker`) 6 of 6 the same at the drag
   speed and 4 of 4 after a 300 ms fling; the Views list of `scroll-collapsing` (a NestedScrollView under a collapsing
   AppBarLayout), whole dumps byte for byte, 6 of 6 at the drag speed, 6 of 6 after a 300 ms fling and 4 of 4 after a
   100 ms one; the Compose carousel of `carousel-in-list`, stroked sideways from (824,497) as the scroll strokes it,
   5 of 5 at the drag speed and 4 of 4 after a 150 ms fling — the content moved each time (35 of 35). Unmeasured: a
   list that SNAPS after the finger lifts (a pager, a LazyRow with a snap fling behaviour) — the carousel measured is
   a plain horizontalScroll; a snap animates the offset and raises scroll events as it does, so the dump's wait
   should cover it too — plausible, not measured. The confirming
   read compared two equal trees, at the price of a 400 ms settle and a ≈ 2.3 s dump on every stop after a stroke,
   and a settle before every read after a stroke.
   So an adapter whose tree read waits for rest says so (`treeReadSettles`, Android only), and the scroll then
   (a) reports a stop judged on the read after a scroll stroke at once, settled, with no confirming read — and under
   `fully: true` probes a row it finds flush with its scroll view on that read at once, with no confirming read
   before the probe; and (b) sends
   no settle pause between a stroke — a probe's included, its read being a dump too — and the read after it.
   Unchanged: a presented hold (ADR 0018) still takes its confirming read — it awaits the presented screen, not the
   stroke's motion; a confirming read that failed is read
   again; the read after the flush check's probe settles only as before (`FlushSeen.settles`, else confirmed); a
   confirming read still follows its settle pause; a stop at 0 swipes, the rebound rule (decision 6, `fling` only)
   and `UNMOVED_STROKES_EXHAUST`'s end are untouched. The fact is the adapter's, not keyed on `strokes: 'drag'`: what
   makes the read settled is the tree source's wait, and the drag only keeps what moves after the finger lifts short.
   A tree source that answers at once — a persistent accessibility service reading its own cache — must not set it,
   whatever the platform, and iOS (WDA, idb: neither waits) does not.
   Cost and gain: measured with scripts/perf/baseline.ts (`--scenarios scroll --repeat 5`, the 45-row picker's last
   row, 4 swipes): 19 341 ms median [19 298–19 484] at 23fc5f97, 15 084 ms [14 886–15 318] with it (−22 %) — one
   dump (6 → 5, 12.1 → 10.0 s) and five 400 ms settles fewer, the same reply in every run ("fully visible after 4
   swipes"). Live (scripts/truth/live.ts `--groups forms,visibility` on the lab AVD, 185 cases, before and after):
   184 cases the same verdict; no reply says a stop is unsettled in either run. Where the replies differ with the
   verdict kept: scroll-bounded's O and F reach `maxSwipes` (6) where they ran out the 15 s at 5, honest LOUD either
   way; tabbar-floating's F still the deadline at 4 swipes (15.7 s, was 17.0); `blank:tabbar-floating.F` ok both
   times, "visible after 5 swipes — PARTLY UNDER other "more" … 53 % of it shows" before and "fully visible after 6
   swipes" after — the strokes' carry differs run to run (664–849 px against ≈ 850), from the first stroke on, before
   any changed code runs. The one verdict that moved, `scroll:carousel-in-list.C` ok → MISMATCH (a stop claimed on C
   with its centre 2 px past the carousel's edge),
   is the stroke's own spread, not the read: one sideways drag carries the carousel 472–622 px from run to run, before
   and after alike (three more runs each, all ok), the bare drag above left C at x 410–555 with no read moving it,
   and the run that missed rested at 472 (C at x 542, its centre at 1016 past the carousel's 1014) — a dump at rest.
   uiautomator dumps C's bounds cut at the screen's edge (`[542,380][1080,614]`, C 948 wide), so the round takes
   542–1080 for C, 88 % of it inside the carousel and its centre at 811, and cannot tell where C's true centre lies —
   the same claim at 491 and at 472; a pre-existing gap of the dump (the LE1 note's shape), outside this decision.
   Residual: content that goes on moving while it raises no accessibility event (a canvas or a view moved without
   telling the framework), or whose motion outlasts a second of silence, is read mid-motion and the stop claimed on
   it — the exposure a stop at 0 swipes always had, which no read confirms either.
   Not done with it (proposed alongside, rejected): reading the keyboard's window state beside the dump, in parallel.
   The dump returns ≈ 2 s after it is asked for, when its second of quiet is over; a `dumpsys` asked beside it answers
   at once, so the band the round applies would be the keyboard of ≈ 2 s before the snapshot — a keyboard that hid
   in between would still clip the target or score it 0 (a stroke for nothing), and one that came up in between
   (a screen that auto-focuses a field) would be missed and a target under it claimed "fully visible". The reading
   stays after the tree, as ui-tree/keyboard-cover.ts orders it.

## Where it applies, and where not

- **WDA**: decided — its frames are unclipped, so a scroll view's content is listed where it lies.
- **uiautomator: no turn — decided (owner, 2026-10-18).** Its reads cannot prove the end: rects are cut to the
  scroll container, so content past the edge reads flush with it; Compose omits nodes past the edge altogether; a
  RecyclerView's child index is no adapter position, so the first row listed says nothing of rows before it; and
  `scrollable` stays `true` at the end. The only evidence left is strokes that changed nothing, and unmoved strokes on
  uiautomator are no proof (a stroke not taken moves nothing too). So Android keeps the caller's direction and fails
  LOUDLY naming the direction that reveals the target — the tool reports the direction, the agent turns. Its strokes
  drag at `dragSpeed` (no fling), so the carry model has nothing to do there either.
- **uiautomator: the two-stroke stop — kept (owner, 2026-10-18).** Off WDA the stop needs `UNMOVED_STROKES_EXHAUST`
  (2, scroll-rounds.ts) identical strokes that moved nothing — the rule: after two consecutive identical strokes that
  changed nothing (the target's matches where they were, or with no target the whole tree), the content is taken as
  exhausted that way and the scroll fails, naming the side the target was last seen past and the direction that
  brings it back; the stuck test likewise (then one stroke back). A scroll that cannot move anything therefore costs
  two swipes and their settles before it fails — the price of never calling one untaken stroke an end. Measured live
  (round 6's Android device check, 2026-10-18, docs/truth/live-android-2026-10-18-visibility.md):
  `turn:scroll-collapsing.A` (lab note #10) — `direction: "down"` toward A, a row scrolled above the list with
  inverted bounds: 4 swipes down touching down at `540,1820`, the first two moving the list 715 → 1984 → 2488 (A
  carried from y -11 to -1784), the last 2 unmoved — the rule — then the loud failure `failed after 4 swipes (the
  last 2, swiping down, did not change the screen …) — element was in the tree before the first swipe, clipped out
  above its scroll container, … — scroll_until it with direction: "up"`, naming `up`; no turn. And
  `turn:scroll-bounded.F`: 2 swipes up at `540,424` in `upper` at its top, neither moving anything, F unlisted (Compose
  dumps no node past the edge) — `failed after 2 swipes (the last 2, swiping up, did not change the screen …) —
  element never appeared in the tree`: no side was ever read, so no direction is named (the strokes never ran to an
  end the caller's way after one that moved: `Shortfall.absent`'s `unsearched` needs that). The live judge holds
  Android's turn cases to exactly this (scripts/truth/live-visibility.ts, `judgeAndroidTurn`): no turn, at most
  `UNMOVED_STROKES_EXHAUST` unmoved swipes in the whole call (its swipes less the strokes the app logged moving the
  target's scroll view — a swipe that moves nothing may log none, so they are counted, not located), and a loud failure naming the target's direction — not
  R-direction's turn, which WDA's turn cases keep. F2A1's phone was cited here as an unmoved scroll on the replay
  (`form-keyboard.xml`: the replayed tree never moves, 3 swipes — `540 1034 → 424` twice, then one back up); live
  (case k7) ONE stroke at `540,1034` moved the form 167 px and stopped on phone — no unmoved stroke at all.
  - **Refined 2026-10-21 (round 14, lab note LV1,
    docs/bugs/2026-10-16-lab-android-scroll-until-reads-a-list-moving-through-blank-content-as-exhausted.md): the rule
    counts only reads that list content of the stroked scroll view able to show motion.** Measured: the lab app's
    `tabbar-floating` `list` 0,550 1080x1670 (Compose `verticalScroll`, which dumps no content container) lists T and
    R and nothing else, F lying at content y 5500 px past a blank stretch. Live, the strokes moved it 0→858→1714→2578→3437;
    after the second R was gone too, and the third and fourth read the same empty list — `failed after 4 swipes (the
    last 2, swiping down, did not change the screen …)` with F one stroke away. `scroll-bounded`'s `upper` (W at 10 dp,
    P at 180 dp of 700) read empty after its second stroke, and its third moved it 435 px. An unchanged tree says the
    content did not move only where the stroked scroll view lists a node whose edge along the stroke's axis lies off
    the frame's own edges, where it would move. So `Clips.endsAt` became `scroll-clips.ts#Clips.contentToward`, the one
    question of what a read lists of that scroll view's content toward the stroke's edge (`ListedContent`): `ends`
    (the WDA proof above, unchanged), `listed`, or `blank` — no node of some area under it with an edge on that axis more
    than a pixel off both of the frame's edges (an empty viewport, or only a node cut at both ends; a rule of the frame
    alone, so WDA's unclipped frames are blank only when truly empty — and an empty WDA scroll view, which proved `ends`
    before, is now `blank`: no end proof over an empty state or a lazy stack's unrealised stretch, the strokes run to
    the bound; not of rows that each span the frame on that axis lying apart across it, `stackedAcross` — the lab
    app's `form-picker` list, whose class names no axis, lists 14 full-width rows: a sideways stroke over it reads them
    as content shown and still ends after two unchanged reads; never of a scroll view the tree says scrolls on the
    other axis and holding no scroll view that may scroll on this one, whose content moves none that way — while a
    ViewPager, horizontal by its class, over a vertical list of its own rect reads by that list's content). The round asks it (`scroll-rounds.ts#ledgerRead`, since round 15; the motion ledger counts the answer, `motion-ledger.ts#seeMotion`) once a read after a stroke
    with the target not in the tree (`stroke-plan.ts#strokedContent`; undefined over the gesture box whole — a screen
    with no scroll view — and under idb, whose region its motion showed is no node of the tree: the rule is unchanged
    there): a `blank` read is no evidence — it counts as moved, the
    streak starts again (a reset, not a freeze), and an `absent` failure at maxSwipes or the deadline says so
    (`motion-ledger.ts#UnseenStrokes`, counted over one scroll view, one way): `; after the last 5 swipes over the scroll container
    0,550 1080x1670 the tree listed none of its content where a swipe's motion would show (blank space, content with no
    node, or a node cut at both of the container's edges), so how far they moved it is unknown — the element may lie
    further down: raise maxSwipes or timeoutMs`. "How far", not "whether": the first of those strokes may show the
    content moved, by carrying the last of it listed off the viewport — but none shows how far.
    - **"did not change the screen" kept:** the streak keeps its meaning — the same stroke twice left a tree that
      would show motion unchanged — so the sentence is true wherever it is still said; no replayed reply changed
      (golden against 85109487: 0 of 1413 checks; every committed Android capture's largest scroller reads `listed`
      toward all four edges, pinned in tests/ui-tree/listed-content.test.ts).
    - **Cost:** none wherever the list shows content. Over a blank viewport the strokes run to the bound the call
      already allowed, 2.8–4.1 s each on the lab AVD — a true end with a blank viewport included (`upper` at its end
      1320, a list ending in a footer taller than its viewport: up to maxSwipes−2 more strokes, ≈5–6 s on
      `scroll-bounded` O and F), reported honestly at the bound.
    - **Residuals:** a node inside the scroll view that does not move with its content (a sticky header child) reads
      as content shown, so a blank stretch under it still reads exhausted after two strokes; so too content laid
      out in two columns, or a full-height decor node beside a container, each cut at both ends (`stackedAcross`
      reads them as rows lying apart — the price of a sideways stroke over a list of full-width rows ending honestly);
      and at drag speed the
      15 s default reaches about 4–5 Android strokes, so a target past a long blank stretch may fail at the deadline
      (docs/bugs/2026-10-09-android-scroll-until-default-budget-too-short-at-drag-speed.md) — the new clause names
      the remedy.
    - **Rejected:** fingerprinting the content container's bounds (the note's option (a): Compose dumps none, and a
      View child is cut to the viewport, so its rect never moves); a screenshot diff per stroke (blank content draws
      the same pixels, at a screencap a stroke); the scroll offset from the device (no source dumps it — `scrollable`
      stays true at the end, above — and it needs a new adapter query); a third stroke, or N for blank (the blank
      stretch has no bound length — 2400 dp here — so any N is arbitrary); wording alone (keeps the false "not found"
      under budget, the bug); a `blank` flag on the fingerprint in `TreeFacts` (wider, and it splits one question
      about the stroked view across two modules).
    - **Live (2026-10-21, averi_lab, twice at the fix's first form `bd1c1107`: docs/truth/live-records/android-vis-r14-lv1.json, -2.json; once at `770344ae`, `00ed9ec8`'s src but for names and comments: -3.json):**
      tabbar-floating F visible after 5 swipes at (540,1598), one every 3.2 s, the list 0→861→…→4273, Tapped F — also
      at timeoutMs 30000 (`blank:tabbar-floating.F`); scroll-bounded O and F LOUD at the 15 s deadline after 5 strokes
      into `upper` (one every 2.8 s), saying the last 4 went over it while the tree listed none of its content (the
      clause's first wording, at `bd1c1107`; at `770344ae` its final one, above, the same 4 of 5), no unchanged claim; `turn:scroll-bounded.F` unchanged (2 unmoved, `upper` listing W and P).
- **idb**: its flat list lists no scroll view (lab note LE2): no proof, no window; unchanged. The turn's stroke under
  idb goes over the region the target's motion showed once two reads saw it carried, when it carries content back the other way from how it was first seen moving (2026-10-21, lab note LV3: ADR
  0010's residual 6, refined) — the turn itself is decided as before. Its full strokes are paced at 349 pt/s since
  2026-10-31 (D20; ADR 0018, "idb's presented layer", Decision 4): a 300 ms stroke flung a SwiftUI List past every row
  the read before listed; the turn and the stop are unchanged.

## Consequences and residuals

- A lazy list (a table) lists only the rows it has laid out: resting exactly on a row boundary (or with a sticky
  header pinned at its top) it lists nothing past that edge, and a stroke not taken there is a false proof — one
  stroke, then a turn or a failure calling the content exhausted. Rare (a list rests on a boundary by chance, the
  stroke must go untaken, nothing drawn over its touch-down), not impossible; nothing in the reads rules it out.
- An axis the tree cannot tell proves nothing (a fitting page, the false negatives scroll-containers.ts names).
- The carry model takes the fling as proportional to the drag at the fixed 300 ms (a shorter drag is a slower one) —
  measured at 108, 212 and 344 pt, and at 126 (the carousel's cut first stroke: 2.25–2.52 a point, as the full
  stroke's 2.1–2.5), unmeasured below; a mid-fling read understates a sample, which is why the largest is
  kept. Both are the device check's to confirm (`ios wda turn:scroll-bounded.F`, `ios wda scroll:scroll-bounded.F`).
- Two tolerances meet across reads, on purpose: whether a stroke moved the match ("unmoved") forgives under a pixel
  (`sameRectWithinPixel`), while the proof's and the carry's scroll view is found again by its EXACT rect
  (`Clips.contentToward`, `stroke-plan.ts#carryOver`, as `axesOf` and `drawnOver` find it — round 6's code review, S1/P5).
  WDA's rects reach the tree rounded (ios-node.ts), so a scroll view at rest keeps its rect; one that moves by a pixel
  between reads loses the proof (no turn after one stroke: the two-stroke rule decides) or the carry (no shortened
  final stroke), both the safe side. The live cases are where such a 1-px flip would show:
  `ios wda turn:scroll-bounded.F` turning only after the second stroke, `ios wda scroll:scroll-bounded.F` overshooting
  with a full final stroke — the device check reads both for it.

## The iOS device check (2026-10-18, round 6; docs/truth/live-ios-2026-10-18-visibility.md)

Under WDA at truth/round-6's src (11683c3), four runs of each case:
- **The turn (decision 1)** holds in kind: the caller's `up` stroked first, one turn `down`, the reply saying averi
  turned (`… 2 swipes up, the last of which did not move it — the tree lists the content of scrollable (0,380 402x180)
  ending at its top — so averi turned down …`). **The one-stroke stop (decision 3) does not hold live**: the proof held
  after 2 unmoved strokes in three runs (F then reached, tapped, fired) and after 4 in one (the budget spent before F,
  `failed after 6 swipes`). Two is the two-stroke rule's count, the residual above foretold (a 1-px flip between reads
  losing the proof — F reads 300x64 at launch and 300x65 after a stroke — or a read still bouncing at the top; no trace
  of averi's reads was kept to tell which). `ios wda turn:scroll-bounded.F` stays KNOWN (lab note LV4).
- **The carry model (decision 4)** holds on `lower`: F landed whole in all four runs (`lower` at rest at 915–981 of its
  884–1000 window; LV5 struck off). Its long-list half is unmeasured, and no lab cell can measure it yet: the live
  case built for it (a far row of `sheet-long-list`, `scripts/truth/live-visibility.ts#CARRY`) is blocked by a WDA
  reading of scrolled tables (lab note LV6,
  docs/bugs/2026-10-18-lab-ios-wda-scrolled-tables-parked-row-text-reads-above-the-screen.md) — and with LV6 fixed it
  still could not fail on a missing cut: the table's last offset (1748) lies inside Row 30's window (1172–1748), so a
  full final stroke comes to rest at the end, inside the window; no row of its 40 has a window wholly before the end
  and past one stroke's carry (≈ 1040 pt). The measurement needs a longer table (the plan's round 7).
  **Round 7 (2026-10-19, docs/truth/live-ios-2026-10-19-lab-fixes.md):** the table is 56 rows and holds a target L at
  row 30 with its own identifier (whole over the offsets 1172–1920, the table's end at 2772): a full final stroke
  overshoots its window, so the carry case (`carry:sheet-long-list.L`) can now fail on a missing cut. Live it still
  reads LV6 (three turns, two runs of two); the long-list half stays unmeasured until LV6's fix.
  **LV6 fixed (round 7's A2, a1b0b82; docs/truth/live-ios-2026-10-18-visibility.md, its round-7 section):** in three
  runs (docs/truth/live-records/ios-wda-long-list-parked-1…3.json) L was reached after 2 strokes down, no turn, every
  run; the final approach rested L at 1917.3 and 1903.3, inside its window 1172–1920, and once at 1933.7 — 14 pt past
  it, L 78% shown, the reply honest ("CLIPPED at top, 78% of it is in the viewport"). The long-list half holds in kind:
  no extra stroke, no turn; its margin is residual 1.

## Residuals accepted

1. **The final approach's carry on a long WDA list can rest a row a few points past its window** (recorded
   2026-10-19 at round 7's integration; accepted 2026-10-19 by the round-7 orchestrator — the owner delegated round-7
   decisions on 2026-10-18). The cut stroke is planned over the largest carry sampled
   (decision 4), and a fling is not exactly proportional run to run: on the lab's 56-row table it brought L to rest
   14 pt past its window in one run of three (1933.7 against 1920), the row still 78% shown with its centre clear. The
   reply says so ("CLIPPED at top, … % of it is in the viewport"), so a caller asking `fully` is told; no stop is
   claimed on a row not shown, no extra stroke or turn spent. The live golden filed the carry case as this residual,
   intermittent (scripts/truth/live-known.ts, `ios wda carry:sheet-long-list.L`, R-direction on `visible`), until
   round 7's final device check (2026-10-19, truth/round-7 836e04b1: A1's src in, A2's runs were before it): L at rest at
   1635, 1869.3, 1853.3 and 1590 — 51–330 pt inside its window, "fully visible after 2 swipes" — in four runs of four
   (docs/truth/live-records/ios-wda-vis-r7final.json, ios-wda-long-list-r7final-1…3.json); the entry struck off. The
   residual stays as the mechanism's bound — the cut is still planned over the largest carry sampled — but its measured
   margin is now 51 pt inside, not 14 pt past (the lab logs the table's offset after the strokes, not per stroke, so
   which of A1's changes moved it is not measured). Filed again, intermittent, on 2026-12-11: Gate C's run of d7762d29
   rested L at 1945, 25 pt past its window, in both of its cases ("CLIPPED at top, 61%"), the run before it (bd5de0ac)
   at 1898.7 and 1663.3 (docs/truth/live-records/ios-wda-vis-d7762d29.json). The rests recorded here since round 7
   span 1590–1945: the final stroke's carry varies run to run by about a fifth of it. Since A200 (2026-12-12, the
   amendment below) the cut stroke is planned for the window's middle under the carry's spread, not over the sample
   alone: 20 calls of 20 rested L at 1524–1733, inside its window, the 11 that planned over a sample at 1632–1733
   where base's 26 rested at 1796–1947 (5 past); the entry is struck off again. The residual stays: the spread's
   midpoint is a heuristic fitted to `lower` and this table, and a cut stroke carrying enough more than its middle, or
   a sample read earlier in its fling (lower), would still rest L past the window.
2. **A plain stop under WDA may claim a row whose true centre rests within a point outside its scroll view's clip**
   (accepted 2026-10-25 by the owner, round 9;
   docs/bugs/2026-10-22-lab-ios-wda-plain-stop-on-a-row-resting-a-fraction-of-a-point-centre-out.md). WDA rounds each
   part of a frame to a whole point on its own (decision 2), so a row whose centre lies a fraction of a point past the
   clip's line can read with its centre ON the line; the stop judges the rounded centre — where the tap presses
   (ui-tree/geometry.ts#rectCentre, `containsPoint` taking the clip's edge as inside) — and calls it visible, while the
   truth, which rounds the app's own frame, calls it `centre-out`. Measured once in ~6 runs of scroll-bounded-footer's O
   (ios-vis-r16-le2-2.json: O's centre 379.3 against the clip's top 380, "visible … CLIPPED at top, 49 %"). Harmless as
   measured: the reply says the row is clipped and by how much, and the tap at the rounded centre lies on the clip's line,
   which hit-tests inside, and fires the row. Rejected: another stroke when the centre lies within a point of the clip
   (on this cell it flings O out of the clip's top and ends in a turn or a LOUD failure, for a stop that worked); a
   tolerance in the truth harness (it would bend ADR 0020's contract for one wording). The live KNOWN entry stays,
   intermittent (`ios wda scroll:scroll-bounded-footer.O`, stop-claim on `visible`). The same rounding at an edge (2026-12-12, Gate C's
   run of dc073553, docs/truth/live-records/ios-wda-vis-dc073553.json): scroll-bounded's S, asked `fully`, rested at
   379.7 against the clip's top 380 and read at 380 — "fully visible", a third of a point clipped; filed as intermittent
   too (`ios wda scroll:scroll-bounded.S.fully`).
3. **A `fully: true` target with a little more room than its scroll view gives it can still be swung to the bound**
   (accepted 2026-11-02 with D52's amendment, below, by the orchestrator under the owner's mandate). The `unfit` stop
   fires only within FIT_ROOM_PX (1 unit) of the scroll view's size. A target with more room than that, but under about
   the shortest stroke's carry (~53 px on Android: CUT_EDGE_MIN_DRAG, 48 px, at CUT_EDGE_CARRY, 1.11 a px), fits at a
   window of offsets narrower than any stroke can aim at, and the course may still turn and halve its reach until
   maxSwipes. So may one as large as a scroll view whose axis the tree does not tell (a Compose LazyRow, a RecyclerView,
   a ViewPager2), which gets no `unfit`: inferring that axis is performance backlog D59, after a device check. Nothing
   has measured such a target yet. The bound's failure still says "CLIPPED at …" and by how much, so the reply never
   claims a stop on it.

## Amendment: a side uiautomator cut at the screen's edge (2026-10-31, performance backlog D17)

**Context.** uiautomator cuts a node's bounds at the SCREEN's edge, not at the scroll view it runs past. Measured live
on the lab app's `carousel-in-list` (API 33, emulator-5554): after a 440-px drag the carousel `[66,380][1014,614]` was
at offset 428 and the app laid C at x 586, 948 wide; the dump listed C as `[586,380][1080,614]`. Its true centre, 1060,
lies past the carousel's edge at 1014; its listed centre, 833, lies inside. In D10's live runs the plain stop said
"CLIPPED at right, 91 % of it is in the viewport" while only 66–67 % of C lay inside the carousel by the app's model
(C at x 376–385). A tap on C still fires: it aims at the drawn part. The carry model (decision 4) does not run on
Android's trees (`listedWhereItLies` is WDA's), so it had nothing to say here. The same holds along the vertical axis:
the lab's form-picker lists its country list ending at 2154, above the navigation bar, and "Faroe Islands" as
`[0,2080][1080,2220]`, ending at the screen's bottom.

**Decision.**
1. *The mark.* The uiautomator parser marks its root `boundsCutAtScreen` (adapters/types.ts#UiNode.boundsCutAtScreen),
   as WDA's parser marks `unclippedFrames`. The drawn frame (ui-tree/scroll-clips.ts#Clips.drawnIn) then names the
   UNKNOWN sides (`DrawnFrame.unknownPast`, `cutAtScreenEdges`): a side within a pixel of the screen's edge (the root's
   rect), where the drawn frame's side lies more than a pixel inside the screen. A full-width row of a full-width list
   lies on the screen's edges with its scroll view, so it has none.
2. *The share is an upper bound.* The standing carries the sides (ui-tree/standing.ts#StandingFacts.unknownPast), and
   every clip sentence of `scroll_until` (the stop, the stuck and bound failures) says "at most N %", then
   "— uiautomator does not say how far it runs past the window's right edge" (the screen's until round w9).
3. *One more stroke.* A plain stop on such a match whose unknown side is the one the course strokes toward takes one
   more stroke first (interact/scroll-rounds.ts#centreStroke). Its known far side may go up to the frame's far edge
   and no further. That distance is the stroke's `needs`, with no slack (interact/course.ts#unknownCentreNeeds), and
   the carry model cuts the stroke to it (stroke-plan.ts#carryReach) at an ANDROID drag's figures, not WDA's
   (`StillNeeds.unmeasured`): CUT_EDGE_CARRY, 1.11 a px — the most measured. Live, full 569-px drags over the carousel
   carried it 451–632 px (0.79–1.11 a px), and 145–178-px drags carried 102–140 px (0.69–0.85). So the stroke lands
   short of its needs at every measured carry, and an overshoot under half the card's width keeps its centre inside.
   The shortest stroke is CUT_EDGE_MIN_DRAG, 48 px, swipe.ts#shortenStroke's floor. On the carousel (C at 382, its
   left side 316 px inside) the stroke is 285 px. Along either axis: on form-picker, "Faroe Islands"
   dumped as above, a plain stop down takes one more stroke — its top 1859 px inside the list's, so the full stroke
   (1160 px) — and stops on it fully visible.
4. *Bounded, and decided in place.* The stroke is decided and SENT where the stop would be made, never left to the rest
   of the round: a stuck turn, a presented hold or a bound later in the round could otherwise turn it, hold it or fail
   the call. It is sent only as the course's next stroke unchanged and no turn (`NextStroke.turn`), touching down on no
   presented screen, with points to draw (a round with no gesture box draws none); else the
   stop is made. Only ONCE per scroll (`centreStroked`): the carousel is exactly one card wide and shows C whole at one
   offset only, so a rule that stroked until the centre was known could swing it to and fro. Never past the bound (a
   swipe and time must be left), and never when the known side lies under UNKNOWN_CENTRE_MIN_GAP (54 px: the shortest
   drag at the most carry) inside the frame's far edge, or past it. A node cut at both edges is such a node — its far
   side lies on the screen's edge, outside its frame's — so it takes no stroke, and its centre stays unknown (a
   residual, below). The next read's stop is made as it stands. `fully: true` needs nothing new: a match past its frame
   is `clipped`, never a stop.
   **Narrowed 2026-12-04 (A155)**: the presented screen and the points are one answer of the plan's
   (`src/interact/stroke-plan.ts#StrokePlan`): the stroke is sent only when the plan answers `send` — not `hold`, its
   touch-down on a presented screen, nor `noBox`, a round with no gesture box — and
   `src/interact/scroll-rounds.ts#centreStroke` checks no field of the plan's.

**Device check (2026-11-01, emulator-5554, API 33).** The live visibility group: 153 cases, 147 ok, 6 loud, 0
mismatches, before and after (and after review round 1). The same six LOUD cases appear every time.
`scroll:carousel-in-list.C` before: "visible after 1 swipe — CLIPPED at right, 89 %", with C at x 470 (63 % of it
inside by the app's model). At the first version, which planned the stroke at UNMEASURED_CARRY: five runs said "visible
after 2 swipes — … at most 90–91 %", the extra stroke carrying 102–140 px and C ending at x 369–424. At CUT_EDGE_CARRY
(review round 1), five runs said "visible after 2 swipes — CLIPPED at right, at most 93 % … uiautomator does not say
how far it runs past the screen's right edge", then Tapped. The extra stroke carried 251–355 px (0.81–0.93 a px of its
travel, short of its needs every time), and C ended at x 131–159, its centre inside and every stroke closer. The D17
shape, by averi's own reply after a 440-px drag: on main, with C at 599 (true centre 1073, past 1014), "visible after 0
swipes — CLIPPED at right, 86 %". On this branch, with C at 624 (true centre 1098), one stroke brought it to 159 (true
centre 633), then "visible after 1 swipe — CLIPPED at right, at most 93 % …".

**Residuals.**
- After its one stroke, or with no room for one, a card wider than about twice what its frame shows past its known
  side can still be stopped on with its true centre past the scroll view's edge. The reply then says "at most" and why.
- A node cut at both edges (wider than the screen along the axis) takes no stroke: nothing known can be brought up to
  its frame's edge, and its centre stays unknown. The reply says "at most" for both sides.
- Only the clip sentences say "at most". The covered share ("PARTLY UNDER …, N % of it shows") and the sliver's
  sentence (interact/scroll-text.ts#sliverText) are not marked as bounds; the fraction marked is the clip's.
- A stroke toward the unknown side against the course is a turn, and no centre stroke is taken as a turn: content
  asked LEFT with the card cut on the RIGHT, the stop is made as it stands, "at most", and its centre can still lie past
  the frame.
- The presented-screen guard of the stroke (decision 4) is reached only where the stroke room's touch-down lands on a
  screen presented over the target's beside it. A MARKED presented layer reaches the whole screen, so a match beneath
  one is never a plain stop. On Android trees the shape fallback (ADR 0018) also infers surfaces that are not
  whole-screen (a sheet's scroll view, a half-sheet's dim, a dismiss popup): one over the target covers it, and the
  stroke room keeps the touch-down off what is drawn over the list's lower half. So the guard fires on a sheet inferred
  by shape ABOVE a bar the room keeps the touch-down over — tested (tests/interact/scroll-carousel-android.test.ts, the
  by-shape sheet with a bar over the list's lower half): the plain stop is made, and `fully: true` fails as a presented
  stop whose shortfall says "at most".
- The cut is read at the root's rect, which on a dialog's dump is the dialog's window. Measured at the right edge
  (backlog D37, 2026-12-03, averi_lab API 33, the lab cell `dialog-carousel-cut`): uiautomator cuts a node that runs
  past a dialog's window on the right at the WINDOW's edge — C, laid at x 463–1145 in a Compose Dialog whose window
  (the dump's root) is `[155,861][925,1359]`, its carousel's clip 199–881, is dumped `[463,1059][925,1293]`, not cut at
  the clip, at the screen (1080) or not at all. So the rule holds at a dialog's right edge: C's right side is marked
  unknown and its share an upper bound ("at most 90 %", 61 % truly; tests/interact/scroll-dialog-edge-cell.test.ts;
  live 3 runs of 3, docs/truth/live-records/android-dialog-edge-w9-1.json, -2 and -3; they quote the sentence's earlier
  "the screen's right edge"). The other edges are assumed alike, not measured: C's y 1059–1293 lies inside the
  window's 861–1359, and the test of a node cut at the window's bottom runs on an edited tree. The clip sentence names
  the window's edge (interact/scroll-text.ts#unknownPastText): the screen for an app's own window, the dialog's for a
  dialog.
- `cutAtScreen` is set on every uiautomator tree. A source that cuts at the screen only in Compose (a classic View tree
  may cut at the scroll container, LE1's note) does not change the rule: there no side lies on the screen's edge past
  its frame.

## Amendment: a target too large for its scroll view (2026-11-02, performance backlog D52)

**Context.** `fully: true` holds only when nothing of the match is clipped (`clippedEdges`, no slack). Nothing compared
the match's size with the room its scroll view gives it. Measured on batch-3 E2 (Android API 33, main 6b4a44df): the
lab's carousel-in-list draws C 948 px wide in a 948-px carousel (66–1014), so C is fully visible at x 66 exactly and at
no other offset. `left-fully` after a 440-px pre-drag ran 6 strokes and 3 turns (offset 440 → 783 → 1116 → 969 → 825 →
883 → 938 in run 0) and failed on maxSwipes: "stayed CLIPPED at right, 99 % … turned round 3 times", 3 runs of 3. No
drag is shorter than CUT_EDGE_MIN_DRAG (48 px), and the reach halves at each turn (decision 4, `course.ts#nextStroke`),
so the course converges to about ±50 px of the one offset and never to 1 px. On a carousel that does not move, the reply
was "stuck … a layout defect" instead. Neither reply said why.

**Decision.**
1. *The predicate* (`interact/scroll-read.ts#unfitAlong`, pure). On one read, a match cannot be shown whole along an
   axis when all of these hold:
   - it is clipped on that axis;
   - both its sides are known there (no `unknownPast` side, the D17 amendment's mark);
   - its scroll views' drawn frame (`StandingFacts.drawn`) IS the frame it was judged in on that axis
     (`StandingFacts.screen`), so neither the soft keyboard's line nor a system band cuts it;
   - the room-giving scroll view — the smallest of its scroll views along that axis (`Clips.drawnIn`'s `scrollers`, the
     nearest of equals, `scroll-read.ts#drawnScrollViews` since A156, 2026-12-04: the drawn frame's makers on purpose,
     not `Clips.scrollViewsOf`) — scrolls ON that axis as the tree tells it (`Clips.axesOf`):
     the one exact offset is that scroll view's, and across it no swipe of it moves the match at all;
   - the drawn frame is that scroll view's along the axis within FIT_ROOM_PX: an outer scroll view's position that cuts
     it shorter (a page list scrolled so its carousel runs past its foot) gives the match more room once the page moves;
   - its size there is at least that scroll view's less FIT_ROOM_PX (1 unit, a rounding of the source's bounds, as
     MOTION_EDGE_SLACK reads an edge flush with a frame's).
   It is judged per axis, vertical first. It lives beside `stops`, not in ui-tree/geometry.ts.
2. *The stop* (`interact/scroll-rounds.ts#round`, `ScrollOutcome`'s `unfit`). Under `fully: true` only, on the first
   read that judges the match in the frame and finds the predicate holds, the scroll stops with no further stroke. The
   check comes after the presented hold and the overlapped stop, and before the stuck turn, so a still carousel fails
   `unfit` too, never "a layout defect". Under WDA, which lists a row where it lies, that read can be the first, before
   any swipe. Under uiautomator it is the first read that has both sides inside the screen: E2 run 0's replay fails on
   its 4th read (C at 45), after 3 strokes, where it ran 6 strokes and 3 turns before
   (tests/interact/scroll-carousel-android.test.ts).
3. *The reply* (`interact/scroll-text.ts#unfitText`, a plain Error, as `stuck`). It is a failure, never a "visible"
   claim, and short: where the match is clipped and how much of it is drawn (said once), its size against the
   room-giving scroll view's — that scroll view quoted, the one whose size it was judged by — the reason, and the way
   out. Its head is the stuck sentence's at a scroll view's edge (`scroll-text.ts#clippedDrawnHead`, one spelling for
   both): "scroll_until … failed after 3 swipes — element is in the viewport but CLIPPED at left: 98% of it is drawn,
   and it is 948 wide (tree units), as wide as its scroll view scrollable (66,380 948x234): fully: true holds at one
   exact scroll offset only, which no swipe can be aimed at — drop fully: true, or accept what it shows. Last rect …".
   When it is larger, the reason reads "wider than …: no scroll offset shows all of it".

Rejected:
- a tolerance on "fully" (accept a few px clipped): it breaks the contract, and a 10-px shortfall is not rounding;
- a precision final approach (an exact-length drag, an overshoot and back): drags under 48 px are below touch slop,
  and the carry is unmeasured per app;
- only rewording the bound's text: honest, but it spends the whole budget.

**Consequences.** A match taller than a list the tree tells scrolls vertically, which "stuck" reported as "taller than
what of its scroll view the screen shows: no scroll shows it whole" after the stuck strokes, now fails `unfit` on its
first read. The stuck sentence keeps that wording where the screen shows less of the scroll view than the scroll view is
long, and wherever the tree does not tell the scroll view's axis. There is no cross-axis `unfit`: a row as wide as a
vertical list it is clipped across (cut at the list's left side) still gets the stuck strokes and the layout-defect
sentence, since no swipe of that list moves it there. A scroll view whose axis the tree does not tell (on Android a
Compose LazyRow, a RecyclerView or a ViewPager2, which carry no `scrollAxis`; under WDA one whose content is not laid
out past its frame) gives no `unfit` either, and its match runs as before: it may still run to the bound (residual 3;
inferring the axis is backlog D59). The golden says nothing of this change: golden against the base of main 870896f4
(v3), 0 of 1611 checks changed, 120 mismatches as before. Its `fully` rows judge only "claims visible", and
carousel-in-list's C at rest is cut at the screen's edge, its right side unknown.

**Residual.** Number 3 under "Residuals accepted": a target with a little more room than FIT_ROOM_PX, under about the
shortest stroke's carry, or as large as a scroll view whose axis the tree does not tell (backlog D59), can still run to
the bound.

**Device check.** Optional, for the next owner batch: Android E2 `left-fully` ×3, expecting `unfit` 3 of 3 within 3
swipes, with the wall time against batch-3's.

## Amendment: an untold scroll view's axis from the call's own evidence (2026-11-05, performance backlog D59)

**Context.** D52's `unfit` stop needs the room-giving scroll view to scroll on the axis the match is judged along "as
the tree tells it". On Android the tree tells an axis by class only (AXIS_BY_CLASS, adapters/android-tree-dialect.ts
today: ScrollView, NestedScrollView, ListView, GridView vertical; HorizontalScrollView, ViewPager horizontal). A Compose
LazyRow dumps as a plain `android.view.View`, a RecyclerView or a ViewPager2 by its own class, and none of them carries
an axis. Measured on batch-9 (Android API 33, main e734fedf, the lab's `carousel-lazy-free`, `left fully: true` after a
440-px pre-drag, 3 runs): C is 948 px wide in the 948-px LazyRow (66–1014), the case D52 stops on. Run 0 ran 6 strokes
and 3 turns to maxSwipes in 16.5 s and ended "stayed CLIPPED at left, 99 % … turned round 3 times", with C at 64 and
both its sides known. The round's own log said "room-giver container 66,380 948x234 axis UNTOLD → unfitAlong's axis gate
FAILS". Runs 1–2 landed within a pixel of 66, the `fills` hedge. The derived record is
tests/fixtures/d59-b9-lazy-predrag.json. Batch-9 also measured three of the conditions below on both free carousels (6
pre-drag reads): no axis told, the carousel C's nearest scroll view, and C cut at the carousel's own edges.

**Decision.**
1. *The inference* (`interact/unfit-axis.ts#inferredAlong`, pure, a new module). Where the room-giver's axis is
   untold, `unfitAlong` takes the axis it judges along as that view's axis only when all four hold:
   1. the room-giver is the match's nearest scroll view (`Clips.drawnIn`'s first `scrollers`);
   2. the call's direction runs along that axis;
   3. the match is cut on an edge along that axis that lies on the room-giver's own edge (the drawn frame's, within a
      pixel, `flushEdges`), and not at the screen's (`unknownPast`). In the round today, D52's own gates (the drawn
      frame is the judged one and is the room-giver's extent within FIT_ROOM_PX, no `unknownPast` side) already imply
      this one. It stays in the module as defence in depth, and only the module's own table can tell it apart;
   4. earlier in this call, a stroke drawn over the room-giver (both its ends inside it) moved the match along that
      axis, measured on the read after it (`CardMove`, below). Without this one, a row clipped at both sides of an
      untold column (a LazyColumn's) under a sideways call would read "as wide as its scroll view" across the
      column's axis, where D52 keeps the stuck and layout-defect sentences.
   A told axis always wins: the inference is asked only where the tree tells none, and a told axis across the
   judged one gives no `unfit`, as before. There is no new device call. The strokes are the ones the call sent anyway.
2. *The movement record* (`interact/motion-ledger.ts#cardMoves`, beside the ledger's other rules of "the same"). Each
   read after a stroke that finds the judged match as the same node (`nodeIdentity`), its position shifted more than
   FIT_ROOM_PX along one axis and no more than that across it (`motion-ledger.ts#cardMoved`), records that stroke as
   drawn and that axis. A size change alone is no move: a 2-px height change with the same top is jitter, not a
   stroke's carry. The cost: a card uiautomator cuts at the screen's left edge keeps its listed x at 0 while it comes
   in, so that stroke records nothing. The round passes the call's direction and these moves to `unfitAlong`, which
   now always takes them (`unfit-axis.ts#CallMotion`).
3. *The reply* (`scroll-text.ts#unfitText`). D52's text, with one clause after the quoted scroll view when the axis was
   inferred (`Unfit.inferred`): "… as wide as its scroll view container (66,380 948x234) (the tree does not say which
   way it scrolls: the swipes over it moved the element sideways): fully: true holds at one exact scroll offset only,
   …" ("up and down" for a vertical one). The agent is told why the stop was reached on a view the tree gives no axis
   for. A told axis's reply is byte-identical to D52's.

E2's course replayed on the lazy-free tree with C laid in the LazyRow (tests/interact/scroll-carousel-android.test.ts,
"D59") now fails `unfit` on the 4th read after 3 strokes, as the told-axis carousel does. Batch-9 run 0's own listed
rects (577, cut at the screen, then 64) fail after 1 stroke. The guards, each condition alone: no stroke yet, strokes that left C where it was, a call across
the carousel, strokes drawn off the carousel, a nested untold scroller nearest, C cut at the screen, 48 px of room. The
RecyclerView's View-cut card (listed cut to the carousel, never `clipped`) gets no `unfit`, as before; that is
backlog D68's second slice. A LazyColumn's row cut at both of its sides under a sideways call, unmoved or moved only up
and down, gets no `unfit` either, nor does scroll-sticky-cut's R (VA1's replay, its growth from under the header no
move; carried up through the list's bottom, 110 tall in 1238), whose outcomes are as before. Manual mutants from the module's .bak, each condition and the reply's clause
emptied to true or '': all killed, conditions 1, 2 and 4 and the clause by the round's tests too, condition 3 only by
the module's own table (implied in the round, above). The module is in the mutation scope (scripts/mutation/scope.json,
group core, floor 98): 100 % cold, 42 mutants, the cold run's groups core 199 s and lab 61 s.

Rejected:
- the axis from conditions 1–3 alone, as the backlog row first said: the LazyColumn case above;
- a probe stroke to measure the axis: a device call the strokes already sent make needless;
- a class list for Compose and RecyclerView: a plain `android.view.View` names nothing, and a RecyclerView may scroll
  either way.

**Consequences.** On the lab's lazy-free carousel, `fully: true` on C is expected to fail `unfit` within about 3 swipes,
not 6 and 3 turns (a live check after merge, lab only). Batch-9's runs 1–2 "reached" after 6 strokes, ending at 65
(1 px past the carousel's 66, within FIT_ROOM_PX, so not `clipped`) with the `fills` hedge. Batch-9 kept only their
first and last reads, not the course between. Their last read alone gives the same `fills` hedge as before. On E2's
6-stroke course from the same start (574), the one recorded for this card's shape, the 4th read has C at 45 with both
sides known after a stroke that moved it, and the call stops `unfit` after 3 swipes. So 2 of batch-9's 3 runs that
reached would likely now stop `unfit`, if their course read C clipped with both sides known on the way, which the
records cannot tell; the live check will. That stop is honest: C is as wide as the carousel, so only one offset shows
it whole, and a landing within a pixel of it under the `fills` hedge was luck, not aim. The golden says nothing of this change: golden against the
base of main (v3), 0 of 1611 checks changed, 120 mismatches as before; no golden row reaches the free carousels, and
the LazyColumn cells' `fully` rows have no along-axis move. A target the tree tells nothing of, met on a read before any
stroke of the call, gets no `unfit` until a stroke has moved it. Under uiautomator that read cuts the card at the
screen's edge anyway, so it needs a stroke regardless.

**Residual.** Residual 3 is narrowed. The "as large as a scroll view whose axis the tree does not tell" case remains
for a match whose rect the source cuts to that scroll view, and for one no stroke of the call has moved yet. The first
is a dependency, not a rule: a RecyclerView's (or a ViewPager2's) card is a View child, listed cut flush to the
carousel and never `clipped`, so D59 does not reach it. Should a dump ever list one clipped, D59 would apply to it as
to any other. That case is backlog D68's second slice. The inference does not depend on the
source, so under WDA it also covers a scroll view whose content is not laid out past its frame. The "a little more room
than FIT_ROOM_PX" case is unchanged.

## Amendment: a proven cut another swipe would most likely overshoot (2026-11-05, performance backlog D68)

**Context.** After D59 the RecyclerView half of residual 3 stays. On the lab's `carousel-recycler-free` C is a View
child exactly as wide as the carousel (948 in 948, 66–1014), and uiautomator lists it cut flush to the carousel, so it
is never `clipped` and never D52's or D59's `unfit`. ADR 0013's flush check takes it instead: the probe proves the cut,
each reveal travels half the room left on C's uncut side (course.ts#probeOf, REVEAL_ROOM_FRACTION), and a short drag
carries the card less than its length. Measured on batch-10 (Android API 33, main 139256a2, `left fully: true` after
the 440-px pre-drag, 10 runs; the derived record is tests/fixtures/d68-b10-recycler-convergence.json): strokes of
142, ~185, ~89, ~53, 48 and 48 px carried C ~1.0, ~1.05, ~0.77, ~0.61 and 0.5–0.58 px a px, so the reveals
converge like Zeno and all 10 runs ended `maxSwipes` after 6 swipes, C 15–28 px short, "… may still be cut there …;
raise maxSwipes or timeoutMs". The advice is wrong: more swipes end at `fills` within a pixel, or push the left side
out instead.

**Decision.**
1. *The rule* (`interact/aim-floor.ts#aimFloor`, pure, a new module). On a proven cut, the room left on the match's
   uncut side (`roomPast`) against the strokes of this call that proved it (`StrokeCarry`: each stroke's drawn length and
   how far the match grew, `revealedBy`'s growth). Of those no longer than the next reveal the course would draw
   (within FIT_ROOM_PX), the least carry counts; on a tie of carries, the shorter stroke is named. When the room plus
   FIT_ROOM_PX is under it, a further stroke would most likely push the uncut side out past the container rather than
   bring the cut one in, so none is sent (`Overshoot`, the stop's evidence). Most likely, not surely: a drag's carry varies a few px from one
   stroke to the next (Residual), and the rule keeps no margin for that — by the owner's decision, fewer wasted swipes
   and no wrong advice weigh more than the odd swipe that would have fit. A drag's carry rises with its length, so a longer stroke says nothing of
   a shorter one; with no stroke that short measured, there is no stop.
2. *The evidence* (`interact/flush-check.ts`, `Memory.measured`). Every stroke whose read was a fresh proof of a cut
   (`revealedBy`, the stroke handed back) is kept with that cut's edge and container, for the whole call (a read
   between that proved nothing, such as a held reveal D62 doubts, keeps them). Only the strokes over the same edge of
   the same container count. The verdict is a new one, `aim` (`FlushAim`), judged after the `axis` and `room` checks
   (with no reveal to send, the cut is the `FlushCut` as before) and before the budget: at the bound it beats the hedged
   `maxSwipes`. The next reveal's length is the plan's own, the one it would send: above the keyboard the read applied
   or the witness stood by (after the witness is asked, as for any reveal), so a keyboard that leaves the reveal no
   room gives the `FlushCut` (`room`), not this stop; at the bound, where no witness is asked, above the keyboard
   applied or already stood by. The ledger's
   `cardMoves` (D59) is not the measure: it records a position shift only, and a card cut flush on a left or top edge
   grows there without its x or y moving.
   ADR 0013's points 2 and 3 (a proven cut sends a reveal, or fails at the bound) no longer read whole with a reveal
   withheld, so that ADR carries a short D68 amendment pointing here.
3. *The stop* (`scroll-rounds.ts`, a new outcome `unaimable`). The round stops on the read, sending nothing. A D62
   retry already spent counts among the swipes, as every stroke does.
4. *The reply* (`scroll-text.ts#unaimableText`, a plain Error, as `unfit`) states what was measured and what it makes
   likely, never an impossibility: "scroll_until … stopped after 6 swipes, without swiping further — element is on
   screen but its right edge still lies on its scroll container's (66,380 948x234), where Android cuts a node's bounds
   to the container, and the last swipe toward it showed 27 px more of it — part of it likely lies past that edge
   still; in this call a 48-px swipe, no longer than the next would be, moved it 27 px, and only 15 px of room remain
   on its left side, so another swipe would most likely push its left side out past its scroll container rather than
   show it whole — act on the part that shows (a tap, or an assert on a child inside it), or drop fully: true; more
   swipes are unlikely to help. Last rect …". It never says "raise maxSwipes" and never claims the element visible.
   The flush cut's reply, where more swipes can help, is unchanged.

Batch-10's courses replayed on the recycler-free launch tree with C laid at the recorded x
(tests/interact/scroll-carousel-android.test.ts, "D68") draw the recorded strokes (142, 188, 89, 51, 48, 48 on run
8). Runs 1–4 and 7–9 now stop `unaimable` after 6 swipes (run 8 with `maxSwipes: 10` too: no 7th stroke). Runs 0, 5 and 6
(room 24, 28 and 27 px, least carry 24) end `maxSwipes` with batch-10's reply byte for byte. The guards: room no smaller
than the least carry (the next reveal sent), no stroke as short as the next measured yet, no stroke measured at all,
a proving read with no stroke handed back, a stroke measured over another edge or another container, a keyboard line
that leaves the reveal no room (the cut, `room`; before the witness, the witness). The told-axis and the D59 `unfit`
paths are untouched by construction (and pinned so, "D68: the aim floor leaves both `unfit` paths as they were"): a `clipped` match is no stop, so the flush check never sees it.
Their tests, the bounded list's S, scroll-sticky-cut's R, LV2's row and form-picker are as before. Manual mutants from
the .bak files, 17 of them: the comparison (`<=`, no pixel, reversed), the evidence (any stroke length counts, the
most carry, no measured stroke needed, the edge or container filter dropped, a sample without a stroke, no samples
kept, the last sample only, the stop after the budget), the round ignoring `aim`, and the reply (room and carry
swapped, "raise maxSwipes" back, the cut edge named as the uncut side). All were killed; "no samples kept" was killed
only after a test for the held reveal between strokes was added. Review round 1's 9 more: at the bound the keyboard ignored, an
unasked keyboard taken as stood by, no stop at the bound, the stop judged before the witness, and the reply's
impossibility, its dropped next step, room and carry swapped, "raise maxSwipes": all killed. One survived, equivalent
in practice: the stop judged on the reveal over the whole screen where a plan above the keyboard exists. The keyboard
only shortens that plan where the box above it is shorter than half the room, and a stroke no longer than that would
then have to carry the match more than twice its length to stop — beyond any Android drag measured (at most ~1.25 a
px; only iOS flings carry 2–3, and iOS never probes);
where the keyboard leaves no plan at all, the test above kills it. The module is in the mutation scope
(scripts/mutation/scope.json, group core, floor 94): 96.77 % cold, 31 mutants, 1 survivor (the carry tie's `b.drawn < a.drawn` as `<=`, equivalent: equal strokes give the same stop), after a test killed the first run's other survivor (93.55 %); the cold run's groups core 197 s and lab 61 s; after review round 1 the same score, core 207 s; after the code review the same, core 202 s.

Rejected:
- a margin for the carry's spread (stop only when the room is under the least carry by a few px): it would keep runs 1
  and 3 swiping to the bound for a ~20 % chance of a fit, and say "raise maxSwipes" in every other case of theirs;
- a short correction stroke: on a 948-in-948 card it cannot be aimed, and floor strokes are always `carried`, so every
  held one pays D62's extra stroke;
- reveals sized from the carry measured this call (backlog D68 option C): carry rises with length (0.5 at 48 px, 1.05
  at 183, 1.25 on the bounded list), so any one ratio overshoots S or gains little. Deferred;
- a fixed carry constant: it depends on the device and the app, and only this call's measured strokes say it.

**Consequences.** On the lab's recycler-free carousel, `fully: true` on C is expected to stop `unaimable` in about 7 of
10 runs, at the same 6 swipes (a live check after merge, lab only). The others stay `maxSwipes` hedged: one more
reveal could land C within a pixel, which is the `fills` hedge at best. T7's lv-d62 (in the performance backlog)
changes as follows. Its drop leg ended 42–44 px short with a dropped reveal and its retry, which is more room than a
48-px stroke carries, so it stays `maxSwipes` hedged. Its control (no drop, 17–18 px short) is now expected to stop
`unaimable`. Neither ever reads "fully visible". iOS has no clipping container, so it never probes and never reaches
this stop. The golden says nothing of this change: golden against the base of main (v3), 0 of 1611 checks changed, 120
mismatches as before. A replayed tree never moves, so no proof forms.

**Residual.** Residual 3 is narrowed again. A View-cut card as large as its carousel is now stopped once the call has
measured a stroke as short as the next one carrying it past the room left. Accepted with it (the owner's decision, for
fewer wasted swipes and no wrong advice):
- *The carry's spread.* On batch-10 the 48-px strokes carried C 24–28 px, 24 in 4 of the 20 samples. The rule takes
  the least carry of this call's own short strokes and keeps no margin, so runs 1 and 3 (24 px left, carries 26, 26
  and 27, 27) stop, although a further 48-px swipe carrying 24 would have landed C within a pixel: an estimated ~20 %
  chance each, at best the `fills` hedge. The reply says "most likely", not "cannot".
- *A card narrower than its carousel.* There the room is the card's slack plus what is left to travel, and a stroke
  that overshoots can be followed by one back that lands inside the window. The reviewer's example: a 920-px card in
  the 948-px carousel (c 10, 38 px of room, a 40-px measured carry) — the stop, where an overshoot and a stroke back
  might have landed it inside its 28-px window. The reply's "most likely … more swipes are unlikely
  to help" and its next step (act on the part that shows) cover it.
- It still runs to the bound when the room left at the bound is within a pixel of that carry or more (batch-10's runs
  0, 5 and 6), saying "raise maxSwipes", where one more swipe lands it within a pixel at best.
- A Compose card a little narrower than its carousel (`clipped`, never a flush stop) is not judged by this rule, and the
  "a little more room than FIT_ROOM_PX" case is unchanged for it.

## Amendment: a golden row for D52's `unfit` (2026-11-11, performance backlog T6d)

**Context.** D52's `unfit` was proven by replayed reads written for the test
(tests/interact/scroll-carousel-android.test.ts) and live (batch-6, T7a's carousel group), never by the golden: its
`fully` rows judged only "never visible where it is cut" (`scripts/differential/golden-spec/rows.ts#fullyRow`). No
captured tree draws a card as large as its scroll view CUT by that scroll view. At launch carousel-in-list's C lies
right of the clip (outside-scroll-view), and the L7 carousels' C has no frame and no node (CellTruth.absent). A replayed
tree never moves, so no stroke can bring it there. The L7 carousels could not give the row even drawn cut. A LazyRow's
or a RecyclerView's node tells no axis, and D59's inference needs a stroke that moved the card. A RecyclerView's card is
also View-cut flush, never `clipped`.

**Decision.**
1. *The cell* (`carousel-in-list-cut`, Android only, fixtures/apps/cells/edges.json, Edges.kt). It is carousel-in-list's
   page and its told-axis carousel: a Compose `horizontalScroll`, dumped `android.widget.HorizontalScrollView`, free (no
   snap). C is its only target. On appear the carousel is scrolled one card plus 8 dp (`CarouselLayout.CUT`), so C, as
   wide as the clip, is drawn cut 8 dp at the clip's LEFT edge. On averi_lab (density 2.75) that puts the carousel at
   970 px (the card's 948 and the cut's 22) and C at 44,380 948x234 in the clip 66,380 948x234 (partly-centre-in, 926 px
   showing). The cut is not "mid-card" on purpose. A card as wide as the clip, cut deeper than the clip's 66-px inset,
   runs past the screen's edge, where uiautomator cuts it (D17). Its side is then unknown, and it is never `unfit`. At
   most 24 dp, C (a clickable Compose node) is also listed whole, as E2 read C at 45.
2. *The row* (R-unfit, `scripts/differential/golden-spec/rows.ts#unfitRow`, in R-fully's place: the same key, verb
   `fully`). It is asked of a cut target (partly-centre-in, centre-out, sliver) where src's conditions
   (scroll-read.ts#unfitAlong) hold over the truth and the replayed tree (`unfitSide` in the same file). The tree lists
   the target whole, where the app reports its frame, within a pixel: a card listed cut flush to its clip is never
   `clipped`. Its scroll views are its own clip and every other the truth reports overlapping the clip and not lying
   inside it; the truth names no nesting, so such a scroll view stands in for an enclosing one. The drawn frame is where
   they all and the screen overlap: the panel as built, bands and all, as src's `fully` stop judges in it
   (standing.ts#inStopFrame, the usable screen's box cut by the keyboard line only); the system bands are judged after,
   as a region, outside unfitAlong. Along an axis, vertical first, the frame runs past the drawn frame, with both its
   sides on the screen. The room-giver is the smallest of its scroll views along that axis, and the tree tells its axis
   as that one (`scripts/truth/truth.ts#scrollAxisToldIn`: a `scrollable` uiautomator node at that rect whose class
   fixes its axis, by src's own android-tree-dialect.ts#AXIS_BY_CLASS). The drawn frame and the frame are each at least
   that room less 1 (FIT_ROOM_PX): an outer scroll view that cuts the room shorter keeps R-fully. The row asks `fully:
   true` toward the cut side and expects `unfit` (`scripts/truth/replies.ts#carouselReply`) after no swipe, with no
   inferred-axis clause. Any other reply is red, its kind said.
3. *The pins, before the capture.* tests/interact/scroll-carousel-unfit-cell.test.ts reads `CUT` from Edges.kt and pins
   the layout arithmetic and the truth's geometry from it. Over carousel-in-list's real dump with C moved to 44 and
   renamed, it also pins that `fully: true` left ends `unfit` on the first read, with no swipe and the reply's exact
   words. tests/differential/golden-rows.test.ts pins the row's choice, each condition by a fixture breaking it, and its
   judge. A synthetic capture built the same way (scratch only, not committed) replays to `ok C fully: R-unfit …` and
   `ok C tap: R-land`.

**Consequences.** The golden against main's base: 0 of 1667 checks changed. No captured target meets the row's
conditions, so nothing is asked differently until the capture. With it, golden is expected to show two NEW checks on
`android-averi_lab-api33/carousel-in-list-cut.xml`, both ok: C's R-land tap and C's R-unfit. A capture that disagrees
(another geometry, C listed cut flush, a reply other than `unfit`) is a finding, not a reason to edit the pins.

**Residual.** R-unfit is asked under uiautomator only. WDA's axis comes from a node's type or its content's extent
(wda-source.ts), which the harness does not read, and idb lists no scroll view. No iOS twin is built: the L7 carousel
cells are Android-only, and iOS has no clipping container that cuts a card's frame (a WDA card is listed where it lies,
D52's WDA twin is unit-pinned). D59's inferred axis stays live-only: a replayed tree shows no stroke that moved the
card. The soft keyboard's line, the one cut of src's judged frame, is not modelled (no edges cell shows a keyboard). A
scroller the replayed tree lists but the lab's state does not report is not seen by the harness (the lab reports every
scroll view its cells build).

## Amendment: the end proof over WDA's main scroller (2026-12-11, performance backlog A178)

**Context.** Before A178 a target not in the tree under WDA was stroked over the screen box (ADR 0010's A178
amendment): no scroll view was stroked, so `stroke-plan.ts#strokedContent` was undefined, decision 1's one-stroke
proof never applied to an absent target, and the call stopped on two unchanged trees. WDA's strokes now go over the
screen's own scroll view, the one drawn largest (`scroll-read.ts#mainScrollerOf`), so the read after each stroke asks
`Clips.contentToward` of it.

**Decision.** Nothing in the proof changes; where it applies does:
1. An absent target under WDA ends on decision 1's proof: one stroke that moved nothing over a scroll view whose
   listed content ends at its edge the stroke's way — `failed after 1 swipe (swiping up did not change the screen: the
   tree lists the content of … ending at its top — content exhausted)`, where two unchanged strokes were needed
   (unit-pinned up over `scroll-bounded`'s `upper`, tests/interact/scroll-end-turn.test.ts; live, the lab case
   `absent:scroll-top-edge-end`, down into the page's end). The live judge accepts that one-stroke proof
   (`scripts/truth/live-visibility.ts#judgeAbsentAtEnd`, `scripts/truth/replies.ts#screenUnchangedFor`), and only it:
   one swipe without the proof's words is still red.
2. A WDA scroll view that lists no content — nothing of some area but its scroll indicators and wrappers of nothing,
   as WDA lists an empty table (`scroll-clips.ts#Clips.mainScrollViews`) — is no main scroller. Stroked, a list
   holding only a wrapper would read `blank` (decision 6's refinement of 2026-10-21), no proof and no unmoved
   evidence, and the strokes would run to maxSwipes. Left out, the strokes go over the screen box and two unchanged
   trees end the call, as before A178 (tests/interact/scroll-end-turn.test.ts pins it for an empty table listed with
   its wrapper and two indicators, and that an Android dump with nothing clipping, an empty RecyclerView's, still ends
   so). Since A188 (2026-12-23) wrappers of nothing that run on past the frame are content along the axis they run on: a list of bare
   rows is stroked along it and ends on decision 1's proof (ADR 0010's A188 amendment).
3. The first residual under "Consequences and residuals" (a lazy list resting on a row boundary, one untaken stroke a
   false proof) now applies to absent targets under WDA too, where the two-stroke stop held them before.

**Golden.** 1 check of 1842 changed (ADR 0010's A178 amendment: form-picker's sheet strokes); no golden row holds an
absent target under WDA. Gate C owed: `wda-visibility` (`absent:scroll-top-edge-end` now one swipe), `wda-forms`
(form-picker's sheet cells), and an empty-state table on WDA (two unchanged screen-box swipes).

## Amendment: the final approach planned under the carry's spread (2026-12-12, performance backlog A200)

**Context.** Residual 1 came back at Gate C on d7762d29 (L at 1945, 25 pt past its window 1172–1920). Traced live on
the lab simulator (2026-12-12, averi's plan and every read of each call logged; 60 calls,
docs/truth/live-records/a200-carry/ios-wda-carry-a200.json): the full first stroke (488 pt) is sampled at the read
right after it, about 2.4 s on, while its fling still runs — 1.67–1.90 a point (L 814–925 pt on). The cut second
stroke then carried L 2.38–3.22 a point of its own travel to rest, the first fling's tail with it; its read too came
mid-fling, 112–199 pt short of where L came to rest. Planned over the sample alone, the stroke for the window's
middle (1546) rested L 250–401 pt past it, in 5 of 26 calls past the window. Where the first read had changed L's
height by a point (64 → 65) no sample was kept, the stroke was planned over UNMEASURED_CARRY (2.8) and L rested near
the middle (1524–1642, 23 calls).

**Decision** (`stroke-plan.ts#carryReach`). A measured stroke is planned for the window's middle at the middle of
the carry's spread — from the largest sample (a read mid-fling, taken as the least the stroke carries) to
UNMEASURED_CARRY (or the needs' own `unmeasured` carry; the sample when larger) — but never short of what lands the
target on the window's near edge at the sample. Whether one stroke can skip the window is judged at the spread's top
too. Both are heuristics fitted to `lower` and sheet-long-list, not bounds: 2.8 is a margin (cut strokes carried up to
3.22), and the midpoint is where those two cells' rests fell inside. The near-edge floor is for a window narrower than
the spread (a `fully` row nearly as tall as its scroll view): there a stroke for the spread's middle lands short at
the sample, and the strokes after it, at the 48-pt floor, can swing past the window and back until the budget is
spent; landed on the near edge, the round stops, or the spread's top carries it past and one stroke back brings it in.
Nothing changes before a sample (the first stroke's cut over UNMEASURED_CARRY, the carousel's), nor on Android (no
tree there offers a sample).

**Measured** (sheet-long-list, `scroll:` and `carry:sheet-long-list.L`, WDA; base c0dbfcc8 with the trace only,
head this change before its near-edge floor, which plans none of head's recorded calls differently — the floor is
131–215 pt against travels of 293–328, replayed in tests/interact/scroll-short-view.test.ts; batch 2 interleaved base
and head round by round):

| | calls | L at rest (offset) | past 1920 (`carry:` of them) | with a sample: travel of the cut stroke | with a sample: rest |
| --- | --- | --- | --- | --- | --- |
| base, batch 1 | 20 | 1550–1947 | 2 (1) | 367–422 pt | 1796–1947 (16 calls) |
| base, batch 2 | 20 | 1446–1947 | 3 (2) | 328–428 pt | 1808–1947 (9 calls), and one at 1446 after a turn (3 swipes) |
| head, batch 2 | 20 | 1524–1733 | 0 | 293–328 pt | 1632–1733 (11 calls) |

`carry:sheet-long-list.L` alone: base past its window in 3 calls of 20 (at most 1940.7; the 1947 is a `scroll:`
call), head in none of 10. Every head call stopped on L after 2 swipes, no turn. idb, the control (no scroll view
listed, so no carry model): `scroll:sheet-long-list.L` failed at maxSwipes, not found, in 7 calls of 7, base and head
alike (its KNOWN entry stands). The evidence for the strike is mostly the shift, not the count: only 11 of head's 20
calls planned over a sample (the others took the unmeasured path, unchanged), and at base's rate (5 past of 26) 0 of
11 would come by chance about one time in ten; the sampled rests moved from 1796–1947 to 1632–1733, 187 pt and more
inside the far edge. The entry `ios wda carry:sheet-long-list.L` is struck off scripts/truth/live-known.ts.

**Residual.** How low a sample reads depends on when WDA's read lands in the fling: an earlier read gives a lower
sample, and the plan lands further past (tests/interact/scroll-short-view.test.ts drives a read showing 0.8 of a
carry into the window; at 0.7 it would rest past). Residual 1 stays as that bound.

**Cost.** Where a sample was measured, the cut stroke is shorter than before: on `lower` (LV5's cell) the fourth stroke
travels ~58 pt where it travelled ~63, F still landing in its window at every carry 226–263 pt a stroke. In a window
narrower than the spread the near-edge floor keeps base's stops: a sweep of the drive model over `lower` (F 64–170 pt tall,
2.1–2.44 a point, `fully` or not, 8 swipes) ran out of swipes in 10 of 56 cases at base, 16 before the floor, 11 with
it (the one more: F 170 pt tall in the 180-pt `lower` at 2.3, the fourth stroke 106 pt where base's was 108). **Golden**:
0 checks of 1854 changed.
