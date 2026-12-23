# 19. A WDA hidden subtree is no cover, and a cell's parked content lies at its cell

Status: accepted, 2026-10-14 (owner decisions on the round-14 device check's triage: Q-C (b), the hidden-subtree rule
in the form the captures support, with the presented-surface guard and the `hidden` flag printed by `ui_snapshot`; Q-E
(a), the parked off-screen cell content fixed alongside it). Narrowed the same day on the slice's review: a hidden
subtree's root is no structural wrapper (owner decision); a parked element needs the measured scroll-view shape; a
hidden node excused at a target's centre is still listed in `Exposure.centreExcused`.
Amended 2026-10-15 (owner decisions Q1 and Q3 on the round-20 architecture review, with ADR 0018's amendment "the
presented layer is the source's fact"): the parser reads a whole layer's flags to mark a presented screen, never one
node's and never a target's; Decision 1's guard is the shape fallback's, asked only of a tree whose source did not
judge presented layers; residual 3 closed for WDA (see "Amendment: the presented layer is the source's fact" below).
Amended 2026-10-18 (round 7, task A2, orchestrator's decision under the owner's delegation: "widen the parked rule to
the scrolled case, as narrowly as the evidence allows"): Decision 2's scroll-view shape is the PARKED FRAME, inside the
scroll view at rest or wholly above it at its left edge once it has scrolled (see "Amendment: the parked frame of a
scrolled table" below).
Amended 2026-12-23 (backlog A230): of a target and a childless frame listed beside it, WDA's visibility tells a cover from
a wrapper — see "Amendment: a sibling frame's visibility and the target's" below. Decision 1's "a target's own flags are
never read" holds everywhere else.

## Context

Two WDA bugs had the same root: WebDriverAgent keeps nodes in `/source` that are not where it says they are, and until
now the parser read `isVisible` for one purpose only (is a `Keyboard` on screen, `adapters/wda-source.ts#keyboardMarks`).

- docs/bugs/2026-10-13-ios-wda-hidden-host-tab-bar-covers-a-pushed-screens-rows.md: on mp-native's SWIFT form, a
  SwiftUI screen pushed over the tab host, WDA lists the host's tab bar AFTER the form at `69…266,711` (the shown bar
  is at y 755), and no tab bar is on screen. Draw order read the four `nav.tab_*` buttons and their icons as drawn
  over the rows beneath: a tap on `payee_country_select` was moved to a 45x50 strip, a colour assert failed closed
  naming `Dashboard/icon-browsers` on pixels idb measures clean, and `fully: true` spent a stroke moving a row off a
  phantom.
- docs/bugs/2026-10-09-wda-offscreen-cell-text-parked-at-sheet-origin-reads-visible.md: on Contacts' New Contact sheet
  (UIKit), every cell below the fold lists its content at a PARKED frame inside the viewport — `StaticText 'add
  instant message' 0,62 286x22`, its `Insert` button `0,62 26x26` — while the cell itself lies at `20,1306 362x52`.
  `scroll_until … fully: true` on such a label answered "fully visible after 0 swipes", and a tap was reported
  `Tapped` at (143,73), the sheet's grabber strip, with the row still below the fold.

The round-14 device check captured six raw `/source?format=json` trees (`run14-ios/D-*.json`, WDA 16.1.7, iPhone 17
simulator, iOS 27.0) with `isVisible` and `isAccessible` on every node, as the strings `"0"`/`"1"`. Four are committed
unedited as `tests/fixtures/wda-capture-*.json`:

| node | isVisible | isAccessible | subtree |
|---|---|---|---|
| `nav.tab_*` buttons, SWIFT form pushed, y 711 | 0 | 0 | each holds an `Image` (same rect), `isVisible 0`, **`isAccessible 1`** |
| `nav.tab_*` buttons, Account Detail, bar shown, y 755 | 1 | 1 | — |
| the tab-bar host `Other 0,0 402x874` | 0 | 0 in **both** states | its content child is `isVisible 1` |
| `forgot_overlay` (RN modal dim, an ADR 0018 surface) | 1 | 0 | leaf |
| the New Contact sheet layer and its `Table 0,62 402x812`, discard popover up | **0** | **0** | its cells `isAccessible 1` |
| a cell below the fold, `add instant message` | 0 | 1 | its content parked at `0,62 …`, `isVisible 0` |

## Decision 1: the hidden subtree (Q-C (b), narrowed to non-wrapper roots)

> In a WDA tree, a node roots a **hidden subtree** when it is of no structural role (not a wrapper: WDA's `Other`,
> `Cell`, `Window`, `Application` and every unmapped type are `container`/`other`, `STRUCTURAL_ROLES`), is
> `isVisible="0"` and `isAccessible="0"`, and every node of its subtree is `isVisible="0"`. A descendant's
> `isAccessible` is not consulted. Every node of a hidden subtree is no cover in draw order's `target` column (the tap,
> `scroll_until`'s standing, the pixel assert's covers, the dismissal picker), **except** a node that is the surface of
> a screen presented over the target's (`presentedSurface`, ADR 0018), which covers as before. A target's own flags
> are never read.

- The parser (`wda-source.ts#hiddenRoots`, one bottom-up pass beside `keyboardMarks`) finds the roots, and `toUiNode`
  sets `UiNode.hidden: true` on every node of each such subtree. idb and Android trees never carry it.
- Draw order (`draw-order.ts#NOT_DRAWN`, the `hidden` row) excuses such a node in the `target` column unless
  `presentedSurface` names it — the mirror of `givesWay`. Excused, it is listed in `Exposure.centreExcused` when it
  holds the target's centre, as every excused node is, so the dismissal picker still refuses a candidate whose centre
  a hidden control holds: WDA's `isVisible="0"` is no proof a node takes no touch. The `drawnOver` column (the stroke
  box) is unchanged: no measurement asked it.
- `ui_snapshot` prints the flag (`"hidden": true`) on every node of the subtree, so later device trees carry it and the
  differential harness, whose corpus is `ui_snapshot` output, can sweep the rule; a filtered snapshot shows it on each
  match.

Why this form and not the owner's first one, "a subtree wholly `0/0` is no cover" (Q-C (a)): the tab buttons' icon
Images are `isAccessible "1"`, so the literal rule drops nothing on the SWIFT form and the Image goes on covering the
row beneath. Asking `isAccessible` of the root only fixes that. Why every descendant's `isVisible` and not the root's
alone: the tab host is `0/0` in both states, with visible content.

Why no wrapper root (the review's finding, the owner's decision): WDA's flags do not say what is drawn. The SWIFT
form's `payee_name_input` row, `Other 24,801 354x52`, was taken for drawn — under CONTINUE — and WDA reports it `0/0`
with an all-invisible subtree. (Corrected 2026-10-14: it is not drawn. It lies below its form's `ScrollView 0,0
402x780`, which clips it; only its top 23 pt lie under CONTINUE, and the capture shows the bare background from 824
down. WDA's `0` was truthful there. The rule below stands: a wrapper's flags still do not say what it holds, and the
undrawn row is now judged by its drawn frame, ADR 0010's "Amendment: the drawn frame".) As a root (the rule as first written) it took its label and its text field (each
`isAccessible "1"`) with it; with the `centreExcused` filter first shipped beside it, the label "Payee’s name" became a
dismissal candidate whose tap would focus the field. `isAccessible` on the root does not tell drawn from undrawn — the
payee row is `0/0` — so the narrowing asks what the node is: a control, an image or a text is one thing on screen,
which WDA either shows or not; a wrapper is a region whose flags say nothing of what it holds. The measured motivating
case keeps working: the tab buttons are `Button`s.

Why the guard: with the discard popover up, WDA marks the New Contact sheet layer `0/0`, its form `Table` included —
the Table (a scroll view, no wrapper) roots a hidden subtree. That Table is the presented sheet over the contacts list
(ADR 0018). Unguarded, the rule would stop it covering the list's rows; on that capture the popover's own dim still
covers them, but a sheet so marked over a list with no second dim would let a tap through (pinned on a synthetic tree
in tests/ui-tree/draw-order-hidden.test.ts).

## Amendment: the presented layer is the source's fact (2026-10-15)

Owner decisions Q1 and Q3 on the round-20 architecture review; ADR 0018's amendment of the same name is the decision,
this one what it changes here. Residual 3 below is a measured platform fact, not a misreading: UIKit's modal
presentation hides the presenting screen from accessibility, and where idb and uiautomator drop that screen from the
tree, WDA lists it whole with every node `isVisible="0"`. The parser now reads that fact once, for the LAYER
(`adapters/wda-source.ts#presentedScreen`): a Window's first screen-sized layer with visible content on the screen,
laid after screen-sized content layers of the same Window every node of which reads `isVisible="0"`, is marked
presented (`UiNode.presentation` `screen`) — or, in the app's Window with no content layer after them, its first
screen-sized layer with no content whose frames below it show on the screen (since 2026-10-16: ADR 0018's "Amendment:
a presented layer of only empty frames"); draw order covers the screen beneath through it (ADR 0018).

- **What it reads, and what it never reads.** A whole layer's flags AND a visible later layer beside it — the two
  together, corroboration, never one flag alone. Never one node's flag (residual 2: `isVisible` alone is no geometric
  truth — Account Detail's search icon reads `0` on screen), and never the target's own: Decision 1's "a target's
  own flags are never read" stays true, and a target beneath a sheet is judged covered because its LAYER is beneath a
  marked one, not because it reads `0`. Measured over the 59 raw WDA payloads of the differential corpus: a mark on
  exactly the 28 with a presented screen, none on the 31 without (Safari's capsule layer over a visible web layer,
  Settings, the pushed SWIFT form, Account Detail, MyPort, the Contacts list, a dismissed country sheet).
- **Decision 1's guard.** "Except a node that is the surface of a screen presented over the target's
  (`presentedSurface`)" now holds only on a tree whose source did not judge presented layers (no
  `UiNode.presentationsJudged` on its root — for `hidden`, which only a flagged payload sets, a snapshot printed before
  the marks): there the surface is the shape fallback's (`presentedSurface`; since 2026-10-16 in
  `presentation.ts#byShape`, named `inferred` by `presentation.ts#PresentedOver`). On a judged tree no hidden node is
  excepted. The guard's reason — the sheet's `Table`, `0/0` under the discard popover,
  must still cover the list beneath — holds by the mark instead: a marked layer covers the screen beneath through its
  own cover, which no row excuses, whatever its hidden nodes. Reading the marks in the guard (a hidden node of a marked
  layer covering as before) was measured and not taken: 36 replies on the three expanded country-sheet trees, wording
  only, each naming a hidden child where its visible control lies — `text "Kosovo" (42,67 55x21)`, WDA-hidden, for the
  row's `button "Kosovo" (24,55 354x45)` — so it waits on a naming rule (residual 6).

## Decision 2: parked cell content (Q-E (a), narrowed to the measured shape)

> In a WDA tree, an element with `isVisible="0"` is PARKED, and placed at its nearest `Cell` ancestor's rect, when its
> rect shares no area with that cell's, shares area with the scroll view the cell lies in (the cell's nearest `Table`,
> `CollectionView` or `ScrollView` ancestor), and the cell shares no area with that scroll view. (Each rect of area;
> an edge in common is no shared area.)

- Implemented in the parser (`wda-source.ts#parkedIn`), before the role map, so every reader above sees the placed
  rect: a tap on Contacts' `add instant message` below the fold is refused off screen with "scroll_until it first",
  `scroll_until` strokes toward it (and stops once the cell shows: the next read has the content laid out at its real
  rect), a pixel assert reads "element rect is outside the screenshot", and a visibility assert reads it where its row
  is. (Since 2026-10-14 the pixel assert's own standing says it first, "nothing of the element lies on the screen …",
  and beneath a presented screen — Contacts' discard popover — the tap and the pixel assert say "close it first": ADR
  0018's amendment "presented judged of the node".)
- **The scroll view's shape** (the review's finding): the cell is not laid out — wholly outside the scroll view it lies
  in — and the element sits inside that scroll view, at its parked frame. As first written ("outside its cell" alone),
  content scrolled out SIDEWAYS read as parked: a carousel row's third chip at x 410, past its own horizontal
  scroller, was moved onto the row's cell at `0,300`, tapped there, and covered the two chips beside it. Every one of
  the 82 parked elements of the two Contacts captures (41 each) has the shape. The scroll view is the CELL's — the one
  that decides whether the cell is laid out — not the element's own nearest: a below-the-fold cell holding a scroller
  of its own (a row of chips) parks that scroller's content all the same. Pinned as negatives: the carousel's chip,
  a collection view's card past its edge (a cell nested in a row's cell), and an on-screen cell's badge hung off its
  edge — each keeps its rect.
- **Placed at the cell, not marked off screen.** A zero rect (what idb gives an unlaid node) would read "no area": the
  wait's zero-area hint, and a `scroll_until` that never finds it on screen. A flag would need every reader taught it.
  The cell's rect is where the content will be, to within the cell.
- **Every element of the cell, not its text only.** The `Insert` button and its image sit at the same parked `0,62`;
  a tap on them would press the same strip.
- **A `Cell` only** (WDA's type: the role map makes it a `container`, like every `Other`). The shape was measured in a
  UIKit table's cells. An RN or SwiftUI view whose child lies outside it is no cell, and its child stays where WDA
  reports it.
- **`isVisible="0"` too.** A child drawn outside its cell is drawn where it says; on screen, a laid-out cell's content
  lies inside it (`add phone` and its button).

## Amendment: the parked frame of a scrolled table (2026-10-18)

docs/bugs/2026-10-18-lab-ios-wda-scrolled-tables-parked-row-text-reads-above-the-screen.md (lab note LV6). Decision 2
reads, since this amendment:

> In a WDA tree, an element with `isVisible="0"` is PARKED, and placed at its nearest `Cell` ancestor's rect, when its
> rect shares no area with that cell's, lies at the PARKED FRAME of the scroll view the cell lies in, and the cell shares
> no area with that scroll view. An element lies at the parked frame when it shares area with the scroll view (at
> rest), or lies wholly above it at its left edge — its x the scroll view's, its bottom at or above the view's top
> (scrolled).

- **What was measured.** WDA parks an unlaid cell's content at the scroll view's CONTENT ORIGIN, the element's size:
  the view's top-left moved up by its offset. The lab's `sheet-long-list` (a UITableView of 40 rows of 64 pt in a large
  sheet, `Table 0,62 402x812`; iPhone 17 simulator, iOS 27.0, WDA 16.1.7), three raw reads: at offset 0 every
  below-the-fold row's text and wrappers at `0,62 402x64` (81 elements); after 273 pt at `0,-212 402x65` (72, Row 30's
  text there, its cell at `0,1708`); after 522 pt at `0,-460 402x64` (75). Each parked frame is Row 0's own place. At
  rest the frame lies inside the view — Decision 2's shape held, and the golden captures (each cell at launch) never
  showed the defect; scrolled, it lies above the screen, shared no area with the view, and was taken at face value:
  `scroll_until text:"Row 30"` down read the row above the screen after its first stroke and turned up three times
  until its budget ran out, in every live run.
- **Why this narrow.** The scroll-view shape was added against content scrolled out sideways read as parked (a
  carousel's chip past its scroller, a collection view's card past its edge); those negatives, and a badge hung off an
  on-screen cell, are SYNTHETIC trees (tests/adapters/wda-source-visibility.test.ts), and they still hold. No real
  capture pins the shape: the lab's carousel holds no `Cell`, so the rule never asks it. Above the view only the
  content origin's column is taken — the left edge, which every measured parked frame shares with its view (Contacts'
  `0,62` on its `Table 0,62`; the lab's `0,…` on its `Table 0,62`) — pinned by synthetic elements too: an unlaid
  cell's element above the view off its left edge, beside the view or below it keeps its rect. At rest nothing
  changes: Contacts' two scroll-bar indicators, parked inside the view but not at its origin (`297,62 30x22`,
  `0,70 330x11`), are placed as before.
- **The sweep.** Over every raw `/source` payload in tests/fixtures (`wda-*.json`, 19) the parser moves exactly the
  parked elements: the two Contacts sheets 41 and 41, the long list at rest 81, scrolled 72 and 75, and nothing
  elsewhere. Of the 14 that move nothing only the lab's `form-picker` holds cells (15, every one on screen: a real
  on-screen-cells negative); the other 13 hold no `Cell`, so `parkedIn` returns before any shape is asked — they
  guard only that no content outside a cell moves. The golden harness (at e856afc 1344 checks, at 461d6fd 1350, the
  truth corpus captured at launch) gives byte-identical replies before and after.
- **Not taken, unmeasured:** a horizontally scrolled view's parked frame (moved left, not up), and a scroll view
  whose content is inset from its left edge (its parked frame, if WDA parks there, would sit off that edge and keep
  its rect above the view).

## Measured

Tests (red first, each mutation-checked; 18 mutants, all killed — among them the rule without the guard, the literal
rule, `isVisible` alone, a wrapper allowed to root (the rule as first shipped), only `Other` excluded, the
`centreExcused` filter, the parked rule without the scroll-view shape (as first shipped), with the element's own
scroll view, on text only, on any parent, with a zero rect): `tests/adapters/wda-source-visibility.test.ts`,
`tests/ui-tree/draw-order-hidden.test.ts`, `tests/interact/parked-cell-content.test.ts`.

- SWIFT form pushed: the "Standard" value under the phantom Home icon is clear (tap at its centre, unmoved; before,
  refused: "only a 71x7 part of it shows"), and no row is covered by a tab button or icon. `payee_name_input`, its
  label and its text field are not hidden, and the label stays no dismissal candidate (its text field holds its
  centre).
- Contacts New Contact under the discard popover: the sheet's `Table` stays a cover, and a presented surface, of the
  list's rows; the sheet's own accessible controls (close, Done) are not hidden and cover as before.
- Account Detail with the bar shown: nothing is dropped — every node's covers, presented surfaces and tap equal those
  of the same tree with the flag stripped. 98 of its 203 nodes are hidden: 94 off screen or of no area (the second
  account card off to the right, the transaction rows below the fold, each a `Button` root), and on screen the search
  field's icon `34,81 20x20`, the second card's header button at `378,138` (a 24-pt sliver), the screen's full-screen
  `Toolbar` and the frame inside it.
- Hidden nodes per raw capture (of all nodes): Account Detail 98/203, SWIFT form 26/138, Fees sheet 128/185,
  Finportal forgot 137/179, Contacts sheet 144/321, discard popover 236/363. The large counts are whole screens beneath
  a presented one, each rooted at that screen's scroll view (residual 3).

**The sweep's limit.** The differential harness's corpus is normalized `ui_snapshot` output, built through the old
parser; it carries no visibility flags, so it shows 0 diffs by construction for both rules and proves nothing about
them. Only eight raw trees carry the flags: the six D captures and two older fixtures (`wda-source-rn-myport`,
`wda-source-skeleton-login`; the five MyPort fixtures carry `isVisible` only). A raw-tree differential over those
eight — each parsed by each side's own parser, tap (`judgeTap(…).aim()`) and pixel (`overElement`) on every node,
with and without the 62-pt status band and a keyboard band (5 572 taps, 5 572 pixel judgements) — against e1384aa:

| tree | taps changed | pixel changed | what |
|---|---|---|---|
| SWIFT form pushed | 6 | 34 | "Standard" refused → tapped (4); the Priority row, "PAYMENT DETAILS", "Standard" and screen frames: pixel refused → measured; the form's scroll container: moved tap, larger piece (2) |
| Contacts sheet | 172 | 127 | 41 parked nodes: refused under a parked text or tapped at `0,62` → refused off screen (164 taps), pixel → off screen (120); the sheet's `Poster` image at `0,62`, no longer under parked texts: refused → tapped (4 taps, 4 pixel); the frame `0,0 402x156` and one above the screen: same verdict, another cover named (4 taps, 3 pixel) |
| discard popover | 256 | 193 | 41 parked nodes as above (164 taps, 124 pixel); screen-sized frames as targets: same verdict, the named cover becomes the guarded `Table` (92 taps, 69 pixel) |
| Finportal forgot | 8 | 0 | two full-screen frames as targets: same verdict (moved), a larger uncovered piece |
| Fees sheet, Account Detail, `wda-source-rn-myport`, `wda-source-skeleton-login` | 0 | 0 | — |

No target that was tapped is refused now but the parked ones (refused off screen), and no presented surface of a
target on screen was lost.

## Amendment: a sibling frame's visibility and the target's (2026-12-23, backlog A230)

React Native lists a View's content beside it (ADR 0015's A230 amendment), so a wrapper of the target and a cover over it
can have the same two frames. Measured on the lab's rn-wrapper (docs/truth/live-records/ios-measure/a230/), with
`isVisible` and `isAccessible`:

| variant | the frame beside the target | reaches beyond the target by | the target |
| --- | --- | --- | --- |
| K, V, I: a real cover | visible, not accessible | 6 pt | not visible, accessible |
| O: a wrapper that starts inside its content | not visible, not accessible | lies in it | visible, accessible |
| `O.slot` asked for itself, under its content O | visible, accessible | 4 pt | not visible, not accessible |

> In a nested run in reading order, a childless structural frame and a sibling target:
> - a VISIBLE frame that holds the target whole and reaches beyond it HIDES it, when the target is NOT VISIBLE and is an
>   accessibility element: a cover, its order untold;
> - a frame with no label that is NOT VISIBLE and lies whole in the VISIBLE target draws nothing over it: no cover.
>
> Each only where nothing else explains the flag that is `0`. Else, and where the flags are alike or not said, the rule
> says nothing and the shapes judge as before. (`src/ui-tree/frame-shown.ts`)

- **Two nodes' flags that disagree, never one.** Residual 2 stands: `isVisible="0"` alone is no geometric truth.
- **A frame with a label or a value of its own is content**, a banner say, never a wrapper: not excused, whatever hides
  it.
- **What else explains the flag**: other visible nodes of the run — for the target also the keyboard and nodes past the
  run that draw there — when together they lie over ALL of the node, to within the 2 pt that React Native's frames round
  by (`listed-beside.ts#ROUNDING`). A target may be filled by its own button or image, and a frame may be a
  cover filled by its own content. A node over the centre alone explains nothing: `H.slot`'s centre lies under H, and WDA
  calls it visible. For the target, so does its centre lying off the screen or past a scroll view that holds it.
- **Why the target must be an accessibility element.** React Native nests the content of an `accessible` View (ADR 0015's
  A230 amendment), so nothing listed beside one is its content. A plain View's content is: O lies over `O.slot` just as
  K's cover lies over K. So do the field wrappers of myport's login, `0` around fields that show.
- **A frame of the target's own size**, to within the same 2 pt, is not judged: every measured cover reaches 6 pt beyond
  its target.
- **No screenshot lifts it.** Held whole by its cover, the target shows no band beside it to be known by, so none is
  taken (`src/ui-tree/eyes.ts#pairQuestion`); the refusal says to look at one.
- **A moved tap keeps off such a frame, whatever explains the flag** (`Exposure.aimedClearOf`): a button past the run over
  K's centre does not send the tap to another part of K.
- **`ui_snapshot` does not print the flags** (`UiNode.sourceVisible`, `UiNode.sourceAccessible`), so a tree replayed from
  its output has none, and neither half applies there.

Rejected: reading the flag of any node, or of the target alone — the captures above that show it `0` for a drawn node.

Residuals, each judged as with no flags, so a cover there still reads clear: a plain View under a cover; a cover of
the target's size to within 2 pt; a cover with content of its own listed over all of the target. So does an unlabelled
frame that draws something, lying in the target, when what hides it is past the run or not listed: it is taken for a
wrapper. And a hidden accessible target, a button or a text too, in a visible frame that reaches beyond it, with nothing
listed to explain the flag, is refused naming the frame: that is K itself. Where the frame is its wrapper and something
WDA does not list hides it, the refusal is right and the name is not. No lab cell has any of these but K's.

## Residuals accepted

1. **Only eight raw trees.** Every claim above rests on them; the flag in `ui_snapshot` is how later device checks
   grow the evidence. Unmeasured: a pushed screen scrolled so a row lies in the phantom tab band, a medium sheet, a
   SwiftUI menu.
2. **A drawn node WDA reports `0/0` with an invisible subtree.** The SWIFT form's `payee_name_input` row was cited as
   one, drawn under CONTINUE. Corrected 2026-10-14: it is clipped by its form's `ScrollView` (it lies below 780), so it
   is not drawn, and WDA's `0` was truthful; the standing's drawn frame now refuses it (ADR 0010, "Amendment: the drawn
   frame"). As a wrapper it roots nothing, and its accessible label and text field stay as they were. The residual
   itself stands, unmeasured on a drawn node: `isVisible="0"` may mean occluded rather than undrawn. A CONTROL, image or text so reported
   while drawn would still read as no cover (a false "clear"); none was seen among the D captures' on-screen
   controls, and the four on Account Detail (the search icon, a card's sliver, the screen's `Toolbar`) cover nothing
   there either way. The search icon (`Image Dashboard/icon-search 34,81 20x20`, `0/0`, no children) is most likely a
   drawn image WDA reports hidden — the one shape of this residual the captures show — and it covers nothing.
3. **The screen beneath a presented one.** WDA reports a screen occluded by a modal or a sheet `0/0` from its scroll
   view down — Finportal's login `ScrollView` under the RN modal (135 nodes), the SWIFT form's under the Fees sheet
   (122), the Contacts list under the New Contact sheet (95), and, under the discard popover, the sheet's form `Table`
   too (121) — and the scroll view, no wrapper, roots a hidden subtree; so does a full-screen `Toolbar`, no wrapper
   either, that holds part of the occluded screen's chrome (on `D-contacts-sheet` a `Toolbar 0,0 402x874`, `0/0`,
   wraps the Contacts list's search bar, `SearchField 'Search' 28,808 286x28`): the occluded screen's own content and
   chrome cover none of its targets. A target there is still covered by the presented screen's surface (kept by the
   guard), so the measured verdicts hold; but a presented screen whose surface `presentedSurface` does not name (a
   medium sheet under 90 % of the screen, an RN modal whose dimming view is a wrapper with children — ADR 0018
   residual 2) leaves such a target read as clear where its own screen's chrome lay over it. Measured on the payee
   row's lesson: WDA's flags say "occluded", which the rule takes for "not drawn". An ALERT is no longer such a
   screen (2026-10-15, ADR 0018 "Amendment: a layer holding an alert"): the SwiftUI exit alert over the SWIFT form
   has a bare dim `presentedSurface` does not name, and its form's targets read clear (a tap reported done); the
   parser now marks the `Alert` (`UiNode.presentation`), whose layer covers the whole screen beneath it. The
   target's own flag is still never read.
   **Closed for WDA** (2026-10-15, "Amendment: the presented layer is the source's fact" above), within the flags
   rule's reach: the occluded screen's flags are now the evidence that marks the layer over it, so a presented screen
   laid as a screen-sized layer of the same Window as the screen beneath, which WDA reports wholly `0`, covers that
   screen's targets through the marked layer, whatever its surface's shape — the half sheet, the RN modal and the
   action sheet included. Stands for a presented screen in a LATER Window (the rule is per Window; none measured —
   ADR 0018's residual 3, though a typed layer in any Window is marked), for a presented layer under
   `SCREEN_SIZED_FRACTION` of its Window (the rule walks past it), for a tree whose source did not judge (a snapshot
   printed before the marks), and for a presentation WDA's flags do not show so (a beneath not wholly `0`:
   mid-animation or a non-modal sheet, unmeasured — ADR 0018's risks).
4. **A parked element that meets its cell's rect** (a cell parked near the sheet's origin) keeps its parked frame.
   Measured 2026-10-18: after 273 pt the lab's Target R (row 1), its cell at `0,-148 402x65`, its text parked at
   `0,-212 402x65` — 65-pt frames 64 apart share a point's strip, so it stays at the parked frame; both lie above the
   screen, and the next read lays it out or parks it again.
5. **Content parked in a container that is not a `Cell`, or in a cell no scroll view holds** (a SwiftUI `List` row
   was not measured) is not placed.
6. **A hidden node of a marked presented layer is never named** (2026-10-15, the amendment above). On a judged tree
   every node of a hidden subtree stays excused, inside a marked `screen` layer too: verdicts do not depend on it (the
   layer covers through its own cover), but a hidden node is never the cover named at a point. Naming such nodes needs
   a rule first, so a hidden child does not out-name its visible control.

## Bug notes

- docs/bugs/2026-10-13-ios-wda-hidden-host-tab-bar-covers-a-pushed-screens-rows.md
- docs/bugs/2026-10-09-wda-offscreen-cell-text-parked-at-sheet-origin-reads-visible.md
