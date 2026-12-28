# BUG: on Android API 34 and up, every tap in a React Native development build is refused as under a presented screen, which is React Native's own transparent DebuggingOverlay

> **Status (2026-12-28): fixed** (backlog A274; ADR 0018's amendment "a layer of blank plain Views"). Checked live
> the same day on averi_lab37 (API 37) with a consumer's development build: taps, a modal opened and closed, a fill.
> 1.2.1 refused the same taps, 1.1.0 did not.

**Found 2026-12-28** on an API 37 emulator, in a consumer's React Native app, development build. A regression of 1.2.0
over 1.1.0, in 1.2.1 too. The dump is the consumer's and is not kept here.

## Observed

```
id:X is under other (0,0 1080x2220) … drawn over it; nothing of it shows — a screen is presented over it (a modal or a sheet) — close it first
```

for every `id:` target. The dump, every node `[0,0][1080,2220]`, enabled, not clickable, with no id, text or
description:

```
FrameLayout (React Native's root)          drawing-order 1
  index 0 ViewGroup                        drawing-order 2
    index 0 android.view.View, no child    drawing-order 1   <- DebuggingOverlay
  index 1 ViewGroup                        drawing-order 1
    … the whole app
```

## Cause

Since A244 (ADR 0015) the walk takes a run in the drawing order the dump names, so the overlay's ViewGroup comes after
the app. The shape rule of ADR 0018 reads a later layer of the screen's size with content as a presented screen, and the
overlay, a childless View, has the role `other`, which counts as content. With the `drawing-order` attributes removed, as
on API 33, nothing covers the app.

## Fix

A later layer that is blank throughout is no presented screen where the drawing order is told: every leaf of the exact
class `android.view.View`, and each leaf, wrapper and the layer itself unnamed, of a drawing order above 0, and by the
dump's own word taking no touch. Tests: tests/ui-tree/draw-order-dev-overlay.test.ts.

## Not covered

A blank plain View alone in its layer that takes touches through a listener, or that paints, a sheet's dim in a wrapper
of its own among them: ADR 0018, the amendment's residuals.
