# 51. A comment is written only when unavoidable

Status: accepted 2026-12-26, at the owner's request. Supersedes what ADR 0045 says of comments in `src/`: that a symbol's
doc comment holds a rule's cases, measured device shapes and residuals, and that comments are trimmed on touch, never
as a sweep.

## Context

- About half of the lines in `src/` were comments: 30 thousand of 58 thousand. Many were essays of 20 to 100 lines that
  retold ADRs, listed cases, or described other modules.
- They drifted from the code. The audits of 2026-11-12 and 2026-11-16 (docs/audits/) fixed hundreds of false ones, and a
  control sample showed that one pass finds a third to a half of them. The full review of 2026-12-26 found more.
- An agent takes a comment as fact. A false one costs more than a missing one.

## Decision

- No comment by default. CLAUDE.md, "Comments: only when unavoidable", gives the four kinds that are allowed.
- Five lines is the limit, and tests/docs/comments.test.ts refuses a longer one in `src/`, `scripts/` and `tests/`. The
  two guard files and their helper are held to it too.
- The why of a decision, its measurements and its residuals live in the ADR, the bug note or the commit message.
- The existing comments were cut by this rule in one sweep. The compiled code did not change: the syntax tokens and the
  emitted JavaScript of every file were compared before and after.

## Consequences

- What the old comments said is not in the tree any more. It is at `git show 4fd6be54:<path>`. A measurement still
  needed is copied from there into an ADR or a bug note, after checking that it still holds.
- ADRs and bug notes written before this one may point at a "doc comment" that is gone; the same command finds it.
- Whether a comment is needed and true is still a reader's judgement: the guard sees only its length and its references.
- Out of the sweep: the lab apps (`fixtures/apps`), the generated `src/adapters/android-reader-jar.ts`, and
  `AveriReader.java`, whose hash is tied to the shipped jar.
