# 50. A reader on the device answers Android's trees

Status: accepted 2026-12-25 (performance backlog row A255, docs/plans/2026-10-30-performance-backlog.md; the go is
A251's, measured on API 33 and 37). Implemented; not yet run on a device as the product's own read.

## Context

- Every Android verb is bound by `uiautomator dump`: about 2 s a read, two reads in a tap, three in a fill. Of those 2 s
  the walk of the tree takes a few milliseconds. The rest is a process that starts, connects to `UiAutomation`, waits for
  a second without an accessibility event and ends.
- A251 measured a process that stays: a read on a quiet screen 5 to 8 ms against 1.9 to 2 s, one after a tap 1.0 s against
  1.9 s, the same tree on 87 of 87 lab cells, no stale read in 200 text changes, no wrong settle in 60 moving trials.
- Only one process may hold `UiAutomation`. While averi's reader does, a `uiautomator dump`, Maestro or Appium cannot.
- The rules around a read were set while each took 2 s. A faster one must not make a verdict wrong: where speed and a
  right verdict conflict, the verdict wins.

## Decision

**A read goes to one long-lived `app_process` reader per adapter. It answers by the dump's rule, and whatever goes wrong
with it, the same read goes through `uiautomator dump`.**

1. **Shipped inside `dist`.** `adapters/android-reader/AveriReader.java` is the one source.
   `npm run build:android-reader` compiles it (`--min-api 33`) into the generated `adapters/android-reader-jar.ts`:
   the dexed jar in base64, with the source's hash and its own. A user needs no JDK and no build tools. A unit test fails
   when the source and the module disagree. The measuring scripts push the same jar.
2. **One per adapter, started late.** The first tree read is a dump, and the reader starts behind it; nothing starts with
   the server. The jar goes to `/data/local/tmp` under its content's hash, only when a file with that sum is not there.
   It ends with the adapter's `dispose`, with the host (its stdin closes), and by a backstop on the process's `exit`.
   Another averi version's jar (8 KB) stays there.
3. **It lets `UiAutomation` go after 1 s without a read** (`android-reader.ts#IDLE_MS`). Longer than the 500 ms between
   two reads of a poll, so a poll connects once. Short, because another tool started after averi's answer takes most of a
   second before it asks. One that asks within that second fails once, as it does beside any other holder.
4. **The dump's rule for "at rest".** A read answers after 1 000 ms without an accessibility event, counted from the later
   of the last event and the end of averi's last action, and gives up at 10 s. The node cache is cleared first. The XML
   goes through the parser the dump's goes through, so `treeReadSettles` stays true.
5. **Everything is an action unless it says it asks.** `AndroidAdapter` runs every adb command through one method. A
   command counts as an action, from its start until it ENDED, unless its call says `asks`. A method added later is
   therefore an action by default, and at worst makes a read wait. tests/adapters/android-reader-wiring.test.ts goes
   through every member of the adapter's surface.
6. **Falling back.** Reading is safe to repeat. A reader that does not start, dies, cuts its answer or does not answer is
   ended first (asked, then killed on the device too: a dump cannot run while it holds `UiAutomation`), and that read is a
   dump, with the dump's own diagnosis if it fails as well. Two such failures in a row turn it off for the process, with
   one line on stderr. "Busy" does not count: the read waits 1.2 s, for another averi's reader to let go, and dumps.
   `null-root` and `not-quiet` are answers, not failures: they become the words a dump prints for them.
   The longest a read can take is 33 s (15 s of reader, 3 s to end it, 15 s of dump), twice in a process at most.
7. **Below API 33 there is no reader**, silently and once per adapter: the jar needs 33 and nothing older was measured.
   `AVERI_ANDROID_READER=off` turns it off everywhere (SETUP.md).
8. **Trees only**: `uiTree` and the "Open with" chooser's one read. No input and no screenshot.

## What leaned on the two seconds

A dump's snapshot falls about 1.7 s after it starts. The reader's falls at the end of the read: at least a second after
averi's last action, and at once on a screen already quiet.

| Who | What it had | What it has now |
|---|---|---|
| a settle's two samples | a second of quiet between two snapshots | the whole cadence, 500 ms, between them, and before the read that follows the budget. A dump path pays that too, about 0.5 s a settle |
| a fill's read-back | five reads about 2.7 s apart before it types again or fails | reads that start 3 s apart (`fill-type.ts#LATE_INPUT_MS`) where typing may arrive late |
| a clear's one re-read | the same | the same 3 s |
| a scroll that moved nothing | a snapshot 1.7 s after each stroke | a read that ends 2 s after it (`scroll-rounds.ts#LATE_CONTENT_MS`): a sooner one is taken again before it counts toward "exhausted", stuck or the end turn |
| a presented screen's confirming read | about 2.1 s | the same 2 s |
| `wait:`, detects, asserts | the pause after a read, 150 ms at least | what is left of `pollMs` after a read, 150 ms at least, as on iOS. No busy loop |
| the last look before a wipe (ADR 0033) | dumps | dumps: while a wipe is ahead every read is `unhurried` and goes through `uiautomator dump` itself |
| the held "no" with no wipe ahead | few reads over 2 s | many reads over the same 2 s, as on iOS |
| the capture pair and its tree | 2 s between the tree and the frame | about 1 s or less: better |
| a tap's check of what covers its point | a tree about 0.6 s old | a newer one: better |

tests/interact/fast-tree-read.test.ts and tests/flow/wipe-timing.test.ts hold the risky ones on a fake clock.

**ADR 0030's hand-overs.** A249 is withdrawn: a fill's or a scroll's last read is no longer offered to a settle. A fresh
read is cheap now, and the offer moved the last look before a press earlier. A247 and A250 stay.

**`swipeScreen`'s tree read** is unchanged.

## Considered

- **Keeping the wipe's reads on the reader, spaced as dumps were.** Rejected: a sum of pauses that has to equal a dump's
  length is easy to get wrong, and a wrong wipe costs the app's data. A warm ensure whose ladder can wipe therefore still
  starts with a dump. That is the known cost.
- **A mark in each method that acts.** Rejected: a method added later would forget it.
- **Starting the reader before the first read.** Rejected: averi would hold `UiAutomation` before anyone asked for a tree.

## Risks, accepted

- The first read after a launch snapshots about 0.7 s sooner than a dump did. A screen that is quiet for a second and
  then changes is read before the change.
- A suggestion list that comes by itself later than about 1.5 s after the typing is not seen by the next tap's settle.
- Content that moves without an accessibility event is read as still, as by a dump (ADR 0021, decision 7), on two
  snapshots 0.5 s apart instead of 2.
- A `wait:` with a very short timeout loses the time its last dump ran past it.
- A tool that asks for `UiAutomation` within a second of averi's last read fails once.

## Unproven

No device has run this. To prove: the shipped jar on API 33 and 37 through `npm run truth:measure:android-reader`; on
API 33 the live groups through `npm run truth:lab` (from main) and `scripts/perf/baseline.ts` with the reader off and on.
Those two take the `averi_lab` AVD only, so on API 37 the host's side (`AndroidReader`: its start, its fall back, its
count of averi's actions) stays unproven by them; the measuring script talks to the jar through `ReaderSession` alone.
