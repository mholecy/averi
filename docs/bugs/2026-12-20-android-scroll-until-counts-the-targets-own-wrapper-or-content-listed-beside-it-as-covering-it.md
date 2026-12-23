# BUG: on Android, `scroll_until` refuses a React Native target as covered by its own wrapper View, or by a link laid inside it; averi never counts a node of the target's own ancestry or subtree in the dump, so the dump most likely listed them BESIDE the target (React Native's flattening), where every excuse for that shape asks for exact containment

> **Status (2026-12-23): fixed on Android and under WebDriverAgent**, on Android at `fbae905b`, its misreads closed after review (backlog A230; ADR 0015's and
> ADR 0024's A230 amendments).
> The hypothesis below held: React Native mounts the content of a View with a `testID` beside it, and the dump lists
> the two as siblings. averi now asks one screenshot whether the wrapper or the link paints anything over the target,
> where it refused before.
>
> - Captured: the lab's rn-wrapper and rn-row (tests/fixtures/truth/android-rn-averi_lab-api33/), with real covers
>   beside them. Case 1 is reproduced by a header that ends 1 or 2 px past its wrapper through yoga's rounding. The
>   report's own styles (24, -20, 20) keep it inside at 2.75 px per dp, and overhang by 1 px at 2.625 with the wrapper
>   on half a pixel. Case 2 is reproduced by a link taller than its row, or one that ends 1 px below it, under
>   `fully: true` and in the `color` assert.
> - Live on averi_lab: docs/truth/live-records/a230-rn-siblings/.
> - Still refused: a wrapper that starts inside its content (rn-wrapper O; the reply now says it may be the element's
>   own), and a link with a control's role. Read as content though it is a cover: one in its row's own colour on a
>   screen of that colour (rn-row M); the reply names it.
> - A header with no colour of its own, as the reports' (rn-wrapper B), is told by its title. Every reply that goes on
>   names the wrapper read so, whatever told it: some covers would read the same (ADR 0024's residuals).
> - WebDriverAgent (2026-12-23): both cells captured, docs/truth/live-records/ios-measure/a230/. The row's link is asked
>   about as on Android: rn-row T, B, W and L pass. The wrapper is not asked about; the covers K, V and I, which read as
>   clear there, are a bug of their own:
>   docs/bugs/2026-12-23-lab-ios-wda-taps-a-react-native-target-under-a-cover-that-holds-it-whole.md.
> - Owed: rn-row in the iOS corpus. Its P is faded at the top in the record, and the cell now starts lower on iOS. The
>   owner's command, the React Native lab app built from this source and installed on the lab simulator first
>   (fixtures/apps/rn/README.md):
>   `node --import tsx scripts/truth/capture.ts --udid <lab simulator> --app react-native --cells rn-row --out tests/fixtures/truth/ios-rn-iphone17-ios27`.
>   That run's manifest names the simulator "averi-lab iPhone 17"; another device needs an `--out` of its own.

**Found 2026-12-20** by an agent verifying a React Native app through the installed averi 1.0.0 (npm), on macOS
(Darwin 27.3), an Android emulator (API 37), React Native 0.86 on the New Architecture (Fabric). Reported from the
consumer side. Nothing was reproduced in the lab, and the tree dumps of the two screens were not kept.

## Observed

Twice on one day, `scroll_until` refused or flagged an element as lying under a node that, in the app's code, is the
element's own ancestor or descendant. Neither node covers the element on screen. Both times the agent judged the result
a false positive from a screenshot and moved on, after spending its time on the investigation.

1. **The wrapper.** Scrolling up to `id:clients_detail_notes_accordion_header`, a Pressable header row inside a list
   header, `scroll_until` stopped with a reply of the form "overlapped by … clients_detail_notes_slot … which is drawn
   on top is not told" (the full reply, with the cover's rect, was not kept).
   - `clients_detail_notes_slot` is the header's own wrapping View, a parent with `paddingTop: 24`.
   - The header grows its 44 pt touch target upward: `paddingTop: 20` on the header, with a matching
     `marginTop: -20` on an intermediate root. Read from the styles, its bounds reach into the wrapper's padding but
     stay inside the wrapper. The dumped rects were not checked.
   - The header was in view on the screenshot.
2. **The link.** Scrolling up inside a bottom sheet's scroll body to `id:clients_contracts_filter_header`, a header
   row View, `scroll_until` reported that the element "stayed under text 'Zrušiť filter'".
   - That text is a link, a Pressable holding a Text, and a child of the header row itself, right-aligned in it.
   - The row was at the top of the body and fully visible.

## What averi does today (verified in src/ and dist/ at 1.0.0)

Source read at tag `v1.0.0` (2979d256), dist read in the installed npm package `averi@1.0.0`. The same rules stand at
HEAD (924c692d, 1.1.0): reading-order.ts:125 and :221, placed.ts:177-179, draw-order.ts:455, :469 and :1709.

**Which reply is which.**
- Case 1 is a cover of order `untold`: `overlapped by <cover>, the two listed in reading order: which is drawn on top
  is not told` (src/ui-tree/cover.ts:146, :180; dist/ui-tree/cover.js:81, :110).
- Case 2 is the `covered` shortfall, `element reached the viewport but stayed ${underText(short)}`
  (src/interact/scroll-text.ts:1244-1246; dist/interact/scroll-text.js:991). `underText` (:191-204) says a cover of
  order `drawn` or `seenOver` as `under <cover> … drawn over it` (cover.ts:148-151), so this cover was not `untold`.
- A cover is named by its own label, else its own identifier (src/ui-tree/node-words.ts:86-87; dist :51). In case 1
  the cover was the node carrying the id `clients_detail_notes_slot`. In case 2 it was a node of role `text`, i.e.
  a `TextView` (src/adapters/android-tree-dialect.ts:15).

**A node of the target's own ancestry or subtree in the dump is never its cover.**
- An `untold` cover is exactly a member of the reading order's `unordered` set (src/ui-tree/draw-order.ts:1851;
  dist/ui-tree/draw-order.js:1377). `peersOf` builds that set from the target's siblings only, `p.parent ===
  target.parent` (src/ui-tree/reading-order.ts:217-225; dist/ui-tree/reading-order.js:137). It also drops any sibling
  whose rect holds the target whole or lies wholly in it (`overlapsApart`, :122-126; dist :49-51).
- A `drawn` cover comes from what is walked after the target, outside every place of its subtree (`laterThan`,
  draw-order.ts:1715-1716; dist :1241). The exposure adds only the reading order's `before` siblings, a flat list's tab
  items (:1830, never on a nested tree) and the covers of marked presented layers (`coversAhead`,
  src/ui-tree/presentation.ts:314) (draw-order.ts:1833-1853).
- The Android tree keeps the dump's nesting as dumped. `normalizeNode` keeps every node under its dumped parent
  (android-tree-dialect.ts:277-336), and the walk follows it (src/ui-tree/placed.ts:42-54). Neither rebuilds a parent
  from geometry.

So at 1.0.0 neither reported cover can come from a dump in which it is the target's ancestor or descendant. In case 1,
uiautomator must have listed the slot as the header's **sibling**. In case 2 it must have listed the TextView
**outside the row's subtree**. Either that, or the matched node is not the one the agent meant (for example a second
node with the same id).

**averi already models React Native listing a View's content as the View's siblings.** Each excuse for that shape asks
for exact containment in tree units, which are pixels on Android, with no allowance:
- The wrapper. In a run marked `readingOrder`, a childless node the app named is drawn unless it holds some sibling
  with area wholly within its rect (`flattenedWrapper`, placed.ts:150-164, and the `structural` excuse, :178-179;
  dist/ui-tree/placed.js:126-127, :138). `rectWithin` is strict (src/ui-tree/geometry.ts:528-530). ADR 0015's LR3
  amendment (item 2) introduced this for WDA, and its accepted residual reads: "A wrapper WDA flattens that holds no
  sibling whole (its content laid partly outside it) reads as drawn — a false refusal, the safe direction". The LR4
  amendment carries the rule to uiautomator runs that pass AOSP's location sort (`markLocationSorted`,
  src/adapters/android-accessibility-order.ts:40-46; dist :46).
- The peer test. `overlapsApart` drops a sibling that holds the target whole. Its only tolerance is for two rects the
  same within a pixel (reading-order.ts:125).
- The content. The `onTarget` row excuses (a) a sibling that is non-interactive, narrower than the target, ends at or
  above the target's bottom and has its centre on it (`drawnOn`, draw-order.ts:449-459; dist :39-45), and (b) one level
  below such a sibling, a non-interactive node lying wholly inside a childless target (`ownContent`, :466-471;
  dist :53-56). Its doc states the limit: "Still covers: an interactive descendant, one reaching outside the target,
  anything under a sibling that is not drawn on it" (:1016-1018).
- A React Native Pressable dumps as `android.view.ViewGroup`, which is not in `ROLE_MAP`, so it reads as `container`
  (android-tree-dialect.ts:12-31, :300; dist :13, :244). That role is not interactive (src/ui-tree/selectors.ts:188-197),
  so a link's Pressable can pass `drawnOn`.

**How each case reads under that shape (a hypothesis: the dumps were not kept).**
- Case 1. The slot is a childless named leaf, sibling of the header in a marked run, listed before it (its top lies
  higher, `compareByLocation`, android-accessibility-order.ts:19-23). For the refusal to happen, the header's dumped
  rect must reach at least 1 px past the slot's on some side, and no other sibling may lie wholly inside the slot.
  Then the `structural` excuse fails, so the slot draws for the peer test (draw-order.ts:1703-1704). `overlapsApart`
  holds, and the slot holds the header's centre, so it is `before`, hence `unordered`, hence `untold`
  (reading-order.ts:236-248): the reported reply word for word. A screenshot cannot lift it either. The slot draws
  nothing, and a sibling that draws nothing over the target's centre "stays an untold cover" (ADR 0015's D84 amendment;
  ADR 0024's opacity guard, Decision item 3). If the dumped rects nest as the styles suggest, none of these rules fires
  (`overlapsApart` false, `flattenedWrapper` true). The dump would then differ from the style reading, by an amount
  only the dump shows. A Yoga rounding pixel, or the negative margin itself, would be enough.
- Case 2. The row `clients_contracts_filter_header` is a childless named leaf. Its title and the link's Pressable are
  listed after it as siblings, the link's TextView one level below the Pressable. That shape is excused while the
  Pressable ends at or above the row's bottom and the text lies wholly inside the row. If either reaches past the row's
  dumped rect (a hit area or a line box taller than the row), `drawnOn` or `ownContent` fails. The TextView is then a
  `drawn` cover, and the reply reads `under text "Zrušiť filter" (…), drawn over it`. The plain stop refuses only on a
  cover over the element's centre (`stopStanding`, src/ui-tree/standing.ts:1277-1281; dist/ui-tree/standing.js:538).
  The `fully` stop refuses on any cover, and names the one over the centre, else the last (:1309; dist :570). A
  right-aligned link holds a full-width row's centre only on a narrow row, so this call probably had `fully: true`.
  That is not in the report.

**The edge cases asked about.**
- A child whose bounds leave its parent through a negative margin. While the dump nests them, no rect is compared at
  all: `laterThan` and `peersOf` decide by place in the walk, not by geometry. Such a child is never its parent's
  cover, nor the reverse. Geometry decides only once they are listed as siblings, and there it is strict (above).
- A dump that flattens or reorders collapsed React Native views and loses the parent link. That is the hypothesis
  above. There is no geometric fallback for "this is its own wrapper" beyond `flattenedWrapper`'s whole containment.
- A text merged into a Pressable's content description. The label is `content-desc`, else `text`
  (android-tree-dialect.ts:282, :301). A Pressable carrying a merged label would be named `container "Zrušiť filter"`.
  Case 2's cover was named `text`, a TextView, so merging is not what happened there, as far as the reply shows.

## Why it matters

A wrapper View with a `testID` and a touch target grown by a negative margin, or a header row holding a link, are
ordinary React Native layouts. Under this rule, each can fail a `scroll_until` on a target fully on screen. Case 1's
remedy (no scroll tells, see a screenshot) cannot help: the wrapper draws nothing for a screenshot to see. ADR 0015
calls the wrapper's refusal "the safe direction", but every such refusal costs the consumer an investigation. Two in
one day on one app suggests the shape is common on Fabric, not rare. These are the first field cases on Android, and
case 2 extends the accepted residual from the wrapper to the target's own content.

## What would settle it

A `ui_snapshot` of each screen taken at the refusal, whole or filtered to the target's parent (Android prints the
`"readingOrder": true` mark, src/mcp/tools.ts:401), together with the full reply, which carries the cover's rect:
- case 1: whether `clients_detail_notes_slot` is the header's parent or its sibling, both rects, and the slot's other
  siblings;
- case 2: whether the row has children; the rects of the link's container and of its text against the row's; and
  whether the call passed `fully: true`.

If the dump nests the pairs, this hypothesis is wrong, since 1.0.0 cannot produce these covers from a nested dump.
The next suspect is then the resolved target (a duplicate id).

## Remedies (owner's choice, in priority order)

1. **Capture the shapes.** Add a lab cell to the React Native app (Fabric, Android and WDA) with the two shapes:
   - a `testID` wrapper with `paddingTop: 24` around a Pressable whose root has `marginTop: -20` and `paddingTop: 20`;
   - a `testID` header row View holding a title and a right-aligned Pressable link.

   Capture the uiautomator and WDA trees into tests/fixtures/truth. This settles whether Fabric lists them as siblings
   and by how much they overhang, before any rule changes.
2. **If confirmed, allow an overhang in the flattened-shape excuses.**
   - Let `flattenedWrapper` (and the matching side of `overlapsApart`) accept a sibling lying within the wrapper grown
     by a small physical allowance, scaled like `labelOverhang` (draw-order.ts, ADR 0014's 2 dp), or a sibling that
     holds the wrapper's centre and most of its area.
   - Let `drawnOn` and `ownContent` take content overhanging the childless target by the same allowance.

   Each widening risks the false "clear" ADR 0015 already names (a cover that holds a small sibling whole reads as a
   wrapper). Weigh it against the corpus sweep, as LR3 and D84 were.
3. **Say it in the reply, at no change of verdict.** When the cover is a childless named leaf in a reading-order run
   that would be a flattened wrapper but for an overhang of N px, or content of a childless target but for N px past
   its edge, name that: "… holds the element but for 3 px at its top: React Native may list the element's own wrapper
   beside it; check `ui_snapshot`". The agent then needs no investigation. This is the cheapest step and helps even if
   step 2 is declined.
4. **Document it.** Add an entry to skill/references/troubleshooting.md, keyed by "overlapped by … which is drawn on
   top is not told" and "stayed under" naming the element's own wrapper or content, pointing at the sibling listing in
   `ui_snapshot`.

## Repro (not run in the lab)

A React Native 0.86 app on the New Architecture, on an Android emulator. Build the two shapes of remedy 1 inside a
scroll view, and call `scroll_until id:<header>` from below (with `fully: true` for the link shape). Expect case 1's
`untold` refusal, and case 2's "stayed under text …", if the dump lists the wrapper and the link beside the target and
their rects overhang it. Unmeasured: whether Fabric's dump lists them so, and whether the overhang is the negative
margin's, a rounding pixel's, or neither.
