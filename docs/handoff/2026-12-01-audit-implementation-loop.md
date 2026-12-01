# Handoff: the implementation loop over A82–A105 (2026-12-01 audit)

For the orchestrating agent that takes over after `305b172b`. The owner (writes Slovak, answer in Slovak) wants the
rows filed from the 2026-12-01 audit implemented one by one through the usual implementation loop, each covered by the
test types its row names. The whole list is handed over: after one row merges, start the next in the same turn. Stop
only for the owner decisions listed in §5.

## 0. State at handover

- `main` = `305b172b` ("docs: 2026-12-01 ten-agent audit verified — A82–A105 filed"), one commit ahead of
  `origin/main` (`2979d256`, tag v1.0.0). Unpushed. No worktrees, no agents running, no branches in flight.
- Nothing from A82–A105 is implemented yet.
- The session scratchpad is not durable: no golden base survives from earlier sessions. Cut a new one before the first
  merge (§3, step 0).

## 1. Read first

1. `CLAUDE.md`: the Comments rules (a diff re-reads the comments on and above what it changed) and the Releasing rules.
   This loop is **not** a release: do not bump, tag, push or publish.
2. `docs/plans/2026-10-30-performance-backlog.md`:
   - rows **A82–A105** in the Status table. Each row is the spec for its loop: the verified root cause, the fix and the
     tests;
   - the notes section **"### 2026-12-01 audit verified (A82–A105)"**: the order, the owner decisions, the test plan by
     type, and the lists of refuted, already-decided and "real but not filed" claims.
3. `docs/architecture-reviews/2026-12-01-ten-agent-audit.md` only for background. Its claims were **unverified**, and
   about half did not hold. Where a row and the audit disagree, the row wins: it was checked against the code. Never
   implement an audit suggestion the notes list as refuted or already decided (examples: B-22's `err.killed` alone,
   B-06's sort-by-length, P-01, P-04, P-05).
4. The ADRs each row names (`docs/adr/`).

## 2. Environment

- Use `export PATH=/opt/homebrew/opt/node@22/bin:$PATH` in every shell, yours and every sub-agent's. Node 26 crashes in
  the sandbox.
- Commands: `npm run lint`, `npx vitest run` (the full suite takes ~15 s), `npm run build`.
- Golden: `node --import tsx scripts/differential/golden.ts --corpus tests/fixtures/truth`. Inside the sandbox OCR rows
  are skipped (no Vision), which is expected.
- Mutation: `npm run mutate -- --group <g> --force`, cold, for groups `core`, `batch` (A98), `android`, `scene` and
  `lab`. Since A37 the temp dir is per checkout, so pass no `--tempDirName`.
- These failures are not regressions:
  - `wda.test.ts`'s real-`lsof` case fails with EPERM in the sandbox;
  - `git branch -d` and `git worktree remove` may print "could not lock config";
  - the sandbox can block deleting `.git/worktrees/*`. If so, hand the owner `git worktree prune` and
    `git branch -d <b>`.

## 3. The loop, per row

0. **Once, before the first merge:** cut the golden base on `main`:
   `golden.ts --corpus tests/fixtures/truth --json > <scratchpad>/golden-base-main-v10.json`. Check that
   `golden.ts --corpus tests/fixtures/truth --against <that file>` reads `## Changed: 0 checks`.
1. **Analysis (only when a row says "analyse" or the fix is not settled):** one read-only Opus sub-agent reads the
   code, the ADR and the row, and proposes a solution with evidence (file:line, a repro). You decide.
2. **Implementation:** one implementer in its own worktree:
   ```
   git worktree add -b <type>/<row>-<slug> <scratchpad>/wt/<row> main
   ln -s <averi>/node_modules <scratchpad>/wt/<row>/node_modules
   ```
   (`<averi>` is the main checkout.)
   - Model: Sonnet for S rows that are mechanical, Opus for anything touching judgement, WDA lifecycle or flow
     semantics. Every reviewer runs on Opus.
   - **TDD:** write the row's red unit test first and show it failing on `main`.
   - **Mutation-verify every new test:** break the fix, see the test fail, restore the fix.
   - The comment rule applies: fix the comments on and above the changed code in the same diff.
   - **Finish with:** lint, the full vitest suite, golden `--against` the base, the mutation group if the row touches
     a scoped module (§4), and a commit on the branch.
3. **Review loop:** an independent read-only Opus reviewer, in rounds.
   - Give it the row text verbatim, a diff command (not the diff itself) and the implementer's claimed deviations.
   - It returns a spec-conformance table, findings rated BLOCKER, MAJOR, MINOR or NIT, and
     `VERDICT: APPROVED | CHANGES REQUESTED`.
   - Fixes go back to the same implementer (SendMessage). The next round goes to the same reviewer.
   - Stop when only MINOR or NIT findings remain, at most ~5 rounds. A change that loosens a check gets a fresh
     reviewer.
4. **Code review:** the real `mattpocock-skills:code-review` skill, run through the Skill tool, with the fixed point at
   the loop's base. Never replace it with hand-rolled review agents. Fix what it reports; the reviewer verifies.
5. **Merge on `main`:**
   - Run `git merge --no-ff <branch>`, then lint, the full vitest suite and golden `--against` the base.
   - A behaviour-preserving row must give **Changed: 0**.
   - A row that is predicted to move golden (A88, A101, A103, and possibly A82 or A85) must show exactly the predicted
     rows. Then cut a new base (`-v11`, …) and gate later rows against it.
   - If the row touched a scoped module, its tests, or a module those tests import: run
     `npm run mutate -- --force`. Every module must stay at or above its floor.
   - A merge that changes `package-lock.json` (A99) needs `npm ci` on `main` first.
6. **Docs:** edit the backlog row with **python**: find the `| Axx |` prefix and assert exactly one match. Never use
   sed. Set the status to `done YYYY-MM-DD — merged <hash>: <one line>`. Add an ADR amendment if the row changed a
   decision. Commit as `docs: Axx done (<hash>)`.
7. **Cleanup:**
   ```
   git worktree remove --force <wt>
   git worktree prune
   git branch -d <branch>
   ```
   Delete only what you created. Never wipe the scratchpad's parent.
8. **Report** to the owner, in Slovak:
   - that the code-review skill really ran;
   - the main hash;
   - golden and mutation results;
   - what stays open.

   Then start the next row in the same turn.

**New findings** during a loop become new backlog rows (A106, …). They never widen the current change.

**Load rule:**
- At most ~3 implementers in parallel.
- Only one Stryker run on the machine at a time.
- No Stryker anywhere while a device run is going.
- Run the merge-time full mutate on `main` only when load is below ~15.

## 4. Order, splits and test coverage per row

The order is the notes section's. Rows within one wave that touch different modules may run in parallel (at most 3).
A row sharing a file with a row in flight waits: A84 and A97 both touch `engine.ts`; A87 and A95 both touch
`tools.ts`.

| wave | row | split / note | red unit tests (files) | golden | mutation (group, floor) | device |
|---|---|---|---|---|---|---|
| 1 | A82 | — | `tests/ui-tree/geometry-screen-size.test.ts`, `soft-keyboard.test.ts`, `read-tree.test.ts` (sheet-medium.idb truth tree) | 0 (measured) | core, geometry 95 | no (Gate C optional) |
| 1 | A83 | **A83a** code now; **A83b** lab cell + truth capture + forms live case later | `tests/adapters/android-tree-dialect.test.ts`, `tests/interact/fill.test.ts` | 0 | android, 96 | A83b: Gate B |
| 1 | A84 | **A84a** B-15 + `✗ tap` label (no ADR); **A84b** hand-off producers (ADR 0030 amendment, §5) | `tests/flow/engine.test.ts`; A84b `tests/flow/read-handoff.test.ts` read counts | 0 | not scoped | Gate B at release |
| 1 | A85 | — | `tests/ui-tree/bare-tree.test.ts` (or new `verdict.test.ts`), `tests/verify/assert.test.ts`, `tests/flow/condition.test.ts` | 0 | add `ui-tree/verdict.ts` to core | no |
| 1 | A86 | — | `tests/verify/assert.test.ts`, `tests/run/verify.test.ts` | 0 | not scoped | no |
| 1 | A87 | budget: checks in handlers, no `.positive()`; prove `superRefine` adds 0 schema bytes | `tests/ui-tree/selectors.test.ts`, `tests/mcp/tools.test.ts` (0 registry/uiTree calls), `within.test.ts` stays green | 0 | add `ui-tree/selectors.ts` to core | no |
| 1 | A88 | flips `fill.test.ts:1052` on purpose | `tests/interact/fill-refetch.test.ts` | predict the fill rows lost → landed | core, fill-refetch 98 | no (iOS A/B optional) |
| 1 | A89 | ADR 0010 amendment | `tests/interact/stroke-plan.test.ts` (+ invariant), `within.test.ts` / `scroll-rounds.test.ts` | 0 | not scoped | no |
| 2 | A90 | biggest stability row; Opus implementer | `tests/adapters/wda.test.ts` (5 cases in the row), `idb-helper.test.ts` | 0 | not scoped | Gate C before release (owner, or agent under the 2026-11-12 grant) |
| 2 | A92 | — | `tests/mcp/lifecycle.test.ts`, `server.test.ts`, `registry.test.ts` | 0 | add `mcp/lifecycle.ts` to core | no |
| 2 | A93 | do NOT use `err.killed` alone without the ocr probe change | `tests/adapters/exec.test.ts`, `tests/verify/ocr.test.ts`, failure-text tests | 0 | add `adapters/exec.ts` to core | no |
| 2 | A94 | re-run the two failing files with `TMPDIR` under `$HOME` | `tests/adapters/failure-text.test.ts` | 0 | core, failure-text 97 | no |
| 2 | A98 | mutation config + ADR 0038 amendment; record cold timings per group | `tests/mutation/group.test.ts`, lab-run.ts kill tests, ledger parity test | n/a | all groups cold | no |
| 2 | A91 | measure the host-vs-guest `date +%s` gap first | `tests/adapters/android.test.ts`, `tests/mcp/tools.test.ts`, app-health tests | 0 | not scoped | emulator-5554: one check |
| 3 | A95 | after A84 and A87; tools.ts budget (§5) | pins in `tests/mcp/tool-descriptions.test.ts` (row lists them) | n/a | n/a | no |
| 3 | A96 | — | widen `tests/docs/references.test.ts` PROSE and `path-hygiene.test.ts` HELD_TREES | n/a | n/a | no |
| 3 | A59 | owner accepted 2026-12-01: ADR 0020 status lines + one amendment (D32 pins, TL5 corollary); no citation edits | `tests/docs` (references.test.ts resolves the amendment's `file.ts#symbol`), `npm run lint` | n/a | n/a | no |
| 4 | A97 | — | `tests/flow/engine.test.ts`, `credentials.test.ts`, `load.test.ts`, `config.test.ts`, `condition.test.ts` | 0 | not scoped | no |
| 4 | A99 | `npm ci` after the lockfile change; Gate A `release:smoke` | `tests/release/pack-files.test.ts`, `tests/util/duration.test.ts` | 0 | lab, pack-files 96 | no |
| 4 | A100 | — | `tests/adapters/discovery.test.ts`, `android.test.ts` | 0 | android | no |
| 4 | A101 | — | `scroll-end-turn`, `course`, `motion-region`, `scroll-rounds` tests | predict the dim-wording rows | not scoped | no |
| 4 | A102 | — | `standing`, `draw-order-reading-order`, `window-mark`, `read-tree` tests | 0 (measured) | scene: standing 93, reading-order 86 | no |
| 4 | A103 | reply text changes | `assert`, `text-parity`, `color-parity` + layout-contract tests | predict the content-line rows | not scoped | no |
| 4 | A104 | updates the sleep pins `fill.test.ts:159`, `:1709` | `fill-verdict`, `fill-type`, element-spec tests | 0 | core: fill-verdict 97, fill-type 91 | no |
| — | A105 | waits for the owner (§5) | — | — | — | lab cell + Gate B + A/B |

**Test types, the rule for every row:**
- **Unit:** first, red on `main`.
- **Recorded truth tree:** where the bug shows on one.
- **Golden `--against`:** Changed 0, or exactly the predicted rows.
- **Mutation:** the group of every scoped module touched. Add the four pure leaves named above to `core`, each with a
  floor set from its first cold run, two under the whole-number score as before.
- **Doc tests:** `tests/docs/*` run in the full suite.
- **Device:** only where the table says so, one agent per device. Agents may restart emulator-5554 and the averi-lab
  simulator for verification under the owner's 2026-11-12 grant. Never erase, wipe or `pm clear` them. Report every
  restart.

## 5. Owner decisions: ask, and meanwhile go on with the other rows

1. **Tool-surface budget:** 2 bytes are free (31,748 / 31,750, `tests/mcp/tool-surface-budget.test.ts`). A95's
   `tools.ts:513` sentence needs ~20–35 bytes. First try a trim elsewhere in the descriptions that keeps every pinned
   phrase. Only if that fails, ask the owner to raise `BUDGET_BYTES`.
2. **A84b:** make the optional probe and `branch:` hand-off producers, which amends ADR 0030's Producers list. Draft
   the amendment in the branch and get the owner's yes before the merge.
3. **A105** (keypad `type_pin`, ~N+1 dumps instead of 2N): crosses ADR 0030's "no action since" rule. Do not start it
   until the owner decides.
4. **ADR 0020's "Status: proposed"**: decided. The owner accepted it on 2026-12-01, with the D32 amendment and
   the "lab check does not judge with the code under test" corollary. It is backlog row **A59**, an S docs loop in
   wave 3 beside A96, done exactly as A59 spells it out.

## 6. At the end of the list

- Report the full list of merges to the owner, with what stays open: A83b, A84b and A105 if not yet decided, and the
  device checks.
- Hand over the push command:
  `git fetch origin && git merge-base --is-ancestor origin/main main && git push origin main`.
- A release (1.0.1 / 1.1.0) happens only when the owner asks, and then follows `docs/release.md` from the top
  (gates A, B, C).
