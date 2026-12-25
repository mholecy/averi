# Wave 1 Implementation Spec: Low-Risk / High-ROI Tactical Performance Wins

**Parent overview:** [2026-12-25-perf-2x-overview.md](2026-12-25-perf-2x-overview.md)
**Prerequisite:** Wave 0 baselines collected ([2026-12-25-perf-2x-wave-0-harness.md](2026-12-25-perf-2x-wave-0-harness.md)).
**Objective:** Land all low-risk, high-ROI TypeScript and helper-layer wins across both platforms, reaching **1.5×–2.0× on iOS and multi-step flows/verifies** while setting up clean seams for Wave 2.

---

## 1. File-Ownership & Parallel Execution Matrix

Wave 1 is structured into **5 conflict-free slices** across **2 stages** so multiple agents can work in parallel without merge collisions:

| Stage | Parallel Tracks (Zero File Overlap) | Owned Production Files |
|---|---|---|
| **Stage 1 (3 Parallel Agents)** | **Track A — W1.2 (iOS WDA & idb)** | `src/adapters/wda.ts`, `src/adapters/auto-tree-source.ts`, `src/adapters/ios.ts`, `src/adapters/ios-foreground.ts`, `src/adapters/idb.ts`, `src/adapters/idb-helper.ts`, `src/adapters/idb-helper-script.ts`, `src/mcp/registry.ts` |
| | **Track B — W1.3-pure (Persistent OCR + Pixel-Poll + Micro-Wins)** | `src/verify/ocr.ts`, `src/verify/text-parity.ts`, `src/verify/pixel-poll.ts`, `src/verify/capture.ts`, `src/verify/eyes.ts`, `src/verify/listed-beside.ts`, `src/verify/region-colours.ts`, `src/verify/ciede2000.ts`, `src/adapters/png-encode.ts`, `scripts/differential/fake-device.ts` |
| | **Track C — W1.1 (Flow, Run & `ReadHandOff`)** | `src/flow/engine.ts`, `src/flow/wipes-ahead.ts`, `src/flow/hold-tracker.ts`, `src/ui-tree/read-handoff.ts`, `src/ui-tree/read-tree.ts`, `src/run/verify.ts`, `src/verify/assert.ts` *(W1.1 `forVerdict` slice)*, `src/interact/scroll.ts` *(`first` param)* |
| **Stage 2 (After Track C Merges — 2 Parallel Agents)** | **Track D — W1.3-assertAll** | `src/verify/assert.ts` *(`assertAll` shared snapshot, batched OCR, `Buffer.equals` before `pixelmatch`)* |
| | **Track E — W1.4 (Interact & Android Tactical)** | `src/adapters/android.ts`, `src/adapters/android-wm.ts`, `src/adapters/types.ts` *(optional `DeviceScreen` orientation)*, `src/interact/swipe.ts`, `src/interact/scroll.ts` *(iOS confirm cadence)*, `src/interact/scroll-rounds.ts`, `src/interact/stroke-plan.ts`, `src/interact/keyboard-in-tree.ts`, `src/interact/keyboard-model.ts`, `src/interact/fill.ts`, `src/interact/fill-facts.ts`, `src/interact/fill-type.ts`, `src/ui-tree/read-tree.ts` *(`treeReadSettles` floor skip)*, `src/flow/engine.ts` *(1-line `lastTree` pass to `dismissKeyboard`)* |

**Shared conflict hotspots avoided by this split:** `src/verify/assert.ts` (Track C → Track D), `src/ui-tree/read-tree.ts` and `src/interact/scroll.ts` and `src/flow/engine.ts` (Track C → Track E).

---

## 2. W1.1 — Flow, Run & `ReadHandOff` (Track C)

### Exact Changes
1. **`ReadHandOff` 7 gaps (`src/ui-tree/read-handoff.ts`, `src/verify/assert.ts`, `src/flow/engine.ts`, `src/interact/scroll.ts`)**:
   - **`ReadHandOff.currentEpoch()`**: expose `this.epoch` so `FlowEngine.ensureStateLadder` detects zero-action prelude rungs.
   - **`Verifier.planElement`**: switch `first: this.handOff` → `first: this.handOff.forVerdict`. Today `take()` clears `this.kept` on assert #2, forcing `ceil(N/2)` dumps for `N` passing element asserts instead of `1` (or `0` after `ensure_state`/`wait:`).
   - **`Verifier.planRect`**: pass `first: this.handOff.forVerdict` to `this.treePoll` (ADR 0030 positive-verdict-only: any miss/mismatch discards `handedOn` and reads fresh).
   - **`FlowEngine.runFill`**: wrap `fillField(...)` in `this.handOff.producing(...)` so the landed post-typing read-back tree hands on to the next step (`fill → fill`, `fill → tap`, `fill → assert`). Keep `dismissKeyboard` outside `producing` (any dismissal tap/back auto-bumps `epoch`).
   - **`FlowEngine.runScrollUntil` & `scroll.ts#scrollUntilVisible`**: wrap `scrollUntilVisible(...)` in `this.handOff.producing(...)`, and add optional `first?: FirstSample` on `ScrollOptions` for round 0 **strictly accepting only an immediate positive visible stop** (`step.do === 'stop' && step.outcome.kind === 'visible'`; any stroke/confirm/miss discards handed state and runs round 0 fresh).
   - **`FlowEngine.ensureStateLadder`**:
     - Entry `detects`: pass `{ first: this.handedFor(state.detect) }` (saves a full read on nested `requires:` and `verify` state+flow chains when `!asksAbsence`).
     - Final `waitFor`: wrap `this.waitFor({ state: name }, ...)` in `this.handOff.producing(...)`.
   - **`FlowEngine.runWait`**: pass `first: this.handedFor(cond)` to `waitFor`/`pollUntil` (positive-only; absence still reads fresh).
2. **`pollTree` non-settle handed-miss pause (`src/ui-tree/read-tree.ts`)**:
   - Add `handedMissPause?: 'settle' | 'none'` to `PollOptions` (default `'settle'`).
   - When `'none'` (detect, wait, element/rect assert, presence probe — any non-settle verdict poll), skip the `pauseAfterRead` sleep after a handed read misses (eliminates 150–465 ms dead sleep before the first fresh read). Keep `'settle'` on `interact/resolve.ts#resolveSettled` to preserve ADR 0029 & ADR 0030's two-snapshot spacing proof.
3. **`ensure_state` ladder waits (`src/flow/engine.ts`, `src/flow/wipes-ahead.ts`)**:
   - **No-op prelude `grace = 0`**: snapshot `handOff.currentEpoch()` before/after `runFlowInner(flow)` in `ensureStateLadder`; when unchanged (e.g. only skipped `optional:` steps), set `grace = 0` instead of `reachRecheckMs` (2,000 ms).
   - **Time-gated `noWipeBefore` deadline (ADR 0033 amendment)**: allow `holdMs: this.reachRecheckMs` on a second look before a **cheap** rung even when a destructive rung sits later in the ladder, recording `noWipeBefore = max(noWipeBefore, secondLookStarted + ensureTimeoutMs)` (pure helper methods on `WipesAhead` accepting `nowMs`, no `monotonicNow()` inside `wipes-ahead.ts`). Before executing ANY `destructive` rung, if `monotonicNow() < noWipeBefore`, poll `detects(state.detect, remaining, { look: 'second look' })` without `holdMs`; if `'yes'`, state is reached with 0 wipes; if unread, throw `UnreadTreeRefusal`. Saves **15–18 s** on cold `[cheap_prelude, wipe_login]` ladders while guaranteeing 0 wipes on slow loading screens.
4. **`FlowEngine` poll cadence & `type_pin` trailing sleep (`src/flow/engine.ts`)**:
   - Default `this.pollMs` from `500` → `opts.pollMs ?? adapter.settleCadenceMs ?? 300` (keep `acting.pollMs` unset unless `opts.pollMs` was given, per ADR 0040; keep `fillField` `valuePollMs` explicitly at `opts.pollMs ?? DEFAULT_VALUE_POLL_MS` so RN-on-WDA's 5-round window does not shrink).
   - In `FlowEngine.runTypePin` (non-keypad branch): skip `await sleep(this.pinKeyDelayMs)` after the very last digit of the last round (−300 ms).
5. **`verify` per-leg overlap (`src/run/verify.ts`)**:
   - Start `final.frame?.shot.png()` immediately after `finalFrame(...)` resolves and BEFORE awaiting `appHealth(adapter, cfg)` (overlaps host zlib encode with device health check while preserving `appHealth`'s post-frame ordering).
   - Run `paritySection` (`rect`, `color`, `text`) concurrently via `Promise.all` (preserving `[rect, color, text]` output order), and kick off per-leg `text` OCR inside `runOne` as soon as each leg finishes `finalFrame` so iOS OCR doesn't wait behind Android!

### Tests, Mutation, ADRs & Gates
- **Mutation gate (MANDATORY)**: `src/flow/wipes-ahead.ts` is in `scripts/mutation/scope.json` (group `core`, **floor 98%**). Run `npm run mutate -- --group core --force --mutate src/flow/wipes-ahead.ts`.
- **Tests to update**: `tests/verify/assert-handoff.test.ts` (update 3/4-assert `reads` count to `1` under `forVerdict`; remove `rect` from `neverTaking` and spy on both `take` and `forVerdict.take`), `tests/flow/read-handoff.test.ts`, `tests/flow/bare-tree-ladder.test.ts` (verify cheap runs at 2 s hold AND destructive still waits until `noWipeBefore`), `tests/flow/wipes-ahead.test.ts`, `tests/ui-tree/read-tree.test.ts`, `tests/flow/engine.test.ts`, `tests/run/verify.test.ts`.
- **ADR amendments**: **ADR 0030** (new `forVerdict` consumers, new producers, non-settle handed-miss pause) and **ADR 0033** (time-gated `noWipeBefore` replacing static `WipesAhead` hold block).
- **Golden ratchet**: expect 0 changed.
- **Device gates**: Android `npm run truth:lab` + `baseline.ts` (`ensure-cold`, `ensure-warm`, `verify-flow`, `assert-multi`); iOS `npm run truth:lab:ios` + `baseline.ts`.

---

## 3. W1.2 — iOS WDA & idb Quick Wins (Track A)

### Exact Changes
1. **WDA `waitForIdleTimeout: 0` (`src/adapters/wda.ts#KEYS_SESSION`)**:
   - Add `waitForIdleTimeout: 0` inside `KEYS_SESSION.capabilities.alwaysMatch` (verified wired in `appium-webdriveragent@16.1.7` `FBSessionCommands.m`). Eliminates XCTest's 10 s quiescence block on animating/post-launch/keyboard-up `/source` calls (**−1.5–2.8 s** `ensure-cold`, **−300–550 ms** `fill`, **−1.5–3.0 s** `scroll`).
2. **WDA `/source` `excluded_attributes` (`src/adapters/wda.ts#WdaServer.sourceAttempt`, `#quickSourceIfUp`)**:
   - Extract `WDA_SOURCE_EXCLUDED_ATTRIBUTES = 'frame,nativeFrame,focused,nativeAccessibilityElement,minValue,maxValue'` and `WDA_SOURCE_ROUTE = '/source?format=json&excluded_attributes=' + WDA_SOURCE_EXCLUDED_ATTRIBUTES`.
   - Verified: `src/adapters/wda-source.ts#WdaElement` and `ios-system-alert.ts` read NONE of those 6 attributes; cuts JSON payload **63–84%** with zero WDA patch.
   - Add kill switch `AVERI_WDA_FULL_SOURCE=1` falling back to `'/source?format=json'` (cover both branches in `tests/adapters/wda.test.ts` to keep mutation score ≥ 86%).
3. **Faster WDA readiness & foreground polling**:
   - `src/adapters/wda.ts#POLL_INTERVAL_MS`: `500` → `100` (−200–400 ms on cold WDA start).
   - `src/adapters/ios-foreground.ts#FOREGROUND_POLL_MS`: `200` → `75` (`3000 / 75 = 40` exact; −60–100 ms on cold launches & deep links).
4. **`AutoTreeSource.settleCadenceMs` pre-choice fix (`src/adapters/auto-tree-source.ts`)**:
   - When `this.chosen === undefined`, return `this.wda.settleCadenceMs` if both `this.wda.settleCadenceMs` and `this.idb.settleCadenceMs` are defined and equal (`300`), else `undefined`. Fixes the 500 ms cold-start bug (−200 ms on first cold `auto` `tap`/`fill`).
5. **`IosAdapter.launch` parallel `clearAppData ∥ prepareForOpen` + cached container (`src/adapters/ios.ts`)**:
   - On `clearState: true`, run `Promise.all([this.clearAppData(bundleId), this.prepareForOpen(...)])` before `simctl launch` (−250–330 ms).
   - Cache `get_app_container` per `bundleId` in `dataContainerCache` (evict on `ENOENT` in `resetDataContainer` and retry once; clear cache in `IosAdapter.install`).
6. **`IosAdapter.clearText` single `key-sequence` (`src/adapters/ios.ts`)**:
   - Merge the 2 sequential `idb ui key-sequence` calls (`42`×N then `76`×N) into 1 call `['key-sequence', ...Array(count).fill('42'), ...Array(count).fill('76')]` (−95–115 ms).
7. **`IdbHelper` upgrades (`src/adapters/idb.ts`, `idb-helper.ts`, `idb-helper-script.ts`, `src/mcp/registry.ts`)**:
   - Add `['describe', '--json']` to `READ_ARGV` so `viewport()` uses the warm helper instead of cold Python CLI (−100–180 ms on first viewport).
   - Add `IdbHelper.warm()` called eagerly when `mcp/registry.ts#iosAdapterFor` builds an `IosAdapter` (unless `AVERI_IDB_HELPER=off`), so Python finishes importing before the first verb arrives.
   - In `IDB_HELPER_SCRIPT`: keep ONE persistent `asyncio` event loop and cached `GrpcClient` per `(udid, companion)` for the allowlisted verbs (falling back to `gen_main` on unknown argv or channel error, kill switch `AVERI_IDB_HELPER_DIRECT=off`), saving ~15 ms/idb call.
   - Add single-call companion-side `hid:50` RN split (`text[0]` + `HIDDelay(0.05)` + `text[1:]` in one `hid()` stream) used by `IosAdapter.typeText` when `dropsTail` is active and helper is warm (falls back to 2-call + `FIRST_KEY_ALONE_MS` on CLI; −90 ms/RN fill).
   - Add raw binary pipe on fd 4 for `screenshot -` stdout bytes (metadata JSON stays on fd 3 with `stdoutLen`; keep base64 fallback for fakes/older protocol), eliminating base64 encode/decode GC pressure on 300–600 KB PNGs.

### Tests, Mutation, ADRs & Gates
- **Mutation gate (MANDATORY)**: `src/adapters/wda.ts` is in `scripts/mutation/scope.json` (group `wda`, **floor 86%**). Run `npm run mutate -- --group wda --force --mutate src/adapters/wda.ts`.
- **Tests to update**: `tests/adapters/wda.test.ts`, `tests/adapters/wda-tree-source.test.ts`, `tests/adapters/wda-clock.test.ts`, `tests/adapters/ios-foreground.test.ts`, `tests/adapters/auto-tree-source.test.ts`, `tests/adapters/ios.test.ts`, `tests/adapters/idb-helper.test.ts`, `tests/adapters/idb-helper-contract.test.ts`.
- **ADR amendments**: **ADR 0023** (D25 helper `hid:50`), **ADR 0032** (eager helper, `describe --json`, persistent `GrpcClient`, fd 4 binary framing), **ADR 0040** (`AutoTreeSource` pre-choice 300 ms), **ADR 0046** (`waitForIdleTimeout: 0`, `excluded_attributes`), **ADR 0047** (`clearAppData ∥ prepareForOpen` + cached container).
- **Device gates (CRITICAL)**: Owner runs `npm run truth:lab:ios:a41` (`a41-probe --mode cadence` 60 trials MUST confirm **0 wrong settles** at 300 ms with `waitForIdleTimeout: 0`!) + full `npm run truth:lab:ios` + `baseline.ts` (`--tree-source auto` native & RN).
- **Kill switches**: `AVERI_IDB_HELPER=off`, `AVERI_IDB_HELPER_DIRECT=off`, `AVERI_WDA_FULL_SOURCE=1`.

---

## 4. W1.3 — Verify, `assertAll` Batching & Persistent `VisionOcr` (Tracks B & D)

### Track B (`W1.3-pure` — Stage 1)
1. **Persistent Swift `VisionOcr` helper + raw RGBA crops + parallel regions (`src/verify/ocr.ts`, `src/verify/text-parity.ts`, `scripts/differential/fake-device.ts`)**:
   - Extend `RECOGNIZER_SWIFT` with `--serve` (newline-delimited JSON stdin/stdout loop, exiting cleanly on EOF) while keeping one-shot mode for `AVERI_OCR_HELPER=off` and injected custom `exec` in unit tests.
   - Support raw cropped RGBA input (`CGImage` via `CGDataProvider` + `CGColorSpaceCreateDeviceRGB` + `CGImageAlphaInfo.noneSkipLast`), exposed via optional `OcrEngine.recognizeRaw?(image: RgbaImage, regions: OcrRegion[])`. In `text-parity.ts#measureOcrAssert` and `#measureTextLeg`, call `recognizeRaw(frame.image, regions)` when available — **eliminates full-screen Android `encodePng` (18–87 ms) and Swift `NSImage` PNG decode (15–30 ms)!**
   - Parallelize multi-region recognition in Swift via `DispatchQueue.concurrentPerform` (each iteration owns its `VNRecognizeTextRequest` and `VNImageRequestHandler`).
   - Add per-`Shot` `WeakMap<Shot, Map<string, Promise<OcrRegionResult>>>` cache, unref'd child + `process.once('exit')` cleanup, and kill switch `AVERI_OCR_HELPER=off`.
   - Set `process.env.AVERI_OCR_HELPER = 'off'` inside `scripts/differential/fake-device.ts#installFakeDevice()` (beside `AVERI_IDB_HELPER = 'off'`) since `fake-device.ts` refuses `child_process.spawn`.
   - Keep `src/verify/ocr.ts` as the sole `verify/` importer of `adapters/exec.ts` (preserving `tests/architecture/layering.test.ts`).
2. **Bracketed `frame1` reuse & status-band diff mask (`src/verify/pixel-poll.ts`, `src/verify/capture.ts`)**:
   - In `pixel-poll.ts#pollPixels`: when round 1's `captureFrame` settles over `'region'`, remember `{ rect, frame }` on `PixelPollMemory`. On round 2, if `tree2` confirms `sameRect(previous, rect)` AND `overElement` is still clear, `frame1` is already bracketed between `tree1` and `tree2` — measure `frame1` directly without taking 2 extra screenshots + 300 ms! (If `rect` moved, discard `frame1` and capture fresh.)
   - In `capture.ts#stableScreenshot`: for `region`-bearing captures (NEVER `captureBaselineFrame`), if whole-screen `equals` fails, check whether all rows **below the device's `statusBand`** are byte-identical; if so, treat as `settledOver: 'screen'` (avoids a ticking clock forcing a 2nd `uiTree()` read!).
3. **Zero-risk verify micro-wins**:
   - `src/verify/eyes.ts#eyesOn`: memoize `look(tree)` in a `WeakMap<UiNode, Promise<...>>` so calling both `order()` and `fully()` on the same `UiNode` tree in one `scroll_until` round captures only 1 screenshot instead of 2 (−85–175 ms).
   - `src/verify/listed-beside.ts#judgeLink`: make `under` lazy (`const under = () => ...`) so `commonestApart` does not scan pixels on passing RN links.
   - `src/verify/region-colours.ts#nearCount`, `#commonestApart`: hoist `const refLab = srgbToLab(...ref)` outside the loops.
   - `src/verify/ciede2000.ts#srgbToLab`: precompute a 256-entry `Float64Array` linearization LUT (bit-identical output, removes 3 `Math.pow` calls/pixel).
   - `src/adapters/png-encode.ts#changesInRow`: pass `noisy` threshold and early-exit both `changes > noisy` (return `true`) and `changes + (width - 1 - x) <= noisy` (return `false`).

### Track D (`W1.3-assertAll` — Stage 2, after Track C merges)
1. **`Verifier.assertAll` shared first-pass snapshot + batched OCR (`src/verify/assert.ts`)**:
   - When `specs.length > 1` with ≥ 2 pixel asserts (`color` / `ocr`), take **1** shared tree (reusing `handOff.forVerdict` if present, inside `handOff.producing`) and **1** whole-screen settled `captureFrame(adapter, { tree })`.
   - Pre-screen `overElement` across all clear pixel specs; batch all clear `ocr` specs' `OcrRegion[]` into **ONE** `engine.recognizeRaw` / `recognize` call.
   - **Positive-verdict-only rule (ADR 0030)**: lock in every **PASS** result; any spec that fails, misses, is covered, or hits an unsettled frame falls back untouched to its normal `this.assert(spec)` polling loop (preserving exact timeouts, region-only retries, and fail-closed wording).
   - Never include `absent` or baseline-creating `screenshot` specs in the shared frame.
2. **`Verifier.screenshotVerdict` native `Buffer.equals` fast path (`src/verify/assert.ts`)**:
   - Before calling `pixelmatch(aSlice, bSlice, ...)`, check `if (aSlice.equals(bSlice))` → `diffPixels = 0` (preserving `iosBandRows` slice offset `from`; saves 20–40 ms on identical baselines).

### Tests, Mutation, ADRs & Gates
- **Mutation scope**: No W1.3 files are in `scripts/mutation/scope.json`.
- **Tests**: update/add in `tests/verify/ocr.test.ts` (macOS integration test pinning raw RGBA + `--serve` + `concurrentPerform` parity against PNG one-shot), `tests/verify/assert-batch.test.ts`, `tests/verify/pixel-poll-clock.test.ts`, `tests/verify/eyes.test.ts`, `tests/verify/ciede2000.test.ts`, `tests/verify/shot.test.ts`.
- **Golden ratchet**: MUST run `GOLDEN_OCR=require node --import tsx scripts/differential/golden.ts --corpus tests/fixtures/truth` on macOS — **0 changed OCR rows**.
- **ADR amendments**: **ADR 0030** (`assertAll` positive-verdict shared frame), **ADR 0035** (`VisionOcr.recognizeRaw`).
- **Kill switch**: `AVERI_OCR_HELPER=off`.

---

## 5. W1.4 — Interact & Android Tactical Wins (Track E — Stage 2, after Track C merges)

### Exact Changes
1. **Android `clearText` batched `input keyevent` (`src/adapters/android.ts#clearText`)**:
   - Collapse `1 + 2N` sequential `adb shell input keyevent` calls into **2** batched calls (chunked at e.g. 64 keycodes for huge `count`): `['input', 'keyevent', '123', ...Array(count).fill('67')]` then `['input', 'keyevent', ...Array(count).fill('112')]`. Saves **2.0–4.0 s** on 15–20 char clears (D6 already verified 0 keys lost in 60 trials on API 33).
2. **Android `viewport()` parallel `wm size` ∥ `systemBands()` (`src/adapters/android.ts#viewport`)**:
   - Replace serial awaits with `Promise.all([this.viewportMemo.get(opts), this.systemBands(opts?.fresh === true)])` (−25–35 ms on cold/fresh viewport).
3. **`swipeScreen` orientation without 2.3 s `uiTree()` (`src/adapters/android-wm.ts`, `src/adapters/android.ts`, `src/adapters/types.ts`, `src/interact/swipe.ts`)**:
   - Export `parseDisplayOrientation(dump)` in `android-wm.ts` reading `DisplayFrames w=(\d+) h=(\d+) r=(\d+)` (already parsed from `dumpsys window displays`, ~25 ms).
   - Expose optional `orientedSize?: { width: number; height: number }` on `DeviceScreen` (returned by `viewport({ fresh: true })` or a light orientation read) so `interact/swipe.ts#swipeScreen` uses `orientedSize` directly without calling `readTreeOrMiss(adapter)` (keeping `readTreeOrMiss` as fallback when `orientedSize` is undefined). Saves **~2.25 s (−83%)** on every Android directional `swipe`.
4. **Android `afterProbe` keeps `readSettles` (`src/interact/scroll-rounds.ts#round`)**:
   - On Android (`treeReadSettles === true`), a flush probe/reveal that lands on a clean stop already waited `waitForIdle(1000)` inside the dump; remove `!afterProbe` from the `readSettles` check so it does not pay an extra 400 ms sleep + 2.3 s confirming dump (**−2.7 s** on moving Android `fully: true` flush checks).
5. **Skip `SETTLE_FLOOR_MS = 150` when `adapter.treeReadSettles === true` (`src/ui-tree/read-tree.ts#pauseAfterRead` / `#pollTree`)**:
   - Two `uiautomator dump`s are already ≥ 1,000 ms apart via `waitForIdle(1000)`; skip the 150 ms floor sleep when `adapter.treeReadSettles === true` (−150 ms per multi-read Android poll; automatically re-engages 150 ms floor in Wave 2 when the daemon turns `treeReadSettles` off!).
6. **`inTreeModel.dismiss` tree reuse & idb short-circuit + 1-read covered guard (`src/interact/keyboard-in-tree.ts`, `src/interact/keyboard-model.ts`, `src/interact/fill.ts`, `src/interact/fill-facts.ts`, `src/flow/engine.ts`)**:
   - Carry the landed post-typing `UiNode` on `FillResult` (`lastTree?: UiNode`) and pass it to `dismissKeyboard` via `DismissOptions.tree`.
   - In `inTreeModel.dismiss`: short-circuit immediately on `idb` (`treeSource === 'idb'` / `topLayerOnly === 'idb'` — idb never marks `KEYBOARD_ROLE`, so its read was a 100% wasted no-op), and reuse `opts.tree` when present instead of re-reading WDA `/source` (**−150–500 ms** on every iOS `fill { dismissKeyboard: true }`).
   - In `inTreeModel.guard` / `confirmHidden`: when the 2nd look / confirmation check still sees the keyboard covering the target on read 1, don't pay a 2nd settle read just to prove it's still covered — only take the 2nd settle read once clear to tap (**−500–1,200 ms** on covered iOS taps).
7. **`fill-type.ts#pollValue` `pauseAfterRead` + `on-return` early steady-tail (`src/interact/fill-type.ts`)**:
   - Use `pauseAfterRead(pollMs, readMs)` instead of raw `sleep(pollMs)` (saves **1.0–1.4 s** on Android retries/mismatches).
   - On `typingDelivery === 'on-return'` (iOS only — NEVER Android `may-arrive-late`!), trigger tail retype after **2 steady equal reads** (spaced by `150–200 ms`) instead of burning all 5 × 400–500 ms rounds (cuts iOS RN 1st-fill D24 learning run from **~5.0 s → ~2.5 s**).
8. **iOS `scroll_until` `PACED` re-tuning & `pauseAfterRead` confirm settle (`src/interact/stroke-plan.ts`, `src/interact/scroll.ts`)**:
   - Device-sweep idb `PACED.ptPerS` (currently `349 pt/s` → 1,502 ms/stroke) across `{500, 600, 700, 800} pt/s` on SwiftUI `form-picker` & UIKit lists verifying ≥ 1 overlapping anchor row and 0 unintended taps (target ~650–750 pt/s, saving **−2.1–2.4 s** on 3-screen idb scroll).
   - In `scroll.ts#scrollUntilVisible`: on iOS confirming reads (`confirm` step), use `pauseAfterRead(settleMs, lastReadMs)` instead of an unconditional `sleep(400)` on top of a slow WDA `/source` read (−0.8–1.2 s on WDA scroll).

### Tests, Mutation, ADRs & Gates
- **Mutation gates (MANDATORY)**:
  - `src/interact/fill-type.ts` (group `interact`, **floor 91%**) — run `npm run mutate -- --group interact --force --mutate src/interact/fill-type.ts`.
  - `src/interact/flush-check.ts` (group `interact`, **floor 94%**) if touched.
- **Golden ratchet**: Note that changing `PACED.ptPerS` changes `--duration` in ~63 idb scroll golden checks (just like D20 did). Isolate `PACED` re-tuning in its own sub-PR with device measurement evidence and intentional golden update, keeping all other W1.4 changes at **0 golden diffs**!
- **ADR amendments**: **ADR 0018** (Decision 4 `PACED` re-tune), **ADR 0021** (`afterProbe` `readSettles` & iOS confirm cadence), **ADR 0022** (`inTreeModel.dismiss` tree reuse & idb short-circuit), **ADR 0023** (`on-return` 2-read steady-tail trigger), **ADR 0029** (skip `SETTLE_FLOOR_MS` when `treeReadSettles`).
- **Device gates**: Android `npm run truth:lab` (verify batched `clearText` on `form-format`/`form-prefilled`, `afterProbe` on `carousel`/`visibility`, `swipeScreen` in portrait & landscape); iOS `npm run truth:lab:ios` (verify `dismissKeyboard`, RN 1st-fill tail retype, `PACED` scroll on `form-picker`).

---

## 6. Wave 1 Definition of Done

- [ ] All 5 tracks merged in stage order (Stage 1: A, B, C → Stage 2: D, E), each passing `npm run lint`, `npm test`, relevant `npm run mutate` floors, golden ratchet, and device truth suites (`truth:lab` / `truth:lab:ios`).
- [ ] Re-run Wave 0 baseline suite on both Android and iOS and verify with `scripts/perf/compare.ts` (0 regressions > 10%, documented Wave 1 speedup vs Wave 0).
- [ ] Record Wave 1 A/B numbers in `docs/plans/2026-10-30-performance-backlog.md` (or a dedicated Wave 1 ledger) before starting Wave 2.
