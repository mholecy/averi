# Averi 2× Performance Program — Overview & Agent Playbook

> **Reviewed 2026-12-25:** do not carry these waves out as written. [The review](2026-12-25-perf-2x-review.md) says which
> items are carried as backlog rows, which are measured first and which are dropped.

**Date:** 2026-12-25
**Goal:** Achieve a verified **≥ 2.0× wall-clock speedup** on **both Android and iOS** (including iOS's default `treeSource: 'auto'` / WebDriverAgent) without regressing correctness, fail-closed safety guarantees, golden ratchet parity, or mutation floors.

This document is the master handoff for downstream implementation agents. Execute the waves strictly in order:

1. **[Wave 0 — Harness & Baseline Refresh](2026-12-25-perf-2x-wave-0-harness.md)**: Upgrade `scripts/perf/` to measure `auto`/WDA, cold starts, post-D0 regressions (A107/A125/A230/A41d), `unaccountedMs`, and A/B speedups (`scripts/perf/compare.ts`), then capture fresh pre-optimization baselines on both lab devices.
2. **[Wave 1 — Low-Risk / High-ROI Tactical Wins](2026-12-25-perf-2x-wave-1-tactical.md)**: Pure TypeScript + Swift/Python helper optimizations with minimal risk across Flow/Run/`ReadHandOff` (W1.1), iOS WDA & idb (W1.2), Verify/`assertAll` batching/persistent `VisionOcr` (W1.3), and Interact/Android tactical wins (W1.4). Expected to deliver **1.5×–2.0× on iOS and multi-step flows/verifies**.
3. **[Wave 2 — Structural 2×–5× Wins](2026-12-25-perf-2x-wave-2-structural.md)**: Architectural breakthroughs required to push **single-verb Android** and **deep/short iOS verbs** past 2×: Android persistent `app_process` DEX daemon (W2.1), direct ADB smart-socket client (W2.2), WDA `customActions` per-node XPC fix + `idb xctest` cold-start spike (W2.3), `fill` focus/clear & `type_pin` deep cuts (W2.4), and `stableScreenshot` cadence & `verify`/`ensure_state` frame policy (W2.5).

---

## 1. Where Time Actually Goes (7-Agent Audit Summary)

A 7-agent read-only audit across all 168 TypeScript files (~56.7k LOC) and empirical CPU profiling established four hard facts:

1. **JS / CPU (`src/ui-tree/` + `src/util/user-regex.ts`) is NOT a bottleneck.** Even on 1,500-node stress trees, total tree parse + `draw-order` + `standing` + `selectors` + `screenIdentity` + warm regex IPC takes **< 2–5 ms** against **470–17,600 ms** wall time. Do not spend engineering cycles optimizing `src/ui-tree/` CPU or rewriting in Rust.
2. **Android is Amdahl-bound by `uiautomator dump` (~2,200–2,500 ms/call).** It accounts for 70–95% of `ui_snapshot`, `tap` (5.0 s), `fill` (8.8–12.0 s), `scroll_until` (15.1–17.6 s), and `ensure_state` (3.4–13.8 s). Wave 1 cuts multi-step flows by eliminating redundant dumps, but **reaching 2×+ on single Android verbs requires Wave 2's persistent `app_process` `UiAutomation` daemon (W2.1)** — after which `adb shell input` (`typeText`/`clearText`) and `dragSpeed = 0.45` drags become the next bottlenecks (solved by W2.1's `injectInputEvent` + zero-fling hold-before-lift drags).
3. **iOS (default `auto`/WDA) has two distinct bottlenecks:**
   - **WDA `/source` overhead**: `src/adapters/wda.ts#KEYS_SESSION` leaves XCTest's `waitForIdleTimeout` at default **10 s** (causing +2,980 ms on `ensure-cold`, +602 ms on `fill`, and ~5 s of `/source` in `scroll`); `/source?format=json` fetches 6 unused attributes (**63–84% payload bloat**); and `appium-webdriveragent`'s `fb_tree:` fires an unconditional **`wdCustomActions` XPC IPC on every single node**.
   - **Short-verb sleep floors**: On warm iOS `tap` (470 ms), `screenshot` (487 ms), `color` (601 ms), `ocr` (732 ms), `ensure-warm` (475 ms), and `fill` (1,041–1,643 ms), 60–95% of wall clock is now fixed sleeps (`300 ms` `STABILITY_DELAY_MS`, `300 ms` `settleCadenceMs`, `350 ms` `DEFAULT_FOCUS_DELAY_MS`) and `VisionOcr` per-call process spawn (~155 ms).
4. **Cross-step & multi-assert waste hits BOTH platforms:** 7 concrete `ReadHandOff` gaps (`assertAll` element/rect, `runFill`, `runScrollUntil`, `ensureStateLadder` entry/final `waitFor`, `runWait`, `swipeScreen`), zero frame/OCR sharing across `assertAll` and `verify` `finalFrame`, static 20 s `WipesAhead` gating on cheap prelude rungs, and serial post-leg OCR/PNG in two-platform `verify`.

---

## 2. Wave Dependency Graph & Expected Speedup

```mermaid
flowchart TD
  W0["Wave 0: Harness & Baselines\n(scripts/perf/*, compare.ts)"]
  W1A["W1.2: iOS WDA & idb\n(waitForIdleTimeout=0, excluded_attributes,\nlaunch parallel, idb-helper)"]
  W1B["W1.3-pure: Persistent VisionOcr\n+ pixel-poll + verify micro-wins"]
  W1C["W1.1: Flow, Run & ReadHandOff\n(7 handoff gaps, noWipeBefore,\nverify overlap)"]
  W1D["W1.3-assertAll: Shared snapshot\n& batched OCR in assertAll"]
  W1E["W1.4: Interact & Android Tactical\n(clearText batch, swipeScreen,\nkeyboard dismiss, scroll cadence)"]
  W2A["W2.2: ADB Smart-Socket\n(127.0.0.1:5037)"]
  W2B["W2.1: Android app_process DEX Daemon\n(UiAutomation + injectInputEvent\n+ zero-fling drag + screenshot hash)"]
  W2C["W2.3: WDA customActions Patch\n+ idb xctest Cold-Start Spike"]
  W2D["W2.4: fill Focus/Clear Cuts\n+ type_pin Keypad Fast-Path"]
  W2E["W2.5: stableScreenshot Cadence\n+ verify/ensure Frame Policy"]

  W0 --> W1A & W1B & W1C
  W1C --> W1D & W1E
  W1E --> W2A --> W2B
  W1A --> W2C
  W1E --> W2D
  W1D --> W2E
```

### Target Impact by Wave

| Scenario / Workload | Current Baseline (Approx.) | After Wave 1 | After Wave 2 |
|---|---|---|---|
| **Android `tap`** | ~5.0 s | ~5.0 s *(−2.3 s in flows via W1.1)* | **~0.55–0.70 s (7–9×)** via W2.1 |
| **Android `fill` (3 / 20 chars)** | 8.8 s / 12.0 s | ~8.5 s / ~11.5 s *(clear fill −2–4 s)* | **~1.4–2.0 s / ~3.0–4.5 s (3–5×)** |
| **Android `scroll_until` (3 screens)** | 15.1–17.6 s | ~12–15 s *(−2.7 s on flush probe)* | **~3.0–4.0 s (4–5×)** via W2.1 zero-fling |
| **Android `assert-multi` (4 asserts)** | ~11–14 s | **~3.1 s (3.5–4.5×)** via W1.1+W1.3 | **~0.7–1.0 s (12×+)** |
| **Android `ensure-cold` / `ensure-warm`** | 13.8 s / 3.4 s | ~10–11 s / ~3.3 s *(−15 s on wipe-ahead)* | **~2.5 s / ~0.55 s (5–6×)** |
| **iOS `auto`/WDA `tap` (open / catalog)** | 470 ms / 1,169 ms | ~450 ms / ~800 ms | **~380–450 ms / ~500 ms** |
| **iOS `auto`/WDA `fill`** | 1,643 ms | **~1,000–1,150 ms (1.5×)** via W1.2 | **~550–750 ms (2.2–3.0×)** via W2.3+W2.4 |
| **iOS `auto`/WDA `scroll` (3 screens)** | 6,572 ms | **~3,500–4,500 ms (1.5–1.9×)** | **~2,200–3,000 ms (2.2–3.0×)** via W2.3 |
| **iOS `auto`/WDA `ensure-cold` / `warm`** | 5,928 ms / 499 ms | **~3,000 ms / ~470 ms** | **~2,000 ms / ~120–300 ms (2.5–4×)** |
| **iOS `screenshot` / `color` / `ocr`** | 487 / 613 / 765 ms | ~460 / ~570 / ~620 ms *(multi −50–70%)* | **~280–340 / ~350–420 / ~400–480 ms (~1.7–2×)** |

---

## 3. Non-Negotiable Repo Rules & Engineering Gates

Every implementation PR/loop across all waves MUST follow these binding rules (see `CLAUDE.md` and `docs/release.md`):

1. **Off-device gate (required on every PR):**
   - `npm run lint` (`tsc --noEmit && tsc -p tsconfig.test.json`) — exit 0.
   - `npm test` (`vitest run`) — exit 0, including:
     - `tests/architecture/layering.test.ts` (strict layer boundaries: `mcp → run → flow → interact → verify → ui-tree → adapters`; `interact/` skips `verify/`).
     - `tests/ui-tree/raw-tree-reads.test.ts` (no raw `.uiTree()` calls bypassing `readTreeOrMiss`/`readTreeOrThrow`).
     - `tests/docs/comments.test.ts`, `tests/docs/references.test.ts`, `tests/docs/path-hygiene.test.ts` (update comments above edited code; cite symbols as `path.ts#symbol` with NO line numbers; NO machine-bound paths in `docs/` or `tests/`).
     - `tests/mcp/tool-surface-budget.test.ts`, `tests/mcp/tool-descriptions.test.ts`, `tests/docs/tools-arguments.test.ts` (ADR 0049: `tools/list` budget is fixed at 30,045 bytes — any added schema wording MUST trim elsewhere and update `skill/references/tools.md`).
     - `tests/adapters/typed-text-leak.test.ts` (ADR 0043 A17: typed text MUST always redact to `<typed text>` in error/diagnostics output).
   - **Golden ratchet**: `node --import tsx scripts/differential/golden.ts --corpus tests/fixtures/truth` — **0 new mismatches, 0 strikes, 0 broken** (and `GOLDEN_OCR=require` on macOS whenever `verify/ocr.ts` or `verify/text-parity.ts` changes).
   - **Mutation gate (ADR 0038)**: whenever a PR touches a module listed in `scripts/mutation/scope.json` (or its tests/imports), run `npm run mutate -- --group <group> --force --mutate <changed-files>` and stay at or above every module's `floor`.
   - **Release smoke**: whenever `package.json#files` or build assets change (W2.1), run `npm run build && npm run release:smoke`.
2. **Device gates (A/B measured before merging):**
   - Measure before and after with `scripts/perf/baseline.ts` + `scripts/perf/compare.ts --target 2.0 --fail-on-regression 10`.
   - Android correctness gate: `npm run truth:lab` (on `emulator-5554`, AVD `averi_lab` — **never** start, restart, or wipe an emulator if it is down; stop and report).
   - iOS correctness gate (owner runs outside sandbox on `averi-lab` simulator): `npm run truth:lab:ios` and (for WDA/cadence changes) `npm run truth:lab:ios:a41`. Never touch ports `8100`/`8101` or run `idb kill`.
3. **Never touch release/publish commands:** Do not bump versions, tag, push, or publish unless explicitly following `docs/release.md` at owner request.

---

## 4. Verified Dead Ends (Do NOT Re-Propose)

- **No Rust / no `src/ui-tree/` CPU micro-tuning** (< 2–5 ms total even on 1,500-node trees).
- **No `format=xml` on WDA `/source`** (XML omits `rawIdentifier`, breaking React Native `testID`s; see `src/adapters/wda-source.ts`).
- **No routing iOS `tap`/`swipe`/`screenshot` through WDA** (serial main queue + 2 s `animationCoolOffTimeout` + base64 PNG overhead; `idb` helper is faster and stall-free).
- **No wrapping Android `typeText` in a single `adb shell` script** (D6 proved each `input text` line still forks on-device `/system/bin/input` `app_process`; use W2.1 `injectInputEvent` instead — unlike `clearText`, where batching `input keyevent` DOES collapse spawns).
- **No transparent `uiTree()` cache** (ADR 0030: collapses settle comparisons and certifies stale absences; use explicit `ReadHandOff` only).
- **No parallel Android `dumpsys` alongside `uiautomator dump`** (ADR 0021: `dumpsys` reads ~2 s before the dump's post-idle snapshot).
- **No `averi.yaml` mtime/size cache** (`parseConfig` is ~2.5 ms median; D13 declined).
- **No adopting an already-running WDA on port 8100 across sessions** (ADR 0046 A90/A191: `/status` carries no UDID and session ownership must be verified).
