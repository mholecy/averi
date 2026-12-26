# 46. The iOS tree source is WebDriverAgent when it comes up

Status: accepted 2026-11-12 (performance backlog rows A41, decided by the owner, and A41a,
docs/plans/2026-10-30-performance-backlog.md). Golden unchanged: every recording pins its source. The next Gate C checks
the default block (see Acceptance). Amended 2026-11-12 (A41b: a launch pre-warms WebDriverAgent just after `simctl
launch`, never awaited, and only with its build cached) — see the amendment below. Amended 2026-11-12 (A44: the probe's
cadence before auto-tap, its `clearState` launch last; an unproven required part makes the report INCONCLUSIVE) — its
section. Amended 2026-11-13 (A40: residual 4 is kept; idb gets no non-ASCII path) — its section. Amended 2026-11-13
(A41d: a launch awaits WebDriverAgent's bring-up before `simctl launch`, replacing A41b's background pre-warm) — its
section. Amended 2026-11-17 (A72: the tree source owns its start, its fallback and its typing) — its section. Amended
2026-12-01 (A90: an up WebDriverAgent is asked nothing before a call; it is spawned only onto a free port, which is
drained on shutdown, at a failed start and before the one restart) — its section. Amended 2026-12-04 (A154: the runner
and the port's claim are one state value) — its section. Amended 2026-12-04 (A173: a stranger's look kills our
xcodebuild, so nothing reads as up while a stranger answers on the port) — its section. Amended 2026-12-11 (A179:
`keys()` and `source()` send only while the start they found up still is, and never fall back to no start) — its
section. Amended 2026-12-11 (A190, A174: tests only — the two A179 guards no test pinned, and the drain's escalation
tested on the runner) — its section. Amended 2026-12-12 (A175: a spawn's own exit is `quit`, and only a start that
comes up takes a number) — its section. Amended 2026-12-12 (A191: each start opens a WebDriver session, and only an
answer carrying it is our runner's; a lost session gives the start up instead of being made again) — its section.
Amended 2026-12-12 (A217: `activeAppInfo` asked while a start's session is being opened waits for it) — its section.
Amended 2026-12-12 (A224: `activeAppInfo` with no start up fails as not up, nothing sent) — its section. Amended
2026-12-12 (A216: A191's session measured on the lab simulator — live answers carry it, nothing refused, no cost) —
its section. Amended 2026-12-23 (A237: SpringBoard's tree with an app in front is read again, then refused) — its
section. Amended 2026-12-25 (A248: `/source` is asked without the attributes nothing reads; a start is looked at every
100 ms) — its section. Amended 2026-12-26 (WebDriverAgent listens on loopback alone) — its section. Amended
2026-12-26 (a failed `/source` restarts only the start it was sent on) — its section.

## Context

- Under idb, on scroll-bounded and scroll-bounded-footer, averi says Tapped (S sliver, O outside the scroll view,
  footer O) while the app logged nothing. That is a false success claim. ADR 0010 accepted it as residual 5 because
  idb lists no scroll-view clip. idb also lists no presented layer under blur-menu-stacked/-grouped (A38). A38
  recorded what is left as KNOWN, with the same way out every time: `treeSource: wda`.
- The golden's unsafe residue is idb 42 against WDA 6.
- Closing the gap on idb alone would need a screenshot check per idb tap (rejected on cost in ADR 0010), or a hybrid
  that reads both trees and cross-checks them. The hybrid was rejected: it reconciles two trees, and the signals are
  incomplete either way.
- The reason idb was the default was cost: the server instructions said WDA was "~2x slower". On the lab that is no
  longer true for warm use. Warm WDA reads and taps are no slower than idb's (A41's D0 table). Gate C on 2026-11-12
  took 1 707 s on WDA against 1 869 s on idb.
- WDA's remaining costs are its cold start (3–23 s on the first read), fill +0.7 s, ensure cold +2.7 s, and the need
  for Xcode and the `appium-webdriveragent` optional dependency.

## Decision

**`app.ios.treeSource` takes `auto`, `idb` or `wda`, and `auto` is the default. Under `auto` the adapter's first tree
read asks WebDriverAgent to come up. If it does, every call is WDA's for the adapter's life. If it does not, every
read is idb's for the adapter's life, and every reply that claims what it read carries one `⚠` line saying so.**

- ONE source per adapter (ADR 0032): `auto` picks one and never reconciles two trees. A later WDA failure is WDA's
  error, as under `treeSource: wda`, never a switch to idb.
- "Can be brought up" is `WdaTreeSource.bringUp`, which is `WdaServer.ensureRunning` within its own bounds: the
  package is present, the first build succeeds, and /status answers within its readiness bound. It is decided once,
  lazily, at the first tree read, and kept. There is no probe at startup or at `launch_app`. Pre-warming is A41b.
  (Superseded at `launch_app` by A41d, its section: a launch with WDA's build cached makes the choice before it
  launches. Nothing starts WDA at startup or at `select_device`. A41b's pre-warm (`IosTreeSource.prewarm`,
  `adapters/prewarm.ts`) is removed.)
- The fallback is said twice. averi's stderr gets one line with WDA's whole error. Each claiming reply gets
  `⚠ read through idb: WebDriverAgent did not come up (<reason>; select_device again to retry) and idb lists no
  presented layer or scroll clip — a layer over the target or a clip cutting it was not judged`
  (`adapters/auto-tree-source.ts#idbFallbackNote`, carried by `DeviceAdapter.claimNote`). `<reason>` is the first
  clause of WDA's error, at most 80 characters (`fallbackReason`): `WebDriverAgent requires the appium-webdriveragent
  package`, `A WebDriverAgent answers /status on port 8100`, `WDA build failed`. The agent cannot read averi's stderr,
  so the reason travels in the reply. The claiming replies are `tap` with a selector, `type_text` with a selector (a
  fill), `scroll_until`, `assert`, `run_flow`, `ensure_state` and `verify`. The line is added in the run layer
  (`run/claims.ts#claimed`, `claimedError`): by the compositions for `assert`, `ensure_state`, `run_flow` and
  `verify`, and around the interaction's reply for `tap`, the fill and `scroll_until`. A failed engine run's error
  (`run_flow`, `ensure_state`) carries it too, as a new error with the caught one as its cause: it carries the engine's
  trace, up to the failed step's ✗ line. A failed flow inside `verify` is a section of its reply, which
  the line closes. The refusal of a value only WDA types after a fallback carries the line as well (Typing, below).
  Any other refusal claims nothing and gets no note. Nothing is refused for the fallback itself.
- The retry is `select_device` of the same simulator. `registry.ts#select` drops a cached adapter that fell back
  (`DeviceAdapter.fellBack`, the one signal: `claimNote` is its words), so the next call builds a fresh `auto` adapter
  that asks WDA again. A re-select keeps every other adapter, as before.
- With the package missing, `WdaServer` now says so before the "first WDA build … takes minutes" line, not after it,
  and its refusal opens `WebDriverAgent requires the appium-webdriveragent package` (it opened `treeSource: wda
  requires`, which named a setting the `auto` user never wrote).
- Before the choice, what is asked without a tree read is idb's. The launch's application label comes from idb, as
  it did under the old default; WDA would answer `declined`, since it is not up. `kind` reads `idb` for the label's
  wording, and there is no settle cadence (the default 500). After the choice, `kind`, the settle cadence
  (ADR 0040), the system alert and the label are the chosen source's. (Superseded for a launch by A41d, the last
  section: with WDA's build cached the launch makes the choice before its foreground wait, so under `auto` that wait
  asks WDA's active app from the first launch on.)
- Typing follows the choice (ADR 0037). `IosAdapter.typeable` is asked of the source per call. It is WDA_TYPEABLE
  until a fallback, and IDB_TYPEABLE after one, so a later value idb cannot type is refused before anything is sent.
  - A fill checks the value twice: before resolving the field, as always, and again after the resolution's read,
    before the focus tap (`interact/fill.ts#fillField`). If that read was the one that fell back, a value only WDA
    types is refused there with ADR 0037's refusal. There is no focus tap, no clear and no typing. The resolution
    before it may have run the keyboard guard, but a fallback reads idb's tree, which marks no keyboard, so that
    guard dismisses nothing there. ADR 0037's own sentence ("nothing tapped, cleared or typed") is the refusal's,
    unchanged.
  - A text that needs WDA, typed before any read (`type_text` without a selector, a flow's `type:`), makes the choice
    itself. If WDA does not come up, it is refused as idb refuses it. Nothing is typed.
  - `IosAdapter.typeText` is the backstop: a text only WDA types, reaching it over a source that fell back
    (`IosTreeSource.fellBack`), gets the same refusal instead of idb's trace. idb and the recorded source never fall
    back, so `treeSource: idb` is unchanged.
  - Each of these refusals, and any `typeable` refusal on an adapter that fell back
    (interact/type-text.ts, by a wrapper A72 removed), ends with the claim note's line, so it is grep-able as `read
    through idb` and names the reason and the retry. One wording for idb's refusal:
    `adapters/ios-typing.ts#idbTypingRefusal`.
  - (Where these live now, see the A72 amendment.)
- `treeSource: idb` behaves as before, byte for byte. So does `treeSource: wda`, with one exception: a missing
  `appium-webdriveragent` package is now said before the first-build line, and its refusal opens `WebDriverAgent
  requires …` instead of `treeSource: wda requires …` (above). The registry caches per setting, so `auto`, `idb` and
  `wda` are three adapters. (A41d, its section, adds a second exception: under `wda`, and under `auto` once WDA
  was chosen, a WDA that cannot come up fails `launch_app` before anything is wiped or launched.)
- `app.ios.keyboardDismiss`'s load-time note (`flow/config.ts#inertKeyboardDismissNote`) is printed only for a
  project that pins `idb`. Under `auto` the list applies whenever WDA comes up.

## Residuals

1. Under a fallback, idb's blind spots stay: the false Tapped of ADR 0010 residual 5, and the presented layers A38
   left KNOWN. They are now said on the reply instead of hidden. A41c's hit test is the planned guard.
2. The first read of an `auto` adapter pays WDA's cold start: 3–23 s warm-built, minutes for the first build per
   Xcode. The worst case is a fresh machine. There the first read can block for more than 10 minutes before it
   either reads through WDA or falls back: the build's bound is 600 s, and the readiness bound (60 s for /status)
   comes after it. Pre-warming WDA at `select_device` / `launch_app` is A41b's. (Superseded by A41d, the last
   section: a launch with WDA's build cached awaits WDA's start before it launches; nothing starts WDA at
   `select_device`.)
3. A fallback leaves `app.ios.keyboardDismiss` inert without a load-time note, because the config cannot know the
   choice. The claim note does not name the keyboard.
4. After a fallback, a value only WDA types is refused before anything is sent: by the fill's second check, or by
   `type_text`'s own check. That refusal is ADR 0037's idb wording, and its remedy names `treeSource: wda`, which fails
   on this machine for the reason the note line after it gives. The way out is to fix that reason, then
   `select_device` again. That refusal is kept: idb has no path for such a value (A40, its section).
5. Two adapters of one simulator, `auto` and `wda` (two projects, one server), each own a WdaServer on the same
   per-UDID port. That is the D41 situation of ADR 0032, unchanged.

## Acceptance

Golden Changed 0, because golden pins its source. Unit tests cover the choice, its caching, the fallback note and
typing. At the next Gate C (owner): the default block has ≤ 6 known unsafe, and its wall time is ≤ the idb block
+ 10 %.

## Amendment: A41b — WebDriverAgent pre-warmed, never awaited (2026-11-12)

**Measured first** (A41 probe, docs/truth/live-records/a41-probe/, main 7ca241d5): under `auto` the catalog's first tap
after `launch_app` took 4 333 ms against 1 157 for the same tap warm. WDA's bring-up inside it cost +3 131 ms. WDA's
cold start alone, first read, was 3 151 ms (n 5), the read after it 30 ms.

**Decision.** `IosTreeSource.prewarm?(): void` starts, in the background, what the first tree read would otherwise
start, and returns at once. It never throws and never rejects. Nothing awaits it.

- **Where: one place.** `IosAdapter.launch` asks it just after `simctl launch` returns, before the foreground wait,
  never before the launch: WDA's start racing the app's own launch is unmeasured. A launch on an adapter whose WDA is
  not up starts it there, beside the wait. A flow's `launch:` goes through the same method. Nothing else asks it, and
  `DeviceAdapter` has no such member: the tree source is iOS's, and the adapter's own launch is its one caller.
- **The departure from the row.** Backlog A41b said "pre-warm WDA at select_device / launch_app". There is no pre-warm
  at `select_device`, nor when the registry builds an adapter:
  - `select_device` takes no `configPath`, so it does not know the project's tree source (D41). A guess of `auto`
    would build an adapter of the wrong kind in a `wda` project: a second WdaServer on the same per-UDID port
    (Residual 5). Whichever started first would make the other's start fail with "A WebDriverAgent answers /status …
    but this session did not start it".
  - A pre-warm when the registry builds the adapter (tried in review round 1, removed after the code review) runs
    before `simctl launch` whenever `launch_app` is the session's first device call, the very case the probe
    measures. Under `auto` a start that fails in that race would pin idb for the adapter's life.
- **The cost.** A session that never launches, one that reads a tree first, or one that launches through
  `open_deep_link` alone, pays WDA's start at its first read, as it did before A41b.
- **`auto`.** `AutoTreeSource.prewarm` starts the choice itself (`source()`), the same single attempt the first read
  would start. The first read finds it made or joins it in flight. One bring-up, chosen once, and the outcome is the one
  that read would have met: WDA if it came up, else idb with the stderr line and the claim note (Decision, above). A
  failed pre-warm is no error of the launch that started it. It is the fallback, and its reason is the note's. A
  release during the choice is still the read's released error (`AutoTreeSource.choose`). Nothing is asked once a
  choice was started (`choiceStarted`) or the source released.
- **`wda`.** `WdaTreeSource.prewarm` calls `WdaServer.ensureRunning`, which is single-flight, so a read joins the start
  in flight. With WDA already up (`WdaServer.upGeneration`) it asks nothing, so a launch sends no `/status` probe. A
  failed pre-warm is dropped. The next read starts WDA again and fails in its own words, as every read on `wda` did.
- **`idb`**, and the differential harness's recorded source, have none: nothing is started.
- **Only with WDA's build cached** (`WdaTreeSource.buildCached`, `WdaServer.isBuilt`: an xctestrun under DerivedData's
  Build/Products, a directory listing). Without one, a pre-warm starts nothing, and the first read builds. The
  reasons:
  1. The build is `xcodebuild build-for-testing`, bounded at 10 minutes and CPU-bound. A pre-warm would run it beside
     the agent's own work, unasked, and possibly in a session that never reads a tree.
  2. What it saves is seconds: the time between the launch and the first read, against a build of minutes.
  3. Under `wda` a failed background build is dropped and the first read builds again: two builds where there was one.
  4. The "first WDA build … takes minutes" line would reach stderr during an unrelated tool call.
- The rule (cached build, run in the background, never reject, nothing once released) is one function,
  `startInBackgroundIfBuilt` in adapters/prewarm.ts, which both sources called (both removed by A41d, below).

**Behaviour that moves.**
- Under `auto`, a launch may see the choice made during its foreground wait. The wait asks idb's label until then and
  WDA's active app after it (both are answers the wait already handles). Its `source`, which words a deadline note's
  lag, is read when the wait starts, so it says idb's.

**Acceptance, restated (review r1, the orchestrator's decision; the owner re-runs `npm run truth:lab:ios:a41`).**
- *WDA tap no more than 100 ms slower than idb's*: plausible. The 300 ms cadence (ADR 0040's A41b amendment) takes
  about 200 ms off a WDA tap's settle, from 687 to about 490 ms against idb's 476.
- The first tap after `launch_app` is measured in two legs (scripts/perf/a41.ts, its summary), each with "first tap
  ok n/n" (the catalog's tap claimed: the app in front). Only leg (b) is judged:
  - *(a) as the probe ran, information only:* `select_device`, `simctl terminate`, `launch_app`, the tap at once. The
    summary prints first − warm and WDA's cold start against launch_app, with no verdict. The pre-warm overlaps only
    the launch's foreground wait, which the probe cannot time apart from the rest of launch_app, so any allowance
    would be a guess (review 2, the orchestrator's decision). The original "first ≤ warm + 500" is not reachable in
    this order while WDA's cold start exceeds the launch's foreground wait.
  - *(b) the acceptance:* a fresh session whose tap starts `WAITED_GAP_MS` (4 s: WDA's cold start, 3.1–3.6 s, and a
    margin) after `launch_app` replied, with no read before it: first ≤ warm + 500 ms, judged only when every gap from
    the reply was at least 3.5 s and no step fell back to idb (else unproven). The gap is counted from the reply, not
    the call: the pre-warm starts once `simctl launch` returned, before the reply, so WDA gets at least its whole
    measured cold start. Plausible: WDA is up by then, and the tap with WDA up measured 1 202 against 1 157 warm.
- *Foreground after launch ok n/n:* 5 fresh sessions, the last a `clearState` launch, each reading at once after
  `launch_app`: the read's root label is the lab app's (AveriLab) and WDA's active bundle is `dev.averi.lab`. It
  measures what is left of the overlap: WDA's start beside the launch's foreground wait.
- The `auto-tap` child grows by two short sessions a repeat (~20 s), about 86 → ~200 s, its expected length already;
  the probe stays about 25 minutes, under 30.

**Residuals of the pre-warm.**
- **The overlap with the foreground wait is unmeasured.** WDA's start (xcodebuild test-without-building, the runner's
  install and start) runs beside the launch's foreground wait. The A41 probe saw WDA start only after a launch had
  returned. Whether the app stays in front is proven only by the owner's re-run: the foreground leg (n ≥ 5, one
  `clearState`) and "first tap ok n/n" in both legs.
- **A failure while the launch settles pins idb.** Under `auto`, a bring-up that fails while the launch is still
  settling is the choice: idb for the adapter's life (a `select_device` retries). The probe's fellBack count shows it.
- **The D21 analog.** D21 found that an AX query too soon after a simulator boot wedges the simulator until a reboot.
  A pre-warm at a session's first `launch_app` can start XCTest automation (WebDriverAgent's runner) seconds after a
  boot, earlier than a first read would have. Whether that wedges AX the same way is unmeasured. Gate C boots and
  resets the lab simulator, so it would show there first.

**Residual 2, now.** A warm-built machine's first read after a launch pays only what is left of WDA's cold start after
`simctl launch`. A first read with no launch before it pays the whole start, and a fresh machine still pays the whole
first build at the first read.

## Amendment 2026-11-12 (A44): the probe cannot pass an unproven part, and its wipe comes last

Probe-2 (6f80d529) recorded no cadence trial. The foreground leg's `clearState` launch, on `auto-tap`'s first repeat,
removed the lab app's Documents/ (ADR 0047). The `cadence` child ran after it, and the lab app could not write its
state file. Yet the cadence child exited 0, and the report block said PASS, because it judged only missing files. The
300 ms cadence rests on probe-1's replay (0 wrong in 60).

- **Order.** The WDA block's children are baseline-wda, wda-cold, cadence, auto-tap
  (`scripts/perf/a41.ts#A41_CHILDREN`). The foreground leg wipes on auto-tap's last repeat (`clearsStateOn`). So the
  wipe is the block's last launch, and no later session runs on a wiped app. auto-tap is marked `wipes`, and a test
  fails if any child follows a child that wipes.
- **No trial is no measurement.** `a41-probe.ts --mode cadence` still writes its file with its errors. It exits
  `PROBE_UNPROVEN_EXIT` (3, the standing exit for unproven) when no trial was recorded (`cadenceExit`). The WDA block
  then says INCONCLUSIVE, naming it. A run with some trials and some errors exits 0. The report catches it instead:
  too few trials leave `cadenceJudgement` unproven, so the cadence part is unproven and the report block INCONCLUSIVE.
- **An unproven required part is INCONCLUSIVE.** The report now carries `unproven` (`unprovenOf`), each with its why:
  the cadence judgement `unproven`; leg (b) of the first tap unproven or not measured; the foreground leg on under 5
  launches or none with `clearState`. The summary prints `UNPROVEN: …` beside `MISSING: …`. lab-a41-ios.ts's report
  block is PASS only when nothing is missing and nothing is unproven. A measured no, such as a `keep` cadence, a leg
  (b) `no` or a launch not in front, is still a measurement.

Tests: tests/perf/a41.test.ts (the order and the `wipes` rule, the wiping repeat, `cadenceExit` and its code equal to
the standing one, `unprovenOf` over every leg-(b), foreground and cadence outcome, the UNPROVEN line, reportOf's
`unproven`); tests/perf/a41-report.test.ts (a trace with a few trials and errors, and one with none, read from files:
both unproven); tests/truth/batch/lab-a41-ios.test.ts (the new order, a cadence exit 3, the report block on unproven
alone and with missing). Hand mutants, each killed.

**Amended 2026-12-26: a part that measured nothing is unproven too.** Four holes let the report block say PASS:

- **The A41b table**: a scenario with no warm repeat on a source whose file was read.
- **The A41c hit test**: no target, or every target unproven. Some unproven targets beside read ones stay no fault:
  the committed probes have 3 of 15 false-Tapped targets unproven in every run.
- **The cadence**: a motion the trace names in `motions` with no trial counts as moving 0 times. A trace without
  `motions` is judged by its trials, as before.
- **The foreground leg**: only a launch that was read counts to the 5 and to the `clearState` one: no error, and either
  the lab's label and bundle both read or one of them read as another app's. The others are said as `not read`.

None of the four holds in the committed reports of probes 3, 4 and 5 (tests/perf/a41.test.ts).

## Amendment: residual 4 is kept; idb gets no non-ASCII path (2026-11-13, A40)

Gate C on main 8e60cb2b read form-basic's b1d (a name with diacritics) and b7 (’ “ ” – …) LOUD on the idb block,
`loud-untouched` (docs/truth/live-records/a36-gate-c/ios-idb-forms.rejudge.log.txt): refused before anything was
sent, as residual 4 says. WDA fills both. A40 asked whether idb could
enter such a value without breaking the fill's landing rule (ADR 0023, interact/fill-landing.ts). It cannot, at an
acceptable cost, so the refusal stays. This is an analysis without a device run, and nothing in `src/` changes.

- **When it matters.** Only under `auto` after WDA did not come up (the package missing, its build failed, /status
  unanswered), or in a project that pins `treeSource: idb`. In both, the refusal is sent before any device call, and
  under `auto` it ends with the claim note's line, naming the reason and the retry. Fixing that reason and calling
  `select_device` again gives a WDA adapter that types the value. A second typing path would serve only the case where
  that fix is not made.
- **`idb ui text` cannot carry it.** idb maps the whole string through its KEY_MAP (U+0020–U+007E and `\n`) before
  it sends a key, and any other character fails the call (`adapters/ios-typing.ts#IDB_TYPEABLE`).
- **HID keys cannot either.** idb sends USB HID usage codes of a US layout. No code is `Š` or `’`. A dead-key or
  Option sequence depends on the simulator's keyboard layout, so each would need its own measurement.
- **The pasteboard stays rejected** (ADR 0037, Rejected, where its reasons and the bar for reopening it are written).

The refusal is ADR 0037's idb wording (`adapters/ios-typing.ts#idbTypingRefusal`), unchanged.
scripts/truth/live-known.ts keeps b1d and b7 KNOWN on `ios idb` as `loud-untouched` on `refused`. The bug note
docs/bugs/2026-10-15-lab-ios-type-text-cannot-type-non-ascii.md stays as ADR 0037 left it. No test changes: the rule
was already pinned.

## Amendment: A41d — a launch awaits WebDriverAgent before it launches (2026-11-13)

Supersedes the A41b amendment's mechanism (`IosTreeSource.prewarm`, `adapters/prewarm.ts`, both removed). Its
measurements, the restated acceptance and the A44 rules stand.

**Measured first.** Under `auto`, a session pays WDA's bring-up in its first tap right after `launch_app`. On an idle
machine (probe-2, 6f80d529, docs/truth/live-records/a41-probe-2/): launch_app 1 993 ms, the first tap 5 180 against
1 202 with WDA up, total 7 173 ms; WDA's cold start alone 3 101 ms. Under load (probe-3, 27ac6a68,
docs/truth/live-records/a41-probe-3/): launch_app 3 053, the first tap 7 245, total 10 298; cold start 3 595. The
background pre-warm hid little of the start. In probe-3, WDA's bring-up (+5 038 ms) outlasted leg (b)'s 4 s wait, and
leg (b) failed.

**Decision (the owner, 2026-11-13).** Trade launch_app latency, about +3 s (WDA's cold start), for the first tap's.
`IosTreeSource.startBeforeLaunch?(): Promise<void>` brings up what the first read would otherwise start. `IosAdapter.
launch` awaits it first, before `clearState`'s wipe, the accessibility defaults writes and `simctl launch`. A flow's
`launch:` goes through the same method. Nothing else asks it: no start at `select_device` (no `configPath`, D41) and
none when the registry builds an adapter.

- **`auto`** (`AutoTreeSource.startBeforeLaunch`) makes the choice, the same single attempt the first read would make
  (`source()`), and resolves once it is made. A choice in flight is joined. Once WDA was chosen, the start is WDA's
  own (below): nothing while WDA is up, and a WDA that died since is started again before the launch. Its failure is
  WDA's error and fails the launch, because a later WDA failure is never a switch to idb (Decision). Once idb was
  chosen, nothing is asked: a fallback is not retried (`select_device` is the retry). A WDA that does not come up at
  the choice is the fallback, exactly as at a first read: the stderr line, idb for the adapter's life, and the claim
  note on every claiming reply. The start resolves and the launch goes on over idb. The launch_app reply itself
  deliberately carries no note (the owner, 2026-11-13): launch_app claims nothing it read, and the next claiming reply
  carries the note.
- **`wda`** (`WdaTreeSource.startBeforeLaunch`) calls `bringUp` (`WdaServer.ensureRunning`, single-flight). WDA
  already up (`upGeneration`) asks nothing. A failure rejects with WDA's own error, as a read on `wda` fails. The
  launch fails before anything is wiped or launched (the owner, 2026-11-13), as `WebDriverAgent did not come up before
  launching <bundle> — nothing was wiped or launched: <WDA's error>`, with WDA's error as its `cause`. The failed start
  is not kept, so the next call tries again.
- **Bounded** by WDA's own bounds. With the build cached, a start is `xcodebuild test-without-building` and /status
  within the ready timeout (60 s, `WdaServer`'s `readyTimeoutMs`). There is no second timer.
- **Only with WDA's build cached** (`wda-tree-source.ts#mayStartBeforeLaunch`, both sources' one guard; a check that
  throws counts as not cached). Without one, the launch
  starts nothing and waits for nothing. The first read builds and chooses, as before A41b. The reasons are the A41b
  amendment's: a build is minutes of `xcodebuild`, and it should not run inside an unrelated `launch_app`.
- **idb**, and the differential harness's recorded source, have none: nothing is started.
- **Released** (a `select_device` mid-call): nothing is started. If the release comes while the choice is in flight,
  the start rejects with the released error, as a read would.

**Why this order does not race.** A pre-warm when the registry built the adapter (2cfce947, removed in 071de5ec)
started WDA *before* `clearAppData` and `simctl launch`, and ran beside them. A failure in that window was the
choice, and pinned idb for the adapter's life. Here, the start completes or fails before the wipe and the launch
begin. Nothing of the launch runs beside it, and its outcome is the outcome the first read would have met. The
accessibility defaults writes (ios.ts#prepareForOpen) come after WDA's start and before `simctl launch`, so they
still precede every launch.

**Behaviour that moves.**
- launch_app under `auto` and `wda`, with a cached build and WDA not up, takes WDA's start longer (about 3.1 s idle,
  3.6 s loaded). The first read or tap after it no longer pays it.
- Under `auto`, the launch's foreground wait now asks WDA's active app (`/wda/activeAppInfo`, D48) from the first
  launch on, not idb's label, because the choice is made before the wait. Both are answers the wait already handles.
- Under `wda` (and under `auto` once WDA was chosen), a WDA that cannot come up fails `launch_app` (or a flow's
  `launch:`) with the wrapped error above, and nothing is launched. Before, the launch succeeded and the first read
  failed with WDA's error.
- launch_app's tool description says it: with WebDriverAgent and its build cached, the first launch on a simulator
  first brings WDA up (seconds, at most 60 s, `WdaServer`'s ready timeout), and once WebDriverAgent is the source
  (`wda`, or `auto` after it came up), one that cannot come up fails the launch before anything is wiped or launched.
- A release during the start (`TreeSourceReleasedError`, a `select_device` mid-launch) is passed on unchanged, never
  worded as a WDA that did not come up.

**Acceptance (the owner's `npm run truth:lab:ios:a41`).** scripts/perf/a41.ts judges two legs.
- *Leg (a), now judged on two bars (`legAAnswer`), both from the same run:*
  - The total: the median, per session, of launch_app + the first tap at once after it is ≤ launch_app with WDA up
    (`relaunch`) + WDA's cold start (`wda-cold`'s first read) + the first tap with WDA up + 500 ms. The bar is built
    from the same run's parts, not from a fixed figure: load moves them together, and the same total was 7 173 ms on
    probe-2 and 10 298 on probe-3. A pass means the bring-up costs no more than its serial parts + 500. Before A41d,
    both recorded runs exceeded that bar: probe-2 1 949 + 3 101 + 1 202 + 500 = 6 752 against 7 173, and probe-3
    2 839 + 3 595 + 2 207 + 500 = 9 141 against 10 298. The 500 ms is leg (b)'s allowance (noise, and the cold read's
    own ~100 ms read).
  - The tap: the first tap at once after launch_app is ≤ the first tap with WDA up + 500 ms, since WDA is up when
    launch_app replies. The summary prints 7 173 (`LEG_A_BEFORE_A41D_MS`) for information. Leg (a) is unproven
  when a step fell back to idb, or when a part is not measured (wda-cold's file included).
- *Leg (b), unchanged:* the tap `WAITED_GAP_MS` after launch_app replied is ≤ warm + 500, on 5 of 5 first taps ok. It
  is judged only with every gap ≥ 3.5 s and no fallback. WDA is now up at the reply, so the leg no longer depends on
  the margin probe-3 lacked.
- The waited leg's launch_app is kept per repeat in a41.json (`autoTap.waitedLaunches`, `waitedLaunch`), and the
  summary prints WDA's bring-up in launch_app (launch_app − relaunch) beside the bring-up in the first tap.
- A44's rules stand: any unproven required part, leg (a) now included, makes the block INCONCLUSIVE.

**Residuals.**
- **A session that launches and never reads pays the bring-up**, about 3 s per first launch on an adapter. So does a
  session that only launches and screenshots. A session that reads with no launch pays it at its first read, as
  before.
- **The D21 analog, unchanged and still unmeasured.** WDA's runner (XCTest automation) now starts before `simctl
  launch`, at the session's first launch_app, possibly seconds after a boot. That is earlier than A41b's pre-warm
  started it. Gate C boots and resets the lab simulator, so a wedge would show there first.
- **An uncached build** still pays the whole first build at the first read, as Residual 2 says.

Tests: tests/adapters/ios.test.ts (the start is awaited before any wipe, write or `simctl launch`; `wda`'s failure
fails the launch with nothing touched, in the wrapped words and with its cause; under `auto`, WDA is chosen before `simctl launch` and the first read and a
second launch start nothing; the fallback goes on over idb with the note; an uncached build waits for nothing; idb
has no start); tests/adapters/auto-tree-source.test.ts (awaited, single-flight with a read and with a second start,
fallback resolves with its note, uncached, a throwing build check, nothing after a fallback, WDA chosen and since gone
started again with its failure WDA's error, the ready-timeout bound through a real WdaTreeSource, released and
released mid-choice); tests/adapters/wda-tree-source.test.ts (up then reused, joins a read's start, bounded by the ready
timeout, a failure rejects and is not kept, uncached, already up asks nothing, released); tests/perf/a41.test.ts
(leg (a)'s two bars, each at its edge and 1 ms over, not measured without any part, unproven on a fallback;
`waitedLaunches`); tests/mcp/tool-descriptions.test.ts (launch_app's new sentence).
Each was hand-mutated and killed.

## Amendment: A72 — the tree source owns its start, its fallback and its typing (2026-11-17)

From the architecture review of 2026-11-17 (docs/architecture-reviews/2026-11-17-architecture-review.md, A72).
IosAdapter used to word WebDriverAgent's start failure, un-wrap a release by its class, and backstop the fallback in
`typeText`; the refusal of a value only WDA types after a fallback lived in three places. Behaviour is unchanged
except where said below; golden Changed 0.

- **The start words its own failure.** `IosTreeSource.startBeforeLaunch(bundleId)` rejects with the error the launch
  passes on as it is. `WdaTreeSource` words it: `WebDriverAgent did not come up before launching <bundle> — nothing
  was wiped or launched: <WDA's error>`, WDA's error its cause, unchanged. A release during the start is the released
  error as it is; the release's class is now private to `adapters/wda-tree-source.ts`.
- **Typing is the source's.** `IosTreeSource.typeable` (the set) and a required `typeWide(text)` (a text idb cannot
  type) replace the optional `typeText`. WDA types; idb and the differential harness's recorded source refuse in
  idb's words (`adapters/ios-typing.ts#idbTypingRefusal`); `auto` makes its choice, hands the text to WDA, and after a
  fallback refuses it by its own set: idb's with the note (`adapters/typeable.ts#Typeable`, its `note`, which
  `refusalOf` and the control-character refusal put last), the note's one route. So the fill's checks, `type_text`'s
  and `typeWide`'s carry it once, without `interact/` knowing of fallbacks. `IosAdapter.typeText` sends every text
  idb cannot type to `typeWide` and has no backstop.
- **One member for the fallback.** `fallback?: TreeSourceFallback` (`{note}`, `adapters/types.ts#TreeSourceFallback`)
  on `DeviceAdapter` and `IosTreeSource` replaces `claimNote` and `fellBack`: the registry drops an adapter that has
  one, and the claim notes print its note.
- **Behaviour that moves.** Over idb or the recorded source, `IosAdapter.typeText` now refuses EVERY text idb cannot
  type (ios-typing.ts#typingPathOf `wda`: a text only WDA types, an emoji, a control character other than `\n` such as
  `\t`, …) in idb's words (ADR 0037), nothing sent, where before it reached idb and its Python trace. No tool reaches
  it: interact/ refuses such a value first, and the engine types ASCII digits.
- **Wording that moves.** idb's refusal of a value WDA's set takes whole (`IDB_TYPEABLE.otherPath`) named
  `ios.treeSource: wda` only, though `auto` is the default. It now reads "A project whose tree source is WebDriverAgent
  types it (`ios.treeSource: auto`, the default, once WebDriverAgent comes up, or `wda`; ADR 0037); otherwise use a
  value without it, or enter it by hand." (Residual 4's remark on the remedy, and ADR 0037's quote of it, are of their
  day.)

Gate C covers the launch path on the device: a `launch_app` under `wda` and under `auto` with WDA's build cached, a
fallback's claim note, and form-basic's b1d and b7 on the idb block, refused with the new remedy.

Tests: tests/adapters/wda-tree-source.test.ts (the start's wording and cause; released mid-start passed on; typeable
and typeWide); tests/adapters/ios-tree-source.test.ts (idb's typeable and typeWide's refusal, nothing sent);
tests/adapters/auto-tree-source.test.ts (typeWide chooses and delegates, the note once; typeable before and after the
choice; the bundle handed to WDA's start); tests/differential/recorded-device.test.ts (the recorded source refuses);
tests/adapters/ios.test.ts (the launch passes the source's error on as it is; a real WdaTreeSource's wording; typeText
hands a wide text to typeWide).

## Amendment: A90 — one xcodebuild per server, and its port drained (2026-12-01)

From the audit of 2026-12-01 (docs/architecture-reviews/2026-12-01-ten-agent-audit.md, B-04, B-24, P-06; backlog row
A90). WDA serves every route on its main queue (`setRouteQueue:dispatch_get_main_queue()` in FBWebServer.m, the pinned
`appium-webdriveragent`), so a `/status` sent while a request averi gave up on is still served waits behind it. The
1 s probe `WdaServer.ensureRunning` sent before every `source()` and `keys()` could therefore miss on our own healthy
server, and the miss spawned a second `xcodebuild` over the first, which was never killed.

- **Up means up.** While a start of ours is up (`WdaServer.upGeneration`), `ensureRunning` returns at once and sends
  nothing. Whether that server died is judged by `source()` alone: two `/status` probes after a failed `/source`, then
  one restart. `keys()` on a runner that died inside the simulator no longer starts a new one: a refused connection
  fails saying nothing was sent or typed, that WebDriverAgent on the port does not answer, and that the next read
  restarts it once (a connection that went mid-request keeps its "may have typed part of the text"). `startChild`
  kills any child of ours before it spawns.
- **The port is drained whenever we spawned onto it.** `WdaServer.shutdown`, the one restart, a failed start and our
  own `xcodebuild`'s exit share `drainPort` (wait for a refused connection, else `lsof` and SIGKILL the listener, then
  look every 25 ms, for up to 300 ms, for the port to refuse: a SIGKILL is asynchronous, the socket closes with the
  process's teardown; 600 + 150 + 300 + 300 ms, the `DRAIN_*_MS` bounds, stays inside shutdown's 1.5 s). Something
  that is not WebDriverAgent answering ends a drain unkilled and disowns the port. Whether a drain
  may run is the server's claim on the port (`PortClaim`): `spawned` by a spawn; `none` when a drain begins, when a
  server that is not WebDriverAgent answers there, or when the spawn never started (an `error` event); `stayed` when a
  drain ends with the port still held. Not `child`: a start that failed cleared `child` while its runner might still
  hold the port, so `shutdown` skipped the drain. A start that timed out, or whose `xcodebuild` exited, drains at the
  failure, while the port is almost surely ours, not at a shutdown much later, when another averi process's WDA may
  have bound it (`wdaPortFor` allocates per process). For the same reason an `xcodebuild` of ours that exits on its
  own (not killed by us) drains at its exit, its runner answering or wedged: `/status` names no process, so a later
  read could not tell our leftover from another averi process's WDA. The restart drains before it respawns (`stop()` signals only
  `xcodebuild`, docs/bugs/2026-09-18-wda-orphan-after-server-restart.md), so it respawns onto its own runner's freed
  port. A start begun during a drain waits for it, and a `stop()` or `shutdown()` during that wait stops the start: no
  `xcodebuild` and no typing after `shutdown()` returned.
- **Only a free port is spawned onto.** A start claims the port (`WdaServer.claimFreePort`) twice: before any build,
  and again just before the spawn, since a first build takes minutes. Each claim is one `/status` look (`lookAt`):
  refused (free), a WebDriverAgent, a stranger, or held (no answer in time, or an answer cut short). A start spawns
  only onto a refused port, so a `spawned` claim means a port that was free.
  - A claim never drains, whatever it finds: our leftover was drained at its `xcodebuild`'s exit, and another averi
    process's WDA on the same port looks the same at `/status`.
  - A WebDriverAgent answering is refused as not ours ("this session did not start it"). Something else answering —
    including a complete body that is not JSON, a dev server's page (`ionic serve` defaults to 8100) — is refused as
    not WebDriverAgent, and the port is disowned; a 200 whose body is cut short is a miss, not a stranger.
  - A held port is refused as ours when our own drain could not free it ("still held by this session's
    WebDriverAgent": the runner did not go, or lsof could not list it), else as a listener that does not answer
    (another averi process's WDA busy on its main queue, one left behind, another server), naming
    `pkill -f WebDriverAgentRunner` and the other session. Nothing is spawned, listed or killed.
- **A body that cannot be read** (cut short, timed out, not JSON) fails naming the route, the port, the udid and the
  log, with no restart: the server answered.
- **Known limit, not changed.** After `/source` runs out its 30 s, the two probes wait behind the walk WDA is still
  doing, so a walk that ends more than about 2 s after the timeout reads as a dead server and is restarted, and a
  second walk as long fails as "restarted once and still does not answer". The alive-but-slow reply is reached only
  when the walk ends within the probes' 2 s.

Golden Changed 0 (no recording runs WdaServer). Gate C (the owner) covers it on the device before a release.

Tests: tests/adapters/wda.test.ts (a single `/status` miss on our up server starts and kills nothing and sends no probe;
a start that timed out, or whose `xcodebuild` exited, drains at the failure and `shutdown()` lists nothing more, while
a spawn that never started drains nothing; a foreign server mid-poll then `shutdown()` probes, lists and kills
nothing; a stranger on the port after our runner died, or after our `xcodebuild` exited, is refused and never drained;
our `xcodebuild`'s exit drains its runner, answering or wedged, with no read, and the next read spawns onto the freed
port; another WebDriverAgent binding the port after that drain is refused, never killed; a `/status` 200 whose body is cut short is a miss, one with a whole non-JSON body is refused with nothing
spawned or listed, and a port held by a listener that does not answer is refused the same way; a port taken during
the first build is refused before the spawn; a SIGKILL that frees the port 50 ms or 250 ms later still gets the
restart's respawn; a port our drain could not free is refused as ours; two drains at once share one; a body that cannot be
read names the port and the log and restarts nothing; the restart drains before it respawns, and a read during the drain
shares its one start; `shutdown()` while a start waits on the drain stops it, with no second spawn and no typing; a
refused `/wda/keys` says nothing was typed, starts, kills and probes nothing, and the next read restarts once);
tests/adapters/idb-helper.test.ts (a directory named idb earlier on PATH is passed over: `adapters/idb-helper.ts#onPath` takes files only). Each was
hand-mutated and killed, except `startChild`'s kill, which the fast path makes unreachable from the public surface.

## Amendment: A154 — the runner and the port's claim are one state value (2026-12-04)

From the 2026-12-03 architecture review (docs/architecture-reviews/2026-12-03-architecture-review.md, S3; backlog row
A154; its `disowned` state is gone since A173, below). The A90 rules above hold unchanged; what changes is where they
live. `WdaServer` held the build, the runner process, the port claim and the routes over about a dozen mutable fields
with identity guards; the claim was written in six places and "a stranger's look disowns the port" was spelled at four.
The A90 text names them as they were then: `WdaServer.claimFreePort`, now `WdaRunner.claimFree`; `drainPort`, now
`WdaRunner.drain`; `startChild`, now `WdaRunner.spawnOntoFreePort` (its kill in the private `spawn`); `lookAt`, now
`WdaRunner.look`.

- **One module.** `adapters/wda-runner.ts#WdaRunner` owns the claim (`claimFree`), the spawn (`spawnOntoFreePort`:
  the claim, the caller's checkpoint, then the spawn, nothing async between the last two), the wait until ready
  (`awaitReady`), the look (`look`), the drain (`drain`, joined by a second call; `whenDrained` for a start to wait
  on, never starting one) and the stop (`stop`). `WdaServer` keeps the build, the routes, the session,
  `ensureRunning`'s single flight and terminal shutdown, the stop epoch (handed to the runner as the checkpoint) and the
  two-probe one-restart policy of `source()`. Every refusal text is the one A90 wrote.
- **One state.** `RunnerState` is `none`, `spawned`, `up` (under a start number), `disowned`, `exited` (stopped, a
  drain owed), `draining`, `drained` or `stayed`, moved by one private `move`. The claim (`PortClaim`) is read from it
  (`WdaRunner.claim`), never stored. `disowned` is the state A90 reached without naming it: our xcodebuild lives while
  a stranger answers on the port; `upGeneration` still answers its number there, as before (collapsing it — killing our
  xcodebuild at once — would be a behaviour change, left to its own row). `drained` stays apart from `none`: it is
  what a drain's outcome is read by.
- **One spelling.** A stranger answering disowns the port inside `look`, whoever looked — the claim, the ready poll,
  `source()`'s probes or the drain.
- **One record per spawn.** Each spawn's `exit` and `error` listeners write that spawn's own record (`Spawn.ended`:
  killed, exited, or its error) and move the state only while the state still holds that spawn: a killed child's late
  event moves nothing. The `exit` listener of a spawn still held enters `draining` in the same tick, so a start that
  waits on `whenDrained` cannot miss it, and its unawaited drain keeps the `.catch` that keeps a failed drain from
  ending the MCP server. A failed `awaitReady` drains its spawn while the state holds it (a disowned one is killed, not
  drained), waits for the drain its exit began, and otherwise drains nothing: a stopped start's caller drains.
- **One timing narrows.** A spawn that never started (ENOENT) gives up the claim at its `error` event, not at the
  ready poll's next pass, so a `shutdown()` landing between the two no longer sends its one look at a refused port.
  The `up` arm of the `error` listener (`exited`: the claim kept, a drain owed, as before) is defensive and unreached:
  an `error` on a live child follows only our own kill, whose caller has moved the state already; a later `exit` of
  that spawn moves nothing.
- **A spawn moves before it can fail.** A spawn while one of ours is held releases that one first (killed, the state
  `exited`, or `none` when disowned), then opens the log and spawns: a log or spawn that throws leaves the old one
  killed and a drain owed (`exited`), never up. `WdaServer` never spawns while one is held, so no path of it changes.

`startChild`'s kill, which the A90 amendment found unreachable from `WdaServer`'s surface, is reachable from the
runner's: `spawnOntoFreePort` while one of ours is up (a runner dead in the simulator, xcodebuild alive, the port
refused) kills that xcodebuild first.

A108 (deferred) has its home here: "the generation I judged dead is still the current one" is the state still being
`up` or `disowned` under that number, which `source()` can ask before its stop; the held-or-refused split of a probe
is `look`'s `held` and `refused`.

Golden Changed 0 (no recording runs WdaServer). Gate C (the owner's `npm run truth:lab:ios`) is owed.

Tests: tests/adapters/wda-runner.test.ts (each look kind and the stranger's disowning from spawned, up, exited and
stayed; the claim's refusals; the checkpoint after the claim's look, so a stop during that look spawns nothing; spawn,
ready and start numbers; a stop during a ready look that WebDriverAgent answers is not up; a spawn while one of ours is
up kills it first, and the killed one's late events move nothing, and a spawn that throws then leaves it `exited`; an
exit enters the drain in the same tick and one while disowned drains nothing; the ENOENT claim given up at the event;
`awaitReady`'s failures — a timeout drains before it rejects, an exit's drain is waited for, a stopped start and a
stranger drain nothing; stop, drain, `whenDrained`, two drains as one, `stayed` refused as ours, a drain's end leaving a
spawn made beside it alone, one process exit hook, and that hook's SIGTERM; the exit drain's failure never unhandled;
the real-lsof test, moved here from tests/adapters/wda.test.ts, which runs otherwise unchanged, with
tests/adapters/wda-clock.test.ts and tests/adapters/wda-tree-source.test.ts, as the net). Each of 18 hand mutants of the
runner was killed: the kill first, the kill without a move, the checkpoint before the claim, `ready`'s guard, the exit
hook's release, the look's disown, the synchronous drain on exit, the `error` event giving up the claim, the waited exit
drain, `stayed`, the look after the kill, the claim's `stayed` refusal, both listeners' guards, the exit drain's
`.catch`, a disowned spawn's drain, the drain's end guard, and the kill only while alive.

## Amendment: A173 — a stranger's look kills our xcodebuild (2026-12-04)

From A154's analysis (backlog row A173). Under A154, a look that met a server that is not WebDriverAgent while our
xcodebuild ran left the runner `disowned`: our xcodebuild alive, the port a stranger's, and
`adapters/wda-runner.ts#WdaRunner.upGeneration` still answering the start's number. Everything that trusts that number
then talked to the stranger: `ensureRunning` returned at once, so `keys()` posted `/session` and the typed text,
`source()` read its `/source`, and `activeAppInfo` and `quickSourceIfUp` asked it. The state lasted wherever no
`stop()` followed the look: after the one restart's runner came up and then met a stranger (`source()` fails as
"restarted once and still does not answer" and stops nothing), when the second of `source()`'s probes met a
WebDriverAgent after the first met a stranger, and, before the restart's `stop()`, while that second probe was out.

- **The one transition.** A stranger answering a look while an xcodebuild of ours is `spawned` or `up` kills it
  (SIGTERM to it and its group, as `stop()` does) and moves the runner to `none`, at the look (`WdaRunner.disown`). The
  port is not drained: what answers there is the stranger's. The killed xcodebuild's late `exit` finds a state that no
  longer holds it and drains nothing. `disowned` is gone from `RunnerState`; `up` is the only state with a number, and
  the claim (`PortClaim`) reads `none` there, as it did for `disowned`.
- **Afterwards.** Nothing of ours reads as up, so nothing but a look reaches the stranger: `activeAppInfo`'s and
  `quickSourceIfUp`'s callers see no start and do not ask, and a call that needs WebDriverAgent (`source()`, `keys()`)
  starts one under the A90 rules, whose claim refuses the port as not WebDriverAgent with nothing spawned. A runner of
  ours that outlives its killed xcodebuild inside the simulator is met by that claim as a WebDriverAgent this session
  did not start, as after A154's release of a `disowned` runner: the port was never drained. Inside
  `source()` the policy is unchanged: two probes, then one restart, which now finds nothing of ours to stop and is
  refused by the same claim.
- **A killed spawn is never up.** `WdaRunner.awaitReady` fails when its spawn was killed while it waited — at a
  stranger's look elsewhere, or by a stop between the checkpoint and a look's answer — saying the start was given up;
  a WebDriverAgent answering after that is not taken as up. Before, a stop landing during the ready look that a
  WebDriverAgent answered let the wait resolve with nothing up; `WdaServer`'s start now fails there with its own
  "stopped during startup".

Every other A90 rule holds as written: only a free port is spawned onto, a port is drained only for a spawn of ours, a
stranger's server is never drained, an up start is asked nothing before a call, and `source()` judges a death by two
probes and restarts once. Killing our xcodebuild at the look is the deviation: A90 left it alive until a `stop()`. A
second change rides on it: a stop during the ready look that a WebDriverAgent answers fails the start (above).

Not covered: a `keys()` already past `ensureRunning` when the look lands may still send what it was about to send on the
session it had (its lost-session retry made a new session on whatever answered); that window is its own row, backlog
A179, narrowed by the amendment below.

Golden Changed 0 (no recording runs WdaServer). Gate C (the owner's `npm run truth:lab:ios`) is owed.

Tests: tests/adapters/wda-runner.test.ts (a stranger's look while ours is up kills it — `none`, no number, the late exit
moving nothing, no drain; one while ours is spawned kills it and its ready poll fails with no look sent; a stop during
the ready look that WebDriverAgent answers fails the wait); tests/adapters/wda.test.ts (a stranger seen after the one
restart came up: nothing reads as up, `quickSourceIfUp` asks nothing, and `keys()` sends only the claim's `/status`,
refused, with nothing spawned or drained; a `keys()` made while `source()`'s second probe is out, after the first met a
stranger, sends it only `/status`, and no POST is sent at all; a `stop()` while the ready look that WebDriverAgent
answers is out fails the start, never up). Each was hand-mutated and killed: the kill at the look,
the move to `none`, the look's disown, the killed spawn's refusal in the poll, `ready`'s answer and its guard.

## Amendment: A179 — a request is sent only on the start it found up (2026-12-11)

From A173 (backlog row A179). Under A173 a stranger's look kills our xcodebuild and nothing reads as up afterwards, but
a call already past `ensureRunning` did not ask again: `keys()` posted `/wda/keys` (the typed text, a credential
perhaps) on the session it had awaited, and on a lost session its retry made a new session under start number -1 (what
`sessionId` fell back to when `upGeneration` named none) and posted `/session` and the text to whatever answered.
`source()` sent its `/source` the same way. A `stop()` or an exiting xcodebuild opened the same window.

- **Asked just before each send.** `adapters/wda.ts#WdaServer` asks `upGeneration` with nothing async between the ask
  and the request: `keys()`' session (`keysSession`) is made only while a start is up — none up fails, and no
  `POST /session` is sent; its typing (`postKeys`) is sent only while the session's start is still the one up — a stop,
  an exit, a stranger's look or a restart under a new number while the session was being made fails it; `source()`
  (`sourceAttempt`) sends its `/source` only while a start is up. Number -1 is gone.
- **The refusal.** `WdaServer.notUp`: "WDA /wda/keys was not sent — nothing was typed" (or "WDA /source was not
  sent"), then that the start it was meant for is no longer up on the port, with the causes `WdaRunner.awaitReady`
  names for a start given up — a server that is not WebDriverAgent answered there, or the start was stopped or its
  xcodebuild exited — and the log. It is a plain `Error`, as every other WDA failure; the tree source passes it on, and
  the next call starts WebDriverAgent under the A90 rules, whose claim refuses a stranger's port.
- **What stays open.** Nothing looks at the port before a request, so a stranger that takes the port after the last
  look and before the send still gets it: the check narrows the window to what no look has seen, and cannot close it.
  A request already sent is not called back: a session `POST` in flight when the look lands reaches what answers (only
  the typing that would follow it is held back), a typing in flight is typed or not as it was, and a `/source` answered
  after a look met a stranger is taken as it is (refusing it would also fail a read of our own runner across another
  read's restart; the A191 amendment below closes it by the answer's session). `activeAppInfo` and `quickSourceIfUp` already asked `upGeneration` with nothing async before their
  GET, and are unchanged.

Golden Changed 0 (no recording runs WdaServer). Gate C (the owner's `npm run truth:lab:ios`) is owed.

Tests: tests/adapters/wda.test.ts (a stop after `keys()` found WebDriverAgent up sends no `/session` and no typing; a
stop while the session is made, and a restart under a new number then, send no typing; a lost session whose start is
no longer up is not made again; a stop after `source()` found it up sends no `/source`; a stranger seen by a read while
`keys()` waits on its session gets no typing). Each guard was hand-mutated and killed: the refusal in `keysSession`
(the fallback to -1 restored), the check in `postKeys` removed, that check weakened to "none up" (so a new number
passes), the check in `sourceAttempt` removed, and the lost-session reset no longer limited to its own session.

## Amendment: A190 and A174 — the A179 guards pinned, the drain's tests beside the runner (2026-12-11)

Tests only; no behaviour changes. Golden Changed 0.

- **A190.** Two guards of the A179 amendment survived a hand mutant each. The session-failure `.catch` in
  `WdaServer.keysSession` (adapters/wda.ts, until A191) forgets only its own session: a test fails a `/session` after a restart
  made a newer one, and the next typing still uses the newer one (one `/session` for it, not two). "Nothing async
  between the ask and the send" in `postKeys` and `sourceAttempt`: a stop queued as a microtask when the guard asks
  `upGeneration`, or set on a 0 ms timer (by the `/session` answer for `keys()`, before the call for `source()`), lands
  after the request was sent, and the request went out while its start was up. Hand mutants killed: the `.catch`
  clearing any session; `await Promise.resolve()` and `await setTimeout(0)` between the guard and the send, in
  `postKeys` and in `sourceAttempt`.
- **A174.** tests/adapters/wda-tree-source.test.ts stops every source's server after each test, so no process `exit`
  hook outlives its test. tests/adapters/wda.test.ts's describe of `WdaServer.shutdown` keeps its own contract (stop,
  the drain awaited, terminal, nothing sent when never started); the drain's lsof line, every listed pid killed except
  our own, the wedged listener waited out within the lifecycle budget and lsof's exit 1 moved to
  tests/adapters/wda-runner.test.ts, on virtual time, where an lsof that fails otherwise (timed out, another exit, not
  run) is now also pinned to its one stderr line.

## Amendment: A175 — one word per meaning, a number per start that came up (2026-12-12)

From the R3 code review (backlog row A175). Two narrowings in `adapters/wda-runner.ts`, no change a caller can see.

- **`exited` means one thing.** `RunnerState`'s `exited` is a spawn of ours killed while the port was ours, a drain
  owed. A spawn's record said `exited` too (`Spawn.ended`) for an xcodebuild that ended on its own, which goes
  straight to `draining`, never to `exited`. That record's value is now `quit` (`killed`, `quit`, or its error), and
  its `exit` listener is `WdaRunner.quit`. The A154 text above names the record's value as it was then. The refusal a
  ready poll gives for it keeps A90's words ("exited before WDA answered /status").
- **A number per start that came up.** `WdaRunner.ready` counted a start before it asked whether the state still held
  the spawn, so a start stopped, replaced or disowned during its ready look spent a number no start was up under. It now
  counts only when it moves to `up`: the numbers `upGeneration` answers run 1, 2, 3 without gaps. Every reader compares
  them for equality only (`WdaServer`'s session and its sends, `WdaTreeSource`'s failed ask), so none reads
  differently. A191's question stands as the A179 amendment put it: another read's restart still changes the number
(answered by the A191 amendment below).

Golden Changed 0 (no recording runs WdaServer).

Tests: tests/adapters/wda-runner.test.ts (a start stopped during its ready look that a WebDriverAgent answers spends no
number: the next start to come up is number 1; the test names of the spawn's own exit say it quits). Hand mutant
killed: the count moved back before `ready`'s guard.

## Amendment: A191 — only an answer carrying the session our start opened is our runner's (2026-12-12)

From A179 (backlog row A191). The A179 amendment left one hole open: a `/source` answered after a look met a stranger
on the port was taken as read. The start number cannot close it. A read sent on start 1 may be answered once start 2
is up, either by our own runner (a read across another read's restart, which must be taken) or by whatever took the
port. The number is the same in both cases.

**Decision: a sound signal exists. It is the WebDriver session each start opens, and WebDriverAgent stamps it on every
answer.** WDA 16.1.7 (the pinned `appium-webdriveragent`) builds every response in `FBResponsePayload.m`'s
`FBResponseWithStatus`. That function sets `sessionId` to `[FBSession activeSession].identifier`, or null when there is
no session, on every route: the sessionless `/source`, `/status` and `/wda/activeAppInfo` included. A session id is a
UUID that WDA makes. Only `POST /session` (which ends the active session first), its `DELETE`, or the runner's end
changes it. The candidates, judged:

- **The sessionless answer's `sessionId`, as it was.** It is null on every runner with no session. Ours had none until
  the first non-ASCII typing (D43), and one started by hand, or by an averi from before A191, has none either. The
  recorded envelopes (tests/fixtures/wda-source-*.json) all say null. It ties nothing, unless averi opens a session
  itself.
- **A session opened at each start** (chosen). The start opens it right after its runner answers `/status`, on a port
  that was free when it spawned (the A90 claim) and that nothing else has looked at since. The id it gets back
  belongs to our runner, and no other process can produce it. An answer that carries it came from that runner,
  whatever start number is up when the answer arrives.
- **The start number.** It changes on another read's restart too (the row's premise). It still decides when a
  request is sent (A179), but not whose answer came back.
- **`/status`'s build fields** (bundle id, version, the build's time). They are the same for every averi process
  that shares the DerivedData build, and they carry no UDID or port. They are also not on a `/source` answer.
- **A token in the runner's environment** (`USE_PORT` and the like). WDA echoes none of them in an answer.
- **The listening socket's owner** (`lsof`, a pid). It is not per answer: the port can change hands between the look
  and the answer. The sandbox also hides other processes' sockets from `lsof`.
- **The body's shape.** A server that is not WebDriverAgent already fails `parseWdaSourceValue` ("no element root").
  The case this row is about is another WebDriverAgent (another averi's, or one started by hand) binding the port
  after ours died. Its sessionless answer has the same shape as ours.

What changes (adapters/wda.ts#WdaServer):

- **Each start opens its session before `ensureRunning` resolves** (`WdaServer.openSession`, `KEYS_SESSION`: no
  software keyboard forced, batch-10's G4 found no keyboard pref, simulator domain or tree changed by it). Before, the
  first typing opened the session. Now there is one `POST /session` per start, typed or not. The start is kept as
  `OwnStart` (its number and its session id). Opening a session lazily would not be sound: it could be opened on
  whatever answers by then. A failed `POST` is asked once more while the start is still up: the runner answered
  `/status` a moment ago, and the `POST` types nothing, so one transient failure does not cost the start (under
  `auto`, a failed start falls back to idb for the adapter's life). A start that still cannot open its session fails,
  its runner killed and its port drained (`WdaRunner.drain`), because it is ours. A `POST` that fails after its start
  is no longer up is neither asked again nor drained: the start up by then is another, and is left alone. A stop
  during the `POST` fails the start as stopped. A stranger's look during the `POST` fails it as "session was opened
  but not kept".
- **Sent only on a start that is up with its session open** (`WdaServer.ownStart`, asked with nothing async before the
  send, as A179 put it). A start that is up while its session is still being opened is the start in flight:
  `ensureRunning`'s fast path waits for it, and `quickSourceIfUp` asks nothing of it.
- **An answer is taken only if it carries that start's session** (`WdaServer.ownAnswer`), for `source()`,
  `quickSourceIfUp()`, `activeAppInfo()` and a typing's success. `activeAppInfo()` asked while no start has its
  session open (a start's session still being opened) was taken as before, until the A217 amendment below; a
  refusal reaches `WdaTreeSource`'s failed ask like any other failure. Any other answer is refused: another id, null,
  no `sessionId`, or a body that is not an envelope. The refusal says the answer did not come from the WebDriverAgent this session started on
  the port, names what it carried (the id, quoted and cut to 64 characters, or "no session id"), and says the read was
  not used (or that averi's WebDriverAgent typed nothing). The start is given up: `WdaRunner.disown`, now public, kills
  our xcodebuild and moves to `none` without draining the port, because what listens there may belong to someone else.
  The next call starts WebDriverAgent under the A90 rules once the port is free, and the claim refuses a port another
  runner holds. The
  give-up applies only to the start the answer was for, and only while that start is still up. A late answer for
  start 1 does not give up start 2.
- **A lost session is no longer made again** (it was the D43 retry, ADR 0037). An HTTP 404 or "invalid session id" on
  `/wda/keys` means what answers the port does not hold our session. That is another runner, or another client that
  replaced the session there. Nothing was typed. The start is given up the same way, and the typing fails saying so. A
  session made on whatever answers would tie nothing to our runner. G4's case, an old session sent to after a runner
  restart, no longer arises: each start opens its own session, and a typing is sent only on the start that is up.
- `stop()` no longer forgets the session: `ownStart` compares start numbers, and numbers never repeat.

Read across another read's restart, the A179 case: a `/source` sent on start 1 and answered after start 2 came up is
taken when it carries start 1's session. A request cannot reach start 2's runner on start 1's connection.

What stays open:

- **`activeAppInfo` asked during a session's opening** was not checked: no start has its session open yet, and the
  launch's foreground wait asks only `upGeneration`, which is already set then. Closed by the A217 amendment below.
- **Another client replacing our session** (Appium, or a script `POST`ing `/session` on our port) now reads as a
  foreign runner: the start is given up. The give-up kills our xcodebuild without draining, so our runner, which
  answered, may still answer `/status` for a few seconds: a call in that time is refused by the claim as a port
  another WebDriverAgent holds, and one after it starts a new runner. Slower, and worded as another's port, but never
  a read taken from the wrong runner.
- **A request already sent is still not called back** (A179). What changes is that its answer is no longer taken from
  another runner. Another WebDriverAgent never types the text: the route names our session, which it does not hold,
  so it answers 404. A server that is not WebDriverAgent and took the port after the last look still receives the
  text, as under A179. Its answer is refused, so averi does not report that text as typed into the app.
- **The session's cost and effect at the start**: G4 measured a session that changed no keyboard pref, simulator
  domain or tree. Session creation also runs WDA's `resetSessionSettings` and `disableEventLoopDelay`. Measured on the
  lab simulator by the A216 amendment below: no cost found, and the keyboard reading unchanged.

Golden Changed 0 (no recording runs WdaServer). Gate C (the owner's `npm run truth:lab:ios`) is owed. It is the first
device run where every start opens a session.

Tests:
- tests/adapters/wda.test.ts:
  - The recorded envelope carrying the start's session is taken.
  - These are refused with their exact text, xcodebuild killed and nothing listed: the recorded envelope as-is (null,
    another WebDriverAgent with no session), the same envelope with another runner's UUID, JSON with no `sessionId`,
    and an empty body.
  - `quickSourceIfUp` refuses and gives up the start the same way, then asks nothing, and it takes its own.
  - A `/source` sent on start 1 and answered after start 2 came up: start 1's id is taken, while null and start 2's id
    are refused, and start 2 stays up in all three cases.
  - A start that is up with its session still being opened gets no read and makes a typing wait, the first start's
    included (no session open anywhere yet).
  - A start that cannot open its session fails only after its wedged runner is listed and killed.
  - A session `POST` that fails once (an HTTP error, or not completed) is asked again and the start comes up; one that
    fails twice fails the start; one that fails after its start was stopped and replaced is not asked again, and the
    new start is not drained.
  - A session id longer than 64 characters is cut in the refusal.
  - `activeAppInfo()` with no session id or another runner's is refused and gives the start up
    (tests/adapters/wda-tree-source.test.ts too: the launch's ask throws, then declines).
  - The `keys()` describe was rewritten for the session opened at the start: four lost-session bodies, two lost at
    once, a success with no id or another id, a stop or a stranger's look while the session opens, and the budgets.
- tests/helpers/fake-wda.ts#fakeFetch now stamps the active session's id, as WDA does.

Each guard was hand-mutated and killed:
- `ownAnswer`'s equality made always true;
- `ownAnswer`'s give-up removed;
- `ownStart`'s number check dropped;
- `disown`'s "still the one up" guard dropped;
- `openSession`'s check after the `POST` dropped;
- `openSession`'s drain dropped, and its "still up" guard before the drain made always true;
- `openSession`'s second `POST` dropped, and its "still up" guard before it dropped;
- `ownStart`'s `own?.` made `own!.` (asked during the first start's `POST`);
- `activeAppInfo` without `ownAnswer`;
- the refusal's id no longer cut to 64 characters;
- `ensureRunning`'s fast path back on `upGeneration`;
- `keys()`' lost-session give-up dropped, and its success not checked;
- `quickSourceIfUp` and `sourceAttempt` without `ownAnswer`;
- `keys()` and `sourceAttempt` sending with no start up;
- the refusal's id dropped from its text.

## Amendment: A217 — `activeAppInfo` asked while a start's session is being opened waits for it (2026-12-12)

From A191 (backlog row A217). A start is up (`upGeneration`) a moment before its session is open (`openSession`). The
launch's foreground wait asks only `upGeneration`, so an `activeAppInfo` asked in that moment found no start with its
session open and was asked unchecked: a stranger answering the port then was read as the launched app. The moment
arises when a launch's `startBeforeLaunch` finds WDA already up because a concurrent read is bringing it up, or when a
read starts WDA while a launch of an app whose WDA build is not cached waits.

**Decision: `activeAppInfo` waits for the session, then asks on it** (adapters/wda.ts#WdaServer.activeAppInfo). The
candidates, judged:

- **Wait for the opening** (chosen). The opening is the attempt in flight (`ensureRunning`'s), bounded by its own
  budget: `POST /session`, 2–3 ms measured (batch-10's G3 and G4), `SESSION_TIMEOUT_MS` asked at most twice, and the
  drain of a start that cannot open one. Once open, the ask is checked like any other (`ownAnswer`). A start that does
  not keep its session (it cannot be opened, the start is stopped, or a stranger's look gives it up) fails the ask as
  not up (`notUp`, "/wda/activeAppInfo was not sent"), nothing sent: `WdaTreeSource` remembers it for that start, and
  the launch's note says it could not check. The next read waits for the same opening (`ensureRunning` joins it), so
  the wait costs a launch nothing a read after it would not pay. Its worst case is accepted: two hung `POST
  /session`s and the drain keep the ask about 21.5 s (2×`SESSION_TIMEOUT_MS` plus a drain of about 1.4 s), which can
  run past `FOREGROUND_WAIT_MS`. It is rare, since the POST normally takes 2–3 ms.
- **Decline, as a not-up WDA does.** The wait would then end `declined`, which is silent: the launch's check switched
  off with nothing to say so, D48's bug, for every launch that lands in the moment.
- **Wait in `startBeforeLaunch` instead.** It covers only the first case above, not a read that starts WDA after the
  launch's own check.

What does not change:

- **A start up with its session open** is asked at once: the common path gains no wait.
- **No start up** (`upGeneration` undefined): `WdaTreeSource.applicationLabel` declines with no call, as before.
  `activeAppInfo` itself, asked then, still asked unchecked; no caller did (they ask `upGeneration` first). Closed by
  the A224 amendment below.
- **`quickSourceIfUp`** asks nothing of a start whose session is being opened (A191) and returns undefined: no alert
  read, so the reply falls back to its note. Its read is an aid at the wait's bound, never a check, and waiting there
  would add the opening to a reply that is already at its bound.

Accepted, with no code for them:

- **A stop during the wait** still waits out the `POST /session` in flight (at most `SESSION_TIMEOUT_MS`, 10 s): the
  stopped attempt settles only once its `POST` returns, and the ask then fails as not up.
- **A restart during the wait** ends the ask as not up rather than waiting for the next start: the wait is for the
  opening it found, and a later start's is another's to ask.

Golden Changed 0 (no recording runs WdaServer). No device run: the wait is the opening the next read already waits for.

Tests:
- tests/adapters/wda.test.ts: `activeAppInfo` asked while the first start opens its session, and while a restart does
  (start 1's session open, start 2's not yet): nothing is asked until the session is open, and a stranger's answer
  then is refused and the start given up, never returned. Our runner's answer on the session is taken. A session that
  cannot be opened (on the first start, and on a restart with start 1's session still held), or a stop during the
  opening, fails the ask as not up with nothing asked.
- tests/adapters/wda-tree-source.test.ts: `applicationLabel` asked during the opening asks only once it is open; a
  stranger's answer throws, never a bundle, and our runner's names the app.

Each guard was hand-mutated and killed: the old unchecked fallback restored; the wait dropped; the not-up early ask
dropped; the not-up failure made an unchecked ask; the wait's catch dropped; the answer no longer checked; the
post-wait re-check (`ownStart`) made `own` (a restart whose session cannot be opened: start 1's session would be
asked).

## Amendment: A224 — `activeAppInfo` with no start up fails as not up, nothing sent (2026-12-12)

From A217 (backlog row A224). After A217, `activeAppInfo` asked with no start of ours up (`upGeneration` undefined)
was the one ask left unchecked: it sent `GET /wda/activeAppInfo` and returned whatever answered the port. No caller
reached it (`WdaTreeSource.applicationLabel` declines with no call when nothing is up), but a future caller would have
read a stranger's bundle as the app's.

**Decision: it fails as not up (`notUp`, "/wda/activeAppInfo was not sent"), nothing sent**
(adapters/wda.ts#WdaServer.activeAppInfo). Every answer it returns now carries the session of the start it was asked
of (`ownAnswer`). It still never starts WDA and does not wait for a start in flight that has not reached `/status`
(that bring-up can take minutes, a build included): only a start already up and opening its session is waited for
(A217). The only caller is unchanged: it asks `upGeneration` first, and a not-up failure thrown by the ask is
remembered for that start like any failed ask.

Golden Changed 0 (no recording runs WdaServer). No device run: no caller reaches the changed branch.

Tests: tests/adapters/wda.test.ts — `activeAppInfo` on a server never started, after `stop()`, and while a start is in
flight before `/status` answers: it fails as not up at once, nothing asked, nothing spawned (the "server never started"
test, which pinned the unchecked ask, now pins the failure). Hand-mutated and killed: the unchecked ask restored (all
three fail); the guard dropped (the in-flight case waits for the bring-up and asks).

## Amendment: A216 — A191's session measured on the lab simulator (2026-12-12)

From A191 (backlog row A216). A191's decision rests on WDA 16.1.7's source: every answer carries the active session's
id. No answer had been recorded with one, so every fixture said `"sessionId": null`. Its cost at the start and its
effect on the keyboard were not measured either. One device batch measured both, on the lab simulator (averi-lab
iPhone 17, iOS 27.0, WDA 16.1.7 built for the 27.2 SDK; scripts/truth/a216-probe.ts, run by the owner on 2026-12-12,
exit 0, every simulator domain put back and compared).

**What was measured:**

- **The id is on every route.** `/status`, `/wda/activeAppInfo` and `/source` read after a start carried the id its
  `POST /session` returned, on each of the three `WdaServer` starts and every read (27 answers). They are recorded
  as-is as tests/fixtures/wda-status-session-a216.json, wda-activeappinfo-lab-session-a216.json and
  wda-source-lab-open-session-a216.json, all carrying `A205445E-868A-4D08-8F43-443338638745`. The same reads on
  three starts with no `POST /session` (src/adapters/wda-runner.ts#WdaRunner alone, a start as before A191) carried
  `null`, 27/27.
- **Counts, over the batch's own process.** It made 10 xcodebuild starts: 7 `WdaServer` starts (the three timed
  below, the keyboard's, the typing's start and its restart, and ADR 0010's A218 drags') and 3 starts with no session.
  There were 7 `POST /session`, one per `WdaServer` start, none failed, and 0 answers were refused or failed to open a
  session. live.ts's two runs (below) ran in
  their own processes; their replies report no refusal.
- **`POST /session`: 2–3 ms** (7/7, median 2), as batch-10's G3 and G4 measured. `SESSION_TIMEOUT_MS`'s 10 s stands.
- **No measured cost at the start or on the reads.** The starts were interleaved, a `WdaServer` start then one with
  no session, three times:

  | | Start (ms) | `/source` (ms, 15 reads) | `/wda/activeAppInfo` (ms, 9) | `/status` (ms) |
  | --- | --- | --- | --- | --- |
  | A191 (`POST /session` at the start) | 3536, 4515, 6019 | 28–86, median 52 | 8–67 | 1 |
  | Before A191 (no session) | 3511, 5518, 6022 | 31–78, median 46 | 10–64 | 1 |

  The starts grow over the run alike in both kinds, so the run's order governs them, not the session. Each pair
  differs by -1003 to +25 ms, and the session's own 2 ms is inside that spread. `/source` on the lab's `open` cell
  (8.7 KB) is the same within its spread. The first `activeAppInfo` after a launch is the slow one in both kinds.
- **The keyboard on a fresh start with nothing typed.** form-keyboard focuses its field itself on launch. On a
  `WdaServer` start, the keyboard band read from `/source` (`keyboardInTree` over `parseWdaSourceValue`) was
  `0,573 402x301`, the app's own keyboard frame exactly (the lab's model: visible, the field postcode). So the
  session's `forceSimulatorSoftwareKeyboardPresence: false` hides no keyboard. live.ts on WDA, each run on a fresh
  start: k1 and k2 ok 2/2 (k2 is `keyboardDismiss` on the title, which hid the keyboard and tapped), and the dismissal
  group 12/12 ok, nothing typed.
- **Non-ASCII typing after a read's restart.** The probe launched form-basic, tapped `name` (focused), and killed
  the runner inside the simulator, leaving its xcodebuild alive. Start 1 still read as up. `source()` then failed
  (`fetch failed`), and it restarted once ("stopped answering … restarting it once"). The
  read, restart included, took 5110 ms. Start 2 opened its own session (2 ms). `keys('Šťastný ľ')` sent on start 2's
  session left the field holding `Šťastný ľ` whole, still focused. One restart and two sessions, as A191 says: a
  typing is sent only on the session of the start that is up.

**Decision: nothing changes.** A191 stands as decided. Its premise, the id on every answer, is now recorded. Its cost
is the 2–3 ms of one `POST`. Its keyboard effect is none. The A191 "what stays open" item on cost and effect is
closed here. Its other items (another client replacing the session, a request already sent) were not provoked and
stay open.

Golden Changed 0 (no recording runs WdaServer).

Tests: tests/adapters/wda.test.ts (A191's describe, its A216 part):
- The three recorded envelopes carry the one id.
- `/status` as recorded is a ready WebDriverAgent, and `/source` and `/wda/activeAppInfo` as recorded are taken by a
  start whose `POST /session` returned that id.
- The same `/source` reaching a start that opened another session is refused, naming the id it carries, the start
  given up.

Hand mutant: `ownAnswer`'s comparison made always true fails the refusal test.

## Amendment: A237 — SpringBoard's tree with an app in front is read again, then refused (2026-12-23)

**Evidence.** A219's records (docs/truth/live-records/ios-measure, iOS 27.0): WebDriverAgent's first `/source` on the
iPhone 17 and the iPad Pro 11 was SpringBoard's tree while the lab app was in front. idb read the app a moment later,
and the next `/source` recorded, `insets-landscape`, was the app's. The iPhone Air and the iPad mini read the app at
once. The wrong tree is not bare (it lists the app switcher's card and the status bar), so an `absent:` passed on it.

The payload itself tells the case. Both wrong trees hold the window `SBSwitcherWindow:Main` with the card
`card:dev.averi.lab:sceneID:…` at the screen's size, and nothing labelled is visible outside that window. The recorded
home screen has no such window. The recorded alert over Contacts has the card, and the alert visible outside it.

**Decision.** `wda-source.ts#appUnderSpringBoard` names the app when the root is labelled `' '`, a card covers at least
`SCREEN_SIZED_FRACTION` of the screen's area, and nothing labelled or valued is visible outside the switcher's window.
`WdaTreeSource.read` then reads again every 200 ms for up to `FOREGROUND_WAIT_MS` from the first wrong answer. A tree
still SpringBoard's at the end fails the read, naming the app whose card fills the screen. A failed read is a poll
miss, so no `absent:` passes on it. The first other tree writes one stderr line: how long after the first wrong read it
came.

A caller that retries a failed read (`verify/capture.ts#readTreeWithRetry`, five attempts) pays the wait once. The
source keeps a wait spent whole, and a read started within `SPENT_WAIT_KEPT_MS` (2 s) of its last wrong answer fails at
its first wrong one. 2 s is longer than the longest pause before a retry (500 ms). It is counted to the read's start, so
a slow `/source` does not make the retry wait again. A read started later, one that meets another app's card, or one on
a new WebDriverAgent start waits whole again. A read that failed for another reason before its wait was spent keeps
nothing. Inside one read the wait is one, whatever the card: an app that changes during it does not start it again, so
it stays bounded, and the error names the last card with the whole wait's time.

The rule judges every read, so a restart in mid-session, `auto` once it chose WebDriverAgent, and a deep link as the
first call need nothing of their own. An app's tree costs one comparison of the root's label.

**Rejected.**
- The label `' '` alone: the home screen, an alert and the Notification Centre carry it too. Each would wait 3 s.
- Once per WebDriverAgent start, until another tree was read: blind to a later wrong tree on the same start.
- Asking `/wda/activeAppInfo`: WebDriverAgent finds the active app the same way for both, so it would repeat the mistake.
- Returning the tree after the wait with a note: every reader and every verdict would have to know the note.
- Failing when the launched app is not the tree's: an agent may go to the home screen on purpose, and the card names the
  app in front without averi keeping which it launched.

**Residuals.**
- How long the wrong tree lasts is unmeasured, so 3 s may be too short. The stderr line gives it from now on,
  past the bound too when each read starts within 2 s of the last wrong answer. Otherwise nothing is written. When
  WebDriverAgent was restarted inside the read, the line's time includes the restart and is not the wrong tree's.
- The card filling the screen does not prove the app is in front and well: a dark lock screen, Siri or a hung app may
  give the same payload. The read is refused then too. A screenshot still works.
- The remedy the error names restarts WebDriverAgent, and just after a start is when the wrong tree was recorded.
- Not told, and returned as before: an iPad app in a window smaller than the screen, two apps side by side, and an app
  under something SpringBoard shows with a label (a Live Activity in the Dynamic Island, a notification
  banner). None is recorded.
- That the Notification Centre, the Control Centre and the open app switcher read as SpringBoard's own is inferred from
  the rule, not recorded.
- `WdaTreeSource.systemAlert` and the raw `WdaServer.source` (scripts/truth/measure-ios.ts) are unchanged.

Tests: tests/adapters/wda-springboard-tree.test.ts, over the recorded trees.

## Amendment: A248 — `/source` without the attributes nothing reads; a start looked at every 100 ms (2026-12-25)

**Decision.** averi asks one route, `wda.ts#SOURCE_ROUTE`: `/source?format=json&excluded_attributes=` with `frame`,
`nativeFrame`, `focused`, `nativeAccessibilityElement`, `minValue` and `maxValue`. `source()` and `quickSourceIfUp()`
both send it.

Read in WebDriverAgent 16.1.7 (XCUIApplication+FBHelpers.m, `dictionaryForElement:recursive:excludedAttributes:`): each
of the six has a block of its own, and a name in the set skips the block, so the value is not computed either. `rect`,
`type`, `label`, `value` and `rawIdentifier` are written before the blocks and always stay. A name it does not know
matches no block. A WebDriverAgent without the parameter sends every key, and the parser passes over them. So there is
no switch to turn it off.

They are 31 to 38 % of the bytes of the 71 committed raw captures that carry them (`minValue` and `maxValue`, which only
a slider or a stepper has, are in none). What this saves in time is
unmeasured. A capture recorded through averi's own server from now on (scripts/truth/capture.ts, measure-ios.ts) lacks
the six keys. scripts/truth/a216-probe.ts asks the same route of the runner it starts itself.

Tests: tests/adapters/wda-source-unread.test.ts (every raw WebDriverAgent payload under tests/fixtures parses to the
same tree without the keys, and a made-up slider and stepper for `minValue` and `maxValue`); both reads' URL in tests/adapters/wda.test.ts and wda-tree-source.test.ts.

**The ready poll.** The pause between two looks for a start's readiness (`wda.ts#POLL_INTERVAL_MS`) is 100 ms, before
500. A start is found up at most 100 ms after WebDriverAgent answers, 50 on average, where it was 500 and 250. Nothing
else about the poll moves:

- Looks follow one another and never overlap. Each has its own 1 s (`wda-runner.ts#STATUS_PROBE_TIMEOUT_MS`), so a
  listener that hangs is asked every 1.1 s, where it was 1.5 s.
- The 60 s ready timeout is a time on the elapsed clock. Nothing counts looks.
- The port's claim is made before the spawn, and every look still classifies what answers: a stranger is found sooner
  and gives the start up as before (A90, A173). The session is opened on the first answer, as before (A191).
- WebDriverAgent registers its routes before its server listens (FBWebServer.m), so an earlier `POST /session` meets
  no half-made server. It is still asked once more if it fails.

scripts/truth/a216-probe.ts polls the runner it starts itself at the same interval, so its two kinds of start compare.
Its record of 2026-12-12 was made at 500 ms for both.

Tests: tests/adapters/wda-clock.test.ts (ready 120 ms after the spawn is up at 200; one that never answers has its whole
60 s).

## Amendment: WebDriverAgent listens on loopback alone (2026-12-26)

WebDriverAgent's HTTP server has no authentication, and without `USE_IP` it listens on every interface of the Mac: a
host on the same network could read the screen's tree and send taps and keys. Every start now passes
`TEST_RUNNER_USE_IP=127.0.0.1` (`wda-runner.ts#WDA_HOST`, the address averi itself asks). Read in 16.1.7: `USE_IP` is
`FBConfiguration.bindingIPAddress`, which `FBWebServer.startHTTPServer` hands to the socket, and the built xctestrun
holds the same empty placeholder for it as for `USE_PORT`. Seen on an iOS 27.0 simulator on 2026-12-26: the listener is
`127.0.0.1:8100` alone, `/status` answers, and a frame of the stream below has 979 bytes.

What stays open:

- **The MJPEG screen stream, port 9100, on every interface.** `FBTCPSocket` always binds the wildcard address, and
  nothing turns the stream off. `MJPEG_SERVER_PORT` only moves it: 0 takes a random port, and WebDriverAgent's own port
  is bound a second time, since the socket sets `SO_REUSEADDR`. So averi passes `MJPEG_SCALING_FACTOR=1`: frames of 1 %
  of each side, too small to read. The port itself still answers, whoever reaches port 8100 can set the scale back
  (`mjpegScalingFactor`, a session setting), and a frame whose thumbnail fails is sent full size.
- **CORS.** WebDriverAgent sends `Access-Control-Allow-Origin: *` with no switch, so a web page open in a browser on
  this Mac may still reach port 8100.

To prove it, with WebDriverAgent up (after any iOS tree read, the MCP session still open), outside the sandbox:

```
lsof -nP -iTCP:8100 -sTCP:LISTEN
curl -s http://127.0.0.1:8100/status
curl -s -m 3 http://127.0.0.1:9100/ | grep -a -m1 Content-Length
```

The first must list `127.0.0.1:8100` and no `*:8100`, the second must answer, and the third must name a few kilobytes at
most; a full frame is far larger. A second simulator has port 8101.

## Amendment: a failed `/source` restarts only the start it was sent on (2026-12-26)

With two reads in flight on a start that wedges, the later failure stopped the start the earlier one's restart was
bringing up. Failing later still, it took the new start's `/status` answer for the old one's and reported a deep tree.

So once its probes are done, a failed `/source` whose start is no longer the one up is sent once more, on the start
that is, or that `ensureRunning` brings up. It stops and drains nothing. It counts as that read's one restart, so a
read still asks at most twice; when the second start was replaced too and a newer one answers, the read fails saying
so. Held by tests on a fake WebDriverAgent ("two reads in flight on a start that wedges"); not yet seen on a
simulator.
