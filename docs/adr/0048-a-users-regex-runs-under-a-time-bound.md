# 48. A user's regex runs under a time bound

Status: accepted 2026-12-11 (backlog row A195, docs/plans/2026-10-30-performance-backlog.md; the owner's test: one
tool call must never block the MCP server for seconds or minutes). Golden unchanged. Reply words unchanged but for a
match stopped at the bound, which is new.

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
  - On V8 12.4 that is a lookahead, a backreference, a counted repeat past a few dozen (`x{0,100}`), and the `i` and
    `u` flags. A lookbehind, a named group, `\b` and the `m` and `s` flags run.
  - Per match: 0.5–0.7 µs, against 0.07 µs on the backtracking engine, for selector-sized patterns and texts.
  - `--enable-experimental-regexp-engine-on-excessive-backtracks` falls back to the same engine on its own for any
    pattern it can run, but only for those. A lookahead, a backreference, a long counted repeat and the `i` flag still
    ran unbounded: 2.8 s, 1.4 s, 53 s and 44 s on 26–31 character readings.
- **A worker with a budget.** One worker thread, started once (12 ms), matches while the caller blocks on
  `Atomics.wait` for at most the budget. Past the budget the worker is terminated: V8 stops a running match at its next
  interrupt check, measured at 3 ms. The worker answers with any error the engine throws. It is exact for every
  pattern, at 17–27 µs per call. A 20,000-line case-insensitive grep takes 2.4 ms in chunks.
- **A pre-check refusing dangerous patterns.** It is not exact, since the trigger is in the reading, and it would refuse
  patterns users rely on. Not taken.

Node 24 was not available to measure (the sandbox has Node 22 only). The design does not depend on what Node 24's
linear engine covers: the `l` probe decides per pattern at runtime, and a Node that refuses the flag sends every
pattern to the worker.

## Decision

- Every pattern a user writes compiles in src/util/user-regex.ts#userRegex, the one module, and matches through the
  object it returns: `test`, `exec` and `filter`. regexSource's parse-time check compiles through it as well
  (util/regex.ts).
  - A pattern the linear engine runs is compiled with `l` and matched in-process: exact and linear.
  - Any other pattern runs in the worker under MATCH_BUDGET_MS (100 ms) per call. `filter` sends 1,000 inputs per call.
- A match stopped at the budget throws RegexTimeoutError. It names the pattern, the reading (truncated past 80
  characters) and the likely cause, and says that there is no verdict either way. It is never read as no match, so no
  absence is claimed from it. Asked again on the same reading (a poll's next round), it throws at once, with no second
  budget. Each catch between a match and the tool's text lets it through:
  - ocr-fold.ts's folded attempts (patternFoldMatch, readingFoldMatch), which read other failures as no match;
  - read-tree.ts#pollTree's handed round, which discards other throws;
  - flow/engine.ts#isTerminal, so `optional:` does not skip it and the ladder does not escalate past it;
  - flow/engine.ts#FlowEngine.attempt, the recovery pass's catch-all.

  Elsewhere it reaches the reply as other errors do: the MCP SDK's isError text, a verify leg's `FAILED:` line, a
  FlowError, or a keyboard guard's wrapped message.
- tests/util/user-regex.test.ts scans src/ for `RegExp(` outside util/user-regex.ts. A file not on its list of fixed
  patterns (each with what it compiles), or a count that has changed, fails the suite. So a new feature that takes a
  user's pattern cannot compile it unbounded by forgetting.

## Consequences

- None of the measured blow-ups blocks the server, on either engine: the linear engine bounds each table row, and the
  worker bounds the same patterns written with a lookahead.
- A pattern off the linear engine costs a worker call per match, 17–27 µs instead of under 1 µs. A tree poll of a few
  hundred nodes with a lookahead selector spends a few milliseconds per round. Every log grep is case-insensitive, so
  each one runs in the worker.
- A pattern that is slow but legitimate, past 100 ms on one reading off the linear engine, now fails with the timeout's
  words where it used to pass slowly. No recorded case comes near: a selector or assert match takes microseconds.
- The `--enable-experimental-regexp-engine` flag is process-wide. It only makes the `l` flag parse. No other pattern
  changes engine.
- A timed-out element assert inside a batch throws out of the batch (verify/assert.ts#Verifier.decided rethrows
  non-read errors), so the batch's other results are lost from that reply. The words still say why.
