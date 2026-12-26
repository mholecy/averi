# 48. A user's regex runs under a time bound

Status: accepted 2026-12-11 (backlog row A195, docs/plans/2026-10-30-performance-backlog.md; the owner's test: one
tool call must never block the MCP server for seconds or minutes). Golden unchanged. Reply words unchanged but for a
match stopped at the bound, which is new. Amended 2026-12-12 (A197: a test seam for the worker's start bound, and
the test it allows; A199: a selector's node decided by its first value that matches; A196: V8 compiles a pattern on
its first match; A206: why `--no-regexp-tier-up` crashed, and the flags in use judged safe set at runtime) and
2026-12-25 (A198, A210: both measured on Node 20 and 24) — their sections.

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

Node 20 and Node 24 were not available to measure then; the A198 amendment, below, has them. The design does not depend on what
their linear engines cover: on each, the `l` probe decides per pattern at runtime, and a Node that refuses the flag
sends every pattern to the worker.

## Decision

- Every pattern a user writes compiles in src/util/user-regex.ts#userRegex, the one module, and matches through the
  object it returns: `test`, `exec`, `matchMap` (each distinct input of a batch, one call), `some` (whether any input
  of a batch matches, the first that does deciding, one call), `someEach` (`some` of each group of a batch, one call)
  and `filter`. regexSource's
  parse-time check compiles through it as well (util/regex.ts).
  - A pattern the linear engine runs is compiled with `l` and matched in-process: exact and linear.
  - Any other pattern runs in the worker under MATCH_BUDGET_MS (100 ms). A batch is one worker call. A selector
    resolution (ui-tree/selectors.ts#findMatching) first keeps, in one walk, the nodes its other conditions hold of,
    then tests a `~` condition off the linear engine on the strings of the nodes still kept with `someEach`, one call
    per such condition: each distinct string at most once, and a node's strings in order, the first that matches
    deciding the node. An `id:` that leaves one node so never runs the pattern on the rest of the tree, as a
    node-by-node match did not. An element assert's `match` tests the texts of every node found with `some`, in tree
    order, so a text that matches decides before a later one that would run long, as the node-by-node match did. The
    calls of one resolution share one budget (MatchBudget), each taking what its matches took in the worker. So one
    resolution never blocks the server much past the budget, however many nodes or conditions it has.
  - The worker sets a shared word to each request's number once it has answered, and the caller waits for its own
    number: a late number for an earlier request does not end the wait. A worker that exits sets the word to say so,
    and the caller throws RegexWorkerError at once rather than wait out the budget. The worker keeps up to 16 patterns
    compiled.
- A pattern that gives no verdict throws a UserRegexError: RegexTimeoutError, stopped at the budget; RegexWorkerError,
  the worker did not start; RegexEngineError, the engine refused to run it (a pattern too large overflows its stack).
  The timeout names the pattern, the reading (truncated past 80 characters; of a batch, how many inputs and the
  longest) and the likely cause, and says that there is no verdict either way; on a budget earlier
  matches had drawn on it says so, and a pattern a spent budget left unrun is told as not run, with no advice to
  rewrite it (2026-12-26). It is never read as no match, so no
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
  V8 compiles a pattern to machine code on its first match (`--regexp-tier-up-ticks=0`), so a request's first input meets
  a compiled match (the A196 amendment).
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

## Amendment: A199 — a selector's node decided by its first value that matches (2026-12-12)

From A195's review (backlog row A199). A `text` condition reads a node's label and value. Tested with `matchMap`, every
distinct string of the nodes kept ran in the worker, so a value that would run long spent the resolution's budget
though the node's label had already matched: `text~"^(?=e)(\w+\s?)+$"` on a node labelled `eee` with a value of
thirty `e` and a `!` threw RegexTimeoutError. util/user-regex.ts#UserRegex.someEach takes one group of strings per
node and answers, per group, whether any matches. The worker tests a group's strings in order, stops at the first that
matches, and tests a string in several groups once. ui-tree/selectors.ts#findMatching tests each `~` condition off the
linear engine with it, still in one worker call per condition, on the budget of the resolution. As `some` does, an
input kept as timed out is not tried, and throws only for a group no other input of which matched.

- Options. Putting first the value the linear engine can decide does not apply: a condition has one pattern, so
  either every value of a node runs on the linear engine or none does. Answering per node in the worker is the one
  that decides by the first match.
- What it does not do: a node whose value that would run long comes before the one that matches (a label that would
  run long, a value that matches) is still stopped, as `some` is for an earlier input. Nor does a node with no value
  that matches get a verdict when one of its values would run long.
- Cost, measured on Node 22.24 with 1,500 nodes (label `row i % 500`, value `v`), 300 runs: 0.36 ms median (0.47 ms
  p95) a call with `someEach`, against 0.08 ms (0.10 ms) with `matchMap` on the 501 distinct strings; 0.08 ms of the
  budget against 0.007 ms. Most of the difference is cloning 1,500 small arrays (0.145 ms against 0.009 ms for the
  distinct strings). Sending the distinct strings with an index array would clone in 0.039 ms. Not taken: it saves
  about 0.1 ms a resolution.

No reply changes for a selector that resolved before; golden Changed 0. Tests: tests/ui-tree/selectors.test.ts (a node
whose label matches and whose value would run long is found, under the budget; a node with only a value that would run
long still throws; the spies of the one-call tests are on `someEach`), tests/util/user-regex.test.ts (`someEach` on
either engine answers as RegExp's `some` of each group; in the worker a group's match decides before its input that
would run long; one worker call on the handed budget; an input in thirty groups spends its time once; an input kept
as timed out). Hand mutants killed: the worker testing every string of a group before `some`, its per-call cache
removed, kept inputs not left out, a kept input in an undecided group not thrown, the linear `some` made `every`.

## Amendment: A196 — a pattern's first match in the worker runs compiled (2026-12-12)

From A195 (backlog row A196). By default V8 runs a regular expression's first match in its bytecode interpreter and
compiles it to machine code only for the next. A match that backtracks a lot runs about ten times slower interpreted.
This holds for any pattern new to a worker: a fresh worker after a timeout, and can be for a pattern past the 16 the
worker keeps (V8 shares a pattern's compiled code between RegExps of one source and flags in one isolate).

Measured on Node 22.24, a copy of the worker's protocol, 60 runs each, V8's default (in-worker ms, median and p95; a
fresh worker's first call, the same call again, a pattern new to a worker that has already matched):

| pattern | inputs | first | again | new pattern |
|---|---|---|---|---|
| `^(?=e)(\w+\s?)+$` | twenty `e`, `!` | 44.2 / 46.0 | 4.6 / 4.8 | 44.5 / 46.8 |
| `^(?=e)(\w+\s?)+$` | twenty-two `e`, `!` | 172.5 / 182.8 | 18.1 / 18.7 | 172.6 / 183.1 |
| `^(?!x)Pay.*$` | four labels | 0.021 / 0.025 | 0.002 / 0.002 | 0.014 / 0.022 |
| `^(?!x)row 4\d\d$` | 500 labels | 0.032 / 0.033 | 0.013 / 0.014 | 0.027 / 0.029 |
| `(\w+) \1` | one sentence | 0.020 / 0.022 | 0.013 / 0.014 | 0.011 / 0.018 |
| `activitymanager.*proc 19\d\d\d ` `i` | 20,000 log lines | 1.11 / 1.18 | 1.02 / 1.05 | 1.00 / 1.03 |

The cost belongs to a pattern new to the worker, not to a new worker: the third column matches the first. The
twenty-two `e` reading, which a compiled match decides in a fifth of the budget, timed out the first time.

- Options. Running each pattern the worker compiles once on '' first, inside the timed request, was tried and
  dropped: the match on '' can itself be the one that runs long. `(?:a?|b?){26}(?=.)` backtracks through its 26
  repeats on '' before the lookahead fails, so `test('Sign in')`, true in 21 ms without it, threw RegexTimeoutError
  naming `Sign in`, kept the input as timed out, and every new worker did it again: the pattern could never answer.
  Taken instead: util/user-regex.ts sets V8's `--regexp-tier-up-ticks=0` beside `--enable-experimental-regexp-engine`,
  so a pattern compiles on its first match. `--no-regexp-tier-up` measured the same in a worker, but set at runtime it
  crashed the server started under tsx on its first request (exit 138 or 139, three runs of three, and
  tests/mcp/server.test.ts failed; traced in the A206 amendment).
  The ticks keep V8 on its own tier-up path: a pattern at 0 is one already marked to compile on its next match. The
  ticks set at runtime ran the server five runs of five. V8's flags are the process's, so the worker, started after, has it; set
  before or after the experimental engine's flag, the `l` probe answers as it did.
- Measured with the flag, through util/user-regex.ts on Node 22.24, a pattern new to the worker each time, 30 runs
  (ms of the budget, median / p95; first call against the same call again): twenty `e` and a `!` 4.30 / 4.41 against
  4.26 / 4.40; twenty-two `e` 17.06 / 17.75 against 16.95 / 17.70, where the default timed out. 60 runs, a first call:
  `^(?!x)Pay.*$` on four labels 0.008 / 0.015 against 0.013 / 0.024 by default; `^(?!x)row 4\d\d$` on 500 labels
  0.016 against 0.020; the `i` log grep on 20,000 lines 0.87 against 0.90: the common path unchanged within 0.01 ms.
  The probe above answers true in 0.1 ms.
- The flag is process-wide, so the main thread's patterns compile on their first match too: a pattern matched once
  costs about 2 µs more (2,000 distinct one-shot patterns: 6.1 µs each against 4.3 µs), and a backtracking one is
  spared the interpreter there as well. Where a Node refuses the flag, a first match is only slower.

Tests: tests/util/user-regex.test.ts (a pattern no other test compiles costs the worker, on its first call on twenty
`e` and a late failure, less than three times what the same call costs again; `(?:a?|b?){26}(?=.)` answers
`test('Sign in')` true, twice, with no timeout). Hand mutants killed: the flag removed (the first call cost 43 ms
against 13 ms, three times the second), the run on '' put back (the probe throws RegexTimeoutError). With
`--no-regexp-tier-up` instead, tests/mcp/server.test.ts's two process tests fail on the crash.

## Amendment: A206 — V8's flags, set after the process has run regexps (2026-12-12)

From A196 (backlog row A206). util/user-regex.ts sets its two V8 flags with `v8.setFlagsFromString` as it loads, after
Node and any loader have compiled and run regexps; Node does not support setting a flag after start in general, and
`--no-regexp-tier-up` set so had crashed the server under tsx. Measured on Node 22.24 (V8 12.4), the one Node on the
host.

- The cause. V8 marks a regexp for compiling to machine code once its interpreted matches reach the tier-up count (one,
  by default): its next match compiles it. A regexp marked while tier-up was on and matched again once it is off kills
  the process. Read from V8's source, not stepped through (the sandbox refuses a debugger): whether a marked regexp
  compiles is asked of the tier-up flag at that match (`JSRegExp::MarkedForTierUp`), so it is no longer compiled, and
  the match runs it as if it were. A script with no loader shows it: a `/g` regexp matched once on a fresh string, the
  flag set, matched again on another, died by SIGBUS or SIGSEGV five runs of five; matched twice before (already
  compiled) or never, it ran. Under tsx the regexp is Node's own: tsx turns source maps on, so each `new Function` runs
  Node's sourceURL regexp (`maybeCacheGeneratedSourceMap`, seen last in a `--trace` of the crash), and zod's first parse
  of an object schema (the MCP SDK's JSON-RPC message, on any request: `ping` died too) compiles one. With source maps
  on, one `new Function`, the flag, a second `new Function`: died; with two before, ran. Under dist source maps are off
  and the sourceURL regexp does not run, so the server ran five runs of five. Not a race: one thread, every run.
- The two flags in use enter no such state. `--enable-experimental-regexp-engine` only lets the `l` flag parse, and
  `--print-flag-values` shows it and the ticks imply no other flag. V8 reads `--regexp-tier-up-ticks` only as it creates
  a regexp's data (`--trace-regexp-tier-up`: a regexp made before the flag set to 0 ran its first match interpreted
  after it, one made after compiled at once), so a regexp made before keeps its count, and one made after starts at 0:
  marked, which V8 reaches for every regexp after its first match. That read only at creation holds in V8 11.3, 12.4
  and 13.6 (Node 20, 22, 24; the review read their factory.cc); V8 14.1 (Node 25) also reads the ticks at tier-up,
  where 0 picks compiling from source over from bytecode, both correct, and runs its experimental engine's
  `CanBeHandled` on every regexp compile with the first flag set: a cost, not a crash.
- The stress, a script with source maps on: 7,920 regexps (720 sources × 11 sets of flags), each matched 0 to 4 times
  before by `exec`, `test`, `replace`, `split` and `match`/`matchAll` on one-byte, two-byte and 1,200-character
  readings, a worker matching new patterns all the while; then the flags set, a `new Function`, every regexp five rounds
  more, 2,000 new patterns and 2,000 with `l`. Answers equal to the ones before, no crash: with the two flags set by the
  script, under plain node and under tsx, and set by importing src/util/user-regex.ts under tsx and the built module
  under plain node, ten runs of ten each. With `--no-regexp-tier-up` in their place it crashed ten runs of ten, plain
  and under tsx.
- Options. Set at launch instead: Node refuses either flag in NODE_OPTIONS ("is not allowed in NODE_OPTIONS") and in a
  worker's `execArgv` (ERR_WORKER_INVALID_EXEC_ARGV: V8's flags are the process's), so only the command line could carry
  them. A shebang (`env -S node …`) is bypassed by every client started as `node dist/mcp/server.js`, and by tsx; a bin
  that starts the server again with the flags costs another Node start (about 30 ms; the server starts and exits on an
  empty stdin in about 150 ms) and a process between the client and the server for every signal and EOF. Compiling `l`
  patterns only in the worker drops the flag from the main thread but makes every linear match a worker call (17–27 µs
  against under 1 µs). Taken: keep the runtime set, the flags in one list (`V8_FLAGS`), with the reason each is safe
  beside it. What the runtime set costs (the review's measure, Node 22): a worker starts in 22–28 ms with a flag set
  so, against 12–14 ms with none or with the same flags on the command line — any value not the default, likely the
  worker's bootstrap code cache refused on a changed flag hash — paid at the first match that needs the worker and
  after each timeout's restart, which has already spent a 100 ms budget. Against the bin's 30 ms on every start and
  its process between, it stands. `setFlagsFromString` does not throw for a flag this V8 lacks (it prints "unrecognized flag" on stderr), so
  the try/catch around each set, which could not catch, is gone; a Node without a flag goes on as before.

No reply changes; golden Changed 0. Tests: tests/util/user-regex.test.ts (the list is the two flags, and no other file
in src/ sets one; a child under tsx with source maps on runs Node's sourceURL regexp once and matches a `/g` regexp
once, imports util/user-regex.ts, compiles a `new Function`, matches the marked regexp again and a pattern on each
engine, times a new backtracking pattern's first match against its second, and exits 0 with their answers; a mutation
run hands the child its active mutant, since the flags this process set once would hide one), tests/mcp/server.test.ts
(a get_logs grep that does not compile is refused by the server process, which answers on). Hand mutants killed:
`--no-regexp-tier-up` in the list (the child dies by SIGBUS; the list test fails), either flag dropped, a flag set in
another file. `npm run mutate -- --group ocr-fold --force`: user-regex.ts 92.94 % (270 mutants, 244 killed, 6 timeouts,
18 survived, 1 without coverage, 1 runtime error; 91.45 % before), the four mutants of the flags' list among the killed: without the child's run they
survived (on this branch's first run, 22 survived).

## Amendment: A198, A210 — Node 20 and 24 measured (2026-12-25)

From A195 and A206, whose measurements were Node 22's alone. Run on Node 20.20 (V8 11.3), 22.24 (12.4) and 24.24
(13.6), macOS on arm64.

What the `l` probe accepts:

| Construct | Node 20 | Node 22 | Node 24 |
| --- | --- | --- | --- |
| alternation, lazy and open repeats, classes, `\b`, anchors, a named group | yes | yes | yes |
| a counted repeat to 16; past 16, or nested past it (`(?:x{5}){5}`) | yes; no | yes; no | yes; no |
| a lookbehind with no group in it | **no** | yes | yes |
| a lookbehind with a group, a lookahead, a backreference | no | no | no |
| the `m` and `s` flags | yes | yes | yes |
| the `i`, `u`, `v` and `d` flags | no | no | no |
| a modifier group (`(?i:…)`) | does not compile | does not compile | no |

- `i` is off the linear engine on all three, so a case-insensitive get_logs `grep` stays in the worker.
- On Node 20 a pattern with a lookbehind goes to the worker under the budget: the same answers, bounded. The timeout's
  words do not name a lookbehind among what keeps a pattern there.
- The stress of the A206 amendment, written again from its description (7,392 regexps; the answers compared with those
  of the same patterns before the flags were set): no crash and no other answer, ten runs of ten on each Node with
  the flags set by the script, plain and under tsx, by src/util/user-regex.ts under tsx, and by the built module. With
  `--no-regexp-tier-up` in their place the same script crashed on every one: plain, 1, 5 and 6 runs of ten (Node 20,
  22, 24), under tsx 2, 3 and 3. It crashed ten of ten in A206, so this script meets that state less often.
- The whole suite runs on all three. Four things in it held on Node 22 alone, none a fault of averi's: a pattern too large to run (10,000
  repeats run on Node 24, and past the budget on Node 20; 30,000 overflow on all), the lookbehind above, a test that
  starts a child with a flag Node 20 lacks, and a batch test that needs the React Native build's Node 22.
