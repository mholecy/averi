# 52. A cancelled call starts nothing more on the device

Status: accepted 2026-12-26 (finding R40 of docs/audits/2026-12-26-full-code-review.md). Not yet run on a device.

## Context

- No tool handler read the MCP request's abort signal. A `run_flow` the client had cancelled at 0.8 s still launched
  with `clearState` at 2.0 s and tapped at 2.5 s, beside the agent's next call.
- A client cancels when the user stops it, when its request timeout passes, and when the connection closes.
- The answer of a cancelled call is dropped by the SDK, so only what reaches the device matters.

## Decision

- **A command is a unit.** Every `DeviceAdapter` method that reads the tree, captures or acts is refused once the call
  is cancelled. One that has begun runs to its end, its own pauses included (ADR 0037: a cut typing leaves part of the
  text).
- **A pause between commands ends at once.** `util/sleep.ts#sleep` rejects when the call it runs in is cancelled.
- **Larger units, finished though the call is cancelled:**
  - `launch`: the wipe and the start are one adapter method. On iOS the start of WebDriverAgent comes before both and
    can take minutes, so the adapter asks once more after it, before anything is wiped.
  - a fill, from its focus tap to its read-back: stopped between, the field is left emptied or with half the value,
    and only the read-back finds a dropped tail.
- **A typing through WebDriverAgent** may wait for the same start, so it asks again before it sends the keys. Inside a
  fill it sends them all the same: the field may be cleared by then.
- **An iOS deep link** asks again after its scheme lookup, before anything is written or opened.
- **A cancelled `select_device`** keeps the old pin and adapter when its probe had not ended.
- **Not units:** the digits of a `type_pin` (the last digit often submits, so finishing could confirm a payment nobody
  wants any more; a part of the PIN stays typed), the strokes of a `swipe` with `times`, a keyboard dismissal and the
  tap after it.
- **A cancellation is no failure of the app.** The flow engine asks the call, not the error's class
  (`util/cancellation.ts#callCancelled`), because a command under way may fail with the device's own error: no
  `optional:` skips it, no rung, salvage or recovery follows it. The read seam throws it (ADR 0036's rule).
- **The wipe count stays right:** a wipe counts once the data is gone, whether or not the call was cancelled meanwhile.
  A refused one is not counted. (Amended below: at first a launch that wiped and then failed was not counted.)

## How the signal gets there

`AsyncLocalStorage`, in one module (`util/cancellation.ts`). `mcp/tools.ts` runs each handler in a store of its own and
wraps the registry's adapter in `mcp/stoppable.ts#stoppable` for the call.

- Passed explicitly, the signal would go through every poll, settle and verb of `flow/`, `interact/`, `verify/` and
  `ui-tree/`, and one forgotten parameter would silently poll on. Two seams, the adapter and `sleep`, cover them all.
- Each call has its own store, so calls that overlap (ADR 0030 R2) do not stop each other; the legs of one `verify`
  share theirs.
- The danger of an ambient signal is work that several calls share: a WebDriverAgent start, a memoized read. All of it
  runs inside an adapter method, and there the signal cuts no wait. The registry's disposals are kept whole likewise.
- `adapter.keyboard` is an object, and its methods are not wrapped: they only ask the device, wait in no sleep of
  averi's, share no memoized answer, and a failed one already reads `unknown`.
- The proxy asks the adapter itself for each member, so getters, private fields and its caches keyed by a tree work as
  before. The registry goes on caching the bare adapter.

## Residuals

- A command under way is waited for: up to a tree read, the 3 s wait for a launched app, or a WebDriverAgent start.
- An input through idb is still sent after a cancel in two cases, both within its own 30 s bound: it waited while
  another call's recovery reconnected the companion, or its own first try failed as `unlinked` and is sent again after
  its own `idb disconnect` (`idb-recovery.ts#recover`). Refusing it there could cut a split typing in half.
- An iOS deep link cancelled while the settings before it are written is still opened.
- No other command waits for a start: the idb helper's falls to the CLI, Android's reader serves reads alone.
- A cancelled fill goes on for its typing and at most its read-back's rounds, retyping a dropped tail if it finds one.
- Synchronous facts, `viewport`, the keyboard's oracle, `isAppRunning` and `logs` are not refused: they change nothing
  on the device, and every loop that asks them also reads the tree or sleeps.
- Nothing serializes calls: the next call may still meet the end of a unit of the cancelled one.

## Amendment 2026-12-26: a launch that wiped and then failed is counted

The adapter tells of the wipe as soon as it is done (`adapters/types.ts#LaunchOptions`, `onWiped`), so
`flow/launch.ts#launchApp` counts it though the start then fails or the call is cancelled. The error keeps its class and
its first line; the wipe is said beneath it (`launch_app`) or on the flow's `⚠ clearState` trace line, also when an
`optional:` or a later rung goes past the failure. An iOS wipe that itself fails half-way is not counted, but its
error says first that the app's data may be partly deleted (`adapters/ios-data-container.ts#resetDataContainer`).
