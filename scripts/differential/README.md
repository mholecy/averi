# Differential harness

Replays recorded device trees through two checkouts of averi — OLD and NEW — and reports every tool call whose
answer differs. It is how a change that should move behaviour only where intended is checked against every tree a
device check ever saved, without a device.

It depends on each side through two interfaces (`side.ts`), and two shims for older sides:

- the **tool interface**: the side's own `createAveriServer` over an `AdapterRegistry`, called through an in-memory MCP
  client exactly as `tests/mcp/tools.test.ts` does — the reply an agent would read. `connection.ts#connectInProcess`
  opens and closes it (the registry's shutdown included, each close tried: D82), for this harness, the live golden
  (`scripts/truth/live.ts`) and the performance baseline alike; the replay encodes its replies itself;
- the **adapter seam**: the side's own adapters over a recorded payload. Nothing behind the tools (standing, scroll
  rounds, tap judgement, the pixel poll …) is imported, so a refactor inside averi needs no change here;
- the **legacy-registry shim** (`side.ts#registry`): since 8413120 (2026-10-08) the registry is constructed with
  `{ factory, discovery }`; before, with the factory alone, and it listed devices through an unbound adapter's
  `listDevices()`. Which constructor a side has is told by its behaviour (`takesDeps`: one built with `{ factory,
  discovery }` asks that discovery when it lists devices), and an older side gets a factory that answers the unbound
  call with the discovery. A side picked wrong answers every call "this.factory is not a function"; golden marks such a
  reply as a fault (below).
- the **WDA foreground-answer shim** (`Side.asksWdaBundle`): since D48 (2026-11-02) a side's `WdaTreeSource` answers the
  launch's foreground question with WDA's active bundle id; before, it declined. Which a side does is told by its own
  `src/adapters/wda.ts` (optional; `WdaServer.prototype.activeAppInfo` is a function), and `RecordedTreeSource` takes
  it as its fourth argument: a side that asks is answered `{ kind: 'bundle', bundleId: REPLAYED_APP }` (fake-device.ts,
  the app every replay launches), so its wait matches at once; an older side is answered `declined`, whose wait it
  knows. A side picked wrong would turn every iOS WDA `launch_app` into a 3 s wait and a ⚠ line.

Where the recording meets each side:

| recording | adapter | parser exercised |
|---|---|---|
| iOS, raw WDA `/source?format=json` | side's `IosAdapter` over `RecordedTreeSource` (`recorded-source.ts`), which reads it with the side's `parseWdaSourceValue` — WdaTreeSource's own parse | yes |
| iOS, raw idb `ui describe-all --json` | side's live wiring (`defaultFactory`, kind idb): its `IdbTreeSource` asks the fake device | yes |
| Android, raw `uiautomator dump` XML | side's live wiring: its `AndroidAdapter` asks the fake device for the dump | yes |
| normalized `ui_snapshot` tree, either platform | served as it is (iOS through `RecordedTreeSource`, Android in place of the adapter's tree read) | **no** |

The **fake device** (`fake-device.ts`) is the process boundary: `child_process.execFile` is replaced before either side
loads, and answers `idb`, `xcrun simctl`, `adb` and the OCR recognizer's `swiftc` from the recording and a small device
profile: the screen size; the screenshot frame (grey, one rect painted on request — on iOS the same frame to
`simctl io screenshot` and to `idb screenshot -`, iOS's capture (`ios.ts#screenshotVia`) — so a replay serves the
truth capture's simctl frames for both commands and never shows the Dynamic Island idb draws); on iOS the launch commands and
`appinfo` (the recording's app); on Android the `dumpsys window displays` captures in `tests/fixtures` (API 33 Pixel_3a
with the keyboard hidden, docked or floating; API 36 with no IME entry), the `mInputShown` witness and the touchable
region (tests/helpers/android-dumps.ts's Gboard measurements), and `back` hiding the keyboard. Every command is logged —
what the tool would have sent. A command of a known binary the fake does not model is answered with nothing and logged
`UNMODELLED <command>`; the report counts them. Every other way of starting a process, and `fetch`, throws, so a run
cannot touch a device. Time is virtual (`clock.ts`): the sleeps of averi's one sleep owner (`src/util/sleep.ts`) move a
fake `Date.now` and `performance.now` and return at once, so a 12 s pixel poll or a five-stroke `scroll_until` runs in
milliseconds and the same on both sides; a run with calls and no virtual sleep warns that the owner has moved.

The recorded source is not in `src/` and not an `IosTreeSourceKind`: no averi.yaml can select it. It has to work against
an OLD checkout that predates it, so it takes the side's parser as an argument.

## Running it

```sh
# OLD and NEW each a git ref (checked out detached in a temporary worktree, removed afterwards) or a path;
# NEW defaults to this checkout. One checkout on both sides is refused: its modules would be compared with themselves.
node --import tsx scripts/differential/run.ts --old e1384aa --corpus <corpus dir> --out <report dir> \
     [--new <ref | path>] [--shards N] [--cap N] [--tools tap,scroll_until] [--only <regex on tree id>] [--worktrees <dir>] [--all]
```

A run fails (exit 1) on an `--only` that matches no tree, an unknown `--tools` name, a `--cap`
that is no whole number, a selected tree without a result. A tree neither side can read (`ui_snapshot` fails on both) is
named in a WARNING; it is no failure, for a broken capture may be compared on purpose. A `--tools` name no
call was made for (`type_text` on trees with no text field) gets a WARNING too: each tree's first `ui_snapshot` is compared
whatever `--tools` says, so the call count alone does not show it.

`node --import tsx`, not `npx tsx`: tsx's CLI opens an IPC pipe some sandboxes refuse. Git worktrees and the child
processes need a shell that may create them. The run writes `report.md` (counts per tool, unmodelled device commands,
the trees with diffs, the diffs grouped by what changed — numbers and quoted values blurred so one change on many trees
is one group, `device calls only` when the replies agree, with an example each), `diffs.jsonl` (every differing call,
both outcomes) and, with `--all`, `calls.jsonl` (every call).

On 12 cores a corpus of 479 trees (about 245 000 calls, each on both sides) took about five and a half minutes
(measured 2026-10-14; the corpus is outside git, and a larger one is expected to take longer in proportion).

Per tree:

1. **Device variants**
   - iOS: the screen; no screen (`idb describe` fails); with the keyboard in the tree, `tap` again under
     `app.ios.keyboardDismiss: [accessory]` and `[tap: <the first text with a unique label>]`.
   - Android: keyboard hidden; docked (back hides it); floating; API 36 with the keyboard shown by the input method but
     no IME entry in the window state; no screen (`wm size` fails).
   - Both: `real scale` (the frame at 3× on iOS, 1× on Android) and `other screen` (an iPhone 17 Pro Max, 430×932; a
     1080×2400 phone — a device that differs from the tree), on the first three targets, `tap` and the colour assert.
   - The no-screen variant calls `tap` and `assert`; the dismissal variants `tap`; floating and API 36 `tap` and
     `scroll_until`. Every other frame is at half the screen (scale 0.5, inside the pixel asserts' plausible range):
     a 1080×2220 frame costs ~100 ms to decode in pngjs.
2. **Targets** — `ui_snapshot` on both sides; every node either side's tree lets a selector address: a unique identifier
   (`id:"…"`), else a unique text (`text:"…"`, label or value), else a unique `label:` or `value:`, else its role with
   text or id (`role:… text:"…"`, `role:… id:"…"`); values holding `"` cannot be written in the grammar.
3. **Calls**, each on both sides with the same arguments, the device and the clock reset before each:
   - per tree: `ui_snapshot`; `swipe` up and down; one `tap` per text more than one node carries (the many-matches
     path); on a raw iOS tree `launch_app` (its foreground wait asks the source which app the tree is of);
   - per target: `tap`; `scroll_until` down, up and down `fully`; `assert` element, colour and ocr (a 1 s budget each —
     a static tree keeps its verdict, a longer budget only adds rounds); `type_text` on a textfield.
   - A colour assert's target is painted its own colour in the frame (at the frame's scale) and the assert expects
     that colour: sampling another rect, or the right rect at the wrong scale, fails. OCR reads no text in any region,
     so the ocr assert is compared on whether it may look and how it refuses.
   - The outcome of a call is the reply (text blocks, image sizes and content hashes, `isError`) and the device calls
     it made.

`tests/differential/` runs the harness on a committed sample — two `tests/fixtures` payloads (a raw WDA source, a raw
idb list) and a Compose dump from `tests/helpers/android-dumps.ts` — and checks that the recorded adapters read like the
live ones, that OLD = NEW differs nowhere, that a parser change shows where a tool reads it, that a device-only change
groups as `device calls only`, and that a colour assert passes on its own painted target. The converter's tests cover
`session.log` extraction, the classification of each file, de-duplication, and the names a raw payload and its saved
`ui_snapshot` take side by side.

## Golden mode: against the truth, not against another checkout

OLD vs NEW cannot see an answer both sides get wrong. The golden mode judges ONE side against ground truth (ADR 0020):
captures of the lab apps (`fixtures/apps/`, docs/plans/2026-10-15-ground-truth-lab-app.md), each naming in its manifest
entry the `screenshot` the device showed and a `truth` file (scripts/truth/schema.ts: per target the app's own frame,
whether a raw tap at its centre fired its action, what else that tap made the app log — its touch first, the positive
control that the tap reached the app at all — and how much of the target the screenshot shows in its own colour). The
fake device serves that screenshot instead of the grey frame (and refuses a profile whose frame is not its size);
`golden-spec.ts` says what each verb must answer for each kind of truth (tapped or refused and the remedy, colour pass
or fail, scroll_until reached or stopped, a tap or a stroke sent or not) — classes, not wording. It is a façade over one
file per cell family (`golden-spec/<family>.ts`: base, presented, forms, edges, bars, false-covers, text), the judges
they share (`golden-spec/judges.ts`), the leak judge over every capture's replies (`golden-spec/leak.ts`, below) and
phase 3's row types (`golden-spec/rows.ts`: R-off, R-outside-sv, R-sliver,
R-stroke, R-land, R-fully, R-band, R-under-chrome, R-overlap, R-dismiss; R-direction declared live only — golden never
asks a row marked `live`). Every tap and scroll_until row asks its target as an agent and the live golden do
(truth.ts#selectorOf: a text target by its string, a label target by its label, any other by its identifier; the colour
assert by the identifier), and accepts a reply that never found it where the replayed tree does not list it as asked
(target-contract.ts#askedUnlistedBy: a text target's string, TargetTruth.textListed); a text target under the chrome
whose identifier the tree lists is asked the plain stop by that identifier too, keyed `<tag>.id` (golden-spec/bars.ts:
the node the identifier names may read whole where the string is not listed — lab note B4-L1). The open tap
(`golden-spec/base.ts`, every family's open, uncovered whole target) asks where it lands: `Tapped`, every tap sent at
the centre of one of the target's nodes in the replayed tree, ±1 for the tools' rounding (`base.ts#atProbe`,
`NODE_CENTRE_SLACK`; truth.ts#nodeFramesIn reads the nodes by the selector the row asks — its identifier, a text
target's text, or a label target's label — from the capture golden replays; a node counts only where its centre lies
within the reach below of the probe's touch, the device's word over the tree's: base.ts#nodeCentres), or, where that
tree lists none so (idb lists no row of a long sheet past its first screen), at the target's probe point — the touch its
app logged for the probe that fired it — within the middle third of its extent (`OPEN_TAP_REACH`, a chosen value between
the measured 0.081 of own-parts' N, a whole target its tree draws narrower, and #26's 0.313), and not saying it moved
the tap off a cover over the centre (`tapped the uncovered part`); a tap moved off is averi steering around a cover that
is not there (calibration.json #26).
A row type is asked only of a target whose truth carries a measured `geometry` other than `whole`
(scripts/truth/truth.ts#geometryOf: measured when the app's state reports the system bands, its scroll views' clips or
its chrome — no capture before phase 3 does). A reply that says the target is not in the tree (a tap "waiting for
element … to appear", scroll_until's "never appeared in the tree", an assert's "not found within") is judged by its
effect first — a tap refused without its remedy, a stroke beneath the presented layer is the row's own mismatch; only
where the row would accept it is it no evidence either way, its mismatch said to be of that class first (`not in the
tree: …`). Except where the capture's tree really did not list the target: an edge row's `Expectation.absent`, set from
the truth's `TargetTruth.listed` for the replayed source (`scripts/truth/target-contract.ts#unlistedBy` — uiautomator
dumps no node the user cannot see), makes such a reply green, judged by what it did (nothing tapped, the strokes sent
for it). The presented colour row and a form's under-keyboard colour, `ocr`, scroll_until and (iOS) tap rows read
`absent` from the replayed payload itself (`golden-spec.ts#unlistedIn`, by `truth.ts#listedIn`: uiautomator's dump of
the active window, idb's list of the presented layer or of nothing beneath the keyboard), and hold the "not found" to
the way out each row requires (`judges.ts#judgedUnlisted`, a `WayOut`: a reader of `replies.ts` and its words): the
presented colour row by its tree source — under uiautomator the presented remedy (`PRESENTED_REMEDY`,
`#presentedRemedySaid`; never the active-window hint, as its tap row), under idb that or idb's reasons (`IDB_PRESENTED`;
`#idbReasonsSaid`, on `src/ui-tree/miss.ts#IDB_UNLISTS` and `#COVERED_FIRST`); the under-keyboard colour and `ocr` rows
idb's reasons (`IDB_REASONS`); the under-keyboard stop idb's reasons and the soft keyboard (`REASONS_AND_KEYBOARD`),
its tap idb's reasons and the soft keyboard idb lists nothing beneath (`REASONS_AND_KEYBOARD_UNLISTED`,
`replies.ts#keyboardUnlistedSaid`: the tap's timeout says it where idb's keys are read up by shape, D32 K1). A bare
"not found", or one naming another row's remedy, is a mismatch there. The 16 under-keyboard `ocr` rows are judged so
only where the host's recognizer reads (outside the sandbox): replayed by hand they answer as the colour rows, but they
are unproven on a Vision host, and would surface as 16 unknown mismatches if wrong. A wait whose
hint says the selector matched nodes, none usable ("it matched only 0×0 nodes …", "… clipped out above its scroll
container …"), is no such reply: the target is in the tree, refused for where it lies
(replies.ts#notInTree; edges/scroll-collapsing's A, #10). A scroll is asked toward the target (truth.ts#directionOf):
`right` or `left` for one wholly beside its scroll view's clip and level with it (a carousel's card,
edges/carousel-in-list), else `down` or `up` by its centre; R-stroke holds every swipe along that direction's axis (its
larger leg on it, either way — a turn back too): a stroke across a carousel's axis moves the page, not the carousel
(rows.ts#strokeRow). Its scroll view is not asked of a target its tree does not list — averi cannot tell which scroll
view holds a row it never saw (why, and the exception: rows.ts#StrokeOptions.scrollerListed; backlog D76) — but of a
target laid out nowhere (`CellTruth.absent`, T6: the L7 carousels' C at launch), asked `R-absent`
(golden-spec/edges.ts#absentRows) toward where the catalog says it lies (`CatalogTarget.toward`, kept as
`AbsentTarget.toward`): scroll_until and `fully: true` toward it, a reply that never found it judged by its strokes,
every touch-down inside its scroll view where the replayed tree lists that a scroller (truth.ts#scrollerListedIn:
uiautomator's `scrollable="true"`, WDA's ScrollView, Table or CollectionView, never idb) — D59b: a horizontal stroke
over the page's vertical axis goes over the nested carousel of unknown axis, inside its band — every swipe along the
direction's axis, and `fully: true` never "visible" (rows.ts#absentFullyRow; D52's `unfit` needs C drawn cut by the
clip, which no launch tree shows; D59's inferred axis needs a stroke that moved it, live only). Where src's unfitAlong
conditions hold over a framed target's truth and the replayed tree — listed whole where its frame lies, cut by its
scroll views along an axis with both sides on the screen, as large as the smallest of them there less 1, whose axis the
tree tells as that one (truth.ts#scrollAxisToldIn, uiautomator only) — `fully: true` is asked toward the cut and must
end D52's `unfit` after no swipe (R-unfit in R-fully's place, rows.ts#unfitSide, #unfitRow; backlog T6d: the lab's
carousel-in-list-cut).

```sh
node --import tsx scripts/differential/golden.ts --corpus tests/fixtures/truth [--side <git ref | path>] [--worktrees <dir>] \
  [--only <cell>[,<cell>…]] [--json | --against <base.json> | --census] [--pin <pins.json>]
```

`--only` keeps the captures a token names (a cell, a capture with or without its extension, either behind its run; a
token naming none is an error, and so is a run left with no capture to replay); `--json` prints the results as data (`GoldenJson`) in place of the report; `--census`, the
leak judge's census (below). `--against` a `--json` file of an earlier run (the one before a fix) prints, in place of
the report, what changed since
(`golden-diff.ts`): every check whose verdict, reply, device calls or faults differ, and every check only one run asks —
of the captures both runs replayed (one only this run replayed is named, not compared); the ratchet's KNOWN rows this
run finds green or no longer asks, as the keys to strike, per family file (a row skipped for want of OCR, or of a
capture not replayed, is held, as by the ratchet); each capture whose check count differs from COUNTS; and, under
`Re-pin`, each known mismatch whose reply is not its pin, line by line against it. It rewrites no `*.known.ts`: their
rows are built over tag lists, edited by hand. `--pin <file>` (beside any of the above) writes the known mismatches'
replies to the pins file (`ratchet.ts#repinned`): the pin of a row skipped here, or of a capture not replayed
(`--only`), is held from the file, and the pin of a row that ran green or is no longer KNOWN is dropped. The held pins
come from the file `--pin` targets, so it should normally target `tests/differential/golden/pins.json` — under `--only`
above all, or the other captures' pins are not there to hold. A check whose reply is a harness or JavaScript error
(`THROW`, "is not a function", "Cannot read properties of", the fake device's `differential:`) or whose call sent a
command the fake does not model (`UNMODELLED`) carries it as `faults` (`golden.ts#faultsOf`) — no evidence about the
tool either way.

The exit code is the ratchet's (`scripts/differential/ratchet.ts`, which golden.test.ts shares), over the captures
replayed, against this checkout's KNOWN and its COMMITTED `pins.json`, judged before `--pin` writes anything — so a run
that rewords a reply exits 1 even as it re-pins, and the next one, the new pins committed, exits 0: **1** on a mismatch
KNOWN does not list, a known one drifted from its class, reply kind, calls or pin, a fault (on any row), or a broken
target; **0** when every mismatch is a standing known one — the report's header then reads `N mismatches (N known, 0
new)`. A known row fixed (to strike) or a stale pin is reported, not failed on. The report lists what the ratchet found
under `## Ratchet`; `--json` and `--against` print it to stderr, keeping stdout theirs (`--against` without the re-pins'
diffs, which its own Re-pin section shows). `--pin` refuses `--side`: the pins are this checkout's replies. The split is
deliberate: golden's exit code is about behaviour (a new or drifted answer, a fault, a broken target), so a script may
gate on it alone; the bookkeeping — a fixed KNOWN row not struck, a stale pin, COUNTS — fails
`tests/differential/golden.test.ts`, not golden. The merge gate runs both.
`tests/differential/golden.test.ts` runs it over the committed truth on this checkout: no broken target, no check with a
fault, the checks per capture pinned, and the known mismatches listed by `<run>/<file> <target> <verb>` with their
class, their reply's kind (`scripts/truth/replies.ts#replyKind`: not found, Tapped, visible, PASS, FAIL, refused,
other), the taps and swipes they sent and their notes — and their full reply, pinned in the generated
`tests/differential/golden/pins.json` (keyed as KNOWN, each reply by line, so a wording change on an accepted row is a
JSON diff in review). A ratchet both ways: one fixed fails until struck off; a new one fails until fixed or listed; one
whose class, reply kind or device calls change fails until re-noted; one whose reply changes fails until re-pinned
(`golden.ts --corpus tests/fixtures/truth --pin tests/differential/golden/pins.json`, and the diff reviewed); a known
row that ran with no pin fails; a pin of no KNOWN row fails. A skipped `ocr` row (no recognizer here) is neither
compared nor needs a pin; its pins are written where the rows run — outside the sandbox, `GOLDEN_OCR=require node
--import tsx scripts/differential/golden.ts --corpus tests/fixtures/truth --pin tests/differential/golden/pins.json`,
which fails rather than skip them. It rewrites every pin from that run's replies — identical where nothing changed —
and holds only the pins of rows skipped and of captures not replayed. The ratchet is kept per cell family,
`tests/differential/golden/<family>.known.ts` (KNOWN and COUNTS of that family's cells only, aggregated by
golden.test.ts, which refuses a row filed under another family's file); a row may say what it is beside its class — `as:
bug:<docs/bugs file>` or `residual:<decision>`. `tests/truth/lab-notes.test.ts` ties the notes of both ratchets (this
one's `as`, the live KNOWN's `note`) and calibration.json to docs/bugs: every `bug:` an existing note, every `residual:`
a calibration.json residual's status or an ADR's numbered residual, every note calibration.json expects OPEN-RED with
its rows in KNOWN filed as it, and every note a KNOWN row is filed as an open note of calibration.json (but the
live-only ones it lists, each excluded from the calibration with its reason, and the notes calibrated on the replay
whose live KNOWN entries await a live record at their fix, `AWAITING_LIVE` (currently empty), each with its reason).

The form cells (`form-basic`, `form-errors`, `form-keyboard`, `form-prefilled`, `form-picker`; phase 1b) have no
coloured targets. Their truth (`CellTruth.form`) is the app's own model — per field its value, focus and the error it
shows with the identifier it shows it under, the keyboard's frame, the submits — and per control (field, submit, picker
row) where its frame lies (open, under the keyboard, partly covered, under the sheet, off the screen, not laid out —
measured from the app's frames by scripts/truth/truth.ts#situationOf, not declared) and what a raw tap at its centre
did. `golden-spec/forms.ts#formRows` holds their rows: `assert … error:` by the field-error rules of
docs/verification.md (each row names the rule it relies on, applied to the app's frames), titles and prefilled values
read back as text (the P5 sample: ’ “ ” – — … NBSP & diacritics), a secure value never read back, a tap under the
keyboard refused naming it (in the reply's own words — the selector it echoes is left out), the submit pinned above the
keyboard tapped and reached with no swipe, `scroll_until` touching down above the keyboard, a field under the pinned
submit whose probe tap submitted the form neither tapped nor "reached" without a swipe, and a lazy picker row swiped for
on the sheet. Per field, the `snapshot` verb reads `ui_snapshot`'s error column (`filter: role:textfield`, the textfield
whose rect holds the field's centre — by place, as an identifier may be every field's;
`golden-spec/forms.ts#snapshotRow`): on iOS its `error` is the message the rules pair, and none on any other field — but
a field whose error frame the capture did not record accepts none or its own message (no pairing judged:
`golden-spec/forms.ts#snapshotErrorOf`); on Android none (averi sets no `error` there: verification.md's contract) or
the field's own shown message, never another string; a field not open that the snapshot does not list claims nothing
either way. On `form-shared-id` (every field and its floating title one identifier, FE2) a pristine field's `error`
assert, asked with the same-identifier title below it, fails, and its `snapshot` row holds the title read as its error
to a mismatch; no tap is asked by an identifier fields share.
`golden-spec/false-covers.ts` asks a text target (`own-parts` L, N) by its text and a label target (`own-parts` I, an
icon button's icon: CatalogTarget.label) by its label, `label:"…"` — Tapped, reached with no swipe — and, under
WDA, R-dismiss of a form whose config taps its principal title (`toolbar-dismiss`, `toolbar-dismiss-bar`: a toolbar
over the title in the tree) in place of the form's under-keyboard tap row; the façade's `formExpectations` takes the
capture's source for it (the keyboardDismiss list is inert under idb). A replayed tree shows the dismissal sent, not the
keyboard going and the field then tapped (live golden, phase 5).

OCR on the real pixels (phase 4): an `ocr` row is judged by the host's own recognizer reading the captured screenshot.
golden.ts#ocrAvailability decides once per process with the harness's own minimal recognizer
(scripts/differential/ocr-probe.ts, never the src under test): the `ocr` rows are skipped only when the host is not
macOS, has no `swiftc`, or Vision answers `nilError` (inside a sandbox); any other failure asks them, so a side whose
recognizer does not compile or reads wrong is red, not skipped. When asked, the fake device passes `swiftc` and the
recognizer binary averi caches under `<tmpdir>/averi-ocr-bin/` through to the host (fake-device.ts#useRecognizer), so
each side compiles and runs its own on the screenshot the fake serves. A skipped row is a check marked `skipped` (its
reply says why, never a mismatch, the report counts them); golden.test.ts holds a skipped row's KNOWN entry where it
is and shows `the ocr rows are asked` as a skipped test; calibrate reads a skipped named row as NOT-ASKED. Run golden
and calibrate outside the sandbox to judge them; `GOLDEN_OCR=require` makes a skip an error (golden, golden.test.ts).
`golden-spec/text.ts` holds the rows, asked of any text target (CatalogTarget.text) by its string: the tree's `text`
and `ocr` pass on an open one (`ocr` exactly, or only as the recognizer may read the app's copy — its fold, and one way a measured
letter misreading or a grouped number's separator read as nothing: src/verify/ocr-fold.ts#readingDifference, ADR 0025); under the
status band, the chrome or Android's three-button bar `ocr` fails closed — a PASS or a reading measured what lies over
it (its "not found" right only where the capture's tree of that source lists no node carrying the string:
TargetTruth.textListed); across the gesture navigation band (the app's) a PASS or failing closed, never a FAIL on a
reading. The text family
(`text-sample`, `text-under-bar`, `text-nav-cut`) carries P5's sample strings; the under-keyboard form row gains its
OCR half beside its colour row (golden-spec/forms.ts).

The leak judge (`golden-spec/leak.ts`, A149) holds ADR 0043's A54 rule over every replay: no reply quotes an input's own
text. After a capture's rows, golden reads the inputs of the raw tree it replayed (and of an Android capture's
after-back dump) on its own, no averi code: WDA's `value` where it is not the `placeholderValue`, idb's `AXValue` (idb
tells no placeholder apart, so a placeholder counts as a text), uiautomator's `text` of an EditText, an
AutoCompleteTextView or a Compose text input, as averi reads one (a node marked `password="true"` of another class is
none, backlog A181); each marked secure where its source says so (WDA's `SecureTextField`, idb's `AXSecureTextField`,
`password="true"`). `tests/differential/golden-leak-parity.test.ts` holds that reading to averi's own parsers over the
committed corpus: every node they read as a `textfield` is an input with the same text and secure mark, but for a WDA
field whose value is its placeholder (empty to the judge) and idb's React Native multiline `TextArea` (an input to the
judge only). Golden refuses a normalized capture, whose tree holds no raw input. A reply holding 4 characters in a row
(code points) of an input's text quotes it, unless a named excuse (`leak.ts#EXCUSES`) lets each such run through: **own
arguments** (the call's own selector or expected text holds it, the rule's own exception), **the tree read** (every
occurrence lies in `ui_snapshot`'s JSON block, which lists each node's value; its note beneath is judged; an input not
secure, `Visa •••• 4321` included; a revealed password is dumped `password="false"`, the tree read's: ADR 0043's A163
amendment), **the app's copy in the tree read** (a secure input's text the JSON holds only outside every input's label
and value: idb reads an empty secure field's placeholder as its `AXValue`, and the lab's form-errors PIN error repeats
it) and **a mask** (a run all bullets says a length only, A103). A secure input's reading itself has no excuse, with a
bullet or none: `ui_snapshot` prints it all bullets (Android's `•••••t`, a hidden Material password's plain text, an
empty one's hint, idb's placeholder: ADR 0043's A157 and A189 amendments), so only its runs of bullets, a mask's, may
stand in a reply. A capture with a row asked gets up to three checks, verb `leak`, no device calls: `<capture> values
leak` over the recorded texts, where the tree holds one; and `<capture> sentinels leak`, where it holds any input: every
row asked again over the tree with each input's text, empty ones too, a sentinel of its own (`ZqaXvaKwa`, `ZqbXvbKwb`,
…; a secure field's, empty or not, `••••Zq…`, `leak.ts#sentinelled`), and each argument that is a recorded text, or a
selector's `text:`, `label:` or `value:` condition whose whole value is one, swapped for its sentinel
(`leak.ts#swapped`; a string that only holds one keeps it). So a short or common value (`0,00`, `+421`, `Name`) can
neither hide a quote nor fake one. Where the tree holds a secure input, `<capture> bare sentinels leak` asks every row
once more with each secure field's sentinel bare and padded (`ZqbXvbKwb `, no bullet in front, a space behind): a secure
reading with no bullet, as a hidden Material password field reads its plain text, which `ui_snapshot` prints all bullets
(ADR 0043's A189 amendment), its label too, which uiautomator reads trimmed — with that printing undone, all nine such
checks quote it, and with the label matched to the value untrimmed, the three Android ones. Only the leak judge reads
the sentinel replies. A green check's reply counts the replies and texts judged and the quotes each excuse let through
(`No reply quotes an input's text: 16 replies, 5 texts (excused: the tree read 20, a mask 5)`); a red one is class
`quotes an input's text`, its reply a line per row and input quoted, every input's text in the excerpt, excused or not,
said by its length (`<11 characters of lab.form-basic.name#0>`): never the text. They count in COUNTS as any check;
`--against` a run without them shows each under `## Changed` as `- NEW <capture> sentinels leak: ok` (or `bare sentinels
leak`). `golden.ts --corpus tests/fixtures/truth --census` replays with no excuse and prints every leak check with its
full reply (exit 0, nothing judged): over the committed corpus every quote it lists falls under one of the four excuses,
so with them every leak check is green. A partly masked reading appears only in the sentinel replays of the nine
captures with a secure field and asked rows (each holds a masked sentinel; the three form-prefilled ones reach A103's
path, an assert on the secure field), never in a recorded text; there `ui_snapshot` prints it all bullets and its `••••`
is a mask's, and with A157's printing undone those nine checks quote it. A real leak is not excused: it is filed as a
KNOWN row like any other mismatch (`{ cls: "quotes an input's text", kind, calls: [], note, as: 'bug:<docs/bugs note>'
}` under the capture's family file, pinned with `--pin`), so golden exits 0 until it is fixed, and a further quote in
the same capture changes the pinned reply and exits 1. The four hand-written sweeps
(tests/adapters/typed-text-leak.test.ts, tests/interact/fill-leak.test.ts, tests/interact/node-words-leak.test.ts,
tests/verify/assert-leak.test.ts) stay as the rule's pins, over what golden never asks (a fill, typing, node shapes no
capture holds).

What a replayed tree cannot judge — a fill, a clear, typing into the focused field, a dismissal — the live golden runs
on the lab simulator through averi's MCP tools, the app's model as the oracle (not a vitest test; it needs the
simulator; HID typing hides the soft keyboard, which `lab-device.ts` restores per launch through the simulator's own
keyboard preferences):

```sh
node --import tsx scripts/truth/live.ts --udid <lab udid> [--wda-port 8120] [--sources idb,wda] [--cases k1,b1]
node --import tsx scripts/truth/live.ts --serial <averi_lab serial> [--cases k1,b1]     # Android (phase 2b), adb outside the sandbox
node --import tsx scripts/truth/live.ts --udid <lab udid> --groups visibility,dismissal [--cells scroll-bounded] [--side <checkout>]
node --import tsx scripts/truth/live.ts --udid <lab udid> --groups ensure [--cases h1,h2,h3]   # D30: ADR 0033's held "no"
```

Phase 5 (`--groups forms,visibility,dismissal,ensure`, any of them; `forms` alone by default, so the reproduce lines
of the earlier summaries stay true): the visibility cases are built from each coloured-target cell's static truth by
`scripts/truth/live-visibility.ts` — taps judged by the app's tap log, scroll_until by the target's live geometry and
by R-direction over the strokes the app logs (LabState.offsets, .strokes: both apps report them), judged along the
scroll view's axis — across a carousel, whose offset the apps report from its leading edge, for a card asked `right`
or `left` (live-visibility.ts#distanceAt); the dismissal cases tap a field under the keyboard on the toolbar cells,
the cell's own keyboardDismiss configured. `ensure` (backlog D30, never by default) runs ensure_state on the held
cells (bare for 6 s, then Welcome; held-no-spinner through 4 s of a spinner): each needs the reply's bare entry probe
line; h1 and h2 judge the hold ending the second look heldS after Welcome, said in one line, h3 the full window before
a destructive rung (`scripts/truth/live-ensure.ts`, the app's phase events the oracle); a SKIP among them exits 1.
Among the `forms` cases, Android only, the keypad cases (backlog A105a, `scripts/truth/live-keypad.ts`: `kp-static-`,
`kp-shuffle-`, `kp-shuffle-late-` and `kp-slide-`, each `id` and `text`) run a flow's `type_pin:` with `keypad:` on
each keypad cell — static, shuffled at once or late after each press, slid to another offset; their timings in
`fixtures/apps/cells/keypad.json` — by id_pattern and by text_pattern, the digits the pad received the oracle.
`--rejudge` of a record with ensure cases needs `--groups ensure`. `--side <checkout>` runs an older averi's src (a
calibrate.ts checkout): a note's live calibration, recorded by hand in calibration.json `live` (rendered by
calibration-report.ts; `intermittent` where runs of one side differ). A not-ok case an existing note explains is KNOWN
(`scripts/truth/live-known.ts`, keyed by case, with its verdict class and the kind of reply it rests on — a weaker
contract than ADR 0020 §4's, no strokes and an `intermittent` case allowed ok, its header says why and what the
committed records measured); the exit code is 1 on an unknown MISMATCH and, in a run of this checkout (not `--side`),
on a known case not marked `intermittent` that comes out ok — fixed, to be struck off. `--record <file>` keeps every
read of a run (docs/truth/live-records/ holds review round 1's Android run, round 5's device check's iOS runs and the
live calibrations'), and `--rejudge <file>` judges it again with this checkout's judges, no device
(tests/truth/live-rejudge.test.ts does so for the visibility records). Under iOS, idb's companion must be up for the
lab simulator on its domain socket (`idb_companion --udid <udid> --grpc-domain-sock /tmp/idb/<udid>_companion.sock`).

The cell catalog is one file per family, `fixtures/apps/cells/<family>.json` (base, presented, forms, edges, bars,
false-covers, text, react-native, held, views, keypad — scripts/truth/schema.ts#FAMILIES); every lab app bundles
`fixtures/apps/cells.json`, which `node --import tsx scripts/truth/catalog.ts` generates from them (`--check` exits 1
when it is stale; tests/truth/catalog.test.ts fails then too), each cell stamped with its `family`, by which each app
routes it to its family's file (`AveriLab/<Family>.swift`, `dev/averi/lab/<Family>.kt`). A cell's `config` is merged
into the averi.yaml golden replays it under (`differential.ts#replayConfigs`, through the truth's `config`). A cell may
name the platforms that build it (`platforms`) and, on Android, the navigation mode it is captured under
(`navigation`): capture-run skips it elsewhere and says why (`catalog.ts#captureRefusal`, asked before the device's
own `LabDevice.unsupported`), so `bands` (gesture) and `bands-three-button` sit in one run and neither replaces the
other. How to add a cell: docs/plans/2026-10-15-ground-truth-lab-app.md, phase 3, B1. The react-native family is built
by the third lab app alone, the React Native one (`fixtures/apps/rn`, its README; schema.ts#LabApp, #appOf): the
capture and the live golden drive one app per run (`--app react-native`, lab-device.ts#LAB_APP: its own bundle and
package), a cell of the other app skipped and said (lab-device.ts#otherApp), and its captures sit in runs of their own
(`ios-rn-iphone17-ios27`, `android-rn-averi_lab-api33`, the manifest's `app` AveriLabRN).

The capture is one module, `scripts/truth/capture-run.ts#capture(lab, cells, opts)`, over a `LabDevice`
(`scripts/truth/lab-device.ts`: launch a cell in a fresh process and wait for its `ready`, read the app's state file,
a raw tap, the screenshot, the raw trees): `IosLab` (simctl, idb, WDA's own `/source`) and `AndroidLab` (adb). The
arithmetic — where a control lies, what a probe's events say, when a cell is broken — is `scripts/truth/truth.ts`,
pure and unit-tested (tests/truth/truth.test.ts). `capture.ts` and `capture-android.ts` are its command lines. Both
apps log every touch their windows receive (iOS: `UIApplication.sendEvent`; Android: the activity's and each dialog
window's `dispatchTouchEvent`), so a probe whose tap left no touch is a broken cell, not "not reached".

Recapturing iOS (a simulator, not the device-check one; WDA on its own port, built into its own derived data
`~/Library/Developer/Xcode/DerivedData/averi-wda-lab`, never device-check's `averi-wda`; idb's companion must be up for
the simulator):

```sh
cd fixtures/apps/ios && xcodegen generate && xcodebuild -scheme AveriLab -destination 'id=<udid>' -derivedDataPath build build
xcrun simctl install <udid> fixtures/apps/ios/build/Build/Products/Debug-iphonesimulator/AveriLab.app
node --import tsx scripts/truth/capture.ts --udid <udid> --out tests/fixtures/truth/<run> [--family forms] [--cells form-basic,…]
```

`--family` keeps the cells of those families, `--cells` those cells (both given: the named cells of those families); a
name that matches nothing is an error. A run of some cells adds to (or replaces those cells in) the run's manifest;
the other cells keep their captures. A manifest names one device: a run into a directory captured on another device is
refused. A catalog target the app lays out no frame for, where the catalog allows it (`mayBeAbsent`: the four L7
carousels' C, not composed at launch), is recorded in the truth's `absent`, never probed, with whether each raw tree
lists it and the direction it lies in (`toward`, the catalog's, required with `mayBeAbsent`): golden asks it
`R-absent` (above). Any other missing frame fails the cell, as does a cell left with no
framed target. A cell whose capture throws fails alone: its files go to `<name>.tmp` and are renamed only once all are
written, so nothing of it is written (an earlier capture of it stays whole) — but a rename that fails after every
`.tmp` was written leaves it mixed, its why naming the files renamed and the `.tmp` files left —, the other cells are
captured, and the manifest is written listing it under `failed` with why (host paths out), until a run captures it
again; golden says each run whose manifest lists one on stderr, changing no row. A halt (`CaptureHalt`: the IME set up
against the cell, a pinned submit with no bar; or a programming error — a TypeError, ReferenceError or RangeError, the
capture's own or a library's — rethrown once the summary is said) stops the run once the manifest is written. Exit
code 1 when a cell is broken or failed, or the run halted; failures carried from an earlier run are said, not counted.

Android (fixtures/apps/android, Compose; an emulator of its own — the committed run is a dedicated `averi_lab` AVD,
Pixel 3a profile, API 33 — never the device-check AVD; JDK 17, the Gradle wrapper's 8.13). The truth is in screen
pixels, uiautomator's units (`scale` 1); the golden profile is the fake device's API 33 Pixel_3a, keyboard hidden:

```sh
cd fixtures/apps/android && ANDROID_HOME=~/Library/Android/sdk ./gradlew assembleDebug
adb -s <serial> install -r fixtures/apps/android/build/outputs/apk/debug/AveriLab-debug.apk
node --import tsx scripts/truth/capture-android.ts --serial <serial> --out tests/fixtures/truth/android-<avd>-api<N> [--family presented]
```

The capture refuses a lab app installed that is not the one built in the checkout (`scripts/truth/installed-apps.ts`).

The Android app builds the coloured-target cells and, since phase 2b, the form cells (Forms.kt: the IME drawn over the
form, only the pinned submit's bar riding on it); another layer is skipped and said so. A cell captured with the IME up
also writes `<cell>.ime.json` — what averi's keyboard queries answered, shown and after one `back`, all but the
IME-down `dumpsys window displays` (schema.ts#ImeCapture) — which golden's fake device serves in place of its stock
Pixel_3a dumps (CellTruth.ime), starting each call with the keyboard shown.
It also writes the screen after that `back` — `<cell>.after-back.xml` and `<cell>.after-back.state.json`
(CellTruth.afterBack) — whose dump the fake device answers once a call sends `input keyevent 4`, so a tap the guard
moves through `back` is replayed against the layout the app takes then.
Under a floating IME (Gboard's Floating tile, set by hand: `form-keyboard-floating`, `ime: floating` in the catalog —
the capture refuses it docked, and refuses every other form cell floating) the app hears of the 132-px strip only; the
capture reads the panel from the shown touchable region (truth.ts#imePanels) and holds a control whose centre lies under
it `under-keyboard` (FormTruth.keyboard.panels), its scroll_until's touch-downs off the panel and the band (a touch-down
beside the panel or between it and the strip is the app's: lab finding FU1).

An Android capture writes the device's own `dumpsys window displays` with the IME down beside its truth
(`<cell>.displays.txt`, CellTruth.displays — for a cell captured with the IME up, read after that `back`: the one
source of that dump), which the fake device answers in place of its stock gesture-navigation Pixel_3a dump while the
keyboard is hidden (DeviceProfile.windowDisplays) — the system bands averi reads come from the
capture, so `bands-three-button` (captured under three buttons) is replayed against its own bar `[0,2088][1080,2220]`,
not the gesture band `[0,2154][1080,2220]`. A capture without the file (every Android cell captured before it) is
served the stock dump, which is the gesture-mode lab AVD's own.

R-fully on a flush edge (rows.ts#fullyRow, #flushProbe): Android's uiautomator cuts a node flush with its scroll
container's edge, and averi's `fully` stop probes such an edge with a swipe toward it (9c7885e). A replayed tree never
moves, so the probe's "moved nothing" is accepted — only where the truth bears it out: what shows of the target ends on
the named side at its scroll view's edge, and a swipe touched down inside that scroll view dragging toward that edge.
Whether the probe reveals the row and the stop goes on is the live golden's (phase 5).

### Calibration on the bug notes (phase 3)

`scripts/truth/calibrate.ts` runs golden (`--json`, the whole corpus) over the src of each before and after commit
`scripts/truth/calibration.json` names — every visibility note and the field-error notes, each calibrated on golden
rows, or why none can be (needs a cell, phase 2b, a live run, OCR; a residual), and every other bug note excluded with
its class — and writes its report to `--out <file>` (stdout without it; `<out>.partial` for `--note` runs); the
committed `docs/truth/calibration.md` comes from `--out docs/truth/calibration.md`:

```sh
node --import tsx scripts/truth/calibrate.ts --worktrees <dir> [--note <n>[,<n>…]] [--out <file>] [--remove] \
  [--cache <dir>] [--no-cache]
```

A note is CALIBRATED when every row it names is red before with the note's own symptom (`defect`, matched against the
mismatch or the reply — a red row that differs only in a remedy's wording does not count) and green after. A note with
several fixes names a before/after pair per further fix (`pairs`: each its own `before`, `after`, `checks`, `defect` and
`expect`), each judged alone and reported as `<n>.1` (the note's own pair), `<n>.2` … — so #7's second fix needs its
own symptom (`covered by scrollable`) red at its first parent, not only the first fix's; a note without `pairs` is its
one pair, as before. A side counts
only when it passes the canary: no check with a fault, the `open` cell replayed and green — a side miswired still prints
JSON, every row an error a refusal row would accept. Every row of the corpus is compared at each fix: one green before
and red after that the note does not name is reported as regressed elsewhere, and fails the run unless the note's
`regressions` records it. An open note is judged on the working tree; for the lab findings (L1, L2) their family's KNOWN
(`tests/differential/golden/presented.known.ts` for L1, `forms.known.ts` for L2) owns the ratchet and calibration.json
only the note→rows link, so a fix that strikes their rows off KNOWN turns them OPEN-NOT-REPRODUCED, and calibrate exits
1, until the note becomes `calibrate` with its fix. Checkouts (`differential-cal-<sha>`) are kept for the next run and
reused only when they are at that commit with no change of their own; `--remove` removes those this run created. Exit
code 1 on a verdict other than the note's `expect`, or an unrecorded regression. A golden process that printed no JSON
or was killed is run once more; a side that still does not load says why (the exit code or signal and the last lines of
stderr, or git's stderr), and `--out` then leaves its file as it is and writes `<out>.failed`. With `--note`, which runs
some notes only, `--out` writes `<out>.partial`, the full report left as it is. The sides run half the cores at once,
and each side that loaded is kept in a cache (`scripts/truth/side-cache.ts`; `<worktrees>/side-cache` unless `--cache`
names another directory) under a key of the side (a commit's SHA; the working tree's `src/` as on disk) and everything
of the harness its run depends on: every file under `scripts/differential`, `scripts/truth` (but `calibration.json`,
which golden never reads, and the Markdown), `tests/differential/golden` and `tests/fixtures`, the corpus, the `src`
this checkout's harness loads itself (the run-time import closure of `golden.ts`), its `package-lock.json`,
`package.json` and `tsconfig.json`, the node version and the host's `ocr` rows: skipped (a sandbox skips them, so its
runs never stand in outside it), or asked and read by the host's recognizer (its `swiftc` toolchain and macOS build). So
a run after a table edit or a fix outside that closure replays only the sides whose key changed; the console names the
sides taken from the cache. A side whose key changed while it ran (the harness or `src/` edited mid-run) is not kept,
nor one whose golden process decided its `ocr` rows otherwise than calibrate's own probe, which the key names (each
process probes for itself). `--no-cache` runs every side and keeps the runs afresh (a refresh: the cache is written, not
bypassed). Entries are never pruned — none can be served stale, the key being the content; delete
`<worktrees>/side-cache` to reclaim the space, and the next run is cold.
`tests/truth/calibration.test.ts` pins the table against docs/bugs and the git history, and the verdicts, the canary,
the wiring, a side that fails and the pool as pure functions; `tests/truth/side-cache.test.ts` the key and the cache.

## Corpus format

One directory per capture run, one file per tree, and a `manifest.json` (`corpus.ts`). The directory's name is the run —
the manifest names none — and a tree's id in a report is `<run>/<file>`:

```json
{
  "platform": "ios",
  "screen": { "width": 402, "height": 874 },
  "device": "iPhone 17 simulator, iOS 27.0",
  "note": "optional",
  "captures": [
    { "file": "D-swift-form.json", "source": "wda", "form": "raw", "app": "Skeleton Internal" },
    { "file": "B2-idb-iban.snapshot.json", "source": "idb", "form": "normalized" }
  ]
}
```

- `source`: `wda` | `idb` (iOS), `uiautomator` (Android). `form`: `raw` — the payload the source read off the device
  (WDA's `/source?format=json` body, idb's `ui describe-all --json` array, the `uiautomator dump` XML) — or
  `normalized` — a UiNode tree as `ui_snapshot` printed it, replayed without the parser. `ui_snapshot` prints no
  `"secure": false` and no `frameworkId` (src/mcp/tools.ts#snapshotJson), so a normalized Android tree carries
  neither: on replay a framework's ids (`android:id/`, and AppCompat's sub-decor ids in the app's package) count as
  the screen's own (src/ui-tree/screen-identity.ts#screenIdentity), where the parser's tree leaves them out. The normalized
  Android trees in the corpus are Compose, whose decor `content` and `action_bar_root` are screen frames and
  left out as such, so no row reads otherwise; tests/differential/corpus.test.ts fails on one in git (the committed
  corpus's, and the Compose snapshots `convert.ts --repo` adds) that lists, outside a frame, an entry the parser marks
  a framework's in the committed raw dumps; a device run's trees, out of git, are not checked.
- `screen` (in the tree's units: points on iOS, pixels on Android) is what the fake device answers for the screen; a
  capture's own `screen` and `app` override the run's.

The corpus of real device trees stays out of git. `convert.ts` builds one from the device-check scratch directories
(`run<N>-ios`, `run<N>-android`, subdirectories included), each file classified by its content: raw WDA `/source`
bodies, raw idb `describe-all` lists, raw dumps, saved `ui_snapshot` trees, and every unfiltered `ui_snapshot` the
averi server logged in the run's `session.log` — all de-duplicated by content across the runs. It also takes the
repository's fixtures and the synthetic trees in `synthetic.ts` (among them two raw WDA captures whose status-band
header beneath a presented screen is given an identifier, so a selector reaches it). Skipped, with the reason in the
manifest's `note`: WDA's XML `/source` (no parser reads it), filtered snapshots, and files that hold no tree.

A device-run file's name in the corpus (`convert.ts#corpusName`) is its path, subdirectories flattened into it
(`F1poll/1.json` → `F1poll.1.json`), with an extension that says what it holds:

- a raw payload is `<name>.json` (WDA, idb) or `<name>.xml` (a `uiautomator` dump) — a `.txt` or `.raw` takes the one
  of its content;
- a normalized tree saved as `.json` keeps its name; saved under any other extension (`.txt`, `.raw`, `.xml`) it is
  `<name>.snapshot.json`. So a raw payload saved beside the `ui_snapshot` of the same screen under the same name, as
  below (`acct2.xml` beside `acct2.txt`, `contacts-list-wda.json` beside `contacts-list-wda.txt`), is kept as two trees
  — `acct2.xml` and `acct2.snapshot.json` — and a normalized Android tree is never named `.xml`;
- a tree the server logged is `session-<call>.json`.

The ids of normalized trees saved as `.json` are what they were before this rule; those saved under another extension
moved, so an id quoted before it now reads `….snapshot.json` (`run14-ios/B1-idb-swift.json` is
`run14-ios/B1-idb-swift.snapshot.json`; run11–run14 Android's `snap*.xml` are `snap*.snapshot.json`).

A raw payload saved as `.txt` or `.raw` beside a different `.json` of the same name (`x.txt` holding a WDA body
beside `x.json`) still fails the conversion (`duplicate corpus file x.json`): rename one.

**Rebuilt runs are not device captures.** A run may hold raw payloads REBUILT from normalized trees — the corpus's
`rebuilt-idb-ios` holds an idb `describe-all` list rebuilt from each normalized idb tree (idb's normalization maps
element by element, so the inverse is exact up to the type within a role and minus the parser's own marks, such as a
field's `error`: 41 of its 94 trees carry such marks from the parser that read them, so an OLD parser gives back 53 of
the 94 exactly). Such a run says so in its manifest (`device` and `note`, and each capture's `note`), and every tree in
it is also in its own run as normalized: it lets an idb parser change show where no raw payload was saved (the IBAN
`_error` pairing), but it is no evidence of what a device sends. `report.md` lists each run replayed with what its
manifest says it is. `convert.ts` does not build it: the script that does is kept in the run's directory, outside the
repository like the corpus.

```sh
node --import tsx scripts/differential/convert.ts --runs <dir of run<N>-* dirs> --repo . --out <corpus dir>
```

## Saving raw payloads in a device check

A normalized tree hides every parser change: the harness can only replay what the parser already made of it. A device
check should save, next to each tree it reads, the raw payload the tree source returned:

- iOS WDA: `curl -s 'http://127.0.0.1:<port>/source?format=json' > <name>.json` (session-less, as the fixtures
  `tests/fixtures/wda-capture-*.json` were captured; averi gives the first simulator port 8100, the next 8101 —
  adapters/wda.ts#wdaPortFor), right after the `ui_snapshot` of the same screen;
- iOS idb: `idb ui describe-all --json --udid <udid> > <name>.json`;
- Android: `adb -s <serial> exec-out uiautomator dump /dev/tty > <name>.xml` (the trailing status line is fine —
  the converter keeps the XML as is and the adapter strips it).

Then add them to a run directory with a manifest (`form: "raw"`), or let `convert.ts` pick them up — the raw payload
and the saved `ui_snapshot` under the same name are both kept (the naming rule above).

## What it does not cover

The scratch harness this replaces drove averi's internal functions directly; several of its sections ask questions no
tool call can express:

| section | at the tool level | how, and what not |
|---|---|---|
| TAP | **covered** for addressable nodes | `tap` per target, screen / no screen, Android keyboard hidden / docked / floating / API 36, iOS dismissal configs, many-matches texts. Not: nodes no selector addresses (no unique id, text, label, value or role pairing — the unlabelled headers and content containers); the "sent" sentence variant; a synthetic keyboard line over trees without one. The status-bar sentence beneath a presented screen in particular: the real status-band headers of the device trees (`0,0 402x102`, `0,0 402x116`) carry no identifier or label, so no selector addresses them, and it is covered only on the two synthetic header-id trees |
| PIXEL | **covered** for addressable nodes | `assert` colour (on a painted target) and ocr per target, with and without a screen, at real scale and on another screen for the first three. Not: the turned device; OCR content (the fake recognizer reads no text — the golden mode's `ocr` rows read the real pixels with the host's recognizer, above) |
| ROUNDS | **partly** | `scroll_until` down, up and down `fully` on the recorded static tree with real strokes. Not: plays with a synthetic corroborated or vetoed keyboard cover, `found` pairs, the band and two-way-screen variants — reducer inputs a static recorded tree cannot produce |
| GUARD | **partly** | `tap` under the iOS dismissal configs on trees with an in-tree keyboard; Android's oracle hidden, docked, floating, API 36 (no IME entry), back hides. Not: the synthetic WDA band on keyboard-less iOS trees; a witness that answers unknown |
| PICK | **partly** | the dismissal tap inside `tap` under `[tap: first unique text]` — one candidate per tree, not every non-interactive node |
| KEYPOS | **not covered** | keyboard-position internals; their effect shows in `tap` and `scroll_until` |
| SEQ | **not covered** | the scroll tests' own `round` sequences are unit tests, not trees |

Tools not called: `run_flow`, `ensure_state` and `verify` need an averi.yaml with states and flows written for the
app on screen, and drive several screens — a static recorded tree is one; `press_key`, `terminate_app`,
`open_deep_link`, `install_app`, `get_logs`, `list_devices` and `select_device` read no tree (one device command
each, or none); `screenshot` would return the fake's grey frame.
