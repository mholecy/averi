# 15. A reading-order break in idb's flat list ends what covers a content target

Status: accepted, 2026-10-09 (owner). Amended 2026-10-19 (owner, round 8, L4: the menu row's false refusal accepted as a residual): two
controls overlapping in a reading-order listing are covers of each other whose order is not told — see "Amendment:
covers listed before the target" below. The reading BREAK below still meets idb's flat list only; the amendment's rule
meets WDA's nested tree too (its residual "WDA's nested tree and Android's never meet this rule" holds for the break
alone). Amended again 2026-10-19 (round 9) by docs/adr/0024-the-eyes-tell-the-order-of-two-controls-listed-in-reading-order.md:
a screenshot tells the order the listing does not — the amendment's first residual closed, its second narrowed (below).
Amended 2026-10-20 (round 14, LE3): a heading listed before a target it overlaps is drawn over it — see "Amendment: a
heading listed before" below. Amended 2026-10-22 (round 16, LE2's rest): the break no longer excuses a control that overlaps the
target and holds its centre — see "Amendment: a control past the break that holds the centre" below. Amended 2026-11-09 (D75, lab note LR4):
uiautomator's runs of classic Android Views are marked too — see "Amendment: Android Views list children by location" below.
Amended 2026-11-11 (D87): a `covered` target whose cover's order is told, where neither lies in a scroll view, takes the
remedy `bothPinned` — see "Amendment: a cover where neither lies in a scroll view" below. Amended 2026-11-11 (D88): so
does a touch's cut by a node drawn after it — see "Amendment: a cut by a later node where neither lies in a scroll view"
below. Amended 2026-11-12 (backlog A42a): residual 5 narrowed — a plain View with a direct ViewGroup child hosts no node
provider; see "Amendment: a View with a ViewGroup child hosts no provider" below. Amended 2026-12-22 (backlog A230):
React Native lists a view's content beside it, and a screenshot is asked whether a wrapper or a link listed so is a
cover — see "Amendment: React Native lists a view's content beside it" below. Amended 2026-12-23 (backlog A231): a run
keeps its mark where an ancestor cuts it — see "Amendment: a cut edge decides nothing" below. Amended 2026-12-23 (backlog
A232): a run sorted right to left is marked too — see "Amendment: a run may be sorted right to left" below. Amended 2026-12-23 (backlog
A235): a moved tap keeps off a control in the target — see "Amendment: a moved tap keeps off a control in the target"
below. Amended 2026-12-23 (backlog A236): a tap names the control at the target's centre — see "Amendment: a tap names
the control at the target's centre" below. Amended 2026-12-23 (backlog A230's iOS half): WebDriverAgent's run
allows for a row's own nodes, and its visibility tells a wrapper from a cover — see "Amendment: WebDriverAgent's run of
React Native's siblings" below. Amended 2026-12-25 (backlog A241): on Android the control on top takes the tap, and the
reply says so — see "Amendment: the control on top takes the tap, on Android" below. Amended 2026-12-25 (backlog A244):
from API 34 on the dump names the drawing order — see "Amendment: a dump that names the drawing order" below. Amended 2026-12-25 (backlog A245): idb lists a control drawn
whole on another before it — see "Amendment: idb lists the control on top first" below.

## Context

idb lists in reading order WITHIN a container, not in draw order. On mp-native's Account Detail it lists the
payment-type chooser — a card drawn over the dimmed screen, with no node of its own for the card or the backdrop — in
the MIDDLE of the screen's content: after the action buttons come its rows `row_own 45,397 312x52` and
`row_swift 45,453 312x52`, then the transaction list it is drawn over (`filter_icon 348,358`, `date_header_0 0,399`,
…). Read as draw order, the list behind covered the chooser, and `tap` refused `row_swift`. It was a regression of the
chrome-before-content rule (ADR 0004), which only excuses content ending inside the top bar's band.

A top-at-or-below rule (a later node covers only when its top lies at or below the target's) is not enough:
`date_header_0`'s top 399 lies below `row_own`'s 397.

## Decision

In a flat list (`UiNode.flatList`), the first node listed after a CONTENT target whose top lies ABOVE the target's top
is where idb resumes listing another container (`readingBreak`). Nothing from there on covers the target, unless it is
the list's bottom chrome: pinned at its bottom, idb's keyboard, or a floating tab bar's item. Between the target and the
break nothing changes: the pinned CONTINUE, listed last, still covers `priority_select`. Nodes of no area never break.
The row is `ui-tree/draw-order.ts`'s `flatListReadingOrder`, and only the `target` question asks it.

## Residuals accepted

1. A menu, sheet or popover listed after the content that starts ABOVE a content target is no cover of it, nor is
   anything listed after it. The result is a false "clear": the tap may press the menu.
2. A floating label listed after its field and above it ends the field's covers; only a pinned bottom bar still counts
   after it.
3. A pinned bottom bar of the content behind a modal still covers the modal's rows where it reaches them. That is a
   false refusal, the safe direction.
4. **idb does not see React Native's covers** (round 9, accepted by the owner 2026-10-25, with the amendment's rules
   applying to every WDA run in reading order, SwiftUI's and UIKit's too; the amendment "React Native's covers listed before
   the target" below): idb lists no bare View, and reads a cover above its flat list's top-bar line as the bar — the lab's
   rn-banner under idb: every tap `Tapped`, every colour assert passing on the cover. Remedy: `treeSource: wda`.
   Nor does it list anything inside a View that is one accessibility element (`accessible`): the lab's rn-wrapper A is
   `not found` under idb, its labelled wrapper listed alone (2026-12-23).
5. **React Native's role-carrying container whose children all carry roles leaves LR4's lie on Android** (D75 round 1;
   numbered 2026-11-11, D85; the amendment "Android Views list children by location" below, its React Native role
   residual; NARROWED 2026-11-12 by A42a, the amendment "A View with a ViewGroup child hosts no provider" below): a View
   whose accessibility role React Native dumps as `android.view.View` (`toolbar`, `alert`, `header`, `tablist`, …)
   reads as a node provider's host (android-tree-dialect.ts#providesNodes) only when none of its direct children dumps
   as `android.view.ViewGroup` — when every child carries a class of its own: a role (`button` → `android.widget.Button`,
   another such role → `android.view.View`), a Text (`android.widget.TextView`), an Image, a TextInput. Then the
   uiautomator parser marks nothing under it, and a target with its later-drawn cover inside it keeps the location
   order as draw order: a tap `Tapped` at the centre, on the cover, a colour assert passing on the cover. A false
   `Tapped`, the unsafe direction; no remedy. A role container holding a plain React Native View (a ViewGroup) is
   marked since A42a — the lab's rn-banner-role (D77, captured live 2026-11-11 with every tap `Tapped` on the cover):
   every tap refused, every colour assert failing closed. No lab cell has the residual's shape.
6. **A React Native wrapper that starts inside its content reads as drawn over it** (2026-12-22, A230; the lab's
   rn-wrapper O, on Android; under WDA its visibility tells it): it lies whole in the target, as a badge or a banner would, so no question is asked and the refusal
   stands, saying it may be the element's own wrapper. See the A230 amendment.

## Amendment: covers listed before the target (2026-10-19, round 8)

### Context

The premise "later in the list = drawn later" is false where iOS lists siblings in READING order: the lab's
`presented/blur-menu` lists its six buttons `A 110, B 290, K 380, W 448, C 470, D 650` — flat under idb and as the
siblings of one `Other` under WDA — while the menu row W is drawn over C by `zIndex`. No reading break follows C (D
starts below it), so W, listed before, was no cover of C: C's centre (201,502), on W, read clear, `tap` answered
`Tapped` and the tap fired W (the unsafe direction); the colour assert passed on W's colour. And C, listed after W,
still covers W as draw order — W is refused (a false refusal). WDA's tree meets this rule's shape after all: SwiftUI's
container lists flat there too.

### Decision

- A listing is taken as in reading order where the parsers mark it (`UiNode.readingOrder`): idb on its flat list's
  root (`ios-tree-source.ts#markIdbDialect` — idb lists in reading order, this ADR); WDA on every node whose two or
  more children's tops never decrease in the order listed (`wda-source.ts#markWdaDialect`; a row's own nodes allowed
  for since 2026-12-23, the amendment "WebDriverAgent's run of React Native's siblings" below). On WDA that is a SORT
  CHECK, not a fact WDA states: most top-to-bottom layouts pass it, UIKit's (which lists in draw order) among them; a
  run listed out of top order is surely no reading order and keeps its order as draw order (Contacts' new-contact
  form, whose run lists an image at y 62 after a button at y 319). Android's trees are not marked.
- In such a run, the interactive siblings of a control target that overlap it past the slack — neither holding the
  other whole nor of its frame — in idb's flat list from its content on (ADR 0004's top bar stays chrome) and none of
  its bottom chrome (a tab bar's items are covers by their own rule), on a nested tree none pinned at the screen's
  bottom (`bottomPinned`'s shape), are its covers whose ORDER is not told (`reading-order.ts#readingOrderOf`):
  - those listed BEFORE it are covers of it when one of them holds its centre (the draw order alone gives them not):
    C, under W. Only then: siblings that only overlap the target's edges by a few points (a card's shadow, an avatar
    stack, a badge) would else fail its colour assert and every `fully` stop on a cover that may lie beneath it;
  - those listed AFTER it are covers by the draw order already, and are named so too where they hold its centre: W,
    under C. One that only pokes over its edge (a floating button in idb's flat list, not pinned by shape) keeps the
    draw order's remedy, a scroll;
  - and a tap moved off a covered centre is never aimed at one listed before it, cover or not (`Exposure.tapAt`,
    `largest`): W `51,690 300x40` listed before C `51,700 300x120` under a pinned Continue had C's tap moved to
    (201,720), on W — now refused, only a 300x10 part of C clear of both.
- Never for a target PINNED at the screen's bottom (`bottomPinned`'s shape, on either listing): a pinned bar is drawn
  over what scrolls under it, listed before it or not — the pinned-bar cell's Continue (idb and WDA), the text-under-bar
  cell and the SWIFT form's CONTINUE keep their covers as before.
- Such a cover is named `unordered` (`Exposure.unordered`), and where it is the one a verb names, the remedy is no
  scroll (`standing.ts#Remedy`'s `unordered`, second in the precedence, after a presented screen): the verbs say
  "overlapped by …, the two listed in reading order: which is drawn on top is not told" and "no scroll tells which is
  on top: see a screenshot — if the other is drawn over it (a menu, a popover), close it first; if it is the one on
  top, tap it by coordinates" (the pixel assert: "… assert something in it that lies clear of the other"), and
  `scroll_until` stops before any swipe (or without swiping further). A stroke beside an in-screen menu lands on its
  backdrop; a wrong remedy wastes the agent's swipes.

Measured: golden over the truth corpus, 15 replies change against `fix/round-8` (`e0c2587e`): C's tap, colour and
`scroll_until` on blur-menu.idb, blur-menu.wda and blur-menu-grouped.idb (Tapped / PASS / fully visible → refused /
FAIL / stopped before any swipe), and W's tap, colour and `scroll_until` on blur-menu.idb and blur-menu.wda (refused,
now worded as overlapped, the order not told; `scroll_until` stopped before any swipe, where it swiped three times);
0 new mismatch. Over every tree of `tests/fixtures`, the one other target that gains such a cover is mp-native's
`Loan repayment` row in this ADR's own capture (`idb-modal-listed-before-content.json`, the chooser), now under
`To my account` and `SWIFT payment` listed before it — which it lies under (correct). Live: C's tap refused under idb
and WDA, nothing fired (docs/truth/live-ios-2026-10-18-visibility.md, round 8's L4 section).
docs/bugs/2026-10-16-lab-ios-swiftui-menu-row-listed-in-reading-order-reads-covered-by-the-row-beneath.md

### Residuals of the amendment

- ~~The menu row listed BEFORE the row it is drawn over is still covered by that row, listed after it: W is refused
  under C (a false refusal, the safe direction), its reply saying the order is not told and to look at a screenshot;
  W's live tap stays LOUD (`tap:blur-menu.W`, live-known.ts).~~ Closed by ADR 0024 (round 9, `1ef11b9c`): the eyes see W
  drawn over C on one screenshot — W is tapped, C refused as under W, seen so; live ok under idb and WDA.
- Two overlapping controls of a reading-order run that are really drawn in list order (a later card over an earlier
  one) both refuse a tap at the overlap where it holds the centre: a false refusal — since ADR 0024 only where a
  screenshot cannot tell them apart (they look alike, a side shows the screen's own colour, a frame mid-animation, rows
  as wide as the screen); where it can, the one on top is tapped and the other refused naming it. Since the WDA mark is a sort
  check, this reaches UIKit screens too — a row's accessory or a badge poking out of its control with its centre on
  that control reads as covered (a refusal, a failed colour assert, no `fully` stop), never as a wrong tap.
- A row under an in-screen menu whose centre lies clear of the menu's rows is still `Tapped` at its centre, on the
  backdrop that has no node (ADR 0018 residual 9): the amendment closes C's direction only where a menu row holds the
  centre. Nor is a sibling listed before a target and overlapping only its edge a cover of it: a colour assert there
  may sample it.
- Same-top siblings (2026-10-22, round 16): in a reading-order run WDA lists siblings of the same top in draw order
  (measured on four SwiftUI probes, ADR 0018's "Amendment: an in-window backdrop"). Only WDA's backdrop rule
  (adapters/wda-source.ts#inWindowBackdrops) reads that tie as draw order; the cover rule here keeps it untold, the
  safe direction (a refusal, never a wrong tap).

## Amendment: a heading listed before (2026-10-20, round 14, LE3)

### Context

SwiftUI lists a section's header FIRST and pins it (`LazyVStack(pinnedViews: [.sectionHeaders])`) over the rows
scrolled under it, drawn on top. The lab's `scroll-sticky` (`tests/fixtures/truth/ios-iphone17-ios27/scroll-sticky.*`):
the header `0,110 402x56` is listed before the row R `51,142 300x64`, scrolled 24 pt under it — 62.5 % of R drawn, its
centre `(201,174)` clear. Read as draw order the header was beneath R, and neither rule above gave it as a cover: it is
no control, it does not hold R's centre, and on idb it lies before the content (ADR 0004's bar). So the colour assert
passed on a sample a third of which is the header's grey, and `fully: true` called R "fully visible" where it is — on
idb and WDA alike. Both sources mark the header with the Header trait (idb `traits` `["StaticText", "Header",
"Scrollable"]`, type `Heading`; WDA `traits` `"Header, StaticText"`); SwiftUI gives it to a `Section`'s header itself.

### Decision

- The parsers keep the trait as `UiNode.heading` (`ios-tree-source.ts#idbTree`, `wda-source.ts#toUiNode`). The TRAIT,
  not idb's type `Heading`: the trimmed mp-native fixtures (`idb-modal-listed-before-content.json`,
  `idb-swift-form-*.json`) give that type to nodes whose traits were not recorded, and reading it would make covers of
  their date headers and value-date picker.
- In a listing given in reading order (`UiNode.readingOrder`), a sibling that is a heading, listed BEFORE a target and
  overlapping it past the slack — neither holding the other whole nor of its frame — is drawn over it: a cover whose
  order is TOLD (`drawn`; `reading-order.ts#headingsOver`, joined to `before` by `readingOrderOf`). A row is never drawn
  over its section's header, so nothing is left untold and no screenshot is asked; the remedy is the draw order's,
  a scroll (`scroll_until … fully: true`) — on idb's flat list, which lists no scroll view, with its added clause for a
  cover no scroll moves the target out from under.
- No gate on where it overlaps (not only over the centre: a pinned header hides a row's top, what the colour assert
  samples and `fully` claims), on the target's kind (any target, not only a control), nor on ADR 0004's bar (on idb the
  header at the list's top reads as bar chrome). A target pinned at the screen's bottom keeps its place on top, as for
  the controls above. A heading listed AFTER the target is a cover by the draw order already. A heading listed before
  is judged by this rule, not as a control peer, even when interactive.
- `ui_snapshot` prints the mark: an iOS node carrying the trait carries `"heading": true` (an added key; its tool
  description names it).
- `reading-order.ts` is the one owner of "listed before, but drawn over" in a reading-order listing (moved out of
  `draw-order.ts`, 003edf31); `exposure` asks it once per target.

Measured: golden over the truth corpus against `a922fec4`, 6 checks change, all scroll-sticky's R: colour and `fully`
green on idb and WDA (`FAIL … "Sticky header" (0,110 402x56) is drawn over the element`; `fully: true` refused under the
header, 63 % of it shows, the replay's three strokes then the exhausted reply), and the plain `scroll_until` still ok,
now worded "visible after 0 swipes — PARTLY UNDER … 63% of it shows, its centre clear"; R's tap unchanged (`Tapped`
at its clear centre); 0 new mismatch. Over every iOS tree of `tests/fixtures`, R is the one target that gains a cover
(`tests/ui-tree/heading-listed-before.test.ts`); the 64 native iOS trees of the truth corpus
(`tests/fixtures/truth/ios-iphone17-ios27`, idb and WDA) hold 20 headings, and only scroll-sticky's overlaps a sibling
listed after it. The golden's replay of `fully: true` on R ends in the exhausted reply ("… at the end of the content — a
layout defect"): the replay is one static tree, which no stroke moves; on the lab simulator R scrolls out from under the
header (live 6 of 6 ok). The rejected alternatives: every overlapping earlier node a cover (golden turned two green rows red —
form-keyboard's submit tap on idb, and a `scroll_until` read under the phone field), a header pinned at its scroll view's top by
geometry (idb lists no scroll view), and the eyes per tap (a capture each; a header as wide as the screen leaves no
side to compare).
docs/bugs/2026-10-16-lab-ios-pinned-section-header-is-no-cover-of-the-row-beneath.md

### Residuals of the amendment

- An overlay pinned over rows listed after it that carries no Header trait (a custom sticky bar, a banner) is still
  beneath them by the listing: a false "clear".
- UIKit's floating section headers are not measured. They do carry the trait (Contacts' collection view, in
  `tests/fixtures/wda-capture-contacts-*.json`: section header cells "a", "b", "h", … traited `Header`), but WDA's sort
  check marks such a run as reading order only when its tops never decrease, and those runs fail it (their order is
  kept as draw order), so a UIKit header floating over a row listed after it is judged by no capture.
- idb names the header `other "Sticky header"` (its `Heading` type maps to no role), WDA `text "Sticky header"`: the
  cover clause words the same node two ways per source. Cosmetic; accepted, not changed (mapping the type would change
  snapshot replies).
- A target held whole by a heading listed before it (a row shorter than the pinned header, scrolled wholly under it)
  gains no cover: the rule keeps the own-content exclusion (a heading holding the target whole may be its section
  title band around its own button), so such a row reads clear where it is hidden — a false "clear", unmeasured (R,
  64 pt, is taller than the 56 pt header).
- A menu, toast or popover listed after a heading it lies over is now still covered by the heading where they overlap
  apart: a false refusal, the safe direction.

## Amendment: a control past the break that holds the centre (2026-10-22, round 16, LE2's rest)

### Context

The break's last residual ("a menu, sheet or popover listed after the content that starts ABOVE a content target is no
cover of it … a false clear: the tap may press the menu") had a harmful shape under idb, which lists no scroll view
(docs/bugs/2026-10-16-lab-ios-idb-lists-no-scroll-view-rows-past-its-clip-read-as-drawn.md, ADR 0010's residual 5):
the lab's `scroll-bounded-footer` O `51,620 300x64`, a row past its scroll view's clip, is listed BEFORE a `Continue
16,600 370x56` under the clip whose top (600) lies above the row's (620) and which holds its centre (201,652). The
break excused Continue — and everything after it — as a cover, so `tap O` was `reachable` at (201,652), on Continue,
and `Tapped O` FIRED Continue (the lab probe: `button footer.continue`); the colour assert passed on Continue's colour;
the plain stop said visible. The listing cannot tell this shape from a modal's row listed before the list row it is drawn
over: mp-native's chooser `row_swift`, whose centre the transaction row `row_0` (listed after, drawn UNDER the chooser)
holds, is the same pair of facts.

### Decision

A reading-order break excuses the later nodes as covers EXCEPT a control that overlaps the target and holds its centre
(reading-order.ts#ReadingOrder's `coversAfter`: `peersOf`'s `unordered` or `seenOver` listed after the target, read by
the break's own row, draw-order.ts#NOT_DRAWN's `flatListReadingOrder` — every other row's excuse stands): such a
control is a cover whose order is not told (cover.ts#CoverOrder's `untold`), as an overlapping control listed before it
already was. A target that is itself a flat list's bottom chrome (a floating tab bar's item) has no reading-order peers at all
(`peersOf` answers none — before, after or to keep a moved tap clear of): the bar is drawn over the rows (tabbar-dense's items, `Row 8` listed after them over their centres). Whether it is drawn over the target (a menu) or the target is cut by a clip beneath it (a row past its
scroll view) is the order question ADR 0024's eyes answer — that question is reused as is; there is no new interface.
The cost lies on that shape only — one screenshot per plain stop where a control listed after the target holds its
centre, and per tap only where no tappable piece is left clear of it (O's tap moves clear to (201,670) and asks
nothing; W's and `row_swift`'s ask); the colour assert asks on the frame it measures, none added. This amendment owns
that measurement (ADR 0010's residual 5 and ADR 0024's third trigger cite it): over every iOS tree of the committed
fixtures (111 trees, 5581 nodes, each judged as a target — since the merge with round 16's in-window backdrop, whose
probes added eight; 103 and 5498 on bugs/r16-le2 alone; pinned in tests/ui-tree/draw-order-reading-order.test.ts,
"the untold covers listed after their target") the untold covers listed after a target are eight pairs, six of them
the rule's — the new cell's O; the lab's in-screen menu W in `blur-menu-grouped` and in that round's two probes of it,
`blur-menu-stacked` and `blur-menu-unhidden`, under idb (the L4 shape, ADR 0024's own: its screenshot sees W over C —
tap and plain stop unchanged, one screenshot each where they took none); mp-native's
chooser `row_swift`; and S of `chooser-over-list`, the chooser rebuilt in the lab (refused: the eyes cannot tell it,
below) — and blur-menu's W under C (idb and WDA), untold before the rule.

Measured (golden against `4ee14f1c`, 1425 checks): 0 checks changed on the existing corpus; the new cell's colour row
fails closed, its plain stop refuses before any swipe, its tap moves clear of Continue to (201,670), nothing fires
(live, idb: `ios-vis-r16-le2-1.json`). Six existing tests move with mp-native's `row_swift` (untold under `row_0`;
reachable at (201,479) when the screenshot sees `row_0` under).

### Residuals of the amendment

- ~~A control listed after the target and above it, holding its centre, is excused as a cover (the break's residual).~~
  Closed for controls over the centre. A control over the target's edge only (not its centre), a non-control (text), and a
  menu or sheet that lies clear of the centre stay excused, as before.
- The tap still says `Tapped` for a row past a clip with nothing listed beneath it, and for this one moved clear of
  Continue — on the background (ADR 0010's residual 5, narrowed).
- **A false refusal, accepted** (2026-10-22, round 16's orchestrator for the owner; docs/truth/open-bugs.md,
  Priority 3): under idb a modal or sheet row listed before the content drawn under it, where a content control holds
  its centre — mp-native's chooser `row_swift` under `row_0`, the pattern this ADR was written for — is an untold pair:
  it costs one screenshot per tap and plain stop, and where the eyes cannot tell it is refused (tap, plain stop and
  colour assert: "which is drawn on top is not told"; nothing tapped, no swipe). `row_swift` was `Tapped` at its
  centre before (correctly: this ADR's founding capture). MEASURED on real pixels (round 16's code review), on the
  lab's rebuild of the chooser at its geometry — `presented/chooser-over-list`: a white card `24,381 354x140` of white
  option rows O `45,397 312x52` and S `45,453 312x52` over a list dimmed 40 %, its date headers `0,y 402x29` and white
  rows `24,y 354x52`, R (`row_0`) `24,435` holding S's centre; idb lists the card's rows first, exactly as the founding
  capture (tests/fixtures/truth/ios-iphone17-ios27/chooser-over-list.*): the eyes CANNOT tell. S's band below the
  overlap (487–505), the overlap, and R's bands — above it (435–453, on O and the card between) and beside it (24–45,
  357–378, on the card's padding) — all read the card's white: "it shows the colour around it #FFFFFF beside the
  overlap: it may draw nothing there" (tests/verify/eyes-order.test.ts). Live under idb, `tap S` refused and nothing
  fired, in two runs of two (docs/truth/live-records/ios-vis-r16-le2-2.json, -3.json; the live golden's LOUD, a target a
  tap reaches refused); O `Tapped`; R refused. Under WDA the card is listed over the list: S `Tapped`. Why accepted: the
  refusal is the safe direction against a measured tap that fired the wrong control (scroll-bounded-footer's
  Continue), and no tree-level rule separates the two (the review tried two: a break more than the target's height
  above it refuses the chooser's `row_own` and the picker's `Value date`; "the break node itself holds the centre"
  lets a footer label listed before Continue bring the harm back). Remedy: `treeSource: wda`. Not measured: a card no
  wider than its rows (45–357), whose row's side strips would show the dimmed list — the eyes may tell it there. The
  way out not taken: teach ADR 0024's question to read a peer's bands that show something else — a design change.

## Amendment: React Native's covers listed before the target (2026-10-25, round 9, LR3)

Lab note LR3 (docs/bugs/2026-10-19-lab-ios-wda-lists-react-native-views-by-their-frames-top-not-in-draw-order.md):
WDA lists React Native's views by their tops, in one run it marks `readingOrder`, so a LATER JSX sibling drawn over the
target — a toast, a banner — whose top lies above the target's is listed BEFORE it. Measured on the lab's rn-banner
(the react-native family, `declared: covered`): T.cover "Saved" `31,100 340x52` before T `51,110 300x64`, U.cover (a bare
View, its testID only) `31,280` before U; C.cover `31,480` after C `51,470`. Every tap was `Tapped` and every colour
assert passed on the cover (`#263238`): the reading-order peers were controls only (T is a Pressable, WDA's `Other`),
and a childless NAMED leaf was excused as structural (C.cover, U.cover).

Decided (owner, 2026-10-25, round 9):

1. **Under WDA** (a nested run in reading order, reading-order.ts#listsNestedReadingOrder — not idb's flat list), a
   sibling listed BEFORE the target that draws there by the draw order's `target` column is a peer of any target,
   control or not: a cover whose order is not told, which the eyes tell (ADR 0024) — reading-order.ts#peersOf,
   `ReadingOrderAbout.drawn`. Judged by every row but the own-content one (`onTarget`: a peer listed before overlaps the
   target apart, so it is none of its content — a toast narrower than the row it lies over stays a cover, the review's
   shapes), and the field's OWN floating label excused by ADR 0014's relation seen from the field (draw-order.ts
   #ownLabelOf: a text spanning the height of the text input the target is — rn-field's M label `69,491 175x23` before
   its field's wrapper `69,492 264x20`).
2. **Under WDA, a childless node the app named (an identifier) is drawn** — no structural excuse (placed.ts
   `FRAME_EXCUSES.structural`, which asks `listsNestedReadingOrder` and `flattenedWrapper`) — unless it holds a
   sibling of its own whole: WDA's flattening of an RN View lists its content as its siblings (myport's
   `login_username_field 36,339 330x80` and the field row it wraps).

Golden: rn-banner's six WDA rows green (T and U refused "drawn over it as a screenshot shows", C refused "drawn over
it"); nothing else changed over the corpus; calibrate: LR3 CALIBRATED. Live on the lab simulator, twice: under WDA T, U
and C refused, nothing fired; under idb each `Tapped`, nothing fired (residual 4); rn-field's visibility (6 of 6) and
the RN forms group (12 of 12) unchanged (docs/truth/live-records/ios-rn-*-lr3*.json).

### Residuals accepted

- **idb** (residual 4 above; rn-banner's six idb rows, KNOWN): idb lists no bare View (U.cover, C.cover are not in its list), and T's
  toast, ending at 152 above the flat list's top-bar line, is read as its top bar (ADR 0004). Neither rule above applies
  to idb's flat list: there a modal is listed before the screen beneath it, its frame over form rows measured clear
  (mp-native's value date picker, tests/verify/assert.test.ts), and a transparent field is a named leaf listed after the
  label it lies over (rn-field's M). Remedy: `treeSource: wda`.
- A wrapper WDA flattens that holds no sibling whole (its content laid partly outside it) reads as drawn — a false
  refusal, the safe direction. A cover that holds a small sibling whole (a badge under a banner) reads as a wrapper —
  a false "clear", as before this amendment.
- Every WDA run in reading order is affected, SwiftUI's and UIKit's too, not React Native's alone: a sibling listed
  before a target and drawn there but drawn UNDER it (an earlier sibling wider than the target — RN's earlier JSX
  sibling, a SwiftUI background) is now an untold cover: one screenshot per tap and colour assert, and a refusal when
  the eyes cannot tell. Measured over the repo's 62 WDA trees (the round-9 review's sweep): besides rn-banner, only the
  SwiftUI forms' "Vertical scroll bar, 1 page" indicator as a target of its content container, form-shared-id's field
  titles now kept clear of a moved tap (`aimedClearOf`), rn-banner's C.cover as a target (C, listed before it and drawn
  under it, now an untold cover of it) and the Contacts new-contact sheet's grabber kept clear of a moved tap on the
  sheet's container; no golden row changed.
- A toast held whole by a row wider than it and listed AFTER the row (its top below the row's) is still excused as the
  row's own content (draw-order.ts#NOT_DRAWN `onTarget`) — a `Tapped` on the toast, as before this amendment; outside
  LR3 (the listing tells the order there), a later cell's to measure.
- A named childless host listed AFTER a sibling whose top lies above it (a badge on a pressable host) now covers that
  sibling — a false refusal of the badge, the safe direction; no fixture has the shape.

## Amendment: Android Views list children by location (2026-11-09, D75, LR4)

### Context

Lab note LR4 (docs/bugs/2026-11-09-lab-android-uiautomator-lists-a-react-native-cover-before-its-target-so-it-is-tapped-and-measured.md),
LR3's Android twin: T6's capture of rn-banner on the averi_lab AVD (API 33) lists every cover BEFORE the target it is
drawn over — `T.cover [73,276][1008,419]` before `T [128,303][953,479]`, and `C.cover [73,1321][1008,1464]` before
`C [128,1293][953,1469]` though it starts lower. Read as draw order, each target was drawn over its cover: `tap` T, U
and C `Tapped` at the centre (on the cover; the probe fired nothing), the colour assert passing on the cover
`#263238`. Golden red on all six uiautomator rows.

The cause is AOSP's, not React Native's. A classic ViewGroup hands its children to accessibility SORTED BY LOCATION
(android-36 sources, `ViewGroup.java`): `addChildrenForAccessibility` and `onInitializeAccessibilityNodeInfoInternal`
take `ChildListForAccessibility.obtain(this, true)`, whose `init` sorts the children with `ViewLocationHolder`'s
stripe comparator (`compareBoundsOfTree`, COMPARISON_STRATEGY_STRIPE): a child wholly above another first; in one
STRIPE (their vertical extents overlap) the left edge first (under a right-to-left layout direction the larger right
edge), then the higher top, the taller, the wider, then the children's bounds and the accessibility id. In rn-banner
every cover's left is 73 and every target's 128, so each cover is listed first whatever the JSX draws last. The API 33
dump carries no `drawing-order` attribute; nothing else in it tells the Z order. `addChildrenForAccessibility` returns
early for a view with an `AccessibilityNodeProvider`: Compose's `AndroidComposeView` lists its semantics children in its
own (composition) order, unsorted — scroll-sticky's R `[128,391][953,567]` listed before the header `[0,303][1080,457]`
drawn over it.

### Decision

- The uiautomator parser marks a node `readingOrder` (`UiNode.readingOrder`, as WDA's run) when its two or more
  children are listed in that location order: every consecutive pair compares at or before (≤ 0) under the stripe
  comparator, read off the dumped bounds (adapters/android-accessibility-order.ts#compareByLocation,
  #markLocationSorted, called by android-tree-dialect.ts#parseUiautomatorXml before the widening). A SORT CHECK, as
  WDA's: a run of classic Views passes it; a run listed so by chance passes it too.
- LEFT-TO-RIGHT was assumed, the dump naming no layout direction, so a right-to-left run (sorted by right edges) was not
  marked. Since A232 a run sorted either way is: "Amendment: a run may be sorted right to left" below.
- NOT a node a node provider lists: a node of the class `android.view.View` with no direct `android.view.ViewGroup`
  child hosts virtual nodes (a plain View holds no child views, so any children it lists are virtual) — Compose's
  AndroidComposeView, under a `ComposeView` on a screen and under a bare ViewGroup in a Compose dialog's window — and
  nothing under it is marked (android-tree-dialect.ts#providesNodes). One with a direct ViewGroup child is a renamed
  ViewGroup, no provider's host (since A42a: "Amendment: a View with a ViewGroup child hosts no provider" below).
  Compose's order is composition order: form-shared-id lists each outlined field (left 55) before its label drawn over
  its outline (left 77) — location order by chance; marked, the five labels would gain their fields as untold covers.
- From there LR3's rules apply unchanged, through `listsNestedReadingOrder` (any nested run marked so):
  reading-order.ts#peersOf (a sibling listed before the target that draws there is a peer whose order the eyes tell,
  ADR 0024), placed.ts#FRAME_EXCUSES's `structural` (a childless leaf the app named is drawn unless it wraps a sibling),
  and the eyes. Nothing in ui-tree knows Android.
- `ui_snapshot` prints the mark on Android too ("readingOrder": true — its children are listed by location, not in
  draw order).

Measured: golden over the truth corpus against `7eb998dd` (1667 checks): exactly rn-banner's six uiautomator rows
change, MISMATCH → ok (T and U refused "drawn over it as a screenshot shows", C too; the colour asserts fail closed
naming the cover), struck from react-native.known.ts; calibrate `--note LR4`: CALIBRATED. Over the 66 Android trees
of tests/fixtures (1087 nodes, each judged as a target, marked against unmarked): 36 nodes marked; 13 nodes' exposure
changes, in two trees — rn-banner's seven (T, U and C, their three covers, and the toast's text `Saved`) and
bands-three-button's six (its five screen-sized containers — the window, its wrappers and `android:id/content` — now
partly under the navigation bar's background, and N `[127,2088][952,2220]`); of those only T, U, C and N are lab targets. N is now under the decor's `navigationBarBackground` `[0,2088][1080,2220]` — a childless leaf with an id, listed after the
content, so drawn (the named-leaf rule, below); the truth agrees (N not reached, 0 % drawn) and its golden rows did not
change. The chooser (ResolverActivity, classic Views) gains seven marks and no changed target. Live on the averi_lab AVD
(docs/truth/live-records/d75-reading-order/, base `7eb998dd` and the fix under one harness): the React Native forms and
visibility groups, 24 cases a src — base `Tapped` on rn-banner's T, U and C with nothing fired, the fix refusing all
three, nothing else changed; native visibility on the three cells whose trees the mark changes, 31 cases a src, every
reply identical. The eyes cost one screenshot per tap on those three targets only; the RN arm took 242 s against 251 s (the fix arm rerun at `03d15b19` on a clean tree: 240 s, the same verdicts).

**The named-leaf change.** LR3's rule that a childless node the app named is drawn (`structural`'s exception) now
reaches marked uiautomator runs: a bare View with only a resource id — rn-banner's U.cover and C.cover, the decor's
`navigationBarBackground`, a synthetic classic overlay (tests/adapters/android.test.ts) — counts as drawn where before
it was excused as structural. That change alone runs in the safe direction: a cover where there was none (a refusal
or a widened row). An unnamed bare View stays excused. The mark as a whole is NOT monotone-cautious: a control listed
AFTER the target that the draw order made a cover becomes a peer the eyes may lift (the residual below).

Rejected: a helper APK reading the real drawing order (far too costly to ship and keep); hedging every overlap with no
eyes (falsely refuses a form's label or error text over its field); a React-Native-only rule (the wrong scope: the sort
is AOSP's, every classic ViewGroup's).

### Residuals of the amendment

- **Compose, and anything not location-sorted, stay on draw order.** A Compose sibling drawn over an earlier one with
  `zIndex` (or listed by a provider in another order) is read by its listing, as before. AndroidView interop — classic
  Views hosted inside Compose — sits under the provider's host, so it is never marked either, though AOSP sorts its own
  ViewGroups; from API 34 on the dump tells its order (the A244 amendment).
- A provider other than Compose (an `ExploreByTouchHelper` on a custom View) is caught by the same shape (any node of the
  class `android.view.View`); a WebView (`android.webkit.WebView`) is not, and its virtual DOM nodes are marked where they happen to
  be in location order: their overlaps then ask the eyes — a screenshot per tap, a refusal when the eyes cannot tell.
  Unmeasured.
- The dump's bounds are CUT (to a scroll view, to the screen) where AOSP sorted the whole drawing rect: a classic run
  with a child cut so could fail the check and keep its order as draw order, a later-drawn cover listed first read
  beneath the target. Closed by A231 (right-to-left runs: A232), but for a child missing from the dump: "Amendment: a cut
  edge decides nothing" below.
- ViewLocationHolder sorts LAYOUT positions (`getDrawingRect` offset by `offsetDescendantRectToMyCoords`, which
  applies no translation or scale), while the dump's bounds are on-screen, transforms included: a run whose child is
  translated or scaled (an animation, a `translationX` offset) can fail the check and keep its order as draw order.
- AOSP falls back to COMPARISON_STRATEGY_LOCATION (no stripes: top, then left …) when TimSort finds the stripe
  comparator intransitive (`ChildListForAccessibility.sort`, the IllegalArgumentException): such a run fails the
  stripe check and keeps its order as draw order.
- A right-to-left classic run was not marked (above): closed by A232, not yet proven live.
- **A later-listed control over the target's centre, refused as drawn before D75, is now lifted when the eyes see the
  target on top** — ADR 0024's judgement on Android frames, unmeasured live in that direction. In a marked run such a
  control (B listed after A, holding A's centre) is an untold peer, no longer the draw order's `drawn` cover: with no
  screenshot it still covers (refused, as before), but a screenshot that sees A over B lifts it and A is `Tapped`
  (tests/ui-tree/draw-order-android-reading-order.test.ts, the review's repro). Where AOSP's listing is location order
  that is right (the listing says nothing of Z); where the eyes misjudge, it is a false `Tapped` that was a refusal.
  Backlog D77 asks for a classic cell whose target is truly drawn over a later-listed control.
- **React Native's roles that dump as `android.view.View`: residual 5 above.** The roles (verified in the lab app's
  react-native 0.88.0, ReactAndroid/…/uimanager/ReactAccessibilityDelegate.kt, `AccessibilityRole.getValue`, set by
  `setRole` only when a role is given): `none` (given explicitly), `link`, `summary`, `header`, `alert`, `combobox`,
  `menu`, `menubar`, `menuitem`, `progressbar`, `radiogroup`, `scrollbar`, `tab`, `tabbar`, `tablist`, `timer`,
  `toolbar`. A view with such a role as a CHILD (a toast with `role="alert"`) does not unmark its parent's run.
- Every marked run pays what WDA's does (this ADR's second residual and the LR3 amendment's third): two overlapping
  siblings that are really drawn in list order — a badge over an avatar, a label laid over its field — ask the eyes,
  and are refused where a screenshot cannot tell them apart. The lab's classic-Views twin of rn-banner is not built
  (backlog D77): the generality of the mark rests on AOSP's source and rn-banner, not on a native capture.

## Amendment: the lab's native twin, built (2026-11-10, D77)

This supersedes the last residual of the amendment "Android Views list children by location": "The lab's classic-Views
twin of rn-banner is not built (backlog D77)". The Android lab app builds the classic-Views cells of the `views` family
(fixtures/apps/cells/views.json, Views.kt) — `views-banner`, rn-banner's twin (T, U and C, each with a later-child cover
20 dp to its left, C's starting below its top), and `views-drawn-over` (A drawn over B by child order, A2 over B2 by
translationZ, each A listed first and each pair holding the other's centre: the direction the mark opened) — and the
React Native lab app `rn-banner-role` (rn-banner with each target and its cover in a slot View of role `toolbar`, which
dumps as `android.view.View`; the slot encloses the cover, so no dumped bound is clipped to it and the role alone keeps
the run unmarked). The views cells are hosted by the activity's setContentView, OUTSIDE Compose: an AndroidView sits
under the provider's host and is never marked (that amendment's first residual), so hosted there they would measure that
residual, not the mark. Their predictions are pinned against synthetic dumps at the cells' geometry
(tests/ui-tree/draw-order-android-views-twin.test.ts); A's side of views-drawn-over — B an untold peer the eyes lift —
only at a generic geometry (draw-order-android-reading-order.test.ts, the review's repro: A `[40,1000][540,1200]`, B
`[200,1050][900,1150]`), not the cell's. Predicted: views-banner's T, U and C refused, with the eyes or without;
views-drawn-over's B and B2 refused, A and A2 `Tapped` where the eyes see them on top; rn-banner-role's T, U and C
`Tapped` at the centre — LR4's lie, residual 5 above, expected red. No src change. Captured 2026-11-11 (merge
c2796759): views-banner and rn-banner-role as predicted; views-drawn-over's B and B2 refused as predicted, but A and A2
refused too, not `Tapped` (backlog D84) (fixed: the D84 amendment below).

## Amendment: a sibling listed after the target, of any kind (2026-11-11, D84)

### Context

The D77 capture of `views-drawn-over` (averi_lab, API 33, merge c2796759;
tests/fixtures/truth/android-averi_lab-api33/views-drawn-over.*) measured the direction the amendment "Android Views
list children by location" left open in its residual "A later-listed control over the target's centre … lifted when the
eyes see the target on top" — on the cautious side. A `127,303 825x176` and A2 are drawn OVER the later-listed B
`182,331 825x121` and B2 (child order; translationZ 8 dp), the frame showing A's own #1E88E5 (A2's #00897B) over the
whole overlap — truth `drawn: 1`, the pixel histogram of each overlap 100 % the target's colour. Yet A and A2 were
refused as under B / B2 "drawn over it", with no "as a screenshot shows": B, a clickable FrameLayout with no text, is no
control (role `other`: `clickable` does not reach the tree), and `peersOf` took a non-control sibling as an untold peer
only when listed BEFORE the target. Listed after, B stayed the draw order's `drawn` cover, which the eyes are never
asked about. From B's side A, listed before, was the untold peer the eyes saw on top: averi called each the other's
cover. A's `scroll_until` swiped three times and then blamed "a layout defect".

### Decision

In a nested run in reading order (`listsNestedReadingOrder`: WDA's run sorted by top, SwiftUI's, UIKit's and React
Native's, uiautomator's classic run in location order), a sibling that draws over the target (`ReadingOrderAbout.drawn`:
the draw order's `target` column but its own-content row, a field's own floating label excused) is an untold peer of a
target of any kind, LISTED EITHER SIDE of it (reading-order.ts#peersOf: the guard `p.at < target.at` dropped). Such a
run lists by place, not by drawing, so neither side tells which is on top. Everything else stands:

- listed after, it is held to `after`'s gate: it must hold the target's centre;
- with no screenshot it still covers, its order `untold` instead of `drawn` (still refused);
- the eyes (ADR 0024, verify/eyes.ts#judgeOrder) decide with every guard they had: the one-colour bands
  (`FLANK_MIN_PX`), the opacity guard, sides apart by more than ΔE00 8, and an overlap within `EYES_APART_DE` of exactly
  one side. A sibling seen under the target is dropped (A `Tapped` at (540,391)); seen over, it is `seenOver`.

The draw order's own-content excuse (draw-order.ts#NOT_DRAWN's `onTarget`) still judges a sibling listed after, in the
covers. The idb flat list is untouched.
A seen order drops (`seenUnder`) only a peer in play as a cover — listed before when one listed before holds the
centre, listed after when it holds it — so a later-listed sibling clear of the centre stays the draw order's `drawn`
cover whatever a seen order says of it (code review: defence in depth; no question of the target asks about it).

This closes the later-listed half of the D75 residual above for non-controls. The direction is now measured, and averi
reads A over B the way the frame shows it.

Pinned at the cell's geometry on the committed capture (tests/verify/eyes-views-drawn-over.test.ts):

- the A side with no eyes: B untold, refused, no tap point;
- the eyes' question (overlap `182,331 770x121`);
- the committed png: A and A2 seen over, tapped at their centres;
- eyes answering `untold` or `under`: still refused;
- the negatives, painted at the cell's geometry: B drawing nothing or translucent (the screen's colour around it past
  A), B of A's own colour, and a blended overlap all stay untold;
- a later-listed sibling that draws nothing (a touch layer `400,340 640x160`, holding A's centre) stays an untold cover
  with no eyes. On the captured shape it leaves both pairs untold: each band meets the other cover, so it is refused.

Golden (against main's base): 132 → 126 mismatches. views-drawn-over's A and A2 tap, colour and `scroll_until` go green,
and the six rows of views.known.ts are struck. Two replies change wording with the same verdict. Both are
rn-banner.wda's C (the bare `C.cover` View, listed after C, now untold, and the eyes see it over C — truth `seen`
#263238, the cover's colour, `drawn` 0.188):

- the tap: "drawn over it as a screenshot shows (the two are listed in reading order) … if it is a menu or a popover,
  close it first; no scroll moves it out from under it" instead of "drawn over it … scroll_until it first";
- the colour assert: "if it is a menu or a popover, close it first; else assert something in the element that lies clear
  of it" instead of "scroll_until the element with `fully: true` first".

Both are TRUE for that capture and the old remedy was not. The cover is C's sibling in the same run, and the tree lists
no scroll view at all (rn-banner.wda.json: the seven Others under one screen-sized `Other`), so no scroll separates the
two. C's tap now costs one screenshot. The same rule moves
remedy-agreement.test.ts's synthetic Banner (an image listed after C in a reading-order run, no screenshot) from
"under … drawn over it … scroll_until it first" to "overlapped by … which is drawn on top is not told … no scroll tells
which is on top". Its `scroll_until` stops before any swipe instead of spending one, which is true for two siblings of
one run. The corpus inventory (draw-order-reading-order.test.ts) gains seven untold-after pairs:

- rn-banner.wda's three covers-as-targets (T.cover under T, U.cover under U, C under C.cover);
- the screen-sized wrapper and its child of form-keyboard.wda and wda-capture-lab-form-keyboard, under the form's
  container listed after them: the same tap point, only the order's kind moves.

None gains a tap point.

### Residuals of the amendment

- **A later-listed sibling that draws nothing but takes touches** (an invisible touch layer, a transparent Pressable,
  a non-control `clickable` overlay) can now be lifted. With no screenshot it covers as before. With one, the opacity
  guard reads its bands past the target's edges and calls it untold where they show the colour around it. But where
  what lies under those bands is a surface ending within a pixel of the layer's own edges, in a colour neither the
  strips around it nor the screen beside show, it reads as the target on top, and the result is a false `Tapped` that
  was a refusal. This is ADR 0024's residual 2 widened from
  controls to non-controls. Not measured by a lab cell.
- Every nested run pays one more screenshot per target with a later-listed non-control sibling over its centre (the
  pairs above): a tap or a plain stop asks the eyes where the draw order answered alone before.
- A later-listed sibling the draw order excuses as the target's own content (`onTarget`: narrower than the target, its
  centre on it, ending above its bottom) stays excused, as before D84. A touch layer of that shape is still read as
  content, a `Tapped` (draw-order.ts's stated residual).

## Amendment: a cover where neither lies in a scroll view (2026-11-11, D87)

### Context

D84's analysis found that `scroll_until` still swipes under a `drawn` cover that no scroll can move: views-drawn-over's A,
before D84, swiped 3 times, then blamed "a layout defect (no clearance for a pinned bar?)". THE remedy precedence
(ui-tree/standing.ts#Remedy) gave every touch purpose's `covered` target the `scroll` remedy whenever its cover's order
was told, and never asked the tree's ancestry. The lab's pinned-bar and text-under-bar cells (Compose and WDA) have the
same shape: P and its Continue bar are siblings, and the tree lists no scroll view.

The backlog's candidate was "the cover and the target share a parent, and no scroll view lies between them". The
analysis generalised it to "no scroll view among the ancestors of either, up to their lowest common ancestor, that
ancestor included". The corpus refutes that rule. On scroll-sticky.wda (SwiftUI, a pinned section header), R and the
`Sticky header` lie in one Section container inside the ScrollView's one content container. No scroll view lies between
them, and the LCA is not one. Yet a stroke moves R out from under the header, which stays pinned. The tree does not mark a
header as pinned, and an Android ScrollView's single child looks the same.

### Decision

A new remedy case, `bothPinned`, sits 5th in THE PRECEDENCE: after `fixed` and before `pinned`, `stuck` and `scroll`. It
is the remedy of a `covered` target whose cover's order the tree tells (`drawn` or `overlaid`; `untold` and `seenOver`
take 2.) when NEITHER the target NOR its cover lies in a scroll view as the tree says (scroll-clips.ts#Clips.inScroller false
for both). With no scroll view above either, no scroll moves either. This is the backlog's candidate narrowed on
ancestry and widened on kind and relation: it fires for `drawn` and `overlaid` covers alike, and for any cover outside
every scroll view, not only a sibling of the target's run (a bar laid in another branch, a scroll container listed after
the target — whence the CoordinatorLayout residual below). The cover's own side is asked too, because a cover
in a scroll view could be stroked away. The draw order already excuses scroll content over a node outside its scroll
view (draw-order.ts's `scrolledContent` row) unless that content lies in a later screen, which takes `presented` first.
So the cover's half is defence in depth, and so is `pinned` under a cover in the pixel assert, which now arises only
for such a cover: their hand-mutation / narrowed-run survivors (standing.ts's cover half, pixel-poll.ts's words) are
known — standing.ts and pixel-poll.ts are not in ADR 0038's mutation run (standing.ts joined it at A25, where the
cover half stays an equivalent survivor: ADR 0038's A25 amendment). Undefined
ancestry (idb's flat list) keeps the old cases. Since D84 views-drawn-over's A no longer reaches this case (its cover B
is an untold peer, 2.); the targets that do are pinned-bar P and text-under-bar P under Continue (WDA, Compose) and
rn-banner's "Saved".

Every verb renders `bothPinned` with one clause (ui-tree/remedy-text.ts#bothPinnedRemedyText):

- the tap refuses with "no scroll moves it out from under that: neither lies in a scroll view — if it is a menu or a
  popover, close it first; if a screenshot shows this element on top, tap it by coordinates" — no "layout defect", which
  no stroke proved;
- `scroll_until` stops before any swipe (interact/scroll-rounds.ts's `overlapped` stop) with "no swipe was sent —" and
  the same clause;
- the pixel assert misses with "the capture would show it, not the element; no scroll moves the element out from under
  that: neither lies in a scroll view — if it is a menu or a popover, close it first; else assert something in the
  element that lies clear of it". This replaces `pinned`'s hedged "scroll_until … first — or, if no scroll moves it
  out …".

Golden moved 9 checks, all wording or swipe count with the same verdict. The `fully` / `scroll_until` checks stop with 0
swipes instead of 3, and the tap and colour checks drop the scroll advice. They cover pinned-bar P (Android, WDA) and
text-under-bar P (Android colour; WDA tap, colour and both `scroll_until` checks). Truth for those cells puts P under
pinned chrome (`chrome-overlap:pinned`, `under-chrome:pinned`), so the new words are true there. The idb twins are
unchanged.

The test helpers that modelled scrolling content with no scroll view were also changed. tests/helpers/rounds.ts's
`treeOf` now puts its matches in a screen-sized `scrollable` unless a row says `unscrolled`. resolve.test.ts and
scroll.test.ts mark their idb-shaped trees `flatList`.

### Residuals

- Content a scroll moves without an ancestor the tree marks as scrolling is read as still. Examples: a collapsing app
  bar that a list's nested scroll folds, and any scroll view a source does not mark. A cover that is itself a scroll
  container takes `bothPinned` too (an Android clipping container listed after the target and drawn over it: its own
  ancestors do not scroll), though under a CoordinatorLayout its frame moves with the scroll
  (`appbar_scrolling_view_behavior`, `overlapTop`). `pinned` already trusts the same fact for the system bars. Not
  measured.
- Two siblings inside one scroll view's content still swipe until exhausted (a Compose Column in a `verticalScroll`). The
  tree cannot tell them from a pinned section header and its rows (scroll-sticky.wda), so the scroll stays.
- ~~A `cut` whose `by` is a later sibling, neither in a scroll view (Android text-under-bar P, cut to 825x22 by
  Continue), still swipes and the tap still advises `scroll_until`: `bothPinned` decides `covered` only. The pixel
  assert, which judges that target `covered`, already says `bothPinned`, so the verbs disagree on it. Not extended here.~~
  Resolved by D88 (the amendment below).

## Amendment: a cut by a later node where neither lies in a scroll view (2026-11-11, D88)

### Context

D87's review found one target the verbs still disagreed on. Android's text-under-bar P (Compose) is dumped as the strip
127,1934 825x22, cut at its bottom by the later sibling Continue, and neither lies in a scroll view. The tap and both
stops judge it `cut` (ui-tree/standing.ts#cutByLater), whose remedy was `scroll` unconditionally: the tap advised
"scroll_until it out from under that container first", and `scroll_until` on P.id swiped twice before failing with "a
layout defect (no clearance for a pinned bar?)". The pixel assert judges the same target `covered` by Continue (its
overlaid edge) and, since D87, said `bothPinned`. That broke ui-tree/standing.ts#Remedy's "one precedence for every
verb".

### Decision

`bothPinned` (5. of THE PRECEDENCE) now also decides a touch's `cut` whose `Cut.by` is set (a node drawn after it) when
neither the target nor that node lies in a scroll view (scroll-clips.ts#Clips.inScroller false for both). The test is
ui-tree/standing.ts#bothPinned, which D87's `covered` case already asks, now given the other node directly. A cut at a
clipping container's edge (`Cut.by` absent) keeps `scroll`. A container that clips also scrolls
(ui-tree/scroll-containers.ts#scrolls), so such a node always lies in a scroll view, and the explicit `Cut.by` guard only
restates that. Undefined ancestry keeps the old cases. idb's flat list never reads a cut by a later node anyway: that
evidence is Compose's (ui-tree/later-edges.ts#laterEdgesIn).

The cut stays ambiguous. The dump cannot tell the rest lying under that node from a whole control only that thin laid
flush against it. No scroll changes either case, so stopping before any swipe is sound. The words keep the cut's own way
past rather than the cover's "if a screenshot shows this element on top": a coordinate tap on a cut strip is the tap the
refusal exists to prevent (ui-tree/remedy-text.ts#cutPinnedRemedyText since A26). Every verb renders it with D87's clause:

- the tap refuses with the cut sentence, then "no scroll moves it out from under that: neither lies in a scroll view — if
  it is a menu or a popover, close it first; only if a screenshot shows it whole — a control that thin laid flush against
  that container — tap it by coordinates";
- `scroll_until`, plain and `fully`, stops before any swipe (interact/scroll-rounds.ts's `overlapped` stop, now carrying
  the cut when there is no cover). Its words are "element is in the viewport but <the cut sentence>; no swipe was sent —"
  and the same clause;
- with the soft keyboard up and that node riding on it (interact/target-text.ts#ridingKeyboard), both name the keyboard
  first: "the soft keyboard is up (…): dismiss it first (…) — a bar riding on it goes down with it — else" and the clause.
  Hiding the keyboard moves a riding bar even where no scroll does (interact/touch-remedy.ts#cutByPinnedRemedy);
- with the keyboard up and that node not read as riding but possibly stacked in a bar that does (ADR 0013's stacked
  buttons: it ends more than the tap minimum above the line, but no more than its own height),
  both say "the soft keyboard is up (…): hiding it may move that <role> (…) — else" and the clause. ADR 0013 kept the
  scroll alone there as the safe direction; with no scroll to fall back on, leaving the keyboard out would mislead
  where hiding it does move that node. A node farther above the line (a top bar), or below it, gets the clause alone.
  The test is the bar's distance from the line, not the cut's edge: a riding bar cuts a field it has scrolled under at
  the field's top (the lab's phone), as a top bar does.

Golden moved 1 check, the same verdict: android text-under-bar P.id `scroll_until` now stops with 0 swipes instead of 2,
and its words change as above. Truth puts P under pinned chrome (`under-chrome:pinned`). The tap and the text-selector
`scroll_until` on that cell never find P (its text is not in the dump), so they are unchanged. pinned-bar P (Android) is
not cut (110 px tall), and its `fully` stop already said `bothPinned` as `covered`.

### Residuals

- The other node's half of the test (`inScroller` of `Cut.by`) is defence in depth here too, as far as measured. A cut's
  flush later node is the first in draw order, the outermost. A synthetic dump with a scroll view listed after the
  target, its row flush with the target, read the scroll view's own node, which lies in none, so the case took
  `bothPinned`. That is right (scrolling moves the row, not the scroll view's frame over the target), but no tree reaches
  the half where that node is itself scroll content. D87's first residual applies to it too: content a scroll moves
  without an ancestor the tree marks as scrolling is read as still — a collapsing app bar a list's nested scroll folds,
  any scroll view a source does not mark, and a later scroll container whose frame a CoordinatorLayout moves with the
  scroll.
- A cut whose `by` rides on the soft keyboard in no scroll view stops before any swipe and names the keyboard first; one
  not read as riding names it as a way that may move that node. No measured cell has either shape: the lab's
  form-keyboard field lies in its form's scroll view and keeps the scroll. The "may" is a hedge, not a promise: a
  button that is not stacked in a riding bar but ends within its own height above the line is told it too, and hiding
  the keyboard moves nothing there. Stacked buttons taller apart than one's own height get no keyboard words.

## Amendment: one touch-remedy sentence (2026-11-11, backlog A26)

### Context

D87 and D88 decided one remedy per target in ui-tree/standing.ts (`remedied`), but the way from a decided remedy to a
sentence was written four times. The tap (interact/tap-judgement.ts#tapOutcome) chose between a container cut's advice,
`cutByRemedy` and `cutByPinnedRemedy`; `scroll_until`'s round (interact/scroll-rounds.ts) tested `kind === 'cut' &&
noScrollHelps && Cut.by` again and needed a type of its own for it (`CutByLater`); its failures (interact/scroll-text.ts)
rebuilt the tap's sentence in their quote "a tap refuses it so cut (…)"; and `cutByPinnedRemedy` built its own
`{ of: 'bothPinned' }` instead of reading the standing's. The rebuilt quote had already drifted: for a cut at a clipping
container's edge it said the scroll alone, "(scroll_until it first)", while the tap says the scroll and the way past
for a node that only reads cut. D87 and D88 each had to touch four or five files, and the remedy clauses lived in the
module that decides (standing.ts), the pixel verb's sentences in its poll (verify/pixel-poll.ts).

### Decision

- **The touch remedy is one function**, interact/touch-remedy.ts#touchRemedyText(standing, keyboard?), of a `cut` or
  `covered` standing (standing.ts#TouchRemedied) and the soft keyboard when it is up. The tap's refusal, the
  `overlapped` stop and the bound's sliver failure call it, so the bound's quote of the tap is the tap's sentence
  word for word. It lives in interact/ because it composes interact/target-text.ts's keyboard and cut phrases, which
  ui-tree/ may not import (tests/architecture/layering.test.ts: interact → verify → ui-tree). It is below both verbs
  and is not in verify/, which the pixel assert would need, because the pixel assert says none of it. The tap's
  positioner hint (a FAB's host) moved with it. `scroll_until` never stops on a `covered` target whose remedy is
  `scroll`, so it never says that hint.
- **A no-scroll standing carries what it is pinned under.** `bothPinned` now has `under`: the cover's node, or the node
  a cut is cut by. standing.ts#noScrollStanding is the one question `scroll_until`'s round asks of a `covered` and a
  `cut` target alike, and the `overlapped` stop carries the narrowed standing. `CutByLater` and the cut's own
  `{ of: 'bothPinned' }` are gone.
- **The clauses every verb quotes moved out of standing.ts** into ui-tree/remedy-text.ts: `presentedRemedy`,
  `presentedStop`, `presentedLayerName`, `orderRemedyText`, `bothPinnedRemedyText`, `cutPinnedRemedyText` and
  `noScrollRemedyText`. The module also has `presentedOr`, the one "presented first, else the verb's own words" test,
  which replaces the two copies of `advice()` (tap-judgement.ts and pixel-poll.ts). Each clause takes one `purpose`,
  `touch` or `pixel`, and derives the node's pronoun from it (`it`, `the element`); before A26, the presented clauses
  took the pronoun itself as a second union. A touch's cut by a node drawn after it gets its own clause,
  `cutPinnedRemedyText`, which names the remedy's `under`; before, a `cutBy` parameter rode on the cover's. The touch
  remedy chooses between the two by the standing's kind. standing.ts decides and words nothing.
- **The pixel verb's words moved out of its poll** into verify/pixel-text.ts: `pixelMissText` (one sentence per pixel
  standing), `keyboardOver`, `coverRemedy` and the miss heads the references quote (`OFF_THE_SCREEN` and the rest).
  pixel-poll.ts judges what lies over the element and words none of it. Its own sentences of timing and capture (a
  region that moved, no time left, a screenshot that failed) stay with the poll.
- **`scroll_until`'s sliver failures are framed, not worded, by scroll-text.ts.** The bound's quote of the tap is
  `touchRemedyText`, after a colon: "— a tap refuses it so cut: <the tap's remedy>". This way the remedy's own
  parentheses do not nest in the quote's. The stuck failure's whole sentence after "no longer moves it" is
  touch-remedy.ts#stuckCutText, for a container's cut and a cut by a later node alike. It covers what keeps the rest
  from showing, the riding keyboard (`ridingFirst`, the tap's own choice), and the quote of the tap. Because the
  content is exhausted and the scroll half of the tap's remedy is moot, the quote is the tap's way past
  (`cutWayPast`). Beneath a presented screen, it is that screen's remedy, as the tap says it. The stuck quote keeps
  its parentheses, "a tap refuses it so cut (…)", unlike the bound's colon. This is an exception made for the corpus:
  both stuck rows in it say it so, and a colon would move the cut-by row, which nothing else changes.

The wording changes, each toward what the tap says (no other reply changed):

1. The bound's sliver failure: "(last rect …) — a tap refuses it so cut (scroll_until it first)" became "… — a tap
   refuses it so cut: scroll_until it first (if it is whole and only its own content runs to that edge, …)". It now
   carries the tap's way past, after a colon. A cut by a later node: "(<the tap's remedy>)" became ": <the tap's
   remedy>". Tests: tests/interact/scroll.test.ts ("at the bound, the quote of the tap is the tap's own refusal's
   remedy, word for word", the bound rows, and the form-keyboard bound row).
2. The stuck failure of a container's cut: "a tap refuses it so cut (scroll_until it first)" became "(if it is whole
   and only its own content runs to that edge, no scroll shows more: tap a child of it that lies clear of that edge, or
   tap by coordinates)". The cut-by stuck arm already gave the way past (D88), and "scroll_until it first" contradicted
   the "no longer moves it" said just before. Tests: tests/interact/scroll.test.ts (the whole 50-px row at the list's
   top), tests/interact/touch-remedy.test.ts (`stuckCutText`).
3. The stuck failure beneath a presented screen, whose standing's remedy is `presented` (a surface judged of the node
   alone, so the round did not stop `presented`): it quoted the way past and now quotes the presented remedy, as the
   tap does. Test: tests/interact/touch-remedy.test.ts, "beneath a presented screen: the tap quoted as it says it
   there". The bound's sliver failure under one quotes the presented remedy too, through `touchRemedyText`.

Golden moved exactly the one predicted row: android scroll-bounded-flush S `scroll_until`, change 2 above. The verdict
is the same, and the mismatches are unchanged (126). The corpus has no bound sliver failure and no stuck failure
beneath a presented screen, so changes 1 and 3 move no row. Every other reply is byte-identical.

### Not done here (review 2026-11-11)

- ST2: whether a node rides the soft keyboard (interact/target-text.ts#ridingKeyboard, and touch-remedy.ts's stacked
  test) is still a geometric judgement among the words. The tap's reading line and `scroll_until`'s applied cover hand
  it two different keyboard lines. Making it a standing fact judged on one line is its own change, and it may need a lab
  check on Android IME bars.
- ST3: the order of the no-stroke stops in scroll-rounds.ts#round (presented, overlapped, unfit, …) as one ordered table.

## Amendment: a View with a ViewGroup child hosts no provider (2026-11-12, backlog A42a)

### Context

Residual 5 above, as A42 analysed it (backlog A42, on b3aa6daf): of the golden's 28 non-idb mismatches only
rn-banner-role's six (Android RN; T, U and C, `tap` and the colour assert) had a sound fail-closed rule. Each slot of
rn-banner-role is a React Native View with `accessibilityRole="toolbar"`, which ReactAccessibilityDelegate.kt dumps as
`android.view.View` — the class android-tree-dialect.ts#providesNodes took for a node provider's host (the D75
amendment, "NOT a node a node provider lists"). The dump (tests/fixtures/truth/android-rn-averi_lab-api33/rn-banner-role.xml)
lists each slot's cover and target as `android.view.ViewGroup`: React Native's ReactViewGroups, real child views AOSP
sorts by location, not virtual nodes. Read as a provider's, the slot's run was never marked, each cover listed first
read as drawn beneath its target: every tap `Tapped` at the centre, on the cover; every colour assert passing on it.

### Decision

- **A plain `android.view.View` with a direct child of the class `android.view.ViewGroup` is no node provider's
  host** (android-tree-dialect.ts#providesNodes). A plain View holds no child views, so a ViewGroup child says the
  class is a delegate's name for a real ViewGroup — React Native's role container — whose children AOSP sorts by
  location (`addChildrenForAccessibility`); its run is checked and marked as any classic run. One such child is enough.
- **A provider's host stays one all the way down**: a node under a provider (`inProvider`) is the provider's whatever
  its own children's classes; the rule asks only a node not already under one. Compose's AndroidComposeView lists its
  semantics nodes as `android.view.View` or a role's widget class: no Compose capture of the lab lists an
  `android.view.ViewGroup` directly under its host (the sweep below). AndroidView interop is measured: the real truth
  captures scroll-sticky-view, carousel-recycler (and carousel-recycler-free) and scroll-collapsing
  (tests/fixtures/truth/android-averi_lab-api33/) each list `androidx.compose.ui.viewinterop.ViewFactoryHolder` by its
  own class, beneath Compose's virtual nodes under the host, and none of their golden rows moved; the synthetic P2
  (tests/ui-tree/draw-order-android-views-twin.test.ts) pins the same shape, still unmarked. A holder dumped as
  `android.view.ViewGroup` directly under the host is the second residual below.
- Nothing else changes: the mark, the stripe check, LR3's rules and the eyes judge the run as they judge views-banner's
  (P1).

Measured: over the 70 uiautomator dumps of tests/fixtures, exactly three nodes match the rule — rn-banner-role's T, U
and C slots. Golden over the truth corpus against the branch base 3e2df45b (1691 checks): exactly rn-banner-role's six rows change,
MISMATCH → ok (T, U and C refused, "drawn over it as a screenshot shows (the two are listed in reading order)"; the
colour asserts fail closed naming the cover); mismatches 113 → 107; the six rows struck from react-native.known.ts and
their pins from pins.json. tests/ui-tree/draw-order-android-views-twin.test.ts P3 flipped: each slot marked, each cover
an untold peer, refused with the eyes or without. tests/adapters/android-accessibility-order.test.ts pins the rule
(rn-banner-role's slots marked; one ViewGroup child among View children enough; a ViewGroup below a provider's virtual
node unmarks nothing). Unmeasured live: the next Gate B confirms rn-banner-role's three taps refused, nothing fired.

Rejected: a React-Native-only rule (the package name, the role) — the dump names no role, and the sort is AOSP's for
any ViewGroup a delegate renames; reading every `android.view.View` with children as a ViewGroup — Compose's host has
children too, listed in composition order (scroll-sticky, form-shared-id).

### Residuals

- **A role container whose children all carry roles** (or are Text, Image, TextInput — any class but
  `android.view.ViewGroup`) still reads as a provider's host: residual 5 above, narrowed to that shape. A toolbar of
  Pressables with `role="button"` (`android.widget.Button`) and a toast drawn over them stays on LR4's lie. Nothing in
  the dump tells such a container from Compose's host.
- **A provider's host listing a ViewGroup as its direct child** loses its provider reading: its children's run is
  checked for location order and marked where it is in it (by chance, for a provider), and its overlaps then ask the
  eyes — a screenshot per tap, a refusal when the eyes cannot tell. A Compose AndroidView placed directly at the root
  of its composition, if its holder were listed under the host with the holder's ViewGroup class, would have that
  shape. No dump has it (the sweep above); unmeasured. Its cost is bounded: a wrongly un-provided host can at most
  bring its overlaps under the eyes-gated judgement (an untold cover lifted only when the eyes see the target on top,
  `seenUnder`, ADR 0024) — never a `Tapped` from the listing alone.

## Amendment: React Native lists a view's content beside it (2026-12-22, backlog A230)

### Context

Two consumer reports (docs/bugs/2026-12-20-android-scroll-until-counts-the-targets-own-wrapper-or-content-listed-beside-it-as-covering-it.md):
`scroll_until` refused a header as overlapped by its own wrapper View, and a row as lying under a link laid inside it.

The cause, once for the code that points here. On the New Architecture, React Native (0.88, `ViewShadowNode.cpp`) gives a View with a `testID` a native
view (`FormsView`) but no stacking context (`FormsStackingContext`), and mounts the children of a view without one in
the nearest ancestor that has one. So the dump lists the View and its content as SIBLINGS, sorted by location.
`accessible`, `collapsable={false}`, a touch handler, an opacity or a transform form a stacking context, and the
content nests. Yoga (`PixelGrid.cpp`) rounds a view's position in its parent, but its size between its absolute edges.
A view mounted in an ancestor of its layout parent can therefore end a pixel past that parent, more through several
levels.

Every excuse for the flattened shape asks for whole containment (`flattenedWrapper`, `drawnOn`, `ownContent`), so one
pixel of rounding, or a 44-dp touch target on a 32-dp row, makes a wrapper or a link a cover. Measured on the lab's
rn-wrapper and rn-row (averi_lab, API 33, 2.75 px per dp):

| shape | listed beside | overhang |
| --- | --- | --- |
| wrapper H, L (labelled) | the header ends past its wrapper | 1 px |
| wrapper D (three more Views) | the same | 2 px |
| wrapper O (root margin -28) | the header starts 11 px above its wrapper | the wrapper lies whole in the header |
| row H | the link ends below the row | 1 px |
| row T, W, L (44-dp link, 32-dp row) | the link, both edges | 16 and 17 px |
| row B (32-dp line box, 24-dp row) | the text, both edges | 11 px |

### Decision

**No allowance is added to any excuse; the screenshot is asked.** Allowances were measured on golden: 2 and 5 px leave
12 rows wrong and pass rn-wrapper K, a real cover at H's two frames; 17 px also passes rn-row K and, under WDA,
rn-banner C. The tree lists a real cover and a wrapper alike, so no number separates them. The shapes only decide when
to ask (`src/ui-tree/listed-beside.ts`); what the pixels must show is ADR 0024's A230 amendment. With no screenshot
the refusal stands as before.

**Only of a source measured to list so**, each shape a property of the dialect (`dialect.ts#TreeDialect`): the wrapper's
(`listsWrappersBeside`) is uiautomator's alone. WDA's runs sorted by top hold SwiftUI's and UIKit's siblings too, and a
labelled toast over a button had the wrapper's shape there. The link's (`listsLinksBeside`) is WDA's too since
2026-12-23 (the amendment "WebDriverAgent's run of React Native's siblings" below).

- `ownWrapper`: a bare childless frame (`container`, `other`, labelled or not) of the target's nested reading-order run
  that holds it to within 2 tree units.
- `linkOnRow`: a later sibling of a childless row, or its text leaf; not interactive; in the row's columns;
  at most 6 dp past it above and below; never over the row's centre. So
  what a tap on the row presses does not change. The density being untold, the 6 dp are 6/360 of the screen's shorter
  side, 18 px of 1080, and at most a sixth of the link's own height: the share alone is 13 dp on a tablet 800 dp wide.
- `mayBeWrapper`: when a refusal says React Native may list an element's own wrapper beside it. Any cover of
  `ownWrapper`'s shape, and a bare named frame on the target's own columns that does not hold it (O), of which nothing is
  asked; never one that fills the screen (`placed.ts#fillsScreen`), as a loading layer does (A233).

The whole-containment excuse and `ownWrapper` share one predicate (`placed.ts#wrapsSibling`), with slack 0 and 2.

### Residuals

- **O stays refused**: its wrapper lies whole in the header, as a badge or a banner would.
- **A small labelled toast that shares the target's corner, or ends 1 px short of it, is said to be maybe its wrapper**:
  it has a labelled wrapper's shape (rn-wrapper L). So is a loading layer under 90 % of the screen (between a
  landscape screen's bars, above a keyboard) that holds the target. The refusal is right; only its hint misleads.
- **A link with a control's role** (`accessibilityRole="button"`) over its row stays a cover: `linkOnRow` takes none.
- **A narrow row whose own link holds the row's centre stays refused**: a tap on the row would press the link.
- **A badge or a chip lying wholly inside the row** is never asked about, as before: the whole-containment excuse has it.
- **Under WDA a wrapper is not asked about**: where its visibility does not tell it from a cover, the refusal stands.
- **A mark lost to a clipped pair** (rn-wrapper K read `fully visible` once an earlier pair is clipped) was not this
  amendment's: closed by A231, the next amendment.

## Amendment: a cut edge decides nothing (2026-12-23, backlog A231)

AOSP sorts a ViewGroup's children by their whole rects; the dump cuts each to every ancestor, not only a scroll view or
the screen. rn-wrapper's `L.slot` and `L`, cut at the list's top to 61 and 62 px, tied on their tops and failed on their
heights. The run lost its mark, and K, under a cover listed first, read clear.

**Decision.** Two equal edges on the parent's own dumped edge decide nothing
(adapters/android-accessibility-order.ts#compareByLocation, its `within`). Unequal edges still decide: a cut only draws
them together. This closes D75's residual "The dump's bounds are CUT", but for the first residual below (for
right-to-left runs with A232, the next amendment).

Measured: golden 0 of 1860 changed; 101 dumps, no mark gained or lost; 48 live A230 dumps, 12 marks gained, all
rn-wrapper's list, none lost. Live with the list cut, K is refused and D found and tapped
(docs/truth/live-records/a231-cut-edges/).

Rejected: marking every classic run: the same marks on those dumps, without the guard against an unrecognised node
provider.

Residuals, the first two keeping draw order where they fail the check:

- A child missing from the dump (scrolled off): AOSP's order is not transitive, so its two neighbours can compare the
  wrong way (1,052 of 300,000 dense random runs).
- Translated or scaled children, AOSP's fallback sort. (Right-to-left runs were one too: closed by A232.)
- A WebView is no recognised provider: more of its flush sibling runs are marked, costing a screenshot or a refusal.

## Amendment: a run may be sorted right to left (2026-12-23, backlog A232)

In one stripe AOSP lists the larger RIGHT edge first when the children's parent is right to left
(`ViewGroup.ViewLocationHolder.compareBoundsOfTree`, android-13.0.0_r1, the lab's API 33). Such a run mostly failed the
left-to-right check and lost its mark: a cover listed first read as beneath its target, a false clear.

**What decides the direction** is the parent's own `getLayoutDirection()`: set on that ViewGroup or inherited, and always
left to right in an app whose manifest lacks `supportsRtl`. React Native sets it on every View but the root. One screen
may hold both. The dump does not tell it: API 33's uiautomator writes no such attribute, and `AccessibilityNodeInfo`
carries none.

**Decision.** A run is marked when ONE direction, either one, sorts the whole of it
(adapters/android-accessibility-order.ts#markLocationSorted). Never pair by pair: AOSP sorts a run by one direction. The
comparator is A231's, the direction its parameter; right to left, the parent's right edge is the one whose ties hide the
order.

Rejected:

- Inferring the direction from the dump: 19 of the 102 committed dumps hold a classic run that only one direction sorts,
  the others tell nothing, and one parent's direction is not another's.
- The device's configuration (`ldltr` or `ldrtl` in `dumpsys window displays`): it misses a direction the app sets
  itself, and is wrong of an app without `supportsRtl`.

Measured on the 102 committed dumps, none known to hold a right-to-left run: no mark gained or lost; golden 0 changed.
On the lab cell rn-rtl (fixtures/apps/rn/src/Rtl.tsx; averi_lab, API 33) both directions are listed as predicted
(tests/ui-tree/draw-order-android-rtl.test.ts). Live, K under its panel in a right-to-left slot: before, `Tapped` and
nothing fired; now refused, its panel named (docs/truth/live-records/a232-right-to-left/).

Residual, a weaker guard: two siblings side by side in one stripe, neither holding the other sideways, are sorted under
one direction or the other however they are listed. A run of such a pair that AOSP did not sort (an unrecognised node
provider's, a translated child's) is now always marked. It costs a screenshot, or a refusal where the eyes cannot tell;
and, as D75's residual says, a later-listed cover the draw order told may be lifted where the eyes misjudge.
It could also move a right tap onto a wrong control: with X `[510,550][960,610]`, T `[360,450][810,710]` and B
`[360,450][760,560]` listed so, all clickable, T unmarked is tapped at its clear centre (585,580); marked, and the eyes
not telling, it went to (585,500), on B. The mirrored left-to-right run did so before A232. Closed by A235, the next
amendment.

## Amendment: a moved tap keeps off a control in the target (2026-12-23, backlog A235)

B, in the run above, lies whole in T, so it is no peer (reading-order.ts#overlapsApart), and the own-content rule
(draw-order.ts#NOT_DRAWN's `onTarget`) excuses it as a cover: a clickable ViewGroup, React Native's Pressable with no
role, has a container's role. The piece T's tap moved to was chosen with B left in it. The eyes are not asked of a tap
that finds a piece (ui-tree/eyes.ts#pairQuestion), so no screenshot stopped it.

**Decision.** In a run marked in reading order, a tap moved off a covered centre keeps off every sibling on the target
that takes a tap of its own: clickable, or a control by its role (draw-order.ts#Exposure.aimedOffControls), whichever
side it is listed (reading-order.ts#controlsOn: past the pixel slack, as the peers). For a target drawn over
what it overlaps, one pinned at the screen's bottom or a flat list's chrome, only a sibling lying whole on it, to within the
pixel slack, counts: the pin is told by place, so a list's last row reads as pinned too, and a control on that row takes its tap. Where no piece is left the refusal stands, naming the cover as before, and what would take the tap.
A text, or a View that takes no click, stays the target's content. A tap at a clear centre does not change.

WDA and idb carry no clickable flag, so there only the roles count: a Pressable listed as a plain `Other` is not kept
off.

Measured: no committed dump shows the bug (90 uiautomator, 78 WDA and 58 idb trees); golden 0 changed. A synthetic
fuzz of 17,160 targets in left-to-right runs, painted in random order: 69 moved taps on another sibling before, 25 after,
with no eyes and with truthful ones alike; 39 more refusals with no eyes, 13 with truthful ones.

Rejected: asking the eyes before a tap is moved. It doubled the fuzz's screenshots and gave more wrong taps in all: told
over X, T is tapped at its centre, where a control its content rule excuses may lie (the next amendment).

Residuals:

- **The 25 left**: in each, T lies whole inside another sibling, painted over it. A sibling that holds the target whole is
  read as its wrapper, at the centre and at a moved point alike; kept off, it would leave nothing of T, and no row in a
  clickable card could have its tap moved.
- **The target's own field or button listed beside it** (draw-order.ts's `ownField`, `ownControl` rows) is kept off too:
  a tap moved off a covered centre may miss it, or be refused.
- **A control listed inside the target, its child**, is not kept off: this rule is of siblings. Nor is a clickable
  ViewGroup inside a plain sibling View lying on the target: a moved tap may still press it.
- **A wrapper with a `testID` whose own Pressable is listed beside it**, its centre covered, is now refused where the tap
  was moved onto the Pressable. The refusal names it: target it itself (skill/references/troubleshooting.md).
- **A small control scrolled whole beneath a pinned button** is kept off too, though the button is drawn over it: the moved
  tap has less room, or is refused. A refusal beats a wrong tap.
- **A control over the target's centre**, excused as its content, is still tapped, and named since A236 (the next
  amendment).

## Amendment: a tap names the control at the target's centre (2026-12-23, backlog A236)

A tap goes to the target's centre. Where a control inside the target lies there, the tap may fire that control and not
the target, and the reply said a plain `Tapped`. For a wrapper round its one control that is what the caller meant; for
the lab's `bottom_navigation` it is a press of Search.

**Decision.** The tap stays at the centre, and the reply names the control it lands on
(draw-order.ts#Exposure.centreControl). What it says depends on whether the target takes a tap itself, enabled and
clickable or a control by its role (tap-judgement.ts#LandsOn):

- it takes none: the fact alone, "its centre (540,2077) is on container "Search" (360,1934 360x220) inside it: the tap
  went to that". No doubt and no advice: a caller who tapped a wrapper for its one control would read them as a miss, and
  tap again. The last clause is left out where the tree does not tell that much: the control is not marked clickable (WDA
  and idb mark none), or another node that takes a tap at the centre, and does not hold the control, is listed before it
  in a run marked in reading order, so may be the one on top;
- it takes one: "…inside it, and either may have taken the tap; to press the target itself, tap x/y clear of that".

The control is the last node in the walk, of the target's descendants and what the rows excuse over it, that takes a tap
and holds the centre. It is named only if it is enabled, has a label or an id, lies whole in the target without being its
frame to within a pixel, is a descendant or a sibling in a run marked in reading order, and is neither covered at that
point nor drawn elsewhere by its own scroll view. Otherwise the reply stays plain, and names no control beneath it: the
tap does not land on that one. Passed over, as if not there: a node WDA says is not shown, one a screenshot saw beneath
the target, and the unnamed, not clickable node Compose lists for a control's role inside the clickable that carries it.
No screenshot and no further read is made. A flow says it in the tap's own trace line, with no `⚠` and no advice. A fill
says nothing of it.

Measured on the 269 committed trees (103 uiautomator, 80 WDA, 66 idb, 20 snapshots): none holds the backlog row's shape,
a clickable sibling. Of the taps on every target with an id or a label but the root, 55 name a control, each a
descendant, and in none does the target take a tap itself. Nine more would name one that a cover hides there
(rn-banner-role, rn-rtl, rn-wrapper clipped). Golden 0 of 1926 changed.

Rejected:

- **Moving the tap off the control**: a wrapper round its one control is tapped for that control, and would miss it.
- **Refusing**: the same taps would fail, and the tree cannot show that they are wrong.
- **Leaving the reply as it was**: the caller cannot tell a press of Search from a press of the bar.

Residuals:

- ~~**Not proven live on iOS**~~ Measured 2026-12-25: the amendment "idb lists the control on top first".
- **An unnamed or disabled control on top** keeps the reply plain, also where a named one lies round it or beneath it.
- **A row its scroll view does not draw at the centre** keeps the reply plain too, even over a control that is there.
- **WDA and idb carry no clickable flag**: only roles count there, so a Pressable listed as a plain `Other` is not named,
  and one that is the target gets the fact alone.
- **An Android view that takes touches without being clickable** (a gesture handler) reads as taking none: "the tap went
  to that" may then be wrong.
- **A sibling listed before the target**, or a control inside a plain sibling View lying on it, is not named.

## Amendment: the control on top takes the tap, on Android (2026-12-25, backlog A241)

The lab's `views-nested` holds a clickable target with a 100x40 dp control at its centre, as classic Views and in
Compose, and logs which of the two a tap at that centre fires. Measured on API 33 and API 37
(docs/truth/live-records/android-measure/a241-api33.json, a241-api37.json), the same on both:

| The control | Fired | The dump lists it | The reply before | The reply now |
| --- | --- | --- | --- | --- |
| a clickable child | the control | clickable | either may have taken the tap | the tap went to that |
| a clickable sibling drawn over it, Compose | the control | clickable | plain `Tapped` | either may have taken the tap |
| the same, classic Views | the control | clickable, in a run marked in reading order | either may have taken the tap | unchanged |
| a clickable sibling drawn beneath it, classic Views | the target | the same as the row above | either may have taken the tap | unchanged |
| the same, Compose | the target | not at all | plain `Tapped` | unchanged |
| a sibling with a gesture handler | the control | not clickable | plain `Tapped` | unchanged |

**Decision.** A control marked clickable, with no other that may lie over it, takes the tap from a clickable target too:
the reply says "the tap went to that" and keeps the advice for a caller who meant the target
(tap-judgement.ts#LandsOn). "Either may have taken the tap" stays where the order is not told, and where the source marks
no node clickable (WDA, idb). A sibling is named in every run, not in a marked one alone, but its order counts as told
only where the source tells it (`UiNode.drawOrderTold`): a run of Views that fails the sort check, a child of it moved by
a translation, looks like Compose's. This replaces the two points of the A236 amendment above that say otherwise.

The two classic View rows are one dump with opposite outcomes, so on API 33 the tree cannot say more. From API 34 on it
can (the next amendment): "the tap went to that" of the control on top, a plain `Tapped` of the target on top. Compose lists no
node that others hide whole, so one it lists after the target, whole inside it, is on top; the reply does not use it.

Residual: a sibling with a gesture handler and no clickable node keeps the reply a plain `Tapped`, though it takes the
tap. The dump marks it as it marks a label.

## Amendment: WebDriverAgent's run of React Native's siblings (2026-12-23, backlog A230's iOS half)

### Context

The owner's measurement run captured rn-wrapper and rn-row on iOS 27.0
(docs/truth/live-records/ios-measure/a230/). WDA lists React Native's wrapper, cover and link beside their target too, by
the frame's top. It was wrong both ways:

- rn-wrapper K, V and I, each under a real cover, were `Tapped`, and their colour asserts passed on the cover. The
  list had lost its `readingOrder` mark: `V.cover` starts at 730, after B's 736, further right in the same row. Unmarked,
  a cover listed first covers nothing. And a cover that holds its target whole reads as the target's wrapper.
- rn-row T, B, W and L, with nothing over them, failed their colour asserts: the row's link was a cover, and nobody asked.

### Decision

1. **A run stays sorted where a node of the same row starts less than 8 pt higher than the one before it and further
   right** (`wda-source.ts#listedAfter`): WDA lists one row's nodes from left to right. Of the same row is a node that
   lies beside the one before it, with no column in common (rn-wrapper B and `V.cover`), or the row's link (rn-row; without
   this half its links are not asked about). Measured: 6 pt in both cells. Anything else that starts a little above the
   node it lies on ends the order, and the run is drawn as listed: a button over its background, a plain View centred on
   one, a see-through layer over a row, a status bar's parts.

   WDA gives the link no role or trait of its own: `Other`, `traits` empty. What tells it (`wda-source.ts#linkOf`): a
   structural node that is an accessibility element with a label, in the row's columns, the two middles level to within a
   point; and its row a childless frame with no label that holds another node of the run whole, its title.
2. **WDA's visibility tells a sibling frame that hides the target from one that does not**
   (`src/ui-tree/frame-shown.ts`; ADR 0019's amendment of this day has the rule and its guards).
3. **The link is asked about under WDA too** (`dialect.ts#TreeDialect`, `listsLinksBeside`), the wrapper is not. The
   pixels are judged as on Android (ADR 0024's A230 amendment).

idb is left as it is: it lists no bare View (residual 4), so none of the covers of rn-wrapper is in its tree.

Measured: 11 checks fixed (K, V, I tap and colour; T, B, W, L and M colour), 0 of the 1926 golden checks changed.

### Residuals

- **M passes under its real cover**, as on Android (ADR 0024, residual 8); the reply names the cover. S stays refused.
- **Rows the slack leaves out**: one whose link starts 8 pt or more above it, and one laid from right to left, whose next
  node lies further left. Either ends the run's order, and a cover listed before its target anywhere in that run reads
  clear, as K, V and I did.
- **The slack is a number measured on two cells.** A labelled accessible View that is no link, laid out as one on a row
  that holds its title, reads as one: the pair's order is then asked of a screenshot.
- **idb lists none of rn-row's rows**, bare Views all, only their titles and links (captured 2026-12-24): every call on
  one says not found.

## Amendment: a dump that names the drawing order (2026-12-25, backlog A244)

### Context

"Android Views list children by location" rests on API 33's dump, which has no `drawing-order`. The dump of API 37 gives
every node one (measured; AOSP writes it since API 34): a classic View's place in the order its parent draws its
children, elevation and a custom child order counted (`View.populateAccessibilityNodeInfoDrawingOrderInParent`), and 0 on
a node provider's nodes, Compose's. React Native's views are classic Views.

Measured on API 37 over the whole native corpus but its floating-keyboard cells and React Native's, 549 golden checks,
judged with the attribute and without: it turns three, rn-wrapper's O (its wrapper with side padding, "drawn over it",
refused) to right, and breaks none. No other row differs from what API 33's captures are recorded to do. It names
translationZ's order too (views-drawn-over's A2).

### Decision

A run whose children all carry a drawing order, none 0 and no two the same, is a classic View's for certain and its order
is told (android-accessibility-order.ts#markLocationSorted). It is a `readingOrder` run as before, sorted or not, and
carries `UiNode.drawOrderTold` beside the mark; where it is listed in another order than drawn, each child carries its
place, `UiNode.drawnAt`. In such a run:

- the walk that draw order judges by takes the children as drawn (placed.ts#walkOf);
- a sibling listed before the target and drawn after it is a cover, its order told, wherever it overlaps the target
  apart (reading-order.ts#readingOrderOf): no gate on the centre, no screenshot, no `untold`. It is no content of the
  target's own, which is never listed before it;
- over a target that takes a tap, a sibling drawn after it that takes one too (clickable) is a cover, a bare layer or a
  list's frame among them, and over any target one of the screen's size (a scrim, a sheet's host), where it holds the target whole or reaches past it (placed.ts#toldTapLayer): the tap would be
  the layer's. One lying whole in the target is the control the reply names (the A241 amendment);
- a childless node the app named, drawn after the target it holds whole, is no wrapper of it, which is drawn before what
  it holds: it draws, as any named leaf of such a run does (placed.ts#FRAME_EXCUSES), whether it takes a tap or not;
- a sibling drawn before the target is beneath it, wherever listed: no cover, no control a moved tap keeps off, and no
  wrapper to ask about;
- a sibling listed after it and drawn after it is judged as in any run, the own-content rule included.

Any other layer that takes no tap and holds the target whole, drawn after it (a screen-sized one, an unnamed frame), keeps
the frame excuses: it may be a decoration or a host that lets the target show and the touch through, and the dump does not
say. So does an unnamed touch layer over a target that takes no tap, a card's title under the card's own: the tap presses
the card, as meant. A pixel assert reads a target through any bare touch layer over it in the same card
(draw-order.ts#DrawOrder's `paintsOver`).

The order told also feeds the shape rule for presented screens; a layer of blank plain Views drawn last is none (ADR
0018's A274 amendment).

Residuals: a touch layer of the target's exact frame drawn after it is not named; one drawn over it that is no sibling (a
scrim beside the wrapper the target lies in, or inside a host) is judged by its frame, as before.

The rules that ask only whether a run is one of real sibling Views (placed.ts#FRAME_EXCUSES's `structural`) see the mark
as before. The tree, `ui_snapshot` and the selectors keep the order listed. Any other run is judged as before, API 33's
and Compose's among them.

Rejected:

- **Dropping the `readingOrder` mark of a told run**, the first version: a childless named cover then drew nothing and one
  inside the target read as its content. Eight golden checks of the API 37 captures failed on it, wrong taps among them.
- **Reordering the children in the tree**: `index` picks a match by the order listed, and a reader reads top to bottom.
- **Handing it in as the order seen** (seen-order.ts): that is one screenshot's answer about one pair, said so in replies.

## Amendment: idb lists the control on top first (2026-12-25, backlog A245)

### Context

The lab's `nested-controls` is the iOS twin of `views-nested`: a 300x64 target with a 100x40 control at its centre, in
SwiftUI and UIKit. The owner's run on iOS 27.0 (docs/truth/live-records/ios-measure/a245) tapped each centre:

| The control | Fired | WebDriverAgent lists it | idb lists it |
| --- | --- | --- | --- |
| a button in the target, both kits | the control | not at all | not at all |
| a button drawn over it, SwiftUI | the control | after the target | right BEFORE the target |
| the same, UIKit | the control | after the target | after the target |
| a view with a tap gesture over it, SwiftUI | the control | after, no role of a control | right BEFORE the target, no role of a control |
| the same, UIKit | the control | after, no role of a control | after, no role of a control |
| a button beneath the target, SwiftUI | the target | after the target | after the target |
| the same, UIKit | the target | after, not visible | after the target |

By averi's rules over the recorded idb tree, the tap on a SwiftUI target was then a plain `Tapped`, and a tap on the
button on top was refused as "under" the target, "drawn over it".

### Decision

1. **The tap names the control** (draw-order.ts#Exposure.centreControl): in idb's flat list a control listed before the
   one it lies whole on, though it starts lower (reading-order.ts#controlBeneath), and holding its centre. The tap stays
   at the centre: "either may have taken the tap; to press the target itself, tap x/y clear of that", as of any control
   in the target (the A236 amendment).
2. **Only where nothing else stands between the two** in the list but what lies on the same target, and the one beneath
   is not the screen's size.
3. **No cover, no order and no tap point changes**: a card or a toast listed right after a control it hides gives the
   same list, so the list does not tell which is on top.
4. **iOS never says "the tap went to that"**: neither source marks what takes a tap, and WebDriverAgent lists the control
   on top and the one beneath in the same order.

Rejected:

- **Reading the pair as told, the first listed on top**: a tap on a control under a toast then pressed the toast with a
  plain `Tapped`, and as a cover the control kept `scroll_until` from ever stopping on its card.
- **Calling the order not told where the control itself is tapped**: that remedy advises no scroll, so `scroll_until`
  gave up on a row under a toast which one swipe clears.

### Residuals

- **A control on top is still refused under idb**, as "drawn over" by the target, where nothing but the target covers it:
  a false refusal, the safe direction. Tap it by coordinates, or use `treeSource: wda`. No screenshot can tell the pair:
  the control has no part of its own beside the overlap (verify/eyes.ts#judgeOrder).
- **A tap on a toast names the control it hides**, "either may have taken the tap": the same list.
- **A button in a button** is in neither tree: the reply is a plain `Tapped`, and the inner one fires.
- **A tap gesture with no role of a control** keeps the reply plain where it is no cover: it is listed as a label is.
- **A control beneath the target** is said to be "drawn over it" where it is listed after, in both sources. The tap moves
  to a clear part and fires the target all the same.
- **Equal tops, a target pinned at the list's bottom, a control on a control on a third**: as before this amendment.
- Measured in one cell, on iOS 27.0; React Native is not.
