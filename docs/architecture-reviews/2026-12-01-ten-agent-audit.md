# Full Codebase & Documentation Audit — `averi` v1.0.0 (2026-12-01)

- **Base commit**: `2979d256` (`main`, tag `v1.0.0`)
- **Scope**: Read-only 10-subagent audit covering all `~50 285` LOC under `src/`, user & contributor docs (`README.md`, `SETUP.md`, `ARCHITECTURE.md`, `CLAUDE.md`, `AGENTS.md`, `docs/verification.md`, `docs/release.md`, `docs/mutation-ledger.md`, `docs/adr/0001`–`0047`), shipped `skill/` (`skill/SKILL.md`, `skill/references/*`), `package.json`, `tsconfig.json`, and `scripts/`.
- **Baseline checks at `2979d256`**:
  - `npm run lint`: PASS (`tsc --noEmit && tsc -p tsconfig.test.json`).
  - `npm test`: `324/326` test files passed (`10 950 / 10 983` tests). The 2 failing files (`tests/truth/truth.test.ts` and `tests/adapters/typed-text-leak.test.ts`, 33 assertions total) fail in environments where `TMPDIR` resides inside `$HOME` — see **B-15** below.
- **How to use this file in a new session**:
  - Read `CLAUDE.md` first (especially the Comments and Releasing rules).
  - Never release/tag/push unless explicitly requested by the owner.
  - Every finding below has a stable ID (`B-*` bug/packaging, `P-*` performance, `D-*` doc-code mismatch) with exact `file:line`, `symbol`, verified root cause, concrete impact, and suggested fix.
  - Work through the **Recommended Execution Waves** at the bottom, adding targeted unit/regression tests and running `npm run lint && npm test` after each wave.

---

## Executive Verdict

`averi` v1.0.0 is architecturally strong, cleanly layered (enforced by `tests/architecture/layering.test.ts`), and deeply tested (`10 983` tests, 47 ADRs, mutation testing, live truth-lab fixtures). It does **not** need a rewrite.

However, the audit uncovered concrete issues that are worth fixing in a `1.0.1` / `1.1.0` cycle:
- **P0**: 1 process-crash vector (`EPIPE` in `exec()`), 4 WDA/MCP shutdown & orphan leaks, broken `package.json` dependency ranges (`@modelcontextprotocol/sdk` / `zod`), and secret-redaction + prototype-chain bugs in `credentials.ts` / `engine.ts`.
- **P1**: 10 high-impact functional bugs across Android `AutoCompleteTextView`, iOS `idb` `screenOf` (`PopoverDismissRegion`), horizontal scrolling under soft keyboard, `scroll-rounds` false `exhausted`, landscape `absent` asserts, uncaught PNG decode errors in `screenshotVerdict`, dead `THE_DRAG` keyboard fallback on keyboard-avoiding scroll views, platform-overridden optional taps, `inStopFrame` / `peersOf` standing bugs, and `selectors.ts` regex short-circuiting.
- **P2**: Significant latency & CPU wins in Android `clearText`/`typeText`, `FlowEngine` `ReadHandOff` gaps (`optional tap` & `branch`), `fill-type.ts#pollValue`, `sampleDominant` & `eyes.ts` pixel loops, `ui-tree` unmemoized recursive walks + double `exposure()`, WDA per-read `GET /status`, `scroll-rounds` repeated `factsOf`, and 75% dead weight in published `dist/`.
- **P3–P5**: Medium/low bugs, extensive drift in shipped `skill/references/*` and core docs (`SETUP.md`, `ARCHITECTURE.md`, `README.md`, `docs/verification.md`, ADRs), and doc-lint / mutation-group hygiene gaps.

---

## P0 — Critical / High-Risk Crash, Process-Leak, Security & Packaging Bugs

### B-01 — Unhandled `EPIPE` on `child.stdin` in `exec()` can crash the MCP server
- **Location**: `src/adapters/exec.ts:127` (`exec`)
- **Evidence**: `if (opts.stdin !== undefined) child.stdin?.end(opts.stdin);` writes to `child.stdin` without attaching an `'error'` listener (contrast `src/adapters/idb-helper.ts:355`, which attaches `child.stdin?.on('error', () => undefined)`). When a child exits before draining stdin (e.g., Vision OCR binary in `src/verify/ocr.ts:356-359`), Node emits an unhandled `'error'` (`write EPIPE`) on the socket and terminates the process.
- **Impact**: Any `exec(..., { stdin })` failure can take down the entire MCP server.
- **Suggested fix**: Attach `child.stdin?.on('error', () => undefined)` immediately before `child.stdin?.end(opts.stdin)` and add a unit test with a fast-exiting child + large stdin payload.

### B-02 — Clean `stdin` EOF shutdown skips `registry.shutdown()`, leaking `WebDriverAgentRunner`
- **Location**: `src/mcp/server.ts:21-23`, `src/mcp/lifecycle.ts:48-56` (`installShutdownHandlers`), `src/adapters/wda.ts:504-536, 791-795, 875-898` (`WdaServer.shutdown`, `killChild`)
- **Evidence**: `server.ts` only registers `SIGTERM`/`SIGINT`/`SIGHUP` via `installShutdownHandlers`. It never hooks `transport.onclose`, `server.server.onclose`, or `process.stdin` EOF. When an MCP client closes stdio while idle, Node exits via event-loop drain (~15 ms) without `SIGTERM`, running only synchronous `'exit'` hooks (`WdaServer.killChild()`). `killChild()` only signals `xcodebuild`'s process group and cannot reach `WebDriverAgentRunner` (a `launchd_sim` child in its own process group) or wait for the port to become `ECONNREFUSED` / run `lsof` + `SIGKILL`.
- **Impact**: Idle disconnects or fast `/mcp` reconnects leave a runner bound on port 8100+, causing the next session to fail with `"A WebDriverAgent answers /status on port 8100, but this session did not start it"`.
- **Suggested fix**: Hook transport/server close (`transport.onclose` / `stdin` `'end'`) into the same idempotent `shutdown()` routine in `lifecycle.ts` so `registry.shutdown()` always runs before exit.

### B-03 — `AdapterRegistry.evict()` fires `disposeQuietly()` unawaited and untracked
- **Location**: `src/mcp/registry.ts:173-174, 203, 250-257, 267-273` (`select`, `get`, `evict`, `shutdown`)
- **Evidence**: `evict()` deletes entries from `this.adapters` and calls `void disposeQuietly(entry.adapter)` without awaiting or tracking the promise. `shutdown()` only awaits `[...this.adapters.values()]`.
- **Impact**:
  1. Switching simulators `A → B → A` (or re-selecting after fallback) within `WdaServer.shutdown()`'s ~600–1050 ms teardown window allocates the same port (`wdaPortFor(A)`) while the evicted `WdaServer` is still stopping, causing a spurious foreign-WDA refusal.
  2. Calling `registry.shutdown()` shortly after `evict()` resolves without awaiting the in-flight eviction, letting `process.exit(0)` abort `WdaServer.shutdown()`.
- **Suggested fix**: Track pending eviction promises in a `Set<Promise<void>>` (awaited by `shutdown()`, and awaited per-`(platform, deviceId)` before constructing a replacement adapter for that device).

### B-04 — `WdaServer` child-orphan, skipped port-drain on failed startup, and uncaught `res.json()`
- **Locations**:
  - `src/adapters/wda.ts:632-676, 783-807` (`doEnsureRunning`, `startChild`)
  - `src/adapters/wda.ts:524-536, 865-872` (`shutdown`, `awaitReady`) + `src/adapters/auto-tree-source.ts:166`
  - `src/adapters/wda.ts:428-455, 457-502, 550-559` (`askOnce`, `body`, `sourceAttempt`, `portState`)
- **Evidence**:
  1. In `doEnsureRunning()`, if a single 1 s `probeStatus()` returns `false` while `this.child` is still alive, `startChild()` overwrites `this.child = child` without calling `this.killChild()`, permanently orphaning the previous `xcodebuild` process group.
  2. In `awaitReady()`, the `catch` block calls `this.killChild()`, setting `this.child = undefined` synchronously. When `AutoTreeSource.choose()` catches the error and calls `this.wda.dispose()` → `WdaServer.shutdown()`, `hadChild` (`this.child !== undefined`) is `false`, so `shutdown()` returns immediately without draining the port or running `killListener()`. Same if `shutdown()` follows `stop()`.
  3. Both `askOnce()` (line 439) and `sourceAttempt()` (line 501) call `return this.body(..., res)` (`res.json()`) *outside* their `try/catch`. A timeout, reset, or truncated body during streaming throws a bare `TimeoutError`/`TypeError`/`SyntaxError`, bypassing `sourceAttempt()`'s dead-server probe + one-shot restart and omitting port/UDID/logPath. Also `body()` on non-2xx and `portState()` on 2xx do not cancel/drain response bodies.
- **Impact**: Orphaned `xcodebuild` / `WebDriverAgentRunner` processes blocking port 8100+, plus unhandled streaming timeouts bypassing WDA recovery.
- **Suggested fix**:
  1. Call `this.killChild()` before spawning a new child in `startChild()` (and see **P-06** to avoid unnecessary pre-flight `/status` probes when `this.child` is up).
  2. Track `private spawnedOnPort = false` (set in `startChild()`, cleared only when `portState() === 'refused'` or `killListener()` completes) instead of checking `this.child !== undefined` in `shutdown()`.
  3. Move `await this.body(...)` inside the `try/catch` of `askOnce()` and `sourceAttempt()`, and call `res.body?.cancel().catch(() => {})` on unread responses in `portState()` / non-2xx `body()`.

### B-05 — `package.json` dependency ranges allow incompatible `@modelcontextprotocol/sdk` and `zod`
- **Location**: `package.json:50, 55`, `src/mcp/tools.ts:226, 228`
- **Evidence**:
  - `"@modelcontextprotocol/sdk": "^1.0.0"` permits `1.0.0`–`1.12.x`, but `tools.ts` uses `new McpServer(..., { instructions })` and `server.registerTool(...)` (added later; lockfile has `1.29.0`).
  - `"zod": "^3.23.0"` conflicts with `@modelcontextprotocol/sdk@1.29.0`'s non-optional `peerDependencies: { "zod": "^3.25 || ^4.0" }`.
- **Impact**: Clean installs resolving older minor versions crash at startup (`server.registerTool is not a function`) or fail with npm `ERESOLVE`.
- **Suggested fix**: Tighten ranges to `"@modelcontextprotocol/sdk": "^1.29.0"` (or the minimum version providing `registerTool` + `instructions`) and `"zod": "^3.25.0"`.

### B-06 — Secret redaction leaks overlapping suffixes, digit-stripped PINs, and interpolated `${VAR}` values
- **Location**: `src/flow/engine.ts:1280-1284, 1766-1782` (`runTypePin`, `resolveValue`, `redact`), `src/flow/credentials.ts:185-190, 215`
- **Evidence**:
  1. `redact()` iterates `this.secrets` in insertion order. If `"1234"` is resolved before `"123456"`, `"123456"` becomes `"***56"`, leaking `"56"`.
  2. `runTypePin` strips non-digits into `pin = raw.replace(/\D/g, '')` without registering `pin` in `this.secrets`.
  3. Interpolated templates (`"Bearer ${TOKEN}"`) register only the full string, not the individual expanded `${VAR}` values.
- **Impact**: Plaintext secret fragments can leak into flow traces and error messages.
- **Suggested fix**: Sort secrets by descending length before replacing in `redact()`, register `pin` in `this.secrets` when `resolved.secret` is true, and have `credentials.resolve()` return `secrets: string[]` (including each non-empty expanded `${VAR}` value).

### B-07 — Prototype-chain lookups in `credentials.ts` and `load.ts`
- **Location**: `src/flow/credentials.ts:187, 198` (`expand`, `resolve`), `src/flow/load.ts:195, 206` (`envBeside`, `parseEnvFile`)
- **Evidence**: Unlike `config.ts:591-593` (which uses `Object.hasOwn`), `credentials.ts` reads `templates[key]` and `env[variable]` directly on normal objects, and `load.ts` checks `processEnv[name] === undefined` / writes `out[name] = ...` on a plain `{}`.
- **Impact**: `${toString}` silently types `"function toString() { [native code] }"` into the app; `$toString` throws a non-terminal `TypeError` (`template.replace is not a function`), bypassing `isTerminal` and causing `ensureStateLadder` to escalate into destructive `clearState: true` rungs; `__proto__=x` in `.env.averi` hits the prototype setter.
- **Suggested fix**: Use `Object.hasOwn(templates, key)` / `Object.hasOwn(env, variable)` in `credentials.ts`, and `Object.create(null)` + `Object.hasOwn` in `load.ts`.

---

## P1 — High-Impact Functional Bugs

### B-08 — Android `AutoCompleteTextView` drops `value`, `placeholder`, and `secure` while typed as `textfield`
- **Location**: `src/adapters/android-tree-dialect.ts:17, 293, 300, 304, 328, 332` (`ROLE_MAP`, `normalizeNode`)
- **Evidence**: `ROLE_MAP` maps `AutoCompleteTextView: 'textfield'`, but `const isTextInput = className.endsWith('EditText') || composeTextInput;` is `false` for `AutoCompleteTextView` (and `MaterialAutoCompleteTextView` / `MultiAutoCompleteTextView`). Thus `node.role === 'textfield'`, yet `value` is hardcoded `null`, `placeholder` is skipped, and `secure` is skipped.
- **Impact**: `fill` reads 0 existing characters (skips clear) and always fails read-back (`""`); `value:` selectors never match; `hint`/`password` attributes are dropped.
- **Suggested fix**: Include `className.endsWith('AutoCompleteTextView')` (or `ROLE_MAP[className] === 'textfield'`) in `isTextInput` and add a unit test in `tests/adapters/android-tree-dialect.test.ts`.

### B-09 — `screenOf(tree)` selects off-screen `PopoverDismissRegion` on rectless roots (`idb` sheets)
- **Location**: `src/ui-tree/geometry.ts:765-768` (`screenOf`), consumed by `draw-order.ts:1626-1639`, `soft-keyboard.ts:102-121`, `presentation.ts:183`, `scroll-clips.ts:430`
- **Evidence**: When `rectArea(tree.rect) === 0` (always true on `idb`'s synthetic `0x0` root and multi-window Android roots), `screenOf(tree)` picks the largest rect across `everyNode(tree)` with no `onLayout` filter. On real captured fixture `tests/fixtures/truth/ios-iphone17-ios27/sheet-medium.idb.json`, `PopoverDismissRegion` is `{-402, -874, 1206, 2622}` (9× larger than `Application` `{0, 0, 402, 874}`).
- **Impact**: Corrupts `minPiece` (72 pt instead of 24 pt), `barLine` (`-349.6`), `flatListKeyboardBand` (blinds keyboard detection on sheets), `bottomPinned`, `tabBarsOf`, `fillsScreen`, and `presentation.press()`.
- **Suggested fix**: Filter candidates in `screenOf` by `onLayout(n.rect)` (falling back to all nodes only if none satisfy `onLayout`), matching `inferScreenSize`. Check golden differential suite after changing.

### B-10 — Horizontal scroll views under the soft keyboard pass `roomIn` and swipe across keyboard keys
- **Location**: `src/interact/stroke-plan.ts:446-454, 863-866` (`roomOfNamed`, `roomIn`), `src/interact/swipe.ts:115-122` (`swipeVectorAbove`)
- **Evidence**: `roomIn` only applies `coverTop` when `axisOf(toward) === 'vertical'`; `roomOfNamed` similarly returns `{ ...said, room: met.width }` without checking `keyboard` on horizontal strokes. When a horizontal carousel lies wholly below `keyboardTop` (`y = 700..850`, `keyboardTop = 500`), `swipeVectorAbove` computes negative `uncovered.height = -200` and aims `downY = 660` (160 units into the keyboard, 40 units above the carousel).
- **Impact**: Horizontal scrolling under an open keyboard swipes directly on keyboard keys instead of skipping the covered candidate or refusing `within` with `noRoom`.
- **Suggested fix**: For horizontal strokes with `coverTop !== undefined`, require the portion of `met` above `coverTop` to have usable vertical height (e.g., `>= TOUCH_SLOP` or `>= minHeight`, matching `rowOf` at `stroke-plan.ts:439-441`) before returning `met`, and clamp/reject in `roomOfNamed` too.

### B-11 — Missing `strokeRead` guard in `scroll-rounds.ts#observe()` causes false `exhausted` stop on confirming reads
- **Location**: `src/interact/scroll-rounds.ts:798-803` (`observe`), `src/interact/motion-ledger.ts:260`
- **Evidence**: Line 799 computes `exhausted = offFrame && (streaks.all >= UNMOVED_STROKES_EXHAUST || ends !== undefined) ? 'matches' : ...` without checking `strokeRead` (unlike line 801 and line 808). Confirming reads (`strokeRead === false`) preserve `streaks` from the prior stroke.
- **Impact**: After `turnAtEnd` (which flips `course.lastStroke` without resetting `streaks.all`) or on any `confirm(s)` read where the element moves off-frame, line 799 immediately aborts with `bound: exhausted` even though zero strokes were sent in the new direction.
- **Suggested fix**: Guard line 799 with `strokeRead &&` (matching line 801 and the comment at line 525), and verify whether `turnAtEnd` should also reset streaks.

### B-12 — `absent` assert uses raw portrait `viewport()`, breaking landscape verification
- **Location**: `src/verify/assert.ts:624-632` (`Verifier.planAbsent`), `src/ui-tree/verdict.ts:64-71` (`absenceVerdict`), `src/ui-tree/geometry.ts:450-473`
- **Evidence**: `planAbsent` passes unoriented `await this.adapter.viewport()` (which `idb describe` and `wm size` report as portrait) directly to `absenceVerdict`, never orienting it against `tree` via `usableScreen` / `windowTurnsScreen`.
- **Impact**: In landscape, visible elements on the right half falsely pass `absent: true`, while off-screen iOS elements below the landscape bottom falsely fail as `"still visible"`.
- **Suggested fix**: Orient `viewport` against `tree` (e.g., via `usableScreen` / `orientSize`) inside `planAbsent`'s predicate.

### B-13 — Uncaught PNG decode errors in `screenshotVerdict` abort `assertAll` and the whole `verify` leg
- **Location**: `src/verify/assert.ts:727-728` (`Verifier.screenshotVerdict`)
- **Evidence**: `decodePng(baseline)` and `frame.shot.decode()` are outside `try/catch`; `Verifier.decided()` only catches `PersistentReadError`.
- **Impact**: A corrupted baseline PNG on disk or damaged device PNG rejects `screenshotVerdict`, aborts remaining asserts, and in `src/run/verify.ts:419,452` discards the entire leg's trace, prior asserts, final screenshot, parity tables, and `appAlive`.
- **Suggested fix**: Wrap lines 727–728 in `try/catch` and return `{ pass: false, detail: withNote(...) }` fail-closed (distinguishing corrupt baseline file vs corrupt device screenshot).

### B-14 — ADR 0022 `THE_DRAG` keyboard fallback is dead on iOS keyboard-avoiding scroll views
- **Location**: `src/interact/keyboard-dismissal.ts:351-352` (`blankPoint`), cf. `src/interact/tap-judgement.ts:58-60, 259`
- **Evidence**: On a keyboard-avoiding `ScrollView` (which shrinks to end at `keyboardTop`), a target under the keyboard is outside its shrunk scroll view (`standing.kind === 'offScreen'`, `outsideItsScrollView(standing) === true`). `judgeTap` explicitly exempts this so keyboard dismissal runs first, but `blankPoint` rejects any `standing.kind !== 'reachable'`.
- **Impact**: When configured `keyboardDismiss` fails to hide the keyboard on keyboard-avoiding iOS forms, ADR 0022's `THE_DRAG` fallback always skips with `"outside its scroll view"` and throws `AfterDismissalTap`.
- **Suggested fix**: Allow `outsideItsScrollView(standing)` (when its scroller is the same `scroller` found on `path[at]`) in `blankPoint`, since dragging that scroll view up is what dismisses the keyboard / brings the target into view.

### B-15 — Platform-overridden `tap` inside `optional:` bypasses `resolvePresent` and `optionalTimeoutMs`
- **Location**: `src/flow/engine.ts:1520-1536, 1587` (`FlowEngine.runOptionalSteps`), cf. `SETUP.md:220-221`
- **Evidence**: `const tap = 'tap' in s ? splitTapSpec(s.tap) : undefined;` misses `{ android: { tap: ... } }` / `{ ios: { tap: ... } }`, falling through to `runStep(s)` → `runPlatformOverride` → `tapSpec(..., tapTimeoutMs)`.
- **Impact**: Every absent platform-specific optional tap (the idiom recommended in `SETUP.md:220-221`) burns **5 s** instead of **1.5 s**, breaks short `timeout: 1s` presence overrides on Android (two-read `resolveSettled` cannot settle in 1 s), and loses the selector name in the skipped trace line.
- **Suggested fix**: Unwrap platform override for `this.adapter.platform` inside `runOptionalSteps` before testing `'tap' in effectiveStep` (and skip cleanly if the step targets only the other platform).

### B-16 — `inStopFrame` omits `line.y` clamping; `peersOf` drops screenshot-proven `seenOver` cover
- **Locations**:
  - `src/ui-tree/standing.ts:1242-1248` (`inStopFrame`) vs `standing.ts:1134-1135` (`aboveLine`)
  - `src/ui-tree/reading-order.ts:235-252` (`peersOf`)
- **Evidence**:
  1. `inStopFrame` computes `height: line.y - box.y` without clamping `line.y` to `box.y + box.height`. When `failsOpen` sets `box = node.rect` or `line.y > box.y + box.height`, `above` expands past the bottom of `box`, causing `fullyStanding` to falsely pass elements straddling the bottom edge. (Also `bandRect` at `standing.ts:1072` produces negative height if `line.y > screen.y + screen.height`.)
  2. In `peersOf`, if `P1` (holding target's centre) is screenshot-proven `under` and `P2` (overlapping edge) is screenshot-proven `over`, pass 2 removes `P1`, `listedBefore.some(holdsCentre)` turns `false`, and `before` becomes `[]`, silently dropping the proven `seenOver` cover `P2`.
- **Impact**: False `reachable` ("fully visible") stops and false-pass colour/OCR asserts sampling covering pixels.
- **Suggested fix**:
  1. Clamp `above` height in `inStopFrame`: `Math.min(box.height, line.y - box.y)` (and `Math.max(0, ...)` in `bandRect`).
  2. In `peersOf`, retain any `listedBefore` peer with `overIt(p)` (or gate `before` on `listedBeforeAll.some(holdsCentre)` rather than `listedBefore.some(holdsCentre)`).

### B-17 — `selectors.ts#matches` recompiles `new RegExp` per node and silently skips invalid regexes on short-circuit
- **Location**: `src/ui-tree/selectors.ts:97-118` (`matches`, `findMatching`, `findAll`, `parseSelector`)
- **Evidence**: `parseSelector` keeps `op: 're'` values as strings; `matches` runs `new RegExp(cond.value)` inside `conditions.every(...)` on every node.
- **Impact**: Compound selectors like `role:nonexistent label~"[invalid"` short-circuit on condition 1, never throwing `SyntaxError`, and poll until timeout; valid regex selectors recompile `O(N * R)` times per tree scan.
- **Suggested fix**: Compile `re: RegExp` once inside `parseSelector` (and in `conditionsOf` for `ElementSpec` objects) so invalid regexes fail immediately at parse time with zero per-node regex compilation.

---

## P2 — Performance Bottlenecks (Highest Impact First)

### P-01 — Android `clearText()` and `typeText()` spawn `O(n)` sequential host `adb` subprocesses
- **Location**: `src/adapters/android.ts:902-915` (`typeText`), `src/adapters/android.ts:1116-1125` (`clearText`)
- **Evidence**: `clearText(count)` spawns `2 * count + 1` sequential `adb shell input keyevent` processes; `typeText(text)` spawns `n + 2` processes + `n * 100 ms + 150 ms` of sleeps. Clearing 25 chars spawns 51 processes (~2–5 s); typing 25 chars takes ~4–5.5 s.
- **Suggested fix**: Batch keyevents/typing into a single `adb shell` script invocation (keeping any device-measured inter-character pacing on-device via `sleep` or `input keyevent` repeat args, and preserving ADR 0043 secret redaction / `shownCommand` semantics). Requires Android device verification (Gate B).

### P-02 — `FlowEngine` misses `ReadHandOff` in `runOptionalSteps` (tap) and `runBranch`
- **Location**: `src/flow/engine.ts:1531-1533` (`runOptionalSteps`), `src/flow/engine.ts:1462-1476` (`runBranch`)
- **Evidence**:
  - Present optional `tap:` runs `resolvePresent` outside `handOff.producing(...)`, clearing `this.kept`, so `this.tapSpec` runs 2 more fresh dumps (**3 dumps ≈ 7 s on Android** instead of 2).
  - `runBranch` neither produces nor takes `handOff`, adding **1–2 redundant dumps (~2.3–4.6 s on Android)** in the recommended `wait: { state: gate }` → `branch:` → `tap:` pattern.
- **Suggested fix**: Wrap `resolvePresent` in `this.handOff.producing(...)` (safe first sample for `resolveSettled`'s confirming read per ADR 0030) and wrap `runBranch`'s `pollUntil` in `this.handOff.producing(...)` (optionally also evaluate whether `branch:` can take a positive handed read).

### P-03 — `fill-type.ts#pollValue` sleeps after its final read and never subtracts tree-read duration
- **Location**: `src/interact/fill-type.ts:195-205, 299-320` (`typeAndConfirm`, `pollValue`)
- **Evidence**:
  1. On iteration `i === READ_BACK_POLLS - 1` (`i === 4`), line 317 executes a dead `await sleep(pollMs)` (400–500 ms wasted; 1.2–1.5 s across retries; note pinned in `tests/interact/fill.test.ts:159, 1709`).
  2. Unlike `pollTree` (ADR 0029 `pauseAfterRead`), `pollValue` does not subtract `read()`'s duration from `pollMs`, adding 2.0–2.5 s of idle sleep per 5-read poll on Android / slow WDA.
  3. On iOS `clear: true` capped/transforming fields, an unchanged tail retype falls through to `else if (clear && !again.some(whole))`, paying 15 tree reads + 15 sleeps.
- **Suggested fix**: Skip `sleep` when `i === READ_BACK_POLLS - 1`, use `pauseAfterRead(pollMs, elapsed)` between reads, and revisit whether an unchanged tail retype on `clear: true` should trigger a full wipe+retype.

### P-04 — Pixel loops in `sampleDominant` and `eyes.ts`
- **Location**: `src/verify/color-parity.ts:174-220` (`sampleDominant`), `src/verify/eyes.ts:129-130, 215, 256-262, 278, 285-315, 431-440`
- **Evidence**:
  - `sampleDominant` uses two JS `Map`s per pixel for a fixed 4096-bucket 12-bit key (`~5.4M` Map ops on a 3× iOS large block).
  - `eyes.ts#nearCount` allocates a fresh `Map` per scanline (hundreds of Maps per element in `judgeClipLine`), allocates `[r,g,b]` arrays, recomputes `srgbToLab(...ref)` on every cache miss instead of hoisting `refLab`, and lacks an early-exit `maxApart` budget (`apartOfFrame` / `judgeClear` scan all 172k pixels even after exceeding 9 differing pixels on row 1).
- **Suggested fix**: Replace `Map`s in `sampleDominant` with `Uint32Array(4096)` + `Uint32Array(4096 * 3)`; in `eyes.ts`, hoist `refLab`, reuse one memo `Map` per `(ref, within)` across scanlines, and add `maxApart` early-exit to `nearCount`/`oneColour`/`apartOfFrame`/`judgeClear`.

### P-05 — Unmemoized `O(N^2)`–`O(N^3)` walks, unbounded `subtract`, and double `exposure()` in `ui-tree`
- **Locations**:
  - `src/ui-tree/placed.ts:134-137, 162-164, 177-184` (`framesOnly`, `flattenedWrapper`, `FRAME_EXCUSES`)
  - `src/ui-tree/presentation.ts:338, 366-370, 444-458` (`carriesContent`, `presentedOver`, `byShape`)
  - `src/ui-tree/draw-order.ts:1715-1717, 1781-1790, 1845-1859` (`after`, `paintsOver`, `exposure`)
  - `src/ui-tree/standing.ts:1395-1398` (`pixelStanding`)
  - `src/ui-tree/scroll-containers.ts:136-152` (`runsPast`)
  - `src/ui-tree/scroll-clips.ts:430, 440-480` (`drawnIn`, `axesOf`, `contentToward`, `scrollViewsOn`)
- **Evidence**:
  1. `framesOnly` and `carriesContent` walk full subtrees unmemoized on every candidate node on Android / unjudged trees (`O(N^2)` per target; `O(N^3)` across `widenUnderCovers`).
  2. `pixelStanding` calls `factsIn(..., read)` (calls `exposure(node, read)`) and 3 lines later calls `paintsOver(node, read)` (calls `exposure(node, read)` a second time, computing and throwing away all `subtract` pieces). `subtract` itself has no early-exit on a `wholeScreen` cover or piece cap.
  3. `runsPast` is `O(k^2)` when checking horizontal axis on a vertical WDA `ScrollView` with `k` rows (pre-filtering `outer` by `past` makes it `O(k)` with 0 inner iterations).
  4. `after(placed)` copies `order.slice(placed.end)` on every query; `later-edges.ts` invokes it up to 4× per node; `axesOf` spreads `[...everyNode(tree)]` before checking its cache; `drawnIn` re-runs `screenOf(tree)` on every call on rectless roots.
- **Suggested fix**: Memoize `framesOnly` / `carriesContent` via `WeakMap<UiNode, boolean>` (or per-walk array), let `paintsOver` read covers directly without `subtract` (and reuse `facts.covers` in `pixelStanding`), short-circuit `exposure` on `wholeScreen` cover, pre-filter `outer` by `past` in `runsPast`, and index scroll views / cache `screenOf` once per `ScrollClips`.

### P-06 — Blocking `GET /status` before every single WDA `/source` and `/wda/keys` call
- **Location**: `src/adapters/wda.ts:269-282, 297-299, 356-357, 457-462, 625-638`
- **Evidence**: `ensureRunning()` clears `this.inflight` on completion, so every `source()` / `keys()` re-enters `doEnsureRunning()` and executes an extra serial `GET /status` + JSON parse before sending `/source` or `/wda/keys`, even when `this.child !== undefined && !this.childExited` and `sourceAttempt()` already handles dead-server detection + one-shot restart.
- **Suggested fix**: Fast-return in `ensureRunning()` when `this.upGeneration() !== undefined` (also prevents **B-04 #1** on transient 1 s `/status` timeouts).

### P-07 — Stateless `round()` re-entries + double `judgeRead()` run `factsOf` up to 7× per scroll round
- **Location**: `src/interact/scroll.ts:356-363`, `src/interact/scroll-rounds.ts:886-922`, `src/interact/scroll-read.ts:166-184` (`factsOf`)
- **Evidence**: Every `ask` (`witness`, `order`, `unlocated`, `eyes`) re-enters `round()` from the top; `factsOf` eagerly computes `largestScroller`, `treeFingerprint` (FNV-1a over every node), `showsProgress`, and `sheetDetent`; when `ordering` applies, `round()` invokes `judgeRead` twice in one call.
- **Suggested fix**: Make the four `factsOf` fields lazy getters and cache per-read `TreeFacts` / `screenIdentity` across `ask` re-entries on the same `ReadResult`.

### P-08 — 75% of published `dist/` tarball is dead `.d.ts`, broken `.js.map`, and internal comments
- **Location**: `tsconfig.json:8-10`, `package.json:6-8, 17-22`
- **Evidence**: Package is CLI/MCP-only (`bin`, no `main`/`exports`), yet ships 156 `.d.ts` (1.40 MB), 156 broken `.js.map` pointing to unshipped `../../src/...` (1.02 MB), and 1.11 MB of internal `/* ... */` comments in `.js` (3.53 MB of 4.71 MB total).
- **Suggested fix**: Disable `declaration` and `sourceMap` (or add a separate `tsconfig.build.json` with `declaration: false, sourceMap: false, removeComments: true` for `npm run build`). Verify `npm run release:smoke`.

### P-09 — Secondary performance wins (Medium)
- **Android `viewport()` sequential `wm size` + `dumpsys window displays` & duplicate `dumpsys`** (`src/adapters/android.ts:746, 770-773, 974`): run `wm size` and `systemBands` concurrently; avoid fetching 16 KB `dumpsys window displays` twice back-to-back on post-launch guarded taps.
- **`listAndroidDevices()` sequential `getprop`** (`src/adapters/discovery.ts:99-117`, `src/mcp/registry.ts:161-162`): parallelize with `Promise.all` (and skip `versions` for non-matching devices in `select()`).
- **`parseUiautomatorXml()` `O(N*D)` `uncut()`, per-call `new XMLParser()`, double raw-tree walk** (`src/adapters/android-tree-dialect.ts:78-96, 143-236, 298, 373-389`): hoist singleton `XMLParser`, combine `composeSheetScrim` + `materialSheetDialog` into one walk, compute vertical extents bottom-up in `O(N)`.
- **`IdbTreeSource.applicationLabel()` builds & discards full normalized tree + `attachFieldErrors` on every 200 ms foreground poll** (`src/adapters/ios-tree-source.ts:566-593`): check positive rounded frame area directly on `elements`.
- **`touchedPersists` `O(T * N * M)` scans** (`src/ui-tree/read-tree.ts:629-654`): pre-index `after`'s unidentified `(role, label)` set and scroll-view rects outside the `touchDowns` loop.
- **Android moving flush probe still sleeps 400 ms + extra dump** (`src/interact/scroll-rounds.ts:1002-1011`, `scroll.ts:397-399`): explicitly deferred in ADR 0021 Decision 7; worth re-evaluating (~2.5–2.9 s per moving flush probe).
- **`type_pin` with `keypad:` runs `2N` dumps (`4N` with `twice: true`)** (`src/flow/engine.ts:1300-1308`): ~55 s on Android for a 6-digit `twice: true` PIN (note: must remain careful with randomized security keypads).
- **Mutation `core` group (417 s cold) approaching 480 s split bar / 600 s hard timeout** (`scripts/mutation/scope.json`, `scripts/mutation/mutate.ts:33`): split `scripts/truth/batch/*` out of `core` into a dedicated `batch` group.

---

## P3 — Medium Bugs & Edge Cases

### B-18 — `withoutHostPaths` does not scrub custom `os.tmpdir()` when located under `$HOME` (fails 33 tests)
- **Location**: `src/adapters/failure-text.ts:89-124` (`HOST_FOLDERS`, `withoutHostPaths`), `tests/adapters/typed-text-leak.test.ts:126`, `tests/truth/truth.test.ts:604`
- **Evidence**: `withoutHostPaths` replaces `$HOME` with `~` first, then only checks hardcoded system temp paths (`/(private/)?(tmp|var/tmp|var/folders)`). When `TMPDIR` is inside `$HOME` (e.g., sandboxed runners), `os.tmpdir()` becomes `~/.<subpath>/...` instead of `<tmp>/...` — failing `tests/truth/truth.test.ts:604`. Additionally, `typed-text-leak.test.ts` includes `~` in its probe secret, which collides with the `~` home-replacement marker in the command path.
- **Suggested fix**: Accept/use `os.tmpdir()` (matched **before** `homedir()` when `tmpdir` is under `home`) in `withoutHostPaths`, and avoid false-positive collision with `~` in `typed-text-leak.test.ts` (or ensure the binary path in `os.tmpdir()` reduces cleanly to `<tmp>/fail-N` without `~`).

### B-19 — One failing Android device aborts `listAndroidDevices`, breaking `list_devices` & `select_device`
- **Location**: `src/adapters/discovery.ts:95-119` (`listAndroidDevices`)
- **Evidence**: Per-device `adb -s <id> shell getprop ro.build.version.release` has no `try/catch`; `registry.ts:144` catches the entire `probe('android')` to `[]`.
- **Impact**: One offline/booting/flaky device hides all healthy Android devices from `list_devices` and breaks `select_device` for healthy targets.
- **Suggested fix**: Wrap per-device `getprop` in `try/catch` (leaving `osVersion: undefined` on error) and run concurrently with `Promise.all`.

### B-20 — Non-XML `uiautomator dump` error containing `>` bypasses `diagnoseDumpFailure` and `settle` retry
- **Location**: `src/adapters/android.ts:469-472, 550-563` (`dumpedTree`, `uiTree`)
- **Evidence**: `dumpedTree` checks only `raw.lastIndexOf('>') !== -1`. Merged stderr containing `<init>` / `<clinit>` parses as `{}` and throws bare `uiautomator dump contained no nodes`, uncaught in `uiTree()`.
- **Suggested fix**: Require `<hierarchy` (or valid root XML tag) in `dumpedTree` before invoking `parseUiautomatorXml`, else treat as dump failure so `diagnoseDumpFailure` / `settle` retry runs.

### B-21 — Race condition & missing invalidation in `AndroidAdapter#systemBands`
- **Location**: `src/adapters/android.ts:380-411, 740-762` (`terminate`, `openDeepLink`, `systemBands`, `#bandEpoch`)
- **Evidence**: `systemBands(true)` (`fresh: true`) does not bump `#bandEpoch`, so an older in-flight read or timeout can overwrite a newer `fresh: true` result. `openDeepLink()` and `terminate()` never call `dropStatusBand()`.
- **Suggested fix**: Bump `#bandEpoch` at the start of `systemBands(true)` and call `dropStatusBand()` on `openDeepLink()` and `terminate()`.

### B-22 — External `SIGKILL` misclassified as `timedOut: true` in `exec()`
- **Location**: `src/adapters/exec.ts:119` (`exec`)
- **Evidence**: `const timedOut = err.killed === true || err.signal === 'SIGKILL';`. Node's timeout sets `err.killed === true`; external OOM/`kill -9` sets `err.killed === false && err.signal === 'SIGKILL'`.
- **Impact**: Drops stderr (`Command timed out`), caches false timeout in `android.ts:754`, misdiagnoses instant `uiautomator` kill as 15 s timeout.
- **Suggested fix**: Use `err.killed === true` (and track an explicit timer flag if needed).

### B-23 — `AndroidAdapter.logs()` passes host Unix epoch to device `logcat -T`
- **Location**: `src/adapters/android.ts:1142-1146` (`logs`), `src/mcp/tools.ts:748`, `src/run/app-health.ts:77`
- **Evidence**: Host `Date.now() - sinceSeconds * 1000` is passed directly to guest `logcat -d -T <sec>`. After macOS sleep/wake or emulator snapshot restore, guest VM clock lags behind host clock, so `-T` queries the future and returns 0 lines.
- **Suggested fix**: Query guest epoch (`date +%s`, or compute delta once/alongside `logcat`) or pass relative offset against device clock.

### B-24 — WDA restart teardown race, `stop()` misreport, and uncancellable 10-min `build()`
- **Location**: `src/adapters/wda.ts:488-494, 605-614, 625-649, 661, 740-753`
- **Evidence**:
  1. `sourceAttempt(false)` calls synchronous `this.stop()` (no port-free wait) and immediately calls `sourceAttempt(true)`, racing teardown of the old runner.
  2. `doEnsureRunning()` runs `await this.probeStatus()` *before* `assertNotStopped()`, misreporting a concurrent `stop()` as a foreign WDA.
  3. `build()` runs `exec(..., 600_000)` with no abort/kill handle, leaving up to 10 min orphaned `xcodebuild build-for-testing` on `stop()`/`shutdown()`.
- **Suggested fix**: Check `assertNotStopped()` immediately after `probeStatus()` (and before throwing foreign-WDA), wait for port teardown in one-shot restart (using `shutdown()`'s drain), and add `AbortSignal` support to `exec()` for `build()`.

### B-25 — `IdbHelper` single `this.judging` slot can be clobbered across two deaths within `DRAIN_MS`
- **Location**: `src/adapters/idb-helper.ts:233, 371-374, 425-435`
- **Evidence**: A second helper death within 1 s overwrites `this.judging`, causing Child 1's late `{"got": id}` on fd 3 to be ignored and `runIdb()` to retry an already-acked HID input (violating ADR 0032 D7b).
- **Suggested fix**: Replace single `this.judging` with a `Set<Pending>` (or per-child local reference).

### B-26 — `pollPixels` passes `region: rect` to `captureFrame`, blocking `orderOnCapture`
- **Location**: `src/verify/pixel-poll.ts:503, 574`, `src/verify/capture.ts:802-807`
- **Evidence**: When `overElement` needs `eyes.order` (`orderOnCapture`), `stableScreenshot` with `region` exits early on attempt 1 with `settledOver: 'region'` on any 1-frame change outside the element, which `orderOnCapture` then rejects as `'only the element held still, not the screen around it'`, never attempting capture 3.
- **Suggested fix**: When `orderOnCapture` needs whole-screen settle, capture without `region` (or pass `wholeScreen: true` / allow retry without `region` when `settledOver === 'region'`).

### B-27 — `screenshotAssert` lacks baseline name validation (empty / path traversal) and catches all `readFile` errors
- **Location**: `src/verify/assert.ts:47, 661, 696-717`
- **Evidence**: `baseline: z.string()` accepts `""` and `"../../escape"`, reading/writing PNGs outside `.averi/baselines/<platform>/`; `catch` at line 698 treats `EISDIR`/`EACCES` as missing file and runs a ~3 s creation window before failing on `writeFile`.
- **Suggested fix**: Reject empty names, path separators, `..`, and control chars in `screenshotAssert`; only enter creation path when `(e as NodeJS.ErrnoException)?.code === 'ENOENT'`.

### B-28 — `compareTextParity` `0 / 0 = NaN` and `containsTextHint` mislabeling `value` as `label=`
- **Locations**: `src/verify/text-parity.ts:590-593, 816-820, 936`; `src/verify/text-hint.ts:86-100`
- **Evidence**:
  1. When `aInk === 0 && iInk === 0` (rounded OCR height `0`), `Math.abs(0) / Math.max(0, 0) * 100 === NaN`, silently bypassing `sizeTolerancePct` and printing `NaN%`.
  2. `containsTextHint` matches `[n.label, n.value]` but unconditionally prints `label=${n.label ?? n.value}`, hiding matching `value` when `label` is non-null.
- **Suggested fix**: Guard `Math.max(aInk, iInk) === 0` (treat as `0` or skip ink comparison when `h <= 0` in `inkPctOf`); track `{ node, field, text }` in `containsTextHint` like `foldedTextHint`.

### B-29 — `fill` & `keyboard` edge cases (`fieldRefetch`, `judgeFill`, `accessory`, pre-parse selectors)
- **Locations**:
  - `src/interact/fill-refetch.ts:107-123` + `src/interact/fill.ts:195-221`: `chosen` keeps stale pre-tap rect after post-focus keyboard avoidance shifts `rect.y`, breaking `sameField` twin fallback once typed text changes the selector match.
  - `src/interact/fill-verdict.ts:181-190`: with `clear: true`, `typed > 0`, and `readBack: 'lost'` (or `clearUnchanged`), emits `"cleared N characters first"` even though clearing was never verified.
  - `src/interact/keyboard-dismissal.ts:186-190` + `src/ui-tree/soft-keyboard.ts:186-194`: `accessory` dismissal skips `tapStandings`/`whyNotTapped`, `hidden`, and presented-alert checks.
  - `src/interact/resolve.ts:209, 310-332`: malformed selectors in `tap`/`fill` run a full `uiTree()` round-trip before failing parse.
- **Suggested fix**: Update `chosen` inside `fieldRefetch` on post-focus read; gate `"cleared N characters first"` on verified clear (not `lost`/`clearUnchanged`); run `tapStandings`/`whyNotTapped` on `accessory` candidates; validate selector syntax/regex before `pollTree` in `resolveSettled` / `resolvePresent`.

### B-30 — `scroll` / `motion` edge cases (system gesture zones, snapping carousels, resizing scrollers)
- **Locations**:
  - `src/interact/scroll-rounds.ts:930`, `src/interact/stroke-plan.ts:931-940, 976-1001`: `gesture` uses full `seen.screen.oriented` instead of `clearOfSystemBands` (plus side-edge inset for horizontal strokes), so edge-flush scrollers / `clearLane` can touch down in the status bar, nav bar/home indicator, or Android back-gesture zone.
  - `src/interact/motion-ledger.ts:241, 271, 371-380`: rect-only `judgedUnmoved`/`allUnmoved` triggers false `stuck`/`exhausted` on snapping carousels / fixed-slot recycled cells where labels/values change inside identical bounding rects.
  - `src/ui-tree/read-tree.ts:629-654`, `src/ui-tree/scroll-containers.ts:64-66`: `touchedPersists` requires exact `sameRect` for a scroll view across full row-id turnover, falsely reporting `changed` when a collapsing toolbar / sheet detent / keyboard-on-drag resizes the scroll view.

### B-31 — Flow / MCP / UI-Tree medium bugs
- `src/flow/config.ts:267-275` + `src/flow/engine.ts:1302-1306`: `type_pin` `keypad: { id_pattern: "" }` passes Zod and throws `TypeError` on `text_pattern!.replace(...)` → add `.min(1)` and check `!== undefined`.
- `src/flow/credentials.ts:185-216`: malformed `${APP-PASS}` silently types literal masked as `***`; literal `"$100"` is untypeable → validate `${...}` syntax and consider `$$` escape (or document explicitly).
- `src/flow/config.ts:157-158` + `src/flow/condition.ts:88-96`: `any: []` / `all: []` lack `.min(1)`, bypassing bare-tree checks.
- `src/mcp/tools.ts:448-459, 476, 525-531, 730, 748`: `tap`/`type_text` validate args after `serve()`; `tap` with both `selector` and `x`/`y` silently drops `x`/`y`; `swipe.durationMs` lacks `.positive()` and `get_logs.sinceSeconds` lacks `.positive().max(...)` (huge values yield `NaN-NaN-NaN` in `formatLogDate`).
- `src/ui-tree/read-handoff.ts:51-72`: `Proxy` wraps inherited `Object.prototype` methods (`toString`, `valueOf`, `hasOwnProperty`) as async actions → check `key in Object.prototype` / `Object.hasOwn(ADAPTER_SURFACE, key)` or pass through `Object.prototype` methods.
- `src/ui-tree/window-mark.ts:71-85`: `CallWindow.mark` permanently caches `{ of: 'unknown' }` / mismatched-frame results and misses same-rect full-screen modals opening mid-scroll.
- `src/ui-tree/read-tree.ts:427-428` + `read-handoff.ts:99`: `sinceEnded = Date.now() - handed.endedAt` is not clamped to `>= 0` (backwards clock step stalls `pollTree`).
- `src/ui-tree/geometry.ts:180-225, 492-502, 570-600`: `walkExtent` includes zero-area rects; `visibleFractionInViewport` propagates `NaN`; `belowStatusBand` returns height `0` (not fail-open) when `band >= box.y + box.height` and propagates `NaN`.
- `src/ui-tree/draw-order.ts:593-599`: `ownLabelOf` omits horizontal containment, centre, and unlabelled checks from ADR 0014's `ownField`.
- `src/ui-tree/standing.ts:1305, 1096-1101`: `fullyStanding` leaves `band` unset when target's centre is inside the navigation band, disabling `farEdgeFrames`'s navigation-band cut.
- `src/ui-tree/standing.ts:1052-1062` + `src/interact/scroll-read.ts:419-425`: floating keyboard `inGap` passes landscape-shaped gap rect as `shape`, bypassing portrait system-band checks.
- `src/ui-tree/selectors.ts:25-80`: `parseSelector` only skips `' '` (not `\t`/`\n`) and accepts unseparated tokens after quotes (`text:"Sign in"id:btn`).
- `src/ui-tree/element-spec.ts:77-82`: `describeElementSpec` iterates `Object.entries(spec)` instead of `SELECTOR_FIELDS`, risking leaking extra keys (e.g., `value`) if passed an unstripped extended step object.
- `package.json:33-35, 68-70` + `scripts/release/pack-smoke.ts:42-43`: `engines.node >=20` contradicts `e.parentPath` (Node >=20.12) in `pack-smoke.ts` and `appium-webdriveragent`'s `^20.19.0 || ^22.12.0 || >=24.0.0`.

---

## P4 — Documentation vs Code Discrepancies

### Shipped `skill/` & MCP tool descriptions (Highest doc priority — consumed by agents at runtime)
- **D-01 [High]** `skill/references/troubleshooting.md:52`: still claims WDA tree reads are `~2× slower`, directly contradicting ADR 0046 lines 22–24.
- **D-02 [High]** Pre-A41a `treeSource: wda` requirement repeated across `skill/references/averi-yaml.md:19,67,121`, `skill/references/tools.md:129`, `skill/references/troubleshooting.md:49,112,163`, `SETUP.md:384`, `ARCHITECTURE.md:483`, `docs/verification.md:91,199,210`, and `src/flow/config.ts:90` (`inertKeyboardDismissNote`) — omits that default `auto` already uses WDA whenever it starts.
- **D-03 [High]** `skill/references/averi-yaml.md:94,100`: claims malformed `timeout:` is handled/skipped at runtime inside `optional:`, whereas `durationSchema` rejects all malformed timeouts at YAML load time (`src/flow/config.ts:261,292,308`).
- **D-04 [Medium]** `src/mcp/tools.ts:513` and `skill/references/tools.md:132`: claim masks/reformatted inputs FAIL read-back, contradicting ADR 0034 (separator-only masks PASS as `Filled … (reformatted: …)`).
- **D-05 [Medium]** `skill/references/tools.md:49`: claims Android chooser reply omits app labels/buttons, stale vs D55c (`src/interact/app-holder-text.ts:163-202`).
- **D-06 [Medium]** `skill/references/tools.md:145,197` and `skill/references/averi-yaml.md:70`: describe old `"visible = INTERSECTS"` instead of centre-on-screen + below status bar + clear of covers + not a sliver (`src/mcp/tools.ts:543,560`).
- **D-07 [Medium]** `skill/references/troubleshooting.md:112-128` and `skill/references/averi-yaml.md:121`: contradict ADR 0022 (chained `keyboardDismiss` entries + `THE_DRAG` fallback; iOS `dismissKeyboard` throws `AfterDismissalTap` when tapped entries fail to hide the keyboard, rather than doing nothing).
- **D-08 [Medium]** `skill/references/averi-yaml.md:45` and `skill/references/troubleshooting.md:176`: omit A41d behavior (with a cached WDA build, `auto` brings WDA up *before* `launch_app`).
- **D-09 [Medium]** `skill/references/averi-yaml.md:64`: omits `data` and `categories` from `launch.intent` (`src/flow/config.ts:197-205`).
- **D-10 [Medium]** `skill/SKILL.md:94`, `skill/references/averi-yaml.md:96`, `README.md:70`: omit `PersistentReadError` (and `OptionalNotSkipped` / `UnreadTreeRefusal` in `README.md`) from terminal errors that abort `optional:` / ladders.
- **D-11 [Medium]** `skill/references/tools.md:169,171`: omits Android single-read settled stop (`treeReadSettles`), iOS slowing-fling free reads, and WDA first-stroke `UNMEASURED_CARRY`. Also `tools.md:109-119` omits `swipe.durationMs`.

### Core Docs & ADRs
- **D-12 [Medium]** `SETUP.md:235`: claims all iOS typing stays on `idb` under WDA (non-ASCII routes via WDA `/wda/keys`, ADR 0037 D43).
- **D-13 [Medium]** `docs/verification.md:197-201`: omits `idb` keyboard fail-closed handling and non-keyboard chrome/cover/nav-bar/off-screen pixel fail-closed rules.
- **D-14 [Medium]** `README.md:142` places `crash scan` in `src/verify/` instead of `src/run/`. `ARCHITECTURE.md:310-311` attributes `normalizePlatforms` to `run/verify.ts` (actually `mcp/tools.ts`; `run/` cannot import `mcp/`); `ARCHITECTURE.md:172` omits `seenOver` & `bothPinned` from `Remedy`; `ARCHITECTURE.md:128,367-386` omits `openDeepLink` `opts`, `focusedWindow`, `noteDroppedTail`, `navigationBand`, `windowsBesideSystemBars`; `ARCHITECTURE.md:351-353,418-452` omits `util/note-line.ts` and several adapter modules; `ARCHITECTURE.md:301` lists `✓` (never emitted) and omits `⛔`.
- **D-15 [Medium]** `src/verify/assert.ts:504-506`: comment claims whole-screen text table doesn't use first-match rect, contradicting `text-parity.ts#ocrRegionsFor` (`collectRects` is first-match, while `renderedTextFromTree` aggregates siblings — potential false `OCCLUDED` on multi-node SwiftUI ids).
- **D-16 [Medium–Low]** Stale ADRs & comments:
  - `docs/adr/0005`: claims pixel asserts never judge off-screen and `fully` judges no slivers (superseded by `standing.ts` + ADR 0010/0018).
  - `docs/adr/0020:3-4`: still marked `Status: proposed` despite being implemented and governing Gate A/B/C.
  - `docs/adr/0046:3-10,45,57,79` & `docs/adr/0037:3-14,179,200,222`: missing A72 in Status / still reference deleted `claimNote`, `fellBack`, `IosTreeSource.typeText`.
  - `docs/adr/0047:6`: points to `ARCHITECTURE.md §6` instead of `§5`.
  - `docs/adr/0011:24`: points to `verify/pixel-poll.ts#judgeOver` instead of `ui-tree/standing.ts`.
  - `docs/adr/0029:111`, `docs/adr/0030:33-36`, `docs/adr/0032:119-121,289`, `docs/adr/0042:68-69`, `docs/adr/0045:69`, `docs/adr/0015:83`, `docs/adr/0023:102-104`, `SETUP.md:414`, `skill/references/averi-yaml.md:115` ("three" for five items), `skill/SKILL.md:35` (`— failed —` vs `: failed —`), and minor inline comments in `adb-shell.ts:45-48`, `android.ts:819-821`, `types.ts:1105-1106`, `wda.ts:36`, `ios-foreground.ts:125`, `resolve.ts:98`, `read-tree.ts:302-308`, `engine.ts:1547-1556`, `keyboard.ts:215-218`, `keyboard-model.ts:146-148,366`.

---

## P5 — Low-Priority Bugs, Hygiene, Testing & DX

- **Doc-lint & path-hygiene test gaps**: `tests/docs/references.test.ts:43` omits `README.md`, `SETUP.md`, `CLAUDE.md`, `AGENTS.md`, `docs/release.md`, `docs/verification.md`, `docs/mutation-ledger.md`; `tests/docs/path-hygiene.test.ts:24` omits `SETUP.md` (shipped in npm!), `CLAUDE.md`, `AGENTS.md`, `src/`.
- **Mutation ledger & scope**: `src/ui-tree/dialect.ts` is missing from `docs/mutation-ledger.md`; 6 entries in `scripts/mutation/scope.json` (`12, 18, 24, 30, 330, 342`) still carry pre-merge branch text.
- **Packaging / build DX**: `dist/mcp/server.js` ships `0644` (shebang/exec bit unchecked by tests); `scripts/release/pack-smoke.ts:46,80` throws `TypeError` on missing `pkg.bin`; `prepublishOnly` skips `npm run lint`; `build` relies on implicit `node -e` global `fs`.
- **Minor low-severity bugs**:
  - `src/adapters/idb-helper.ts:136-163` (`onPath`): matches executable directories on `PATH` and permanently disables the helper.
  - `src/adapters/wda-source.ts:861-862` (`usableRect`): `rect !== undefined` misses runtime `rect: null`; `src/adapters/auto-tree-source.ts:139-141` (`applicationLabel`) lacks `if (this.disposed)` guard; `src/adapters/wda-tree-source.ts:187-189` lacks defensive `WDA_TYPEABLE` check.
  - `src/adapters/android-chooser.ts:113-136`: no `rectArea > 0` guard on chooser rows/buttons.
  - `src/adapters/field-errors.ts:1`: unused value import `everyNode`.
  - `src/mcp/lifecycle.ts:39-63`: two *different* signals (`SIGTERM` then `SIGINT`) can invoke `shutdown()` concurrently; synchronous throws from hooks escape `shutdown()`.
  - `src/util/duration.ts:16-22` (overflowing string yields `Infinity`), `src/util/note-line.ts:7-8` (`withNoteLine("", note)` emits leading blank line), `src/run/log-excerpt.ts:33` (`maxLines = 0` returns all lines).
  - `src/flow/engine.ts:1527-1557` (direct optional `tap` hitting `PersistentReadError` logs `✗ optional` instead of `✗ tap`), `src/flow/load.ts:192` (`envBeside` swallows non-`ENOENT` errors), `src/flow/condition.ts:98-100` (`describeCondition` omits `absent: true`).
  - `src/ui-tree/placed.ts:72` (`fillsScreen` returns `true` for 0×0 when `screenArea === 0`), `src/ui-tree/presentation.ts:299-326,450-458` (`topmostAt` excludes `on.layer` itself from scroll check; `byMarks.over`/`byShape.over` only inspect `places[0]`), `src/ui-tree/scroll-containers.ts:136-152` (`runsPast` ignores cross-axis alignment).
  - `src/interact/tap-judgement.ts:202-217,276` (moved tap on covered target in Android floating-keyboard `panelGap` falsely refused), `src/interact/course.ts:333-344` (`stillNeeds` overshoots for WDA target `> 2×` scroll view), `src/interact/motion-shown.ts:234-238` (keeps pre-collapse `before` rect for in-place resizing chrome), `src/interact/scroll-text.ts:800-803` (`bound.presented` omits `"the dim outside "`).
  - `src/verify/ocr.ts:365-367` (`finally` `rm` lacks `.catch(() => {})`), `src/verify/color-parity.ts:560` (duplicate anchor `id` taints second row), `src/verify/assert.ts:388-390,413-416` (`planElement` hides `n.value` when `n.label` is non-null and recompiles `RegExp` per node).
- **Minor low-severity performance**: `screenshotVerdict` decodes identical PNGs before byte equality check (`src/verify/assert.ts:727-739`); `averi.yaml` re-parsed on every iOS tool call (`src/mcp/tools.ts:253`); `scanForCrashes` scans full log array before slicing to 24 lines (`src/run/app-health.ts:37-47`); `IosAdapter.logs()` runs unfiltered `log show` (`src/adapters/ios.ts:953-960`); `encodePng()` double-copies `IDAT` (`src/adapters/png-encode.ts:40,117-124`); `type_pin` sleeps 300 ms after the final digit (`src/flow/engine.ts:1314-1317`); `wda-source.ts` does 8+ walks per `/source`; `resolveSettled` captures `settleCadence` once before `auto` picks WDA (+200 ms on first settle).

---

## Verified-Clean Subsystems (No Defects Found)

- `src/verify/ciede2000.ts` (Sharma–Wu–Dalal equations, zero-chroma & hue wrap-around, sRGB→D65→Lab constants).
- `src/verify/png.ts` (CRC, chunk parsing, zlib stream consumption check, SWAR Up-filter).
- `src/verify/ocr-fold.ts` (ADR 0025 directional folding, NFC, DP alignment, combining-mark termination).
- `src/adapters/{ios-data-container,ios-liveness,ios-url-schemes,ios-status-band,ios-link-failure,ios-system-alert,simctl-appinfo}.ts` & `wda-source.ts` hidden/parked filtering (ADRs 0019, 0031, 0039, 0047).
- `src/mcp/{platforms,tool-text}.ts`, `src/run/{commands,preflight,run-reply,claims,verify}.ts` (layering, preflight ordering, error containment, tool inventory & dynamic constant quoting).
- `src/interact/{within,aim-floor,margin-memo,fill-clear,fill-reformat}.ts` (bounded retries, pure reducers).

---

## Recommended Execution Waves (For the Next Agent)

1. **Wave 1 — Stability, Security & Packaging (P0 + B-18)**:
   - `B-01` (`exec.ts` `EPIPE`), `B-02` (`server.ts`/`lifecycle.ts` stdin EOF), `B-03` (`registry.ts` tracked `evict`), `B-04` (`wda.ts` child/port-drain/`res.json`), `B-05` (`package.json` deps), `B-06` + `B-07` (`credentials.ts`/`load.ts`/`engine.ts` redaction & `Object.hasOwn`), `B-18` (`failure-text.ts` custom `tmpdir`), `P-08` (`dist/` build trim).
   - Risk: off-device unit tests + `npm run release:smoke`; WDA changes should be checked on Gate C before release.
2. **Wave 2 — High-Impact Functional Correctness (P1)**:
   - `B-08` (`AutoCompleteTextView`), `B-09` (`screenOf` `PopoverDismissRegion` — check golden suite), `B-10` (horizontal `roomIn`), `B-11` (`scroll-rounds` `strokeRead`), `B-12` (landscape `planAbsent`), `B-13` (`screenshotVerdict` decode catch), `B-14` (`THE_DRAG` on keyboard-avoiding scroll views), `B-15` (platform-overridden optional `tap`), `B-16` (`inStopFrame` clamp + `peersOf` `seenOver`), `B-17` (`selectors.ts` precompiled regex).
3. **Wave 3 — Docs, Shipped `skill/` & Doc-Lint Tests (P4 + P5 test gaps)**:
   - Fix `D-01`–`D-16` across `skill/references/*`, `src/mcp/tools.ts:513`, `src/flow/config.ts:90`, `SETUP.md`, `README.md`, `ARCHITECTURE.md`, `docs/verification.md`, and stale ADRs; expand `tests/docs/references.test.ts` and `tests/docs/path-hygiene.test.ts` to cover `SETUP.md` and `README.md`.
4. **Wave 4 — Performance & Remaining Medium Bugs (P2 + P3)**:
   - Pure/host-side perf first (zero device risk): `P-04` (`sampleDominant`/`eyes.ts`), `P-05` (`ui-tree` memoization + double `exposure` + `runsPast`), `P-07` (`scroll-read` lazy `factsOf`), `P-02` (`FlowEngine` `ReadHandOff`), `P-03` (`pollValue`), `P-06` (WDA pre-flight `/status`), plus `B-19`–`B-31`.
   - Device-touching perf last (verify on Gate B): `P-01` (batched Android `clearText`/`typeText`).
