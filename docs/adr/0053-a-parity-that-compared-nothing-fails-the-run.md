# 53. A parity that compared nothing fails the run

Status: accepted 2026-12-26 (the owner's decision).

## Context

A `verify` run with a layout contract prints up to three tables (rect, color, text). A table that compared no anchor said
`NOTHING COMPARED`, or counted its anchors `MISSING`, or was SKIPPED or FAILED, and the run ended there: with every
anchor's id absent from the screen both legs ended on, the reply read like a success.

## Decision

- A run asked for both platforms, whose tables together compared not one anchor, ends with a section `## parity` that
  starts with `FAILED:` and says what to do. It is a failure as a failed leg is one: a section of the reply, not an
  `isError`, so the legs' own results, the tables and the screenshots stay.
- One empty table beside one that compared fails nothing: a contract with only sizes has no colours.
- An anchor over its tolerance was compared; one missing, occluded or skipped was not. A SKIPPED or FAILED table compared
  none.
- A run asked for one platform keeps its result: only pinned values are compared there, by design. A run asked for both
  whose other leg failed is still a run on both.
- The count comes from the comparison's result (`src/run/verify.ts#parityTable`), never from the rendered text.
