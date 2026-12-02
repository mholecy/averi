@file:OptIn(ExperimentalComposeUiApi::class)

package dev.averi.lab

// The keypad family (fixtures/apps/cells/keypad.json, backlog A105a): an app's own PIN pad, for the live golden's keypad
// cases (scripts/truth/live-keypad.ts) — a flow's `type_pin:` with `keypad:`, its keys asked by id_pattern or by
// text_pattern (src/flow/engine.ts#runTypePin taps them one by one).
//
// Ten digit keys in a 3×4 grid (1–9, then 0 in the last row's middle): each a clickable box identified
// lab.<cell>.<digit> with its digit drawn on it, the identifier going with the digit wherever it is laid. Above them a
// title and one dot per digit received — no other digit on the screen, so `text_pattern: "{digit}"` names a key alone.
// After each press, the catalog's `keypad` (scripts/truth/schema.ts#KeypadSpec) says what the pad does `afterMs` later:
// `none` nothing; `shuffle` the digits laid on the keys anew, in another order; `slide` the whole pad animated over
// `slideMs` to the next of SLIDE_OFFSETS. A press before the last press's motion has finished — still waiting, or a
// slide partway — cancels it (a slide stops where it is, the next one starting from there) and schedules its own.
//
// The oracle (Lab.kt#field): every digit received, in order, as the field `pin` (written "" at launch) — never what a
// tree reports; each press also a `tap` event tagged with its digit. Each key's frame (`<digit>`) is reported once the
// pad has come to rest: at launch and after each motion.

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.random.Random

/** What the pad does after a press, `json` its catalog spelling (scripts/truth/schema.ts#KeypadSpec's `motion`). */
private enum class Motion(val json: String) { None("none"), Shuffle("shuffle"), Slide("slide") }

/** A keypad cell's pad as the catalog gives it (CatalogCell.keypad): its motion after a press, when, and how long a slide. */
private data class KeypadSpec(val motion: Motion, val afterMs: Long, val slideMs: Int)

/**
 * The cell's pad, or null — the cell then unbuilt, as any cell this app cannot build — when the catalog gives it no
 * `keypad` or a `motion` this app does not know (a stale build). Its timings read as Held.kt reads its phases: no
 * default of the app's own, an absent one 0.
 */
private fun keypadSpecOf(cell: Cell): KeypadSpec? {
    val keypad = cell.keypad ?: return null
    val motion = Motion.entries.find { it.json == keypad.optString("motion") } ?: return null
    return KeypadSpec(motion, keypad.optLong("afterMs"), keypad.optInt("slideMs"))
}

/** The digits as the pad first lays them, slot by slot: 1–9 in rows of three, then 0. */
private val DIGITS = listOf("1", "2", "3", "4", "5", "6", "7", "8", "9", "0")

/** The pad's horizontal offsets in dp: a slide moves it to the next, round and round. */
private val SLIDE_OFFSETS = listOf(0, 48, -48, 24)

private val KEY = 80.dp
private val GAP = 16.dp
private val KEY_COLOR = Color(0xFFE3E7F0)
private val DOTS_LINE = 40.dp

/** `order` laid anew in another order, the same for the same press: a run is repeatable. */
private fun shuffled(order: List<String>, press: Int): List<String> {
    val random = Random(press)
    var next = order.shuffled(random)
    while (next == order) next = order.shuffled(random)
    return next
}

/** The slot at a grid place: rows of three, 0's slot (9) the last row's middle, nothing either side of it. */
private fun slotAt(row: Int, col: Int): Int? = if (row < 3) row * 3 + col else if (col == 1) 9 else null

@Composable
internal fun KeypadScreen(cell: Cell, lab: Lab) {
    val spec = keypadSpecOf(cell) ?: return UnbuiltCell(cell)
    var pin by remember { mutableStateOf("") }
    /** The digit each slot shows: `order[slot]`. */
    var order by remember { mutableStateOf(DIGITS) }
    var presses by remember { mutableIntStateOf(0) }
    /** The pad's horizontal offset, in dp. */
    val offset = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    var pending by remember { mutableStateOf<Job?>(null) }
    val view = LocalView.current
    /** Each slot's layout, its frame read when the pad has come to rest. */
    val slots = remember { mutableMapOf<Int, LayoutCoordinates>() }

    /** Each key's frame on the screen, under the digit it shows now. */
    fun reportFrames() {
        for ((slot, c) in slots) if (c.isAttached) lab.frame(order[slot], screenFrame(view, c))
    }

    /** Two frames on: whatever moved has been laid out and placed. */
    suspend fun laidOut() {
        withFrameNanos {}
        withFrameNanos {}
    }

    fun press(digit: String) {
        pin += digit
        presses += 1
        lab.event("tap", digit)
        lab.field("pin", pin, false, null)
        if (spec.motion == Motion.None) return
        val press = presses
        pending?.cancel()
        pending = scope.launch {
            if (spec.afterMs > 0) delay(spec.afterMs)
            when (spec.motion) {
                Motion.None -> Unit
                Motion.Shuffle -> order = shuffled(order, press)
                Motion.Slide -> offset.animateTo(SLIDE_OFFSETS[press % SLIDE_OFFSETS.size].toFloat(), tween(spec.slideMs))
            }
            laidOut()
            reportFrames()
        }
    }

    Box(Modifier.fillMaxSize().background(Color.White).semantics { testTagsAsResourceId = true }) {
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(top = 48.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text("Enter your PIN", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.testTag("lab.${cell.id}.title"))
            Spacer(Modifier.height(16.dp))
            // One dot per digit received, an en dash while there is none — in a line of a fixed height: the two glyphs'
            // lines differ, and the pad below must not move when the first digit lands (keypad-static moves never).
            Box(Modifier.height(DOTS_LINE), contentAlignment = Alignment.Center) {
                Text(if (pin.isEmpty()) "–" else "●".repeat(pin.length), fontSize = 20.sp, modifier = Modifier.testTag("lab.${cell.id}.dots"))
            }
            Spacer(Modifier.height(32.dp))
            Column(
                Modifier.offset { IntOffset(offset.value.dp.roundToPx(), 0) },
                verticalArrangement = Arrangement.spacedBy(GAP),
            ) {
                for (row in 0 until 4) {
                    Row(horizontalArrangement = Arrangement.spacedBy(GAP)) {
                        for (col in 0 until 3) {
                            val slot = slotAt(row, col)
                            if (slot == null) {
                                Spacer(Modifier.size(KEY))
                            } else {
                                val digit = order[slot]
                                Box(
                                    Modifier.size(KEY)
                                        .onGloballyPositioned { slots[slot] = it }
                                        .clip(CircleShape)
                                        .background(KEY_COLOR)
                                        .testTag("lab.${cell.id}.$digit")
                                        .clickable { press(digit) },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(digit, fontSize = 28.sp)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    LaunchedEffect(Unit) {
        lab.field("pin", "", false, null)
        laidOut()
        reportFrames()
        lab.settled()
    }
}
