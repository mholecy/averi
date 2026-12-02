/**
 * THE ELAPSED-TIME CLOCK: milliseconds on the host's monotonic clock (`performance.now()`), which only goes forward.
 * The wall clock (`Date.now()`) is set under a running process — NTP stepping it, a user, a VM or laptop resumed — and
 * an elapsed time measured on it then comes out negative, or an hour long: a stale read looks fresh, a deadline
 * stretches by the step or ends a poll unread. So every deadline and elapsed time measures here: the tree poll —
 * ui-tree/read-tree.ts#pollTree's deadline, cadence and read spans, ui-tree/read-handoff.ts#ReadHandOff's read stamps
 * and age — and the readers of that deadline and those spans — verify/pixel-poll.ts, verify/capture.ts#stableScreenshot
 * and the flow engine's hold (flow/hold-tracker.ts); scroll_until's budget and read times
 * (interact/scroll.ts#scrollUntilVisible); the iOS launch's foreground wait (adapters/ios-foreground.ts#awaitForeground);
 * and WebDriverAgent's ready deadline and port drain (adapters/wda.ts#WdaServer). The scripts' too: the lab's waits and
 * budgets (scripts/truth/capture-two-display.ts#waitFor, the abort's judging budget in
 * scripts/truth/batch/abort.ts#AbortGuardOptions, the terminal's write deadline in scripts/truth/batch/steps.ts#terminalOf),
 * the device read's stroke times (scripts/truth/device-state.ts#readDevice) and the runs' own durations. Only the
 * difference of two readings means anything; a reading is no date, and it comes in fractions of a millisecond. A time
 * shown as a date stays on `Date` (adapters/ios.ts's log window); tests/util/clock.test.ts lists every file that reads
 * `Date.now`, each with why.
 *
 * The clock does not count time the host spends suspended: a deadline that spans a laptop's sleep is lengthened by
 * the sleep, which is benign — the local emulator or simulator the poll reads is suspended with it.
 *
 * Virtual time drives it with the wall clock: the suite's faked clocks (tests/helpers/virtual-time.ts,
 * tests/truth/batch/fake-time.ts) and the virtual clocks of the replay harnesses (scripts/differential/clock.ts,
 * scripts/perf/a41-settle.ts).
 */
export const monotonicNow = (): number => performance.now();
