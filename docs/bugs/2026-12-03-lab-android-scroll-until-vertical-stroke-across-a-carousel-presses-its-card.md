# BUG: on Android, `scroll_until` down toward a card it has read strokes vertically inside the horizontal carousel that holds it — each stroke lifts off on the card and presses it

> **Status (2026-12-03): fixed** by commit 7609ef8b (ADR 0010's amendment "No stroke toward a read target over a
> scroll view told across it"): once a read has found the target, stroke-plan.ts#planStroke no longer takes, by its
> "any axis" fallback, a scroll view whose told axis is across the stroke; the plan carries the fact
> (then a field beside the stroke, since A155 its refusal: stroke-plan.ts#StrokeRefusal's `across`), and
> scroll-rounds.ts stops before any swipe with the reply scroll-text.ts#acrossStopText. Golden against f4ce88a1: one row
> changed, dialog-carousel-cut C `fully` (3 swipes, then "content exhausted", became 0 swipes and the across sentence).
> Live on the averi_lab AVD: docs/truth/live-records/android-dialog-edge-w9-4.json to -6, the app's log holding the
> judge's tap alone.

**Found 2026-12-03** by D37's lab cell dialog-carousel-cut (fixtures/apps/cells/presented.json,
Presented.kt#DialogCarousel) on the `averi_lab` AVD (Pixel 3a, API 33, gesture navigation), in the three live runs
docs/truth/live-records/android-dialog-edge-w9-1.json to -3.

## Observed (measured)

The cell: a Compose Dialog holds a carousel told horizontal (`android.widget.HorizontalScrollView`, clip
`[199,1059][881,1293]`) whose card C, a clickable, runs past the dialog's window. The truth harness asks
`scroll_until` C with `fully: true` and the default direction, down.

averi read C at once — in the viewport, CLIPPED at right — and, to reveal the rest, sent three vertical strokes inside
the only scroll view C lies in, the carousel: `input swipe 540 1246 540 1106 300` twice, then
`input swipe 540 1106 540 1176 300`. The app's event log (w9-1's `fully` case), each touch followed by C's tap:

```
touch 540,1246   tap C  +308 ms
touch 540,1246   tap C  +311 ms
touch 540,1106   tap C  +304 ms
touch 694,1176   tap C          ← the judge's own tap
```

The carousel's offset stayed 418 throughout: the strokes moved nothing. The reply: `failed after 3 swipes … the content
is exhausted: swiping down no longer moves it, nor does swiping up`. The same three presses in -2 and -3.

## Cause

A Compose clickable fires on lift-off when no scroll container consumed the drag. A vertical drag inside a
`horizontalScroll` is not consumed by it, so each stroke that starts and ends on the card is a tap. The plan reached
the carousel by stroke-plan.ts#strokeRoom's "any axis" fallback, which takes a scroll view told across the stroke when
none along it holds the target — right before the target is read (D59b: a stroke there may reveal it), wrong after:
the target is found, the stroke can move nothing it lies in, and it presses what it lands on.

## Why it matters

`scroll_until` is a read. Here it pressed the target three times a call — an action the agent never asked for, on a
card that may navigate, submit or toggle — and then said only that the content was exhausted.

## Fix

The rule narrows to the measured path: with the target read (stroke-plan.ts's Memory.target set), a candidate whose
told axis (uiautomator's, by src/adapters/android-tree-dialect.ts#AXIS_BY_CLASS; WDA's, a Table's or contentAxis) is
across the stroke is not taken; the plan returns the across view's rect
and axis instead of the gesture box, and the rounds stop before `send`, every round and for each direction tried, so
the `fully` turn is refused too. The reply names the scroll view and its axis, keeps the judged shortfall, and points
to `direction` left or right (or, where the tree shows a scroll view along the stroke, to a swipe inside that one).
An unknown axis is not across. On idb, whose tree tells no scroll view, the region the target's motion showed stands
for its scroll view with the axis it moved on; that view is marked untold (stroke-plan.ts#untoldView) and makes no
across fact, so idb strokes as before. The fallback before the target is read stays.

After the fix (w9-4 to -6), each `fully` case logs one touch, the judge's tap at 694,1176, and the reply
`stopped before any swipe — … — its scroll view 199,1059 682x234 scrolls horizontally and the tree shows none that
may scroll vertically, so a swipe down over it would move nothing but may press what it touches down on, and none
was sent — scroll_until with direction left or right`.

Not measured: the unread path whose every scroll view is across, and strokes over the screen box (backlog D89).
