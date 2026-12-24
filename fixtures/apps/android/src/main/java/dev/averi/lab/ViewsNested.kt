package dev.averi.lab

// The views family's nested-control cell (fixtures/apps/cells/views.json, backlog A241): a clickable target with
// something that takes touches over its centre, in each of Android's two widget kinds — classic Views and Compose.
// Rows, top to bottom, the View rows first: `inside`, a clickable child of the target; `beside`, a clickable SIBLING
// drawn over it, as a later child of the row; `handler`, a sibling that takes the touches with a gesture handler (a
// touch listener, a detectTapGestures) and is no clickable node; `beneath`, a clickable sibling the target is drawn over,
// which shows nothing. What it answers: which of the two a tap at the
// target's centre fires, where src/interact/tap-judgement.ts#LandsOn says what it may be.
//
// Each row is a 300x64 dp target (lab.<cell>.<kind>.<row>) and a 100x40 dp control at its centre
// (lab.<cell>.<kind>.<row>.over, so named in `beneath` too); a tap logs `tap` with the tag of the one that took it, `<kind>.<row>` or
// `<kind>.<row>.over`. Both frames are reported, in screen pixels.

import android.app.Activity
import android.graphics.Color
import android.graphics.Rect
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

/** The nested-control cell's id. */
internal const val NESTED_CELL = "views-nested"

private val NESTED_ROWS = listOf("inside", "beside", "handler", "beneath")
private const val TARGET_COLOR = 0xFF1E88E5
private const val OVER_COLOR = 0xFFFDD835

private val OVER_WIDTH = 100.dp
private val OVER_HEIGHT = 40.dp

/** The first row's top and the step from a row to the next, in dp; the Compose rows go on below the View rows. */
private const val FIRST_TOP = 60
private const val ROW_STEP = 84

/** The nested-control cell's screen (see the file's head). */
internal fun nestedScreen(activity: Activity, cell: Cell, lab: Lab): View {
    val px = Px(activity)
    val screen = FrameLayout(activity).apply { setBackgroundColor(Color.WHITE) }
    val named = { tag: String, color: Long ->
        FrameLayout(activity).apply {
            setBackgroundColor(color.toInt())
            contentDescription = tag
            identifiedAs(this, "lab.${cell.id}.$tag")
            reportOnLayout(this, tag, lab)
        }
    }
    val centred = { FrameLayout.LayoutParams(px(OVER_WIDTH), px(OVER_HEIGHT), Gravity.CENTER) }
    NESTED_ROWS.forEachIndexed { i, row ->
        val tag = "view.$row"
        val target = named(tag, TARGET_COLOR).apply { setOnClickListener { lab.event("tap", tag) } }
        val over = named("$tag.over", OVER_COLOR)
        if (row == "handler") {
            over.setOnTouchListener { _, e -> if (e.actionMasked == MotionEvent.ACTION_UP) lab.event("tap", "$tag.over"); true }
        } else {
            over.setOnClickListener { lab.event("tap", "$tag.over") }
        }
        val holder = FrameLayout(activity).apply { addView(target, FrameLayout.LayoutParams(px(SLOT_WIDTH), px(SLOT_HEIGHT))) }
        when (row) {
            "inside" -> target.addView(over, centred())
            "beneath" -> holder.addView(over, 0, centred())
            else -> holder.addView(over, centred())
        }
        screen.addView(holder, FrameLayout.LayoutParams(px(SLOT_WIDTH), px(SLOT_HEIGHT), Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { topMargin = px(FIRST_TOP + ROW_STEP * i) })
    }
    val compose = ComposeView(activity).apply { setContent { NestedRows(cell, lab) } }
    screen.addView(compose, FrameLayout.LayoutParams(px(SLOT_WIDTH), FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
        topMargin = px(FIRST_TOP + ROW_STEP * NESTED_ROWS.size)
    })
    settleWhenDrawn(screen, lab)
    return screen
}

/** Reports `v`'s frame on the screen as `tag` whenever it is laid out. */
private fun reportOnLayout(v: View, tag: String, lab: Lab) {
    v.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
        v.post {
            val at = IntArray(2).also(v::getLocationOnScreen)
            lab.frame(tag, Rect(at[0], at[1], at[0] + v.width, at[1] + v.height))
        }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun NestedRows(cell: Cell, lab: Lab) {
    Column(Modifier.semantics { testTagsAsResourceId = true }, verticalArrangement = Arrangement.spacedBy(ROW_STEP.dp - SLOT_HEIGHT)) {
        for (row in NESTED_ROWS) {
            val tag = "compose.$row"
            val target = Modifier.size(SLOT_WIDTH, SLOT_HEIGHT).named(cell, tag, TARGET_COLOR, lab).clickable { lab.event("tap", tag) }
            val named = Modifier.size(OVER_WIDTH, OVER_HEIGHT).named(cell, "$tag.over", OVER_COLOR, lab)
            val over =
                if (row == "handler") named.pointerInput(Unit) { detectTapGestures { lab.event("tap", "$tag.over") } }
                else named.clickable { lab.event("tap", "$tag.over") }
            if (row == "inside") {
                Box(target, contentAlignment = Alignment.Center) { Box(over) }
            } else {
                Box(contentAlignment = Alignment.Center) {
                    if (row == "beneath") Box(over)
                    Box(target)
                    if (row != "beneath") Box(over)
                }
            }
        }
    }
}

/** A node identified and labelled by `tag`, painted `color`, its frame on the screen reported. */
@Composable
private fun Modifier.named(cell: Cell, tag: String, color: Long, lab: Lab): Modifier {
    val view = LocalView.current
    return testTag("lab.${cell.id}.$tag")
        .semantics { contentDescription = tag }
        .background(androidx.compose.ui.graphics.Color(color))
        .onGloballyPositioned { c ->
            val at = IntArray(2).also(view::getLocationOnScreen)
            val b = c.boundsInWindow()
            val inWindow = IntArray(2).also(view::getLocationInWindow)
            val dx = at[0] - inWindow[0]
            val dy = at[1] - inWindow[1]
            lab.frame(tag, Rect(dx + b.left.roundToInt(), dy + b.top.roundToInt(), dx + b.right.roundToInt(), dy + b.bottom.roundToInt()))
        }
}
