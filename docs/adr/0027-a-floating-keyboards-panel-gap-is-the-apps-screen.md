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
`tests/fixtures/touchable-witness-api33-a169.json`). A loop ran the reading's three calls in its order (state,
TOUCHABLE_COMMAND, INPUT_SHOWN_COMMAND), each one adb call through `execFile` as the adapter makes it. It ran 8 s on
the launcher with the keyboard down (133 rounds), then through a live golden run of k1, k4, k6, k7 and kf1–kf3 (7 ok,
1314 rounds), where the keyboard went up, floating, and down under the cases' own calls:

| | rounds | TOUCHABLE_COMMAND median / p90 | INPUT_SHOWN_COMMAND median / p90 |
|---|---|---|---|
| band up (state shown) | 1084 | 24.5 / 29.3 ms | 18.4 / 20.7 ms |
| keyboard down (live run) | 230 | 26.5 / 34 ms | 19.3 / 23.9 ms |
| keyboard down (idle) | 133 | 23.3 ms | 18.1 ms |

No call failed. The one command's `mInputShown` read `true` in every round the input method said shown and `false` in
every round it said hidden. The docked keyboard's read is the recorded capture
`tests/fixtures/truth/android-averi_lab-api33/form-keyboard.ime.json`, which this AVD's floated Gboard did not repeat.
The saving is one `INPUT_SHOWN_COMMAND`, about 18 ms, per covered `over` and per `scroll_until` round whose band asks
`corroborated`. A veto's re-check is 12 calls at worst, not 18.

**Where the two words disagreed**, 5 rounds in 1314, each at a transition:

- 3 rounds read the window state shown while the input method said hidden. That is the stale band the veto exists
  for. In all 3, the panels call's own word already said hidden, so the seeded reading vetoes as the separate call did.
  The input method leads the window state; by the time `state()` has read a stale band, the panels call one call
  later reads the input method's hidden.
- 2 rounds read the band shown and the panels call shown, then the separate call 20–30 ms later read hidden. The next
  round read hidden on all three: the keyboard was leaving. The run's own `back` presses may have done it, since the
  loop ran beside them. A seeded reading says covered (or corroborated) where the separate call would have said
  denied. That is the race `src/interact/keyboard-window.ts#AfterKeyboardDismissal` already names: between any reading
  and its `back`, a keyboard may go, and the race can only be reported. The separate call narrowed it by one call's
  length; it never closed it.
- 3 rounds read the window hidden while the input method was coming up. `panels` is not asked of a hidden reading, so
  nothing changes there (`unlocated` asks the separate call as before).

The replayed captures are unchanged: they serve both commands, and a reading that no longer asks the second one
replies the same.
