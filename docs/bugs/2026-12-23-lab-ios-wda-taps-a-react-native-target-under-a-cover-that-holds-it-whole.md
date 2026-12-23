# BUG: under WebDriverAgent, a React Native target under a cover that holds it whole is `Tapped`, and a colour assert passes on the cover

> **Status (2026-12-23): fixed** (backlog A230's iOS half; ADR 0015's amendment "WebDriverAgent's run of React Native's
> siblings", ADR 0019's "a sibling frame's visibility and the target's").

**Found 2026-12-23** in the owner's measurement run (`npm run truth:measure:ios`, iOS 27.0, WebDriverAgent), on the lab's
rn-wrapper: docs/truth/live-records/ios-measure/a230/.

## Observed

K, V and I are headers under a later sibling that covers them: an opaque one, a white scrim, a white one with an icon. The
lab app reports that no touch reaches them. averi answered `Tapped` for all three, and their colour asserts passed on
the cover's colour (`#263238`, `#BFAEE0`, `#1F2933`). A false success, the unsafe direction.

## Cause

Two rules, each enough:

- The list's children had no `readingOrder` mark. WebDriverAgent lists `V.cover` (top 730) after B (top 736), which is in
  the same row and further left; the sort check took one higher top for "not sorted". Without the mark, a cover listed
  before its target is not asked about.
- With the mark, the cover still holds the target whole, which is also the shape of React Native's own wrapper, listed
  beside its content. The frames cannot tell the two apart. WebDriverAgent's visibility does: the cover 1, the target 0, and the target is an accessibility element, beside which React Native lists no content.

## Not covered

Under idb the same three rows stay wrong: it lists no bare View (ADR 0015, residual 4). Remedy: `treeSource: wda`.
