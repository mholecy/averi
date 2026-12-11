# 48. A user's regex runs under a time bound

Status: accepted 2026-12-11 (backlog row A195, docs/plans/2026-10-30-performance-backlog.md; the owner's test: one
tool call must never block the MCP server for seconds or minutes). Golden unchanged. Reply words unchanged but for a
match stopped at the bound, which is new. Amended 2026-12-12 (A197: a test seam for the worker's start bound, and
the test it allows) — its section.

## Context

- averi runs patterns users write: a selector's `field~"…"` (ui-tree/selectors.ts), an element assert's `match`
  (verify/assert.ts), an ocr assert's `match` with the recognizer's fold (verify/ocr-fold.ts#readingMatch, ADR 0025)
  and get_logs' `grep` (run/log-excerpt.ts). A flow reaches the first three through its `assert:` steps. Each match
  ran synchronously on the event loop with V8's backtracking engine, with no bound. While one ran, the server did
  nothing else, for this tool call or any other.
- An ambiguous pattern (a repeat inside a repeat, or an alternation whose branches match the same text) goes
  exponential, or polynomial of a high degree, on a reading that makes it fail late. Measured on Node 22.24
  (V8 12.4) before this ADR:

  | pattern | reading | path | before | after |
  |---|---|---|---|---|
  | `^(\w+\s?)+ – \d+$` | `Prihlásiť sa do aplikácie teraz hneď – x` | readingMatch, the fold | 4.5 s | 0.4 ms |
  | `^(\w+\s?)+$` | thirty `é`, then `!` | readingMatch, fold-free | 4.6 s | 0.1 ms |
  | `^(\w+\s?)+$` | thirty `e`, then `!` | the pattern as written | 44 s | 0.1 ms |
  | `(?:’\|\x27)` written out 27 times, anchored | twenty-seven `'`, then `a` | readingMatch, the fold | 3.0 s (8.7 s in A194's run) | 0.2 ms |
  | `’.*’.*’.*’.*’.*’.*’X` | 150 `'` | readingMatch, the fold | past 60 s (killed) | 0.1 ms |

- The trigger is in the reading, so no rule on the pattern alone can tell which pattern will blow up. A194 (ADR 0025)
  removed the blow-ups the fold itself made, and left the rest to this row.

## Options measured

- **V8's linear engine.** It runs a pattern in time linear in the input and gives the same answers as the backtracking
  engine. It needs `--enable-experimental-regexp-engine`. `v8.setFlagsFromString` sets it at runtime on Node 22, so no
  node flag or shebang change is needed. A pattern then asks for the linear engine with the `l` flag. Compiling with
  `l` is an exact probe: V8 refuses with "Cannot be executed in linear time" any pattern its linear engine cannot run.
  - On V8 12.4 that is a lookahead, a backreference, a counted repeat past 16 (`x{17}`, `x{0,17}`), and the `i` and
    `u` flags. A lookbehind, a named group, `\b` and the `m` and `s` flags run.
  - Per match: 0.5–0.7 µs, against 0.07 µs on the backtracking engine, for selector-sized patterns and texts.
  - `--enable-experimental-regexp-engine-on-excessive-backtracks` falls back to the same engine on its own for any
    pattern it can run, but only for those. A lookahead, a backreference, a long counted repeat and the `i` flag still
    ran unbounded: 2.8 s, 1.4 s, 53 s and 44 s on 26–31 character readings.
- **A worker with a budget.** One worker thread, started once (about 10–20 ms), matches while the caller blocks on
  `Atomics.wait` for at most the budget. Past the budget the worker is terminated: V8 stops a running match at its next
  interrupt check, measured at 3 ms. The worker answers with any error the engine throws. It is exact for every
  pattern, at 17–27 µs per call. A call per input does not scale: a selector resolution on a 1,500-node tree took
  32–36 ms a node at a time, and twenty nodes each near the budget held the server 1.4 s with no throw. One call for
  every distinct string a resolution tests took 0.3–0.4 ms on the same tree. A 20,000-line case-insensitive grep, one
  call, takes 2.4 ms.
- **A pre-check refusing dangerous patterns.** It is not exact, since the trigger is in the reading, and it would refuse
  patterns users rely on. Not taken.

Node 20 and Node 24 were not available to measure (the sandbox has Node 22 only). The design does not depend on what
their linear engines cover: on each, the `l` probe decides per pattern at runtime, and a Node that refuses the flag
sends every pattern to the worker.

## Decision

- Every pattern a user writes compiles in src/util/user-regex.ts#userRegex, the one module, and matches through the
  object it returns: `test`, `exec`, `matchMap` (each distinct input of a batch, one call), `some` (whether any input
  of a batch matches, the first that does deciding, one call) and `filter`. regexSource's
  parse-time check compiles through it as well (util/regex.ts).
  - A pattern the linear engine runs is compiled with `l` and matched in-process: exact and linear.
  - Any other pattern runs in the worker under MATCH_BUDGET_MS (100 ms). A batch is one worker call. A selector
    resolution (ui-tree/selectors.ts#findMatching) first keeps, in one walk, the nodes its other conditions hold of,
    then tests a `~` condition off the linear engine on the distinct strings of the nodes still kept, one call per
    such condition. An `id:` that leaves one node so never runs the pattern on the rest of the tree, as a node-by-node
    match did not. An element assert's `match` tests the texts of every node found with `some`, in tree order, so a
    text that matches decides before a later one that would run long, as the node-by-node match did. The calls of one
    resolution share one budget (MatchBudget), each taking what its matches took in the worker. So one resolution
    never blocks the server much past the budget, however many nodes or conditions it has.
  - The worker sets a shared word to each request's number once it has answered, and the caller waits for its own
    number: a late number for an earlier request does not end the wait. A worker that exits sets the word to say so,
    and the caller throws RegexWorkerError at once rather than wait out the budget. The worker keeps up to 16 patterns
    compiled.
- A pattern that gives no verdict throws a UserRegexError: RegexTimeoutError, stopped at the budget; RegexWorkerError,
  the worker did not start; RegexEngineError, the engine refused to run it (a pattern too large overflows its stack).
  The timeout names the pattern, the reading (truncated past 80 characters; of a batch, how many inputs and the
  longest) and the likely cause, and says that there is no verdict either way. It is never read as no match, so no
  absence is claimed from it. Asked again on the same reading within 5 s (a poll's next round), a single match that
  timed out throws at once, with no second budget; a batch's timeout is not kept, since which input ran long is not
  known, and `some` does not try a kept input, so another that matches still decides. A worker that fails or exits is
  replaced on the next call, its error and its exit listened to, the error so that it cannot end the server; a worker
  that exits mid-call gives RegexWorkerError, never a timeout, so no reading is kept for it. Each catch between a
  match and the tool's text lets the error through:
  - ocr-fold.ts's folded attempts (patternFoldMatch, readingFoldMatch), which read other failures as no match, and a
    RegexEngineError of the folded pattern as no match too: the fold made a pattern too large to run;
  - read-tree.ts#pollTree's handed round, which discards other throws;
  - interact/keyboard-model.ts#lookAgain, the keyboard guard's look after hiding the keyboard, which wraps other
    failures in the guard's error: such a wrapped error is a refusal on a present element, which `optional:` would
    turn into "not skipped" with the wrong words;
  - flow/engine.ts#isTerminal, so `optional:` does not skip it and the ladder does not escalate past it, and
    flow/engine.ts#FlowEngine.attempt, the recovery pass's catch-all. Both read the `cause` chain, so an error a
    UserRegexError caused is no verdict too; and flow/engine.ts's notSkippable never turns one into
    OptionalNotSkipped.
  - verify/assert.ts#Verifier.decided maps it for every assert: under `persistentRead: 'fail'` (the MCP assert tool,
    a verify leg) the assert's failing result, its detail `no verdict — ` and the message; under `throw` (a flow's
    `assert:` step) an error naming the assert, the UserRegexError its cause.

  Elsewhere it reaches the reply as other errors do: the MCP SDK's isError text, a verify leg's `FAILED:` line or a
  FlowError.
- tests/util/user-regex.test.ts scans src/ for `RegExp(` outside util/user-regex.ts, and for a string's `.match(`,
  `.search(` or `.matchAll(` given anything but a regex literal or a module constant. A file not on its lists of fixed
  patterns (each with what it compiles), or a count that has changed, fails the suite. So a new feature that takes a
  user's pattern cannot compile it unbounded by forgetting. A pattern compiled some other way (a string's `replace`
  or `split` given a regex built from user input, say) is outside the scan.

## Consequences

- None of the measured blow-ups blocks the server, on either engine: the linear engine bounds each table row, and the
  worker bounds the same patterns written with a lookahead.
- A pattern off the linear engine costs a worker call per batch: a selector resolution on a 1,500-node tree takes
  0.3–0.4 ms, as on the linear engine, and a single match (an ocr assert's reading) 17–27 µs instead of under 1 µs.
  V8 interprets a pattern's first match in a new worker before compiling it, so a worker's first call is slower.
  Every log grep is case-insensitive, so each one runs in the worker.
- A pattern that is slow but legitimate, past 100 ms off the linear engine on one reading or on a whole resolution's
  readings, now fails with the timeout's words where it used to pass slowly. No recorded case comes near: a selector
  or assert match takes microseconds.
- The `--enable-experimental-regexp-engine` flag is process-wide. It only makes the `l` flag parse. No other pattern
  changes engine.
- An assert whose pattern gives no verdict fails on its own under `persistentRead: 'fail'`: the MCP assert tool's
  batch and a verify leg keep the other asserts' results, the frame and the screenshot, and its line says there is no
  verdict and why. A flow's `assert:` step throws, naming the assert, and `optional:` does not skip it.

## Amendment: A197 — the worker's start bound, tested (2026-12-12)

From A195 (backlog row A197). RegexWorkerError for a worker that does not start within WORKER_START_MS (5 s) had no
test: no test waits 5 s for a start that does not come. `util/user-regex.ts#setWorkerStartMsForTests` sets the bound
for a test (no argument restores 5 s), the same kind of test-only export as
`adapters/wda.ts#resetWdaPortAllocatorForTests`; production never calls it, and the error names the bound in force. No
behaviour changes; golden Changed 0.

Tests: tests/util/user-regex.test.ts (with no worker running and a bound of 0 ms, a call throws RegexWorkerError "the
pattern worker did not start within 0 ms" at once; the worker that did not start is not kept, the input is not kept as
timed out, and the next call starts a fresh worker and answers). Hand mutants killed: the worker kept before the start
check, the start check removed, the wait held to WORKER_START_MS instead of the bound in force.
