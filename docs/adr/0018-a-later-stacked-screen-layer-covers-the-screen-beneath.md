# 18. A later stacked screen layer covers the screen beneath it

Status: accepted, 2026-10-13 (owner decision Q1 (a) on the round-12 device check's triage; accepted on the condition
that the differential harness's diff is clean and explainable; narrowed the same day to option (a) — only surfaces that
draw their whole rect — after the review of the slice found Safari's measured pass-through layer refused; the owner
confirmed option (a) and its residual 2, the RN modal whose dimming view is a wrapper with children, 2026-10-13).
Amended 2026-10-14 (owner decision Q5 (a) on the round-13 device check): a screen-filling structural leaf of a presented
layer is its surface labelled or not (see "Amendment: a labelled dim" below). Amended again 2026-10-14 (owner decision
Q-A (a) on the round-14 device check): no stroke is sent that would touch down on a presented screen, for a target in
the tree wherever it lies (see "Amendment: no stroke onto a presented screen" below; residual 6 narrowed to a target not
yet in the tree). Amended again 2026-10-14 (owner decision on the architecture review of rounds 13–15): the tap under
the status bar beneath a presented screen gives the presented screen's remedy (residual 8). Amended again 2026-10-14
(owner decisions Q1 (a) and Q2 (a) on the round-16 device check): the presented fact is judged of the target node
itself, geometry-free, so a target wholly off the screen or wholly inside the status band beneath a presented screen is
told "close it first" by every verb (see "Amendment: presented judged of the node" below); the pixel assert judges an
element nothing of which it reads lies on the screen off the screen, and a colour assert's region is clipped to the
screen before it is inset (the same amendment); an app-drawn strip with no node at a list's bottom is residual 10; an
undimmed partial sheet, where `scroll_until` strokes while the tap says close it first, residual 11. Supersedes, in one
part, ADR 0016's note that a screen-sized dimming node holding the title whole is excused (see "What changes" below).
Amended again 2026-10-15 (owner decisions Q1 (D), Q2 and Q3 on the round-18 device check): a layer holding an alert is
presented over the whole screen beneath it by the adapter's mark, not by shape (see "Amendment: a layer holding an
alert" below; residual 8 amended). Amended again 2026-10-15 (owner decisions Q1–Q6 on the round-20 architecture
review): the presented layer is the tree source's fact — the WDA parser marks it, by type or by its visibility flags,
and a marked layer covers what lies outside it through the whole screen; the Decision's conditions and the amendment
"a labelled dim" are the fallback for a tree whose source did not judge presented layers; residuals 1, 2, 5 (iOS),
6, 8 and 11 closed for WDA, 7 partly (a layer of only empty frames stands), 3, 4, 9 and 10 stand, 12–16 added (see
"Amendment: the presented layer is the source's fact" below). Amended again 2026-10-16 (round 5 of phase 3, the lab
finding L3): in the app's Window, a layer of only empty frames whose frames show on the screen, after the wholly
invisible screen beneath, is the presented one when no content layer follows — residual 7 closed for WDA for that
shape, standing for a bare frame and the rest (see "Amendment: a presented layer of only empty frames" below).
Amended again 2026-10-16 (round 5 of phase 3, architecture step A2): where the rules live — the one reader of the
marks and the shape fallback are adapters of one presentation module, `ui-tree/presentation.ts`; no decision changes
(see "Amendment: one presentation module" below; the code pointers of the earlier sections name the new places).
Amended again 2026-10-18 (round 6, the lab finding L1): uiautomator's tree carries a root mark of its own, "the dump
lists the active window only" (`UiNode.activeWindowOnly`), which picks the uiautomator adapter; its parser marks that
one window presented when the dump shows it is (`dialog`, `screen`), and a target the tree cannot list beneath it gets
"close it first" from the tap's wait and `scroll_until`'s stop, no gesture sent — residual 6 closed on Android for such a
window (see "Amendment: Android's presented window" below). Amended again 2026-10-18 (owner decision on round 6's open
points): residuals 18 and 19 accepted, with an honest hint on the uiautomator not-founds of the tap's and fill's wait
("… to appear") and of `scroll_until` ("element never appeared in the tree") that the presented window's words do not
claim — the tree lists only the active window: if a sheet or a dialog is open over the screen, close it first
(decision 5 of the same amendment). Not the asserts' "not found within …", nor a flow's `wait:` timeouts.
Amended again 2026-10-19 (round 7, A5; iOS point 4 of the round-6 device check): idb's flat list holding UIKit's
dismiss region over the whole screen is a presented layer listed alone, and a stroke that changed the screen stops
`scroll_until` — residual 6 closed on idb for the medium sheet, and its cost elsewhere turned from a claimed stop into
a loud one (see "Amendment: idb's presented layer" below). Amended again 2026-10-22 (round 16, open-bugs #9): on idb's
flat list, a content-up stroke for a target never seen is a FEELER — short and slow — until a stroke of the call has
moved the tree, so the large sheet idb shows no sign of springs back instead of being dismissed; the unmoved stop
there says what idb does not list (see the same amendment's Decision 3). Amended again 2026-10-23 (round 1023, NI1):
on idb's flat list a read that lists no identifier on any element is a fact of its own (`noIdListed`, beside
`containerId` — renamed `idUnlisted` — in decision 5's precedence), both say every reason idb gives, and every reply that says a target is not in the tree says idb's dialect —
the tap's and fill's wait, an optional step's skip and every assert's not-found included (see "Amendment: an idb read
that lists no identifier" below; residual 20). Amended again 2026-10-24 (round 1023b, open-bugs #17): on a miss, the
uiautomator root the parser left unmarked is typed by the window manager's word on the focused window — a Dialog's
window at the root's bounds is presented, the activity's own window alone drops the active-window hint (see
"Amendment: Android's window by the window manager's word" below; residual 19 closed for such windows, residual 18
narrowed). Amended again 2026-10-31 (performance backlog D20): on idb's flat list every full `scroll_until` stroke is
PACED at 349 pt/s, so a SwiftUI List no longer flings past every row the read before listed and Decision 2's
changed-screen stop no longer fires on a list that only scrolled; the scroll's two limits now reach less under idb
(estimated; see "Amendment: idb's presented layer", Decision 4). Amended again 2026-11-02 (D32: residual 21 numbers the
tap's wait beneath a layer idb shows no sign of, which the amendments "idb's presented layer" and "an idb read that
lists no identifier" left unnumbered; no behaviour changes). Amended again 2026-11-02 (D32: on idb the tap's and fill's
not-found names the soft keyboard where its keys are read up by shape — see the amendment "the soft keyboard on idb's
tap and fill miss" below; residual 20 narrowed for those waits). Amended again 2026-11-12 (backlog A38a, from Gate C
on main 8e60cb2b): idb's flat list marks an unlabelled, id-less element over the whole screen, not listed first, a
`backdrop` that covers what the list lists AFTER it — residual 9 closed on idb for the unhidden backdrop (see
"Amendment: idb's backdrop" below). Amended again 2026-12-02 (backlog A102): scroll_until's CallWindow asks once more a
word that marked nothing of its read, then keeps it (Decision 3). Amended again 2026-12-02 (backlog A115): a window is
told from another by what it lays outside its scroll views, not by its root bounds alone, so a full-screen dialog
that opens or closes mid-scroll at the screen's very bounds is asked again (Decision 3). Amended again 2026-12-02
(backlog A128): `anotherScreen` leaves out an id on a screen frame, so uiautomator's decor `content`, on every Android
read, no longer keeps every two reads one screen (see "Amendment: a screen frame's id names no screen" below;
residual 22). Amended again 2026-12-02 (backlog A136): residual 22 is measured live — the lab's screen-change cells
and their dump pairs (docs/truth/live-records/android-changed-a136-1…3.json) show a replaced screen said changed edge
to edge and in a centred dialog, and not under the ActionBar — and restated for any window whose reads list a decor
id of its own (no behaviour changes). Amended again 2026-12-02 (backlog A136, its second slice): every `android:id/`
id is left out of a read's own ids, so a screen replaced under the framework ActionBar, or in a window that lists its
system-bar backgrounds (read from dumps), is told changed (see "Amendment: a framework id names no screen" below; residual 22
rewritten). Amended again 2026-12-03 (backlog A139): AppCompat's sub-decor ids, which dump in the app's package, are
left out of a read's own ids as the platform's are, so a screen replaced under AppCompat's ActionBar is told changed;
an app's own kept chrome still ties two screens (see "Amendment: AppCompat's decor id names no screen" below;
residual 22 rewritten). Amended again 2026-12-03 (backlog A141): where the whole screen's ids keep two uiautomator
reads one screen, the page inside the kept container the strokes touched down in is compared alone, so a page swapped
inside an app's kept chrome is told changed; a page swapped for another list is not (see "Amendment: a page swapped
inside a kept container" below; residual 22 rewritten). Amended again 2026-12-04 (backlog A150): decision 5's
`missOf` is the one decision for why a wait ended unanswered — a read error and a bare read included — and the window
manager is asked for every target (see "Amendment: why a wait ended unanswered, one decision" below). Amended again
2026-12-11 (backlog A164): `scroll_until` draws no swipe on a bare read with no node in it that scrolls — it reads
again to its deadline, as a wait's bare miss taps nothing, and its bound says the bare read; a presented hold's bare
read stops `presented` as a failed one does (see "Amendment: no swipe on a bare read" below). Amended again 2026-12-11
(backlog A184): a bare tree holding a node that scrolls, stroked to its bound, says it was not held for a render, not
that it had not rendered by the deadline (see "Amendment: the bound's words on a bare tree that scrolls" below).
Amended again 2026-12-11 (backlog A185): two or more clickable leaves of the app's own id and of real area, on a tree
that shows no spinner, count as content to the bare rule, so the lab's views-drawn-over reads as rendered (see
"Amendment: clickable identified leaves are content" below). Amended again 2026-12-11 (backlog A167): the bare
loading note of the MCP tap and type_text, which take no timeout, says to assert the target first with a longer
timeout (see "Amendment: a bare note for a call that takes no timeout" below). Amended again 2026-12-12 (backlog
A165): what a one-line quote of a read error leaves out is said once per reply, on a `↳ read error` line (see
"Amendment: a read error's advice, once per reply" below); its third round the same day finds the advice through a
wrapper's `cause`, rewords a fill's failed re-read, and redacts the trace again at the end of a run (see "Round 3:
the advice through a wrapper, and redacted at the end" there). Amended again 2026-12-28 (backlog A274): on a dump that
names the drawing order, a later layer of nothing but blank plain Views is no presented screen (see "Amendment: a layer
of blank plain Views" below; residual 1 narrowed).

## Context

The round-12 device check (iPhone 17 simulator, iOS 27.0, WDA, at 20307d2) found two taps reported `Tapped` that landed
on a layer drawn over the target, and nothing beneath was pressed:

- docs/bugs/2026-10-13-ios-wda-rn-transparent-modal-dim-overlay-is-no-cover-tap-reported-done.md: Finportal's
  `ForgotPasswordModal`, a React Native `Modal` with `transparent`. WDA lays it in the app's Window after the login
  screen: a leaf `container id:forgot_overlay 0,0 402x874` (the tinted root), empty frames, the card `forgot_modal
  16,301 370x220`, `forgot_close`, all in frames of the screen's size. `tap id:lang_sk` → `Tapped` (shim `290 251`),
  the language unchanged. `tap id:login_title` was refused under the card, but said a 330x10 strip of it "shows" —
  the overlay's.
- docs/bugs/2026-10-13-ios-wda-sheet-background-is-no-cover-tap-goes-through-to-the-screen-beneath.md: Contacts' New
  Contact page sheet, laid in the app's Window after the list: the dimming leaf `-402,-874 1206x2622`, the sheet
  `0,62 402x812` and its form `scrollable 0,62 402x812` (0.929 of the screen). `tap role:button label:"Contact photo
  for Kate Bell"` → `Tapped` (shim `41 290`), on the sheet's bare background.

The `target` column of draw order's `NOT_DRAWN` (`ui-tree/draw-order.ts`) excused every node over those points by its
frame: `structural` (an unlabelled wrapper holding the target whole that is the screen's size, or a leaf),
`screenSizedHost` (a non-interactive node with children of at least 90 % of the screen — its comment called a
transparent modal's host read as no cover an "accepted trade-off") and `contentFramed` (a scroll view covers only
through its content). Only round 9's rule for two STACKED SCREENS (`stackedScreens`) knew that a later screen-sized
layer is drawn over the screen beneath, and it was asked only of a scroller's CONTENT (`scrolledContent`), never of the
layer's own surface.

## Decision

(Since 2026-10-15 this Decision, its three conditions and the amendment "a labelled dim" are the FALLBACK, asked only
of a tree whose source did not judge presented layers: since 2026-10-16 the presentation module's shape adapter,
`ui-tree/presentation.ts#byShape` (until then `ui-tree/presented-by-shape.ts`). On a judged tree the
presented layers are the ones the source marks — "Amendment: the presented layer is the source's fact".)

A node on a screen PRESENTED over the target's covers the target — through its own surface — when it is a surface that
draws its whole rect (`givesWay`, in `presentation.ts#byShape`; the owner's option (a) on the review of the slice):

- in `structural`: a structural LEAF (no children) that FILLS THE SCREEN — the RN Modal's dimming root `forgot_overlay`;
  a smaller leaf stays excused (every unmapped Android leaf is an `other`, every RN View leaf under WDA too: an icon's
  parts or a field's wrapper are no screen's surface);
- in `screenSizedHost` and `contentFramed`: a SCROLL VIEW (`CONTENT_FRAMED_ROLES`) with its rows — the sheet's form;
- never a bare frame (an unlabelled, unvalued, unidentified `container` with nothing drawable in it), so the refusal
  names the surface the app named or the sheet's scroll view, not an anonymous spacer.

A wrapper or a host WITH children stays excused over another screen too: it may be a pass-through layer drawing only
its content. Measured: Safari lays `container id:CapsuleViewController 0,0 402x874` — its bottom bar with Back and
Tabs — in the app's Window after the web view, and `tap role:text text:"Go to page B"` under it was measured `Tapped`
(round 12, sessions #157/#171, `W-wda-a`, `W-wda-b`, `W1-wda-b-bar-over-scrolled`, `W3-wda-b-scrolled`). The first form of
this decision, which let every frame rule give way, refused every web element there.

"Presented over the target's" (`presentedOver`), each condition measured:

1. **Two stacked screens, inside one window.** Below the nearest node holding both, the node lies in a screen-sized
   layer and the target in another (`stackedScreens`, asked of the node as of a scroller), and that holder is not the
   tree's root. WDA's root is the Application and its children are Windows; the uiautomator parser's several windows
   hang off a 0×0 root; idb's flat list has every node a child of its root. So across Windows nothing changes. A later
   Window may pass touches through: WDA lists the input-host Window after the app's, holding the parked
   input-accessory bar (`Toolbar → … → Button "Done"` at `0,826 402x48`, `wda-source-myport-2fa-keyboard-parked.json`);
   across Windows the first form turned all 18 interactive or labelled nodes of that 2FA fixture into "covered".
2. **Not in scrolled content.** The holder neither scrolls nor lies in anything that scrolls — a scroll view's content
   layers are one screen's. (Found by the differential harness: Finportal's RN `ScrollView` on the login screen with no
   modal lays a full-screen background container, then its `0,0 402x877` content container.)
3. **The layer carries something drawable.** The layer — the child of the holder on the node's branch — has a
   descendant that is neither an empty frame nor an itemless toolbar (`carriesContent`).

Kept excused: WDA's itemless `toolbar 'Toolbar'` hosts — the SwiftUI pushed screen's full-screen host
(docs/bugs/2026-10-08-wda-dismissal-shadowed-by-fullscreen-swiftui-toolbar.md) and Finportal's and Contacts' empty
toolbars; the Contacts sheet's own toolbars over its own title (the same screen); a target with no screen-sized layer of
its own below the holder (a bar's button beside the content layer: Back stays tapped); Safari's capsule layer.

**Platform scope.** The rule reads tree shapes, not a platform: WDA's iOS trees, and Android inside one window. No
Android tree of the round-11 and round-12 checks changes (with the full-screen leaf condition, Finportal's Android
login — its content's small leaves over the RN root's own background — reads as before). idb's flat list never meets
the rule (its holder is the root).

## What changes

The `target` column is read by the tap (`interact/tap-judgement.ts`), `scroll_until`'s stop (the standing), the pixel
assert's covers (`DrawOrder.paintsOver` filters `exposure`) and the in-tree dismissal picker (ADR 0016). Each now sees a
target of the screen beneath a presented screen as covered by it.

What the agent reads (review of the slice, M2): `DrawOrder.exposure` lists the presented screen's SURFACES among the
covers (`Exposure.presented`, `presentedSurface`): the dimming leaf — the one a frame row would excuse and the exception
takes back, and, since the amendment "a labelled dim" below, a labelled one too, which covered anyway — and the
sheet's form; never a
control, a bar the layer carries or any other labelled node, which cover anyway (Safari's capsule bar). Carried as
`StandingFacts.presented`. When a target has any such surface among its covers,
whichever cover is on top at its centre (the modal's card over the dim), its sentences say so
(ui-tree/remedy-text.ts#presentedRemedy), in place of "scroll_until it first" and of the pinned-bar "layout defect":

- the tap: `lang_sk is under container id:forgot_overlay (0,0 402x874) at its centre (290,251), drawn over it; nothing
  of it shows — a screen is presented over it (a modal or a sheet) — close it first; no scroll moves it out from under
  that screen; nothing was tapped`; `login_title`'s "330x10 part" is gone;
- `scroll_until` STOPS WITHOUT A SWIPE (the `presented` outcome, interact/scroll-rounds.ts): a read whose judged match
  lies under a presented surface is confirmed by one more read with no stroke between (when the timeout leaves one;
  else it stops on that read), then the scroll stops —
  `scroll_until id:lang_sk stopped before any swipe — element is in the viewport but under container id:forgot_overlay
  (0,0 402x874) at its centre (290,251), drawn over it — 0% of it shows — a screen is presented over it (a modal or a
  sheet) — close it first; no scroll moves it out from under that screen, and a swipe on it may dismiss it, so none was
  sent. Last rect …` (after strokes: `stopped after N swipes, without swiping further`). A stroke on a presented page
  sheet is a pull: it can dismiss the sheet or raise "Discard Changes?", and a sheet dismissed so would let the next
  read find the target and report success. Should the screen be gone at the confirming read, the scroll stops as any
  other (`visible` at once);
- a pixel assert on it names the layer as chrome, and its remedy is the presented screen's too (2026-10-14): "a screen
  is presented over the element (a modal or a sheet) — close it first; no scroll moves the element out from under that
  screen";
- the dismissal picker skips such a candidate as `covered by container …` (its wording unchanged).

Every other cover keeps its sentence: a row of the sheet under another of its rows is still "scroll_until it first".

ADR 0016 ("What `shadowing` was measured on", structural roles) says a dimming `other` that is the screen's size and
holds the title whole is excused under the `target` column. That stays true in the title's own screen, across Windows,
and for a dimming node WITH children; it is superseded for a dimming LEAF on a screen presented over the title's —
there it covers (an `other` is no empty frame: an unlabelled `other` may be a control, `itemlessToolbar`'s reason).

`drawnOver` — the container column, `scroll_until`'s stroke box — is unchanged: it never excused a structural node with
children or a screen-sized host. The harness's ROUNDS section cannot see that column; what it sees of this change is
the scroll read judging its target against `exposure`'s covers.

## The differential harness

The owner's condition. OLD = 20307d2, NEW = this change, every section of the round-12 harness (ROUNDS, SEQ, TAP, PIXEL,
PICK, GUARD, KEYPOS) over its 94 trees plus EVERY device tree of the round-11 and round-12 device checks (each WDA or
idb ui_snapshot of run11-ios and run12-ios, each `snap*.txt` of run11-android and run12-android: 91 more, 185 in all).
The counts and every changed case, grouped by cause, are in the slice's diff report (round 13 slice A).

Final run (5c7117b against 20307d2), diffs per section and tree:

| Tree | Cause | ROUNDS | TAP | PIXEL | PICK | GUARD |
|---|---|---|---|---|---|---|
| run12-ios/FP-forgot-wda.json (#248) | the RN modal's dimming leaf `forgot_overlay` | 20 024 | 2 624 | 1 304 | 6 | 372 |
| run12-ios/M1-wda-contacts-sheet.json (#146) | the page sheet's form `scrollable 0,62 402x812` | 18 584 | 2 040 | 238 | 1 | 17 |
| run12-ios/M1-wda-contacts-sheet2.json (#150) | the same, scrolled | 18 584 | 2 052 | 414 | 1 | 48 |
| run12-ios/C23-wda-contacts.json | the same sheet, another capture | 18 584 | 2 040 | 238 | 1 | 17 |
| run12-ios/M1-wda-fees-sheet.json | mp-native's fees sheet form `scrollable 31,456 340x355` (targets beneath already refused under its panel, now told the sheet is presented) | 6 408 | 920 | 252 | 0 | 72 |
| every other tree: the 94 round-12 trees and the 86 other device trees — Safari's four and Android's snapF4/F5 among them | — | 0 | 0 | 0 | 0 | 0 |

KEYPOS: 0. SEQ: the new scroll rows only (on OLD's draw order they stop `visible`, the bug itself; compared sorted).
On the five layered trees every TAP diff is a target of the screen beneath: "tapped", "moved" or "scroll_until it
first" becomes the refusal saying the screen is presented over it (12 moved taps on the scrolled sheet name the form as
the centre's cover, the piece unchanged). ROUNDS: 79 568 plays become the `presented` stop with no stroke (from
`visible` or from strokes then `stuck`); 1 968 stay `visible`, only their `covered.shows` changed (a sheet's row over a
list row whose centre is clear); 648 still stroke, as at 20307d2: 616 two-match plays whose judged match is a node of
the presented screen itself (its full-screen container under its own card or fields: 304 on the modal, 104 on each
sheet tree), and 32 whose beneath target lies under the keyboard (residual 6).
Node by node, no node of a presented layer changed.

Earlier runs found what this decision now excludes: the RN `ScrollView`'s content layer over its background (the
scrolled-content condition), Safari's capsule layer refusing every web element (TAP 3 186 and PIXEL 2 170 diffs on its
four trees — option (a)), the capsule bar's buttons and labelled leaves read as "presented" (the frame-excuse check of
`presentedSurface`; since the amendment "a labelled dim" below its labelled leaves are kept out by the
screen-filling-leaf condition
instead), Android's small leaves of a content layer read as a screen's surface (the full-screen leaf
condition), and `scroll_until` stroking on a presented page sheet (the `presented` stop).

## Amendment: a labelled dim (2026-10-14)

Owner decision Q5 (a) on the round-13 device check (d407256). Under WDA, UIKit gives the dim of a SwiftUI half-height
sheet and of a popover as a LABELLED leaf, `container 'dismiss popup' id=PopoverDismissRegion`, laid in a later layer
of the app's Window beside what it dims: `-402,-874 1206x2622` under mp-native's SWIFT Fees sheet at its half detent
(`Sheet Grabber` `Half screen`), `0,0 402x874` beside Contacts' "Discard Changes" popover over the New Contact sheet. A
labelled node is no frame row's to excuse, so it covered already, but as an ordinary cover: `Exposure.presented` stayed
empty, the tap refusal said "scroll_until it first", and `scroll_until` stroked — the stroke moved the Fees sheet from
Half to Expanded, and closed the popover and was reported "fully visible after 1 swipe".

Decision: a STRUCTURAL leaf that fills the screen on a presented layer is a presented surface whether or not a frame
row excuses it — labelled, valued or identified (`presentedSurface` asks `structural`'s `givesWay` of every structural
node: a leaf, filling the screen, no bare frame, on a screen presented over the target's). It covered already, so no
tap, pixel or picker verdict changes; only what the sentences say does — the tap refusal says the screen is presented
over it, close it first, and `scroll_until` stops with no stroke. Still no presented surface: a control (a screen-filling
`button` backdrop), a labelled wrapper with children, a labelled leaf smaller than the screen, and any of them in the
target's own screen — each covers, with the ordinary sentence.

The harness (OLD = d407256, NEW = this change; the 185 trees above plus every device tree of the round-13 check, 22
run13-ios ui_snapshots and 6 run13-android `snap*.txt`: 213 trees):

| Tree | Cause | ROUNDS | TAP | PIXEL | PICK | GUARD | KEYPOS |
|---|---|---|---|---|---|---|---|
| run12-ios/M1-wda-fees-sheet.json | the Fees sheet's labelled dim `-402,-874 1206x2622` | 6 864 | 852 | 0 | 0 | 152 | 0 |
| run13-ios/A6-wda-fees-sheet.json (#153) | the same sheet, the device check's capture | 6 224 | 772 | 0 | 0 | 112 | 0 |
| run13-ios/X-wda-discard-popover.json (#93) | the popover's labelled dim `0,0 402x874` | 6 340 | 832 | 0 | 0 | 0 | 0 |
| every other tree (210), A6-wda-fees-sheet-after-swipe (its dim unlabelled) among them | — | 0 | 0 | 0 | 0 | 0 | 0 |

Every TAP and GUARD diff is the refusal's remedy only — "scroll_until it first" becomes "a screen is presented over it
(a modal or a sheet) — close it first; no scroll moves it out from under that screen"; the refusal, its cover and the
rest of the sentence are unchanged, and no tap became a refusal or the reverse. ROUNDS: 19 024 plays that stroked and
ended `stuck` now stop `presented` with no stroke; 404 on the popover tree (rows of the Contacts list beneath both the
sheet and the popover) stopped `presented` already and now name the dim on top at their centre instead of the sheet's
form. SEQ: the two new scroll rows only.

The PIXEL 0 above is measured against d407256, before the colour/ocr assert's presented remedy of the same day. With
that remedy, a pixel assert's refusal under a presented screen — on these three trees and on every other tree with
one — reads "… — the capture would show it, not the element; a screen is presented over the element (a modal or a
sheet) — close it first; no scroll moves the element out from under that screen", under the status bar too (the bar
named, its own advice replaced). Measured with the PIXEL section (OLD = d407256, NEW = the round's code-review fixes,
the same 213 trees): every changed sentence (13 753 cases, on ten trees, each with a presented screen) keeps its
text before " — " — what is drawn over the element — and changes only its remedy, and no verdict changed (no
refusal became a measurement or the reverse).

## Amendment: no stroke onto a presented screen (2026-10-14)

Owner decision Q-A (a) on the round-14 device check (iPhone 17 simulator, iOS 27.0, WDA, at e1384aa). Residual 6 below
accepted that `scroll_until` stops at a presented screen only for a target JUDGED IN THE VIEWPORT under it; a target
beneath it that lies off screen or under the keyboard was still stroked for, and the strokes landed on the presented
screen. The device check measured what that costs:

- Contacts' New Contact sheet with its "Discard Changes" popover up, the keyboard down: `scroll_until role:container
  label:"add instant message"` (the sheet's cell at `20,1306 362x52`, below the fold) sent one stroke from (201,699) —
  on the popover's dim `container 'dismiss popup' id=PopoverDismissRegion 0,0 402x874` — which closed the popover and
  let the sheet scroll, and replied `fully visible after 1 swipe`: a false success that hides a state change.
- The SWIFT form under the Fees half sheet: `scroll_until id:swift_payment.form.payee_city_input` (`24,937`, below the
  fold) sent two strokes from (201,699) — on the sheet's form `scrollable 31,456 340x355` — which moved the sheet from
  Half to Expanded, and blamed "content exhausted, or the swipes were not taken".

docs/bugs/2026-10-14-ios-wda-scroll-until-swipes-under-a-presented-screen-when-the-target-is-below-the-fold.md

The fact was there: `exposure` judges only what of a target shows, so one below the fold has no covers and no
presented surface; but the point the stroke would touch down at lies on the presented screen, and the presented-surface
predicate answers for it unchanged.

Decision: before EVERY stroke, for a target the read holds and has not judged in the viewport — wholly off it, under
the soft keyboard, clipped or cut to a sliver, its centre under a system bar, or short of the stop under a node of its
own screen — `scroll_until` asks where the stroke would touch down (`stroke-plan.ts#planStroke`'s points' `from`, the
driver's own point for that stroke — since 2026-10-16 the very points it sends: its container's box, above the keyboard
line) and whether a surface of a screen presented over the target's lies there (`draw-order.ts#DrawOrder.presentedAt`:
the last node after the target holding the point that draws over it as a target — the `target` column, as `exposure`
asks first — and is a presented surface over its screen, `presentedSurface`, every condition above and the labelled-dim
amendment unchanged). If one does, the round does what it does for a target judged under such a screen: one more read
with no stroke between (when the timeout leaves one), then the `presented` stop with no stroke; should the surface be
gone from the touch-down by then, the stroke is sent as before. Only the touch-down is asked: it is where the gesture is
recognised.

The sentence keeps the presented stop's remedy and gives one clause per reason the target was not in the viewport,
then where the swipe would have landed (interact/scroll-text.ts):

- `scroll_until role:container label:"add instant message" stopped before any swipe — element lies below the viewport,
  and the next swipe would touch down at (201,699) on container "dismiss popup" (0,0 402x874) — a screen is
  presented over it (a modal or a sheet) — close it first; no scroll moves it out from under that screen, and a swipe
  on it may dismiss it, so none was sent. Last rect {"x":20,"y":1306,"width":362,"height":52} in a 402x874 viewport`;
- in the tree but past no side of the viewport — a rect with no area, as the SWIFT form's `TextFieldWithComponentStyle`
  texts are read at 0,0 0x0: `… — element lies outside the viewport, …` (not "above": a rect with no area lies past
  no side);
- under the keyboard: `… — element lies under the soft keyboard: its centre (201,661) lies below the keyboard's top
  edge at y 573, and the next swipe would touch down at (201,459) on container "dismiss popup" (0,0 402x874) — …`
  (the tap refusal's words for the same point, one helper: interact/target-text.ts#underKeyboardText);
- in the viewport but short of the stop: `… — element is in the viewport but <the stuck and bound sentences' words for
  that shortfall: CLIPPED at …, cut at its scroll container's … edge …, its centre stays under the status bar …, under
  <node> … — N% of it shows>, and the next swipe would touch down at …`;
- after strokes: `stopped after N swipes, without swiping further — …, so no further swipe was sent`;
- "the next swipe", not "the swipe toward it": the stroke asked about is the one the round would draw next, which a
  turn, or a caller's direction away from the target, draws the other way;
- at a bound (maxSwipes, the timeout, content exhausted) whose held-back swipe would have touched down on such a
  surface, the bound's failure ends `. The next swipe would have touched down at (x,y) on <surface> — a screen is
  presented over it (a modal or a sheet) — close it first; no scroll moves it out from under that screen`.

Not changed: a target judged in the viewport under a presented surface stops as before (its sentence unchanged); a
target of the presented screen itself — a row of a sheet below the sheet's fold — is stroked for on its own screen
(the touch-down lies on its own screen's form: no screen is presented over it there); a stroke whose touch-down lies
off every presented surface is sent.

The rule is platform-blind: `presentedAt` and the round ask no platform, so a tree from any source that shows a screen
presented over the target's — by `presentedSurface`'s shapes — stops the same way (the scroll-rounds row "platform-blind,
a synthetic shape on ANDROID" pins it on a cut-sliver toggle under a presented scroll view). Android is unchanged only
on the measured trees, because no Android device tree measured has a presented screen; the one Android shape that came
close (`snapF5`'s RN background leaf under its `login_screen` scroll view of the same frame) is not one, as below.

No blind stroke after a hold (review of the slice, M2): while either presented stop is held for its confirming read,
a read that does not read is confirmed again while the budget allows, and when none is left the scroll stops as the
last read that read left it (`presentedHold`) — never a stroke, which would be drawn blind onto the screen that read
saw presented. At e1384aa the in-viewport stop had the same hole: a hold, then three failed reads, then a stroke.
Stopping, not waiting to the deadline: the reads are failing, and the last one that read is the evidence there is.

One fix the amendment needed: the stuck turn (`round`'s stroke back after two unmoved strokes) is decided before the
stroke is drawn, so it can now be held for the confirming read; that read — no stroke between — read the target
unmoved and took it as the answer to the stroke back, failing `stuck` "… nor does swiping down" for a stroke down never
sent. Only a read after a stroke actually sent answers it now (`backPending`); unchanged before, where a stroke back was
always sent in the round that decided it.

The harness (OLD = e1384aa, NEW = this change, every section over 233 trees: the 213 above, the round-14 device
check's run14-ios ui_snapshots `A1`/`A2`/`B1`/`B2` (not `B1-wda-dummy.txt`, a match list), its run14-android snaps,
and its six raw WDA `/source` captures `D-*.json` parsed by `parseWdaSource`):

| Section | Diffs |
|---|---|
| ROUNDS (3 478 000 plays, 11 209 126 `round` calls one side) | 68 008, all on the 16 iOS trees with a presented screen |
| TAP, PIXEL, PICK, GUARD, KEYPOS | 0 |
| SEQ (304 tests, 1 531 `round` calls) | the 13 new scroll-rounds rows only (compared sorted; OLD fails them) |

| Tree | Presented surface at the touch-down | ROUNDS |
|---|---|---|
| run13-ios/X-wda-discard-popover.json | the popover's dim `0,0 402x874`, its scroll view `10,166 240x81` | 11 952 |
| run13-ios/A6-wda-fees-sheet-after-swipe.json | the expanded sheet's form `24,105 354x711` | 8 024 |
| run12-ios/M1-wda-fees-sheet.json | the half sheet's dim `-402,-874 1206x2622`, its form `31,456 340x355` | 7 704 |
| run13-ios/A6-wda-fees-sheet.json | the same | 7 384 |
| run14-ios/A1-wda-fees-sheet.txt, run14-ios/D-swift-fees-sheet.json | the same | 7 376 each |
| run14-ios/D-contacts-discard-popover.json | the popover's dim and scroll view | 6 880 |
| the six Contacts page-sheet trees (run12 M1 ×2, C23; run13 A3; run14 A2, D-contacts-sheet) | the sheet's form `0,62 402x812` | 1 360 each |
| run13-ios/A1-forgot-wda.json; run12-ios/FP-forgot-wda.json, run14-ios/D-finportal-forgot.json | `forgot_overlay 0,0 402x874` | 1 232; 960 each |
| every other tree (217), Android and Safari's included | — | 0 |

Every changed play ends `presented` after exactly one confirming read; none ended `visible` before, none sends more
strokes than before, and none is on an Android tree. 65 984 plays went from strokes and the bound ("content
exhausted" or "never intersected") to the stop before any swipe; 1 880 from three strokes and `stuck` to the stop
before any swipe; 144 from three strokes and `stuck` to "stopped after 2 swipes, without swiping further". Those 144
are all on the four Fees half-sheet trees, all judged either way up with `direction: "up"`. Their target (alone, or
the judged one of a pair with a full-screen container) is the tree's FIRST `container 'dismiss popup'
id=PopoverDismissRegion -402,-874 1206x2622`: a hidden twin of the sheet's dim, listed in the SWIFT form's own layer
(pre-order #4; the sheet's real dim is #143, in the presented layer). The two strokes up touch down at (201,175) on
the real dim — a presented surface — and are SENT: the twin has the dim's exact frame, and the target column excuses
a node of the target's own frame (`sameFrame`), so `presentedAt` names nothing there (residual 6). The stroke back down
would touch down at (201,699) on the sheet's form and is held. Exempting such a node from `sameFrame` in
`presentedAt` alone was measured (OLD = this change, the 233 trees): it held those 144 strokes, but also stopped 5 040
plays that end `stuck` today — 160 on Android's `run12-android/snapF5.txt` (the RN background leaf under the
`login_screen` scroll view of the same frame, no screen presented: a false stop), 3 680 on `run13-ios/A1-forgot-wda.json`
and 400 on each of three Contacts page-sheet trees — so it was not taken. Reasons said: the
target below or above the viewport (45 552), under the soft keyboard (20 432), its centre under the status bar (820),
under a node of its own screen (648), clipped (556).

ROUNDS cannot see a stroke's path, only its steps; it shows the touch-downs asked: (201,175) for strokes up, (201,385)
above the harness's keyboard band at 481, (201,699) for strokes down.

## Amendment: presented judged of the node, geometry-free (2026-10-14)

Owner decisions Q1 (a) and Q2 (a) on the round-16 device check. "Presented first" held only where the presented surface
lay over the part of the target the verb judged — its covers in the frame (`Exposure.presented`), and a frame holds
nothing of a target wholly below the fold or wholly inside the status band. Measured on the raw run16 WDA payloads,
replayed through the tools: on the Fees half sheet `tap id:…bank_country_select` (`24,1209 354x52`, wholly below) said
"scroll_until it first"; beneath Contacts' discard popover `tap role:text label:"add instant message"` (`20,1306`) the
same; on the country sheet `tap priority_select` flung to `24,-20 354x52`, wholly in the band, gave the bar's advice,
and so did its colour and ocr asserts — while `scroll_until` on each stopped on the presented screen, since it asks
`presentedAt` at its stroke's touch-down, wherever the target lies. Now
`ui-tree/draw-order.ts#DrawOrder.presentedOver(node)` — `presentedAt`'s rule less the point: the last node drawn after
the target that draws for it and is a presented screen's surface — is what the remedy (`ui-tree/standing.ts#remedied`)
asks when the frame named none, for EVERY non-reachable kind (Q1 (a): off the screen, under a bar, cut, covered, under
idb's band). Kinds do not change, only remedies. `scroll_until`'s own hold is unchanged: it stops on the standing's
presented remedy only when the surface lies over it in its read's frame, and otherwise asks its touch-down, as before —
so a stroke that misses the presented screen is still sent, and no `scroll_until` reply changes. The pixel assert's
standing gains an `offScreen` kind (Q2 (a)): nothing of what it reads lies on the screen; its remedy is the same
decision, presented first, else "scroll it on-screen", so no sampler sentence ("element rect is outside the screenshot")
decides a remedy any more. And the colour assert's region is ONE region for the judge and the sampler
(`verify/capture.ts#clipThenInset`): clipped to the screen, then inset — measured, `payee_street_input 24,869 354x52`
beneath the Fees dim was judged on the inset of its unclipped rect (y 875–915, off the screen, nothing over it) while
the sampler read its 5-pt sliver, the sheet's grey, and a colour assert expecting that grey PASSED; it now fails closed
naming the dim, "close it first" (since ADR 0010's "Amendment: the drawn frame", the same day: naming its form's
`ScrollView 0,0 402x780`, which draws none of it, still "close it first"). The review of that change found the same false PASS a little lower: moved to y
872–873.7 the field's sliver on the screen (2 pt or less) lies within the 2-unit slack, so the dim's overlap was not
counted and the sampler read ~6 px rows of the dim. So a sliver of the element on the screen no thicker than
PIXEL_OVERLAP_SLACK, on a side the screen's edge cuts, is the off-screen kind's case too ("only a sliver of the element
lies on the screen, too thin to measure"), with the same remedy decision; the slack between neighbours is unchanged, and
a whole element thinner than it on the screen (a divider) is measured; idb's keyboard band is judged before the thin
sliver, as before the system bands (ADR 0010), so an element under it is a keyboard miss as under WDA's and Android's
reading. The sampler's own sentences state the fact only, with no advice: the standing decides the remedy before any
capture. The standing leaves a rect of NO AREA to the sampler (judged by its place) — the main way the sampler meets
nothing to sample, measured by the harness on 432 calls over 72 trees: Android's inverted bounds clamped flat
(`[198,297][324,58]`), idb's node listed as 0x0 once scrolled off — and the colour assert now says so ("the element has
no area (rect …): collapsed, or a node listed as 0x0 once scrolled off the screen"); else it meets an off-png rect
("element rect is outside the screenshot") only when the png's rows round a sliver to nothing or the element moved
between the read and the capture. Wider by design: a full-screen pass-through layer (residual 1) over an off-screen
target now gives "close it first" too; `scroll_until` stops there only when its stroke's touch-down lies on that layer's
surface — on a dim filling the screen it does; on an undimmed partial sheet it may not (residual 11).

docs/bugs/2026-10-14-ios-wda-tap-and-pixel-assert-beneath-a-presented-screen-give-scroll-or-status-bar-advice-when-nothing-of-the-target-shows-below-the-bar.md
docs/bugs/2026-10-14-ios-color-assert-on-a-sliver-beneath-a-presented-sheet-measures-the-sheet-and-passes.md

## Amendment: a layer holding an alert (2026-10-15)

Owner decisions Q1 (D), Q2 and Q3 on the round-18 device check (iPhone 17 simulator, iOS 27.0, WDA, at dda435b).
mp-native's SWIFT form with its SwiftUI exit alert up (`run18-ios/swift-exit-alert-wda.json`): in the app's Window, the
form's layer, then a later layer `Other 0,0 402x874` holding a BARE dimming leaf `Other 0,0 402x874` (no label, value or
identifier, no children), an empty frame and `Alert 'Exit confirmation' 41,365 320x172` — whose own backdrop views WDA
lists inside it as two bare leaves `41,365 402x874`. Every condition of `presentedOver` held; the dim was excused by the
bare-frame clause (residual 8's shape), and the parser mapped `Alert` to a plain `container`. `tap
id:swift_payment.form.message_for_bank_input` → `Tapped` (shim `201 602`), a colour assert expecting the field's grey
measured the dim's `#808080`, `scroll_until` → "fully visible after 0 swipes"; the alert's buttons were tapped right.

docs/bugs/2026-10-15-ios-wda-swiftui-alert-dim-is-no-cover-tap-beneath-reported-done.md

The bare dim cannot be the fact: its shape is also a live sheet's dim (the country sheet's, `vis 1`), a live page sheet's
(Contacts', `vis 0`) and a dismissed sheet's leftover (`run17-ios/swift-closed-rest.snapshot.json`, `-402,-874
1206x2622`) — dropping the bare-frame clause was measured (option A: 8 604 diffs on 47 trees, a whole live form falsely
refused on `swift-closed-rest`) and rejected.

Decision (Q1 (D)): a layer that holds a WDA `Alert` is a PRESENTED LAYER that covers the WHOLE screen beneath it,
regardless of node frames — bare dim leaf or not, a same-frame `Toolbar` of the form included. The fact is the
ADAPTER'S, not a shape's: `adapters/wda-source.ts#PRESENTATIONS` marks the `Alert` element (`UiNode.presentation:
"alert"`; its role stays `container`) — the one place a source says a layer is presented, built so that a later
decision may mark other presentations there, alerts only now. Draw order reads the mark (since 2026-10-16 through the
presentation module's marks adapter, `presentation.ts#byMarks`):
the marked element covers every node drawn before it — not its ancestors, nor its own subtree — with its reach the
whole screen, drawn whatever the rows say; it is the layer's ONE cover (what else its layer holds — the dim, the empty
frame, the alert's texts and backdrop leaves — is drawn on it and no cover of its own), and that screen's surface
(`Exposure.presented`, `presentedAt` at any point, `presentedOver`). No stacked-screens, window or bare-frame condition:
an alert is modal (UIKit's `UIAlertController` and SwiftUI's `.alert` alike), so an alert laid in a later Window covers
the Window before it too (a residual 3 shape, closed for alerts). The alert's own buttons and texts are judged as before.
`drawnOver` (the stroke box) does not read the mark.
Only an alert ON THE SCREEN counts (owner decision, 2026-10-15, on the slice's review): one whose rect shares no area
with the screen — 0x0, or wholly off it, as WDA may keep a dismissed alert in its tree — presents nothing, and the
screen beneath is judged as before. Judged by the rect only, never by WDA's `isVisible`/`UiNode.hidden`: an alert
mid-animation may read hidden while it already takes every touch, and reading the flag would turn it into a false
`Tapped` on the screen beneath. The keyboard's own nodes are never beneath an alert, wherever WDA lists the keyboard's
Window: the keyboard is drawn over the app's windows (a key of an alert's text field stays tappable).
Residual (accepted on the slice's review): with the soft keyboard up beneath an alert, a target of the screen beneath
whose centre lies under the keyboard gets the keyboard's refusal first, not the alert's — nothing is tapped either way.

Wording (Q2): the presented remedy names the alert by its label (`ui-tree/remedy-text.ts#presentedRemedy`, the remedy's
`layer`) — the tap `… is under container "Exit confirmation" (41,365 320x172, reaching 0,0 402x874) at its centre
(201,602), drawn over it;
nothing of it shows — an alert is presented over it ("Exit confirmation") — close it first; nothing was tapped`; the
colour and ocr asserts `container "Exit confirmation" (41,365 320x172, reaching 0,0 402x874) is drawn over the element
(…) — the capture would show it, not the element; an alert is presented over the element ("Exit confirmation") — close
it first`; `scroll_until` `stopped before any swipe — … — an alert is presented over it ("Exit confirmation") — close it
first, and a swipe would land on the alert, so none was sent`. Not "a modal or a sheet" and no "no scroll moves it out"
clause (an alert is no screen a scroll could move anything out from under), and never the alert's internal backdrop
leaf `41,365 402x874`, a rect that runs off the screen. The alert is named with its REACH, the whole screen
(`node-words.ts#coverText`, one spelling for the tap, `scroll_until` and the pixel assert, which said it already): the
point a sentence names — a centre at (44,84), a touch-down at (201,699) — lies on the reach, not on the card; so does
every cover whose reach is not its rect (idb's pinned CONTINUE, run down to the screen's bottom or the keyboard's top,
and a floating tab bar's item raised by its lift, now `button "Continue to summary" (24,780 354x44, reaching 24,780
354x94)` in the tap's and `scroll_until`'s sentences too). What holds of residual 11 under an alert: the tap,
the pixel assert and `scroll_until` agree — its reach is the whole screen, so every touch-down `presentedAt` asks for a
target beneath it lies on it, where every verb's `presentedOver` names it. And — owner decision on the slice's review,
2026-10-15, "stop before the swipe" — for a target NOT in the tree too (residual 6's first case, closed for alerts):
a stroke whose touch-down lies beneath an alert the tree marks (`DrawOrder.markedAt`; not on a scroll view of the
alert's own) is not sent, with the same confirming read — `scroll_until text:"Nothing like this" stopped before any
swipe — element is not in the tree, and the next swipe would touch down at (201,699) on container "Exit confirmation"
(41,365 320x172, reaching 0,0 402x874) — an alert is presented over it ("Exit confirmation") — close it first, and a
swipe would land on the alert, so none was sent.` (a plain failure, not "not present": the alert, not the selector, is
what stops it).

`ui_snapshot` prints the mark (Q3), as it prints `hidden`, so later device trees carry it into the corpus (the
normalized twin of the capture, `swift-exit-alert-after.snapshot.json`, predates it and reads as before).

The harness (OLD = dda435b, NEW = this change, the whole corpus of 648 trees): 385 712 calls, **518 differing, all on
`run18-ios/swift-exit-alert-after-wda.json`** (the raw capture; 0 on every other tree — Contacts' bare page-sheet dim, the
country sheet's dim, the Fees sheet, `run17-ios/swift-closed-rest` — and 0 on Android and idb). tap 120: 58 `Tapped` →
refused, 2 moved → refused (`id:"Toolbar"`, the dim's frame, had been moved to a 402x337 strip above the card), 13 refusals
renaming their cover (the alert's button row `container (41,457 320x80)` or its title text → the alert), 47 refusals whose
remedy alone changed; scroll_until 171: 73 "fully visible after 0 swipes" and 77 bound or stuck failures → the stop before
any swipe, 21 stops renaming their cover; assert 226: 57 colour asserts measured and PASSED (the harness paints each target its own colour) → failed closed, 51 failed closed
newly naming the alert, 23 renaming their cover, 95 whose remedy alone changed; ui_snapshot 1 (the mark printed). No reply
became `Tapped`, visible or PASS; on NEW no tap, swipe or screenshot is sent under the alert. The alert's `Discard` and
`Keep editing` are tapped as before (no diff). With the review's fixes, the same harness (NEW = this change merged with the round's other slices, 385 738
calls): the alert tree's 518 unchanged but for the reach the cover is now named with; 1 072 more on 170 iOS trees,
wording only — each reply equal to OLD's once `, reaching …` is taken out of the cover named (`scroll_until` 702, tap
370, 38 of them moved taps to the same point; idb's pinned and lifted `Continue to summary`, a floating tab bar's
items, a few bottom-pinned controls); and Android's 60 on its two raw trees holding numeric character references (the
round's entity decode, not this change).

## Amendment: the presented layer is the source's fact (2026-10-15)

Owner decisions Q1–Q6 on the round-20 architecture review (the architecture review of 2026-10-15, candidates 1 and 5;
the owner's plan allowed this ADR and ADR 0019 to be reopened, on one condition: the target's own visibility is never
evidence alone).

**What the sources already say.** WDA tells, in every raw `/source` with a presented screen, which screen is beneath:
EVERY node of the layer beneath reads `isVisible="0"`, while a later screen-sized layer of the same Window shows. That
is UIKit's modal presentation, which hides the presenting screen from accessibility: idb lists only the presented
screen (the Fees sheet's grabber, dims and rows; the alert's texts and buttons — never the form beneath), uiautomator
dumps a dialog's window alone, and WDA lists the hidden screen whole, invisible — the Contacts list's top 62 pt show
above its page sheet and still read `0`, so it is no geometric flag. Over the 59 raw WDA payloads of the differential
corpus the rule "a screen-sized layer wholly `0` under a later one that shows" holds on all 28 with a presented screen
(Contacts' page sheet and its discard popover, SwiftUI half and expanded sheets, Finportal's RN transparent modal, the
SwiftUI alert) and on none of the 31 without (Safari with its capsule layer over a visible web layer, Settings, the
pushed SWIFT form, Account Detail, MyPort, the Contacts list, a dismissed country sheet). Element types say little:
`Alert` on one tree, `Popover` → `Sheet` (an action sheet) on the five discard-popover trees; page sheets, SwiftUI
sheets and RN modals carry no type. With the layers marked, the shape rule of the Decision above changed no reply on
any raw WDA tree (the same harness diff with and without it).

**Decision (Q2, Q3): the source marks the presented LAYER.** The WDA parser (`adapters/wda-source.ts#presentedLayers`,
once per payload; the keyboard's and the input host's Windows are never searched) marks a Window's direct child
(since 2026-10-22 also an in-window backdrop inside one: "Amendment: an in-window backdrop") — one mark a layer, one closed kind set (`adapters/types.ts#PresentationKind`):

- by TYPE — `alert`, `actionSheet`, `popover`: the layer holds an `Alert`, a `Sheet` (UIKit's action sheet, labelled
  by its message) or a `Popover` whose rect shares area with its Window, in that precedence (Contacts' discard prompt,
  `Popover` → `Sheet "Are you sure…"`, is an action sheet). That element carries `UiNode.presentationElement` and
  names the layer; one parked off the screen (a dismissed alert WDA keeps) types nothing. The mark moved from the
  `Alert` element (the amendment "a layer holding an alert") to its layer.
- by the FLAGS — `screen` (`wda-source.ts#presentedScreen`), only in a payload that carries them: walking the Window's
  layers in order, past those under `SCREEN_SIZED_FRACTION` of the Window and those with no content (no element of a
  non-structural role: a bare dimming leaf, the input host's placeholder), the first with VISIBLE CONTENT ON THE SCREEN
  (a non-structural element `isVisible="1"` sharing area with the Window), when a layer walked past before it reads
  every element `isVisible="0"`; none when a content layer is neither — a beneath only partly `0`, or visible content
  parked off the screen (a dismissed sheet's leftover). A layer typed is not also `screen`.
- the ROOT of a payload carrying the flags is marked `UiNode.presentationsJudged`: its source judged presented layers.

What the flags rule reads (Q3): a whole LAYER's flags AND a visible later layer beside it — corroboration, never one
flag alone; never one node's flag (ADR 0019's residual 2: `isVisible` alone is no geometric truth) and never the
target's own. No shape corroboration is asked. `ui_snapshot` prints all three fields, as it prints `hidden`.

**Draw order reads the marks** (the one reader: since 2026-10-16 `presentation.ts#markOf`, in the marks adapter `byMarks`,
which draw order asks; draw order's own before): a marked layer covers what
lies OUTSIDE it and is drawn before it — never a layer holding the target, nor one inside it, nor the keyboard's own
nodes — through the whole screen, whatever the frames around it, for every question but `drawnOver`. So a layer's own
nodes are never beneath it: `tap id:"PopoverDismissRegion"`, the popover's own dim and the way to close it, stays
`Tapped`, and so do the action sheet's and the alert's buttons (marking the `Popover` element instead refused it, 10
false refusals on the five popover trees). How each kind covers:

- a TYPED layer as the alert before: its element is the layer's ONE cover, reaching the whole screen, named by its
  label — `… an action sheet is presented over it ("Are you sure you want to discard this new contact?") — close it
  first`, and `scroll_until`'s stop `… and a swipe would land on the action sheet`; a popover holding no action sheet
  reads `a popover is presented over it`. The alert's tree reads as before.
- a `screen` layer (Q6): the layer reaches the whole screen and is that screen's surface of last resort; its own nodes
  STAY covers, judged by the rows as before, each one over the target a presented surface (`Exposure.presented`), so
  the cover named is what of the layer lies at the point — the sheet's container, its title bar, a row, the RN modal's
  card — and the anonymous layer (`container (0,0 402x874)`) only where nothing of it draws there. The remedy is the
  presented screen's, unchanged: `ERROR id:"login_screen" is under container id:forgot_modal (16,301 370x220) at its
  centre (201,437), drawn over it; nothing of it shows — a screen is presented over it (a modal or a sheet) — close it
  first; no scroll moves it out from under that screen; nothing was tapped` (it had been tapped on a 402x255 part
  below the card). Not taken: N3, no frame excuse inside a marked layer (the layer's bare full-screen wrappers win the
  point: 5 554 replies naming an anonymous container), and naming the layer itself everywhere (~9 000 covers renamed to
  it).

**The shape rule is the fallback (Q1).** The Decision's three conditions and the amendment "a labelled dim" —
`presentedOver`, `givesWay`, `presentedSurface`, the frame rows' `overPresented` / `surfaceCandidate`, and the `hidden`
row's guard (ADR 0019) — live in ONE module (then `ui-tree/presented-by-shape.ts`; since 2026-10-16 the shape adapter
of the presentation module, `presentation.ts#byShape`), which is built only for a tree whose root is not
`presentationsJudged`: Android's uiautomator tree, idb's flat list (where it never
holds), a WDA payload with no flags, and every snapshot printed before the marks — the normalized trees in the tests'
fixtures and in the corpus. A judged tree never reaches it: there the marked layers are the presented ones, and a later
screen-sized layer the source did not mark presents nothing. What both read of a node's place (`Placed`, `holderOf`,
`stackedScreens`, the frame predicates) is `ui-tree/placed.ts`. Kept, not deleted, because the old snapshots have no
other presented fact: switching the shape off everywhere was measured at 18 529 harness diffs on 42 normalized WDA
snapshots, idb 0, and on Android one tree (`run11-android/session-6.json`, SystemUI's notification shade, whose
notification stack it reads as a screen presented over the shade's own quick settings — a misreading). Deleting it is
a later pure step, once the corpus holds snapshots printed with the marks.

**`scroll_until` (Q4 and the fold of candidate 5).** The round asks ONE question for its stroke's touch-down,
`ui-tree/standing.ts#Scene.presentedAt(point, target?)`, in place of three draw-order reads. With a target, a marked
layer's cover reaches the whole screen, so `presentedAt` holds at every touch-down beneath a marked layer, wherever
the target lies — the tap and `scroll_until` agree (residual 11, closed for WDA). With NO target — one not in the tree
— `DrawOrder.markedAt(point)` asks the marked layers, the TOPMOST alone: it takes the touch (its reach is the whole
screen), and on a scroll view of its own the stroke is sent (a search inside the sheet's own list), no layer beneath
it asked; else no stroke is sent, with the same confirming read, and the stop names the layer's cover — for a `screen`
layer the last node of it at the point that draws by the column needing no target (`drawnOver`'s), else the layer
itself; a node WDA reports hidden (`UiNode.hidden`) is neither its scroll view nor named. Measured by playing
`scroll_until text:"absent"` up and down over the 59 raw WDA trees (the harness plays only targets from the tree, so
none reaches this path): 15 plays on 12 `screen`-marked trees go from two strokes and a bound to the stop before any
swipe, none the other way — `scroll_until text:"absent" stopped before any swipe — element is not in the tree, and the
next swipe would touch down at (201,175) on container "dismiss popup" (-402,-874 1206x2622) — a screen is presented
over it (a modal or a sheet) — close it first; no scroll moves it out from under that screen, and a swipe on it may
dismiss it, so none was sent.` (the Fees half sheet, stroke up, onto the sheet's labelled dim); down on the half
sheets, both ways on the Contacts sheet and the country list, the strokes land on the layer's own scroll view and are
sent, as before. As under the alert, `optional: true` does not make it a pass: the layer, not the selector, stops it.

**The harness** (the whole corpus, 648 trees, 385 712 calls, per slice against the previous): the fold, 0 diffs; the
marks, 6 555 replies on 58 trees — Android 0, idb 0, every normalized snapshot 0, on 30 unmarked raw WDA trees only the
root's mark in `ui_snapshot`, on the alert's tree only the moved mark in `ui_snapshot`; 63 verdicts flipped, all toward
refusal and all on targets of the occluded screen: 42 moved taps refused (`ContactsListView` beneath the page sheet,
moved to the status strip — residual 8's tap; the form's SwiftUI host beneath the expanded country sheet; `Toolbar`, the
occluded screen's full-screen toolbar — residual 6's same-frame shape; Finportal's `login_screen` beneath the modal —
residual 2's), 18 `scroll_until` failures (a bound, or a "layout defect") turned into the stop before any swipe
(`Toolbar`, `login_screen`), one `Tapped` refused (`priority_select` beneath the expanded country sheet, its centre
under the status bar), one colour assert PASS → failed closed beneath the same sheet, one fail-closed assert that no
longer samples; no reply became `Tapped`, PASS or a stroke. The rest is wording: the cover named moves from the shape's
surface to what of the layer lies at the point, and on the five discard-popover trees to the action sheet, with its
remedy (3 693 replies). The fallback's move, 0 diffs; the no-target stop, 0 (no play reaches it; measured as above).

The round's device check carries the probes this rests on but could not measure (Q5): a raw `/source` with the PAY
blur menu up (residual 9), a `/source` polled every 50 ms across a sheet's present and dismiss, a system permission
alert, and a non-modal sheet.

### What each residual becomes

| residual | on a judged (live WDA) tree | elsewhere |
|---|---|---|
| 1 full-screen pass-through leaf or scroll view refuses beneath | **closed**: no shape is asked; nothing is presented unless the source marks it (Safari's capsule layer: unmarked) | stands (the fallback) |
| 2 RN modal whose dim is a wrapper with children | **closed**: the screen beneath reads `0` whatever the dim's shape | stands |
| 3 a presentation in a later Window | stands for `screen` (the flags rule is per Window; none measured); a typed layer in any Window covers what is drawn before it | stands |
| 4 a bar nested in a full-screen host reads as two screens | stands (`scrolledContent`'s draw question) | stands |
| 5 a later layer under 90 % (a medium sheet, a popover) | **closed for iOS**: UIKit lays a half sheet and a popover in a full-screen layer, marked by the flags or the type | stands (Android) |
| 6 `scroll_until` strokes onto a presented screen | **(a) closed** for a target not in the tree (`markedAt`, the topmost layer, but on its own scroll view — residual 13); **(b) closed**: a marked layer's cover is no row's to excuse, `sameFrame` included | stands; (a) **closed on Android** (2026-10-18) for a window its parser marks presented (the amendment "Android's presented window"), and **on idb** (2026-10-19) for a list holding UIKit's dismiss region; a stroke that changed the screen — no id kept, nothing it touched still listed — is a loud stop, not a claimed one (the amendment "idb's presented layer"); **narrowed on idb** (2026-10-22, its Decision 3): a content-up stroke for a target never seen is a feeler (160 pt in 600 ms) until a stroke has moved the tree — the large sheet springs back, nothing dismissed, the unmoved stop saying what idb does not list; no stroke before a read of the call has read; stands for a large sheet holding a list (dismissed once the list reaches its top, the loud stop), for a tree that changes on its own between reads, for a threshold measured on one simulator and one sheet, and for NI1 (every first `up` stroke a feeler); golden: 37 replies, the note's words only; idb's full strokes **paced** (2026-10-31, D20, Decision 4) — the dismissal residual unchanged, a list's fling no longer read as a changed screen |
| 7 a layer of only empty frames | **closed** for a layer of itemless toolbars and for a dim inside a typed or content-carrying layer (the alert's bare dim, by the typed mark); **closed** (2026-10-16) in the app's Window for a layer of only empty frames with shown frames below it on the screen, after the wholly `0` beneath, no content layer after it (the amendment "a presented layer of only empty frames"); **stands** for a bare frame (a shown layer with no children), a layer whose shown frames all lie off the Window, an empty layer followed by a content leftover parked off the screen, and one in a later Window | stands |
| 8 a sheet's bare dim excused; the status strip above a large sheet | **closed**: the strip's taps are refused, "close it first" | stands |
| 9 an in-window overlay with no node (the PAY blur menu) | **closed** (2026-10-22) where the backdrop is listed after the screen beneath at its origin — a grouped menu (the amendment "an in-window backdrop"); **stands** in a reading-order run (the ungrouped menu) | stands (idb lists no trace of it) |
| 10 a strip with no node at a list's bottom | stands (no presentation) | stands |
| 11 an undimmed partial sheet: the tap says close, `scroll_until` strokes | **closed**: a marked layer reaches the whole screen, so every touch-down beneath it is on it | stands |

### New residuals and risks

Residuals 12–17 below are this amendment's. Risks, none measured (the device probes above are for them):

- **Mid-animation.** While a sheet presents, the screen beneath may still read `1`: no mark, nothing presented, a tap
  beneath is `Tapped`. While it dismisses, the beneath may still read `0` with the sheet sliding out: a false refusal
  for a few hundred milliseconds, which the tap's own settle and retry may cover.
- **Non-modal sheets** (a detent with background interaction): the screen beneath stays accessible, so WDA should
  report it visible — no mark, the sheet covering only where it lies. That is the right answer; unmeasured.
- **iPad-style passthrough popovers.** A typed layer over a screen WDA reports VISIBLE is still marked, and now refuses
  what lies beneath it (toward refusal), where a passthrough view would take the touch.
- **System alerts.** A permission alert is SpringBoard's, not the app's: if the app's tree reads wholly `0` with no
  visible later layer, nothing is marked and targets read clear (as before).
- **A lingering dismissed layer**: guarded by "visible content ON the screen" (a leftover parked at y 874 marks
  nothing; pinned on a synthetic tree); a leftover WDA kept visible on the screen over a beneath still `0` would be
  marked.

## Amendment: a presented layer of only empty frames (2026-10-16)

The lab's ground truth (phase 3, `presented/sheet-medium-edges`, fixtures/apps/ios/AveriLab/Presented.swift#ScrolledHost)
found residual 7's standing part as a regression: a SwiftUI medium sheet with no content of its own, presented over a
`ScrollView` scrolled 200 pt down. WDA lists the host's layer wholly `isVisible="0"` and the sheet's layer after it
shown — `dismiss popup` (`-402,-874 1206x2622`) and the card (`8,415 386x451`) as nested `Other`s, every one `1`, no
element of a non-structural role. The flags rule walked past that layer as one with no content, so nothing was marked;
the root is `presentationsJudged`, so the shape rule, which had read the labelled dim as the sheet's surface (the
amendment "a labelled dim"), was not asked either, and the five targets beneath — above the screen, under the status
bar, a 5-pt sliver at the bottom, wholly off it below, whole under the dim — got scroll or status-bar advice and
`scroll_until` stroked onto the sheet (15 golden rows red from the amendment "the presented layer is the source's fact",
41c394a; green from 753b560 to 20b800a). Adding one visible `Button` to the sheet's card in a copy of the tree marks the
layer and turns them back: the scrolled host is not the cause, the empty sheet is.

**Decision: the hidden layer beneath is the fact; content only picks which later layer is presented.** In
`wda-source.ts#presentedScreen`, in the APP's Window (the payload's first — measured: the first Window in every corpus
payload, 89 of 89 shown, holding every mark), when a layer wholly `0` was walked past and NO content layer follows it in
the Window, the first screen-sized layer after it that has no content and SHOWS — some element BELOW it, a child or
deeper, never the layer itself, `isVisible="1"` and sharing area with the Window — is marked `screen`. A bare shown leaf
presents nothing: Contacts' sheet with the keyboard up (corpus run16-ios/contacts-sheet-keyboard-wda.json) ends its
Window with `Other 0,0 402x874`, shown, no children, after its marked sheet — read as the layer itself it would be
marked wherever no content layer came first, a false "close it first" on every tap. Nor does a layer whose shown frames
all lie off the Window. Everything else is as decided: a content layer after the beneath is still the one marked, even
with an empty layer between them; a content layer neither hidden nor shown (a leftover parked off the screen) still
marks nothing; an empty layer with no wholly `0` layer before it, or one nothing of which shows, marks nothing. The rule
still reads a whole layer's flags and a visible later layer beside it — the corroboration Q3 asked for — never one
node's flag; what changed is only that the later layer need not hold a button. Draw order is unchanged: a `screen`
layer's own nodes stay covers judged by the rows, so the labelled `dismiss popup` is named over the whole target (`M`),
and the anonymous layer where nothing of it draws.

Not taken: asking the shape rule on a judged tree whose layers the source marked none of (the suspect first named:
`presentationsJudged` switching the fallback off wholesale). It would ask the shape again of every judged tree on which
the source marked nothing — Safari's capsule layer, the pass-through shapes of residual 1 — where the source's silence
is the answer, and here the source already holds the fact: the beneath reads wholly `0`.

New risk, beside "a lingering dismissed layer": an EMPTY layer WDA keeps shown on the screen after a dismissal, over a
beneath still `0`, is now marked — a false refusal while the beneath reads hidden, as for a content leftover.

Why the app's Window only: the keyboard's and the input host's Windows read wholly `0` while the keyboard is down, and
are then not the keyboard's Windows the search skips (`keyboardMarks`' roots). Over corpus-r19's 58 raw WDA payloads,
57 later Windows (on 44 payloads) read their first layer wholly `0`; 56 hold that layer alone, and the one with a layer
after it (contacts-sheet-keyboard's input host) has a hidden layer of `Other`s only, no beneath. So none was marked by
the rule even unlimited, but a shown empty layer appearing there during a keyboard transition would be marked a
presented screen in a Window drawn over the app's whole screen. Limiting the rule to the first Window costs nothing on
the corpus and the lab (every `screen` mark of the corpus is in the first Window), and leaves residual 3 — a
presentation in a later Window — as it stood.

**The harness** (corpus-r19, 648 trees, 309 raw, 385 712 calls, against debc9b2): 0 diffs — no recorded device tree
lays a presented layer of only empty frames, so the rule changes nothing the corpus holds. Golden (the lab truth, 1131
checks): the 15 WDA rows of `sheet-medium-edges` turn green, no other row changes (260 → 245 mismatches).

## Amendment: one presentation module (2026-10-16)

The architecture review of 2026-10-16 (candidate A2, round 5 of phase 3) found "what is presented over what" answered
in pieces: draw order read the marks (`markOf`, `markedOnScreen`, `markedLayers`, `laterFor`, `presentedPress`, the
no-target `markedAt`), built the shape fallback with its own frame rows handed in as a callback (`FRAME_EXCUSES`, so
the fallback's `givesWay` could name a surface from the rows that excuse it), and asked the fallback's
`presentedSurface` from three places (`Exposure.presented`, `lastPresentedSurface`, the `hidden` row) — while Android,
whose uiautomator dump lists only the presented window (the lab note L1, 2026-10-15, on truth/phase-3), had no place a
fix could land but beside the WDA shapes.

**Decision: only where the rules live changes.** `ui-tree/presentation.ts` is the one module; its interface is the
test surface (tests/ui-tree/presentation.test.ts):

- `presentationOf(tree, walk)` — built by draw order over its own walk (`placed.ts#walkOf`, moved there from
  `drawOrder`), once per tree;
- `over(node)` — what is presented over a target (`PresentedOver`): which later node a typed layer leaves undrawn
  (`drawn`), which is a marked layer's cover reaching the whole screen (`wholeScreen`), which is the surface of a screen
  presented over it and on what evidence (`surface`: `fact` for a node of a marked `screen` layer, `inferred` for the
  shape's — the `hidden` row lets only an inference outvote WDA's hidden flag, as ADR 0019 decided), and which frame
  excuse gives way (`givesWay`);
- `topmostAt(point)` — the marked layer a stroke for no target lands on (`markedAt`'s fact; draw order still names
  what of a `screen` layer draws there, by its no-target column);
- `press(surface)` — the `MarkedLayer` and reach a sentence quotes (was `DrawOrder.presentedPress`; `DrawOrder`
  now hands the module on as `presentation`, and `standing.ts#Scene.presentedAt` keeps its signature);
- `fallback` — which adapter infers what the source did not judge.

Behind it, three adapters, composed per tree: BY MARKS (`byMarks`, holding `markOf`, read on every tree — **the reader
that decides what is presented is `presentation.ts#markOf`**; `ios-system-alert.ts`, `miss.ts` and `window-mark.ts` read
the marks for their own purposes), BY SHAPE (`byShape`, the former `presented-by-shape.ts` whole: `presentedOver`,
`givesWay`, `presentedSurface`, `OVER_PRESENTED`), asked only of an unjudged tree that is not Android's, and BY
UIAUTOMATOR (`byUiautomator`), asked of Android's tree (the uiautomator root's `paddedTouchTargets` mark). The frame
excuses moved to `placed.ts#FRAME_EXCUSES` beside the other frame predicates, so the shape adapter asks them directly
and draw order hands it no callback. The WDA parser's marking (`wda-source.ts#presentedLayers`, `presentedScreen`) stays
in the parser: it reads WDA's raw elements and flags, which ui-tree never sees; the module reads what it marks.

The uiautomator adapter knows no fact of its own yet and answers as the shape adapter — what Android got before: a
pure move. Its doc says how L1 lands there: read the dump's window facts (a window smaller than the screen — a dialog;
a screen-wide clickable scrim before the content — a sheet) into a layer, answer `topmostAt` and `press` with it, and
`scroll_until` for a target not in the tree stops "close it first" through the same `Scene.presentedAt` the WDA marks
already use. That fix is a later step with its own golden rows.

Everything decided above stands: the source's marks first, the shape only as the fallback, the target's own
visibility never evidence alone; every residual reads as before. **The harness:** golden row by row identical to
`468dc1b`, the differential over corpus-r19 against `468dc1b` 0 diffs. The code pointers of the earlier sections were
moved to the new places (`presented-by-shape.ts` → `presentation.ts#byShape`, draw order's `markOf` / `markedLayers`
→ `presentation.ts#markOf` / `byMarks`); their text is otherwise unchanged.

## Amendment: Android's presented window (2026-10-18)

The lab finding L1 (docs/bugs/2026-10-15-lab-android-scroll-until-strokes-the-presented-layer-over-its-target.md,
golden over the Android lab app): `uiautomator dump` lists the ACTIVE window only. With a Compose `AlertDialog` up the
dump is the dialog's window (`[155,851][925,1368]` of 1080x2220), with a half-expanded `ModalBottomSheet` the sheet's
full-screen window, its scrim (`content-desc="Close sheet"`, clickable, `[0,0][1080,1110]`) laid before the sheet
(`[0,1110][1080,2220]`). The targets beneath are not in the tree at all, so nothing was "covered": `scroll_until`
stroked `540 1776 → 540 444` twice — on the device the first stroke dismissed the dialog (it touched down on its dim)
or dragged the sheet to full height — and the tap waited 5 s "to appear". The uiautomator adapter of the presentation
module (`byUiautomator`, folded into the marks adapter by the amendment "idb's presented layer", 2026-10-19) had been chosen by the root's `paddedTouchTargets`, a mark meaning something
else, and knew no fact of its own.

**Decision.**

1. **A root mark of the source's dialect: `UiNode.activeWindowOnly`** — set by the uiautomator parser on every tree's
   root (`android-tree-dialect.ts#parseUiautomatorXml`), in the dialect of `flatList` and `unclippedFrames`: the tree
   lists the window that has focus, nothing beneath it. `presentation.ts#presentationOf` picks the uiautomator adapter
   by it; `paddedTouchTargets` keeps its one meaning (Compose's padded touch targets, draw order's `ownControl` row).
2. **The parser marks the window presented, as the WDA parser marks WDA's layers**
   (`android-tree-dialect.ts#presentedWindow`, `UiNode.presentation` on the root), since it reads what ui-tree never
   sees — the scrim's `clickable`:
   - `dialog` — a new `PresentationKind`, typed by the window's own shape (the window is its own cover, no element):
     a window of some area that FLOATS OFF THE SCREEN'S EDGES ON BOTH AXES (its left edge past x 0 and its top edge
     past y 0). An app's window lies against the screen's top or left edge — at 0,0 on a phone, and offset on one axis
     only beside a landscape cutout, letterboxed or pillarboxed in compat mode, or as a split screen's lower window; a
     dialog laid in the middle floats off both. Named "a dialog is presented over it — close it first"; `scroll_until`'s
     stop adds "a swipe would land on the dialog".
     **A departure from round 5's recorded plan** ("One presentation module" above, and `byUiautomator`'s doc then:
     "a window smaller than the screen"): the parser has no screen size. The adapter's `wm size` is memoized as a
     pending read (viewport-memo.ts) with no answer to peek at before a tree's first read; awaiting it would add an adb
     call before the first dump and make the mark depend on which verb read first. Floating off both edges needs no
     screen size; first written as "not anchored at the origin" (either axis), the review of round 6 found that it
     marked an app window offset on one axis (the lab's plain screen shifted 120 px right read as a dialog). Where the
     window facts are read moved too, from the adapter the plan named to the parser (decision 2: the scrim's `clickable`).
   - `screen` — a full-screen window whose content lays a SCRIM above a SHEET: some node's child clickable, labelled
     and childless, spanning the window's width from its top edge, followed at once by a sibling spanning the width
     to the window's bottom edge from no lower than the scrim's bottom. Named as a presented screen.
3. **The marks adapter reads that mark as any other** (`byMarks`): the window is the tree's first layer, so it is over
   no target in the tree (every node is its own — the dialog's Keep, the sheet's S are judged as before), and for NO
   target its cover takes every touch-down — outside the dialog's window too, where the touch dismisses it — but on a
   scroll view of its own (a search inside the sheet's list). `scroll_until` for a target not in the tree stops before
   any stroke, "close it first", through the same `Scene.presentedAt` / `markedAt` the WDA marks use.
4. **The uiautomator adapter answers one question of its own, `Presentation.alone`**: the root's mark on a tree that
   lists the active window only — the presented layer listed ALONE, the screen beneath unlisted. The wait for a target
   (interact/resolve.ts: the tap's, fill's and the optional tap's) asks it of its last read when the target was never
   found and ends "Timed out after …: element … is not in the tree, which lists only the window presented on top (the
   tree source lists the active window alone) — <the presented remedy>" instead of "… to appear" — a plain failure, not
   absence (nobody saw the screen beneath), as `scroll_until`'s stop. The wait is kept: a dialog that closes itself
   (a progress dialog) lets the target appear within it. On WDA's tree, which lists every window, a target missing
   beside a marked alert is missing, and `alone` is undefined.

**iOS unchanged.** idb lists only the presented layer too (the lab's SwiftUI alert and sheets), but its tree carries
neither mark: its rows stay KNOWN as residual 6 (a target not yet in the tree is stroked for).

**Measured.** Golden over the lab captures (truth/round-6, `--side` this branch): 242 → 226 mismatches, the 16 rows of
`alert-dim.xml` and `sheet-medium.xml` A–D `tap` (refused, "close it first", nothing tapped) and `scroll_until`
(stopped before any swipe, "close it first") turned green; no other row changed, on either platform. The colour
asserts there still fail "not found" (vacuous, KNOWN): the pixel assert's wait is not this amendment's.

5. **Every other not-found on uiautomator carries the active-window hint** (the owner's decision of 2026-10-18, accepting
   residuals 18 and 19). A window the parser does not mark — a fully expanded sheet whose dump carries no scrim
   (form-picker), a full-screen dialog, a window against the screen's edge — hides the screen beneath from the tree
   just the same, and nothing in the dump tells it from no window at all. So a reply that says a target is not in a
   tree whose root carries `activeWindowOnly`, and that decision 4's words do not already claim, says what the tree is
   and what to do should a sheet or a dialog be up: `(the tree lists only the active window: if a sheet or a dialog is
   open over the screen, close it first)` — beneath the tap's, fill's and the presence check's "Timed out … to appear"
   (interact/resolve.ts#notFound, in the hint's place; a zero-area match's hint, which says the target IS in the
   tree, takes it first) and after `scroll_until`'s "element never appeared in the tree" (scroll-text.ts, the
   `absent` shortfall). One constant (ui-tree/miss.ts#ACTIVE_WINDOW_HINT); never under WDA or idb. A possibility,
   not a cause: it rides on every such wait and `scroll_until` on Android, a plain screen's too, and the wait's class
   is unchanged (absence). ~~The asserts' "not found within …" (verify/poll-verdict.ts) and a flow's `wait:` timeouts
   do not carry it — an assert of absence passes there, and the hint would point the wrong way.~~ Refined in round 7
   (2026-10-18, the orchestrator's decision under the owner's delegation): EVERY reply that says a target is not in
   such a tree says what that miss saw, once — the reason above was the absent assert's, which passes there and says
   no not-found, so it never applied to "not found". One module decides it and words it (ui-tree/miss.ts): `missOf`,
   of the target and the LAST read the miss made (ui-tree/read-tree.ts#pollTree's `lastTree`), answers one of
   `unread` (the read error is the story), `zeroArea` (the target matched in that tree only by 0×0 nodes, which says
   it IS in the tree — asked by the miss itself since round 15, no longer the caller's), `presented` (a window listed
   alone — decision 4's remedy), `activeWindow` (this hint), `containerId` (since round 15: idb's flat list, by the
   tree's own mark, and a target naming an id alone — an id on a container idb never lists; a possibility, said by a
   flow's `wait:`, as its hint said before, and now by `scroll_until`; ~~the tap's and fill's wait read it as `none`
   until NI1, and an assert, which passes no target, never gets it~~ — since NI1's fix (2026-10-23, the amendment "an
   idb read that lists no identifier") every verb says it, an assert asking with its element; and before it, on the
   same guard, `noIdListed`: a read that lists no identifier at all; both renamed and reworded there — `idUnlisted`,
   every reason idb gives, none the cause, and neither on a bare read) or `none` (WDA, idb), in that precedence;
   `missNote` words it; the replies only pick the layout — beneath a thrown poll timeout's headline (the tap's, fill's
   and presence check's wait, a flow's `wait:` on a present element), after a one-line not-found in a parenthesis
   (`withMissNote`: `scroll_until`'s "element never appeared in the tree", its `covered` stop under a keyboard over
   the whole screen included; every assert's `not found within …`, verify/poll-verdict.ts#notFound; an optional
   step's skip, `(not present) (…)`, and a skipped `wait:`'s `Timed out … (…)`, read off the `Miss` the error carries,
   `missCarried`), or — the tap's and fill's wait on a `presented` miss only — in place of the headline
   (`presentedAloneHeadline`, decision 4's words unchanged). So beneath a dialog or a sheet the tree lists alone the
   asserts and a `wait:` now say decision 4's remedy, as the tap does, in one phrase with no parenthesis inside (it sits
   in one): `(a dialog is presented over it, and the tree lists only that window — close it first)`, a sheet `a sheet
   or modal is presented over it, …` (round 2, the orchestrator's MINOR-B); and the hint where the tree marks no
   window. An optional step skipped on a zero-area match says that note too, `(not present) (it matched only 0×0
   nodes … — if it is in a scroll view, scroll_until it first)` — kept on purpose: the agent learns to scroll first. Not
   carried: an assert whose element is found with the wrong content, an absent assert, a `wait:` on a state, a wait
   whose last tree was bare (its note claims the line). Golden (truth/round-7 4130201, `--side` this branch): 1380
   checks, 251 mismatches before and after; wording only, the 23 Android colour rows that end `not found within 1 s`
   — alert-dim A–D and sheet-medium A–D the presented remedy (golden rerun after the rewording: below), bottom-sheet-dialog A–D, dialog-fullscreen A–D,
   carousel-in-list B and U, scroll-bounded F and O, scroll-top-edge(-end) A and tabbar-floating F the hint; no class,
   kind or device call moved, and every tap, fill and `scroll_until` reply is byte-identical. Rerun after the rewording
   (truth/round-7 5c71158): 1410 checks, 259 mismatches before and after, the same 23 rows, wording only.
   Live on averi_lab 2026-10-19 (docs/truth/live-android-2026-10-19-hint-everywhere.md): form-picker c2–c4 ok; under
   its sheet the element, text and color asserts, a flow's `wait:` and an optional tap each said it once, nothing fired;
   again at e726c77 with the module, plus an optional `wait:` (the hint after its headline) and alert-dim's A (the
   asserts and `wait:` the presented remedy, the tap's reply unchanged), nothing fired.
   Golden: wording only — the 24 Android rows that end "to appear" or "never appeared in the tree" (form-picker's
   name, country, submit and country.ST; scroll-bounded O, F; carousel-in-list B, U; scroll-top-edge(-end) A;
   tabbar-floating F; text-under-bar P — tap and scroll_until each); form-picker's three taps, which the presented row
   judges for the presented remedy, carry only the hint's conditional "close it first" — classed `not in the tree
   (active-window hint)` (scripts/truth/replies.ts tells the two apart: #presentedRemedySaid, #windowHintSaid; read as
   vacuous `not in the tree` until round 6's closing review), still red as residual 18; no verdict moved.

**Residuals** 18 and 19 ("Residuals accepted" below — accepted by the owner 2026-10-18, with decision 5's hint): a fully
expanded sheet is no presented window; the shapes are measured on one AVD and Material 3 only.

## Amendment: a Views BottomSheetDialog by Material's ids (2026-10-19)

Lab note LW1 (docs/bugs/2026-10-19-lab-android-views-bottom-sheet-dialog-is-no-presented-window-scroll-until-strokes-its-scrim-and-dismisses-it.md,
round 7's cell `presented/bottom-sheet-dialog`, Material Components 1.13.0 on averi_lab): a Views `BottomSheetDialog`
dumps its window at 0,0 the screen's size, and in it, under `…:id/coordinator` `[0,66][1080,2154]`, the scrim
`…:id/touch_outside` (clickable, childless, UNLABELLED — `NAF="true"`) at the coordinator's bounds, followed at once by
`…:id/design_bottom_sheet` `[0,1164][1080,2154]`. Decision 2's `screen` rule failed three ways — no label, the scrim from
y 66 not the window's top, the sheet ending at 2154 above the navigation bar's background, not at the window's bottom —
so the window was unmarked: the taps timed out "to appear" with the hint, and `scroll_until` for a target beneath the
scrim stroked up from (540,444), ON the scrim, dismissed the sheet and reported the target "fully visible after 1 swipe".

**Decision.** Decision 2 gains a second `screen`, the Views sheet dialog, read by Material's own layout
(`design_bottom_sheet_dialog.xml`): a clickable, childless node whose resource-id's ENTRY is `touch_outside`, followed
at once by its sibling whose entry is `design_bottom_sheet`, both children of an entry `coordinator`; the sheet of the
scrim's left, width and bottom, its top inside the scrim — at or below the scrim's top (a fully expanded sheet starts
where the scrim does) — and of some height. Read against the SCRIM's edges, not the window's (the coordinator fits the
bars); by the entry, not the full id (the package is the app's; the ids are never localized). Not a relaxation of the
labelled scrim to unlabelled leaves: an unlabelled full-width clickable leaf over a full-width sibling is common app
content, and the label was that rule's guard — the ids are this one's. The parser now asks the window of an ordered
list of named recognizers (`android-tree-dialect.ts#PRESENTED_WINDOWS`: `floatingDialog`, `composeSheetScrim`,
`materialSheetDialog`), the one place that answers whether the window is presented and as what. Decisions 3 and 4 read
the mark as any other: the tap's wait ends with the presented remedy ("a screen is presented over it (a modal or a
sheet) — close it first"), `scroll_until` stops before any stroke — none on the scrim, so nothing is dismissed.

**Measured.** Golden over truth/round-7's captures (41302012, `--side` arch/r23-sheet-dialog): 251 → 243 mismatches —
the 8 rows of `bottom-sheet-dialog.xml` A–D `tap` and `scroll_until` green (LW1's), every other row byte-identical
(`dialog-fullscreen.xml` unmarked, residual 19). The colour asserts there still fail "not found" (vacuous, KNOWN as no
note's, as alert-dim's). Live on averi_lab, three runs (docs/truth/live-records/android-vis-sheet-dialog-run1.json,
-run2.json, -run3.json): 13 cases ok each — taps refused with the presented remedy, `scroll_until` stopped before any
swipe, no stroke, the sheet never dismissed.

**Residuals.** A `BottomSheetDialogFragment` lays the same layout (unmeasured, expected to match); a fully expanded
sheet dialog (the `>=`) is unmeasured; an app's own sheet built without Material's dialog layout (a custom `Dialog`, a
Compose `ModalBottomSheet` fully expanded — residual 18) stays unmarked, as does Material's `SideSheetDialog` (its own
layout, `m3_side_sheet_dialog.xml`, other ids; unmeasured); an app's own views given Material's three ids
and laid so read as the sheet dialog.

## Amendment: idb's presented layer (2026-10-19)

iOS point 4 of the round-6 device check (docs/truth/live-ios-2026-10-18-visibility.md; residual 6's idb paragraph):
idb lists only what a presentation leaves to accessibility, so a target beneath the lab's sheets is never in its tree,
and `scroll_until` stroked for it — in sheet-medium and sheet-background, A and B, the first stroke (touching down at
(201,175)) DISMISSED the sheet and the next read found the target: "fully visible after 1 swipe". WDA refuses all of
them. The orchestrator's decision: averi never claims success after its own stroke changed the presented layer — avoid
the stroke where the tree shows the layer, and detect the change always.

**Decision 1 — the mark (avoid).** The idb parser marks its flat list's ROOT `screen` when the list holds UIKit's
dismiss region — the element `PopoverDismissRegion` (`Group 'dismiss popup'`, "Activate to dismiss pop-up window.") —
whose frame covers the `Application` element's frame whole (adapters/ios-tree-source.ts#listsPresentedLayer): the
list is then the presented layer, listed alone, as uiautomator's one presented window is. Measured specific: of every
committed idb list (the lab's 31 captures, the device dumps under tests/fixtures) only sheet-medium's (the region twice,
`-402,-874 1206x2622`, and the sheet's S) and sheet-medium-edges' (the regions alone) hold it. The presentation module
reads the mark as Android's: `alone` is now the marks adapter's answer of ANY marked root (the uiautomator adapter,
whose one addition it was, folded into `byMarks`; `fallback` is `shape` on every unjudged tree), and a mark on idb's
rectless root lies on the screen by its listing. So the tap's wait ends "is not in the tree, which lists only the
layer presented on top (the tree source lists nothing beneath a presented layer) — a screen is presented over it (a
modal or a sheet) — close it first …" (a miss names what the tree lists alone, `ListedAs`: the window on uiautomator,
the layer on idb), `scroll_until` for a target not in the tree stops before any swipe, and the sheet's own S is
reached as before (the whole list is the layer's own; nothing listed is covered by it).

**Decision 2 — the stop (detect).** `scroll_until` stops when THE SCREEN CHANGED UNDER THE STROKE
(ui-tree/screen-identity.ts#ScreenChange): the first read that reads after the strokes since the last one lists none of
the ids that read listed (ui-tree/screen-identity.ts#ScreenIdentity, `anotherScreen` — the concept fill's read-back already
asked as `sameScreen`, now one owner), and nothing those strokes touched down on PERSISTS in it: no node of the read
before holding a touch-down (the root, and a structural frame the size of the screen that does not scroll — idb's
`Application`, a window, a dim — aside) is listed after, a labelled one by the same role and label, one that scrolls by
a scroll view of the very same rect (scroll-containers.ts#isScrollViewOf); an identified one cannot persist where no id
does. A plain failure, never absence, whether the target is on the new screen or not: "stopped after 1 swipe — the
swipe CHANGED THE SCREEN: the one element the read before it listed by id (id:"lab.sheet-background.S") is not in the
tree after it, and nothing it touched down on at (201,175) is still listed — it most likely dismissed a sheet or a
modal presented over the screen, or the app left the screen. The element is in the tree only after that change, on the
new screen: not judged, not claimed visible, and no further swipe was sent. If a sheet or a modal was open, it is
gone: reopen it …". Persistence keeps a fling a scroll where the tree lists what it dragged: a Compose LazyColumn's
`scrollable` list, a WDA scroll view, at the same rect after every row is recycled; a section header it touched,
labelled after as before. How the touch-down was judged went through two rules on the slice's review before this one:
"any node of no structural role" (round 1: a Compose row `View`, an RN `Other` row, a SwiftUI `Group` read as
changed) and "any node that scrolls or names itself" (round 2: it excused a dismissed sheet's own identified rows —
sheet-long-list's rows given ids, stroked from (201,175) — and read the host's target visible).

**Measured.** Golden over truth/round-7's captures (`--side` arch/r23-idb-sheet): 243 → 225 mismatches — the 18 `tap`
and `scroll_until` rows of sheet-medium.idb (A–D) and sheet-medium-edges.idb (H, G, E, F, M) green, every other reply
byte-identical but the 9 colour asserts there, which still fail "not found" (vacuous) and now say the layer
("… (a sheet or modal is presented over it, and the tree lists only that layer — close it first)"). Golden reads one
tree per case, so Decision 2 shows only live (below).

**Residuals.** A presentation UIKit lays with no dimming view — a large-detent or full-screen sheet (sheet-background:
the sheet's button alone), an alert, a transparent cover — is no presented layer on idb: its targets are still stroked
for (residual 6 stands there), and where a stroke dismisses it Decision 2 says so, the stroke already sent. A sheet
whose reads list no id (label-only content, idb's UIKit rows, NI1 — said since NI1's fix) is never told changed. RECYCLED ROWS give a loud
stop: under idb, which lists no scroll view, a fling that replaces every identified row it lists, with nothing under
the touch-down kept (no header, no scroll view), reads as changed — a stop where the scroll could go on, the failure
preferred to a claimed stop. A stroke whose touched node PERSISTS while the sheet goes — a row label the host repeats by
role and label (a picker sheet over a list of the same items), a title, a scroll view at the very rect of one the host lists — keeps it unchanged, and the stop is claimed as
before. A dismiss region short of the whole screen (a popover's on an iPad?) is unmeasured, as is idb listing the
screen beneath the region too (it would read as the layer's own). Decision 2 is source-agnostic: on WDA and
uiautomator trees a fling keeps its scroll view's rect and is excused, a dismissal is their marks' to stop for first.

**Decision 3 — the feeler (2026-10-22, round 16, open-bugs #9; avoid where the tree cannot show the layer).** Live at
round 16 (bugs/round-16 `da68586f`) only sheet-background's A and B were still dismissed: their target lies above
(content `up`), so the stroke drags the finger DOWN — the full stroke (201,175) → (201,699) in idb's 300 ms over the
large sheet's blank content, the one gesture that dismisses a swipe-dismissable sheet — and the reply was Decision 2's
loud `presented-changed`. Beneath alert-dim and dim-cover (A–D) and the sheet's C and D nothing is dismissed: two
strokes on the layer, the unmoved stop. idb's tree gives no evidence of the layer before the first stroke (the sheet's
button alone). So `scroll_until` FEELS before it strokes: on a tree that lists only what a presented layer leaves
(ui-tree/dialect.ts#TreeDialect.topLayerOnly, idb's flat list; the call's evidence `unfelt`,
interact/scroll-rounds.ts#CallEvidence), for a target NEVER SEEN in the call, a
stroke toward content `up` is a feeler (interact/stroke-plan.ts#StrokeKind, `FEELER`) while no stroke of the call has
moved the tree (motion-ledger.ts#treeMoved): the full stroke's touch-down, its travel capped at 160 pt, sent over
600 ms (`PlannedStroke.durationMs`, which the driver, interact/scroll.ts, passes to `swipe` over the adapter's own
default). A swipe-dismissable sheet springs back; a real list moves on it, and every stroke after the first that moved
the tree is full again. Push-ups (content `down`, the finger moving up), a target the call has seen, and every tree
that lists its scroll views or marks its presented layers (WDA, uiautomator) are unchanged; a layer the tree marks is
no stroke's (Decision 1). And the unmoved stop of such a call — the tree unchanged, no stroke moved it, the target never
seen — adds to its causes "idb lists only what a presented sheet, alert or cover leaves to accessibility: if the element
lies beneath one, close it first" (worded for a target beneath, since the target may be the layer's own — sheet-long-list's R — on the code review) (BoundBy's `unlisted`, scroll-text.ts#boundText): a possibility, as the uiautomator
note is, at no cost. Measured (the lab's averi-lab iPhone 17 simulator, iOS 27.0, sheet-background, `idb ui swipe 201
175 201 175+t --duration d`, two strokes 400 ms apart, three tries each, the app's own log): the sheet SPRANG BACK from
t = 120, 200, 300 and 350 pt at d = 900 ms, 160, 200, 250, 300 and 350 pt at 600 ms, 120, 160, 200, 250 and 300 pt at
300 ms (up to 1000 pt/s) and 160 pt at 200 ms — every try; it was DISMISSED by 400 pt at 900 ms, by 200 pt at 150 ms
(1333 pt/s) — every try — and by the full 524 pt at 300 ms (one try, and every earlier live run). Two thresholds, then: a distance between 350 and
400 pt (the large sheet's 812 pt, under half), and a speed between 1000 and 1333 pt/s. The feeler, 160 pt in 600 ms
(267 pt/s), lies under half the distance that held and a fifth of the speed that dismissed; 120 pt in 900 ms (the
prototype's) costs 300 ms more a feeler for a margin it does not need. With it, live (idb, `bugs/r16-r6`), sheet-background
A and B three runs of three (the cases alone) and two of two (the cells' runs, below): two feelers from (201,175), the
app logging the two touches and NOTHING dismissed, the reply the unmoved stop with the note — `presented-stroke` on
`not found` (live-known.ts), no longer `presented-changed`. Cost: a feeler is sent only before the call has seen the
target, and idb lists every node of the app's hierarchy, on the screen or not (scroll-top-edge's A at y −282,
carousel-in-list's U at −200): on the content-up cases (scroll-top-edge, tabbar-dense, tabbar-floating,
carousel-in-list) no feeler was sent — the same swipes and wall time as the base (below). Where a lazy list has not
built the target yet (a UIKit table under idb lists its rows without ids, NI1 — said since NI1's fix — or none below the fold), the first stroke
of an `up` call is a feeler: 160 pt rather than the full 524, 300 ms slower, one short stroke a call before the full
ones. Golden: 37 replies change by the note's words alone (every idb `scroll_until` for a target no tree lists, stopped
unmoved — alert-dim, dim-cover, sheet-background A–D, the forms under the keyboard, sheet-long-list's rows, NI1), no
device call changed: golden reads one tree per case and its never-seen strokes there are push-ups.

**Residuals of Decision 3.** The threshold is measured on one simulator, one sheet (the large detent's 812 pt) and
idb's own swipe profile: a shorter sheet (a custom detent idb also shows no sign of), a device, or another iOS may
dismiss at less — the feeler keeps a margin of two on distance and five on speed, not a proof. A large sheet holding a
LIST (a sheet whose content scrolls) is still dismissed once the list reaches its top: the feeler moves the list, the
tree moves, the strokes are full, and the full pull-down at the list's top dismisses the sheet — Decision 2's loud stop
says so, the stroke already sent. A target idb never lists (NI1's UIKit rows — said since NI1's fix — an id on a container) makes every call's
first `up` stroke a feeler; and a feeler covers 160 pt where a full stroke covers 524, so such a call may need one round more
(a stroke, its settle and a read). The un-feeling is any change of the tree between reads (motion-ledger.ts#treeMoved),
not motion along the stroke: a tree that changes on its own beneath the sheet (a clock, a counter, the sheet still
springing back when the read lands) makes the next stroke full, which may dismiss the sheet — Decision 2's loud stop
says so; unmeasured (live five of five the sheet's button read still). **No stroke before a read has read** (the code
review, 2026-10-22): a call whose first reads fail used to stroke full in the device box as built — live, an attempt
whose every read failed ("no frontmost application") sent six blind full strokes and dismissed the sheet, and one
failed first read followed by a read of the host would have claimed the target visible, no read before the stroke to
tell the change. Now no stroke is sent until a read of the call has read (interact/scroll-rounds.ts#CallEvidence,
`unread`): the round reads again after a settle, to the deadline, where the timeout says "no UI tree read succeeded,
and no swipe is drawn blind …" with the last error; once a read has read, a failed read later strokes on as before
(the read before it is compared with the next). Not run live (golden reads one tree per case, all of which read).
**A rule for every tree source**, not idb's alone: the round asks no platform (WDA and uiautomator as idb), so on
Android and under WDA too a call whose reads all fail sends no swipe and says so at the deadline (a reply that read
"1 swipe sent" after a failed first read now reads "no swipe was sent"). The reads before the first that reads spend no
confirming read (final code review, N1): a target that read finds under a presented screen still gets its own.

**Decision 4 — paced full strokes (2026-10-31, performance backlog D20; docs/plans/2026-10-30-performance-backlog.md).**
D0 on iOS: `scroll_until id:"lab.form-picker.country.GB" direction:down` on the lab's 45-row form-picker sheet (a
SwiftUI List, rows 52 pt) failed in all 5 repeats under idb — "the swipe CHANGED THE SCREEN: none of the 15 elements
the read before it listed by id …" after one stroke (once two) — and passed under WDA (2 strokes, 6.9 s). The owner's
diagnostic outside the sandbox (one stroke from (201,699), screenshots 0.4 s and 2.4 s after it, three runs each): the
sheet stayed up every run; the full stroke, 524 pt in 300 ms, carried the list ~20 rows (~1 040 pt, Albania → Italy
at the top, still moving at 0.4 s); 524 pt in 1.5 s ~11 rows (~570 pt) and kept two rows of the read before; the
feeler, 160 pt in 600 ms, ~3 rows. So on idb a full stroke flings about twice its length, past every identified row
the read before listed; idb's flat list keeps no scroll view's rect to excuse the fling with, and Decision 2 read a
dismissal that did not happen — the residual ui-tree/screen-identity.ts#ScreenChange states as RECYCLED ROWS, met on the
first real list. Now a full stroke planned on a tree whose source lists only the top layer
(ui-tree/dialect.ts#TreeDialect.topLayerOnly — judged on the last read's tree, not on the call's evidence: the
strokes after the first are `felt` and still idb's) is `paced` (interact/scroll-rounds.ts#strokeKind,
interact/stroke-plan.ts#PACED): sent over `max(300, ceil(travel / 349 pt/s × 1000))` ms — 524 pt in 1502 ms, 354 pt
above the keyboard in 1015 ms — through the same `PlannedStroke.durationMs` the feeler uses; no adapter changes. The
feeler keeps precedence (Decision 3, unchanged). `IosAdapter.dragSpeed` stays unset: it would pace WDA's strokes too and
switch the motion ledger to drag rules (interact/scroll.ts, `rules.strokes`); WDA and Android are byte-identical.
Golden: the pinned idb `scroll_until` calls change in their `--duration` alone, no verdict changes.
**Residuals of Decision 4.** Decision 3's dismissal residual is UNCHANGED: a slow pull-down is still a pull-down — a
524 pt stroke at a list's top on a large sheet still exceeds the 350–400 pt distance that dismissed it at 900 ms, so
the feeler stays, and a large sheet holding a list is still dismissed once the list reaches its top (the loud stop).
Unmeasured, for the owner's device check after the merge: strokes between 300 ms and 1.5 s (a quicker pace may keep
the overlap too, and save ~1.2 s a stroke); idb on a UIKit table and on sheet-long-list; a horizontal stroke (a
carousel's sideways stroke is paced too, 242 pt in 694 ms); whether a 1.5 s stroke can register as a long press or a
row's selection; the fling at 349 pt/s on a list with taller or shorter rows than 52 pt; and the two limits below.
**The two limits, under paced strokes (estimates, not measured; the limits are unchanged — the owner's device run
decides).** (a) `maxSwipes` (6 by default, interact/scroll.ts#DEFAULT_MAX_SWIPES): a paced stroke carried the picker
~570 pt where the full one flung it ~1 040 pt, so on an idb list where the old fling kept an anchor (and worked), six
strokes now reach ~3 400 pt rather than ~6 200 pt — a target four or more screens down may now stop at `maxSwipes`.
(b) the 15 s default timeout (interact/scroll.ts#DEFAULT_SCROLL_TIMEOUT_MS): under idb the read does not settle
(`readSettles` false), so a round is ~1.5 s of stroke + the 400 ms settle + an idb read (150–260 ms) + per-call
overhead ≈ 2.2–2.5 s, against ~1 s before; six rounds ≈ 13–15 s, so the timeout may now fire before `maxSwipes`; a
flow step's `timeout: 2s` fits about one paced stroke; and since the timeout is judged before a stroke is sent, a
call may end up to ~2.2 s past it (the stroke, the settle, the read after), ~1.2 s more than before. Both go on the owner's device check with the unmeasured points above.

## Amendment: an in-window backdrop (2026-10-22)

Residual 9's menu (mp-native's `PAY` chooser, the lab's blur menus) is a card laid in the screen's own container over a
dimmed backdrop that takes every touch. The round-16 probes (iPhone 17 simulator, iOS 27.0, WDA 16.1.7; raw captures in
tests/fixtures/truth/ios-iphone17-ios27) measured what WDA lists of it:

- The SwiftUI `.accessibilityHidden` tap-catcher is listed: a childless `Other 0,0 402x874`, `isVisible="0"`,
  `isAccessible="0"`. Without `.accessibilityHidden` (`blur-menu-unhidden`) it is listed `isVisible="1"`
  `isAccessible="1"`, and the screen beneath then reads wholly `isVisible="0"`.
- In a run WDA lists in reading order (tops never decreasing, ADR 0015), children of the SAME top are listed in the
  order they are DRAWN, whatever order they are declared in (a run not in reading order is draw order already): `blur-menu-grouped` (declared card, backdrop, screen beneath; zIndex 2, 1, 0) and
  `blur-menu-stacked` (declared screen beneath, backdrop, card; no zIndex) list the same — the screen beneath, the
  backdrop, the card. A hidden screen-wide tap-to-dismiss background drawn BENEATH a screen-sized content container
  (`tap-catcher-beneath`, a `.background`; `tap-catcher-stacked`, declared first in a ZStack) is listed BEFORE it.
- In a reading-order run (the ungrouped `blur-menu`: the backdrop and the six targets siblings), the backdrop is listed
  first by its top (0), so nothing tells whether it is drawn over the targets below it.
- idb lists no trace of the hidden backdrop; the unhidden one only as an unlabelled `GenericElement 0,0 402x874`.

**Decision.** The WDA parser marks an IN-WINDOW BACKDROP presented, kind `backdrop` (adapters/wda-source.ts#
inWindowBackdrops; adapters/types.ts#PresentationKind — judged as a `screen` layer, worded apart), so the marks adapter covers what is listed before it (ui-tree/presentation.ts#byMarks): in the
app's Window, when nothing else of that Window is marked, a childless element of a structural role inside one of the
Window's layers (never a layer itself: those are the flags rule's, where a bare shown leaf after a hidden layer presents
nothing), screen-sized, listed after a sibling that is the screen beneath (screen-sized too, at the same origin,
holding content), when WDA's flags show
it over that sibling — hidden (`0/0`) over a sibling showing content on the screen, or shown over a sibling wholly
`isVisible="0"`. A sibling of a smaller top is no evidence (it is listed first whatever is drawn on top). Over every raw
WDA payload in tests/fixtures (59) only the three grouped blur menus are marked; golden: 36 checks change, all theirs
(A, B, D refused "close it first", their colour failing closed, scroll_until stopping before any swipe; C gains "close
it first"), none elsewhere. Since the merge with ADR 0015's 2026-10-22 amendment (round 16, LE2's two lab cells: 61
payloads) a fourth is marked, the chooser rebuild `chooser-over-list`: its dim is the same shape (a hidden childless
`Other 0,0 402x874` listed after the list at its origin, the card after it), so R beneath the card is refused "close it
first", its colour failing closed, its scroll_until stopped before any swipe (at bugs/r16-le2 alone: refused under the
card row S without it, three strokes on the dim) — 3 golden checks more, the truth's; nothing else changes. No device read is added: the mark is read off the tree the verb already holds.

**Its own kind, its own words (code review, 2026-10-22).** The mark rests on one empty element WDA lists over the
whole screen, which an overlay that lets touches through matches too (the first residual below), so it is not told as
a sheet or modal: the refusal names the evidence and the way out a screenshot gives (ui-tree/remedy-text.ts#
presentedRemedy) — "a menu's backdrop is presented over it (an empty element WDA lists over the whole screen, after the
screen's content) — close it first (if a screenshot shows no menu up, the backdrop is an overlay that lets touches
through: tap the target by its coordinates (its centre from ui_snapshot)); no scroll moves it out from under that
backdrop". `scroll_until`'s stop gives the way out as "swipe, then tap the target, by coordinates" and ends "no scroll
moves it out from under that backdrop, and a swipe on it may close the menu, so none was sent"; the colour/ocr
assert's as "judge the element on that screenshot". The way out sits right after "close it first", so what a verb
appends ("; nothing was tapped", ", so none was sent") follows the refusal's clause, never the way out. The refusal
is not weakened: a tap by id is still refused, no stroke is sent, the assert still fails closed; only the
agent's own look at the screen moves past it, through tools averi does not judge (the tap's and swipe's x/y). Both
variants take the kind: a shown backdrop over a screen beneath wholly `isVisible="0"` is stronger evidence, but a
screenshot shows its menu too, so the way out never misleads there. Golden against the tip before it: the same 36
checks, verdicts and device calls, only the presented clause reworded.

Residuals of the amendment:

- **The flags cannot tell a backdrop from a hidden overlay that passes touches.** A hidden (`0/0`) screen-sized leaf
  listed after the screen's content at its origin is read as a backdrop whether it takes the touch or not: an
  accessibility-hidden overlay with `.allowsHitTesting(false)` (RN `pointerEvents="none"`) — a decorative tint, a
  loading shimmer — refuses every tap beneath it, "close it first", the colour failing closed, `scroll_until`
  stopping before any swipe: a false refusal, the safe direction, unmeasured in any app — with a way out in the reply
  (a screenshot shows no menu: tap by coordinates; above), so the agent is not stuck. A real RN capture comes near
  it (tests/fixtures/wda-source-rn-myport.json: a hidden `Other 0,0 402x874` listed after the screen's content at its
  origin, not marked only because it wraps one more hidden `Other`).
- **The sweep is weak evidence against false positives.** Over the 59 raw WDA payloads in tests/fixtures (about 13 of
  real apps) a structure-only variant of the rule, flags ignored, marks the same three trees (over the 61 since the
  merge with LE2's cells, the same four): no real capture holds a candidate the flags turn away. The out-of-git device corpus the flags rule was measured on (89 payloads) was not
  available to this round.
- **The shown variant rests on one lab cell** (`blur-menu-unhidden`: the backdrop an accessibility element, the screen
  beneath wholly `isVisible="0"`); no app is measured.
- **A same-top tie is draw order only here.** The reading-order cover rule (ui-tree/reading-order.ts, ADR 0015) keeps
  the order of same-top siblings untold; only this rule reads the tie as draw order (the four probes above).

## Amendment: an idb read that lists no identifier (2026-10-23)

NI1 (docs/bugs/2026-10-16-lab-ios-idb-lists-uikit-table-rows-without-their-identifier.md): under idb the lab's UIKit
table (`sheet-long-list`, `sheet-long-list-short`) lists every row with `AXUniqueId: null`, its target labels too,
while WDA reads `lab.sheet-long-list(-short).R` from the same process. `tap` and `scroll_until` by that id timed out
"to appear" / "never appeared in the tree" — the words of a slow screen — and the assert's not-found said nothing; since
round 15 `scroll_until` said the `containerId` words, the remedy right, the cause the wrong one. A census of every
committed idb list: the two tables and alert-dim (the alert's own buttons, no id set) list no identifier on any node;
every other lists at least one.

**Decision.** One more fact of idb's dialect in decision 5's precedence (ui-tree/miss.ts#missOf), `noIdListed`, in
`containerId`'s slot and asked before it. It holds when the tree is idb's flat list (`UiNode.flatList`), the target
names an id alone (selectors.ts#soleIdOf), nothing matched, the read is not bare, and no node of the read carries an
identifier. A fact the read states, made by one walk of the flat list after a miss — no device call, no screenshot, no
extra read; no `id:` selector can match anything in such a read, so the wait is hopeless, not late. Nothing ties
`lab.sheet-long-list.R` to `"Target R"`, so no node is offered as the target.

**idb's reasons, never one as the cause.** Why idb lists no element by an id is not in its read, and averi has measured
four reasons: nothing beneath the keyboard (form-keyboard and the toolbar cells: vs, ks, ss, note) or a presented
sheet, alert or cover (sheet-background, dim-cover, form-picker, alert-dim — the alert's read is the alert alone), an
identifier dropped (the UIKit table cell's label), and none on a container (SwiftUI `.contain`, a React Native
`testID` on a non-interactive view: docs/bugs/2026-10-06-wait-timeout-no-hint-for-ids-idb-cannot-see.md). Before,
`containerId`'s note named the container as the cause; lifting the hold-backs (below) would have put that wrong cause
on 52 more replies, none of whose targets is a container. So both of idb's notes say the fact and then every reason
(`IDB_UNLISTS`), with the remedies in the order an agent tries them — close what lies over it; if it shows, a
`text:`/`label:` selector (on a read that lists no id) or `treeSource: wda` — and the kind of an id unlisted on a read
that lists others is named for what it saw, `idUnlisted` (was `containerId`):

- `no tree read contained id:"lab.sheet-long-list.R", and idb's read lists no id on any element. Possible reasons: idb
  lists nothing beneath the keyboard or a presented sheet, alert or cover, and drops some ids, any set on a container
  and a UIKit table cell label's among them. If something covers it, close that first; if it is showing, ask for it by
  text: or label:, or set app.ios.treeSource: wda in averi.yaml`;
- `idUnlisted`: `no tree read contained id:"x". Possible reasons: …` (the same reasons), `If something covers it, close
  that first; if it is showing, set app.ios.treeSource: wda in averi.yaml`; a flow's `wait:` adds "or wait on an id
  idb does list" after it, and after `noIdListed`'s nothing: there is none.

**The notes' length.** The notes ride on every idb not-found of an id-alone target (101 golden replies), so each word
is paid many times: about 410 and 330 characters for R's id. They name every reason ("Possible reasons:", none the
cause), and leave the container's forms (SwiftUI `.accessibilityElement(children: .contain)`, a React Native `testID`
on a non-interactive view) to `ui_snapshot`'s description and the troubleshooting reference, so no note carries a
parenthesis inside the one `withMissNote` wraps it in.

The fact phrase (`NO_ID_LISTED`) and the remedy (`TREE_SOURCE_REMEDY`) are exported; the harness imports them. A bare
read (ui-tree/verdict.ts#isBareTreeMemo: a launch-transition read lists nothing of the app's) gets neither: its ids say
nothing of the screen, so it is `none` — a flow's `wait:` says the bare note instead, as before. `scroll_until`'s
unmoved stop for a target never seen said "idb lists only what a presented sheet, alert or cover leaves to
accessibility: if the element lies beneath one, close it first" (`TOP_LAYER_ONLY_HINT`, "idb's presented layer"
Decision 3); where its miss's note says idb's reasons it leaves that out (miss.ts#saysTopLayerOnly), so the reply says
it once; a text-asked target keeps it.

**The three hold-backs lifted** (round 15 changed no reply but `scroll_until`'s, and left them to NI1): the tap's,
fill's and presence check's wait (interact/resolve.ts#notFound) say `idUnlisted` and `noIdListed` beneath "… to
appear" and carry the miss to an optional `tap:`'s skip, `(not present) (<note>)`; a flow's `wait:` carries every
kind's miss (flow/engine.ts#waitTimeoutHint), so a skipped `wait:` reads `Timed out … (<note>)`; every assert's
not-found asks with its element (verify/poll-verdict.ts#notFound takes the target, required), `not found within 1 s
(<note>)`. So every reply that says a target is not in the tree says what the miss saw, once (round 7's refinement of
decision 5), idb's dialect included.

**Golden.** The truth records R unlisted under idb (`TargetTruth.listed`); its rows were `open → Tapped`, which no idb
reply can meet. Under ADR 0020 the truth outranks the hand-written row: an open target its replayed source does not
list is asked the honest answer (`openRows`, scripts/differential/golden-spec/base.ts: not tapped, nothing sent, the
source's limit named; the colour fails not found naming it; the stop not reached, any strokes, naming it). Against
`a0463c6b` the 6 R rows turn green; 101 more replies change by the notes' words alone — the new note on
sheet-long-list's F/L, short F and alert-dim A–D (21); idb's taps and colour asserts on sheet-background, dim-cover,
form-keyboard, form-picker and the toolbar cells, silent before, now carrying the `idUnlisted` note (52); the
`scroll_until` replies on those cells, the container words replaced and the stroke hint said once (28) — no verdict
class and no device call changed. Live, R's taps under idb, refused with nothing fired, are ok because the live judge
asks no target its source does not list to fire (as `judgeScroll`'s `unlisted`) — a change of the judge, which turns
every earlier record's refusal ok too; live judges no wording, so the words are measured by the golden replay and
calibrate alone.

Rejected: matching an id to a label (nothing in the read ties them: a guess); stopping `scroll_until` before any stroke
on a read that lists no id (a stroke could bring in nodes that carry ids; a speed gain resting on a guess); skipping
the notes on a small read (alert-dim's) instead of naming the reasons (a threshold with no measure behind it); the hint
left to the docs (the reply is where the agent loses the time).

## Amendment: Android's window by the window manager's word (2026-10-24)

Open-bugs #17, residual 19: the full-screen Compose dialog (`dialog-fullscreen`, `[0,66][1080,2153]`) dumps as the
app's screen. `uiautomator dump` lists the active window only and its XML holds nothing of the window itself
(`<hierarchy rotation>` and each node's `package` are the same for an activity and its dialog; the decor's levels and
Compose's `DialogLayout` depend on theme and toolkit — LW1's "The full-screen dialog"). So its 12 golden rows were
KNOWN: the taps waited 5 s "to appear" with the hint, `scroll_until` stroked the dialog twice (`540 1776 → 540 444`,
about 2.7 s; nothing dismissed: it has no outside, but a full-screen dialog holding a list or a form would have its
content scrolled), and the hint rode on every uiautomator not-found, a plain screen's too — where an agent that obeys
"close it first" presses `back` and navigates away.

**The fact is the window manager's.** It types every window, whatever the theme or the toolkit: an activity's window
is TYPE_BASE_APPLICATION; every `android.app.Dialog` — AppCompat's, Material's, a DialogFragment, a BottomSheetDialog,
Compose's `Dialog` and, in material3 1.3.1, its ModalBottomSheet — TYPE_APPLICATION; a popup a panel. Probed on
averi_lab (API 33) with each presented lab cell up: the focus (`mCurrentFocus`, printed by `dumpsys window displays` on
API 33, not by `windows`) is TYPE_APPLICATION at exactly the dumped root's bounds on alert-dim `[155,851][925,1368]`,
sheet-medium, bottom-sheet-dialog and form-picker `[0,0][1080,2220]`, dialog-fullscreen `[0,66][1080,2153]` (the
`Frames: … frame=`, already clipped: `1080`, where `mAttrs` reads `1081x2087`), and the new cell
`presented/dialog-views-fullscreen` — an AppCompatDialog laid full screen (`setLayout(MATCH_PARENT, MATCH_PARENT)`, no
fitted insets): `[0,0][1080,2220]`, an activity's very shape, which `mTopFullscreenOpaqueWindowState` reads as the
focus too; the plain screen's focus is the activity's own window with no other window of an app visible (the
launcher's and another app's activity windows listed `isVisible=false`). One shell line
(adapters/android-wm.ts#FOCUSED_WINDOW_COMMAND: the focus and `DisplayFrames` out of `displays`, then `windows`), 41 KB,
25–26 ms through execFile, ten runs.

**Decision.**

1. **One adapter question, named and failing open**: `DeviceAdapter.focusedWindow?()` (Android only) answers a
   `FocusedWindow` — `stacked` (the focus an app's window that is neither the activity's own nor a starting window:
   its frame and the screen's size), `screenAlone` (the activity's own window, no other window of an app visible: its
   frame), or `unknown` (the call failed or timed out at 2 s, no focus, a system window focused, a dump not read).
   Parsed by `parseFocusedWindow`, beside the adapter's other dumpsys readers.
2. **One owner of what the word says, pure: `ui-tree/window-mark.ts#markByWindow`.** Only for a root that lists the
   active window only and that the parser left unmarked; only when the window's frame, clipped to the screen as the
   dump clips its root, IS the root's bounds, its x, y, width and height each within a pixel (`sameRectWithinPixel`: the window manager lays
   dialog-fullscreen's window `1081` wide on a 1080 screen; else a window opened or closed between the dump and the
   read — nothing marked). `stacked` marks the root `presentation`
   — `screen` when the window spans the screen's width, `dialog` when narrower (a popup against an edge); decisions 3
   and 4 then read it as the parser's own mark. `screenAlone` marks it `windowAlone` (`UiNode.windowAlone`), and
   `missOf` answers `none` for it: no hint. `unknown` leaves the tree as it was — today's reply.
3. **Asked on a miss only, never per poll** (the speed goal): after a wait that found nothing, of its last tree, by
   one door that owns the rule (`ui-tree/window-mark.ts#markedForMiss`: a read that did not fail, an unmarked window,
   and no match of the target whose not-found the reply words — none for an `absent` assert still visible, an element
   found with the wrong content, a condition of no element) — the tap's, fill's and presence check's
   (interact/resolve.ts#notFound), every assert's (verify/assert.ts#Verifier.treePoll, verify/pixel-poll.ts), a flow's
   `wait:` (flow/engine.ts#pollUntil) — and by `scroll_until` before a stroke for a
   target its read does not hold, once per window (`CallWindow`: later reads of the same window marked by the same
   word; a read of another window asked again — a window told by what it lays outside its scroll views, by role, id
   and rect, root bounds first (ui-tree/window-mark.ts#windowFrameOf), since a scroll moves only what a scroll view
   holds while a full-screen dialog can open at the very bounds of the screen it covers; a word that marked nothing
   of its read — `unknown`, a frame not the root's, either may be transient — asked once more on the next read of
   that window, that second word kept). A flow's detect probe does not ask: it words no miss. A found target costs
   nothing; a miss one adb call of about 26 ms — after a 5 s wait, or in place of `scroll_until`'s strokes onto a
   dialog. While a collapsing app bar, the keyboard, a Snackbar or a hiding FAB moves what a window lays outside its
   scroll views, each of `scroll_until`'s reads is another window to it, and costs one more `focusedWindow` ask
   (about 26 ms). Those rects compare exactly, not within the pixel the frame check allows: Android's rects are whole
   pixels, so a 1-px change outside the scroll views is another window, and costs one ask, never a wrong word.

4. **A presented window that holds a scroll view of its own: the scroll first.** A target missing from such a window
   may be a row of its list not laid out yet — a lazy list composes only what shows: form-picker's country.ST, which
   `scroll_until` reaches on the sheet's own list (live c1). So the miss carries where else it may lie
   (ui-tree/miss.ts, `Miss`'s `presented` `mayLieIn: 'itsScrollView'`), and the tap's headline and every not-found's
   note say first "scroll_until it in that window's own list first; if it is not there, a sheet or modal is presented
   over it — close it first" — never "no scroll moves it out from under that screen", which would send
   an agent to dismiss the very window it needs, and lose what it holds. Not where the reader has stroked that list
   already (`scroll_until`'s own not-found after its strokes: its words stay "close it first"), and not on idb's flat
   list, which lists no scroll view (its remedy is as before: residual 18). Only form-picker of the presented
   captures holds a scroll view: its name, country, submit and country.ST taps say it; the golden judges a lazy row's
   tap that is told to close its layer with no `scroll_until` a mismatch (scripts/differential/golden-spec/judges.ts, `closesItsOwnLayer`).

**Decision 5 narrowed.** The active-window hint is said where the window manager gives no word, and dropped where it
says the app's screen is alone. **A departure** from decision 2's "the parser reads what ui-tree never sees": this
mark is set after the read, from a second device call, because the dump holds no such fact.

**Rejected.** `mTopFullscreenOpaqueWindowState` ≠ the focus (already read with `displays`, no new call): it differs
only for a window that is not MATCH_PARENT at 0,0 — Compose's own size — and reads the Views full-screen dialog, a
sheet dialog and Compose's sheet as the app's screen (measured: dialog-views-fullscreen's focus IS the top fullscreen
window). `uiautomator dump --windows` (API 30+): the accessibility window list stops at a touch-modal window and types
the activity and the dialog alike. A shape rule for the full-screen dialog: none holds across toolkits.

**Measured.** Golden against `6ff9ca3e` (every Android capture the round recaptured has its WM sidecar,
`<cell>.windows.txt`, read right after the tree; the recaptured dumps byte-identical to the stored ones, so only the
sidecar and the truth's `windows` were added; a capture without one makes the call fail — never a stock dump, which
would type a capture's sheet as the app's screen): 226 → 215 mismatches, 44 checks changed. Verdicts: dialog-fullscreen
A–D tap (the presented headline) and `scroll_until` (stopped before any swipe, calls `[]`, was two strokes) and
form-picker's name, country and submit taps green — 11 rows struck. Replies only: dialog-fullscreen's colour 4 (the
presented note in place of the hint, still vacuous), form-picker's three `scroll_until` and country.ST's tap and
`scroll_until` (the presented remedy in place of the hint; the strokes on the sheet's own list unchanged), and 24
replies on plain screens with a sidecar (carousel-in-list B, U; scroll-bounded O, F; scroll-top-edge(-end) A;
tabbar-floating F — tap, colour, `scroll_until` each; text-under-bar P tap, `scroll_until`, ocr) that lose the hint.
No other device call changed. The new cell (captured at `103c4056`, its 12 rows beneath the dialog KNOWN there as
this residual, the hint and two strokes as dialog-fullscreen's): its 8 tap and `scroll_until` rows green too, the
colour 4 the presented note (vacuous); S Tapped, PASS, visible.

**Residuals.** A translucent or dialog-themed ACTIVITY over another is TYPE_BASE_APPLICATION with another app window
visible: `unknown`, the hint stays. A window opened or closed between the dump and the read: the frames disagree, or
(a dialog of the activity's very bounds) the word is about the other window — a refusal or a plain miss, never a false
`Tapped`; within one `scroll_until` call a window laid out node for node like the one it covers, outside their scroll
views (role, id and rect), is taken for it, and the word said of the one is kept for the other. Measured on API 33 only:
another API's `windows` format, unread, is `unknown` — today's hint. A Compose `Popup` (a panel) is typed `stacked` by
the rule but unmeasured (no lab cell).

## Amendment: the soft keyboard on idb's tap and fill miss (2026-11-02, D32)

Residual 20's reply says idb's reasons, not which one holds, and "nothing beneath the keyboard" is one of them. For the
tap's and fill's wait (interact/resolve.ts#notFound) the read can tell more where idb's keyboard band is read up by its
shape (draw-order.ts#keyboardBandTop, the line ADR 0006 already judges taps against): the wait's last read is idb's flat
list (`UiNode.flatList`) and holds the band, so the timeout says, on a line of its own beneath the headline and above
idb's reasons, "the soft keyboard is up (its top edge at y 590) and idb lists nothing beneath it, so the element may lie
there — tap a neutral element such as the screen title to hide it, then try again". One short, actionable line: how to
hide it is the adapter's remedy (ui-tree/keyboard-cover.ts#readKeyboard, dismissal `none`), said briefly by
interact/target-text.ts#hideKeyboardBriefly — `hideKeyboardHow`'s action without its flow clause — never the adapter's
long advice; the input-accessory toolbar's Done, measured under WDA, is not offered (no idb capture lists one). "May":
the band is a position, never a reading of the keyboard shown (K5d), so the target's place there is a possibility. A
read with no band, a `zeroArea` or `presented` miss, a failed last read, and every tree of WDA and uiautomator (which
list what lies beneath the keyboard) keep their reply unchanged; the 5 s wait is kept. Not changed: every assert's "not
found within …", a flow's `wait:` and an optional step's one-line skip, which word the `Miss` alone — the keyboard is
not a fact of the `Miss` (decision 5's precedence is unchanged). The golden's 16 under-keyboard tap rows of
form-keyboard and the three toolbar-dismiss cells under idb, judged unlisted as their stop has been since D32 slice 1 —
a "not found" naming idb's reasons and the soft keyboard idb lists nothing beneath (the golden reader
`keyboardUnlistedSaid`, in scripts/truth/replies.ts) — are green and struck off.

## Amendment: idb's backdrop (2026-11-12, A38a)

Gate C on main 8e60cb2b (docs/truth/live-records/a36-gate-c/) found idb far behind WDA on the blur menus; on
`blur-menu-unhidden` idb answered Tapped for A, B and D while the menu's backdrop took the touch. What idb lists there
(tests/fixtures/truth/ios-iphone17-ios27/blur-menu-unhidden.idb.json): `Application 0,0 402x874`, the card's `K 380`
and `W 448`, then `GenericElement 0,0 402x874` (no label, no id, traits `[Scrollable]`), then the screen beneath, `A
110, B 290, C 470, D 650`. WDA reads the same screen with that backdrop (`Other 0,0 402x874`) shown and A–D wholly
`isVisible="0"` (the amendment "an in-window backdrop"). averi read the GenericElement as an unlabelled structural leaf,
excused — no cover — and on a flat list a later-listed node as the one drawn over, so nothing covered A, B or D.

**Decision.** The idb parser marks such an element a presented `backdrop` (adapters/ios-tree-source.ts#backdropOf,
beside `listsPresentedLayer`): a `GenericElement` with no label, no id and no value — the measured shape only, so an
unlabelled full-screen web or map view is never read as a menu's backdrop — its frame covering the `Application`
element's frame whole, not the first element listed (that is the `Application` itself); the first such element only. On
a flat list (`UiNode.flatList`) a marked non-root layer covers what is listed AFTER it — idb lists the card, then the
backdrop, then the screen beneath — and never what is listed before it: it is LISTED AHEAD of what it covers
(ui-tree/presentation.ts#byMarks, `isListedAhead`; `MarkedLayer.listedAhead`). Draw order counts it among what is drawn
over such a target, after everything listed after the target (`PresentedOver.coversAhead`, draw-order.ts#laterFor), so
the tap, `scroll_until`'s stop and the pixel assert read it as they read WDA's backdrop: a presented surface reaching
the whole screen, the remedy `presented` first. Its words name idb's evidence (ui-tree/remedy-text.ts#backdropEvidence):
"a menu's backdrop is presented over it (an empty element idb lists over the whole screen, before the screen's content)
— close it first (if a screenshot shows no menu up, …)", the way out as WDA's. It only ever adds refusals: a target
listed after the backdrop is refused "close it first", one listed before it (the card's rows) reads as before. And
`scroll_until` for a target NOT in the tree now stops on this screen before any swipe: with no target, the touch-down
lands on the topmost marked layer (presentation.ts#Presentation.topmostAt, draw-order.ts#DrawOrder.markedAt), here the
backdrop — as on WDA's — another refusal, never a claim.

The sweep: of the 53 idb lists committed (the 51 of the lab's captures and tests/fixtures/idb-*, which
tests/adapters/idb-presented-layer.test.ts sweeps, and the two describe-all records under docs/truth/live-records/) only
blur-menu-unhidden holds such an element — UIKit's dismiss region has an id and a label (`PopoverDismissRegion`,
`dismiss popup`), the keyboard's unlabelled `Spacer` is 402x284.
Golden against main b71b5dba: 12 checks move, all blur-menu-unhidden.idb's — A, B and D (tap, colour,
`scroll_until`) refused "close it first", the colour failing closed, the stop before any swipe; C, under the card's W
at its centre, gains "close it first" (its centre cover is now named the backdrop, drawn over it too). Nothing else
moves. live-known: idb's `tap:` and `scroll:blur-menu-unhidden.{A,B,D}` struck; the next Gate C proves it on the device.

Residuals of the amendment:

- **One lab cell.** The shape is measured on one SwiftUI cell (an accessibility element as the backdrop); no app is
  measured. An app's unlabelled screen-wide overlay that lets touches through (a decorative tint idb lists) refuses
  what is listed after it: a false refusal, the safe direction, with the way out in the reply.
- **The hidden backdrop stays unseen under idb** (blur-menu, -grouped, -stacked: idb lists no trace of it) — residual
  9 stands there; and a reading-break rule that would infer it refuses open targets on fab and tabbar-floating (A38's
  analysis), so none is added. Way out: `treeSource: wda`.
- **C's centre cover is named the backdrop under idb, W under WDA.** Both are drawn over C's centre; the presented
  remedy, first in precedence, is the same.

## Amendment: the flat tap-catcher control cell (2026-11-13, A43)

A42's analysis left WDA's ungrouped `blur-menu` KNOWN (A, B, D Tapped through the backdrop; C under W): WDA lists the
hidden backdrop first of seven siblings by its top (0), the card's rows among the targets, and nothing in the tree
marks the card — so every rule found would also refuse open targets. Whether that is so for good is a question of one
listing the lab did not have: a hidden screen-wide tap-catcher drawn BENEATH ungrouped targets. The round-16 probes
(`tap-catcher-beneath`, `tap-catcher-stacked`) group the targets in a container, which WDA lists after the catcher at
the same top — not blur-menu's flat run.

**Decision.** A lab cell, `tap-catcher-beneath-flat` (fixtures/apps/cells/false-covers.json, iOS only; AveriLab/
FalseCovers.swift, `TapCatcherScreen`): the four slot targets ungrouped, the `.accessibilityHidden` catcher declared
before them as blur-menu's backdrop is (zIndex 0, the targets' content zIndex 1) — so against A–D the one difference
from blur-menu is the draw order: the catcher under every target. Truth: A–D `open`, a tap fires each. No src change;
no Android twin (the question is WDA's and idb's listing of a SwiftUI run, and the Android lab builds none of the blur
or tap-catcher layers: `scripts/truth/lab-device.ts#LAB_APP.native.androidLayers`).

**The prediction.** WDA lists the cell as it lists blur-menu less the card's rows K and W: the hidden childless
`Other 0,0 402x874` first, then A–D its siblings, in type, frame, order and `isVisible` (only the ids differ). idb is
expected to list A–D alone, as it lists `tap-catcher-beneath` (tap-catcher-beneath.idb.json, ids aside) — no trace of
the hidden catcher. On the WDA listing averi marks nothing and taps A–D at their centres (tests/interact/
tap-judgement.test.ts, "A43"), so all 12 rows a source are expected green. The capture's listings are checked against
both predictions by tests/truth/flat-catcher-listing.test.ts, keyed on false-covers.known.ts: while it holds no count
for a source's capture, that capture must be absent; once it holds one, the capture must list as predicted.

**What the capture settles.** Listed as predicted: one listing, two truths (blur-menu's A covered, this cell's A open)
— no rule on WDA's tree can refuse the one without the other, and blur-menu.wda's rows stay KNOWN for good (residual
9; the way out is the eyes, or the menu closed first). Listed otherwise (an order, a flag, a frame that differs): the
listing test goes red; that difference is the evidence an inference needs — file it as its own backlog row and
replace the test's expectation with the listing measured.

**The owner's hand-off, before the next Gate C** (outside the agent's sandbox; the lab simulator `<udid>`, an
`averi-lab …` simulator, never the device-check one). `capture.ts` neither builds nor installs the lab app, and Gate C's
visibility cases are built from the committed truth only, so the capture comes first:

1. Build and install the lab app from this checkout (scripts/differential/README.md, "Recapturing iOS"):
   `cd fixtures/apps/ios && xcodegen generate && xcodebuild -scheme AveriLab -destination 'id=<udid>' -derivedDataPath build build`,
   then from the repo root `xcrun simctl install <udid> fixtures/apps/ios/build/Build/Products/Debug-iphonesimulator/AveriLab.app`.
2. With idb's companion up for the simulator (`idb_companion --udid <udid> --grpc-domain-sock <socket>`, the socket path
   as scripts/differential/README.md's golden-mode live run gives it),
   `node --import tsx scripts/truth/capture.ts --udid <udid> --out tests/fixtures/truth/ios-iphone17-ios27 --cells tap-catcher-beneath-flat`
   — exit 0 (1: the cell broken or failed; the manifest says why).
3. In tests/differential/golden/false-covers.known.ts add the two counts,
   `` [`${IOS}/tap-catcher-beneath-flat.idb.json`]: 12 `` and `` [`${IOS}/tap-catcher-beneath-flat.wda.json`]: 12 `` (golden's
   COUNTS line gives the real numbers if they differ; a mismatch row goes in `known` with its class).
4. `npm test` — flat-catcher-listing.test.ts now checks the capture's listings; red there is "Listed otherwise" above
   — and golden (`node --import tsx scripts/differential/golden.ts --corpus tests/fixtures/truth`).
5. Commit the capture (the cell's `.wda.json`, `.idb.json`, `.truth.json`, `.state.json`, `.png`, the manifest) and the
   counts.
6. `npm run truth:lab:ios -- --out <dir outside the checkout> --udid <udid>` (Gate C: its lab block builds and installs
   the app itself; its visibility group now asks the cell's taps under both sources).

## Amendment: one reader of the root marks, the tree's dialect (2026-11-13, A45)

**Context.** Decision 1 made `activeWindowOnly` a root mark "in the dialect of `flatList` and `unclippedFrames`". By A45
there were seven such marks — `flatList` (idb), `unclippedFrames` and `presentationsJudged` (WDA), `paddedTouchTargets`,
`activeWindowOnly` and `boundsCutAtScreen` (uiautomator), `windowAlone` (the window manager's word,
ui-tree/window-mark.ts) — read in nine files, through three helpers in draw-order.ts (`listsAncestry`,
`listsUnclippedFrames`, `listsBoundsCutAtScreen`), one in miss.ts (`topLayerOnlySource`) and raw property reads
elsewhere. Two lists of who read them, in draw-order.ts and adapters/types.ts, had gone stale. `flatList` carried four
meanings (no ancestry, idb's top-layer-only listing, a flat list's own draw-order rules, a layer listed ahead), and two
readers (reading-order.ts#listsNestedReadingOrder, presentation.ts's listed-ahead test) read it off the node in hand,
which held only while that node was the root. later-edges.ts inferred Compose's cut at a later node from ABSENT marks.

**Decision.** One reader, `ui-tree/dialect.ts#dialectOf(tree): TreeDialect` (it imports adapters/types.ts only, so any
layer from ui-tree up may ask it and none below needs it). Its fields are named for what they say, not after the marks:
`ancestry`, `framesUnclipped`, `cutsAtScreen`, `cutsAtLater`, `padsTouchTargets`, `topLayerOnly` (`'idb'`),
`activeWindow` (`screenAlone` | `mayHide`), `judgesPresentations`. Its doc names the marks' writers (the three parsers
and window-mark.ts) and says what each field means; no file lists the readers, which are the callers of `dialectOf` and
the functions they hand a field to by its name (adapters/types.ts#UiNode says what each mark means and points to it).
The helpers are gone. `cutsAtLater` keeps its derivation from absent marks (a tree with ancestry whose frames are not
unclipped), now named and documented as that inference. reading-order.ts#listsNestedReadingOrder,
placed.ts#FRAME_EXCUSES and presentation.ts's marks and shape adapters take `ancestry` from their caller (draw order's
or presentationOf's dialect) instead of reading the node in hand; draw order's own facts (`SeenFor`,
reading-order.ts#ReadingOrderAbout) carry `ancestry` and `padsTouchTargets` by the dialect's names. No behaviour
changes: the full suite and the golden corpus (1691 checks, Changed 0) are as before.

**Consequences.** A read of a raw root mark (`.flatList`, `.unclippedFrames`, …) outside dialect.ts and the writers
stands out to a grep; a new root mark is added to the parser, adapters/types.ts and dialect.ts. Not done here (the
smaller slice): splitting `ancestry`'s remaining meanings into their own fields, and replacing `cutsAtLater`'s inference
by a mark the uiautomator parser sets.

## Amendment: a backdrop's evidence by its listing order, not its source (2026-11-17, A67)

A backdrop's words named its source — "an empty element WDA lists over the whole screen, after the screen's content",
"… idb lists …, before …" — and took the source from `MarkedLayer.listedAhead`, reasoning that only idb's tree is a
flat list. The mark says where the backdrop was listed, not who listed it, so the words now say that alone: "an empty
element the tree lists over the whole screen, after (before) the screen's content" (ui-tree/remedy-text.ts). The
skill's references quote the new words. The golden corpus's 51 tap, colour and `scroll_until` rows over a backdrop
(blur-menu-grouped, blur-menu-stacked and blur-menu-unhidden on WDA, blur-menu-unhidden on idb, chooser-over-list) change
in that phrase only; no verdict moves.

## Amendment: a screen frame's id names no screen (2026-12-02, A128)

Decision 2 of "idb's presented layer" stops only where the read after the strokes is ANOTHER SCREEN by its ids
(ui-tree/screen-identity.ts#anotherScreen): no id of the read before listed after. Every uiautomator read lists
the decor's `android:id/content`, which the parser strips to `container:content` (all 70 Android XML fixtures), so on
Android no two reads were ever another screen and the stop never fired: a stroke that dismissed a sheet or left the
screen there was judged as a scroll. Nothing in a uiautomator dump names a screen — no window title, no activity — so
the rule is the one `touchedPersists` already keeps for a touch-down: an id on a SCREEN FRAME
(ui-tree/screen-identity.ts#isScreenFrame — a structural node the size of the screen that does not scroll: the decor's
`content`, `action_bar_root`, a dialog's `coordinator` and `touch_outside`) is every screen's, and `anotherScreen`
leaves it out of both reads (`ScreenIdentity.ownIds`). One predicate for both questions, not a copy. `sameScreen` (fill's
read-back) still compares every id: a frame's id there changes nothing, both reads list it. The sentence's `gone` lists
the identifiers the read before listed and the read after does not, so it never quotes `content`, which is still
there; and where that leaves none — every identifier still listed, under another role (`button:X` read back as
`text:X`) or on a node grown into a screen frame (a Compose sheet a stroke on it expanded to the whole screen) — no
change is told: the screen grew or changed a role, it was not replaced (ui-tree/screen-identity.ts#screenChangedUnder). The
lab's form-keyboard and form-errors dumps now read as another screen; form-keyboard and its read after `back` (the
keyboard put away) are still one screen by both questions (tests/ui-tree/screen-identity.test.ts).

**The cost on iOS, accepted.** UIKit's `PopoverDismissRegion` over the whole screen — idb's `Group`, WDA's `Other`
(sheet-medium and sheet-medium-edges under both) — and an app's own dim (dim-cover.wda's `lab.dim-cover.overlay`) are
screen frames too, so their ids are left out. A dismiss region or a dim leaves with its layer, so a dismissal still
reads another screen; but where the layer stays and a stroke replaces every other id it lists — the rows of a medium
sheet's list, recycled by a fling — the read after is now another screen, and with nothing persisting under the
touch-down `scroll_until` stops `changed`, where before the region's id kept it a scroll. It fails closed and loudly,
the failure Decision 2 prefers to a claimed stop (pinned on sheet-medium.idb.json given five rows; the RECYCLED ROWS
residual of ui-tree/screen-identity.ts#ScreenChange). The medium sheet against the form beneath was already another screen by
the sheet's own id and still quotes the region as gone. Golden over tests/fixtures/truth: `## Changed: 0` — it reads
one tree per case, so the stop shows only live.

## Amendment: a framework id names no screen (2026-12-02, A136)

A screen frame's id was not the decor's only id. The lab's screen-change cells (backlog A136; Views.kt#swapScreen,
scripts/truth/live-changed.ts) measured it live: under the framework ActionBar, a drag that replaced the page was
claimed "fully visible after 1 swipe" in three runs of three (docs/truth/live-records/android-changed-a136-1…3.json),
because both pages list the decor's `content` (below the bar, 87% of the screen, no frame), the bar's `action_bar` and
`action_bar_container`, and the system-bar backgrounds — none a screen frame, so each an id of its own, shared. The
dumps show the same ids elsewhere: `navigationBarBackground` under three-button navigation (bands-three-button.xml)
and in a window that is not edge to edge (bottom-sheet-dialog.xml), and `content` short of the screen in a full-screen
dialog (dialog-views-fullscreen.xml, 88.5%).

**Decision.** Every id in the platform's `android:id/` namespace is left out of a read's own ids — the namespace, not
a list of names: the platform's id names no screen of the app by itself, and a list would miss the next one. The
dialect marks the node (adapters/android-tree-dialect.ts#normalizeNode, `UiNode.frameworkId`; `identifier` stays the
short name a selector asks for) and `screenIdentity` leaves a marked node's id out of `ownIds`, as it leaves a screen frame's
(ui-tree/screen-identity.ts#screenIdentity). Nothing else reads the mark: `ids`, `identifiers`, `sameScreen`,
`isScreenFrame` and `touchedPersists` are as they were, and iOS has no such namespace. `ui_snapshot` does not print it
(mcp/tools.ts#snapshotJson). No fallback keeps framework ids where a read lists no app id: such a read says nothing,
as a read with no id never did.

**What it changes.** Under the framework ActionBar the two pages are another screen, and the drag that replaced the
page is said changed (the `changed:views-actionbar-swap` case, struck from scripts/truth/live-known.ts). The
bands-three-button read owns its five lab rows alone, so it and bottom-sheet-dialog are another screen; the full-screen
dialog is still another screen than the form by its own ids (tests/ui-tree/screen-identity.test.ts).

**The cost, stated.** A read whose every id is the platform's — the system's app chooser
(tests/fixtures/uiautomator-lab-resolver*.xml), a platform AlertDialog — has no id of its own now, so a stroke that
replaces it, or that leaves the app for it, is not told changed: the "says nothing" of residual 22, pinned. So does
an app's own screen built from platform layouts whose only ids are theirs — `simple_list_item` rows (`text1`,
`text2`), a ListActivity's or ListFragment's `list` and `empty`, androidx.preference rows (`title`, `summary`,
`icon`), an AlertDialog's `button1`–`button3` and `message` (AppCompat's too), a TabHost's `tabs` and `tabcontent`:
it now says nothing either way, failing toward silence (no lab dump shows one). And the namespace is the platform's
only: AppCompat's chrome carries the app's package (its `action_bar`, and `action_bar_root` where it falls short of a
frame), and ids an app keeps across its own screens (a toolbar, a bottom navigation, a fragment container) are the
app's — two screens sharing one are still one screen (residual 22). The next amendment takes AppCompat's sub-decor
out of that: its ids are left out by name.

## Amendment: AppCompat's decor id names no screen (2026-12-03, A139)

The platform's namespace was not the only decor. AppCompat inflates its sub-decor from its own layouts into the app,
so its ids dump in the app's package (`dev.averi.lab:id/action_bar`) on every screen an AppCompat activity shows. The
lab's views-appcompat-swap cell (ViewsAppCompat.kt, Theme.AppCompat.Light.DarkActionBar) measured it live: a drag that
replaced the page was claimed "fully visible after 1 swipe" in three runs of three
(docs/truth/live-records/android-changed-a139-1…3.json), the two pages sharing `action_bar_container` and `action_bar`,
none a screen frame. Its twin views-chrome-swap (ViewsChromeSwap.kt: a MaterialToolbar, a page holder, a Material
BottomNavigationView, all with ids of the app's) claimed the same, sharing 14 ids of the app's own.

**Decision.** An id names no screen when its package is present, is not `android`, and its entry is one of AppCompat's
sub-decor ids: `action_bar_root`, `decor_content_parent`, `action_bar_container`, `action_bar`, `action_context_bar`,
`action_mode_bar`, `action_mode_bar_stub` (adapters/android-tree-dialect.ts#APPCOMPAT_DECOR_ENTRIES). The dialect
marks such a node as it marks the platform's — the one mark, `UiNode.frameworkId`, which now says a framework's id,
the platform's or AppCompat's — and `screenIdentity` leaves it out of `ownIds` unchanged. The same name with no
package is a test tag the app chose, and stays its own. A list of names, where the platform's rule is a namespace:
AppCompat has no namespace of its own in a dump, and the seven are the ids its sub-decor layouts declare. Not chosen:
chrome told by role or class (a MaterialToolbar and a BottomNavigationView dump as a ViewGroup and a FrameLayout, as any
container does), a fraction of ids shared (no measured threshold), and a comparison scoped to the smallest persistent
id-carrying container under the touch-down — the one rule that could tell views-chrome-swap, but with no counter-pair
in the corpus yet (backlog).

**What it changes.** Of the 81 Android dumps, ten list one of the seven under an app's package; eight already had it
on a screen frame (`action_bar_root` in the React Native dumps and the Views bottom-sheet-dialog), so only the two
AppCompat dumps lose own ids: views-appcompat-swap 14 → 12 (`action_bar`, `action_bar_container`), its `-two` 4 → 2;
no dump is left owning none. The two pages are another screen, and the drag is said changed: ok in three runs of three
(android-changed-a139-4…6.json; the `changed:views-appcompat-swap` entry struck from scripts/truth/live-known.ts).
views-chrome-swap is unchanged, its claim still known. Golden over tests/fixtures/truth: `## Changed: 0`.
`ui_snapshot` prints no mark, so its output is as before.

**The cost, stated.** An AppCompat screen whose only ids are the decor's and AppCompat's sub-decor's now owns none, so
it says nothing either way (pinned by a synthetic read in tests/ui-tree/screen-identity.test.ts). An app that gives one of
the seven names to a view of its own, in its package, loses that id from its screen's own: the names are AppCompat's
declared ids, and an app's view reusing one shares the resource with AppCompat's.

## Amendment: a page swapped inside a kept container (2026-12-03, A141)

An app's own chrome was the last thing tying the lab's screen-change cells. views-chrome-swap (ViewsChromeSwap.kt: a
MaterialToolbar, a page holder `fragment_container`, a Material BottomNavigationView) keeps 14 ids of the app's own
across the swap, so the two pages were one screen and the drag that replaced the page was claimed "fully visible after
1 swipe". Before any rule, two counter-cells were measured inside the same chrome (ViewsChromeSwap.kt#ChromeScrollCell,
backlog A141's first slice): views-chrome-fling, a list whose first drag jumps it 13 rows, so no row it listed is listed
after and its rect is kept, and views-chrome-collapse, the same with an id-less header above the list that collapses on
that drag, so the list's rect changes. A rule that tells the swap must read both as a scroll. Live, three runs of three
on today's rule (docs/truth/live-records/android-changed-a141-1…3.json): the swap's claim, both counters ok.

**Decision.** Where `anotherScreen` keeps two reads one screen, and both are uiautomator's, the question is asked again
of the KEPT CONTAINER the strokes touched down in (ui-tree/screen-identity.ts#keptScope): the deepest node of the read
before that carries an id not a framework's, is structural and does not scroll, holds every touch-down, covers half the
screen or more (`KEPT_SCOPE_FLOOR`), and whose role and id each read lists exactly once, at the same rect. The page in
it is another when its descendants' own ids in the two reads are another screen's (`anotherScreen`, the container's own
id left out) and no touch-down lies on a node that persists (`touchedPersists`) — nor, the scoped comparison's own
excuse, on a scroll view among the container's descendants in the read after (`changedInside`). The change names the
container (`ScreenChange.inside`), and `gone` holds the page's identifiers only. The whole screen's question, its
sentence and every result it gave are unchanged.

- *The excuse.* `touchedPersists` excuses a scroll view only at the very same rect, so alone it calls the collapse
  changed: its rows all recycled and its list grew. The candidates, computed over every `X`/`X-two` pair of the
  Android dumps with the live touch-downs (chrome-swap (540,1635), fling (540,1635), collapse (540,1701)): the scoped
  comparison with `touchedPersists` alone tells chrome-swap and the collapse changed (the second false); with the
  excuse, chrome-swap alone; every other pair — views-swap, -actionbar-, -dialog-, -appcompat-swap, form-keyboard and
  form-keyboard-floating after `back` — reads as before under both.
- *The floor.* `fragment_container` is 1080×1670 of a 1080×2220 screen, 75.2 %. Over the 47 scroll views of the
  Android dumps the only other identified, non-scrolling container around one's centre is carousel-in-list-cut's C,
  9.3 % — a panel of a page, not the page. Half is a judgement between them, pinned at its edge on the dumps (a
  container of exactly half the screen told, one a pixel row shorter not; tests/ui-tree/screen-identity.test.ts). No upper
  bound: a container the size of the screen is a screen frame, its descendants the whole page.
- *uiautomator only* (dialect.ts#TreeDialect.activeWindow, read inside screen-identity.ts, so no caller passes it): the dump
  lists one window, so a container kept in both reads is that window's, never a host listed beneath a presented layer.
  On iOS a sheet lists over its host, and a dismissal stays the whole screen's question; `touchedPersists` is not
  relaxed for it. Pinned: the same two trees under WDA's root mark tell no change.
- *The sentence* (interact/scroll-text.ts#changedInsideText): "… the swipe CHANGED THE SCREEN inside
  id:"fragment_container": none of the 11 elements the read before it listed by id inside it (…) is in the tree after
  it, and nothing inside it that it touched down on at (540,1635) is still listed — id:"fragment_container" itself
  stayed, so the app most likely swapped the page it shows (a fragment, a tab), keeping what lies around it. …" The
  whole screen's words would be false there — the container it touched down in is still listed, and no sheet was
  dismissed. The whole screen's sentence is byte for byte as it was; scripts/truth/replies.ts#screenChangedSaid reads
  both, and every committed record rejudges as it did.
- *Not chosen* (backlog A142): reading Material's `navigation_bar_item_…` part ids as library chrome, as AppCompat's
  are. Alone it tells nothing — the pages still share the toolbar, `fragment_container`, `bottom_navigation` and the
  items' menu ids — the names vary across Material versions, and the bar lies outside the kept container anyway.

**What it changes.** `changed:views-chrome-swap` is said changed, ok in three runs of three
(android-changed-a141-4…6.json; its entry struck from scripts/truth/live-known.ts), and `scrolled:views-chrome-fling`
and `scrolled:views-chrome-collapse` stay ok. Golden over tests/fixtures/truth: `## Changed: 0` — it reads one tree
per case.

**The cost, stated.** A page swapped for another LIST inside a kept container is never told: the read after holds a
scroll view under the touch-down, the excuse. So is a page swapped for an unrelated layout that the same stroke also
scrolled. A swap whose container is listed twice, moves or resizes with it, is under half the screen, or holds only
some of the touch-downs, says what the whole screen says — one screen. Each fails toward the claimed stop residual 22
had, not toward a false `changed`.

## Amendment: why a wait ended unanswered, one decision (2026-12-04, A150)

Decision 5's `missOf` claimed to be the one not-found decision, but its `unread` carried no error and a bare read was
decided outside it: each ending (a flow's `wait:`, the tap's and fill's wait, the asserts) rebuilt "read error, then
bare, then the miss" on its own, and "last UI tree read failed" was spelled five times. Two drifts followed: a present
assert on a bare read said the active-window hint, or nothing, where a `wait:` said the bare note; and a tap on a
presented layer holding only a spinner was told to close the layer.

**Decision.** ui-tree/miss.ts#missOf answers every ending, in this order:
`unread` (carrying the read error) > `zeroArea` > `bare` (the bare reading, ui-tree/bare-tree.ts#bareReadingOf; when
its cure is `awaitRender`, or for a reader with no target whose read was undecided) > `presented` > `activeWindow` >
`noIdListed` > `idUnlisted` > `none`. A bare reading whose cure is `closeLayer` (a presented layer listed alone with
nothing of its own) is `presented` for a reader with a target, the remedy tap and assert already said; a layer holding
a spinner is `bare` (still loading). The id kinds lose their own bare guard: `bare` comes first.

- *The first-line rule.* A one-line reply (an assert's not-found and its `could not verify`, `scroll_until`'s
  `readFailed` and `neverRead`, an optional step's skip) quotes a read error by its first line only, the cause
  (miss.ts#unreadWords over util/error-message.ts#errorHeadline). The thrown block
  (ui-tree/read-tree.ts#pollTimeoutMessage: the tap's, fill's and a flow's `wait:`) keeps the whole message, its later
  lines indented. One spelling of the words: miss.ts#READ_FAILED.
- *`missSawScreen`.* A not-found is absence (`ElementNotFoundError`, an optional step's `(not present)`) only where the
  miss saw the screen: never `unread`, `bare` or `presented`. A tap's or fill's bare ending is a `MissedError`
  carrying the miss (its note beneath the headline, said once after it in a skip line); `scroll_until`'s, whose note
  is already inside its one line, a plain Error — as its bound on a presented layer now is.
- *`missUndecided`.* A reader that words no not-found (an absent assert, an absent or state `wait:`, a `branch:`) says
  a note only for `unread` and `bare`, never `presented` or `activeWindow`: an absent assert still visible on Android
  carries no hint.
- *Asked for every target* (the window-manager amendment's decision 3). flow/engine.ts#pollUntil asks
  ui-tree/window-mark.ts#markedForMiss for every `wait:` with a target, its last read bare or not; before, a bare last
  read was never asked. `missOf` alone decides what the word changes: `screenAlone` and `unknown` leave the bare note,
  `stacked` makes a bare window with nothing of its own `presented`. One more adb call (about 26 ms) per bare Android
  timeout with a target.

**What it changes.** On a bare read every not-found says the bare note (an assert's on uiautomator said the
active-window hint, idb's nothing); a tap on a spinner layer says the loading note, not "close it first"; a flow's
`wait:` on an empty presented layer says the presented note; optional steps on a bare read are skipped with their own
failure, never `(not present)`. Golden over tests/fixtures/truth is expected `## Changed: 0`: the committed cases
that end on a bare read with a target — sheet-medium-edges.idb's E, F, G, H and M, an empty presented layer listed
alone — stay `presented` (a `closeLayer` reading under a target, above), so none of them changes its verdict.

**Residual.** A target matched only at 0×0 on an otherwise bare read (a launch tree) still says the zero-area note:
`zeroArea` precedes `bare`, because a match of any area makes presence `yes` (verdict.ts#presenceVerdict) and that
read did decide something.

## Amendment: no swipe on a bare read (2026-12-11, A164)

A150 made a bare read decide nothing for every wait: a tap's wait never taps on one, and its ending says the bare note.
`scroll_until` still stroked on one. interact/scroll-rounds.ts#callEvidence counted any tree that read as read, so a
screen not yet rendered — Android's decor alone, a screen or a dialog holding only a spinner — was swiped as if its
list were there: on the decor two full strokes, then "the last 2, swiping down, did not change the screen: content
exhausted" (the bare note after it saying "by the deadline", though the deadline was not reached); under a dialog
holding only a ProgressBar, a stop `presented` telling the caller to close a layer that was loading (A150's own
drift, on the stroke's side).

**Decision.** A read that holds no match and whose tree awaits its render (ui-tree/miss.ts#awaitingRender: bare, cure
`awaitRender` — exactly `missOf`'s `bare` for a target not in it), and holds no node that scrolls
(ui-tree/scroll-containers.ts#showsScroller), holds the stroke, at any swipe:

1. *No stroke on it.* The round reads again after a settle, spending no confirming read, within the call's own
   `timeoutMs` and `maxSwipes` (no new knob) — the rule "No stroke before a read has read" (above), extended: a bare
   read is a read that did not read for everything the round judges. It sets no frame of reference for a screen change
   (`screenBefore` stays the last read that showed a screen, the strokes' touch-downs kept for the next), is judged by
   nothing (no witness, no `unlocated` row, no flush answer, no motion but the stroke drawn before it), and proves no
   end: a bare read is never a stroke's unmoved read. It still counts as a tree read for the absence rule, which a
   bare miss never meets (`missSawScreen`).
2. *`within` waits for it too.* The named scroll view is resolved on the first read that shows a screen, not refused
   on a bare one ("the tree shows no scroll view").
3. *At the deadline, the bare read's words.* The bound's shortfall is `bare` (whatever was sighted before, as a failed
   last read's `readFailed` is): `scroll_until id:x failed after 2000ms (timeout 2000ms; no swipe was sent; 3 tree
   reads took …) — no swipe is drawn on a bare read — the last UI tree read was bare, 5 nodes (roles: other ×3,
   container ×2) holding nothing of the app's (…), so it could not decide this — the screen had not rendered by the
   deadline; compare with screenshot, and a longer timeout may be all it needs` — miss.ts#bareNote, a wait's bare
   note, never "not found after N swipes" or "content exhausted". A plain Error: no absence. `neverRead` is said only
   when no tree read at all (a failure after bare reads is `readFailed`). The bound is the deadline's even with
   `maxSwipes` spent: a bare read is held to the deadline, so "failed after 1 swipe (maxSwipes)" is never its words.
4. *A node that scrolls shows a screen.* A tree holding a node that scrolls (ui-tree/scroll-containers.ts#scrolls — the
   notion the strokes' own plan reads: a scroll view, a web view, a node uiautomator marks `scrollable="true"`) is not
   held, whatever the bare rule reads of it: uiautomator dumps a Compose LazyColumn or LazyVerticalGrid as an unlabelled
   `android.view.View`, role `container`, so a rendered grid of tagged cells with no text is bare by the rule — and a
   stroke has a list to move there. uiautomator says `scrollable="true"` only of a node that can scroll now
   (adapters/android-tree-dialect.ts's `scrollable`; that Compose sets it only when its scroll range is not empty is
   INFERRED from its accessibility delegate, not measured), so a lazy list
   holding only a spinner is no scroller, and its tree stays bare and held. Asked in the round only, not in
   `awaitingRender`: a wait strokes nothing, so the question "is there a screen to stroke" is the stroke's alone.
   Moved into `awaitingRender`, it would change every wait for a target (`missOf` without `undecided`: a tap's or
   fill's wait, assert's `not found`, a flow's `wait:`): on such a grid `missOf` would no longer say `bare`, so
   `missSawScreen` would pass and the tap's wait would claim absence (interact/resolve.ts#ElementNotFoundError) of a
   tree whose presence verdict still reads it as bare (verdict.ts: `unknown`).
5. *A presented hold's bare read is an unread one.* A `presented` stop held for its confirming read
   (`presentedHold`) whose confirming reads are bare is confirmed as one whose reads failed: read again while a
   confirming read is left, then the `presented` stop on the last read that showed a screen — "close it first", not the
   bare note at the deadline.

A presented layer listed alone with nothing in it (cure `closeLayer`) is not held: it is rendered, and the stroke's
own hold already stops `presented` with "close it first" — the remedy `missOf` gives a target there.

**What it changes.** On a device, a `scroll_until` sent before its screen rendered waits for it instead of stroking
the decor; one whose screen goes bare after a stroke waits for the next screen and judges that. Golden over
tests/fixtures/truth: `## Changed: 0` (no committed case ends a scroll on a bare read with a spinner or decor). Of
the corpus's 184 trees 9 are bare: 8 await their render and hold no node that scrolls (held: the `held-no` and
`held-no-spinner` captures on both platforms, `rn-spinner`, `views-drawn-over`), and the idb medium sheet's edges is
a presented layer listed alone (not held); no tree is bare with a scroller in it, so decision 4 changes none. Tests
whose synthetic trees held nothing of an app (tests/helpers/rounds.ts#treeOf, two fakes in tests/mcp/tools.test.ts and
tests/flow/engine.test.ts, two dumps) now hold an app's text, so they still read as rendered.

**Residual.** A rendered screen the bare rule calls bare and that holds no node that scrolls is not stroked: the call
reads to its deadline and says the bare note, which sends the reader to a screenshot. That is bare-tree.ts's accepted
costs with no scroller in them: a screen of identified-but-unlabelled views (icon-only images, clickable ImageViews; in
the corpus, the lab's tests/fixtures/truth/android-averi_lab-api33/views-drawn-over.xml, four identified FrameLayouts
and nothing else), a lone labelled full-screen root, a Compose lazy list whose tagged, textless content fits it
(`scrollable="false"`: no stroke would move it), and idb's flat list of identified, unlabelled images (idb lists no
scroll view, so nothing there scrolls). Held no more (4): a Compose lazy list or grid that can scroll — the only shape decision 4
changes, a structural node uiautomator marks `scrollable="true"`; a scroll view, a web view, a text, a button, a field
or a labelled node was never bare. Its cost: a Compose skeleton or shimmer list whose textless placeholders run past
the viewport is a loading screen that can scroll, so it is stroked as before this amendment, and with identical
untagged cells it can end early as "content exhausted". And when such a scrollable but
bare-by-the-rule grid ends the call at its bound, the bound's miss is still `missOf`'s `bare` and its note says "had not
rendered by the deadline", as it did before this amendment — the strokes were sent, the words not changed.

## Amendment: the bound's words on a bare tree that scrolls (2026-12-11, A184)

A164's residual: a tree bare by the rule that holds a node that scrolls (a Compose lazy grid of tagged cells with no
text) is stroked, not held (A164 decision 4), yet when such a call ended at its bound — maxSwipes, an end the strokes
proved, or the deadline — its `absent` shortfall carried `missOf`'s `bare` miss, whose note said "the screen had not
rendered by the deadline; compare with screenshot, and a longer timeout may be all it needs". That is false of a call
stroked to exhaustion: nothing was held to a deadline, and a longer timeout changes nothing on a list already swiped to
its end.

**Decision.** `missOf` takes `strokes` from a reader that strokes a bare tree holding a node that scrolls rather than
hold it (interact/scroll-rounds.ts#round, the one such reader). Its `bare` miss on such a tree
(scroll-containers.ts#showsScroller) is marked `scroller`, and `missNote` says `strokedBareNote` in place of `bareNote`:
`scroll_until id:x failed after 1 swipe (maxSwipes) — element never appeared in the tree (the last UI tree read was
bare, 16 nodes (roles: other ×10, container ×6) holding nothing of the app's (…) but a node that scrolls, so it was not
held for a render and could not decide this; compare with screenshot: if the list is still loading, scroll again once it
shows; if the element shows, select it as ui_snapshot lists it)`. The words claim no swipe, so they are true at 0 swipes
too (`maxSwipes: 0`, or a deadline reached on the first read). The miss stays `bare`: `missSawScreen` false,
`missUndecided` true, so the scroll's failure stays a plain Error and an `optional:` step is not skipped "(not present)"
— a Compose skeleton list can scroll too (A164's residual), and absence claimed of one would be a false "not there". The
waits' absence rule is unchanged: a tap's, fill's or assert's wait asks `missOf` without `strokes`, and keeps `bareNote`
on the same tree.

**What it changes.** Only the words of a `scroll_until` that ends on such a tree at its bound (and its `covered` stop,
which quotes the same miss). Golden over tests/fixtures/truth: `## Changed: 0` (no capture is bare with a scroller in
it).

**Residual.** The note cannot tell a rendered textless list from a placeholder still loading; it says it could not
decide and sends the reader to a screenshot.

## Amendment: clickable identified leaves are content (2026-12-11, A185)

The lab's tests/fixtures/truth/android-averi_lab-api33/views-drawn-over.xml is a rendered screen of four identified,
unlabelled FrameLayouts (`lab.views-drawn-over.A`, `B`, `A2`, `B2`, each 825 px wide, `clickable="true"`, no
children). The bare rule (ui-tree/bare-tree.ts#isBareTree) counted none of them — an identifier alone is the Android
decor's shape — so every bare reader took it as not rendered: ui_snapshot's ⚠, `unknown` presence and absence
verdicts, `scroll_until` held to its deadline, the ladder's probe `bare` and its DESTRUCTIVE rung refused.

**Measured before deciding** (a scratch script over every tree of tests/fixtures, truth and the rest, both platforms,
through the real parsers: 229 trees (186 in truth), 9 bare, all in tests/fixtures/truth). The candidates and what each
flips from bare to rendered:

| Candidate | Flips | Of which a loading or transition state |
| --- | --- | --- |
| a `container`/`other` with the app's own id, real area, no wrapper by size | views-drawn-over.xml; android-rn-averi_lab-api33/rn-spinner.xml (`lab.rn-spinner.spinner`, the 55×55 host view of the spinner) | rn-spinner — a loading screen |
| the same, and marked clickable by its source | views-drawn-over.xml | none |
| the same, a leaf, two or more of them, on a tree with no spinner (the rule taken) | views-drawn-over.xml | none |

The other bare captures flip under none: `held-no` and `held-no-spinner` (both platforms, every source: the held
cells' loading phases), idb's `sheet-medium-edges` (a presented layer listed alone), and rn-spinner hold no clickable
identified node of the app's; rn-spinner shows a spinner besides. So an identifier alone would call the RN spinner
rendered — a false "rendered", rejected. Clickability alone is too wide for what the corpus does not hold: a clickable
loading overlay with an id over a ProgressBar, a lone close button beside a spinner, a skeleton card that is a
clickable ViewGroup holding placeholder views. The three narrowings refuse those.

**Decision.** A node its source marks clickable (types.ts#UiNode.clickable: uiautomator's `clickable="true"`, set by
adapters/android-tree-dialect.ts#normalizeNode — the one source that says it), with no children, carrying an
identifier that is the app's (not `frameworkId`), of real area and no wrapper by size, is acted on (bare-tree.ts's
`actedOn`). Two or more such nodes (`ACTED_ON_SCREEN`) on a tree that shows no spinner
(screen-identity.ts#showsProgress) make the tree not bare, whatever their roles — unlabelled FrameLayout cards, a
camera's clickable ImageViews with no contentDescription (one of the rule's accepted costs, now lifted on Android where
two stand together). A leaf, because a clickable view holding others is as often an overlay over a ProgressBar or a
skeleton card over placeholders; two, because one alone (a close button over a splash) is what a loading screen may
also hold; no spinner, because a tree that shows one is loading. `ui_snapshot` does not print the mark
(mcp/tools.ts#snapshotJson), as it does not print `frameworkId`.

**What it does to the waits on views-drawn-over** (its one flip): ui_snapshot prints the tree with no ⚠; a selector
it does not hold is decided — presence `no`, absence `yes` (an `absent:` assert passes at once instead of failing
"could not verify" at its deadline), and a tap's or fill's wait for it ends `ElementNotFoundError` "(not present)"
rather than the bare note; `scroll_until` judges the screen on its first read and strokes it instead of reading to its
deadline; the ladder's probe reads content, so its second look decides and a DESTRUCTIVE rung may run. Golden over
tests/fixtures/truth: `## Changed: 0` — the capture's checks are taps and judgements of the four views, which the tree
holds, so no reply depended on the bareness.

**Residual.** INFERRED, not measured: a loading screen of two or more clickable placeholder LEAVES carrying the app's
ids and no spinner now reads as rendered — the unsafe direction (an `absent:` that passes on it, a DESTRUCTIVE rung not
refused). Compose skeleton cards are that shape when their semantics are merged (each card one clickable leaf) and the
app exposes testTags as resource ids (`testTagsAsResourceId`), with a shimmer and no progress indicator. No capture
holds one; a spinner host and the held cells' empty roots are not clickable. A spinner is seen only where the dump
names one (a ProgressBar, a progress semantic: screen-identity.ts#showsProgress): a Lottie loader or a custom animated
view dumps as role `image`, so such a loader beside two unlabelled clickable ImageViews (`id/close`, `id/share`) reads
as rendered. One clickable identified leaf alone, or
any number beside a spinner, still reads bare: a rendered screen of one unlabelled icon button stays bare, the safe
direction. iOS is unchanged: neither WDA nor idb marks a node clickable, so an icon-only screen of identified,
unlabelled elements still reads bare there (bare-tree.ts's accepted cost). A184's grid and A164's residual are
unchanged by this: a Compose cell is clickable only where the app made it so, and such a grid of two or more clickable
tagged cells with no spinner is now rendered, not bare.

## Amendment: a layer of blank plain Views (2026-12-28, A274)

React Native's development build mounts its DebuggingOverlay over the app: a transparent `android.view.View` of the
screen's size in a ViewGroup of its own, which takes no touch. The dump lists that ViewGroup first and names it drawn
last. Since ADR 0015's A244 amendment the walk follows the drawing order, so on API 34 and up it came after the app, and
the shape rule read it as a presented screen: every tap and pixel assert in such a build was refused, "close it first",
and every `scroll_until` stopped
(docs/bugs/2026-12-28-android-a-react-native-development-build-is-refused-every-tap-under-its-debugging-overlay.md).

**Decision.** The uiautomator parser marks a node **blank** (types.ts#UiNode.blank, android-tree-dialect.ts#isBlank). A
leaf is blank where its class is exactly `android.view.View`; a wrapper, where it is a plain frame (role `container`, so
no scroll view) and its every child is blank. Either one has no text, description or id, is enabled, and by the dump's
own word is not clickable, long-clickable, focusable, checkable or scrollable; an attribute the dump leaves out says
nothing, so there is no mark. Its drawing order is named and is not 0, which a node provider's nodes carry: a Compose
host with no semantics of its own dumps as a childless `android.view.View` too. Where the run that holds both the
target's layer and the later one tells its drawing order, a later layer that is blank, the layer's own node and all it
holds, is no presented screen (presentation.ts#presentedOver). `ui_snapshot` does not print the mark.

The mark is of the whole layer, not of its leaves alone: a scrim is as often a clickable wrapper, labelled or not, round
a blank View, and it takes the tap.

Why the class: a React Native View without a role dumps as `android.view.ViewGroup`, and a responder on one takes
touches the dump does not name. A blank one over the screen therefore stays a presented screen. So does a drawing surface
(`SurfaceView`), and any layer holding one thing more: words, an id, a control, an image, a spinner, a sheet beside its
blank scrim in one layer. WebDriverAgent's and idb's trees carry no such mark, and a dump without the drawing order is judged as
before.

Rejected:

- **Any unnamed childless node that is not clickable**: it takes in React Native's Views without a role and a drawing surface.
- **Only the last layer drawn**: a warning toast drawn after the overlay would bring the refusal back. A small sheet drawn after
  its dim has the toast's shape, so no rule on what follows the blank layer tells the two apart.
- **`other` in `emptyFrame`**: every source gives that role to a type it does not know.

Golden over tests/fixtures/truth: `## Changed: 0`. No row there turned on the overlay; the shape is pinned in
tests/ui-tree/draw-order-dev-overlay.test.ts, reduced from a dump of API 37.

**Residuals.**

"Blank" is by the dump's word only. `android.view.View` is what any custom View reports unless it overrides
`getAccessibilityClassName`: a splash, a signature pad or a spinner drawn on a Canvas is marked too.

- Such a View that takes touches through a listener of its own (`setOnTouchListener`, an overridden `onTouchEvent`),
  alone in its layer, is not told from the overlay: the tap beneath it is sent and reported done. The dump does not name
  such a listener. The same of a wrapper round it that takes them so, a React Native View with a responder among them.
- The same of a blank React Native View over the screen with a JS responder and a role React Native reports as
  `android.view.View` (`none`, `link`, `summary`, `header`, `alert`, `menu`, `progressbar`, `tablist`, `timer`,
  `toolbar` among them).
- One that paints (a dim, a drawing, an opaque colour), alone in its layer, lets the tap through as Android does, but a
  pixel assert beneath it measures what it paints as the target. The dump does not name what a View paints. The same of
  a wrapper round a blank View that paints, a React Native View with a background colour among them.
- A sheet drawn as a later sibling of its dim's wrapper, small or in a host of the screen's size: a target above the
  sheet and under a blank dim is tapped, where it was refused. Android passes that touch through a View that takes none;
  a dim that a listener alone dismisses takes it. One dismissed by a click listener dumps clickable and is still refused,
  as is a target under the sheet itself.
- The first and the third were so before this amendment only for a View with no wrapper round it, itself a child of the
  node that holds both layers. With a wrapper round it, the tap and the assert were refused.

## Residuals accepted

(Numbered as before; 8 replaced by the sheet's bare dim after the full-screen leaf condition removed the Android background case.)

1. **What a layer inside one window still refuses beneath it**: a structural LEAF of the layer that FILLS THE SCREEN
   and is no bare frame (a dimming view the app named or labelled, an unlabelled `other`), and a scroll view of the
   layer, wherever they lie over the target — when the layer is screen-sized and carries content. So a full-screen
   pass-through layer that is ITSELF such a leaf or a scroll view — an RN `ScrollView` with `pointerEvents="box-none"`
   laid over the screen, a full-screen leaf a toast library lays in its host, labelled or not — refuses taps beneath
   it, the agent reads "a screen is presented over it — close it first", and `scroll_until` to a target beneath it
   stops without a swipe (a labelled one refused already, with "scroll_until it first"). What it does not refuse: a
   pass-through HOST with children — an RN Portal host, a FAB or Snackbar host with `box-none`, Safari's capsule — or a
   small leaf of one (an icon's View), whose content covers only where it lies, as before.
   **Closed for WDA** (2026-10-15): on a judged tree no shape is asked, and a layer presents only when the source
   marks it (Safari's capsule layer is not). Stands on a tree whose source did not judge.
   **Narrowed on Android from API 34 on** (2026-12-28, A274): not where the layer holds nothing but blank plain Views.
2. **An RN modal whose dimming view is a wrapper WITH children** (the card inside the tinted view, no separate dim leaf)
   is not seen: its bare surface beside the card reads as no cover, and a tap there is sent to the screen beneath and
   lands on the dim — as at 20307d2. Finportal's modal has a separate leaf; the shape is common elsewhere. Confirmed by
   the owner, 2026-10-13.
   **Closed for WDA** (2026-10-15): the screen beneath the modal reads wholly `isVisible="0"` whatever the dim's
   shape, and the modal's layer is marked. Stands on a tree whose source did not judge.
3. **A later Window is still seen only through its content.** An opaque presentation WDA lays in a Window of its own
   (none measured) has its bare surface read as no cover, as before.
   Stands (2026-10-15): the flags rule is per Window, so a presented screen in a later Window is not marked by its
   flags; a typed layer (an alert, an action sheet, a popover) in any Window covers what is drawn before it.
4. **The bar-in-a-full-screen-host shape** (`scrolledContent`'s stated residual: a bar nested in a full-screen host of
   its own, beside the content's full-screen layer, reads as two screens) is wider: the content's scroll view now
   covers the bar's button through its frame, not only a row scrolled under it. Whether real bars nest so is
   unmeasured; no fixture does.
   Stands (2026-10-15): a draw question of `scrolledContent`, not of presentation.
5. **Still not seen**, as before: a later layer under 90 % of the screen with no screen-sized wrapper (a medium sheet,
   a popover — unless its dim is a screen-filling leaf of its layer, as UIKit's `PopoverDismissRegion` is), a target
   that is itself a direct child of the node holding both, and an Android in-window overlay Compose flattens away. A
   layer drawn by the root's direct children (one window's top level, on a tree whose root is the window) reads as
   across Windows.
   **Closed for iOS under WDA** (2026-10-15): UIKit lays a half sheet and a popover in a layer of the screen's size,
   marked by the flags or by the `Popover`. The Android shapes stand, and so do they all on a tree whose source did
   not judge.
6. **`scroll_until` stops at a presented screen on its own reads**: two reads with no stroke between (or one, when no
   confirming read is left; a read that fails meanwhile is confirmed again, never answered with a stroke), of a target
   judged in the viewport under a presented surface, or — since the amendment "No stroke onto a presented screen" —
   of a target in the tree whose next stroke would touch down on one. Closed for the target off screen or under the
   keyboard that this residual first named (the device check: a stroke for a cell below the fold closed Contacts'
   discard popover and read "fully visible"). Still stroked for:
   - a target NOT YET IN THE TREE — there is nothing to ask on behalf of; its strokes may land on a presented screen
     (but not on an alert the tree marks: see "Amendment: a layer holding an alert")
     (Q-A option (b), judging the touch-down against surfaces presented over the stroked container's screen, was not
     taken: a search whose target lies in the presented sheet itself, stroked over a container picked from the screen
     beneath, would stop); a bound that ends such a scroll says nothing of it either;
     measured live under idb (round 6's iOS device check, 2026-10-18, docs/truth/live-records/ios-vis.json and
     ios-vis-b71cbbb.json, docs/truth/live-ios-2026-10-18-visibility.md): idb lists the presented layer alone, so a
     target beneath it is never in the tree — in sheet-medium and sheet-background, A and B, the first stroke (touching
     down at (201,175)) DISMISSED the sheet and the next read found the target: "fully visible after 1 swipe" claimed;
     beneath alert-dim and dim-cover (A–D) and the two sheets (C, D), two strokes on the layer, nothing dismissed,
     "never appeared in the tree". WDA, whose tree marks those layers, stops before any swipe on every one.
     **Closed on idb for a list holding UIKit's dismiss region** (2026-10-19, "Amendment: idb's presented layer"): the
     medium sheet's targets are not stroked for. Beneath a layer idb shows no sign of (the large sheet, the alert, the
     cover) they still are; a stroke that dismisses the layer is no longer a claimed stop when nothing it touched down on
     is listed after it (the layer's rows, its list, its surface gone with it): `scroll_until` stops, saying the swipe
     changed the screen — still claimed when the read lists no id, or when what it touched persists (a row label
     the screen beneath repeats by role and label — a picker sheet over a list of the same items — or a title).
     **Narrowed on idb** (2026-10-22, round 16, open-bugs #9; "Amendment: idb's presented layer", Decision 3): a
     content-up stroke for a target never seen is a FEELER, 160 pt in 600 ms from the full stroke's touch-down, until a
     stroke of the call has moved the tree — measured on the lab's large sheet, which springs back from up to 350 pt
     (600–900 ms) and up to 1000 pt/s and is dismissed by 400 pt or 1333 pt/s; live, sheet-background's A and B no
     longer dismiss it (two feelers, the unmoved stop, "idb lists only what a presented sheet, alert or cover leaves …
     if the element lies beneath one, close it first"), alert-dim's and dim-cover's strokes unchanged but the note. Still stroked for, and
     still dismissing: a large sheet HOLDING A LIST, once the list reaches its top (the feeler moved it, so the strokes
     are full — Decision 2's loud stop); a sheet that dismisses at less than the feeler (the threshold is measured on one
     simulator, one sheet); a tree that changes on its own between reads (it un-feels the call, `treeMoved` being any change); and a target idb
     never lists (NI1, said since NI1's fix: every call's first `up` stroke is a feeler, no more). No stroke at all is sent before a read of the
     call has read (Decision 3's code review: six blind full strokes had dismissed the sheet live). The full strokes
     are paced on idb since 2026-10-31 (D20, Decision 4: 349 pt/s, 524 pt in 1.5 s): a slow 524 pt pull-down at a
     list's top still exceeds the 350–400 pt that dismissed the large sheet, so this residual stands as it was;
   - a target with the EXACT FRAME of the presented surface at the touch-down: the target column excuses a node of the
     target's own frame (`sameFrame`), so `presentedAt` does not name it. Measured: the Fees half-sheet trees list a
     hidden twin `PopoverDismissRegion` of the sheet's dim in the form's own layer; scroll_until to it, judged either
     way up, strokes up twice onto the real dim before the stroke back would touch down on the sheet's form (the
     harness's 144 plays). Exempting such a node in `presentedAt` alone stopped 5 040 more plays, 160 of them a false
     stop on Android's RN login (`snapF5`, a background leaf under a scroll view of the same frame), so it was not
     taken;
   - a target whose presented screen the tree does not show as one (residuals 2, 3, 5); a stroke whose touch-down lies
     off every presented surface, wherever its path goes; a row of the presented screen itself, on its own screen; and
     the flush probe of a `fully: true` stop (flush-check.ts, Android's cut bounds), which is not asked.
   The stroke box (`drawnOver`) is unchanged.
   **Closed for WDA** (2026-10-15): the first case, a target not in the tree, is not stroked for beneath a marked
   layer — the topmost one, unless the touch-down lies on a scroll view of its own (residuals 13 and 14); the second,
   the same-frame twin, by construction: a marked layer's cover is no row's to excuse, `sameFrame` included. Both
   stand on a tree whose source did not judge.
7. **A layer whose content is only empty frames or itemless toolbars** reads as drawing nothing (a bare dimming view
   with no card), as before.
   Partly closed for WDA (2026-10-15), when the screen beneath reads wholly `0`: a layer of itemless toolbars is
   marked (a toolbar is content to the flags rule), and a bare dim inside a typed layer or a content-carrying one is
   covered through that layer's mark (the alert's bare dim, by the typed mark). Stands for a layer of ONLY empty frames
   (`container`/`other`, no non-structural element): `wda-source.ts#presentedScreen` skips a layer with no content, so
   it is not marked, and the screen beneath reads as before.
   **Closed for WDA** (2026-10-16) for a shown layer with shown frames below it: in the app's Window, when no content
   layer follows the wholly `0` beneath, the first screen-sized layer after it with no content whose children or
   deeper frames show on the screen is marked `screen` (the amendment "a presented layer of only empty frames"; the
   lab's medium sheet over a scrolled host, docs/bugs/2026-10-16-lab-ios-wda-scrolled-host-beneath-a-medium-sheet-loses-the-presented-remedy.md).
   Stands for a bare frame (a shown layer with no children), a layer whose shown frames all lie off the Window, an
   empty sheet followed by a content leftover parked off the screen (that layer, neither hidden nor shown, ends the
   walk with no mark), a layer in a later Window, and on a tree whose source did not judge, as before.
8. **A presented sheet's own bare dimming leaf stays excused** (Contacts' `container -402,-874 1206x2622`: an
   unidentified, unlabelled frame) — except in a layer holding an alert, which covers the whole screen by the adapter's
   mark whatever its dim is (see "Amendment: a layer holding an alert"). Above a large-detent sheet (its form `scrollable 0,62 402x812`) the list beneath
   shows only under the status bar, where no tap goes: with the device's 62-pt status band a target of the list there
   is refused as under a presented screen — its centre under the form (the harness: Contacts' `container 0,0
   402x156`, centre (201,78)), or its centre under the status bar: the refusal still names the bar, and its remedy
   is the presented screen's, "close it first", in place of the bar's (amended 2026-10-14, owner decision on the
   architecture review of rounds 13–15: presented wins over the bar in every verb — the tap had said "it lies in a
   scroll view — scroll_until it first" there while the pixel assert said "close it first" and `scroll_until`
   stopped `presented`; one precedence, presented first, is decided once in `ui-tree/standing.ts#Remedy`, so the tap
   off the screen beneath a presented screen says it too, in place of "scroll_until it with fully: true first", and so
   does whatever else keeps a target beneath such a screen from reach — a tap on a sliver its scroll container cuts,
   or with its centre under idb's keyboard band, and a pixel assert on an element that may be cut at the navigation
   bar or that idb's band meets: the cut or the keyboard is still named, the presented screen's remedy replaces its
   own. A keyboard the device reports over a pixel assert's element is still named first, with its own advice (ADR
   0010): that reading is asked before any standing). Only
   with no status band known (a screen read without one, or no screen) is that tap moved above the form, to (201,26)
   on its uncovered 402x52 — under the status bar. On a medium-detent sheet the area above it is that dim, and a tap
   there may dismiss the sheet.

   The presented fact is judged of the node itself, wherever it lies: see "Amendment: presented judged of the node,
   geometry-free" above.
   **Closed for WDA** (2026-10-15): the page sheet's layer is marked, so its bare dim no longer matters, and a target
   of the list in the status strip above the sheet is refused, "close it first" (`ContactsListView`, moved there
   before: 12 taps). Stands on a tree whose source did not judge.
9. **An in-window overlay the tree does not show over its screen is not seen** (owner decision Q7 (a), 2026-10-14;
   partly closed 2026-10-22). mp-native's Account Detail `PAY` menu: a SwiftUI card inserted in the screen's own
   container over a blurred, dimmed Account Detail, whose backdrop takes the touch and only closes the menu: `tap
   id:transactions.list.row_2` was reported `Tapped` under both tree sources (shim `idb ui tap 201 652`).
   docs/bugs/2026-10-14-ios-swiftui-blur-overlay-has-no-node-tap-beneath-reported-done.md
   **Closed for WDA where the backdrop is listed after the screen beneath at its origin** — the card and the screen
   beneath each an accessibility container (the lab's `blur-menu-grouped`, `-stacked`, `-unhidden`): see "Amendment:
   an in-window backdrop". **Stands**:
   - under idb, which lists no trace of a hidden backdrop. (An unhidden one, listed as an unlabelled, id-less element
     over the whole screen, is a presented `backdrop` since 2026-11-12: see "Amendment: idb's backdrop".) Indirect
     signs (idb dropping the host's tab bar) are no evidence of a backdrop. A screenshot per tap gives none either: a
     dimmed, blurred backdrop reads as the screen beneath it, only darker and softer, and nothing in its pixels tells
     "covered" from an app's own dim or blur, so a judgement from them would refuse taps on screens nothing covers. The
     cost is the lesser reason: an estimated +20–40 % of a tap's wall time under the default tree source (not measured);
   - under WDA in a reading-order run (the ungrouped `blur-menu`: the backdrop and the targets siblings), where the
     backdrop is listed first by its top and its order against the targets is untold;
   - for mp-native's own menu, until a raw `/source` with it up shows which shape it is (only a normalized snapshot,
     without flags, was captured).
   Remedy for app teams: `.accessibilityAddTraits(.isModal)` on the menu, which hides the screen beneath from the tree
   (a tap there then finds no target), or a LABELLED accessibility element on the backdrop (a structural leaf with
   only an identifier in the target's own screen is excused) — and `treeSource: wda`, under which a grouped menu's
   backdrop is read as a presented one (`backdrop`, the amendment "an in-window backdrop").
10. **An app-drawn strip at a list's bottom with no node is not seen** (round-16 device check, 2026-10-14; residual 9's
   class). mp-native's Account Detail: the raw WDA ancestry is `ScrollView transactions.list.container` from y 180 to
   874 → its content → `row_4` from y 816 to 869, and no node clips at y 839, yet the capture shows an opaque blank
   strip from about y 839 down. `tap id:transactions.list.row_4` is reported `Tapped` (`idb ui tap 201 843`) and a
   colour assert on it measures — the tree gives no evidence of the strip, so averi cannot judge it. iOS reports no
   bottom band to cut; inventing a 34-pt home-indicator band would refuse real taps elsewhere. The same list took no
   swipes there, also app-side. No code change.
   Stands (2026-10-15): no presentation.
11. **An undimmed partial presented surface: the verbs' words agree, their behaviour does not** (the review of the
   amendment "presented judged of the node", 2026-10-14). A later screen-sized layer holding only a sheet's scroll view
   over the screen's lower part (`0,500 402x374`), with no dimming view: for a target the sheet does not lie over —
   wholly above the screen, or at y 20 under the status bar — the tap and the pixel assert say "close it first" (the
   presented fact judged of the node, Q1 (a)), while `scroll_until` strokes: it stops only on a surface over the target
   in its read's frame or at its stroke's touch-down (`presentedAt`), and the touch-down misses the sheet — two strokes,
   then its bound or the stuck sentence. Kept: the stroke lands on the target's own screen, not on the sheet, and no
   measured tree holds this shape (every measured sheet and popover lays a dim over the whole screen). Pinned by a row
   of tests/interact/remedy-agreement.test.ts stating the disagreement.

   **Closed for WDA** (2026-10-15): a marked layer reaches the whole screen, so `presentedAt` holds at every
   touch-down beneath it and `scroll_until` stops where the tap says close it first. Stands on a tree whose source
   did not judge, where the remedy-agreement row (a tree with no judged root) still pins the disagreement.
12. **A typed element inside the target's own layer no longer covers it** (2026-10-15, the review of the marks). A
   marked layer covers only what lies outside it, so an alert, an action sheet or a popover nested in the layer of
   the screen it is presented over (an over-current-context shape) covers nothing of that screen. Synthetic only —
   no measured tree lays one so — and toward `Tapped` against the element mark it replaced.
13. **A search up inside a half sheet's own list stops** (2026-10-15, the review of the no-target stop). With no
   target, the stroke's box is the scroll view beneath the half sheet (the form's), so a stroke up touches down at
   (201,175), above the sheet, on its dim, and is not sent, while a search down, touching down on the sheet's own
   list, is. The rule is as decided (Q4); the gap is the stroke box's choice of container, which reads no marks.
14. **Stacked marked layers, no target: only the topmost is asked** (2026-10-15). A touch-down on a scroll view of
   the topmost marked layer's own strokes it, and no layer beneath is asked — the discard popover's buttons list over
   the Contacts sheet, stroked up, as before. So a typed layer stacked beneath another marked layer whose own scroll
   view holds the point no longer stops a stroke there (synthetic only; two stacked typed layers were never measured).
15. **With no target a `screen` layer may be named by a frames-only wrapper** (2026-10-15) where a target's path
   names the form: the no-target column (`drawnOver`'s) excuses fewer frames. Wording only.
16. **A hidden node of a marked layer is never named** (2026-10-15): on a judged tree the `hidden` row still excuses
   every node WDA reports hidden, inside a marked `screen` layer too — the verdicts hold by the layer's cover, but a
   naming rule is needed before such a node may be named (ADR 0019's residual 6).
17. **No target: a later, unmarked layer over a marked one does not take the touch** (2026-10-15, the final review).
   With any marked layer on the screen, a touch-down is asked of the topmost marked layer alone (`markedAt`): only a
   scroll view of that layer's own lets the stroke go. A scroll view of a LATER layer or Window the source did not
   mark, drawn above the marked one, holds the point all the same and is not asked, so the stroke stops there
   (toward refusal). No tree of the corpus lays one so.
18. **A target beneath a fully expanded sheet is stroked for on the sheet's own list** (2026-10-18, the amendment
   "Android's presented window"; narrowed 2026-10-24). Its dump carries no scrim — `form-picker`'s country picker lists
   the sheet and its drag handle only — so the parser does not mark it. ~~The form beneath times out "to appear"~~:
   since 2026-10-24 the window manager types the sheet a Dialog's window on the miss (the amendment "Android's window
   by the window manager's word"), so the taps say the presented remedy — the sheet's own list first, scroll_until it
   there, then close it first if not (that amendment's decision 4; three rows green). `scroll_until` still
   strokes the sheet's own list (decision 3: a target inside it, not yet composed, reads alike), then says the
   presented remedy: its three rows (tests/differential/golden/forms.known.ts) stay filed as this residual. On idb's
   flat list, which lists no scroll view, a target missing beneath a presented layer listed alone still gets "close it
   first; no scroll moves it out" — word for word as before 2026-10-24 — though it may be a row of that layer's own
   lazy list not laid out yet: the read cannot tell the two apart.
19. **Android's presented window: the shapes are measured on one AVD and Material 3 only** (2026-10-18). **Closed
   2026-10-24 for any window the window manager types a Dialog's or a panel's** (the amendment "Android's window by the
   window manager's word"; measured: the full-screen Compose dialog, a Views dialog laid full screen, the Compose and
   Views sheets, the alert): asked on a miss, its frame matched to the dumped root, it is marked presented, and a
   floating window against an edge is typed so too. **Standing:** a translucent or dialog-themed activity over another
   (TYPE_BASE_APPLICATION, another app window visible: the hint stays); a dialog opened or closed between the dump and
   the read (a refusal or a plain miss, never a false `Tapped`); API levels other than 33 (`unknown`: today's hint);
   an app's own window offset on both axes still reads as a `dialog` by the parser. Before:
   A floating
   window against the screen's top or left edge (a popup at the top-left corner, a bottom-anchored full-width dialog)
   and a full-screen dialog are not marked; an app's own window offset on BOTH axes reads as a `dialog` — a freeform
   (desktop-mode) window, a compat-mode app letterboxed and pillarboxed at once — while one offset on one axis only (a
   landscape window beside a cutout, a letterboxed or pillarboxed compat-mode app, a split screen's lower window) is
   not; an app's own clickable, labelled leaf laid from its window's top edge
   at full width, with a full-width sibling under it to the bottom, reads as a scrim; a Views `BottomSheetDialog`'s
   `touch_outside` fails the rule labelled or not (measured 2026-10-19), and is marked by Material's view ids instead
   (the amendment "a Views BottomSheetDialog by Material's ids"). What a mark changes is asked only for a target the
   tree does not hold, so a misreading costs a refusal or a stop, never a false `Tapped`. Accepted by the owner
   2026-10-18 with the active-window hint (decision 5: a window left unmarked is said as possible on every not-found);
   both shapes then unmeasured were measured in round 7's lab cells (docs/plans/2026-10-15-ground-truth-lab-app.md):
   the full-screen Compose dialog (dialog-fullscreen) stays unmarked, no fact in its dump; the Views `BottomSheetDialog`
   (bottom-sheet-dialog) is marked by the amendment "a Views BottomSheetDialog by Material's ids".
   **Measured 2026-10-19** (round 7's lab cells `presented/dialog-fullscreen`, `presented/bottom-sheet-dialog`, averi_lab;
   docs/bugs/2026-10-19-lab-android-views-bottom-sheet-dialog-is-no-presented-window-scroll-until-strokes-its-scrim-and-dismisses-it.md):
   a full-screen Compose `Dialog` (`usePlatformDefaultWidth = false`) is laid by Compose between the bars at full width,
   `[0,66][1080,2153]` — against the left edge, an app's window by decision 2 — and its dump carries no fact that tells
   it from an app's screen (what differs, the decor's levels and Compose's `DialogLayout` class, is theme- and
   toolkit-dependent): it stands as this residual, the hint its answer; `scroll_until` strokes it twice (nothing
   dismissed: it has no outside). A Views `BottomSheetDialog`'s `touch_outside` is UNLABELLED (`NAF="true"`) and both it
   and the sheet are laid between the bars (`[0,66]…[…,2154]` in a window `[0,0][1080,2220]`), so the scrim rule does not
   hold, labelled or not; worse than a timeout, `scroll_until` for a target beneath the scrim strokes up from (540,444),
   on the scrim, DISMISSES the sheet and reports the target "fully visible after 1 swipe" — lab note LW1, fixed at
   25da22d4 (the amendment "a Views BottomSheetDialog by Material's ids": the window marked by Material's own view ids,
   `…:id/touch_outside` followed by `…:id/design_bottom_sheet`, read against the scrim's edges, not the window's; live
   13/13 ok in three runs, docs/truth/live-records/android-vis-sheet-dialog-run1…3.json).
20. **idb lists no identifier on a UIKit table cell label: an id-asked target there is never found, only said so**
   (2026-10-23, the amendment "an idb read that lists no identifier"). The reply says the read's fact and idb's
   reasons, not which one holds: the read cannot tell a dropped id from one beneath a presented layer or the keyboard
   or on a container, so an agent may try a remedy that does not apply (close a layer that is not there, ask by
   `text:` an element that is beneath one) before the one that does. `scroll_until` still strokes for such a target (a
   stroke could bring in nodes that carry ids), so the live sheet-long-list F/L and short F stay `not-reached`, honest.
   Under the keyboard, `scroll_until`'s reply says the keyboard twice — the note's "close it first" and its own
   paragraph on the band, which says how hard hiding it is under idb — accepted: the paragraph is the measured one, and
   a note without the keyboard for that one reply would be a variant for a wording's sake. Remedy: close what lies over
   it, a `text:`/`label:` selector, or `treeSource: wda`.
   **Narrowed on idb's tap and fill wait** (2026-11-02, D32; "Amendment: the soft keyboard on idb's tap and fill
   miss"): where the read holds idb's keyboard band, read by its shape, the timeout names the soft keyboard and how to
   hide it on a line above idb's reasons — the keyboard reason said first, as a possibility; the asserts' not-found, a
   flow's `wait:` and an optional step's skip still give the reasons alone.
21. **On idb, a tap beneath a layer the list shows no sign of times out with idb's reasons, not the presented remedy**
   (2026-11-02, D32; what the amendments "idb's presented layer" (its Residuals) and "an idb read that lists no
   identifier" accepted, numbered). A presentation UIKit lays with no dismiss region in idb's list (a large-detent
   sheet, an alert, a transparent cover, the form's picker sheet) is no presented layer there. A target beneath it is
   not in the tree, so the tap waits its full wait (5 s by default) and times out "to appear". The reply gives idb's
   reasons (`noIdListed` on the alert's read, which lists no id; `idUnlisted` elsewhere), among them "If something
   covers it, close that first", rather than the presented remedy. No gesture is sent and nothing is claimed `Tapped`.
   The cost is the wait, and a hint that names every reason rather than the cause. Closed where idb's list holds UIKit's
   dismiss region (the medium sheet, the amendment "idb's presented layer") and under WDA, whose tree marks these
   layers. `scroll_until` for the same targets is residual 6 (strokes for a target not yet in the tree). Golden: the tap
   rows of alert-dim, dim-cover and sheet-background (A–D; tests/differential/golden/presented.known.ts) and of
   form-picker (name, country, submit; tests/differential/golden/forms.known.ts) are filed as this residual.
22. **On Android, a screen that shares an app id of its own with the next is told changed only inside a kept
   container; a screen with no id of its own says nothing** (2026-12-02, A128, the amendment "a screen frame's id
   names no screen"; A136, the amendment "a framework id names no screen"; 2026-12-03, A139, the amendment "AppCompat's
   decor id names no screen"; A141, the amendment "a page swapped inside a kept container"). `anotherScreen` compares
   the ids a read owns: no screen frame's, none in the platform's `android:id/` namespace, and none of AppCompat's
   sub-decor ids in the app's package; where those keep two reads one, the page inside the kept container the strokes
   touched down in is compared alone (screen-identity.ts#keptScope). What that leaves:
   - *Told, measured live* (A136): the lab's screen-change cells (fixtures/apps/cells/views.json: a drag on a list of
     identified rows replaces the page with one that shows the goal; scripts/truth/live-changed.ts; their dumps with
     the page after the swap, the `-two` twins, in tests/ui-tree/screen-identity.test.ts). Edge to edge under gesture
     navigation (views-swap) and in a centred framework Dialog (views-dialog-swap, whose window uiautomator dumps
     alone, so its `content` fills the dump's screen and is a frame) the stroke was said changed from the first runs
     (docs/truth/live-records/android-changed-a136-1…3.json). Under the framework ActionBar (views-actionbar-swap) the
     two pages share only `android:id/` ids — `content` below the bar, `action_bar`, `action_bar_container` and the
     system-bar backgrounds — and since A136's second slice the stroke is said changed there too
     (android-changed-a136-4…6.json); before it, `scroll_until` claimed the goal "fully visible after 1 swipe" on the
     page its own stroke put there (a136-1…3). Under AppCompat's ActionBar (views-appcompat-swap,
     Theme.AppCompat.Light.DarkActionBar) the two pages share only the decor's `android:id/` ids and AppCompat's
     sub-decor ids in the app's package — `decor_content_parent` (a screen frame, from the status bar to the
     navigation bar), `action_bar_container` and `action_bar` — and since A139's rule the stroke is said changed
     (android-changed-a139-4…6.json); before it, the same claim (a139-1…3). Inside an app's kept chrome
     (views-chrome-swap) the two pages share 14 ids of the app's own, and since A141's rule the stroke is said changed
     inside `fragment_container`, the container that holds its touch-down (android-changed-a141-4…6.json); before it,
     the same claim (a139-1…6, a141-1…3). Its counters in the same chrome, a list whose every listed row a drag
     carries out of the tree at the same rect (views-chrome-fling) and at a rect its collapsing header changes
     (views-chrome-collapse), read as a scroll before the rule and after it. Edge to edge, views-swap's page one swapped
     for another list under the touch-down, its rect differing on the top and both sides (views-list-swap), is said
     changed (android-changed-a145-1…3.json). Under three-button navigation (the owner switched emulator-5554 for one
     run and back, 2026-12-03) the same nine cases read as under gestures, three times: every changed case said
     changed, views-chrome-fling and views-chrome-collapse found, views-edge-collapse's known claim
     (android-changed-3btn-1…3.json); bands-three-button's five cases ok (android-bands-3btn-1.json).
   - *Told, read from dumps, not run live*: in a window that is not edge to edge (bottom-sheet-dialog.xml, the
     background below a `content` ending at y 2154) the decor's ids are `android:id/`, as under three-button navigation
     (bands-three-button.xml, its `navigationBarBackground` at [0,2088][1080,2220]), so the reads own only their app's
     ids; a full-screen dialog whose `content` stops short of 90% of the screen (dialog-views-fullscreen.xml's, 88.5%)
     owns its own lab ids, not `content`. Each is one dump, not a pair: that a replaced screen there is told is read
     from the ActionBar pair.
   - *Says nothing*: a read whose ids all lie on screen frames — the decor's `content` alone (10 of the Android
     fixtures: the lab's carousels, held-no, alert-dim), or an app's id on its own screen-filling root (views-banner's
     and views-drawn-over's `run`, left out with the frame) — and a read whose every id is the platform's: the system's
     app chooser (tests/fixtures/uiautomator-lab-resolver*.xml, owning no id, pinned), a platform AlertDialog — or the
     platform's and AppCompat's sub-decor's alone (an AppCompat screen whose views carry no id of the app's; a synthetic
     read pinned in tests/ui-tree/screen-identity.test.ts, no lab dump). Such a read is never told another screen, as a read
     with no id at all never was (the amendment "idb's presented layer", its Residuals).
   - *Still one screen*: other ids an app's own package carries across its screens — a toolbar, a bottom navigation or
     a fragment container a fragment swap keeps — where the strokes touched down in no kept container: none holds them
     all, covers half the screen, and is listed once at the same rect in both reads (the container moved, resized or
     listed twice with the swap; the strokes on the chrome itself). Two screens that share such an id are then read as
     one, and a stroke that replaced the one with the other is not told. Nor is a page swapped inside a kept container
     for another list, or for a layout the same stroke also scrolled: a scroll view under the touch-down in the read
     after excuses it (the amendment's cost). A presented window that shares an id of its own with the screen beneath
     keeps it one screen, as on iOS, which is never compared inside a container. No lab cell holds these shapes; the
     edges are pinned on edited views-chrome-swap dumps (tests/ui-tree/screen-identity.test.ts).
   - *Told where it should not be* (not this residual's, stated beside it; the RECYCLED ROWS residual of
     screen-identity.ts#ScreenChange): on Android, a list edge to edge, in no kept container, whose header collapses on the
     drag (the list's top alone moves) and whose identified rows all recycle is told changed where it scrolled — read as
     another screen by the whole screen's ids, nothing persisting under the touch-down, since `touchedPersists` excuses
     a scroll view only at its very rect: loud, and by the code's reading cleared by calling again (the header
     collapsed, a next stroke the same way leaves the list at its rect, so its scroll view persists; not run live).
     Measured live on the lab's views-edge-collapse: `scroll-called-changed` in three runs of three
     (android-changed-a145-1…3.json), a KNOWN entry in scripts/truth/live-known.ts; its pair pinned in
     tests/ui-tree/screen-identity.test.ts. Not excused (backlog A145, which declined the excuse): a scroll view grown on its
     leading edge alone would also have excused, measured 2026-12-03 over the corpus's 70 Android dumps then (before
     A143's four), 154 of the 1202 pairs of distinct dumps holding a scroll view that read changed (form-* against
     carousel-in-list* among them), and a sheet's list dismissed over a host list has that very shape, which no Android
     presented dump holds to test. Reopen when a presented cell lists a scroll view over a host list and
     screen-identity.ts#screenChangedUnder is given the stroke's direction.
   - The live golden: averi's own verdict on the swapped page other than the changed stop fails a run, as an unknown
     MISMATCH — the goal claimed visible (`changed-claim`) or a stop that calls it absent or out of reach
     (`changed-unsaid`: scroll_until's own failure, scripts/truth/replies.ts#scrollVerdictSaid); a LOUD `no-swap` (the
     cell's swap never logged) or `not-reached` (no averi verdict: the client threw, the tree read failed, the
     arguments refused) fails none (scripts/truth/live-known.ts's convention).
   - The theme a cell asks: MainActivity#show recreates the activity when the next cell wants another theme (the
     framework ActionBar's, AppCompat's or the lab's own), the in-process switch from one cell to the next. The lab's launches go
     through a force-stop and `am start`, so a live case starts its activity in its cell's theme and never recreates.

## Bug notes

docs/bugs/2026-12-28-android-a-react-native-development-build-is-refused-every-tap-under-its-debugging-overlay.md
docs/bugs/2026-10-13-ios-wda-rn-transparent-modal-dim-overlay-is-no-cover-tap-reported-done.md
docs/bugs/2026-10-13-ios-wda-sheet-background-is-no-cover-tap-goes-through-to-the-screen-beneath.md
docs/bugs/2026-10-14-ios-wda-sheet-dim-labelled-dismiss-region-is-no-presented-screen-scroll-until-swipes-the-sheet.md
docs/bugs/2026-10-14-ios-swiftui-blur-overlay-has-no-node-tap-beneath-reported-done.md
docs/bugs/2026-10-14-ios-wda-scroll-until-swipes-under-a-presented-screen-when-the-target-is-below-the-fold.md
docs/bugs/2026-10-14-ios-wda-tap-and-pixel-assert-beneath-a-presented-screen-give-scroll-or-status-bar-advice-when-nothing-of-the-target-shows-below-the-bar.md
docs/bugs/2026-10-14-ios-color-assert-on-a-sliver-beneath-a-presented-sheet-measures-the-sheet-and-passes.md
docs/bugs/2026-10-15-lab-android-scroll-until-strokes-the-presented-layer-over-its-target.md
docs/bugs/2026-10-19-lab-android-views-bottom-sheet-dialog-is-no-presented-window-scroll-until-strokes-its-scrim-and-dismisses-it.md
docs/bugs/2026-10-16-lab-ios-idb-lists-uikit-table-rows-without-their-identifier.md

## Amendment: a bare note for a call that takes no timeout (2026-12-11, A167)

The bare loading note (ui-tree/miss.ts#bareNote, cure `awaitRender`) ended "compare with screenshot, and a longer
timeout may be all it needs" for every reader. A flow's `tap:` and `fill:` steps, its `wait:` and every assert take a
`timeout`; the MCP `tap` and `type_text` take none: their wait is the settle budget. Under those two the note named a
knob the caller does not have.

**Decision.** A reader whose caller can set no timeout says so (interact/resolve.ts#SettleOptions `timeoutFixed`, set
by mcp/tools.ts#acting for both tools), `missOf` marks its `bare` miss `timeoutFixed`, and the note ends "compare with
screenshot, and asserting it present with a longer timeout first may be all it needs": an `assert` waits as long as it
is told, then the call is repeated. The note of a layer to close (`closeLayer`) and of a bare tree that scrolls
(`strokedBareNote`) name no timeout and are unchanged, and so is every flow's and assert's wording. The MissedError
carries the marked miss, so any later quote of its note says the same words.

**What it changes.** Only the two tools' replies on a bare last read. Golden over tests/fixtures/truth: `## Changed: 0`
(its rows run no MCP tap or type_text).

## Amendment: a read error's advice, once per reply (2026-12-12, A165)

A one-line reply quotes a failed read by its first line, the cause (ui-tree/miss.ts#unreadWords,
ui-tree/read-tree.ts#readErrorLine): an `optional:` step's skip line, a `branch:` timeout skipped in one, a `⚠ detect`
line, an assert's detail. The rest of the error — idb's empty-tree advice (terminate and relaunch, then reboot, or
`treeSource: wda`), an ExecError's argv and stderr beneath its first line — was said nowhere: a ladder refused on a
stuck idb told the agent the cause four times and what to do never. A thrown poll timeout says it whole beneath its
headline (read-tree.ts#pollTimeoutMessage), which stays.

**Decision.** The later lines are said once per reply, as one line `↳ read error: <the later lines joined>` after the
line, or the assert block, that first quotes it (ui-tree/miss.ts#unreadAdvice). They travel as data, never parsed back
out of a message: a thrown failure whose message quotes a failed read is a ui-tree/miss.ts#UnreadError carrying them
as `readAdvice` — a poll timeout's (interact/resolve.ts#notFound, resolveSettled's hold-still timeouts,
flow/engine.ts#waitTimeoutError), which says the error whole beneath its headline, and `scroll_until`'s on a read that
failed (interact/scroll-text.ts#scrollFailure), whose one-line sentence gets the `↳ read error` line beneath it, so the
MCP reply says it once. In a flow the engine keeps a per-run set (flow/engine.ts#FlowEngine `advise`), and an
`optional:` skip advises what its error carries; a failing run drops the trace's line exactly when the error it fails
on carries the same words, which its message says, so those words are not said twice (round 3, below, extends what
"carries" means to a wrapper's `cause`). The asserts carry theirs beside
the detail (verify/assert.ts#AssertResult `readAdvice`, only when the detail quotes the read error), and
run/run-reply.ts#legText says each distinct one once beneath the assert lines, none the trace already says. Every
one-line quote is unchanged: the advice never enters a parenthesis.

Rejected: reading the advice back out of a poll timeout's message, and dropping the trace's line when the failing
message holds its words as a substring, whitespace collapsed. An advice holding a run of spaces is then said twice, and
an advice of one word the failing wait's own headline holds (`home`) is said nowhere.

**What it changes.** A trace, assert reply or `scroll_until` reply whose read error has more than one line gains one
line. Golden over tests/fixtures/truth: `## Changed: 0` (its rows read no tree that fails).

### Round 3: the advice through a wrapper, and redacted at the end (2026-12-12)

The review found the advice said zero times or twice where the failure was not itself the UnreadError. The keyboard
guard wraps a look that failed in its own error with the look's failure as `cause` (interact/keyboard-model.ts
#failedLookMessage: KeyboardWithoutDismissal, AfterKeyboardDismissal, AfterDismissalTap): an `optional:` tap skipped
on it quoted the read but advised nothing, and the same failure not optional, after an earlier skip had advised the
error, said it in its message and kept the trace's line. A fill whose field could not be read again after its focus
tap put the raw read error, every line, in the middle of its sentence, and carried nothing.

**Decision.** ui-tree/miss.ts#readAdviceCarried finds the first UnreadError in the error's `cause` chain, bounded as
flow/engine.ts's `noVerdictIn` walk is. That is sound because every wrapper with a cause keeps the cause's later lines
in its own message: failedLookMessage swaps only the headline, flow/engine.ts's `OptionalNotSkipped` says its
refusal's message whole after its own words, and `LostAfterSighting` says its cause's message. Where the cause was a
raw read error, it is made an UnreadError of the same words: the post-fill dismissal's confirming read
(interact/keyboard-in-tree.ts), whose message is unchanged. A fill's failed re-read (interact/fill.ts#FillValueFailure,
`reread-failed`) now quotes the read error by its first line, `fill: could not re-read <target> after focusing it —
last UI tree read failed: <first line>. …`, with its later lines on a `↳ read error` line beneath the sentence
(ui-tree/miss.ts#withReadAdvice), that UnreadError its cause. `scroll_until`'s `clickable` stop carries a failed read
it quotes as `across` does (interact/scroll-text.ts#scrollFailure). A run's trace is redacted again with every secret
resolved by its end, in the failure it throws and the trace it returns (flow/engine.ts#FlowEngine `redactedTrace`):
`log` redacts with the secrets known when it logs, so a line logged before a later step resolved a secret its text
holds said it, and the failing run's comparison of that line with the carried words, redacted, missed.

**What it changes.** A fill's re-read failure's sentence (`last UI tree read failed:` before the read error's first
line, its later lines beneath), and a flow's trace on such errors. Golden over tests/fixtures/truth: `## Changed: 0`.

## Amendment: a failure's own line quotes the read error too (2026-12-12, A202, A203)

A165 gave the read error's one-line quote and its advice to the `optional:` skip line, but a flow's failure lines
quoted the failure by its headline alone (util/error-message.ts#errorHeadline): `✗ <step>: failed — Timed out …
to appear`, `⚠ reach <rung>: failed …` and a salvage's or recovery's `⚠ <label>: failed …` read like a slow
screen on a device that was never read, and their advice was said nowhere unless another line had quoted the same error. iOS's
launch and link notes (adapters/ios-foreground.ts, `could not check that <app> is in front (<first line>)`) dropped a
failed read's later lines the same way.

**Decision.** Those flow lines say the failure as the skip line does: its headline, then the read-error parenthesis of
a poll timeout whose last read failed, joined as one line (flow/engine.ts#failureQuote over
ui-tree/read-tree.ts#readErrorLine), and advise what the failure carries (FlowEngine `logFailed`, A165's `advise` and
`guard` unchanged). The foreground wait carries its failed read's later lines on AppHolder's `unchecked` answer as
`readAdvice` (util/error-message.ts#errorAfterHeadline, the rule ui-tree/miss.ts#unreadAdvice now says through, since
adapters/ may not import ui-tree/); launch_app's and open_deep_link's replies say it on a `↳ read error` line beneath
the ⚠ line (mcp/tool-text.ts), and a flow's `launch` step advises it. An appinfo failure is no tree read and carries
none. A failure with no read error, and a note with no later lines, read as before.

**What it changes.** A flow's `✗`, `⚠ reach` and `⚠ <label>` lines on a failed read gain the parenthesis; an iOS
launch or link stopped by a multi-line read error gains one line. Golden over tests/fixtures/truth: `## Changed: 0`.

## Amendment: an appinfo failure's later lines go on no line (2026-12-12, A208)

A203 left a failed `simctl appinfo` in iOS's foreground wait (adapters/ios-foreground.ts) quoted by its first line, its
later lines said nowhere: it is no tree read, so A165's `↳ read error` line does not fit it. The question was whether
they need a line of their own. Read first what that first line was: appinfo's failure was exec's ExecError as thrown,
whose first line is its argv, so the note read `could not check that <app> is in front (Command failed (exit 149):
xcrun simctl appinfo <udid> <app>) — …`, or `(Command timed out: xcrun simctl appinfo …)`. The command, not what
failed; what failed (stderr) was in the later lines. And simctl's stderr opens with CoreSimulator's header, `An error
was encountered processing the command (domain=…, code=N):`, whose cause is on the line after it.

**Decision.** The cause rides on the one line, so the later lines need none. IosAdapter's appinfo throws A166's
`exec.ts#ExecError.causeFirst`, which under simctl's header takes the line after it, the header's domain and code
behind it in short form (ADR 0043's A208 amendment). The note now quotes `simctl exited 149: Unable to lookup in
current state: Shutdown (com.apple.CoreSimulator.SimError, code 405)`, or `simctl timed out`. What is left beneath, the
argv and any stderr after the cause, goes on no line: no second `↳` kind, nothing added to AppHolder's answer. What
would the agent act on there? Nothing a line would change. The launch's wait asks appinfo only after `simctl launch`
answered, so the app is installed and the simulator was up a moment ago. A link's wait in practice meets no failed
appinfo exec: its scheme lookup asked appinfo first, and either cached the names the wait then reads, or failed or
found no Path and so opened the link without a wait (adapters/ios.ts#IosAdapter.openDeepLink). Only the launch's wait
sees one. What is left is a slow or failing simctl, or a simulator that went down since, and the cause on the note's
line says which. For the first the advice is the note's own: read again before trusting a read. For the second the
reads after the launch fail in their own words, and their advice is A165's line. The argv is averi's own command,
which the agent did not choose and cannot change. A tree read's later lines are different: they are advice (idb's
restart, adb's reconnect), which the agent acts on.

**What it changes.** An iOS launch whose appinfo exec failed quotes `simctl exited N: <cause> (<domain>, code N)`
under simctl's header, `simctl exited N: <stderr's first line>` otherwise, `simctl was killed by SIGNAL` or `simctl
timed out` in its note's parenthesis, not the argv. A link whose scheme lookup's appinfo failed says the same on its
stderr line (`could not read <app>'s URL schemes (…)`). launch_app's and open_deep_link's replies and a flow's `⚠
launch` line gain no line. Golden over tests/fixtures/truth: `## Changed: 0`.
