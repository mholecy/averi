/**
 * THE ELAPSED-TIME CLOCK: milliseconds on the host's monotonic clock (`performance.now()`), which only goes forward.
 * The wall clock (`Date.now()`) is set under a running process — NTP stepping it, a user, a VM or laptop resumed — and
 * an elapsed time measured on it then comes out negative, or an hour long: a stale read looks fresh, a deadline
 * stretches by the step or ends a poll unread. So every deadline and elapsed time the tree polls measure is read here:
 * ui-tree/read-tree.ts#pollTree's deadline, cadence and read spans, ui-tree/read-handoff.ts#ReadHandOff's read stamps
 * and age, and the readers of that deadline and those spans — verify/pixel-poll.ts, verify/capture.ts#stableScreenshot
 * and the flow engine's hold (flow/hold-tracker.ts). Only the difference of two readings means anything; a reading is
 * no date. A time shown as a date stays on `Date`.
 *
 * Virtual time drives it as it drives the wall clock: the suite's faked Date (tests/helpers/elapsed-clock.ts) and the
 * virtual clocks of the replay harnesses (scripts/differential/clock.ts, scripts/perf/a41-settle.ts).
 */
export const monotonicNow = (): number => performance.now();
