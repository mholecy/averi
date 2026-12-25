# 50. A reader on the device answers Android's trees

Status: accepted 2026-12-25 (performance backlog row A255, docs/plans/2026-10-30-performance-backlog.md; the go is
A251's, measured on API 33 and 37). Implemented and run on both lab emulators (below).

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
   the dexed jar in base64, with the source's hash and its own. A user needs no JDK and no build tools. A unit test
   fails when the source and the module disagree. Where the JDK and build tools the module names are installed, a test
   also builds the jar anew and compares the bytes; elsewhere it is skipped and says why. The measuring scripts push the
   same jar.
2. **One per adapter, started late.** The first tree read is a dump, and the reader starts behind it; nothing starts with
   the server. The jar goes to `/data/local/tmp` under its content's hash. The sum of the file there is checked
   before each start, and it is pushed again when it differs.
   It ends with the adapter's `dispose`, with the host (its stdin closes), and by a backstop on the process's `exit`.
   Another averi version's jar (8 KB) stays there.
3. **It lets `UiAutomation` go after 1 s without a read** (`android-reader.ts#IDLE_MS`). Longer than the 500 ms between
   two reads of a poll, so a poll connects once. Short, because another tool started after averi's answer takes most of a
   second before it asks. One that asks within that second is refused, as beside any other holder. averi's own dump
   (another averi server on the same device) is tried once more after 1.2 s (`android-reader.ts#BUSY_WAIT_MS`), by when
   a reader without a read has let go, with averi's reader off too; other tools fail unless they try again.
4. **The dump's rule for "at rest", and never an earlier look than a dump's.** A read answers after 1 000 ms without an
   accessibility event, counted from the later of the last event and 1 000 ms past the end of averi's last action
   (`android-reader.ts#AFTER_ACTION_MS`): so 2 s after an action at the earliest, a launch included, and 1 s after an
   event of the app's. It gives up at 10 s. The node cache is cleared first. The XML goes through the parser the dump's
   goes through, so `treeReadSettles` stays true.
5. **Everything is an action unless it says it asks.** `AndroidAdapter` runs every adb command through one method. A
   command counts as an action, from its start until it ENDED, unless its call says `asks`. A read asked while another
   call's action runs waits for its end, 10 s at most: an install takes minutes. A method added later is an action by
   default. At worst that makes a read wait 2 s and holds a press that follows another to 4 s (below).
   tests/adapters/android-reader-wiring.test.ts goes through every member of the adapter's surface.
6. **Falling back.** Reading is safe to repeat. A reader that dies, cuts its answer or does not answer is ended first
   (asked, then killed on the device too: a dump cannot run while it holds `UiAutomation`), and that read is a dump, with the dump's own diagnosis if it fails as well. Two such failures in a row turn it off for the adapter, and
   two reads without an answer turn it off for that device in the process, whatever was answered between them, with one
   line on stderr. So the longest read, 34 s (1 s after an action, 15 s of reader, 3 s to end it, 15 s of dump), comes
   twice a device in a process at most; another call's action still running adds up to 10 s.
   - A reader that does not start counts as a failure too. One that never said hello has told no process id, so only its
     stdin is closed, which ends it, and its `adb shell` killed. It holds no `UiAutomation`: it takes that at its first
     read.
   - "Busy" does not count: the read waits 1.2 s, for another averi's reader to let go, and dumps.
   - `null-root` and `not-quiet` are answers: they become the words a dump prints for them.
   - A device that does not answer, or whose Android is not up yet (`sys.boot_completed`), gets no start and no count.
   - A reader found gone before it was asked (`adb kill-server`, an emulator that restarted) does not count. That read is
     a dump and another reader is started, not sooner than 1 s after, then 2 s, up to 60 s; one that lived 60 s resets it.
7. **Below API 33 there is no reader**, silently and once per adapter: the jar needs 33 and nothing older was measured.
   `AVERI_ANDROID_READER=off` turns it off everywhere (SETUP.md).
8. **Trees only**: `uiTree` and the "Open with" chooser's one read, which keeps to the chooser's own bound, reader and dump
   together. No input and no screenshot.
9. **A press waits for the last one to be answered.** See below.

## What leaned on the two seconds

**When a dump looks.** Measured (docs/truth/live-records/android-reader, the `timing` legs): a dump asked for right after
a tap took 1 919 to 2 003 ms in all on API 33 and 1 966 to 1 990 ms on API 37 (two runs of 5 each). By AOSP's source a second of that is its
wait. Not measured: where the other 0.9 to 1 s lies, before the snapshot or after it. The estimate is 0.7 s before, so a
snapshot at 1.7 s; the records do not support it (a bare `app_process` starts and connects in about 0.1 s), and they
only bound the snapshot: before the dump's end, at about 2 s. The reader takes the bound. Its look after an action is 2 s after it, later than
any recorded dump's, about 0.3 s later than the estimate. On a device slower than the two emulators a dump may look later.

The reader's snapshot falls at the end of the read, and on a screen already quiet, with no action of averi's in the last
2 s, at once.

| Who | What it had | What it has now |
|---|---|---|
| a settle's two samples | a second of quiet between two snapshots | the whole cadence, 500 ms, between them, and before the read that follows the budget. After a dump no floor, as before (ADR 0029, A247) |
| a tap after a tap | the second snapshot at most 4 s after the press | 4 s, unless the screen has answered the press (below) |
| a fill's read-back | five reads about 2.7 s apart before it types again or fails | reads that start 3 s apart (`fill-type.ts#LATE_INPUT_MS`) where typing may arrive late |
| a clear's one re-read | the same | the same 3 s |
| a scroll that moved nothing | a snapshot 1.7 s after each stroke | 2 s after it, as after every action |
| a presented screen's confirming read | about 2.1 s | a pause of 2 s before it (`scroll.ts#CONFIRM_AFTER_MS`): averi did nothing meanwhile, so decision 4 does not cover it |
| `wait:`, detects, asserts | the pause after a read, 150 ms at least | what is left of `pollMs` after a read, 150 ms at least, as on iOS. No busy loop |
| the last look before a wipe (ADR 0033) | dumps | dumps: while a wipe is ahead every read is `unhurried` and goes through `uiautomator dump` itself |
| the held "no" with no wipe ahead | few reads over 2 s | many reads over the same 2 s, as on iOS |
| the capture pair and its tree | 2 s between the tree and the frame | about 1 s or less: better |
| a tap's check of what covers its point | a tree about 0.6 s old | a newer one: better |

tests/interact/fast-tree-read.test.ts and tests/flow/wipe-timing.test.ts hold the risky ones on a fake clock.

**ADR 0030's hand-overs.** A249 is withdrawn: a fill's or a scroll's last read is no longer offered to a settle. A fresh
read is cheap now, and the offer moved the last look before a press earlier. A device that only dumps (API below 33, or
the reader off) loses what A249 saved: one dump, about 2 s, in a tap or fill right after a fill or `scroll_until`. A247
and A250 stay.

**`swipeScreen`'s tree read** stays: it is the only witness of which way up the screen is, and without it a swipe on a
turned device is drawn over the wrong box. By the reader it costs little on a quiet screen.

## A press waits for the last one to be answered

`tap go` sends a request and shows nothing; 2 to 4 s later a new screen comes with a `go` of its own. By dumps the next
`tap go` took its last look about 3.7 s after the press by the estimate, before 4 s for certain, and mostly met the new
screen. By the reader it would be done in 2.5 s and press the first `go` again: a form sent twice.

So `resolve.ts#resolveSettled` gives a press's target only once 4 s (`PRESS_ANSWER_MS`: two dumps) have passed since the
last press ended, while either holds:

- (a) the settled tree lists the same as the tree the last press was made on (`screen-identity.ts#treeFingerprint`:
  role, texts, id, value and place of every node);
- (b) the target is what was just pressed: it lies on the place, or has the role and id of a node the press fell on (without an
  id its role and label), wherever it is now. A banner may have moved it, and the press may have changed its label.

Once the screen has changed and the target is another, two reads that agree are enough. While it waits it goes on
reading by the reader, every 500 ms: each is a fresh look, so under (a) an answer ends the wait early, and the last
one is no older than a dump's would be. A dump path is not held: its own length does this.

The tree that gives the target is the one asked, also when it is the one read past the budget. So a `timeout` shorter than
the hold does not cut it short: the point comes about 4 s after the press, past the timeout, as two dumps gave it. An
answer that moves the target as the time runs out gets one more read to agree with.

- **`type_pin`** takes (a) and not (b): a repeated digit is meant. A keypad that shows a dot for each digit stays fast;
  one that shows nothing is held after each.
- **The last press is remembered in one place**, the adapter (`press-memory.ts#PressMemory`), where every tap, long press
  and enter key ends, from a flow, a tool call, a selector, coordinates or an optional step. A failed command counts:
  it may have pressed. A launch that clears the state, a terminate and an install clear it. A warm launch and a deep link
  do not: the app may still be running, with the request under way.
- **What is not known counts as unanswered.** No tree within 3 s before the press, or another action of averi's between
  that tree and the press, or after the press: a swipe, typing or a hidden keyboard changes the screen by itself, and that
  is no answer. The next press is held.
- **Focus, enabled, checked and selected are not compared.** A press that changes only those counts as unanswered. That
  can only wait longer, never press sooner, so it is safe to leave them out.

tests/flow/press-answered.test.ts runs the case at delays from 0.5 to 3.5 s, for each way of pressing, by reader and dump.

**Still exposed.** A change that is not the answer passes for one: a spinner, a ticker, a re-flow, while the old target
elsewhere is still there and still works. A random comparison of the two paths found it: another target on a changed
screen is pressed from about 2.5 s after the last press, against about 3.7 s by dumps. This is accepted. The app has
visibly answered, and holding every press for 4 s would give up most of the gain. Where a flow's next target is on a
screen that is still to come, a `wait:` for something of that screen between the two steps closes it. An answer later
than 4 s is missed on both paths, as before. **iOS has the same exposure, and more of it**: its reads are fast and its
presses are not held by this rule. That is unchanged here.

## Considered

- **A dump as the second look after a press.** Rejected: waiting with fresh reads is as late and ends sooner when the
  screen answers.
- **Keeping the wipe's reads on the reader, spaced as dumps were.** Rejected: a sum of pauses that has to equal a dump's
  length is easy to get wrong, and a wrong wipe costs the app's data. A warm ensure whose ladder can wipe therefore still
  starts with a dump. That is the known cost.
- **A mark in each method that acts.** Rejected: a method added later would forget it.
- **Starting the reader before the first read.** Rejected: averi would hold `UiAutomation` before anyone asked for a tree.

## Risks, accepted

- A suggestion list that comes by itself later than about 2.5 s after the typing is not seen by the next tap's settle.
- Content that moves without an accessibility event is read as still, as by a dump (ADR 0021, decision 7), on two
  snapshots 0.5 s apart instead of 2.
- An `assert` or `wait:` whose element comes just after the deadline fails. Its last dump, started before the deadline,
  ran up to 2 s past it and could still see the element; the reader's last read ends at the deadline or soon after. The
  timeout asked for is now about the time given.
- A tool other than averi that asks for `UiAutomation` within a second of averi's last read is refused. Two averi
  servers that both keep reading one device can still meet: a dump is refused twice when the other's poll outlasts 1.2 s.

## Proven on the lab emulators

2026-12-25, commit 3f091321, `averi_lab` (API 33) and `averi_lab37` (API 37):

- `npm run truth:measure:android-reader` on both: every leg of the shipped jar passed. The trees are the dump's character
  for character on 87 of 87 cells, 0 stale reads in 200 text changes, 0 wrong settles in 60 moving trials (records:
  docs/truth/live-records/android-reader).
- `npm run truth:lab` on API 33: 336 cases, no difference that was not known, and no reader turned off. Among them
  `type_pin` on pads that move or re-deal their digits, 1.5 s after the press too.
- `scripts/perf/baseline.ts` before and after, on both: 162 of 162 runs ok on each, 20 to 78 % less time in eight of nine
  scenarios, a scroll 5 % (the table is in the backlog, "A255 on the lab emulators").

## Unproven

The live groups take the `averi_lab` AVD only, so on API 37 what averi says and does by the reader is seen in the nine
speed scenarios alone. No physical device has run it.
