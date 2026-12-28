# averi

An MCP server (stdio, `bin` dist/mcp/server.js) that lets coding agents verify mobile app changes on iOS simulators and
Android emulators. TypeScript, Node 20+; `npm run lint`, `npm test`, `npm run build`. README.md for users,
ARCHITECTURE.md for the design, docs/adr/ for the decisions behind it.

## Comments: only when unavoidable

Write no comment by default. First make the code say it: a better name, a type, a named constant, a test. A comment is
allowed only when a competent reader would otherwise break the code or wrongly "fix" it, and it is one of:

- a deliberate choice that looks like a mistake, or an ordering or invariant that nothing enforces;
- a fact about iOS, Android, adb, idb, WDA or another tool that the code works around, or the reason of a magic number;
- a unit or format the name and type do not tell;
- a short pointer to the record that explains it (`docs/adr/00NN`, a docs/bugs note).

Never comment what the code does, who calls it, how another module behaves, which cases exist, or its history,
measurements, backlog ids and residuals: those go to the commit message, the ADR or the bug note.

- One line is the aim, five the limit.
- A change that touches code re-reads the comments on and above it, and deletes each one that is false, unneeded or
  cannot be checked. When in doubt, delete.
- Name code as `path.ts#symbol`, never by line.

tests/docs/comments.test.ts and references.test.ts refuse the mechanical kinds (over five lines, missing paths, line
pointers, names no code holds, review labels, caller phrases); need and truth are the reviewer's to check. A
comment audit reads only the diff since the last record in docs/audits/. Reasons: docs/adr/0051.

## Releasing: binding

Any request to release averi, publish it, tag it, or bump its version, however it is worded, means following
**docs/release.md** from the top:

- Run gates A (off-device), B (Android: the `averi_lab` AVD on emulator-5554, and the `averi_lab37` AVD, normally
  emulator-5556, passed as `--serial37`, for the `react-native-dev` block alone) and C (iOS, which the owner runs
  outside your sandbox) on one clean `main` equal to `origin/main`. The lab runs are part of every release: `npm run truth:lab` (Gate B, yours:
  one command that runs every Android live group, passing only on exit 0) and `npm run truth:lab:ios` (Gate C, the
  owner's). They are not optional and do not run on a schedule.
- Commit no version bump and no release record before A, B and C have passed. A failing gate stops the release, and so
  does an unproven one (exit 3, past its bound, or the device not up). Report it, and do not fix forward inside the
  release. Only the owner may waive Gate C (no lab simulator), never you; a waived Gate C is stated in the record and
  in the release commit's message.
- Never start, restart or wipe an emulator or simulator to get a gate through. If one is not up, stop and tell the
  owner.
- Never tag, push or `npm publish`. Prepare the `chore(release): X.Y.Z` commit and the docs/releases/vX.Y.Z.md record,
  then hand the owner the commands.
