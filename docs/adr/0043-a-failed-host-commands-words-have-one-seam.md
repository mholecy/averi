# 43. A failed host command's words have one seam: `ExecError`'s message

Status: accepted 2026-11-06 (performance backlog rows D70 and D65, docs/plans/2026-10-30-performance-backlog.md). The
kinds of reply below change on purpose, listed below with their bytes and pinned. Every other failure is byte-identical. No
tool description changes. Amended 2026-12-01 (A94): the host's own temporary folder. Amended 2026-12-02 (A103): an
assert's content line says a labelled node's value, and a secure input's partly masked text by its length.
Amended 2026-12-02 (A111, folded into the A94 amendment): the own home ends at a sentence's dot, as an own temporary
folder does. Amended 2026-12-02 (A109): a crash's signal is no answer either, a signal-killed `adb get-state` names
its signal, and ExecError is built from one object. Amended 2026-12-03 (A147): an assert's contains-hint says its
subject's partly masked input reading by its length too, and node-words names the subject. Amended 2026-12-03 (A149):
`ui_snapshot`'s JSON is the tree, and a secure input's partly masked reading in it is a declared residual. Amended
2026-12-04 (A157): `ui_snapshot` prints that reading all bullets, and its filter matches what it prints. Amended
2026-12-11 (A163): a revealed password, measured, is no secure input; a Material password field hidden is one over its
plain text. Amended 2026-12-11 (A189, with A180 and A181): a secure input's reading with no bullet is printed all
bullets too, and every selector and assert matches a masked reading as printed. Amended 2026-12-11 (A166): an idb tree
read that failed says what failed first. Amended 2026-12-12 (A214): appinfo's failing stderr recorded on a device, the
shape A208 assumed. Amended 2026-12-22 (A229): a failure whose cause averi knows starts with a headline. Amended
2026-12-23 (A192, iOS): a secure field reads empty where its source names the placeholder; idb's stays masked. Amended
2026-12-25 (A192, Android): from API 34 on the dump names the hint, measured; what is said of it stands. Amended
2026-12-26: the device logs averi prints hide the configured credentials.

## Context

- An `ExecError`'s message was `Command failed (exit N): <argv>⏎<stderr>`, quoted as it stood by every tool (the MCP SDK
  turns a thrown error's `message` into the `isError` reply; no handler catches) and by the flow's guard. So idb's Python
  traceback reached the agent whole, about 27 lines of frames, with the host's home in each (D70;
  `tests/fixtures/idb-ui-text-no-keycode-traceback-b1d-stderr.txt`).
- The readers of an `ExecError`, grepped 2026-11-06. By `stderr`, `exitCode`, `timedOut`, `stdout`: `pgrepVerdict`,
  `pgrepReason`, `NO_FRONTMOST`, `PLUTIL_NO_SUCH_KEY`, the dump's and `get-state`'s diagnosis, `runStart`, `writeBuildLog`,
  OCR's `timedOut`. By `message`: words quoted on (a capture's caller and the flow's lines, through
  `util/error-message.ts#errorHeadline`; wrapped `new Error(…: ${errorMessage(e)})`,
  `failedLookMessage`, `idbScreenshot`'s first line) and one detector, OCR's `/\bEAGAIN\b/` on a spawn failure, which holds
  no traceback, typed text or host path. **No detector parses what changes.** So the seam can be the message itself.
- `simctl openurl` with a scheme no app takes exits 115, and the agent read simctl's trace (D65; batch-4, batch-9,
  batch-13 2/2 byte-identical, and `nosuch://nothing` on 2026-10-07).
- Whether the argv stays had to be decided, and that decision found a leak (below).

## Decision

**`ExecError`'s `message` is `adapters/failure-text.ts#commandFailureText(failure, host)`, a pure function (`host` is `{home, tmp}`, see the A94 amendment); its fields
keep every byte.** `command`, `stderr`, `stdout`, `exitCode`, `timedOut` and `cause` are unchanged for detectors and for
`writeBuildLog`. There is no per-call wrapping and no catch in `mcp/`: a wrapped error, a first-line quote and the flow
get the same words because all of them read `message`. Three readers quote `stderr` itself instead: `android.ts`'s dump diagnosis and `ios-liveness.ts#pgrepReason` its last
line, `android.ts`'s `get-state` diagnosis the whole trimmed stderr less its `Command failed:` and `error:`/`adb:` prefix.
They pass it through the exported `withoutHostPaths` (`exec.ts#hostPathsOut` on Android; IosAdapter hands the host's paths to
`pgrepReason`, which stays a pure leaf, ADR 0038's D33), their bytes otherwise unchanged; none is a typing. `android-start.ts` quotes `am`'s lines, the
device's words, and is left as it is. Rejected: a text function at the MCP boundary. Replies that quote
a failure without throwing (`FAILED:` sections, an assert's fail-closed sentence, a `⚠ screenshot:` line) would need
their own call, and text already wrapped would have to be parsed back. The message's stack header, written once at
construction, holds the same words.

The function does three things to exec's shape and nothing else:

1. **A Python traceback in stderr shrinks to one line**, `<tool> crashed: <exception> (Python traceback left out: run the
   command by hand, with the real text and paths, to see it)`. The exception is the first line at the margin of the last
   `Traceback (most recent call last):` header, so a chain's last traceback and an exception group's margin read right,
   and only the first line of a long message is kept. A traceback cut before its exception says `<tool> crashed (…)`. The
   tool is the argv's first word's last segment, and for `xcrun` what it runs. Lines around the traceback, the log line
   `… [ERROR] - root - Exception thrown in main` among them, are dropped with it: the reply says the crash, and `stderr` keeps the rest. CRLF line ends read the same, and an exception line that ends at its colon takes the next line with text as its message when that line is indented, an exception group's rules skipped. An unindented one may be a log line and stays out, so `raise Exception("\nwhy")`, printed unindented, reads `Exception:`. averi writes no log of an idb command, and none is
   invented: the pointer is the command, which stays above it, to run by hand with the real text and paths: as printed it is not runnable, `<typed text>` and `<tmp>/app.apk` being shell redirections. A header on a line of its own counts, and one behind a log prefix (`[ERROR] Traceback …`) when a
   frame stands beneath it, so a stderr that merely mentions the words stays. The exception line is scrubbed, then bounded at 300 code points and an ellipsis.
2. **Host paths leave the whole text, the argv and the note too.** Told apart by an allowlist of folders only a host has,
   each matched only at a word's start (a line's start, after whitespace, a quote, `(`, `[`, `<`, `,`, `=` or `file://`), so
   `/data/local/tmp/…`, inside a word, never matches. A word holding `scheme://` or starting `scheme:`, `file:` apart, is left alone by
   every rule but the own home and an own temporary folder of two folders or more (A94 amendment), so a URL's path never matches, whatever marks stand inside it (`myapp://o/p,/tmp/q`,
   `myapp:open?next=/home/…`):
   - the user's own home (`os.homedir()`, a parameter, its trailing slashes dropped) becomes `~` up to its folder's end (`/opt/me`, not `/opt/mel` or `/opt/me.old`; a sentence's dot after it is no part of the name, A111). With two folders or more it goes **anywhere**, a URL's path too: it must always go. A home of one folder (`/tmp`, `/root`, `/var`) goes only at a word's start, since anywhere would cut `/data/local/tmp/a.xml`. A home that is no absolute path, or that cannot be read (`exec.ts#hostHome` answers `''`), takes nothing out;
   - any `/Users/…`, `/home/…` (the folder under them) and `/root` at a word's start becomes `~`; `Shared` under `/Users`
     is nobody's home and stays;
   - `/tmp`, `/var/tmp`, `/var/folders` and their `/private` forms become `<tmp>/<basename>`;
   - `/Volumes` and `/opt` become `…/<basename>`.

   Everything else stays, on purpose: `/usr`, `/Applications` and `/Library` name folders on iOS too, and a reply that keeps
   a device path matters more than perfect host scrubbing. `~/…` resolves on the host for the user's own home, not for another's; a basename still names the
   build. A path holding a space ends at the space, unless it is the user's own home. Not in scope: messages that are not
   a command's, such as WDA's `xcodebuild log: <path>`, a pointer the reader needs.
3. **A typed text leaves the argv**: `idb ui text <text> --udid U` and `adb [-s S] shell input text <character>` read
   `<typed text>`, in the first line and in node's own `Command failed: <argv>` line, which exec puts in stderr for a silent
   child. For idb's argv at exit 2, argparse's code (`idb-helper-script.ts` keeps it), argparse's own line (`idb[ …]: error: <why>`) and all after it, since argparse exits right after it and a text can hold a newline, become `idb rejected its arguments (its error line, which can quote the typed text, is left out)`, because a text starting with a dash is taken for an option: `-hunter2` prints `ignored explicit argument 'unter2'`, `--log=s3cret` prints `invalid choice: 's3cret'`. The usage lines stay. The argv itself does not change here (backlog D74).

**Words that throw never destroy the error.** `exec.ts#failureMessage` falls back to `failure-text.ts#lastResortText` if `commandFailureText` throws: `Command failed (exit N): <tool>` or `Command timed out: <tool>`, the argv's first word and nothing else, and it cannot throw itself (`Command failed` on values it cannot print; a near-maximal argv is read for 256 characters). And `hostHome` cannot throw: `os.homedir()` throws when `$HOME` is unset and the uid has no passwd entry, which inside exec's callback would never settle the promise and would end the process.

**Residuals.** Host paths: a word holding both a URL and a host path keeps the path (`{"path":"/tmp/…","url":"http://x"}`), and so does a word that starts with `word:` (`error:"/Users/…"`), the own home and a deep own temporary folder apart. A device path after `=` that shares a host folder's name is reduced (`remote=/tmp/…`, read as a host's). Typed text: An exception's own message can still quote a piece of the text: `No keycode found for Š` carries one character, and ADR 0037 refuses that value before idb in a fill or `type:`. Any other stderr idb prints for a typing is not parsed. `idb ui text -h` exits 0, so `type_text "-h"` still reports success with nothing typed: not a leak, filed as D74 (closed by the D74 amendment below: iOS types after `--`).

**The argv stays.** It names the device and the failed step, an agent can repeat it once it puts the real text and paths back, the traceback's pointer leans on it, and
a capture's caller and the flow's `✗` line quote exactly that line (`util/error-message.ts#errorHeadline`). Pins and D73's `adb -s emulator-9998 shell monkey …` keep
their bytes. The udid or serial is no secret: `list_devices` prints it. The one thing an argv must not hold is what was typed.

**The leak this closes.** A flow's secrets are redacted by the engine as whole strings (`FlowEngine#redact`), and a failed
typing could quote a part of one, which no whole-string match catches: D24's split (`ui text` of the rest), a dropped tail
typed again (ADR 0023), and Android's one `input text` per character. Live on base through MCP, `type_text hunter2` on an
unreachable serial replied `… shell input text h`. On iOS a whole value whose split is off is redacted by the flow, not by
`type_text`, whose caller gave the value. WDA's `/wda/keys` puts no text in its messages. `ExecError.command` still holds
the text: only code reads it, and nothing in `src/` quotes it for a typing.

**D65: a typed error, not an `AppHolder`.** `adapters/ios-link-failure.ts#noLinkHandler` detects
`(domain=LSApplicationWorkspaceErrorDomain, code=115)` in the stderr of what `simctl openurl` threw, and
`IosAdapter.openDeepLink` throws `NoLinkHandlerError { scheme, cause }`. Every `AppHolder` answer is a link that went out
and something may be holding it; here nothing opened and nothing holds, and the call must stay an error so that a flow's
step fails too. An answer would have needed a new "failed" branch in `deepLinkText` and in the engine. It is worded in the
adapter, the exception A10 keeps for thrown errors (`interact/app-holder-text.ts`'s header): `message` is what the SDK and
the flow's guard quote, and neither may ask an adapter's type. Any other `openurl` failure stays exec's. Android words its
own (`Android opened nothing for <url> — …`, `android.ts#openDeepLink`), and is left as it is.

## Replies that change

| Reply | Before | After | Bytes |
| --- | --- | --- | --- |
| A Python crash (idb's, recorded b1d) | `Command failed (exit 1): idb ui text Jan Šťastný --udid U⏎2026-10-19 05:39:32,796 [ERROR] - root - Exception thrown in main⏎Traceback (most recent call last):⏎  File "/Users/…/idb/cli/main.py", line 313, in gen_main⏎ … ⏎Exception: No keycode found for Š` | `Command failed (exit 1): idb ui text <typed text> --udid U⏎idb crashed: Exception: No keycode found for Š (Python traceback left out: run the command by hand, with the real text and paths, to see it)` | before recorded (b1d); after pinned |
| A failed typing, Android (live) | `Command failed (exit 1): adb -s emulator-9998 shell input text h⏎adb: device 'emulator-9998' not found` | `Command failed (exit 1): adb -s emulator-9998 shell input text <typed text>⏎adb: device 'emulator-9998' not found` | live, both |
| A failed typing, iOS, and its timeout | `Command failed (exit 1): idb ui text hunter2 --udid U⏎…`, `Command timed out: idb ui text hunter2 --udid U` | `Command failed (exit 1): idb ui text <typed text> --udid U⏎…`, `Command timed out: idb ui text <typed text> --udid U` | illustrative |
| A typing idb's argparse refuses | `Command failed (exit 2): idb ui text -hunter2 --udid U⏎usage: …⏎idb ui text: error: argument -h/--help: ignored explicit argument 'unter2'` | `Command failed (exit 2): idb ui text <typed text> --udid U⏎usage: …⏎idb rejected its arguments (its error line, which can quote the typed text, is left out)` | illustrative, from the review's probe |
| A host path, home (live, `install_app`) | `Command failed (exit 1): adb -s emulator-5554 install -r /Users/…/app.apk⏎adb: failed to stat /Users/…/app.apk: No such file or directory` | `Command failed (exit 1): adb -s emulator-5554 install -r ~/…/app.apk⏎adb: failed to stat ~/…/app.apk: No such file or directory` | live, both |
| Another user's home | `… /Users/…/a.apk` | `… ~/a.apk` | illustrative |
| `/Volumes`, `/opt` | `… install -r /Volumes/…/b.ipa`, `/opt/homebrew/bin/idb` | `… install -r …/b.ipa`, `…/idb` | illustrative |
| A path after `=` or `file://` | `NSFilePath=<a temporary folder>/x/app.app, NSURL=file://<a temporary folder>/x/app.app` | `NSFilePath=<tmp>/app.app, NSURL=file://<tmp>/app.app` | illustrative |
| The dump's diagnosis, last line of stderr | `adb could not run uiautomator dump: adb: cannot read /Users/…/adb.log` | `adb could not run uiautomator dump: adb: cannot read ~/adb.log` | illustrative |
| `get-state`'s diagnosis | `device S is not reachable: adb get-state says "cannot read /Users/…/adb.log" — …` | `device S is not reachable: adb get-state says "cannot read ~/adb.log" — …` | illustrative |
| `pgrepReason`, an `averi:` line on stderr | `averi: the host process list is unreadable (exit 3: pgrep: /Users/…/x unreadable) — …` | `averi: the host process list is unreadable (exit 3: pgrep: ~/x unreadable) — …` | illustrative |
| A host path, temporary (live, `install_app`) | `… install -r /tmp/…/app.apk⏎adb: failed to stat /tmp/…/app.apk: No such file or directory` | `… install -r <tmp>/app.apk⏎adb: failed to stat <tmp>/app.apk: No such file or directory` | live, both |
| `open_deep_link tel:…`, iOS (batch-13's bytes) | `Command failed (exit 115): xcrun simctl openurl <udid> tel:+421900123456⏎An error was encountered processing the command (domain=LSApplicationWorkspaceErrorDomain, code=115):⏎Simulator device failed to open tel:+421900123456.⏎Underlying error (domain=LSApplicationWorkspaceErrorDomain, code=115):⏎	The operation couldn’t be completed. (LSApplicationWorkspaceErrorDomain error 115.)` | `No app on this simulator handles tel: links, so nothing opened (simctl openurl: LSApplicationWorkspaceErrorDomain, code 115). A link to an app's own scheme needs that app installed.` | before recorded (batch-13); after pinned, owed a live read |

Anything quoting those messages changes with them: a wrapped error, a first line in a `⚠` or fail-closed sentence, an
`averi:` line on the server's stderr. `Command failed (exit 1): adb -s emulator-9998 shell monkey … ⏎adb: device
'emulator-9998' not found`, and every failure with no traceback, typed text, listed host path or code 115, keeps its bytes:
live on base and branch through MCP, `launch_app` and Android's `open_deep_link` on an unreachable serial read the same.

## Evidence and what is not proven

- The traceback fixture is b1d's stderr from `docs/truth/live-records/ios-forms-a9.json` (idb, 2026-10-19), real bytes
  except that the record wrote the home as `~`; the test puts a home back.
- `tests/fixtures/simctl-openurl-tel-exit115-b13-stderr.txt` is simctl's four stderr lines, cut from the reply batch-13 kept
  on 2026-11-05: rerun 2, main 51778d00, iOS 27.0, idb, 2/2 byte-identical, exec's first line left off (it holds the udid).
  The repo holds no other record of them. The source is outside it: `batch-13/D65/run-20261105-113643-64641/d65-reply-1.txt`
  (and `-2`) in the scratch folder of session 1ea289f1-7bae-463b-9304-adfeaaf20c0c; `batch-9/D58/case-P3-idb.json` beside it reads
  the same with another number. iOS could not run for this change: the new reply is owed a live read by the next iOS batch
  (backlog D65's row).
- Cold mutation run (ADR 0038): `failure-text.ts` 99.54 %, 218 mutants, the one survivor equivalent; `ios-link-failure.ts` 100 %, 13 mutants; floors 97 and 98.

## Amendment: a typing declares its typed words, and iOS types after `--` (2026-11-11, D74 and A17)

**Context.** Two rows of the performance backlog, done together because both change the same lines.
- D74: a text starting with a dash was taken for idb's options. `idb ui text -h --udid U` exits 0 printing argparse's
  usage, so `type_text "-h"` reported success with nothing typed (this ADR's residual above); `-abc` failed with
  `required: text`; `-hunter2` and `--log=s3cret` failed with argparse quoting them, which §3 left out of the message.
- A17 (D70's code review): §3 recognised a typing by regexes over the joined argv (`IDB_TYPING`, `ADB_TYPING` in
  `failure-text.ts`), so a new typing verb, or a typing argv of another shape, leaked silently until someone added its
  shape. D74 changes idb's typing argv anyway, so the regexes are replaced once rather than edited twice.

**Decision, D74.** iOS types with `idb ui text --udid U -- <text>` (`ios.ts#idbText`, every `ui text` the adapter sends,
D24's two included). After `--` argparse takes every word as a positional, so the text is the text whatever it starts
with. `idb.ts#runIdb` puts the `--udid` in before the first `--` (`withUdid`), or last when there is none, as before;
`HID_ARGV`'s typing is `['ui', 'text', '--', ANY]`, so the old shape `ui text <text>` is no longer the helper's.
`scripts/differential/fake-device.ts` drops the `--udid U` and the `--` after it, and records a typing as before D74,
`idb ui text <text>`. Android needs no change: `input text` gets one character per call, so a leading dash is the one
word `-` and cannot form an option (`android-input-dash.sh` below reads that back).

**Decision, A17.** A typing call declares which of its argv's words are typed text: `ExecOptions.typed`, indexes into
`args`. `failure-text.ts#shownCommand(cmd, args, typed)` is exec's own join with `<typed text>` at those indexes, and
every shown argv is built with it:
- `exec.ts` builds `ExecError.command` with it and puts the shown command in place of node's own join in node's `Command
  failed: <argv>` line (exec's stderr for a silent child);
- `runIdb` takes `typed`, moves the indexes past the `--udid` it puts in, hands them to exec, and on the helper's path
  builds the nonzero answer's, the timeout's and `inputLost`'s command with it; `IDB_HELPER_CALL_START`/`END` publish
  the shown argv (`shownArgs`), and `IdbHelperTimeout`'s message is the shown command;
- Android's `shell` alone takes `typed` (`ShellCallOptions`; `adb`, `execOut` and `rawShell` take `typed?: never`, so
  no caller declares one where it would be moved wrongly), moves it past adbShellArgv's prefix (`-s S shell`), and
  `typeText` passes `[2]`.

So **`ExecError.command` no longer holds the text** (the Decision's "`ExecError.command` still holds the text" no longer
holds), and `commandFailureText` quotes the command as given: `IDB_TYPING`, `ADB_TYPING` and `withoutTypedText` are
deleted, and so is the replacement of the raw argv inside stderr, which exec now does once. A fake `ExecFn` that throws
an `ExecError` honours the declaration by building its command with `shownCommand` (the adapters', the flow's and the
tools' tests do). `android-start.ts#withStdoutTail` rebuilds an error from an `ExecError`'s `command`, already shown.

**§3's argparse branch is deleted.** Behind `--` no text reaches argparse as an option: the parse was probed on fb-idb
(`gen_main(['ui', 'text', '--udid', 'U', '--', t])` in idb's own Python, `TextCommand` stubbed to print what it got) for
`-h`, `-abc`, `-hunter2`, `--log=s3cret`, `--`, `a b`, `--udid` and `plain`, each reaching the command unchanged with
the udid `U`. So the branch could only fire on a text that cannot reach it, and an exit 2 now keeps argparse's line like
any other tool's. The table's row "A typing idb's argparse refuses" (above) is superseded: that argv is no longer sent.
A typing's failure now reads `Command failed (exit 1): idb ui text --udid U -- <typed text>⏎…` and `Command timed out:
idb ui text --udid U -- <typed text>` (illustrative; the order of the words is D74's).

**What is not masked.** Stderr. Android types one character per call, so masking it in stderr would mangle unrelated
lines (every `e` of an error); idb's typing prints nothing that quotes the text bar §3's residual (`No keycode found for
Š`, one character, refused before idb by ADR 0037). One argparse residual stays: `unrecognized arguments: …` quotes
every word after `--`, the text with them, and argparse prints it at exit 2. Behind averi's fixed argv it is unreachable
— `ui text` takes the `--udid` and one positional, and the contract test's `-h`, `-hunter2` and `--log=s3cret` reach the
companion — unless a later idb stops accepting `--udid` on `ui text`; the contract test, which runs this argv on the
installed fb-idb, is where that would show. The helper's stdin carries the raw text, as it must, and nothing prints it.
`scripts/perf/instrument.ts`'s execFile wrapper sees the raw argv and records only its label, the first words with every
`-…` word and the udid dropped (`idb ui text`, `adb shell input text`).

**The guard against forgetting.** With no shape recognised, a typing call site that declares nothing is quoted whole.
`tests/adapters/typed-text-leak.test.ts` drives both adapters' `typeText` through every way a typing fails — the CLI
(the real exec over a script in idb's or adb's place: exit 1, exit 2, a silent exit, a timeout), on iOS the helper (a
nonzero answer, silent or not, exit 2, a death after it took the input, its timeout, a request it never took and then
the CLI), the helper off, and D24's split failing on either call; Android on each character — and asserts no piece of
the text in the error's command, message, stack, `inspect` of it, or what the helper's channel published. Dropping the
declaration at either adapter's call site, the index shift in `withUdid` or `shell`, the channel's mask, runIdb's
hand-off to exec, or exec's mask of node's line each fails it (checked by hand, 2026-11-11). A new typing verb needs its
own declaration and its own rows there.

**Evidence and what is not proven.**
- The contract test (`tests/adapters/idb-helper-contract.test.ts`, real fb-idb, companion `localhost:1`) runs the new
  argv for `a`, `Jan Nováček 😀`, `-x`, `-h`, `-hunter2` and `--log=s3cret`: helper and CLI give the same code and
  stderr, and the code is 1 (the companion unreachable), not 0 (`-h`'s help) or 2 (argparse). Put back to `--udid` last,
  all six fail. By hand on the same idb: `ui text -h --udid U` exits 0, `ui text --udid U -- -h` exits 1.
- Golden against T10's base: 1667 checks, Changed 0.
- Mutation (ADR 0038). Cold group run on 9f8bd349 (`npm run mutate -- --group core --force`): `failure-text.ts` 99.00 %,
  200 mutants, 198 killed, 2 survived, both equivalent (`exceptionUnder`'s above, and `shownCommand`'s default `typed =
  []` filled with a string, which holds no index either); floor 97 kept. Narrowed run on a81f0dbe (`--mutate
  src/adapters/failure-text.ts`): 98.99 %, 200 mutants, 197 killed, the same 2 survived, 1 runtime error — a
  StringLiteral mutant emptying a piece of `WORD_START`'s `String.raw`, which makes the RegExp built from it invalid
  when the module loads, so no test runs and Stryker leaves it out of the score (the cold group run counted it killed).
- Not run on a simulator or an emulator (none was up, and no device setting may change): the owner's check is
  `docs/truth/live-records/d74-dash-text/run.sh` — the reset sequence, the lab's form-basic name field, each of `-h`,
  `-abc`, `-hunter2`, `--log=s3cret`, `--` and `a-b` typed with the new argv by hand (exit 0, no stdout, the field's
  AXValue the text), the old argv's `-h` as the control (exit 0, the usage, the field unchanged), then through averi's
  typeText (`type-via-averi.ts`) with the helper on and with `AVERI_IDB_HELPER=off`. Android's `input text -`, and `-h`
  as averi sends it, are read back by `android-input-dash.sh` beside it, when the emulator is up.

## Amendment: what a fill must not say is what was typed, not its selector (2026-11-17, backlog A54)

A fill's errors and replies carry the typed value's length only, and the field's text as lengths (after the focus tap;
before it, a label the app built is quoted, as in every tool's list). Two texts are the
author's own and are shown as written: the selector, a `value:"…"` included, and the flow's fill line's value, which the
engine shows as the author wrote it, `***` for a secret (it redacts a flow's secrets from every line, the selector's
included). An ambiguity's list of candidates (`resolve.ts#resolveNow`, every verb's) names an input whose label is its
own text — an Android EditText with no content-desc — by that text's length and its rect, `label=<its text, 8
characters> at 0,40 100x10`: a second match appearing while a fill re-reads its field quoted the value just typed. An
assert's contains-hint over the whole tree (its spec matched nothing, `verify/text-hint.ts`) lists other nodes by the
same rule (`ui-tree/node-words.ts#listedText`, backlog A66); an assert quotes its own subject, in its content line and
its hint, since that content is what it was asked about. Its content line quotes a node's value beside its label,
`"Amount" (value "1 234,56")`, with one exception (2026-12-02, backlog A103): a secure (or not-known-plain) input's
partly masked reading is said by its length, `(value <6 characters>)`, beside a label or as its sole text — an
unlabelled Android EditText's label and value alike — since Android's show-the-last-character mask keeps a typed
character. A bullet in any other node (a card row's `Visa •••• 4321`) or in an input its source says plain is quoted.
The residual: a revealed (non-secure) password field's plain value is quoted. The contains-hint over the subject says
that reading by the same exception, by its length and rect, `id=card value=<9 characters> at 0,20 100x10` (2026-12-03,
backlog A147; it had quoted it): one form of node-words names the subject, `ui-tree/node-words.ts#SubjectPolicy`, which
the content line takes through `ui-tree/node-words.ts#subjectWords` and the hint through `listedText`. A folded hint
(`foldedTextHint`) quotes in either scope: its node differs from the expected text only in recognizer readings, which
the hint names. That covers averi's own derivation; a label the app built around the text (another case, the first keys,
digits regrouped) is not recognisable, so once the focus tap has landed a re-read's refusal lists every label by its
length and rect, `label=<18 characters> at 0,60 100x10` (`ResolveOptions.naming` `every-label`, passed by
`fill-refetch.ts`). The cost: an agent loses the label words of a refusal mid-fill, and keeps the ids and rects to tell
the candidates apart. `tests/interact/fill-leak.test.ts` sweeps fillField's errors, `fillReply` and `fillStepText`,
under `ambiguous: refuse` and `first`, for the typed value and the field's text, a level above
`typed-text-leak.test.ts`.

The rule covers every sentence that names a node (2026-11-17, backlog A67). The cover a tap moved off or was refused
under, a pixel assert's cover, a `within` refusal's matches, the node `scroll_until`'s strokes touched down on and a
configured dismissal's skip line quoted an input labelled by its own text, since the node a sentence named had dropped
its value. One module names a node, `ui-tree/node-words.ts`: `QuotedNode` carries whether its label is its own text
(`ownText`, never the value), and `nodeText`, `coverText`, `outsideScrollViewText`, `coverName`, `labelWords` and
`listedText` are forms of one function, so the input is said `textfield <its text, 8 characters> (0,40 100x10)` where
the sentence gives the rect itself and `<its text, 8 characters> at 0,40 100x10` in a list. A fill's every-label refusal
is that module's `NamingPolicy` (`every-label`), which `ResolveOptions.naming` carries; an assert's subject is its
`SubjectPolicy`, a type of its own so that `ResolveOptions.naming` cannot carry it: only the assert's content line and
its contains-hint over its own subject take it (2026-12-03, backlog A147). `tests/interact/node-words-leak.test.ts`
sweeps the tap's, the pixel assert's, `scroll_until`'s and the dismissal's sentences. The keyboard's accessory button
is named through `labelWords` too, and can never take the own-text form: `accessoryDismissButton` takes a button only,
and only an input's label can be its own text.

The rule is about sentences (2026-12-03, backlog A149). `ui_snapshot`'s JSON is the tree itself and prints each node's
label and value as the source gives them, a plain input's text included: that is what the tool is for, and the golden
leak judge (`scripts/differential/golden-spec/leak.ts`, backlog A149) excuses it by name. One residual: a secure input's
partly masked reading (Android's show-the-last-character `•••••t`, and the same text as the label of an EditText with no
content-desc) is printed as read, so the JSON can hold the one typed character an assert says by its length (A103). No
committed capture holds such a reading; the judge's sentinel replay makes one and counts it under its own excuse, `a
partly masked reading in the tree read`. Backlog A157 prints it as bullets and removes the excuse. A secure input's
reading with no bullet is counted under a name of its own too, `an unmasked secure reading in the tree read`: idb gives
an empty secure field's placeholder (`4 digits`) as its `AXValue` (printed all bullets since the A189 amendment below,
which retires that excuse); and a revealed password may stay marked secure (Android's `password="true"` over plain text,
not measured; measured false, the A163 amendment below), whose plain value the JSON prints as an assert's content line
quotes it (A103 says only a reading masked in part by its length) — the residual above, a revealed password's plain
value, whether or not its source still says it secure.

The residual is closed (2026-12-04, backlog A157): `ui_snapshot` prints an input's reading masked in part with every
character that is no bullet a `•`, its length kept in UTF-16 units, so `•••••t` prints `••••••` in its `value` and its
`label` alike (an EditText with no content-desc repeats it). One test decides it, the A103 one,
`ui-tree/masked-value.ts#isPartlyMaskedReading` (an input not said plain, a bullet, not a whole mask), which node-words
takes for an assert's subject too, and `ui-tree/masked-value.ts#maskedTree` prints the tree with it. A whole mask, a
bullet outside an input (`Visa •••• 4321`) and an input said plain print as read. The filter matches the printed tree,
not the read one: `value:"••••••"` finds the field and `value:"•••••t"` or `value~"t$"` nothing, so no selector probes
the character the bullets hide, and the note beneath reads the printed tree too. The cost (until the A189 amendment
below, which makes every tool match as printed): every other tool (tap, `type_text`, `scroll_until`, `assert`, `verify`,
`run_flow`, `ensure_state`) matches the tree as read, so a `value:` copied from the snapshot does not select that field
there; it is selected by its id, which is what an agent does for a field whose text changes with each key. The tool
description says it in a clause (`its value bullets, as printed and filtered`), `skill/references/tools.md#ui_snapshot`
in full. The leak judge's excuse for it is deleted; its `a mask` excuse is asked of a run, a run all bullets saying no
typed character, so the sentinel replay's `••••ZqbXvbKwb`, printed as thirteen bullets, quotes only its `••••`, and with
the printing undone the nine sentinel checks with a secure field quote the rest. A revealed password still marked secure
(the paragraph above, backlog A163) has no bullet and is printed as read: this amendment does not decide it (the A163
amendment below measures it: no revealed password stays marked secure).

Measured (2026-12-11, backlog A163), on the lab's `views-password-reveal` (fixtures/apps/android ViewsPassword.kt,
captured on the averi_lab AVD, API 33, Material Components 1.13.0 and Compose Material 3 1.3.1; the dump
`tests/fixtures/truth/android-averi_lab-api33/views-password-reveal.xml`): six `android.widget.EditText` nodes, none
with a content-desc, `text` and `password` as follows.

| Field | Material TextInputLayout (password toggle) | Compose TextField (PasswordVisualTransformation) |
| --- | --- | --- |
| empty | `Password` (its hint), `password="true"` | empty, `password="true"` (the hint a child TextView) |
| holding Secret42, hidden | `Secret42`, `password="true"` (the screen shows bullets) | `••••••••`, `password="true"` |
| holding Secret42, shown | `Secret42`, `password="false"` | `Secret42`, `password="false"` |

So a revealed password does not stay marked secure, either kind: its node is a plain input, its value printed and quoted
as any plain input's (the residual of a revealed password above, unchanged), and the leak judge counts it under `the
tree read`. The A149 paragraph's guess is wrong for these two kinds, and the excuse `an unmasked secure reading in the
tree read` is kept, not narrowed to idb's placeholder: Material's field is dumped `password="true"` over its hint while
empty and over its plain text while hidden (INFERRED from Material's source: the node TextInputLayout's accessibility
delegate describes; a framework EditText without one was not measured), so a secure reading with no bullet is measured
on Android too, and the excuse's reason names these instead (the A189 amendment below deletes it). averi's printing
was unchanged by this one (the A189 amendment below masks it): `ui-tree/masked-value.ts#maskedTree` printed a reading
masked in part all bullets and a secure reading with no bullet as read, so `ui_snapshot` printed a hidden Material
password's plain text, and an assert's content line quoted it (no bullet, so not `isPartlyMaskedReading`). A dump does
not tell that text from an empty field's hint (the API 33 dump names no hint), so printing every such reading as
bullets would also print an empty field as holding its hint's length; that was left to A189, the hidden text a
declared residual, the typed secret printed, until then.
`tests/adapters/android-tree-dialect.test.ts` and `tests/differential/golden-leak.test.ts` read the capture: the fields'
values and secure marks, and which excuse answers each.

## Amendment: a secure input's reading with no bullet is printed masked, and matched as printed (2026-12-11, backlog A189, A180, A181)

The A163 amendment's declared residual is closed. A hidden Material password field is dumped `password="true"` over its
plain text, so averi printed the typed secret: in `ui_snapshot`'s JSON (value and the label that repeats it), an
assert's content line and contains-hint, text parity's tree side, and the traces of `run_flow` and `verify` that carry
those lines — and a selector (`value~"^S"`) answered whether the secret starts with an `S`. The dump does not tell that
text from an empty field's hint (backlog A144): the API 33 dump names no hint.

One test decides every printing exit, `ui-tree/masked-value.ts#isMaskedReading`: a reading averi never prints as read.
It is A157's reading masked in part (`ui-tree/masked-value.ts#isPartlyMaskedReading`, unchanged) or a secure input's
reading with no bullet (`ui-tree/masked-value.ts#isSecureReadingWithNoBullet`): an input whose source says `secure:
true` (unknown is not enough: a plain field's text is what the agent reads the screen by), the text its reading — its
value, or a label that repeats it, outer space aside (an EditText with no content-desc, whose label uiautomator reads
trimmed: `text="hunter2 "` reads label `hunter2`; iOS's accessibility label over a secure field is the app's own words
and prints as read, unless it equals the reading, as a SwiftUI `SecureField("Password")`'s empty field's on idb) —
non-empty, holding no `•` or `●`, and not the node's own `placeholder` (WDA's empty field reads its `placeholderValue`,
which says nothing typed). A reading of `*` or `·` alone is one too: a mask or typed text, the dump does not say, and
bullets of its length say the same. Such a reading is:

- printed all bullets, one per UTF-16 unit, by `ui_snapshot` (`ui-tree/masked-value.ts#maskedTree`), and the note
  beneath gains a line per such field shown — its role, id and rect, never its text: secure but read with no bullet, so
  printed as N bullets, and an empty field reads its hint this way (a classic Android EditText; idb its placeholder), so
  N may be the hint's length rather than a typed one (`mcp/tool-text.ts#snapshotNote`);
- said by its length in an assert's content line and its contains-hint over its own subject (`ui-tree/node-words.ts`'s
  `subject` policy), and compared as printed by both hints (`verify/text-hint.ts#textHint`), so no hint tells what the
  bullets hide: the A147 hint that a masked reading CONTAINS the expected text (`id=card value=<9 characters> at …`
  for `•••• 4321` and `4321`) no longer appears, A157's reading masked in part included, and a folded hint never
  quotes one;
- read as printed by text parity's tree side (`verify/text-parity.ts#renderedTextFromTree`), the bullets the screen
  shows.

Backlog A180, decided: every selector matches a masked reading — this one and A157's — as printed
(`ui-tree/selectors.ts`'s `fieldValues`, and an element assert's `text` and `match` through
`ui-tree/selectors.ts#textsOf`), in tap, `type_text`, `scroll_until`, `assert`, `verify`, `run_flow` (its wait step
included) and `ensure_state`, as `ui_snapshot`'s filter already did. So a `value:` copied from the snapshot selects the
field in every tool, and no selector or assert is an oracle for what the bullets hide. The node a selector finds is the
read one: a fill's landing, its clear and the comparisons of backlog D51, D53 and ADR 0034 read the raw text, and
`interact/fill-clear.ts` keeps excluding a whole mask (`ui-tree/masked-value.ts#isMaskedValue`) from `unchanged`. The
cost, said in `skill/references/tools.md#ui_snapshot`: an assert of a hidden Material password's text compares its
bullets (`text: "••••••••"` passes, the typed text fails, said by its length) — on iOS and Compose that field always
read bullets, so no portable assert depended on it; an empty Material field is not found by its hint
(`text:"Password"`), or a label repeating the hint is found instead (a fill of `text:"Password"` beside a TextView
`Password` taps the label), nor an empty idb secure field by its placeholder — select a password field by id; and an
empty Material or idb secure field prints its hint's length as bullets, which the note names.

The leak judge follows: the excuse `an unmasked secure reading in the tree read` is deleted. The idb captures' PIN
placeholder (`4 digits`) now prints all bullets, and the one place the recorded text still stands in the JSON is the lab
form-errors PIN's own error, `PIN must have 4 digits`: app copy the field's placeholder repeats, outside every input's
label and value, excused by name as `the app's copy in the tree read`
(`scripts/differential/golden-spec/leak.ts#APP_COPY_IN_TREE_READ`). Backlog A181: the judge's Android input is averi's
(`scripts/differential/golden-spec/leak.ts`'s `androidInput`: an EditText, an AutoCompleteTextView, a Compose text
input), no longer any node dumped `password="true"`, so it judges the inputs averi masks;
`tests/differential/golden-leak.test.ts` reads one dump both ways. This narrows the judge: a node of another class
dumped `password="true"` is no longer an input to it, its text unjudged, as averi neither masks nor calls it an input.
And golden asks the masking end to end: where a capture holds a secure input, `<capture> bare sentinels leak` replays
every row with each secure field's sentinel bare and padded, no bullet in front and a space behind
(`scripts/differential/golden-spec/leak.ts`'s `sentinelled`, `secureMark` `none`) — with this amendment's printing
undone, all nine such checks quote it; with a label matched to the value only as read, untrimmed, the three Android ones
do.

Golden changes 12 checks on purpose, all on the two idb form captures: ten `snapshot` replies (the PIN's `4 digits`
printed `••••••••`, and the note's line) and the two `values leak` replies (their excuse counts); and adds nine, the
`bare sentinels leak` of the nine captures with a secure field and asked rows (Android and iOS idb and wda, form-basic,
form-errors and form-prefilled), each green.

## Amendment: an empty secure field on iOS is told by a named placeholder, never by a missing bullet (2026-12-23, backlog A192, the iOS half)

Measured (docs/truth/live-records/ios-measure/a192, iPhone 17, iOS 27.0; SwiftUI, UIKit and React Native, the same in
all three), the value and WebDriverAgent's `placeholderValue`:

| Placeholder | empty, focused or not | `7391` typed, at once and 3 s later |
| --- | --- | --- |
| `Password` | idb `Password`; WDA `Password`, named `Password` | idb `••••`; WDA `••••`, named `Password` |
| none | idb `''`; WDA `null`, named `''` | idb `••••`; WDA `••••`, named `''` |
| `••••` | idb `••••`; WDA `••••`, named `••••` | the same, in every attribute |

The committed captures of real and lab forms agree: every filled secure value is bullets, every other one the
placeholder or nothing.

Decided:

- **WebDriverAgent** (`auto`'s first choice): a secure value equal to the named placeholder is the empty field's. It is
  printed, and found by that text, as before; an assert's content line now says so, `"Password" (its placeholder, shown
  while the field is empty)` (`ui-tree/masked-value.ts#placeholderReadingOf`). The parser marks such a field with the
  character it masks with, `•` in every typed field recorded (`adapters/types.ts#UiNode.maskChar`, not printed), so a
  placeholder of any other text is an empty field's: `****` too, and `PIN ••••`, which was printed all bullets. A value
  that is not the placeholder and has no bullet, or some, stays masked, so nothing is printed there but the text the
  source names as the placeholder.
- **idb** names no placeholder, and its reading stays masked (`adapters/ios-tree-source.ts#idbSecure`). That a reading
  with no bullet is the placeholder is true of every state measured, but it is an inference from what a mask looks like,
  the one Material's hidden field broke on Android (A163). Not measured on iOS: a password iOS suggests, which it shows
  in the field; autofill; a show-password toggle; an app's own accessibility value; the first character alone while iOS
  may still show it (only four at once were typed). The note beneath `ui_snapshot` says on an idb tree that
  `app.ios.treeSource: wda` names the placeholder, once.
- **Android** marks no mask character: Material's hidden field reads its plain text, which may equal its hint. Where a
  dump names the hint (API 34 on; measured on API 37, the last amendment), a value equal to it is said `(its placeholder: empty, or holding that very
  text)`, a fill's wording; of a hint of bullets that line claims nothing. That holds whichever way the measurement falls, and no
  reply says such a field is empty: an assert that passes only by that reading says the tree cannot tell (a pass by
  the field's own label does not; a placeholder of bullets is said so under WebDriverAgent too), and a fill's
  masked mismatch over a hint of bullets says it held `0 or 4`. One verdict still rests on lengths: typed without clear
  onto a hint of N bullets that was N characters, with exactly N keys dropped, reads as landed (WebDriverAgent too).
  What is printed, matched and masked there is unchanged.
- **A placeholder of `•` alone** keeps its reading. Where WebDriverAgent names it, `ui_snapshot`'s note and the content
  line say that the field may be empty or hold as many typed characters. Under idb nothing shows that there is a
  question. A fill counts such a field as empty; typing without clear onto characters it did hold now carries the
  append warning, read off the landed reading, longer than the typing (`interact/fill-landing.ts#appendProvenBy`). A
  reading that is still the placeholder is `NOT verified`, as before, whatever the length typed.

Rejected: the idb parser naming a secure reading with no bullet the `placeholder`. Tried, golden's leak judge fails five
checks: the three idb forms' `bare sentinels leak`, a typed secret read with no bullet and printed, and two `values
leak`. Restricting it to an unfocused field or to two characters and more leaves the suggested password and the app's
own value open. Rejected too: rewriting an empty field's `value` to null, which would lose it to `text:"Password"` and
to every selector written against today's tree.

Residuals: an empty idb secure field is not told empty nor found by its placeholder (select it by id, or use
WebDriverAgent); one device, one iOS version; a field that masks with another character is unmeasured. The append
warning is read off lengths, on Android too, where a dump names a hint of bullets. What would settle idb: the
unmeasured states above, recorded.

Golden changes ten checks, the `snapshot` replies of idb's form-basic and form-errors: the note's added line.
`tests/adapters/secure-placeholder-ios.test.ts` reads the recorded dumps.

## Amendment: a command killed from outside is no timeout (2026-12-01, backlog A93)

exec read `timedOut` as node's own kill or any SIGKILL, so a `kill -9` from outside (the user, the OS) read `Command
timed out: <argv>` and its stderr was dropped. `ExecError` carries the `signal` that ended a command (null when it
exited), and `timedOut` is node's own kill alone (`err.killed`), its timeout's. A command another signal ended (from
outside, or a crash) reads `Command failed (killed by SIGKILL): <argv>⏎<stderr>` (`failure-text.ts#commandFailureText`,
and `lastResortText`'s `Command failed (killed by SIGKILL): <tool>`); every other failure is byte-identical. The readers that took
`timedOut` for "did not answer" take a signal as well, so a killed probe still caches nothing:
`verify/ocr.ts#probeDidNotAnswer` (a killed `swiftc --version` is not the compiler's answer, which the process would
keep) and `ios-liveness.ts#pgrepVerdict` (`no-answer`, ADR 0039's amendment). `android.ts`'s status band keeps a
timeout as no band and drops a kill like any fast failure, which the next `viewport()` asks again.

## Amendment: the host's own temporary folder (2026-12-01, backlog A94)

The rules knew the home and the fixed system temporary folders, and the home went first. With `TMPDIR` under `$HOME`, a
temporary path read `~/…`, not `<tmp>/…` (33 tests failed on such a host), and a `TMPDIR` in a folder no rule knows
(`/scratch/run1/T`) was not scrubbed at all. `commandFailureText`, `withoutHostPaths` and `ios-liveness.ts#pgrepReason`
take `failure-text.ts#HostPaths`, `{home, tmp}`, read by `exec.ts#hostPaths`: `tmp` is `os.tmpdir()` and its
`realpath` (a macOS temporary folder resolves under `/private`), each left out if its read throws.
`scripts/truth/capture-run.ts` and `ios.ts` pass it too.

An own temporary folder becomes `<tmp>/<last word>` (`<tmp>` for the folder alone) **before** the home rule, the longest
folder first, since a resolved folder holds the given one's text. The root, a folder equal to the home and a folder that
holds it (`TMPDIR=/h` for a home `/h/me`) are no temporary folder and are skipped: they would take the whole disk or every home. The
matching is the home's: two segments or more go anywhere in the text, a URL's path too, since the host's own folder must
always go; one segment (`/tmp`) goes word by word behind the URL rule, so `myapp://o/p,/tmp/q` stays. A bare folder ends at
a mark or a sentence's dot (`rm: /scratch/run1/T: denied`), not at a word: `/scratch/T2` and `/scratch/T.old` stay.
Since A111 the own home ends there too (`failure-text.ts#FOLDER_END`): before, its end refused any dot after it, so a
home that ended a sentence (`Saved in /srv/me.`) stayed whole, or kept its last word under `/opt` (`…/me.`).

Residuals: a one-segment temporary folder no rule knows (`TMPDIR=/scratch`) matches only at a word's start, like a home of
one folder, so `/data/scratch/a` stays. A dot that a word follows is the name's, so a home glued to the next sentence
(`/opt/me.Next`) stays, or keeps its last word under `/opt`. Every other failure is byte-identical.

## Amendment: a crash's signal is no answer either, and ExecError is built from one object (2026-12-02, backlog A109)

A signal without `timedOut` comes from outside (a `kill -9`, the OS) or from the command's own crash (a SIGABRT, a
SIGSEGV), and its name does not tell which: the OS's out-of-memory kill is a SIGKILL, and anyone can send a SIGABRT.
The readers that take a signal for "did not answer" take a crash's too, by choice, through one test,
`exec.ts#ExecError.didNotAnswer`: `verify/ocr.ts#probeDidNotAnswer` and `ios-liveness.ts#pgrepVerdict` ask again, and
`android.ts#diagnoseDumpFailure` tells the user to retry. Forgotten, a crash that repeats costs one more probe per
engine or call; kept, one kill from outside would stand as the host's answer for the process's life (a killed
`swiftc --version` cached as OcrUnavailableError). The words, `killed by <SIGNAL>`, claim neither.

`android.ts#diagnoseDumpFailure` quoted an `adb get-state` a signal ended as what adb says: node's own `Command failed:
<argv>` line (exec's stderr for a silent child), or `exit null` for a blank stderr. Like a timed-out one it did not
answer, and it reads `device S did not answer: adb get-state was killed by SIGKILL before it answered (from outside, or
adb's own crash) — adb failed, not the app. …`, the dump kept as evidence. Its own timeout, which sets the signal too,
keeps the timeout's sentence.

`ExecError` took its fields by position, an options bag beside them for `note`, `cause` and `signal`. It takes one
object now, `exec.ts#ExecFailure`: ExecError's own fields (`timedOut`, `stdout` and `signal` optional) with `note` and
`cause`; a reader that rethrows a failure with a note calls `exec.ts#ExecError.withNote`. Every other reply is
byte-identical.

## Amendment: what failed first (2026-12-11, backlog A166)

Every one-line quote of a failed tree read takes the error's first line (ui-tree/miss.ts#unreadWords, an optional
step's skip line through ui-tree/read-tree.ts#readErrorLine), and an `ExecError`'s first line is its argv. So an idb
describe-all that failed for any reason averi does not name read `last UI tree read failed: Command failed (exit 1): idb
ui describe-all --json --udid U`: the command, not what failed. Android's dump never read so: its diagnosis
(`android.ts#diagnoseDumpFailure`) quotes adb's stderr on its first line.

**Decision.** `ios-tree-source.ts#IdbTreeSource`'s read throws such a failure as an Error whose message is
`exec.ts#ExecError.causeFirst`, the ExecError its `cause` (as `IdbNoFrontmostError` and Android's diagnosis carry
theirs): `failure-text.ts#causeFirstText` of the message, `<tool> exited N: <stderr's first line>` (`was killed by
SIGNAL`, `timed out`, or `failed` with no exit; the ending alone when stderr said nothing — empty, or node's own
`Command failed: <argv>` line), then the message's own lines, the argv first, less that stderr line. A stderr line
that opens with the tool's name and a space or a colon (a Python crash's `idb crashed: …`, `adb: …`) names the tool
itself: the line is `exited N: <stderr's first line>`, the stderr whole and the name said once. Every word but the
tool's name is the message's, scrubbed as this ADR scrubs it, so nothing rides out that the message did not let out;
`stderr` and `stdout` are not read, and of `command` only the tool's name, as `failure-text.ts#lastResortText` reads
it (`toolNameOf`: the first word's last path segment, or what `xcrun` runs). A per-reader layout of the one seam's
words, not a second wording: the message stays the seam, and this reader puts its lines in another order.

`last UI tree read failed: Command failed (exit 1): idb ui describe-all --json --udid U` now reads `last UI tree read
failed: idb exited 1: Target not found`, and the thrown block beneath a wait's headline (read-tree.ts
#pollTimeoutMessage) `idb exited 1: Target not found⏎Command failed (exit 1): idb ui describe-all --json --udid U`. A
timed-out read reads `idb timed out⏎Command timed out: …`. `IdbNoFrontmostError` and `IdbEmptyTreeError` are unchanged,
and so is every other command's failure.

## Amendment: appinfo says what failed first too, and simctl's cause under its header (2026-12-12, backlog A208)

`IosAdapter`'s `simctl appinfo` (adapters/ios.ts) has one-line readers too: iOS's foreground note (adapters/
ios-foreground.ts, `could not check that <app> is in front (<first line>)`) and a link's schemes line on stderr (`could
not read <app>'s URL schemes (<first line>)`). Both quoted exec's first line, the argv. So the decision of A166 holds
there as well: a failed appinfo throws an Error whose message is `exec.ts#ExecError.causeFirst`, the ExecError its
`cause`. A failure that is not an ExecError (xcode-env.ts's `simctl not found`, which is one line) is thrown as it was.
The liveness check, which falls back to launchctl on any appinfo failure, reads nothing of it.

simctl's stderr opens with CoreSimulator's header, `An error was encountered processing the command (domain=D,
code=N):`, ending at its colon, with the cause on the line after it (the shape batch-13 recorded for `simctl openurl`,
the table above). Quoted first, that header said a domain and a code and dangled, and the cause the agent can act on
(`Unable to lookup in current state: Shutdown`) was said nowhere. **Decision.** `failure-text.ts#causeFirstText`, under
that header matched whole (`SIM_HEADER`), puts the next line with text first, the header's domain and code behind it:
`simctl exited 149: Unable to lookup in current state: Shutdown (com.apple.CoreSimulator.SimError, code 405)`. The
header and the cause line leave the lines beneath; any later stderr stays there. A header with no line after it, a line
that only holds the header's words, and every other first line read as before. The words are still the message's,
scrubbed, laid out in another order: nothing rides out that the message did not let out. Every causeFirst reader gains:
idb's read never prints the header, so its text is unchanged. Why appinfo's later lines then go on no line of their own
is in ADR 0018's A208 amendment: the cause now rides on the one line.

## Amendment: appinfo's failing stderr recorded on a device (2026-12-12, backlog A214)

A208 built `SIM_HEADER` on the shape batch-13 recorded for `simctl openurl` and assumed it for `simctl appinfo`. One
device batch recorded appinfo's own (a216-probe.ts, removed 2026-12-26, run by the owner on 2026-12-12 on Xcode's simctl,
macOS 27.2).

- **A simulator that is not booted.** The batch created a throwaway iPhone 17 simulator, never booted, and asked
  `xcrun simctl appinfo <udid> dev.averi.lab` four times, raw and through averi's `xcode-env.ts#simctl`. Then it
  deleted the simulator. All 4 exited **149** in 86–89 ms, stdout empty, stderr byte for byte:

  ```
  An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):
  Unable to lookup in current state: Shutdown
  ```

  averi's `ExecError.causeFirst` of it, as the agent reads it:
  `simctl exited 149: Unable to lookup in current state: Shutdown (com.apple.CoreSimulator.SimError, code 405)`, then
  `Command failed (exit 149): xcrun simctl appinfo <udid> dev.averi.lab`. `timedOut` was false. The 10 s timeout
  was not provoked (nothing here runs near it).
- **A booted simulator and a bundle not installed** (the lab simulator, `dev.averi.not-installed`). It exited **3** in
  85 ms, and its stderr has five lines under the header:

  ```
  An error was encountered processing the command (domain=NSPOSIXErrorDomain, code=3):
  Simulator device failed to lookup application properties for dev.averi.not-installed.
  No application record found for that bundle identifier
  Underlying error (domain=NSPOSIXErrorDomain, code=3):
  	Application not found
  	No application record found for that bundle identifier
  ```

  causeFirst puts `simctl exited 3: Simulator device failed to lookup application properties for
  dev.averi.not-installed. (NSPOSIXErrorDomain, code 3)` first, then the argv line, then the lines from `No application
  record found …` down. ADR 0018's A208 amendment carries that first line on the foreground note.

**Decision: nothing changes.** Both are the shape `SIM_HEADER` matches: the header whole, ending at its colon, and the
cause on the next line. A208's text holds as decided, now on recorded bytes, not assumed ones.

Golden Changed 0. Tests: tests/adapters/failure-text.test.ts, A208's describe, pins both stderrs as recorded and the
text averi makes of them.


## Amendment: a headline goes through the seam (2026-12-22, backlog A229)

A failure whose cause averi knows says it on the message's first line, where a flow's one-line quote reads it (ADR 0032's
A229 amendment: an idb companion left from an earlier boot). `failure-text.ts#CommandFailure` takes that line as
`headline`, beside `note`.

**Decision.** `commandFailureText` puts the headline above the failure's own first line, inside the same host-path scrub,
so the message is still one function's text. `exec.ts#ExecError.withHeadline` makes the new error, the old one its
`cause`, and `ExecError.headline` keeps the line's every byte, as the other fields do. A command in a headline names a
udid and no host path, so it stays runnable as printed. `lastResortText` leaves the headline out: nothing scrubs it there.

`ExecError.causeFirst` returns the message of an error with a headline as it is, and does not go through
`causeFirstText`: the headline is already what failed, first, and `causeFirstText` reads the argv from the first line.

Every failure without a headline is byte-identical. Tests: tests/adapters/failure-text.test.ts (a headline's host paths,
the timeout, the note, the last resort), tests/adapters/exec.test.ts, tests/adapters/idb-companion.test.ts (the commands
whole).

## Amendment: Android's dump names the hint from API 34 on (2026-12-25, backlog A192, the Android half)

Measured on the lab's API 33 and API 37 images, text then hint of the dump, `7391` typed at once and 3 s later
(docs/truth/live-records/android-measure/a192-api33.json, a192-api37.json):

| Field, its hint | API 33: empty; typed; later | API 37: empty; typed; later |
| --- | --- | --- |
| EditText, `Password` | `Password`; `•••1`; `••••` | the same, `hint="Password"` throughout |
| EditText, `••••` | `••••`; `•••1`; `••••` | the same, `hint="••••"` throughout |
| EditText, none | `''`; `•••1`; `••••` | the same, `hint=""` |
| Material, hidden, `Password` | `Password`; `7391`; `7391` | the same, `hint="Password"` throughout |
| Compose | `''`; `••••`; `••••` | the same, `hint=""` |

No attribute says that the hint is showing, on either. So the decision of the A192 amendment above stands as built, now on
measured dumps:

- **API 34 on**: an empty field prints its hint, is found by it, and an assert's content line says `(its placeholder:
  empty, or holding that very text)`. It stays that and not `empty`: Material's hidden field reads its plain text, so a
  password that is the hint's own words reads the same. A hint of bullets stays a mask of unknown content.
- **API 33 and older**: the dump names no hint, an empty field's stays masked, and the reply says the tree cannot tell.

## Amendment: the device logs averi prints hide the configured credentials (2026-12-26)

A flow's trace shows a credential as `***`, while `get_logs` and the crash excerpt under `appAlive: false` printed the
device's lines as they were, and an app may log what was typed into it. The owner decided that they are redacted.

- **What is secret is what the trace holds secret** (`src/flow/credentials.ts#configuredSecrets`): every credential, a
  literal in averi.yaml included, and every `${VAR}` a step types, a PIN also by its digits alone. A log does not say
  which environment was typed, so it is every environment's. A variable of `.env.averi` that nothing refers to is not
  known to be a secret; a credential whose variable is unset has no value to hide.
- **`get_logs` redacts before the grep**, as `ui_snapshot` masks before its filter: neither a match nor the match count
  can probe what the stars hide. The header counts the lines with stars over the whole log, not the matches: a credential
  that is a word of the bundle id makes a grep for the app read `matched 0`, like a quiet device.
- **The crash excerpt redacts after it is judged whose crash it is**: a credential may be a word of the app's id.
- **Redaction fails no log read.** Where averi.yaml or `.env.averi` cannot be read, or there is no averi.yaml, given or by
  default, the reply says that its lines are not redacted, and why; so does a stopped grep's error, which quotes a line.
  An invalid averi.yaml still fails an iOS `get_logs`, which takes the tree source from it, and still fails no Android
  one.
- **A secret of several lines is hidden line by line**, as a log splits it. The trace needs none of it: a value with a
  newline is refused before it is typed.
- **Residuals.** A secret the log prints in another form (URL-encoded, split over lines) is shown. A short credential, or
  a short line of a long one, stars every place its characters stand: one of a single digit stars the timestamps.
