@file:OptIn(ExperimentalComposeUiApi::class)

package dev.averi.lab

// The base family (fixtures/apps/cells/base.json): the coloured-target host every coloured-target cell is drawn on —
// four slots down the screen, each target a solid rectangle of its own colour reporting its frame in screen pixels. The
// `open` cell is this host alone; a presented cell raises its layer over it (Presented.kt#PresentedLayer, which also
// marks the state ready). `card-tall` (backlog D89) is the host with its one target drawn tall (TallCard).
// `open-disabled` (backlog D66) is no host: DisabledScreen's buttons, disabled and enabled.

import android.graphics.Rect
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

/**
 * A slot's target, as on iOS (Slot in Base.swift): 300×64 dp, centred horizontally, its centre 142 + 180·slot dp down.
 * The views family lays its classic Views out from the same slots (Views.kt).
 */
internal val SLOT_WIDTH = 300.dp
internal val SLOT_HEIGHT = 64.dp
internal fun slotTop(slot: Int): Dp = (142 + 180 * slot).dp - SLOT_HEIGHT / 2

/**
 * One target: a solid rectangle of its own colour, `height` tall (a slot's, or TallCard's), no visible text, no ripple
 * (a screenshot taken during a probe tap must still show its own colour), its tap logged. Its frame is reported in
 * SCREEN pixels: the bounds in its composition's root view plus that view's place on the screen — a sheet's content
 * lives in a window of its own, and a Views BottomSheetDialog's ComposeView lies inside its window, not at its origin
 * (round 7: the bounds in the window there read 66 px low).
 */
@Composable
internal fun TargetBox(cell: Cell, t: Target, lab: Lab, modifier: Modifier = Modifier, height: Dp = SLOT_HEIGHT) {
    val view = LocalView.current
    Box(
        modifier
            .size(SLOT_WIDTH, height)
            .testTag("lab.${cell.id}.${t.tag}")
            .semantics { contentDescription = "Target ${t.tag}" }
            .background(Color(t.color))
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { lab.event("tap", t.tag) }
            .onGloballyPositioned { c ->
                val at = IntArray(2).also(view::getLocationOnScreen)
                val b = c.boundsInRoot()
                lab.frame(t.tag, Rect(at[0] + b.left.roundToInt(), at[1] + b.top.roundToInt(), at[0] + b.right.roundToInt(), at[1] + b.bottom.roundToInt()))
            },
    )
}

/** The cell TallCard draws. */
internal const val CARD_TALL = "card-tall"

/**
 * `card-tall`'s one target: SLOT_WIDTH wide, from 10 % of the screen's height to 90 %, centred — no scroll view, so a
 * stroke over the screen box touches down and lifts off on it (scripts/truth/live-pressed.ts).
 */
internal object TallCard {
    const val TOP = 0.1f
    const val HEIGHT = 0.8f
}

/**
 * The targets beneath the layer, each at its slot (`card-tall`'s TallCard), the cell's layer (none for `open`) raised by
 * PresentedLayer (Presented.kt).
 */
@Composable
internal fun CellScreen(cell: Cell, lab: Lab) {
    // testTagsAsResourceId per composition root: the screen, and the sheet's own window below.
    BoxWithConstraints(Modifier.fillMaxSize().background(Color.White).semantics { testTagsAsResourceId = true }) {
        for (t in cell.targets.filter { !it.onLayer }) {
            val x = (maxWidth - SLOT_WIDTH) / 2
            if (cell.id == CARD_TALL) TargetBox(cell, t, lab, Modifier.offset(x = x, y = maxHeight * TallCard.TOP), maxHeight * TallCard.HEIGHT)
            else TargetBox(cell, t, lab, Modifier.offset(x = x, y = slotTop(t.slot)))
        }
    }
    PresentedLayer(cell, lab)
}

/** The cell DisabledScreen builds. */
internal const val OPEN_DISABLED = "open-disabled"

/** The base family's screen: open-disabled's buttons (DisabledScreen), else the coloured-target host. */
@Composable
internal fun BaseScreen(cell: Cell, lab: Lab) {
    if (cell.id == OPEN_DISABLED) DisabledScreen(cell, lab) else CellScreen(cell, lab)
}

/**
 * `open-disabled`: a Compose Button(enabled = false) (lab.<cell>.off, "Disabled"), its enabled twin (lab.<cell>.on,
 * "Enabled") and a classic android.widget.Button with isEnabled false in an AndroidView (lab.<cell>.views-off, "Views
 * disabled", identified by Lab.kt#identifiedAs), down the screen's middle; ready once drawn. A press of a button that
 * takes it logs its `tap`.
 */
@Composable
internal fun DisabledScreen(cell: Cell, lab: Lab) {
    Column(
        Modifier.fillMaxSize().background(Color.White).semantics { testTagsAsResourceId = true },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(80.dp, Alignment.CenterVertically),
    ) {
        Button({ lab.event("tap", "off") }, Modifier.testTag("lab.${cell.id}.off"), enabled = false) { Text("Disabled") }
        Button({ lab.event("tap", "on") }, Modifier.testTag("lab.${cell.id}.on")) { Text("Enabled") }
        AndroidView(factory = { context ->
            android.widget.Button(context).apply {
                text = "Views disabled"
                isEnabled = false
                identifiedAs(this, "lab.${cell.id}.views-off")
                setOnClickListener { lab.event("tap", "views-off") }
            }
        })
    }
    LaunchedEffect(Unit) {
        delay(800)
        lab.settled()
    }
}
