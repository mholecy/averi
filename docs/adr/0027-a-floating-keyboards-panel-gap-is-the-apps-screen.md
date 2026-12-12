# 27. A floating keyboard's panel gap is the app's screen

Status: accepted 2026-10-23 (round 1023b, open-bugs row 15, the orchestrator's decision on the owner's standing: speed
and stable, truthful results; no false refusal where the reading already holds the evidence, never a false "visible").
Implemented on `bugs/r1023b-fu1`. Refines the full-width cut recorded in the Status of
docs/bugs/2026-10-05-android-floating-gboard-keyboard.md (`cb77485`), which no ADR held.

## Context

- docs/bugs/2026-10-16-lab-android-scroll-until-refuses-the-submit-between-a-floating-keyboard-and-its-strip.md: on
  Android (API 33, Gboard floating) the IME window's touchable region is the panel `[71,1092][1008,1884]` and the band
  `[0,2088][1080,2220]`. The app's pinned submit `[55,1928][1025,2060]` lies wholly in the 204-px strip between them;
  a raw tap at its centre fired it. `scroll_until` refused it after two swipes that moved nothing: "never intersected
  the 1080x1092 screen above the soft keyboard". A false refusal (priority 2).
- **Why.** `scroll_until` judges a covered read against ONE keyboard line, the top of the highest covered rect, and
  everything below it counts as covered, full width. The tap guard and the pixel poll test the rects themselves, so they
  were right (the golden `submit tap` row: `Tapped`).

## Decision

**A match whose rect lies wholly inside the panel gap, and which stops cleanly there, is judged there.**
- The gap (`ui-tree/keyboard-cover.ts#panelGap`, the one owner of keyboard geometry): for a shown cover with panels,
  the band's width from the lowest panel's bottom down to the band's top; none when it has no height (a panel reaching
  into the band's rows), none for a docked keyboard, WDA's band or idb's, and none when `panelsBeyond` dropped any rect
  of the region (a partly refused region): the reading carries it as `KeyboardCover.gap` only from a region admitted
  whole.
- `scroll_until`'s read (`interact/scroll-read.ts#inGap`) judges a match in the gap only when its rect is inside it on
  all four sides, and keeps that judgement only when it is `reachable`, all of it in the gap and nothing clipped.
  Otherwise the judgement above the cover's top edge stands, word for word.
- No new sentence. A clean gap stop is what the whole screen says too, so the witness rule finds the cover moot: no
  witness is asked, and the reply is the no-keyboard one ("fully visible after 0 swipes"). A gap judgement that is not
  clean is dropped, never worded.
- Strokes are unchanged: they stay above the cover's top edge. The gap is no stroke box.

## Why it is safe (priority 1 first)

- A rect in the gap misses every covered rect by construction: it is below every panel and above the band, computed
  from the same reading, in the same round, that every other keyboard question uses. The tap that follows reads the
  keyboard again.
- Only a region admitted whole has a gap. A rect `panelsBeyond` drops (off the band's screen) shrinks the cover, and
  it may lie in the strip; the full-width cut fails closed there, so a partly refused region keeps it.
- Rects under or beside a panel's rows are not inside the gap, so they stay refused.

## Risks accepted

- (R1) An IME that DRAWS outside its touchable region, in the gap, would let a target there be called visible. Measured
  false for Gboard on API 33 (the tap fired the submit; the screenshot shows the gap clean but a few pixels of the
  panel's shadow at its top). Other IMEs are unmeasured; `panelsBeyond`'s exact-band admission refuses odd regions
  whole, and a region it admits only in part opens no gap. The tap stays guarded by the same rects, so the harm would be a "visible" claim, never a key press.
- (R2) A panel dragged between rounds: the exposure the tap guard and the pixel poll already accept. The gap is read
  fresh each round, and a stop after a stroke is reported only on a settled confirming read.

## Residual

A target BESIDE a panel, in its rows (left or right of its columns: x < 71 or x ≥ 1008 on the lab's capture), or partly in the gap and partly beside or under a panel's rows,
is still refused naming the keyboard, though the tap guard would tap it. It fails closed.

## Amendment: the rules that admit a panel live behind the oracle (2026-12-04, backlog A151)

The gap stays where this ADR put it: `ui-tree/keyboard-cover.ts#panelGap`, asked by the reading. What moved is the
admission before it. The oracle no longer hands ui-tree a raw region and the input method's word
(`KeyboardOracle.touchable()`, gone): it answers `KeyboardOracle.panels(band)` with `{ panels, whole }`, the rects
admitted beside the band and whether nothing of the region was refused. On Android the rules are
`src/adapters/android-wm.ts#panelsBeyond`, with its `RegionRefusal` and the one stderr line a refusal is said in
(`#regionNotice`, written once per distinct line by the adapter, `android.ts#AndroidAdapter.keyboardPanels`). The
rules, their measurements and every reply are the same: "a region admitted whole" above is now `whole`, and a region
`panelsBeyond` dropped a rect of is `whole: false`, so it still opens no gap. The adb call, its moment and its order are
unchanged, so the recorded captures replay as before.

## Amendment: the panels call's `mInputShown` is the reading's witness (2026-12-12, backlog A169)

`KeyboardPanels` carries an optional `witness`: the input method's word read in the panels call itself. On Android that
is the `mInputShown` TOUCHABLE_COMMAND already read to admit a panel (`src/adapters/android.ts#AndroidAdapter.keyboardPanels`
hands up the read's own word, whatever was admitted). `src/ui-tree/keyboard-cover.ts#readKeyboard` takes it as the
reading's witness when it says `shown` or `hidden`, so `over` on a covered point and `corroborated` after `cover` make
two adb calls, not three. `unknown` or absent leaves `witness()` to be asked, and a witness asked before `panels` stays
the reading's. `witnessDenies` is still the one decider. No caller changed.

**Measured first** (emulator-5554, averi_lab AVD, API 33, 1080x2220, main a2d71238; raw rounds in
`tests/fixtures/touchable-witness-api33-a169.json`). An ad hoc loop, kept outside the repo, ran the reading's three calls in its order (state,
TOUCHABLE_COMMAND, INPUT_SHOWN_COMMAND), each one adb call through `execFile` as the adapter makes it. It ran 8 s on
the launcher with the keyboard down (133 rounds), then through a live golden run of k1, k4, k6, k7 and kf1–kf3 (7 ok,
1314 rounds), where the keyboard went up, floating, and down under the cases' own calls:

| | rounds | TOUCHABLE_COMMAND median / p90 | INPUT_SHOWN_COMMAND median / p90 |
|---|---|---|---|
| band up (state shown) | 1084 | 24.5 / 29.3 ms | 18.4 / 20.7 ms |
| keyboard down (live run) | 230 | 26.5 / 34 ms | 19.3 / 23.9 ms |
| keyboard down (idle) | 133 | 23.3 ms | 18.1 ms |

No call failed. The one command's `mInputShown` agreed with the separate call's in 1309 of the 1314 live rounds and
all 133 idle ones; the 5 that did not are transitions, below. The docked keyboard's read is the recorded capture
`tests/fixtures/truth/android-averi_lab-api33/form-keyboard.ime.json`, which this AVD's floated Gboard did not repeat.
The saving is one `INPUT_SHOWN_COMMAND`, about 18 ms, per covered `over` and per `scroll_until` round whose band asks
`corroborated`. A veto's re-check round that stays covered is 2 calls, not 3.

**What the rounds show** (indices into the fixture's `live` rounds):

- 5 rounds where the two words disagreed. In rounds 196, 219 and 338 the input method was coming up: the window read
  hidden, the panels call `false`, the separate call `true`. `panels` is not asked of a hidden reading, so nothing
  changes there (`unlocated` asks the separate call as before). In rounds 649 and 840 the keyboard was leaving: the
  band and the panels call read shown, the separate call 20–30 ms later read hidden, and the next round read hidden on
  all three. The loop ran beside the cases' own `back` presses, which may have caused them.
- 3 stale-band rounds, 129, 328 and 1313: the window read shown while both words said hidden, so the seeded reading
  vetoes as the separate call did. Each was a one-round transition (the round before read shown on all three; the
  next, where there is one, hidden on all three), not the seconds-long stale state measured after a navigation in
  2026-10. They are consistent with the argument below; they are not its proof.
- 8 harmless rounds (30, 197, 339, 506, 529, 659, 850, 1107): the window read hidden while both words said shown, the
  keyboard coming up; nothing asks `panels` there.

**Why the veto still holds.** The safety argument rests on the command, not on those rounds. The panels call's word
is the separate witness's own command (`INPUT_SHOWN_COMMAND`, run first in TOUCHABLE_COMMAND's line), and it is still
read after `state()`. The stale band is the window state lagging an input method that has already said hidden. A word
read after `state()` has seen that hidden whether it comes from the panels call or from the call after it.

**What it costs.** The race on the other side widens: before a `back`, the input method's word is now about one call
(~20 ms) older than it was. A keyboard that leaves inside that gap (rounds 649 and 840) is read covered and confirmed,
and the `back` meant for it lands on no keyboard. That `back` is a navigation, reported as
`src/interact/keyboard-window.ts#AfterKeyboardDismissal`, the race that class names: between any reading and its
`back` a keyboard may go, and the separate call only narrowed that by one call's length. It never closed it. This
change widens it by the same length.

**No word crosses a wait.** A reading's seeded word is of its moment, so a question asked after a wait gets a fresh
reading. The guard's re-check round judges the settled target's new point on a reading taken after the settle, never
on the round's first. Review found that reusing the first reading confirmed a moved target with a pre-settle `shown`
and pressed `back` (pinned in `tests/interact/keyboard-window.test.ts`). The fresh reading costs one state call (and a
panels call with the band up, and the separate witness when the moved point is covered and the panels call carried
no word) in the rounds where the old point reads clear. The worst case is 24 calls over six
rounds, 30 without the word. `src/ui-tree/keyboard-cover.ts` (WHAT A READING ASKS) has the count.

**scroll_until, and the tap's aim.** A round may ask the eyes (an OCR look at a screenshot) before it asks
`corroborated` (`src/interact/scroll.ts`), and a tap's aim may ask the keyboard line of its told look after the eyes'
order question (`src/interact/tap-judgement.ts`), so the seeded word can now be from before that ask, where the
separate call came after it. This is harmless. The eyes look at the screen and change nothing on it. The word is from
the same moment as the tree and the band the round judges, which were read before the eyes as well. The separate
call's later word was of a moment the round's tree was not.

The replayed captures are unchanged: they serve both commands, and a reading that no longer asks the second one
replies the same.

## Amendment: the A169 rounds repeated with Gboard docked (2026-12-12, backlog A215)

A169's rounds were the AVD's floating Gboard only. The same three calls, in the same order and through `execFile`, ran
with Gboard docked (emulator-5554, averi_lab AVD, API 33, 1080x2220, main cbc7e4ef; raw rounds in
`tests/fixtures/touchable-witness-api33-docked-a215.json`, replayed through the real adapter and `readKeyboard` by
`tests/integration/android-keyboard-docked.test.ts`). Gboard was docked by its own menu (the Floating toggle), and
floated back after the run the same way. Its floating mode and position prefs and the panel's rect
`(359,1269,1040,1912)` were as before, and k1, k4, k6, k7 and kf1–kf3 ran 7 ok after it. The sampler ran 8 s on the
launcher with the keyboard down (110 rounds). Then it ran through a live golden run of k1, k3, k4, k5, k6, k7, k7f and
kf1–kf3 (7 ok; the kf cases SKIP with the keyboard docked), 1765 rounds:

| | rounds | TOUCHABLE_COMMAND median / p90 | INPUT_SHOWN_COMMAND median / p90 |
|---|---|---|---|
| band up (state shown) | 1377 | 25.7 / 32.2 ms | 19.3 / 24.2 ms |
| keyboard down (live run) | 388 | 27.2 / 35.7 ms | 20.3 / 25.1 ms |
| keyboard down (idle) | 110 | 26.3 / 40 ms | 18.8 / 30.7 ms |

No call failed. The timing is A169's within a millisecond or two, so the saving holds docked: one
`INPUT_SHOWN_COMMAND`, about 19 ms, per covered `over` and per `scroll_until` round that asks `corroborated`.

**The cover.** Every band-up round read the docked band `[0,1398][1080,2220]`, 822 px. Its region in the same call was
one rect equal to it (`SkRegion((0,1398,1080,2220))`). `panelsBeyond` admitted no panel and refused nothing, so the
cover is the band alone, whole, with no gap. That is what the recorded capture `form-keyboard.ime.json` reads, and the
replay holds it for all 1377 rounds.

**The words.** The panels call's `mInputShown` agreed with the separate call's in 1757 of the 1765 live rounds and all
110 idle ones. The 8 that did not are A169's two kinds of transition:

- 3 coming up (rounds 219, 1026, 1545): the window read hidden, the panels call `false`, the separate call `true`.
  `panels` is not asked of a hidden reading, so nothing changes.
- 5 leaving (rounds 807, 936, 975, 1227, 1535): the band and the panels call read shown, the separate call 20–40 ms later
  read hidden, and the next round read hidden on all three. This is A169's widened race, and its cost is the one named
  above.

**The stale band.** In 4 rounds (127, 209, 437, 616) the window read shown while both words said hidden. Each was one
round, between a round shown on all three and one hidden on all three. Docked, the region in those rounds is still the
docked band beside `mInputShown=false`. A floating keyboard's region there names its panel. `panelsBeyond` has no rect
beyond the band to refuse, so the region is admitted whole. The panels call's `hidden` still vetoes: `over` is denied
and `corroborated` false, on two calls, as the separate call did on three. The replay holds this for all 4.

Docked, the IME window keeps that region, with `mInputShown=false`, for 0.65–0.9 s after the keyboard leaves (the
stale round and up to 13 after it). On the way up, a read can say `mInputShown=true` beside the hidden strip
`SkRegion((0,2088,1080,2220))` (rounds 335 and 703). Both lagged regions came only with the window reading hidden, and
`panels` is not asked then. Had the second come with the band up, `panelsBeyond` would have refused it for
`no-band-rect`, and the cover would have been the band alone, not whole. That fails closed.

No code changed. Docked mode breaks no assumption of the A169 amendment.

## Amendment: the rounds' sampler is kept (2026-12-12, backlog A225)

The loops behind the A169 and A215 rounds were not kept. Their method is now `scripts/perf/keyboard-rounds.ts`: the
same three calls in the reading's order, through `execFile`, with the adapter's own commands and budgets imported
(`src/adapters/android-wm.ts#DISPLAYS_ARGV`, `#TOUCHABLE_COMMAND`, `#INPUT_SHOWN_COMMAND`). One leg per run (`idle`, or
`live` beside a live golden run), bounded by `--seconds` or `--rounds`, written into `--out` in the A215 fixture's
shape (A169's keeps its band as the string "x,y wxh", not `[x, y, width, height]`), and every adb call bound to
`--serial`. It prints the A215 table's rows for the leg it took. `tests/perf/keyboard-rounds.test.ts` computes the
A215 table back from its fixture, exactly, and samples a stretch of its rounds back through a replayed adb. A169's
printed table does not come back from its own fixture: `legTable` gives the band-up TOUCHABLE_COMMAND median as 24.6
(printed 24.5) and the live keyboard-down one as 26.7 / 34.1 (printed 26.5 / 34), off by 0.1–0.2 ms; its ad hoc loop's
arithmetic was not kept either. The two fixtures themselves are unchanged and remain the ad hoc loops' output.
