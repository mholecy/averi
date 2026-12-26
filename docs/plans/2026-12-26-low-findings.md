# Plan: the low findings of the review of 2026-12-26

Source: docs/audits/2026-12-26-full-code-review.md (R ids). Every low finding was checked again by a second reader, who
tried to refute it at 7e8b56e0. None was refuted: 4 are cured with the medium ones (R30, R59, R61, R104), 76 are to be
fixed here, 6 are left, with the reason.

Status: all 76 done the same day (backlog A261–A267). Three differ from the text below: R43 follows a symlink when this user
owns both it and its target; R82 also shows blocks that may be the app's, under a heading that says so; R35 lets a PASS
replace a FAIL too.

Each package is one loop: own worktree, failing test first where behaviour changes, independent review, golden, merge. Packages
1, 2, 4 and 6 can run side by side; 3 and 5 may join when a slot is free; 7 runs alone at the end. At most three
implementers at once, no Stryker while they run, one `npm run mutate -- --force` after the last merge.

| Package | Row | What | Value | Findings |
|---|---|---|---|---|
| 1 | A261 | What averi tells and keeps: secrets, config, health line, tool text | high | 10: R2, R3, R4, R41, R42, R43, R71, R73, R74, R82 |
| 2 | A262 | Gates and measurements that say more than they measured (differential, golden, A41, batch) | high | 12: R11, R12, R14, R15, R16, R17, R18, R19, R21, R24, R25, R27 |
| 3 | A263 | Live judges and lab measurements | high | 10: R26, R28, R31, R32, R33, R34, R35, R36, R37, R38 |
| 4 | A264 | Adapters: discovery, WDA, idb, Android dumps | middle | 11: R5, R7, R45, R46, R47, R48, R63, R64, R65, R67, R68 |
| 5 | A265 | Judging and wording: ui-tree, verify, interact | middle | 14: R10, R49, R50, R51, R54, R55, R56, R57, R60, R62, R77, R80, R83, R84 |
| 6 | A266 | Tests: those that prove nothing, and copied helpers | low | 18: R85, R86, R87, R88, R90, R91, R92, R93, R94, R95, R96, R97, R98, R99, R100, R101, R102, R103 |
| 7 | A267 | Exports nothing else uses | low | 1: R9 |

Only R63 needs a simulator; no other needs a device or a decision.

## 1. What averi tells and keeps: secrets, config, health line, tool text (A261)

Touches flow/, run/, mcp/. R42: report the parser's code, line and column, never its message. R3 changes LaunchOptions: after ADR 0052 is merged.

- **R2**, S, confirmed. The assert tool's description (and skill/references/tools.md:257) says each element spec takes "timeout", but timeout belongs beside element, not inside it.
  - Fix: src/mcp/tools.ts assertsInput and skill/references/tools.md (asserts line): 'Each element assert takes "timeout" beside "element" (...)'. Change both together. Red first: a tool-descriptions test that the text says beside "element".
- **R3**, M, confirmed. A clearState launch that wipes and then throws is neither counted nor reported as a wipe, though skill/references/tools.md:34 promises a count of the wipes this session has made.
  - Fix: LaunchOptions gets onWiped?: () => void; android.ts#launchApp calls it right after pm clear, ios.ts#launch right after clearAppData resolves (a later step may still reject). flow/launch.ts#launchApp counts there and, when the launch then throws, adds the wipe sentence to the error, keeping its type, headline and read advice (ExecError.withNote for an ExecError). Drop the comment above launchApp. Red first: tests/flow/launch.test.ts, a fake that wipes then throws gives count 1 and names the wipe; the existing "a launch that throws counts nothing" stays for a throw before the wipe. Fakes that wipe must call onWiped.
- **R4**, S, confirmed. README says React Native on iOS needs one extra yaml line; with the default treeSource auto (WebDriverAgent) it does not, as SETUP.md step 4 says.
  - Fix: README.md: delete the parenthesis "(React Native on iOS needs one extra yaml line ...)". No test.
- **R41**, S, confirmed. Redaction searches for the raw secret only, while failure texts quote node contents with JSON.stringify, so a secret holding a backslash or a double quote is printed in the trace and the error.
  - Fix: src/flow/credentials.ts#redactSecrets: search each secret and JSON.stringify(secret).slice(1,-1). Red first: a credentials test with a backslash and a quote. All masked, tests/flow green.
- **R42**, S, confirmed. A YAML syntax error is reported with the parser's code frame, which quotes the offending source line, so a literal credential in averi.yaml is copied into the tool reply.
  - Fix: src/flow/config.ts#parseConfig: parse with { prettyErrors: false, lineCounter, logLevel: "error" }; report err.code plus line and column, never err.message; an error with no code (ReferenceError, unresolved alias) gets fixed words. Do not attach the raw error as cause if anything prints causes. Red first: config tests that the message holds neither the value nor the line, for `S3cr3t: pw`, `@S3cr3t`, `|S3cr3t`, `*S3cr3t`. Not prototyped.
- **R43**, S, confirmed. The compiled OCR recognizer is executed from a fixed, predictable path under os.tmpdir() if a file merely exists there; os.tmpdir() is the world-writable /tmp when TMPDIR is unset.
  - Fix: Keep the path (scripts/differential/fake-device.ts and tests/setup/temp-root.ts name it). ocr.ts#buildBinary: mkdir the folder 0700, lstat it; not a real folder or not owned by this user => refuse, naming it; ours => chmod 0700; only then look for the binary. wda-runner.ts: open the log with O_NOFOLLOW (O_WRONLY|O_CREAT|O_TRUNC). Red first: an ocr test where averi-ocr-bin is a symlink; a runner test with a symlinked log. Not prototyped. A home cache folder would also work but moves the harness and writes to the real home in tests.
- **R71**, S, confirmed. type_pin strips the formatting of a secret but only the formatted text is registered for redaction, so the digits actually typed are shown in clear when the screen echoes them.
  - Fix: As proposed: when resolved.secret, add the stripped pin to this.secrets. Side effect: a credential with very few digits would star those digits everywhere in the trace, as a short plain secret already does.
- **R73**, S, confirmed. A trailing comment on a quoted .env.averi value is kept, quotes included, so a wrong secret is typed without a word.
  - Fix: src/flow/load.ts#parseEnvFile: /^(['"])(.*?)\1(?:\s+#.*)?$/ ; unquoted values untouched. Red first: a load test. A, B, F right; pa#ss, "ab#c", "p"#q" and unquoted "secret # prod" unchanged.
- **R74**, S, confirmed. An empty subclass of MissedError that nothing tells apart: constructed once, never tested by instanceof, no name of its own.
  - Fix: engine.ts: delete the class, throw MissedError in waitTimeoutError.
- **R82**, S, confirmed. The crash scan runs over the whole device's log and is not tied to the app, so another process's crash or ANR is printed as the excerpt under the app's death.
  - Fix: src/run/app-health.ts: collect blocks; if any names the app id, show only those as "Crash excerpt:"; else head them "Crash lines from the device log (none names <appId>, may be another process):". On iOS the bundle id is seldom in the line, so that heading will be usual. Red first: the two cases above. Existing exact-text pins in tests/run/app-health.test.ts have no Process line and need the new heading. Not prototyped.

## 2. Gates and measurements that say more than they measured (differential, golden, A41, batch) (A262)

R14 and R15 share the same lines of run.ts.

- **R11**, S, confirmed. golden exits 0 when it replayed nothing: an empty --only, or a corpus with no truth capture, is a green gate with 0 checks.
  - Fix: Throw when selectRecordings leaves no recording, before the replay. No legitimate caller found that replays an empty selection.
- **R12**, S, confirmed. The waits between OCR probes (250 ms, 1000 ms) do not happen in golden: its own sleep() goes through src/util/sleep.ts, which golden's virtual clock fakes, so the three probes run back to back.
  - Fix: Wait with a setTimeout called in ocr-probe.ts itself: checked, it took 251 ms after the clock was installed. Deciding OCR before the install also works for golden.ts, but not for the test files that install the clock themselves.
- **R14**, M, confirmed. The differential reports '0 differing' and exits 0 when it compared nothing useful, with no warning.
  - Fix: scripts/differential/run.ts: claim() rethrows all but EEXIST; the parent applies --only itself, throws when nothing is selected, and throws when the results' ids are not exactly the selected ones; a WARNING line names trees whose base ui_snapshot is ERROR/THROW on both sides (warn, not fail: a broken capture may be compared on purpose). run.ts runs on import, so put the selection/completeness/unread checks in a small pure module and test that first (red: empty selection, a missing id, ENOENT). SAME FAULT, not in the finding: golden.ts#selectRecordings with --only ',' (or '') gives 0 checks and exit 0 (ran it): refuse an empty token list there; red test in tests/differential/golden-cli.test.ts or beside selectRecordings' tests.
- **R15**, S, confirmed. Worktrees checked out for --old/--new are left behind when anything fails before the try block.
  - Fix: run.ts#parent: load the corpus (and apply R14's selection) before any codeRoot; call both codeRoot inside the try whose finally cleans up what exists; the same-checkout branch then needs no cleanup of its own. Do it with R14 (same lines). golden.ts already loads its corpus inside the try. Test: spawn run.ts with a missing corpus and an unresolvable --old: the error must be the corpus's (red today: git's error comes first).
- **R16**, S, confirmed. `export { pct }` has no importer, and golden.ts itself does not use pct.
  - Fix: Delete the re-export and pct from the import. No test; lint/tsc is the proof.
- **R17**, S, confirmed. The A41 report block PASSes ('every part measured') when the A41b table or the A41c hit test measured nothing: unprovenOf looks only at the cadence, the two first-tap legs and the foreground leg.
  - Fix: Add table rows with no warm spread for a source whose file was read. Do NOT flag the hit test on any unproven target: the committed probes 3 and 4 have 3 unproven of 15 (scroll-bounded S/O, footer O, a known result of A41c), so every normal run would turn INCONCLUSIVE. Flag it only when there is no row or every target is unproven.
- **R18**, S, confirmed. A motion that recorded no trial at all is not noticed, so the cadence verdict can be `shorten` although the rule needs every motion seen moving 15 times.
  - Fix: Judge against the expected motions, an absent one counting 0. The cadence file already holds `motions`, but A41Parts.cadence does not declare it: read it there, and keep files without it readable.
- **R19**, S, confirmed. Foreground launches that errored before anything was read count towards the 5 needed, so an unmeasured leg is taken as a proven `no`.
  - Fix: a41.ts#foregroundOf: n and clearState count only launches with no error and a label or bundle read; seen still lists all, and the unproven line says how many were not read. Red first in tests/perf/a41.test.ts: 5 errored runs must be unproven; 4 read + 1 errored too; 5 read with a wrong bundle stay a proven no.
- **R21**, S, confirmed. Rounds whose state call failed or was unreadable (`unknown`) are summed in the 'keyboard down' row, with the timed-out calls' walls in its median and p90.
  - Fix: keyboard-rounds.ts#legTable: down = state 'hidden'; a third row 'state not read' for 'unknown'. Red first: that three-round leg in tests/perf/keyboard-rounds.test.ts.
- **R24**, S, confirmed. Each output chunk is decoded on its own, so a multibyte UTF-8 character split between two chunks becomes replacement characters.
  - Fix: batch/proc.ts#startedOf: setEncoding('utf8') on stdout and stderr, as android-reader.ts already does. Red first in tests/truth/batch/bounded-proc.test.ts (real processes): a child writing one character in two parts. The same per-chunk decoding in src/adapters/idb-helper.ts, android-reader-protocol.ts and release/pack-smoke.ts is of stderr text only: leave.
- **R25**, S, confirmed. A skipped golden row is printed as ok.
  - Fix: calibration-report.ts#rowLine: a check with skipped prints 'not asked (<why>)'. Red first in tests/truth/calibration.test.ts.
- **R27**, S, confirmed. Exported and used only by its own test.
  - Fix: Delete the function, its describe and the import. ADR 0038's checklist line quotes that test title: drop the mention. Check the mutation floor of runner-lines.ts is still met (not run here).

## 3. Live judges and lab measurements (A263)

After the gates branch: R31 and R32 change the same judges. Replay every committed live record: no verdict may move but those named.

- **R26**, S, confirmed. It writes the global overlay_display_devices setting on whatever device --serial names, without the lab guard the other lab tools use.
  - Fix: capture-two-display.ts#main: await new AndroidLab(serial, { avds: LAB_AVDS }).guard() before the first shell line. Red first: a stub adb naming another AVD, no 'settings put' sent. NOTE: the one recorded run (a35-two-display/README.md) was on the Pixel_3a AVD by the owner's grant; the guard refuses that AVD, so a repeat must use a lab AVD.
- **R28**, S, confirmed. The lab WebDriverAgent port 8120 is declared here and again in batch/ios-defaults.ts, and written as a literal in capture.ts.
  - Fix: No new module needed (unlike the proposed fix): delete it from ios-defaults.ts, import it from ../lab-device.js in lab-lines.ts and ios-domains.ts, and use it in capture.ts. No red test; tsc and the existing port tests.
- **R31**, S, confirmed. The first reply (the fill of `abc`) is never judged, and the end state asked for, an empty field, is also the launch state.
  - Fix: live-cases.ts rn6: when !claimsDone(replies[0]), return LOUD 'the fill before the clear failed'. Red first beside the rn cases in the live tests.
- **R32**, S, confirmed. A `Tapped` that fired its target twice is ok: only an empty list and foreign events are refused. live-cases.ts case k4 (278) has the same hole with `submits.length > 0`.
  - Fix: k4: MISMATCH when submits > 1. judgeTap: MISMATCH when own.length > 1. The finding's plain 'exactly one' BREAKS live-rejudge.test.ts: judgeScroll passes launched, so w9-1..3 would turn LOUD into MISMATCH. In judgeScroll count own taps since atStop when that is a separate read (all 1084 fired cases then have exactly one), and keep `others` counted since launched. Red first: two own taps, two submits; keep a test with a stroke's press before the stop.
- **R33**, S, confirmed. "left the app" is recorded on WebDriverAgent's front app alone, although the same file (line 655) says WebDriverAgent can name SpringBoard with the app up.
  - Fix: measure-ios.ts#a219: when front is not the lab, tap FAR_BELOW through loggedOf (forIdb) and say 'left the app' only if nothing is logged; without idb's way of counting, report the drag as missing. Do NOT use the drag's own touch as the proof: a drag that really leaves can log its touch-down first. Red first: the frontSaid fake; keep the `leaves` test.
- **R34**, S, confirmed. The trees leg PASSes though no cell was primed, that is, though the stale-cache case it exists to catch was never set up.
  - Fix: As proposed: an unprimed deciding attempt goes to `missing`, and primed asks for a whole tree. The committed records keep their PASS under the first part.
- **R35**, S, confirmed. The record is chosen by how much was read, never by the verdict, so a FAIL can leave an older PASS standing as the repo's record.
  - Fix: Let a run whose answer.json has judged.verdict FAIL replace the record. Read it from `judged`, and leave answers without it on today's rule, which measure-ios.test.ts pins.
- **R36**, S, confirmed. `said` recommends 'CHANGE averi' even when the two trees differ (`wrong`) or something is missing; judgeIdle says CANNOT TELL in the latter case.
  - Fix: measure-wda.ts#judgeActions: lead with 'CANNOT TELL' when missing is not empty, 'LEAVE it' when unequal, else as now. Red first in tests/truth/measure-wda.test.ts.
- **R37**, S, confirmed. An `up` that fails after its xcodebuild started leaves that server running and forgets it at the next `up`.
  - Fix: measure-wda.ts#wdaGround.up: try the source(), on a throw shut that server down and rethrow. Red first: the same stub, one shutdown per failed up.
- **R38**, S, confirmed. Compares two rects field by field though the file already imports sameRect.
  - Fix: frames.some((f) => sameRect(f, r)). No new test; nodeFramesIn's tests cover it.

## 4. Adapters: discovery, WDA, idb, Android dumps (A264)

R63 last: first measure what simctl answers for an app that is not running and one not installed (simulator).

- **R5**, S, confirmed. Architecture 1: longPress is implemented by both adapters (android.ts:953, ios.ts:742) and no src code calls it; no tool or flow step exposes it.
  - Fix: Delete from src/adapters/types.ts, android.ts, ios.ts, src/ui-tree/read-handoff.ts, ARCHITECTURE.md (adapter verb list), tests/helpers/fake.ts, tests/ui-tree/read-handoff.test.ts, tests/adapters/android-reader-wiring.test.ts, and the long-press case in tests/flow/press-answered.test.ts. Leave the ADRs (records). No test can go red first; tsc is the guard.
- **R7**, M, confirmed. Architecture 3: the kill-children-on-exit registry is written twice, here and in idb-helper.ts:87, and both define MAX_FAILURES_IN_A_ROW = 2.
  - Fix: New src/adapters/exit-kill.ts (killOnExit, childGone, kill, killLiveChildren), used by idb-helper.ts and android-reader.ts; their two kill...OnExit exports go, tests import killLiveChildren. Red first: a small test of the new module, two children, the first kill throws, the second is still killed. Not wda-runner.ts: its hook is per runner and sends SIGTERM to a group.
- **R45**, S, confirmed. Every simctl runtime is listed as platform ios: a booted watchOS, tvOS or visionOS simulator counts as an iOS device, and the registry auto-picks the first booted one.
  - Fix: Skip keys that do not contain SimRuntime.iOS- (iPads use the iOS runtime, so they stay).
- **R46**, S, confirmed. The OS version of a device-specific runtime gets a trailing dot.
  - Fix: src/adapters/discovery.ts#listIosDevices: /iOS-(\d+(?:-\d+)*)/. Red first: a discovery test with that runtime key. Gives 27.2.
- **R47**, S, confirmed. fast-xml-parser's default maxNestedTags (100) is left on, so a deeper view hierarchy makes every tree read throw "Maximum nested tags exceeded", with no diagnosis.
  - Fix: src/adapters/android-tree-dialect.ts: maxNestedTags: 1000. Not much higher: with the limit lifted, 1000 parsed in 27 ms and 3000 overflowed the stack. Red first: a dialect test with 150 nested nodes.
- **R48**, S, confirmed. The loop reading type, frame and visible out of each InsetsSource line is written four times (lines 507, 559, 617, 674).
  - Fix: A generator insetsSources(block) yielding {type, frame, visible} in android-wm.ts, used by all four; +18/-16 lines. Existing android-wm tests guard it.
- **R63**, S, confirmed. terminate() swallows every simctl failure, not only "the app is not running", so terminate_app reports "Terminated <app> on ios" when nothing was terminated.
  - Fix: As proposed, but measure simctl's exit code and stderr for a not-running and a not-installed app first: a wrong match would fail every clearState launch of an app that is not running.
- **R64**, S, confirmed. The CLI run after a helper that died or never took the request gets the full timeout again, so one runIdb call can take almost twice its budget, against ADR 0032 (A229: "The caller's timeout is one budget over all of it").
  - Fix: src/adapters/idb.ts#runOnce: deadline taken before the helper runs; the CLI after it gets max(1, what is left). With no helper pass opts.timeoutMs unchanged. Red first: an idb-helper test with a late death. CLI got 99 ms; idb tests green but for two that need docs/truth.
- **R65**, S, confirmed. The `reject` field of Pending is stored and never read; only the closure's own `reject` is called, by the timer.
  - Fix: idb-helper.ts: drop the field and the key in run().
- **R67**, S, confirmed. A failed /source restarts whatever start is up or coming up now, not the start it was sent on, so with two reads in flight the later failure kills the restart the earlier one began.
  - Fix: Tested on a copy of src: `if (!restarted && this.ownStart() !== start) return this.sourceAttempt(true);` placed after the alive check and before stop() gives both fulfilled, 2 spawns, at all six lags. One check there is enough, as nothing async follows it before stop(). Existing tests were not run against it.
- **R68**, S, confirmed. The probe's outcome is memoized for the life of the process even when it is a failure or rests on a transient one.
  - Fix: src/adapters/xcode-env.ts: delete the memo entry when the probe rejects, and when the failure is an ExecError with didNotAnswer; a real non-zero exit stays memoized. Red first: two xcode-env tests, second call probes again. Second call gives undefined after 2 execs.

## 5. Judging and wording: ui-tree, verify, interact (A265)

Golden for R54, R80, R83 and R84; R54 and R83 change a judgement on shapes seen only in made or reconstructed trees.

- **R10**, S, confirmed. Architecture 6: small rules are written more than once: the PNG signature three times (also png-encode.ts:47, verify/png.ts:48), and pointText three times (scroll-text.ts:580, keyboard-dismissal.ts:138, app-holder-text.ts:213).
  - Fix: Only the identical pair: one pointText beside rectText in src/adapters/types.ts, imported by both files. Leave app-holder-text's format. SKIP the PNG signature: a published constant that cannot change.
- **R49**, S, confirmed. An unquoted value whose second word contains ':' or '~' gets no quoting hint, though spaces are the defect.
  - Fix: src/ui-tree/selectors.ts#unquotedSpaceHint, both tests: /^[A-Za-z]+[:~](?!\/\/)/ (the lookahead also covers a URL, which the proposed fix misses). Red first: selectors.test.ts with both texts. Both hints right, `bogus:x` still gets none, selector tests green.
- **R50**, S, confirmed. The interface field `fallback` is read by no production code, only by tests/ui-tree/presentation.test.ts.
  - Fix: Drop the field, inline judgesPresentations in presentationOf, delete the probe tests in both files. Keep one case for paddedTouchTargets by asserting over(row).surface(dim) === 'inferred' (my trial dropped it).
- **R51**, S, confirmed. `textsOf` repeats the body of `valuesOf` with the field fixed to 'text'.
  - Fix: selectors.ts: valuesOf first, then textsOf = (node) => valuesOf(node, 'text').
- **R54**, S, confirmed. When a turn is suggested but not witnessed (two boxes), placeOf calls the centre on screen by one box while chosenBox judges the covers in the other box, whose status band cuts the node away, so a covered target stands reachable.
  - Fix: chosenBox: first the box whose clearOfSystemBands part holds the centre, then the box that contains it, then screen.box (tried: covered in all shapes).
- **R55**, S, confirmed. On a spent shared budget a pattern that never ran is reported as having run past 100 ms, with advice to rewrite it.
  - Fix: src/util/user-regex.ts: when the budget is spent before the call, word it "was not run on ...: earlier patterns had spent the 100 ms", without the rewrite advice; keep the RegexTimeoutError class, since callers match on it. A pattern stopped on a partly spent budget should say the budget was shared. Red first: a user-regex test with remainingMs 0. tests/util green but for one test that needs git.
- **R56**, S, confirmed. It returns the later RawImage or undefined, but stableScreenshot reads only whether it is defined.
  - Fix: capture.ts: Promise<boolean>; its comment becomes 'False also when ...'.
- **R57**, S, confirmed. A local `across` (is this edge vertical) shadows the imported geometry `across` (the size of a rect across an edge), used in the same file with the other meaning.
  - Fix: Rename the local to isVertical (3 uses).
- **R60**, S, confirmed. `nearCount` repeats the pixel walk and colour packing that `eachPixel` in the same file owns.
  - Fix: nearCount over eachPixel and rgbOf, memo kept.
- **R62**, S, confirmed. The re-export of DeviceScreen has no importer.
  - Fix: Delete the re-export line in scale.ts.
- **R77**, S, confirmed. Two margin texts with the same identifier, label and size share one memo key, so the kept answer of one is lost to the other: a fully: true scroll_until takes a new screenshot on every read, and the movesWith end (carriedCover) can miss a cover it was told is `under`.
  - Fix: src/interact/margin-memo.ts: one test, holds(kept, peer, now) = same text AND (unmoved or carried), used by recall, carriedCover and remember; put new answers first so the latest wins. Amend ADR 0026 rule 6. Red first: a margin-memo test with twins. Asks 2,0,0,0,0, the carry is told, margin tests green; newest-first is not in the prototype.
- **R80**, S, confirmed. The across, zone and clickable cases: three stop cases copy the same block: `held` (flushCut|unlisted|carriedUnder), `where`, `last` and the conditional quotedRead(short).
  - Fix: scroll-text.ts: one stoppedShort({judged, viewport, short}) returning {shown, where, last, unread}; +17/-21 lines. Existing scroll text tests pin the sentences.
- **R83**, S, plausible. Whether the target's centre is off the screen is tested against the tree's root rect; on a WDA tree whose root carries no rect (zero-filled to 0x0) every centre counts as off screen, so `hiding` is always empty and a childless cover React Native lists beside the target is judged a wrapper that draws nothing.
  - Fix: containsPoint(screenOf(order[0].node), centre) (tried: all three covered again).
- **R84**, S, confirmed. insetWindowRect repeats windowRect's widest-then-tallest reduce verbatim and overhangs' early-exit walk with a different origin.
  - Fix: geometry.ts: widestRect(rects), and overhangs measured from window.x, used by both; +8/-20 lines. Add a test for a child window at x 0.5.

## 6. Tests: those that prove nothing, and copied helpers (A266)

One commit for the assertions (R85-R87, R90-R92, R94, R95, R98, R99, R102), one for the pure moves, whose test count must not change.

- **R85**, S, confirmed. Upper bounds on real wall-clock time (<900 ms, <1200 ms) around a drain that itself spends real pauses can fail on a loaded machine.
  - Fix: tests/adapters/wda.test.ts: delete the two upper bounds and their t0 (lines 1490, 1502). wda-runner.test.ts line 751: delete toBeLessThan(1_400), keep the lower bound. Leave line 654 (<1200), which its title states and whose timed-out looks wda-clock does not cover. Nothing goes red first; proof is wda-clock.test.ts#WHOLE_DRAIN going red when a drain constant changes.
- **R86**, S, confirmed. Three tests guard no averi behaviour: two compare a fixture with a literal, the third feeds it to chooserInFocus, which is never given that output.
  - Fix: Delete the describe in tests/adapters/android-chooser.test.ts and the two fixtures cmd-package-resolve-activity-api33-b10-*.txt (no other user).
- **R87**, S, confirmed. Asserts only the contents of a recorded JSON fixture; no averi code runs.
  - Fix: tests/adapters/ios-foreground.test.ts: delete the test, its comment and the then unused readFileSync import; delete the fixture (355 lines).
- **R88**, M, confirmed. Test helpers are copied between files.
  - Fix: Move STATUS_33, STATUS_36, NAV_33, display and dumpsys to tests/helpers/android-dumps.ts (rename the constant STATUS_33_SHOWN); flagless and the WDA capture loader to one tests/helpers file; field (FieldTruth) to a differential test helper. Leave refused and by, which are short test expressions. Pure move: same test count before and after.
- **R90**, S, confirmed. The leak assertion runs on a second run of a fake the first run already moved to pin_setup, where nothing secret is typed, so it cannot catch a leak.
  - Fix: Capture one error and assert on it, with a failure whose text holds the secret; or delete the test as covered by its neighbours.
- **R91**, S, confirmed. The fake throws an error typingExecError has already redacted, so not.toContain("2secret") checks that helper, not the engine.
  - Fix: Delete the test and its typingExecError import from tests/flow/engine.test.ts. The masking is pinned in failure-text, exec, ios, android and typed-text-leak tests; the engine redaction in the "redacted whole" tests.
- **R92**, S, confirmed. A YAML block that does not parse is skipped by catch { return undefined }, so a broken doc example passes while another in the file is valid.
  - Fix: tests/flow/config.test.ts: replace the try/catch by filtering on /^\s*flows:/m in the block text, then parsing without a catch. No exception list and no SKILL.md change. With it the appended broken example goes red.
- **R93**, M, confirmed. Test helpers are copied between files instead of living in tests/helpers.
  - Fix: Move failingTree (with NULL_ROOT) and formFake to tests/helpers/fake.ts or a sibling, failure (flow ladders) and displaysLine to tests/helpers. Leave file (closes over each test's temp dir) and ROOT (one line; 14 tests hold a like one). Pure move.
- **R94**, S, plausible. The tests of the extra read after the budget run on the real clock with a 20 ms budget, so a stall of the process of about 20 ms makes them fail although the code is right.
  - Fix: As proposed: useVirtualTime() in these tests, the slow read advancing the fake clock. The file already mocks sleep with the recorder that advances it. Do the same for the sibling test with its own 12 ms and 30 ms waits.
- **R95**, S, confirmed. The title promises that the stroke touches down on its own screen's form, but the only assertion is that the sent stroke has points, which every sent stroke has.
  - Fix: tests/interact/stroke-plan.test.ts: expect(sends(plan)).toMatchObject({ box: { x: 0, y: 62, width: 402, height: 812 }, points: { from: { x: 201, y: 712 }, to: { x: 201, y: 224 } } }), the values the code gives today.
- **R96**, M, confirmed. Several local test helpers are identical copies: replay twice in this file (344, 542), recorded twice in fill.test.ts (927, 998), factsOf in no-room.test.ts (22) and stroke-plan.test.ts (48), and shifted twice in scroll-rounds.test.ts (2628, 2648) and once in motion-ledger.test.ts (268).
  - Fix: Hoist replay in scroll-carousel-android.test.ts and recorded in fill.test.ts to file scope; export factsOf and shifted (with its ROWS) from tests/helpers/rounds.ts. Pure move.
- **R97**, M, confirmed. LabSeam repeats lab-fakes.ts#FakeSeam (start, killGroup, install, git, hang, exit codes) nearly line for line instead of extending it; the file also redefines tick and until, which lab-fakes.ts exports.
  - Fix: LabSeam extends FakeSeam with fails, asked and answer(); import until, drop the local tick and until.
- **R98**, S, confirmed. Both exemption tables are empty, so their filters in misfiled and named never apply, and the test 'each live case awaiting its live record...' iterates an empty object and cannot fail.
  - Fix: tests/truth/lab-notes.test.ts: delete both tables, both filters and both tests; drop "or a live entry awaiting its live record" from the title above. Keep the empty OPEN-RED check, whose comment says how it is armed.
- **R99**, S, confirmed. expect(g2).not.toMatch(/not yet read/) guards a phrase that no code in src/ or scripts/ writes any more.
  - Fix: tests/truth/live-forms.test.ts line 867: delete the line.
- **R100**, M, confirmed. Four state builders (android, said, table, target) are identical copies of the ones in live-visibility.test.ts, although live-visibility-fixtures.ts exists to share such states.
  - Fix: Export android (with its list), said (as notFoundAfter), table (as longList) and target (as targetOf) from live-visibility-fixtures.ts; leave the two different target builders. Pure move.
- **R101**, S, confirmed. The bounded poll 'until' is copied verbatim in abort-proc, bounded-proc and runner-proc tests, which already share proc-cleanup.ts.
  - Fix: Export sleep and until (default 6000 ms) from tests/truth/batch/proc-cleanup.ts and import them in the three tests. A longer default only delays a failure.
- **R102**, S, confirmed. The test does not check what its title says: neither throw is compared with decodePng's error, or with the other throw.
  - Fix: tests/verify/shot.test.ts: catch both throws; expect the second toBe the first, and its message to equal the one decodePng throws on the same bytes. The mutant then goes red.
- **R103**, M, confirmed. The same test helpers are copied between files instead of living in tests/helpers.
  - Fix: thrownBy and onHost to tests/helpers; timed to file scope in ocr-fold.test.ts; import byId from tests/helpers/covers.ts in those 10 places. Leave the byId variants with another body (closing over one tree, throwing, using find). Pure move.

## 7. Exports nothing else uses (A267)

Last and alone: 32 one-word edits over files every package touches.

- **R9**, M, confirmed. Architecture 5: 32 exported values across src are used by no other file in src, tests or scripts (four constants here; others in keyboard-dismissal.ts, bare-tree.ts, idb-helper.ts, android-reader.ts).
  - Fix: Drop the keyword on these 32 values, checking each again: src/adapters/android-reader.ts: MAX_FAILURES_IN_A_ROW, MAX_HANGS; src/adapters/idb-helper.ts: READY_TIMEOUT_MS, DRAIN_MS; src/adapters/idb.ts: INPUT_LOST, inputLost; src/adapters/ios-node.ts: IOS_TREE_SOURCE_KINDS; src/adapters/ios-url-schemes.ts: SIMCTL_OPENER; src/adapters/ios.ts: IDB_SCREENSHOT_TIMEOUT_MS, iosScreenshotViaSimctl; src/adapters/wda.ts: KEYS_SESSION; src/flow/credentials.ts: selectedEnvironment; src/flow/engine.ts: UnreadTreeRefusal; src/interact/fill-text.ts: retypedText; src/interact/keyboard-dismissal.ts: BLANK_MARGIN, SCREEN_EDGE, DRAG_SPEED, dismissalDragMs, PAN_SLOP; src/interact/resolve.ts: PRESS_ANSWER_MS; src/interact/scroll-text.ts: withinRect; src/interact/stroke-plan.ts: FEELER; src/mcp/tools.ts: toolsReferenceUrl; src/ui-tree/bare-tree.ts: DECORATION_ROLES, CLOCK_BAND_FRACTION, CLOCK_SLACK_FRACTION; src/ui-tree/draw-order.ts: LABEL_OVERHANG_FRACTION, TAB_BAR_REACH_FRACTION, TAB_BAR_WIDTH_FRACTION, TAB_BAR_BOTTOM_FRACTION; src/ui-tree/eyes.ts: orderSeenBy; src/ui-tree/soft-keyboard.ts: CANNOT_HIDE. No red test; tsc is the guard.

## Left as they are

- **R6** (the swipe handler picks the edge-gesture rule itself): true, but one caller and no wrong output; moving it
  touches tests and six ADR pointers. Move it when a second raw-stroke caller appears.
- **R8** (four timing facts on the adapter): plausible only; a merged policy would change the timing of every tap, fill and
  scroll, and need device proof, for no fault.
- **R69** (`drained` behaves as `none`): decided, ADR 0046 keeps them apart.
- **R70** (PIN digits in keypad warning lines): real and already parked in the backlog, "Real but not filed (reopen on
  evidence)". It shows only when a cover lies over each key's centre.
- **R20** (scripts/truth/a216-probe.ts can call a run whole that was not): a finished one-off probe. Owner: keep or delete.
- **R22** (batch helpers only tests use): ADR 0038 keeps them as a kit for batches. Owner: does any batch outside the
  repo use `withReads`, `keepTree`, `probeRestore` or `chooserStretch`? If not, delete them.
