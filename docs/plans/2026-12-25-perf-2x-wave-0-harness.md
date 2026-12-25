# Wave 0 Implementation Spec: Performance Harness & Baseline Refresh

**Parent overview:** [2026-12-25-perf-2x-overview.md](2026-12-25-perf-2x-overview.md)
**Objective:** Make `scripts/perf/` measure Averi's real post-v1.1.0 defaults (`auto`/WDA on iOS, cold WDA bring-up, post-D0 regressions A107/A125/A230/A41d, multi-assert & multi-step flows), expose unaccounted/spawn time, add an automated A/B comparator (`scripts/perf/compare.ts`), and capture clean pre-optimization baselines on Android and iOS **before any `src/` optimization lands**.

---

## 1. Current `scripts/perf/` Inventory & Compatibility Constraints

### Existing Files
- `scripts/perf/baseline.ts` — CLI runner driving MCP tools via `session.ts#averiServer` + `instrument.ts#installRecorder`.
- `scripts/perf/session.ts` — `commitOf`, `AveriServer`, `averiServer` (already accepts `IosTreeSourceSetting` `'auto' | 'idb' | 'wda'`!).
- `scripts/perf/instrument.ts` — `Recorder`, `classify`, `recordingExecFile`, `recordHelperCalls`, `recordingFetch`, `recordingSetTimeout`, `installRecorder`.
- `scripts/perf/stats.ts` — `busyMs`, `median`, `measure`, `summarize`, `breakdown`, D26/D26b stall helpers (`scenarioStalls`, `overallStalls`).
- `scripts/perf/report.ts` — `fmtMs`, `fmtSpread`, `stallLine`, `stallLines`, `stallCells`, `reportTable`.
- `scripts/perf/stalls.ts` — `ResultsJson`, `stallReport`.
- `scripts/perf/a41.ts`, `a41-probe.ts`, `a41-settle.ts`, `a41-report.ts` — A41 iOS probe & cadence replay.
- `scripts/perf/keyboard-rounds.ts` — A225 Android keyboard sampler.

### Backward-Compatibility Invariant
- `scripts/truth/batch/lab-a41-ios.ts` and `tests/truth/batch/lab-a41-ios.test.ts` pin exact CLI calls:
  `scripts/perf/baseline.ts --platform ios --device <udid> --tree-source idb|wda --repeat 8 --scenarios tree,tap,fill,scroll,ensure-cold,ensure-warm --out <file>`.
- This exact CLI contract MUST remain 100% backward-compatible.

---

## 2. Workstream W0.1 — `scripts/perf/baseline.ts` Upgrades

### 2.1 Support `--tree-source auto` and Make It the iOS Default
- Replace `IosTreeSourceKind` import with `DEFAULT_IOS_TREE_SOURCE`, `IOS_TREE_SOURCE_SETTINGS`, and `IosTreeSourceSetting` from `src/adapters/ios-node.ts`.
- Default `treeSource` to `DEFAULT_IOS_TREE_SOURCE` (`'auto'`, ADR 0046) instead of `'idb'`.
- Validate `--tree-source` against `IOS_TREE_SOURCE_SETTINGS` (`auto`, `idb`, `wda`).
- **Auto-fallback telemetry**: When `platform === 'ios' && treeSource === 'auto'`, scan scenario replies for `read through idb: WebDriverAgent did not come up` (from `src/adapters/auto-tree-source.ts#idbFallbackNote`). Emit a loud stderr warning and write `meta.autoFallback: boolean` into the JSON output so a broken WDA start can never silently masquerade as a WDA/`auto` baseline.

### 2.2 Fix `call()` Helper for `verify` & Timing Order in `runOnce`
- `src/mcp/tools.ts` `verify` takes `platforms: [platform]`, NOT `platform: platform`. Update `call`:
  ```ts
  const call = (tool: string, args: Record<string, unknown>) =>
    server.call(
      tool,
      tool === 'verify' ? { platforms: [platform], configPath, ...args } : { platform, configPath, ...args },
    );
  ```
- In `runOnce`, capture `const t0 = performance.now(); recorder.begin(); ... const window = recorder.end(); const wallMs = performance.now() - t0;` so pending intervals closed inside `recorder.end()` never exceed `wallMs`.

### 2.3 Extend `Scenario` Interface & Add Verified Scenarios
Extend `Scenario` with two optional fields:
- `treeSources?: readonly IosTreeSourceSetting[]` — iOS-only filter (checked in `runsHere`).
- `freshServer?: true` — marks cold-server scenarios run in a post-warm loop AFTER closing the shared `averiServer` and draining `wdaPort`.

Add these **verified** scenarios (all cell IDs, element testIDs, and values verified against `fixtures/apps/cells/*.json` and `tests/fixtures/truth/`):

| Scenario ID | App | Platforms / Tree Sources | Setup | Tool & Exact Verified Args | `ok(reply)` Predicate | What It Measures |
|---|---|---|---|---|---|---|
| `launch` | `native` | both | `'stopped'` | `launch_app`, `{}` | `!isError(r) && r.startsWith('Launched ')` | Cold `launch_app` (Android `am start -W`; iOS `defaults write` + `simctl launch` + `awaitForeground`, A41d). |
| `fill-clear-text` | `native` | both | `{ cell: 'form-prefilled' }` | `type_text`, `{ selector: 'text:"jan.stastny@example.com"', text: 'new@example.com', clear: true }` | `claimsDone` | Post-D0 **A107**: non-sole-`id` selector + `clear: true` extra post-focus tree read + `clearText` + read-back. |
| `fill-kbd-up` | `native` | both | `{ cell: 'form-keyboard' }` | `type_text`, `{ selector: id('form-keyboard', 'reference'), text: 'INV-42' }` | `claimsDone` | `form-keyboard` launches focused on `postcode` (keyboard UP). Measures keyboard-up `state()` + `panels()` (A169) without dismissal. |
| `fill-kbd-covered` | `native` | Android; iOS `['auto', 'wda']` | `{ cell: 'form-keyboard' }` | `type_text`, `{ selector: id('form-keyboard', 'vs'), text: '4201' }` | `claimsDone` | Target `vs` sits under the keyboard; exercises Android A169 panels-seeded witness + `back` + re-settle, and iOS WDA `keyboardDismiss` + second look. |
| `assert-multi` | `native` | both | `{ cell: 'open' }` | `assert`, `{ asserts: [{ element: { id: labId('open', 'A') } }, { element: { id: labId('open', 'B') } }, { element: { id: labId('open', 'A') }, color: { expected: '#E53935' } }, { element: { id: labId('open', 'B') }, color: { expected: '#1E88E5' } }] }` | `!isError(r) && r.startsWith('All 4 asserts passed')` | Exposes `assertAll` redundant trees & capture pairs (do NOT use `replies.ts#allPassed`, which hardcodes `All 1 asserts passed`). |
| `verify-flow` | `native` | both | `{ cell: 'form-basic' }` | `verify`, `{ flow: 'fill_basic_name', asserts: [{ element: { id: labId('form-basic', 'name') }, text: 'Jan' }, { element: { id: labId('form-basic', 'submit') } }] }` | `!isError(r) && /^flow fill_basic_name: done$/m.test(r) && /^All 2 asserts passed$/m.test(r)` | Full `verify` pipeline: `FlowEngine` → `Verifier` → `appHealth` → `finalFrame`. |
| `scroll-fully` | `native` | both | `{ cell: 'scroll-bounded' }` | `scroll_until`, `{ selector: id('scroll-bounded', 'O'), direction: 'down', fully: true, timeoutMs: SCROLL_TIMEOUT_MS }` | `claimsVisible` | `O` starts `outside-scroll-view` inside `lower`; exercises `fully: true` flush-check & `eyesOn` (note: on iOS `idb`, `lower` clip is absent so `O` stops at 0 swipes). |
| `rn-tap-wrapper` | `react-native` | both | `{ cell: 'rn-wrapper' }` | `tap`, `{ selector: id('rn-wrapper', 'H') }` | `claimsTap` | Post-D0 **A230**: `H` beside `H.slot` triggers `listed-beside` + `eyesOn` (Android) / `frame-shown` (WDA). |
| `rn-scroll-row` | `react-native` | both | `{ cell: 'rn-row' }` | `scroll_until`, `{ selector: id('rn-row', 'T'), direction: 'down', fully: true, timeoutMs: SCROLL_TIMEOUT_MS }` | `claimsVisible` | Post-D0 **A230**: 32-tall row `T` beside 44-tall link exercises `listed-beside` + `eyesOn` inside `scroll_until`. |
| `wda-cold` | `native` | iOS `['auto', 'wda']`, `freshServer: true` | `{ cell: 'open' }` | `ui_snapshot`, `{}` | `answered` | Measures cached-build cold WDA bring-up (`claimFree` → `spawn xcodebuild` → `/status` poll → `POST /session` → `/source`) on a fresh server per repeat, draining port `8120` between repeats. |

**Note on `pin-keypad` on iOS:** `fixtures/apps/cells/keypad.json` currently sets `"platforms": ["android"]` and `fixtures/apps/ios/AveriLab/` has no `Keypad.swift`. Keep `pin-keypad` / `pin-keypad-twice` Android-only in Wave 0 (or add an iOS-capable `tap-flow-6` on `open` tapping `A, B, C, D, A, B` via `run_flow` to measure 6-step settle loops on iOS without rebuilding the lab app).

### 2.4 Temp `averi.yaml` Updates in `baseline.ts`
Add to the generated `averi.yaml` JSON:
- `app.ios.keyboardDismiss: [{ tap: { text: 'Transfer details' } }]` **only when `treeSource !== 'idb'`** (`src/flow/config.ts#inertKeyboardDismissNote` warns if set under `idb`).
- `flows.fill_basic_name`: `{ steps: [{ fill: { id: labId('form-basic', 'name'), value: 'Jan' } }] }`.

### 2.5 Cold-Server Execution Loop
1. Run `warmScenarios = scenarios.filter((s) => !s.freshServer)` interleaved over `1..repeat` on the shared `averiServer`.
2. If `coldScenarios = scenarios.filter((s) => s.freshServer)` is non-empty:
   - Close the shared server first (`await close()`) so port `wdaPort` is drained.
   - For each repeat `1..repeat` and each `s` in `coldScenarios`: spin up a fresh `averiServer({ treeSource, driver: 'perf-baseline-cold', wdaPort })`, run `select_device` and `setUp(s.setup)` outside the window, measure `s.tool` inside the window, and `await fresh.close()` in `finally`.

---

## 3. Workstream W0.2 — `instrument.ts`, `stats.ts`, `report.ts`

### 3.1 `unaccountedMs` Without Double-Counting Overlaps (`scripts/perf/stats.ts`)
Never subtract `deviceBusyMs + sleptMs + hostMs` individually — calls and sleeps overlap! Use a single interval union in `stats.ts#measure`:
```ts
const accountedIoMs = busyMs([...window.calls, ...window.sleeps]);
const unaccountedMs = Math.max(0, wallMs - accountedIoMs - cpuMs);
```
- Add `unaccountedMs: number` to `Measured`, `unaccountedMs?: Spread` to `Summary`, and `'unaccountedMs'` to `NUMBERS`.
- Render `unacc ms` in `scripts/perf/report.ts#reportTable` right after `cpu ms` (falling back to `'—'` when `undefined` on older JSON files).

### 3.2 Instrumenting `child_process.spawn` & Lifecycle Phases (`scripts/perf/instrument.ts`)
Both `src/adapters/wda.ts#defaultSpawn` and `src/adapters/idb-helper.ts` resolve `node:child_process#spawn` via live ESM bindings / constructor capture after `installRecorder()` calls `syncBuiltinESMExports()`.

**Critical rule:** Long-running server spawns (`xcodebuild test-without-building`, persistent `python` `IdbHelper`) stay alive past the tool window — **NEVER** put them in `window.calls` (doing so would inflate `deviceCalls` and stretch `busyMs` across the entire window). Instead add two optional arrays on `stats.ts#Window` (omitted when empty so existing tests and JSONs stay clean):
- `spawns?: SpawnEvent[]` (`{ kind: 'wda-server' | 'idb-helper' | 'host', label, startMs, pid?, exitedMs?, exitCode? }`), populated by `recordingSpawn(cp.spawn, rec)` and `classifySpawn(cmd, args)`. Attach `child.once('exit'|'error', ...)` only when a window is open, and never interfere with `child.unref()`.
- `phases?: PhaseSpan[]` (`{ kind: 'wda-ensure' | 'idb-helper-start', startMs, endMs, ok, pending? }`), never added to `busyMs`/`deviceMs`/`unaccountedMs` (phases wrap calls/sleeps already recorded).
  - Recommended wiring (zero overhead when unobserved, identical to `src/adapters/idb.ts#IDB_HELPER_CALL_START`): export `WDA_ENSURE_START`/`WDA_ENSURE_END` (`node:diagnostics_channel`) in `src/adapters/wda.ts#WdaServer.ensureRunning` and `IDB_HELPER_START`/`IDB_HELPER_READY` in `src/adapters/idb-helper.ts`, subscribed by `instrument.ts#recordLifecyclePhases(rec)`.

### 3.3 Unit Tests to Update / Add
- `tests/perf/stats.test.ts`: update `summarize` fixture helper with `unaccountedMs: 0`; assert `unaccountedMs: 30` on the overlapping fixture; add overlap + clamp tests.
- `tests/perf/report.test.ts`: update the 3 `reportTable` expected strings for the `unacc ms` column + verify `undefined` renders `'—'`.
- `tests/perf/instrument.test.ts`: add tests for `classifySpawn`, `recordingSpawn` (running server vs exited child, ignored outside window), `Recorder.phase`, and `recordLifecyclePhases`.

---

## 4. Workstream W0.3 — New `scripts/perf/compare.ts`

Create a pure, unit-tested CLI comparator following the pattern of `scripts/perf/stalls.ts` and `scripts/perf/keyboard-rounds.ts`:

### CLI Contract
```text
node --import tsx scripts/perf/compare.ts <before.json> <after.json>
  [--raw-wall]
  [--weights <id=w,id=w | path/to/weights.json>]
  [--target <multiplier>]            # default 2.0
  [--fail-on-regression <pct>]       # exit 1 if any scenario slowed > pct AND delta >= noiseFloorMs
  [--noise-floor-ms <ms>]            # default 15
  [--fail-below-target]              # exit 1 if weighted geomean < --target
  [--only <a,b,c>]                   # filter scenarios
  [--json]                           # machine-readable JSON output
```

### Computation & Output Rules
- **Effective wall basis**: unless `--raw-wall` is set, if both sides took screenshots (`stalls.screenshots > 0`) and both have `stallFreeWallMs`, compare on `stallFreeWallMs.median` (`*` marker); otherwise `summary.wallMs.median`. If an older JSON omits `stalls` but has `runs`, recompute via `stats.ts#scenarioStalls`.
- **Columns**: `scenario`, `before ms`, `after ms`, `speedup` (`(before/after).toFixed(2) + '×'`), `Δ wall` (`±N (±P.P%)`), `Δ dev calls`, `Δ dev busy`, `Δ slept`, `Δ cpu`, optional `Δ unacc`, optional `stall-free`, optional `flag` (`REGR`, `BEFORE-ONLY`, `AFTER-ONLY`, `UNMEASURED`).
- **Aggregate summary line**: print both **unweighted geometric mean** and **weighted geometric mean** (`DEFAULT_WEIGHTS`: weight `2.0` for high-frequency agent verbs `tree`, `tap`, `fill*`, `scroll*`, `rn-*`; `1.5` for `assert-multi`, `verify-flow`, `ensure-warm`, `color`, `screenshot`; `1.0` for `launch`, `ensure-cold`, `ocr`, `pin-keypad*`, `wda-cold`), progress vs `--target` (`2.00×`), and summed wall time.
- **Metadata warnings**: warn non-fatally if `platform`, `app`, `treeSource`, or `device` differ between files, or if `autoFallback === true` or `commit.dirty === true`.
- **Exit codes**: `0` clean, `1` regression or below `--target`, `2` bad CLI/JSON or 0 comparable scenarios.
- **Unit tests (`tests/perf/compare.test.ts`)**: test `parseCompareArgs`, `geomean`, `compareReports` (exact deltas, stall-free selection, pre-D26 recompute, partial overlap, noise-floor regression gating, metadata warnings), `formatComparison`, and `main()` exit codes `0`/`1`/`2`.

---

## 5. Baseline Capture Runbook (Execute After W0.1–W0.3 Pass `npm run lint && npm test`)

Store output JSONs outside the git checkout (`OUT_DIR="${TMPDIR%/}/averi-wave0-$(date +%Y%m%d-%H%M%S)"`; never commit raw run files into the repo).

### Pre-Run Hygiene
```zsh
git status --short --untracked-files=no
npm run lint && npm test
uptime
OUT_DIR="${TMPDIR%/}/averi-wave0-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT_DIR"
```

### Android (`emulator-5554`, AVD `averi_lab`)
*(Never start, restart, or wipe an emulator if it is down — stop and report.)*
```zsh
adb -s emulator-5554 get-state
adb -s emulator-5554 emu avd name
adb -s emulator-5554 shell pm path dev.averi.lab
adb -s emulator-5554 shell pm path dev.averi.lab.rn

node --import tsx scripts/perf/baseline.ts \
  --platform android --device emulator-5554 --app native --repeat 5 \
  --out "$OUT_DIR/android-native.json"

node --import tsx scripts/perf/baseline.ts \
  --platform android --device emulator-5554 --app react-native --repeat 5 \
  --out "$OUT_DIR/android-rn.json"
```

### iOS (`averi-lab` Simulator — Owner Runs Outside Sandbox)
*(Never touch ports `8100`/`8101` or run `idb kill`.)*
```zsh
LAB_UDID=$(xcrun simctl list devices booted -j | node -e '
  const d = JSON.parse(require("fs").readFileSync(0,"utf8")).devices;
  const hit = Object.values(d).flat().find((x) => x.name.startsWith("averi-lab "));
  if (!hit) process.exit(1);
  console.log(hit.udid);
')

lsof -t -n -P -sTCP:LISTEN -i tcp:8120 && echo "ERROR: port 8120 busy" || echo "port 8120 free"
idb describe --udid "$LAB_UDID" --json >/dev/null

node --import tsx scripts/perf/baseline.ts \
  --platform ios --device "$LAB_UDID" --app native --tree-source auto --wda-port 8120 --repeat 5 \
  --out "$OUT_DIR/ios-native-auto.json"

node --import tsx scripts/perf/baseline.ts \
  --platform ios --device "$LAB_UDID" --app native --tree-source idb --repeat 5 \
  --out "$OUT_DIR/ios-native-idb.json"

node --import tsx scripts/perf/baseline.ts \
  --platform ios --device "$LAB_UDID" --app react-native --tree-source auto --wda-port 8120 --repeat 5 \
  --out "$OUT_DIR/ios-rn-auto.json"

lsof -t -n -P -sTCP:LISTEN -i tcp:8120 || echo "port 8120 clean"
```

---

## 6. Wave 0 Definition of Done

- [ ] `npm run lint` and `npm test` (including `tests/perf/compare.test.ts`, `tests/truth/batch/lab-a41-ios.test.ts`, and `tests/docs/*`) exit 0.
- [ ] All comments above edited symbols in `scripts/perf/` updated (`CLAUDE.md` comment rule; `path.ts#symbol`, no line pointers, no machine paths).
- [ ] Clean baseline JSONs collected for Android (`native`, `react-native`) and iOS (`native auto`, `native idb`, `react-native auto`), with `autoFallback === false` on iOS `auto` runs.
- [ ] `scripts/perf/compare.ts` smoke-tested comparing a baseline against itself (`1.00×`, exit 0).
