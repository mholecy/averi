# Wave 2 Implementation Spec: Structural 2×–5× Performance Wins

**Parent overview:** [2026-12-25-perf-2x-overview.md](2026-12-25-perf-2x-overview.md)
**Prerequisite:** Wave 1 merged and measured ([2026-12-25-perf-2x-wave-1-tactical.md](2026-12-25-perf-2x-wave-1-tactical.md)).
**Objective:** Execute the structural architecture upgrades needed to reach **2×–5× across every single-verb and multi-step workload** on both Android and iOS, while preserving all layering (`tests/architecture/layering.test.ts`), mutation (`scripts/mutation/scope.json`), packaging (`scripts/release/pack-files.ts`), shutdown (`1,500 ms`), and fail-closed safety invariants.

---

## 1. Execution Order & Workstream Dependencies

| Order | Workstream | Primary Platform | Depends On | Expected Standalone Win |
|---:|---|---|---|---|
| **1** | **W2.2 — Direct ADB Smart-Socket (`127.0.0.1:5037`)** | Android | Wave 1 | `discovery.check()` **25–55 → ~1 ms**; **−8–15 ms/call**; enables zero-port `localabstract:` streaming for W2.1 |
| **2** | **W2.1 — Android Persistent `app_process` DEX Daemon** | Android | W2.2 *(recommended)* | Tree **2.3 s → 50–120 ms**; `tap` **7–9×**; `fill` **3–5×**; `scroll_until` **4–5×** (zero-fling drags); `screenshot` hash stability |
| **3** | **W2.3 — iOS WDA `customActions` Patch + `idb xctest` Spike** | iOS | Wave 1 (W1.2) | Deep WDA `/source` **2–4× faster** (−150–400 ms/read); cold WDA spike **−1.5–2.2 s** |
| **4** | **W2.4 — `fill` Focus/Clear Deep Cuts & `type_pin` Fast-Path** | Both | W2.1 & W2.3 *(measure first!)* | `fill` **−250–600 ms** on iOS; `type_pin` keypad **−20–45 s** (Android) / **−2–5 s** (iOS) |
| **5** | **W2.5 — `stableScreenshot` Cadence & `verify`/`ensure` Frame Policy** | Both | W1.3 (`assertAll`) | `screenshot`/`color`/`ocr` **−30–45% iOS**; `verify` `finalFrame` **−550 ms–2.8 s**; `ensure-warm` **−79% iOS** |

*(W2.3 and W2.5 have zero file overlap with W2.1/W2.2 and can run in parallel with the Android track.)*

---

## 2. W2.2 — Direct ADB Smart-Socket Client (`src/adapters/adb-socket.ts`)

### Wire Protocol & Compatibility
Implement `createAdbSocketExec(fallback: ExecFn = defaultExec): ExecFn` speaking the AOSP ADB smart-socket protocol (`len4Hex + UTF-8 payload`, `OKAY` / `FAIL + len4Hex + msg`):
- **Supported services**:
  - `host:devices-l`: prepend `"List of devices attached\n"` (required by `src/adapters/discovery.ts#listAndroidDevices` which `.split('\n').slice(1)`).
  - `host-serial:<serial>:get-state`: returns `device` / `offline` / `unauthorized`.
  - `host:transport:<serial>` followed by:
    - `shell,v2,TERM=dumb,raw:<cmd>`: parse binary shell-v2 frames (`id: u8`, `len: u32le`, `payload: Buffer(len)` — `1 = stdout`, `2 = stderr`, `3 = exitCode`), falling back to legacy `shell:<cmd>` if server replies `FAIL`.
    - `exec:<cmd>`: raw binary stdout until EOF (apply `adb-shell.ts#shellQuote` to `argv.slice(1)` while leaving `argv[0]` raw, matching `src/adapters/android.ts#execOut`).
    - `localabstract:<socketName>`: raw bidirectional stream for W2.1's on-device daemon (eliminates `adb forward` port allocation and cleanup!).
- **Delegated to `fallback` CLI binary**: `install`, `push`, non-`adb` commands, calls with `opts.stdin` or `opts.env`, unknown `ADB_SERVER_SOCKET` schemes, or `ECONNREFUSED` (auto-starts `adb server` natively via CLI on first call).
- **Endpoint precedence (AOSP `adb_client.cpp`)**: `ADB_SERVER_SOCKET` (`tcp:<host>:<port>` or `localfilesystem:<path>`) → `ANDROID_ADB_SERVER_PORT` (default `5037` on `127.0.0.1`).
- **Kill switch**: `AVERI_ADB_SOCKET=off`.

### Preserving Test Seams, `ExecError`, and A17 Masking
- Wire `defaultAdbExec` ONLY as the default inside `AndroidAdapter` (`opts.exec ?? defaultAdbExec`) and `discovery.ts#defaultDiscoveryDeps` — every unit test injecting a fake `ExecFn` bypasses the socket untouched.
- Construct timeouts and failures as `ExecError` with `command: shownCommand('adb', args, opts.typed)` (`src/adapters/failure-text.ts#shownCommand`) so `tests/adapters/typed-text-leak.test.ts` (ADR 0043 A17) holds across socket errors too; prefix ADB `FAIL` messages with `adb: ` so `android.ts#diagnoseDumpFailure` matches identically; enforce `MAX_BUFFER` (64 MB).
- **Mutation scope**: `src/adapters/exec.ts` (floor 80%), `src/adapters/failure-text.ts` (floor 97%); keep shell-v2 frame parser in a pure leaf module (`src/adapters/adb-protocol.ts`) with direct unit tests and enroll in `scripts/mutation/scope.json` (ADR 0038).

---

## 3. W2.1 — Android Persistent On-Device `app_process` DEX Daemon

**Decision (vs `appium-uiautomator2-server`):** Use a custom ~400 LOC zero-dependency Java DEX (~20 KB) launched via `/system/bin/app_process` rather than `appium-uiautomator2-server` (2 APKs, ~4 MB, `pm install` friction, Play Protect prompts, 2–5 s instrumentation startup, no zero-fling drag primitive, harder 1.5 s shutdown).

### 3.1 Exact `UiNode` & Dialect Parity Contract
Factor `normalizeRawTree(roots, drawnOverStrip)` out of `src/adapters/android-tree-dialect.ts#parseUiautomatorXml` so both XML dumps and daemon JSON share 100% of root marks (`paddedTouchTargets`, `activeWindowOnly`, `boundsCutAtScreen`, `presentation`), `android-accessibility-order.ts#markLocationSorted`, and `widenUnderCovers`.

The Java daemon connects via `UiAutomationConnection` (shell UID 2000), walks `uiAutomation.getRootInActiveWindow()`, **applies the exact AOSP `if (!node.isVisibleToUser()) return;` filter** (prevents hidden/off-screen views leaking into `absent:`/`standing`), recycles nodes, caps recursion depth at 128, and emits EVERY attribute:
- `bounds`: raw `getBoundsInScreen(Rect)` **without clamping** (preserves inverted `clippedOut` bounds and `boundsCutAtScreen`).
- `class`, `resource-id`, `content-desc`, `scrollable`, `clickable`, `focusable`, `long-clickable`, `password` (always boolean `true`/`false` on inputs for ADR 0028), `enabled` (ADR 0042).
- `text`: raw `getText()` **with zero outer trim** (`D72`).
- `hint` (`getHintText()`): initially gate to `Build.VERSION.SDK_INT >= 34` to match `uiautomator dump` parity on API 33 `live-forms`, then evaluate widening to API 26+ in a dedicated A/B.
- `drawing-order` (`getDrawingOrder()`): initially gate to `SDK_INT >= 34` unless verified clean on API 33 `emulator-5554` (`live-visibility` + `rn-banner`).

**Parity Gate:** Capture side-by-side `uiautomator dump` vs daemon trees across every `averi_lab` cell (Compose, Views, RN) and assert exact structural equality of normalized `UiNode` trees before flipping default on.

### 3.2 Packaging & Distribution (Zero Runtime JDK)
- Put Java source in `android-daemon/` (outside `src/`; add `'android-daemon'` to `FORBIDDEN_TREES` in `scripts/release/pack-files.ts`) and build script in `scripts/build-android-daemon.sh` (`javac --release 8` + `d8`).
- Commit prebuilt `assets/averi-android-daemon.dex` (~20 KB) + SHA-256 hash constant and add `"assets"` to `package.json#files` (survives `npm run build` wiping `dist/` and passes `scripts/release/pack-smoke.ts` with zero runtime JDK required).

### 3.3 Lifecycle, API 34+ DCL, Contention Recovery & 1.5 s Shutdown
- **Deploy**: push to `/data/local/tmp/averi-daemon-<hash8>.dex` only if missing, followed by **`chmod 444`** (mandatory on Android 14 / API 34+ Safer DCL).
- **Transport**: `localabstract:averi-daemon-<pid>-<nonce>` accessed directly over W2.2 smart-socket (zero `adb forward` ports!) with `adb forward tcp:0 localabstract:...` fallback if W2.2 is disabled.
- **Orphan prevention**: daemon monitors stdin EOF on its launch `shell,v2:` stream; if host MCP dies (even `SIGKILL`), daemon calls `uiAutomation.disconnect()` + `System.exit(0)` within < 50 ms.
- **Single-`UiAutomation` contention**: route ALL Android tree reads (including `android.ts#chooserSheetInFront`) through the daemon when active. If another process holds `UiAutomation` (`IllegalStateException: UiAutomationService already registered`), log one `averi:` stderr notice and fall back cleanly to CLI `uiautomator dump` (circuit breaker: 2 failures or 2 timeouts in a row, matching `src/adapters/idb-helper.ts`).
- **Kill switch**: `AVERI_ANDROID_DAEMON=off`.
- **Shutdown (`src/mcp/lifecycle.ts#SHUTDOWN_BUDGET_MS = 1,500 ms`)**: implement `AndroidAdapter.dispose()` sending `{ op: "shutdown" }` (≤ 150 ms) → close sockets (EOF triggers exit) → remove forward if used (≤ 200 ms); total < 400 ms. Add single `process.once('exit')` backstop.

### 3.4 Mandatory ADR 0021 & ADR 0040 Amendments
- **ADR 0021 (`treeReadSettles`)**: change `AndroidAdapter.treeReadSettles` from `true as const` to a getter returning **`undefined` when the daemon is active** and `true` only on CLI `uiautomator dump` fallback! (A fast `UiAutomation` snapshot does NOT run `waitForIdle(1000)`.)
- **ADR 0040 (`settleCadenceMs`)**: add `get settleCadenceMs()` on `AndroidAdapter` returning `undefined` on CLI fallback and a **device-calibrated value** (expected 250–300 ms) when the daemon is active. Calibrate via ≥ 60 moving uncensored trials on `emulator-5554` (sheet fling, `scroll-bounded`, `carousel-in-list`, `keypad-slide`) replayed offline through `interact/resolve.ts#resolveSettled` at `{150, 200, 250, 300, 400, 500}` ms; pick smallest with **0 wrong settles** and pin in `tests/interact/settle-trace-android-daemon.test.ts`.

### 3.5 Daemon Input Injection, Zero-Fling Drags & Screenshot Hash Stability
- **Zero-fling drag**: `ACTION_DOWN` → interpolated `ACTION_MOVE` every 8–16 ms over 250–350 ms (ease-out final 20%) → **velocity-kill hold of 80–100 ms** at exact `(to.x, to.y)` → `ACTION_UP`. Zeroes Android's `VelocityTracker` (~0 px fling in ~350–450 ms vs 1,000–1,330 ms today!). Keep `StrokePhysics = 'drag'` (`dragSpeed` raised when daemon active, verified on `scroll-bounded`, `form-picker`, `carousel-in-list`, `scroll-collapsing`, Settings).
- **`injectInputEvent` typing & clearing**:
  - `typeText`: `KeyCharacterMap.VIRTUAL_KEYBOARD` + `uiAutomation.injectInputEvent(ev, true)` with measured inter-char delay `{0, 5, 10, 20, 35, 50}` ms verified on Compose, ADR 0034 IBAN/amount/date (`form-format`), and `AveriLabRN` (`rn-field`). Keep `KEYCODE_DPAD_LEFT`/`RIGHT` Gboard commit nudge (~2 ms in-process) and re-measure `COMMIT_SETTLE_MS`. Keep ADR 0043 A17 redaction (`<typed text>`, daemon NEVER echoes typed text).
  - `clearText`: `MOVE_END` + `count × DEL` + `count × FORWARD_DEL` in-process (~150 ms for 20 chars vs 2–4 s).
- **`takeScreenshot` + hash stability (ADR 0035)**:
  - Verify pixel-exact parity of `uiAutomation.takeScreenshot()` against `screencap -p` (including docked/floating Gboard and `AlertDialog` overlays) before enabling; preserve one-source-per-adapter invariant (never mix `takeScreenshot` and `screencap` mid-session).
  - Support `op: "screenshotIfChanged", prevHash` returning `{ unchanged: true }` (~25 ms, zero 9.6 MB transfer!) during `stableScreenshot` confirming reads.

---

## 4. W2.3 — iOS WDA `customActions` Fix & `idb xctest` Cold-Start Spike

### 4.1 WDA `customActions` Per-Node XPC IPC Fix
- **Verified root cause** in `appium-webdriveragent@16.1.7`: `WebDriverAgentLib/Categories/XCUIApplication+FBHelpers.m` (`dictionaryForElement:recursive:excludedAttributes:`) executes `info[@"customActions"] = FBValueOrNull(wrappedSnapshot.wdCustomActions);` unconditionally on **every node** before checking `excludedAttributes` or `FBConfiguration.includeCustomActionsInPageSource`, firing a synchronous cross-process XPC IPC (and logging a warning on nil!) per node.
- **Recommended shipping path (never mutate `node_modules/`!)**:
  1. Open an upstream PR to `appium/WebDriverAgent` moving `customActions` into `fb_attributeBlockMapForWrappedSnapshot:` gated by `excludedAttributes` and `includeCustomActionsInPageSource` (matching `FBXPath.m`).
  2. In `src/adapters/wda.ts#WdaServer.build` (runs only on `findXctestrun()` cache miss), stage a copy of `appium-webdriveragent` into a version+patch-hash cache folder (`wda-src-<wdaVer>-<patchHash8>`), apply the exact 4-line context-verified patch to `XCUIApplication+FBHelpers.m` (falling back cleanly to unpatched if context mismatches), and key `derivedDataPath` by `<wdaVer>-<patchHash8>`.
  3. Append `,customActions` to `WDA_SOURCE_EXCLUDED_ATTRIBUTES` in `src/adapters/wda.ts` (harmless no-op on unpatched WDA, skips 100–300 XPC IPCs/read on patched WDA).
- **Verification**:
  - Unit tests in `tests/adapters/wda.test.ts` (staging copy, patch idempotency, mismatch fallback, cache-keyed `derivedDataPath`) + `npm run mutate -- --group wda --force --mutate src/adapters/wda.ts,src/adapters/wda-runner.ts` (floors 86%).
  - Owner Gate C A/B: `npm run truth:lab:ios:a41` (re-confirm `WDA_SETTLE_CADENCE_MS = 300` at 0 wrong settles on faster `/source`) + `npm run truth:lab:ios` + `baseline.ts` (`--tree-source auto`).

### 4.2 `idb xctest run ui` Cold-Start Research Spike (Time-Boxed)
Before committing implementation effort to replace `xcodebuild test-without-building` (~3.1 s cached cold start):
1. Prove `idb xctest run ui --env TEST_RUNNER_USE_PORT=<port>` binds the exact `wdaPortFor(udid)` on iOS 26/27.
2. Prove `SIGTERM` teardown leaves zero orphan listener (or drains cleanly inside `WdaRunner.drain()`'s `1,350 ms < SHUTDOWN_BUDGET_MS`).
3. Measure `idb xctest install` persistence across simulator reboots vs erases.
4. Prove concurrent `idb xctest run ui` stream does not interfere with `IdbHelper` HID/screenshot gRPC calls on the same `idb_companion`.
5. **Non-negotiable ADR 0046 invariants**: `A90` (`claimFree` + drain), `A154` (`RunnerState`/`PortClaim`), `A173` (`disown`), `A191`/`A217`/`A224` (`OwnStart` session verification), `A237` (SpringBoard guard).

---

## 5. W2.4 — `fill` Deep Cuts & `type_pin` Keypad Fast-Path

### 5.1 `DEFAULT_FOCUS_DELAY_MS` Calibration (`src/interact/fill.ts`)
- Measure `{0, 50, 100, 150, 200, 350}` ms × 30 trials across 4 cells × 2 platforms (`form-basic`, `form-format`, `rn-field`, masked PIN on Android CLI/daemon & iOS WDA/idb).
- Move focus delay to `DeviceAdapter.focusDelayMs?: number` (fallback `350`, `ADAPTER_SURFACE.focusDelayMs = 'fact'`), set ONLY from measured 0-drop floors (expected 100–150 ms → **−200–250 ms/fill**). Also skip `focusDelayMs` on Android CLI when immediately followed by a post-focus `uiautomator dump` (which already waits ≥ 1,000 ms for idle).

### 5.2 iOS `postFocusReadOf` Skip + `whereTyped` Uniform-`Δy` + Stable Selector Widening
- **`whereTyped` uniform-`Δy` matcher (`src/interact/fill-type.ts`)**: when post-focus read was skipped, compute `shiftY = afterField.rect.y - beforeField.rect.y` (requiring unchanged `x`, `width`, `height`). Match each sibling by exact `inputKey` or shifted `(role, identifier, x, y + shiftY, width, height)` — any unmatched/vanished sibling or shifted sibling taking `missing` still fails closed (`elsewhere` / `unproven`), preserving OTP auto-advance safety!
- **Enable D8 skip on iOS (`src/interact/fill-landing.ts#postFocusReadOf`)**: remove `!f.retypesTail` once `whereTyped` handles `shiftY` — empty `secure === false` fields by stable selector skip the post-focus `/source` read (**−150–600 ms/fill** on iOS!).
- **Widen `soleIdOf` safely (`src/ui-tree/selectors.ts`)**:
  - **CRITICAL TRAP**: Do **NOT** include `label:` or `text:` — on Android, `label = contentDesc ?? text`, so `label:` on an `EditText` without `content-desc` matches the editable value and breaks once typed!
  - Keep `soleIdOf` unchanged (used by `ui-tree/miss.ts`) and add a separate pure `isValueIndependentSelector(target)` accepting conditions where EVERY field is `'id' | 'role'` and at least one is exact `'id'` (e.g. `role:textfield id:email`).
- **Mutation gates (MANDATORY)**: `src/ui-tree/selectors.ts` (floor 95%), `src/interact/fill-landing.ts` (floor 96%), `src/interact/fill-type.ts` (floor 91%), `src/interact/fill-refetch.ts` (floor 98%).
- **ADR amendments**: **ADR 0023** (`whereTyped` uniform `Δy`), **ADR 0028** (iOS skip + `isValueIndependentSelector`).

### 5.3 Post-Clear `uiTree()` Skip — Gated on Post-W2.1/W2.3 Latency
- Skipping the intermediate post-clear `uiTree()` on plain `clear: true, value !== ''` saves 2.3 s on Android CLI, **but** under A104 (`src/interact/fill-verdict.ts#judgeFill`) forces dropping `"cleared N characters first"` on verified fills (no read saw empty) and loses early `clear-twice` detection on read-only fields.
- **Decision gate:** Measure post-W2.1 + W2.3 first! Once Android daemon trees take ~20–40 ms and patched WDA trees take ~40–80 ms, keeping the post-clear read costs only 20–80 ms and preserves 100% of A104 wording and `clear-twice` diagnostics. Only implement this skip if clear-read latency still exceeds 150 ms.

### 5.4 `type_pin` Keypad Fast-Path (`src/flow/engine.ts#runTypePin`, `src/flow/config.ts`)
- **CRITICAL HAZARD (`A105a` / `A118`, `tests/truth/catalog.test.ts`)**: `keypad-shuffle-late` shuffles **1,500 ms AFTER each press**. On fast iOS or Android W2.1 daemon (~25 ms reads), reading digit 2 at +300 ms will NOT have seen the 1,500 ms shuffle yet — naive "digit 1 == digit 2 → fast-tap digits 3–6" would silently tap scrambled keys (`MISMATCH keypad-claim`)!
- **Safe two-tier design**:
  1. **Explicit opt-in (`keypad.static: true` in `averi.yaml` `TypePinSpec`)**: Digit 1 runs full `tapSpec` (settled, keyboard guard, disabled/moved checks) and extracts `padMap: Map<digit, Rect>` for all digits from digit 1's settled tree; digits `2..N` tap directly from `padMap` with `pinKeyDelayMs` pacing (zero extra tree reads! 12 dumps → 2 dumps on Android; 12 reads → 2 reads on iOS).
  2. **Default (`static` omitted / `false`)**: Keep per-digit `tapSpec` (already 5–7× faster automatically on Android once W2.1 lands: 12 reads × 300 ms = ~3.6 s instead of 28–55 s!). Never auto-classify a keypad as static without proving safety past the late-shuffle window.

---

## 6. W2.5 — `stableScreenshot` Cadence & `verify`/`ensure_state` Frame Policy

### 6.1 Decouple General `STABILITY_DELAY_MS` from `captureBaselineFrame` (`src/verify/capture.ts`)
- **Blinking-caret invariant (`docs/bugs/2026-10-06-whole-screen-stability-aliases-a-blinking-caret.md`, `tests/verify/baseline-confirmation.test.ts`)**:
  - `captureBaselineFrame` (`BASELINE_CONFIRMATION_DELAYS_MS = [300, 0, 0, 0]`) is pinned by a 2,640-run simulation grid requiring ≥ 99% refusal overall and 100% refusal on the 0.9–1.1 s caret band (and ≥ 98% under ±25% jitter).
  - **Hard rule:** Keep `BASELINE_PAIR_DELAY_MS = 300` dedicated to `captureBaselineFrame` so `tests/verify/baseline-confirmation.test.ts` stays 100% intact and unweakened!
- **Cadence-aware general `stableScreenshot` (`src/verify/capture.ts#stableScreenshot`)**:
  - For non-baseline captures (`screenshot`, `color`, `ocr`, `screenshot` diff, `ensure_state`, `verify`), replace flat `sleep(300)` after Capture 1 with cadence-aware `Math.max(MIN_CAPTURE_GAP_MS, TARGET_CAPTURE_CADENCE_MS - capture1Ms)` (target `150 ms` cadence / `80 ms` floor — spans 5–9 frames at 60 fps, catching animations/spinners/scrolls while cutting **150–220 ms** off every capture pair: **−35–45% on iOS `screenshot`/`color`/`ocr`**!).
  - **Device validation gate**: Measure animation/spinner/decelerating-scroll false-settle rate on both `emulator-5554` and `averi-lab` simulator (60 trials, 0 false settles on active animations) before merging; update sleep-array unit tests in `tests/verify/capture.test.ts`.

### 6.2 `verify` `finalFrame` Reuse & `ensure_state` Warm Frame Policy
- **`FrameHandOff` in `src/run/verify.ts`**:
  - When `Verifier.assertAll(specs)` (from W1.3) already captured a **whole-screen settled** `TreeFrame` (`settledOver === 'screen'`, `stability === 'settled'`) and `ReadHandOff.currentEpoch()` has NOT changed since (zero actions ran, age ≤ 1 s), reuse that `Frame` (and its `tree` if present) directly in `finalFrame(adapter, { readTree: contract !== undefined })`!
  - Still run `appHealth(adapter, cfg)` strictly after frame selection (D13 invariant).
  - Saves **−2.8 s (Android CLI) / −550 ms (iOS)** on every `verify` call with pixel asserts.
- **`ensure_state` warm single-shot (`src/run/commands.ts#runEnsureState`)**:
  - When `FlowEngine.run` reports `"already active"` (0 actions executed, screen was already steady when `detect` matched), taking 1 `captureShot` instead of a 2-capture + 300 ms settle cuts iOS `ensure-warm` from **~475 ms → ~100 ms (−79%)** (if single-shot fails or app is moving, fall back or keep existing error shape).
  - **ADR 0049 warning (`tests/mcp/tool-surface-budget.test.ts`)**: Do **NOT** add new optional MCP tool parameters (such as `screenshot?: boolean` on `ensure_state` or `settle?: boolean` on `screenshot`) unless you trim equal or greater bytes from `src/mcp/tools.ts` descriptions, move the trimmed detail to `skill/references/tools.md`, and update `tests/mcp/tool-descriptions.test.ts#MOVED` + `tests/docs/tools-arguments.test.ts` in the same PR! Prefer automatic zero-schema optimizations (cadence-aware settle, `FrameHandOff` reuse, warm single-shot) over growing the MCP tool schema.

---

## 7. Wave 2 Definition of Done

- [ ] Every Wave 2 workstream passes `npm run lint`, `npm test`, `npm run mutate` on all touched `scope.json` modules, golden ratchet (`0` new/drifted), and `npm run build && npm run release:smoke` (for W2.1 `assets/`).
- [ ] Full device gates pass: Android `npm run truth:lab` (on `emulator-5554`, with W2.1 daemon parity proven across Compose/Views/RN + ADR 0040 settle trace pinned) and iOS `npm run truth:lab:ios` + `npm run truth:lab:ios:a41`.
- [ ] Final A/B comparison via `scripts/perf/compare.ts` against Wave 0 baselines confirms **≥ 2.0× weighted geometric mean speedup on both Android and iOS (`--tree-source auto`)**, with 0 regressions > 10%.
- [ ] All ADR amendments (0021, 0023, 0028, 0030, 0035, 0040, 0043, 0046, plus new ADR for Android persistent daemon if adopted) committed alongside their code.
