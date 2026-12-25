# Review of the 2× performance plan (2026-12-25)

The plan ([overview](2026-12-25-perf-2x-overview.md), [wave 0](2026-12-25-perf-2x-wave-0-harness.md),
[wave 1](2026-12-25-perf-2x-wave-1-tactical.md), [wave 2](2026-12-25-perf-2x-wave-2-structural.md)) was read against
the code at `e027c399`, the ADRs, the backlog and WebDriverAgent's source. No device was used. **Where this review and
the plan differ, this review holds.** Rows A246 to A253 of the [backlog](2026-10-30-performance-backlog.md) carry the
work.

**Verdict.** The direction is right: wall clock is device reads and fixed sleeps, not JavaScript. The plan is not safe
to carry out as written. Several items reopen refusals with no new evidence, some give a wrong verdict or an extra wipe,
and a 2× on every verb is contradicted by the plan's own table (iOS tap 470 to 380–450 ms). The goal is judged per verb,
measured before and after in one session, not by one weighted mean.

## Carried as rows

| Row | From | What |
|---|---|---|
| A246 | W0 | The harness: `auto`, the missing scenarios, `unaccountedMs`, a per-scenario comparator |
| A247 | W1.1, W1.4-5 | Element asserts share one read; the ladder and `wait:` take and hand on; no pause after a handed miss in a verdict poll; no 150 ms floor where the read itself settles |
| A248 | W1.2 | WDA: unread attributes left out, ready poll 100 ms; the wipe beside `prepareForOpen`; the idb helper started early, `describe --json` through it |
| A249 | W1.1, W1.4-6 | `fill` and `scroll_until` hand their last read to a settle, never to a verdict; the keyboard's dismissal takes the fill's read as a "no keyboard" answer only |
| A250 | W1.3, W2.5 | Consecutive pixel asserts and `verify`'s last frame share a settled frame |
| A251 | W2.1 | The Android daemon: a throwaway spike first |
| A252 | W1.2-1, W2.3 | iOS: measure `customActions` and `waitForIdleTimeout` before any code |
| A253 | W1.4, W2.4, W2.5 | Pauses and key batches that need a motion or typing trial first |

## Dropped, and why

| Item | Why |
|---|---|
| `grace = 0` after a prelude that did nothing | An extra wipe: with a screen that loads for 2.5 s the destructive rung ran (reproduced on a fake) |
| `noWipeBefore` | An extra wipe: the relaunch restarts the loading and the deadline counts from the first look; ADR 0033 refused a time guard |
| Rect asserts and `scroll_until`'s first round take a handed read | A position from an old read; ADR 0030 leaves them out |
| `ensure_state`'s single shot | "Already steady" is one read; a moving screen would lose its `⚠ frame` line |
| `frame1` measured between two trees | Widens the false pass `src/verify/capture.ts` describes for a fade-in |
| Shared snapshot at the start of `assertAll` | Would judge a colour before an earlier assert has waited for the screen; A250 hands on instead |
| Persistent OCR helper, raw crops | The 150–160 ms is the whole recognizer, not the spawn (15.7 ms measured); D4 stands |
| Status-band mask, colour tables, `Buffer.equals` | No gain worth the code: 0.2 to 3 ms (P5 stands) |
| Cached app container path | A stale path that still exists wipes the wrong folder and says "wiped" |
| Persistent gRPC client, `hid:50`, binary pipe | A broken channel after a tap was sent cannot be told from one before it; the pipe saves 0.35 ms |
| `swipeScreen` without its tree on Android | That read is also the wait for the screen to be quiet; back on the table with A251 |
| Direct adb socket | 7.5 ms a call measured, about 1 % of a tap, for a second transport; the daemon can speak over stdin and stdout |
| `type_pin` with `static: true` | Taps with no read miss a dialog or a moved pad, and a wrong PIN can lock an account (A105) |
| iOS post-focus skip with a uniform shift | Brings ADR 0028's false "Filled" to iOS |
| `pollValue` with a shorter pause | Shortens the window for late keys; ADR 0029 left it out on purpose |
| `idb xctest` | Reopens port and session ownership (ADR 0046) for an unmeasured gain |
| Weighted geomean gate, spawn and phase recording | Hides a verb that got slower; no question needs them yet |

## Claims corrected

- The unread attributes are 33 to 38 % of the committed WDA payloads, not 63 to 84 %.
- WDA's `/source` does not wait for idle in the motions A41 recorded (median 48 to 51 ms while content moved), so the
  10 s timeout is not shown to be a cost. After a launch it is unknown.
- `wdCustomActions` is called for every node, as the plan says; what it costs is unmeasured.
- A `uiautomator dump` needs the same single `UiAutomation` registration as a daemon, so the CLI is no fallback while
  another process holds it.
- Android `assert-multi` at 11 to 14 s has no recorded run behind it.
