# 49. The listed tool surface grows only by trimming

Status: accepted 2026-12-12 (backlog row A204, docs/plans/2026-10-30-performance-backlog.md). Descriptions and
skill/references/tools.md only: no tool behaves differently and no reply changes; golden unchanged.

## Context

- Every agent session pays for the server's `instructions` and the whole `tools/list` result before its first call,
  and pays again on every turn that carries them. D12 (f8b62f5b) took that surface from 73,447 to 29,513 bytes
  (~18.4k to ~7.4k tokens): shared rules said once in the instructions, each description its tool's contract and the
  rules an agent must not break, the rest in skill/references/tools.md, which no session loads unasked.
  tests/mcp/tool-surface-budget.test.ts held the total to 31,000 bytes.
- The budget was then raised five times, each by the bytes one change needed: 31,500 for scroll_until's `within`
  (D78, ADR 0010), 31,750 for launch_app's WebDriverAgent sentence (A41d), 31,786 for ui_snapshot's third bare reading
  (A124), 31,845 and 31,873 for launch_app.intent's and swipe.durationMs's schema words (A130, A134). A171 then met the
  budget by trimming. By A204 the surface was 31,873 bytes of 31,873: any change to a description had to trim first,
  and nothing said where a trim should come from, so each raise was the easy way out.
- Much of the surface was the long tail: what a reply already says when it happens (a refusal's cases, a hint's
  wording, the wipe count line), per-platform and per-tree-source mechanics, and marks an agent meets only when it
  reads a tree that surprises it. tools.md said all of it, in more detail.

## Decision

**The budget is not raised. A description, or a schema's words, grows only by trimming another clause or by moving
detail to skill/references/tools.md. Each description keeps what an agent needs to choose the tool and call it right
the first time, and the rules tests/mcp/tool-descriptions.test.ts pins (`KEPT` and the owners' quoted sentences).
What moves: detail an agent needs only once a reply has told it something went wrong, edge-case wording, per-platform
mechanics. A fact moves only to where tools.md already says it, or tools.md gains it in the same change; none is
dropped. The headroom under the budget is for a change in flight, not a target to fill.**

The long tail moved under this rule, 2,704 bytes (8.48 %, ≈680 tokens a session), from 31,873 to 29,169 bytes. The
budget is now 30,045: the new total plus 876 bytes (3.0 %). Each fact below was already in its tool's tools.md
section, but for one, which tools.md gained:

- launch_app: the ⚠ clearState line counting the session's wipes (a reply line).
- ui_snapshot: idb's stuck tree failing the call; the one re-read of an unreadable first read; which ids idb drops
  (React Native, SwiftUI `.contain`, UIKit), shortened to "drops some ids (RN text, containers)"; the meaning of
  `clipsDescendants`, `clippedOut`, `scrollAxis` and of the root's dialect marks (`unclippedFrames`,
  `flatList`, `activeWindowOnly`, `boundsCutAtScreen`, `presentationsJudged`), each now named with the pointer. What
  `presentationsJudged` says of a layer with no `presentation` mark is the one fact tools.md gained.
- tap: the refusal's case list, the covered target tapped on its uncovered part, and the reading-order screenshot
  judgement, folded into one sentence; the active-window hint's quoted words (the reply quotes them); which
  keyboardDismiss entry is tapped first.
- type_text: the dropped clear-fill retried once; the ⚠ naming the nearest input.
- scroll_until: the reading-order screenshot judgement.
- assert: the cover list, shortened; idb's colour region read as the screen
  beside it; the appAlive health line; a never-measurable assert failing after one read.
- verify: `asserts` now says it takes assert's specs (the same schema, listed once in full under assert); `contract`
  lost the aspect-off reason, `tolerance_aspect_pct`'s default, the anchors without bg and the OCR fallback, which its
  tools.md argument line keeps after the schema's words.

tests/mcp/tool-surface-budget.test.ts states the rule beside `BUDGET_BYTES`. The three description pins that held
moved wording (ui_snapshot's dialect marks, its `activeWindowOnly`, tap's active-window hint) now pin the names in the
description and the meaning in tools.md, where the tests already held it.

What stays, though tools.md says it too: a fact no reply tells the agent. A tap past idb's scroll-view clip succeeds on
whatever lies there, and an ocr reading folded for typographic punctuation or diacritics passes; both stay in their
descriptions, pinned in `KEPT`. ui_snapshot keeps what `readingOrder` and `cutBounds` mean, since an agent reads them
straight off the tree it asked for (review round 1).

## Consequences

- A change that needs room trims or moves in the same diff, and its record says what moved. Raising the budget takes a
  new amendment here, with a measurement of what the surface costs and what the bytes buy.
- Once a reply has told an agent something went wrong, the wording is in the reply and the case is in tools.md; the
  description points there. The instructions already send an agent to tools.md (their last line).
- tools.md is the only place that holds some facts now. Its pins in tests/mcp/tool-descriptions.test.ts and
  tests/docs/tools-arguments.test.ts keep it in step with the code.

## Amendment: room freed comes off the budget (A212, 2026-12-12)

A raise is a one-line edit, and a trim that leaves its room under the budget leaves it for the next change to spend.
tests/mcp/tool-surface-budget.test.ts now fails when the surface sits more than 5 % (`HEADROOM_MAX`) under
`BUDGET_BYTES`, and its message names the number to lower it to (the surface plus about 3 %). A trim therefore lowers
the budget in the same diff, and the budget only goes down unless an amendment here raises it.

## Amendment: the moved facts pinned in tools.md (A213, 2026-12-12)

A204's reviewer checked by hand that each fact the descriptions lost is still in its tool's tools.md section.
tests/mcp/tool-descriptions.test.ts now does it: `MOVED` holds one phrase of tools.md per fact in the list above, read
from the tool's own section, so an edit of tools.md that drops one fails there. A later move adds its facts to `MOVED`
in the same diff.
