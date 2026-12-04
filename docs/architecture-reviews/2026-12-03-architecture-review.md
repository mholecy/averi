# Architecture review, 2026-12-03

Base: `main` at c4b643e5, the review's HEAD (reviewed on test/w9-ios-captures, which was `main` plus two test commits
at the time; both are on `main` now). Read-only review; the backlog rows it filed are A146–A156 in
docs/plans/2026-10-30-performance-backlog.md, one per Strong candidate.

## Method

Thirteen Opus reviewers. Eleven took one area each: the Android adapter; the iOS adapter stack; the adapter contract
(src/adapters/types.ts and the test fake); ui-tree reading; ui-tree geometry; interact scroll; interact fill; interact
keyboard and tap; verify pixels; verify text and OCR; flow, run and mcp. One scanned across the layers (imports, fan-in,
comment share, test entry points). One read everything since the 2026-12-01 audit, 305b172b..c4b643e5 (207 non-merge
commits), for row chains that kept reopening one concept and for depth an earlier review won that later fixes undid.

Each reviewer used the deep-module vocabulary (mattpocock-skills:codebase-design: module, interface, depth, seam,
adapter, leverage, locality, the deletion test), read ARCHITECTURE.md for the domain words, the ADRs of its area, the
2026-11-17 review (A67–A79), the 2026-12-01 audit (A82–A105) and the backlog's verdicts, and took churn as evidence
(`git log --since=2026-11-17 --stat`, files that change together, files whose commits are mostly fixes). A candidate
names its problem with evidence, the deeper module it proposes, what that deletes, a cost (S/M/L), its risk (device,
golden) and a strength: Strong, Worth exploring or Speculative. Nothing the backlog already decided is proposed again
without new evidence. The orchestrator merged the reports (claims two reviewers made independently are marked so),
checked the two contradictions between reviewers in the code (below) and ranked the result: 11 Strong, 17 Worth
exploring, 7 Speculative.

The churn since the audit is concentrated: read-tree.ts 17 commits, engine.ts, android.ts and the verify asserts next.
The row chains are the strongest evidence in this review. The screen-change rule ran A102 → A115 → A128 → A136 → A139 →
A141 → A145 (with A142 and A143 beside it), about twenty commits in rounds w3 to w8; the WebDriverAgent lifecycle took
A90's nine commits (the fix and six review rounds) and left A108 deferred; the fill's read after focus ran A88 → A107 →
A125; Android's dump read A100 → A114 → A121; the clocks A115 → A127 → A133; the `__proto__` keys A97 → A113 → A122.
One regression of depth: A67 made src/ui-tree/node-words.ts the one module that names a node, and src/verify/assert.ts
has since grown a private `textWords` of its own (S4).

## Candidates, by rank

### Strong

**A146 (S1). Screen identity becomes its own module, out of the read seam** (ui-tree reading and the since-audit
reviewer, independently; cost S; no device; golden Changed 0, a pure move).
src/ui-tree/read-tree.ts holds two concepts with different callers. The poll (`pollTree`, the read seam, the timeout
words) serves the engine, verify and resolve; screen identity across two reads (its screenIdentity, sameScreen,
anotherScreen, screenChangedUnder, keptScope, touchedPersists, nodeIdentity, listedOnce and treeFingerprint; since A146
src/ui-tree/screen-identity.ts#screenIdentity and its neighbours) serves scroll-rounds, stroke-plan, fill, fill-refetch
and the motion modules. Of read-tree's 17 commits since the audit, 13 touched only the identity half (A128, A136, A139,
A141, A145, w7, w8). `anotherScreen` is exported only for tests, the 1,168-line tests/ui-tree/read-tree.test.ts mixes
both halves, the identity rule is not in scripts/mutation/scope.json, and ARCHITECTURE.md does not name it, though ADR
0018 carries five amendments for it. Proposal: the two-reads facts move to a ui-tree screen-identity module, a pure leaf
that joins the mutation core group; read-tree keeps the read seam, `pollTree` and the timeout words; `anotherScreen`
becomes private. A145's reopen condition ("given the stroke's direction") then has a module to land in. No ADR conflict;
a short pointer in ADR 0018 is optional.

**A150 (S2). One decision for why a wait ended unanswered: read failed, bare, or missed** (ui-tree reading, with the
cross-cutting reviewer's bare cure; cost M; no device; golden rows change only where a drift proves real).
src/ui-tree/miss.ts#missOf claims to be the one not-found decision, but its `unread` carries no error and the bare
reading (src/ui-tree/bare-tree.ts#bareReadingOf) is outside it. Each timeout ending rebuilds the order "read error, then
bare, then miss" on its own: src/flow/engine.ts#pollUntil, src/interact/resolve.ts#notFound and the verify tail in
src/verify/poll-verdict.ts. "last UI tree read failed" is spelled five times (read-tree.ts's `READ_ERROR_OPEN`,
poll-verdict.ts, the element assert in assert.ts, scroll-text.ts's `TREE_READ_FAILED`, engine.ts's
`readFailed`), and poll-verdict quotes the whole error where `readErrorLine` keeps its first line. The presented-alone
advice is a ternary in three layers (verdict.ts, src/mcp/tool-text.ts#snapshotNote, engine.ts#presentedCause); A124
changed seven files in four layers. Two drifts follow from the code but are not pinned: a present assert on a bare tree
gets the active-window hint instead of the bare words, and a spinner-only presented layer gets "close it first" from a
tap and "a longer timeout" from a wait. Proposal: miss.ts owns why the wait ended, `unread` (with its error, first line
only) | `bare` (with the reading and its cure) | presented | active window | zero area | none; callers keep only their
headline; A124's spinner exception is decided once. Builds on A68 and A137; ADR 0018 decision 5's precedence stays and
gains `bare`.

**A154 (S3). WebDriverAgent's runner life and port claim behind one seam inside WdaServer** (iOS adapter and the
since-audit reviewer, independently; cost M; golden Changed 0; Gate C).
src/adapters/wda.ts#WdaServer holds the build, the runner process, the port claim and the HTTP routes over about a dozen
mutable fields with identity guards. A90 took nine commits (68892add to dd032bc6), each fixing a new interleaving.
`portClaim` is written in six places; "a stranger's look disowns the port" is spelled at four call sites
(#sourceAttempt, #drainPort, #claimFreePort, #awaitReady). ADR 0046's A90 amendment records that `startChild`'s kill is
unreachable from the public surface, so mutation testing cannot check it, and A108's concurrent stop stays deferred
because the fields cannot express it. Proposal: the runner and the port move behind one internal module whose state is
one discriminated value (none → spawned → up → exited → draining → drained or stayed), owning the claim, the spawn, the
wait until ready, the look (which records a stranger itself), the drain and the stop; WdaServer keeps the routes, the
session and the one-restart policy. tests/adapters/wda.test.ts runs unchanged first as the net. Keeps ADR 0046's A90
amendment exactly; A108 gets its home but stays deferred.

**A147 (S4). An assert's subject named by node-words, not by a second `textWords`** (verify pixels and the since-audit
reviewer, independently, checked in the code; cost XS–S; no device; golden Changed 0 if byte-identical).
A67 made src/ui-tree/node-words.ts the one function that names a node. Since the audit, src/verify/assert.ts has grown
#contentWords, #textWords and #typedLength with A103's rule of its own (a partly masked input is said by its length),
in four commits on one day (99f044dc, b514d3ff, c3b14e6b, 7bb4637e), and src/verify/text-hint.ts#textHint quotes the
subject a third way, with `JSON.stringify` and without that rule. The next masking shape has to be fixed in two places.
Proposal: a third `subject` policy in src/ui-tree/node-words.ts#NamingPolicy that quotes, except that a partly masked
reading of an input not known to be plain is said by its length; the assert and the hint both call it; assert.ts's
`textWords` and `typedLength` are deleted. Brings the code back in line with ADR 0043's A54 and A103 amendments.

**A155 (S5). A planned stroke answers once: send, hold or refuse** (interact scroll; cost S–M; no device; golden
Changed 0).
"May this stroke be sent?" is spread over three optional fields of src/interact/stroke-plan.ts#StrokePlan (`presented`,
`noRoom`, `across`) that each send site must remember to check, and the types allow a `noRoom` plan that still carries
points. There are three send sites: the round's tail in src/interact/scroll-rounds.ts#round, #centreStroke (safe from
`across` only implicitly) and the flush probe (src/interact/stroke-plan.ts#planProbe, src/interact/flush-check.ts). The
confirm line is written twice in the round. The across fix's review (a7dcafec) had to add one test per site, and D89 is
open with more paths. Proposal: the plan returns a union, send (points and duration) | hold (the surface) | refuse
(no room or across, with its facts); all three sites go through it and `round()` gets one branch. Builds on ADR 0010's
2026-12-03 amendment; it is the part of ST3 that has new evidence.

**A152 (S6). A stroke's room measured once and quoted as measured** (interact scroll; cost S; no device; golden
Changed 0).
The room above the keyboard line and the floor that applies are worked out three times:
src/interact/stroke-plan.ts#roomIn, #roomOfNamed, and again in src/interact/scroll-text.ts#noRoomText, which re-derives
`sidewaysCovered ? TOUCH_SLOP : MIN_STROKE_BOX` and which side was measured. Audit B-10 (A89) was this rule broken in two
of the three places, and its fix and its review each changed both files. Proposal: one measure in stroke-plan (room,
side, floor, keyboard); #NamedNoRoom carries it whole; `noRoomText` only words it, and scroll-text stops importing the
floor constants.

**A153 (S7). The optional tap runs through runStep like every other step** (flow, run, mcp; cost S; golden Changed 0;
Gate B).
src/flow/engine.ts#runOptionalSteps calls `resolvePresent` and `tapSpec` directly, then rebuilds the failure policy of
#runStep and #failed by hand: it spells "not skippable" a second time beside #notSkippable, and a `sighted` local tells
a probe's miss from the tap's. Both audit P1s in flow landed in this bypass, A84 (an `{android: {tap}}` missed) and A84a
(a terminal error logged as an optional ✗), and both were fixed with more special cases (857b39ef, 06787b99);
#OptionalNotSkipped changed in four fixes, #isTerminal in six. Proposal: the presence window becomes a mode of the tap
step, so `runOptionalSteps` calls `runStep` with a presence budget and the tap probes, then taps; `runOptionalSteps`
keeps two jobs, rethrow a terminal error or write the skip line. Keeps ADR 0030's A84 take order (`forVerdict` on the
probe, then the settle's first sample); the read-count tests guard the hand-off.

**A148 (S8). The recognizer's fold answers the match question too** (verify text and OCR; cost S; no device; golden
Changed 0).
ADR 0025 gives equality a deep answer (src/verify/ocr-fold.ts#readingDifference), but for a `match:` pattern
text-parity's `foldedMatch` and `readingFoldMatch` (deleted by A148 for src/verify/ocr-fold.ts#readingMatch) assemble
the answer from four low-level exports (#ocrFoldPattern, #foldFree, #readingFolds, #ocrFold in ocr-fold.ts) and must
know the attempt order, the RegExp try/catch and the fallback. Twelve of the thirteen fold commits touched both files.
ocr-fold.ts (538 lines) has no test file of its own and is tested through 57 `evaluateOcrAssert` calls that build
OcrLine boxes. Proposal: a `readingMatch` beside `readingDifference` owns the attempt order and the never-throw rule;
the three helpers become private; `foldedMatch` and `readingFoldMatch` are deleted; the fold is tested over strings.
ADR 0025 applied, not reopened.

**A151 (S9). Android's keyboard-region trust rules move behind the keyboard oracle** (Android adapter; cost M, about
eight test files fake `touchable`; golden Changed 0; Gate B).
src/adapters/types.ts#KeyboardOracle's `touchable()` (A151: now `panels(band)`) hands a raw `KeyboardTouchable`
(`{witness, region}`, "raw facts, no policy") up across the seam, so the rules for trusting an API 33 `dumpsys
window InputMethod` read (the input method's shown, the region holding the band byte for byte, Skia merging the
panels) live in ui-tree/keyboard-cover.ts's `panelsBeyond` (A151: now src/adapters/android-wm.ts#panelsBeyond), with a
stderr notice kept in a WeakMap. One fact is spread over four files
(with src/adapters/android.ts#AndroidAdapter.keyboardTouchable and src/adapters/android-wm.ts#parseTouchableRegion), and
the live judge in scripts/truth/live-forms.ts rebuilds it across both layers. With one producer and one consumer the
raw seam is hypothetical. Proposal: the oracle answers the panels beyond a band (`{panels, whole}`); `panelsBeyond` and
`RegionRefusal` move to android-wm.ts and the notice to the adapter; `panelGap` stays in keyboard-cover, as ADR 0027
has it.

**A156 (S10). Clips answers "the scroll views a node lies in", in every dialect** (ui-tree geometry; cost S–M; golden
Changed 0; Gate B and Gate C).
src/ui-tree/scroll-clips.ts#Clips offers two answers: the clip chain (`Clips.scrollersOf`, #Clips.cutChain since A156,
empty on every iOS tree) and #Clips.drawnIn's scrollers (not told on idb). interact chooses between them six ways
(stroke-plan.ts's `targetScrollers`, scroll-read.ts's `scrollViewsOf` (src/interact/scroll-read.ts#drawnScrollViews
since A156), scroll-rounds.ts's `insideScrollView`, margin-memo.ts's `nearestScrollView`,
src/interact/flush-check.ts#flushOf, src/interact/keyboard-dismissal.ts#blankPoint, with within.ts beside them) and
explains the dialects from inside interact, against the A45 seam. The mix caused 958bd279 (WDA strokes over the screen
box), and its fallback went into interact. margin-memo asks the chain alone, so on WDA it never carries an eyes answer
across a stroke, and nobody has decided whether that is meant. Proposal: `Clips.scrollViewsOf(node)`, nearest first,
resolved by dialect inside scroll-clips; the chain is renamed for its two remaining askers (flush-check, later-edges);
the six interact helpers are deleted. A75 moved the clips; this deepens them.

**A149 (S11). The privacy rule judged at the tool interface, over the truth corpus** (cross-cutting; cost M; no device;
new golden rows).
ADR 0043's A54 rule (no reply quotes an input's own text or a typed value) is pinned by four hand-written sweeps,
1,036 lines in all (tests/adapters/typed-text-leak.test.ts, tests/interact/fill-leak.test.ts,
tests/interact/node-words-leak.test.ts, tests/verify/assert-leak.test.ts), each written after a leak (A17, A54, A66,
A67, whose sweep found the leak "real in every path"). A new sentence path is covered only if someone adds it to a sweep.
Golden already replays five verbs over the Android truth files, filled inputs among them (form-prefilled.xml), but
scripts/differential/golden-spec holds no privacy judge. Proposal: one golden leak judge, for every replayed reply and
every input value in the replayed tree, no four-character run of the value appears unless the call's own arguments hold
it; the exceptions are named, and a sentinel transform of the recorded values is added. The four sweeps stay as pins. A
real leak it finds becomes a fix row. Reinforces ADR 0043 and ADR 0020.

### Worth exploring

No rows are filed for these; each is analysed before any implementation, if it is taken up.

- **The field before typing: one owner of the read after focus** (interact fill; M; contested, see below).
  src/interact/fill-landing.ts#postFocusReadOf decides whether to read after focus, but its inputs and effects belong to
  src/interact/fill-refetch.ts#fieldRefetch (the twin guard), src/interact/fill-type.ts#typeAndConfirm (the `whereTyped`
  baseline) and a closure in fill.ts. Deepen fill-refetch to own the decision, the read, the twin guard, the baseline
  screen and the start of typing. Contradicts ADR 0028's A28 amendment ("one pure table").
- **Android's dump read knows which failures no wait cures** (Android; S + S; Gate B and an owner decision).
  src/adapters/android.ts#diagnoseDumpFailure already tells a missing, offline or hung device from a slow host but
  returns a plain Error, so Android never throws src/adapters/types.ts#PersistentReadError and every poll round on a
  vanished emulator pays a dump and a get-state until the deadline (D20's shape). A DumpReader that throws a terminal
  error where get-state proves waiting cannot help; which answers are terminal is the owner's call. Extends ADR 0036.
- **Android's window-manager reads and the band's lifetime in one module, adb's doors as its port** (Android; M; Gate
  B). `dumpsys window displays` is spelled inline twice and "fail open within 2 s" six times in android.ts; the band
  lifetime (three A100 fixes) is tested only through `viewport()`. Do not merge the two displays reads (D13).
- **The fake stands in for a whole platform: android and ios profiles** (adapter contract; S–M; tests only).
  tests/helpers/fake.ts#FakeAdapter defaults to `platform: 'android'` with iOS's facts, so Android-measured tests run
  on capability mixes no device has; `typingDelivery` is optional though both adapters set it. Two named profiles,
  compared key by key on src/ui-tree/read-handoff.ts#ADAPTER_SURFACE against the real adapters. Meets A5's precondition.
- **The stored baseline as one module** (verify pixels; S–M). About 240 lines of assert.ts
  (src/verify/assert.ts#screenshotVerdict, #createdBaseline, #iosBandRows) and 135 of capture.ts
  (src/verify/capture.ts#captureBaselineFrame, #BaselineFrame) serve the screenshot assert alone. Reopens the
  2026-11-17 "not worth it, only with A5" with new evidence: A86's five fixes, audit B-13 and B-27.
- **The screen: one witness per read, and UsableScreen owns its cuts** (cross-cutting and ui-tree geometry, merged; M;
  Gate C for iOS landscape). Nine `viewport()` reads above the adapters apply at least five failure policies; callers
  cut the box themselves, and keyboard-dismissal's hand-written cut skips the portrait-only rule. A69, A85/B-12, A89 and
  A102 belong to this family.
- **The eyes' order evidence lives with its judge** (verify text; M). About 180 lines of src/ui-tree/eyes.ts
  (#pairQuestion's bands and strips) are read only by src/verify/eyes.ts#judgeOrder; 12 of 20 commits change both
  files. ADRs 0024 and 0026 need a wording update, no decision changes.
- **A pixel standing carries the covers it judged** (ui-tree geometry; S–M). src/ui-tree/standing.ts#pixelStanding runs
  src/ui-tree/draw-order.ts#exposure twice and holds two cover lists; the eyes' questions read the touch list for a
  pixel judgement. Verified in the code, not measured on a fixture; P-05 decided this on speed alone.
- **The tap's pipeline belongs to tap.ts** (keyboard and tap; S–M). src/interact/tap.ts#tapElement is three lines; the
  tap's real module is src/interact/keyboard.ts#resolveClearOfKeyboard, which calls
  src/interact/tap-judgement.ts#judgeTap three times.
- **One in-tree hiding chain for the guard and the post-fill dismissal** (keyboard and tap; S; Gate C for iOS). Both
  run ADR 0022's chain, and dismiss hand-rolls its own (src/interact/keyboard-in-tree.ts#inTreeModel); they drifted.
- **One shortfall, decided by the round and only worded by the text** (scroll; S–M; golden Changed at least 1,
  declared). src/interact/scroll-text.ts#notInViewportText re-derives where a target stands short for `presented` and
  `across`. A sibling of A70.
- **WebDriverAgent's build belongs to the machine** (iOS; S–M). The build is one per Xcode and DerivedData path but lives
  in a per-simulator WdaServer, so two servers can first-build into one DerivedData at once. Reasoned, not measured.
- **IosAdapter asks the tree source, never its kind** (iOS; S). src/adapters/ios.ts#IosAdapter.keyboardAdvice branches
  on the source's `kind`, and under `auto` the advice names a setting the user never wrote.
- **One recognizer reading for the text table and the ocr assert, with one shared fake** (verify text; S–M). The
  reading derivation is written twice in text-parity.ts; about 28 inline `OcrEngine` fakes, one of a drifted shape.
- **A contract the run can use, decided in one module** (flow, run, mcp; S; golden Changed 0).
  src/run/verify.ts#loadContract, #contractProblems (exported for tests) and #contractRefusal spread one decision; A116
  was fixed at the caller.
- **idb's flat-list chrome as one module** (ui-tree geometry; M; golden Changed 0). What idb's flat list hides is
  reconstructed across draw-order.ts (#firstContent, #keyboardOf, #tabBarsOf, #readingBreak, #bottomPinned),
  geometry.ts, soft-keyboard.ts, reading-order.ts and keyboard-position.ts. P2's one walk must stay.
- **Each fill fact type beside its one producer** (interact fill; S). src/interact/fill-facts.ts writes each rule a
  second time at the type; 680644bd reconciled one rule across five files. Runs against the 2026-11-17 "one owning
  module per fact" verdict.

### Speculative

- The course owns when it turns (scroll): `round()` checks the turn budget twice around calls into the course; the
  course is stable, so the payoff is small.
- typeAndConfirm answers in ReadBack (fill): two vocabularies for one outcome with a ternary of about thirty lines
  between them in fill.ts.
- The iOS liveness ladder (ADR 0039) in one module (iOS): three fields of adapter-lifetime state, one caller, low churn;
  borders A15.
- One keyboard member, window or in-tree (contract): `keyboard?` and `keyboardAdvice?` allow a meaningless pair, and
  `readKeyboard` drops the advice. A type-level gain; with the fake profiles if at all.
- The keyboard's covered region as one shape for every verb (keyboard): ADR 0027's gap is applied only in
  src/interact/scroll-read.ts#inGap, and the tap aim keeps the false refusal the audit noted. M–L, needs a floating-Gboard
  cell.
- An elapsed clock that answers deadlines (since the audit): src/util/clock.ts#monotonicNow is a pass-through, and
  "start no step you cannot finish" is spelled five times. One real bug so far.
- Comments obey the layering (cross-cutting): 213 of 1,670 `path#symbol` pointers point up a layer. The owner's comment
  policy, not an ADR.

## The contested candidate

The fill reviewer ranked "the field before typing" Strong: A88, A107 and A125 were each a bug in how
`postFocusReadOf`'s table and its three consumers combine, the table's own tests pinned A125's hole as correct, and
750d933f found the table's doc wrong. The since-audit reviewer rejected it: after A125 every typed fill without a sole
id reads after focus, so the class is closed. Both are true of the code; the chain is real, and no fourth bug has come
since A125. It stands as Worth exploring, and ADR 0028's A28 amendment is reopened only if another row in this chain
appears.

The other contradiction was settled the other way: the cross-cutting reviewer found A67's depth holding, the pixel and
since-audit reviewers found assert.ts's second `textWords`. The code has it, and it is A147.

## Side findings

Not deepenings; none is filed as a row here.

- ARCHITECTURE.md §Orchestration gives a reason for run/ that is untrue: src/flow/engine.ts already imports verify/.
  The split is real; the sentence needs a doc fix.
- The `__proto__` keys took three rows (A97, A113, A122) before src/util/record.ts#recordRefusingProto, and nothing stops
  a new bare `z.record`. A guard in the style of tests/util/clock.test.ts would be cheap.
- margin-memo on WDA: the nearest scroll view is always undefined there, so an eyes answer is never carried across a
  stroke, and no decision is recorded (A156 keeps it pinned; the decision is its own row, measured on Gate C).
- tests/verify/assert.test.ts passes an OcrLine of the wrong shape (`box: {…}`) hidden by `as never`.
- src/interact/keyboard-dismissal.ts#blankPoint has a `target === undefined` branch that production never reaches and
  no test covers.
- The two suspected not-found drifts of A150 (a present assert on a bare tree, a spinner-only presented layer) come from
  reading the code; each needs a red test before it is called a bug.

## Found fine

No upward imports (26 cross-layer pairs, three type-only back-edges); no platform branch in ui-tree or interact; one
FakeAdapter at the adapter seam; ADR 0043's failure-text seam (each exec and failure-text fix stayed in its file); the
read seam (two pinned raw reads); src/flow/engine.ts, long but one interface, tested through it; the KeyboardModel seam,
two real adapters; `round()` in scroll-rounds, 435 lines behind a small interface and tested through `play()`; the
dialect seam on Android; draw-order and standing each one concept.

## Order

Decided after the review, as five serial rounds that never overlap; each row is one implementation loop.

- R1, no device: A146, A147, A148 and A149 in parallel. A146 merges into the round branch first and A149 is rebased on
  it.
- R2: A150 and A151 in parallel, each analysed first; Gate B before the merge.
- R3: A152, A153 and A154 in parallel, A154 analysed first; Gate B. A154 merges on its own (`--no-ff`) and owes Gate C.
- R4: A155 alone; Gate B. A156's analysis starts at R4's start.
- R5: A156 alone; Gate B, and it owes Gate C. margin-memo's WDA behaviour is pinned, not changed; whether it should carry
  an eyes answer is decided in a row of its own and measured on Gate C.

The owner runs Gate C once, after R5, for A154 and A156 together.
