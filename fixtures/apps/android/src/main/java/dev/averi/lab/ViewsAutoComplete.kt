package dev.averi.lab

// The views family's field cell (fixtures/apps/cells/views.json, backlog A83b): one classic
// android.widget.AutoCompleteTextView, the device's proof that averi reads it as a text input
// (src/adapters/android-tree-dialect.ts#normalizeNode, A83a) — the live golden's forms case ac1
// (scripts/truth/live-cases.ts) fills it and holds the app's model to the value. Hosted as every views cell is, by the
// activity's setContentView (MainActivity#host); Views.kt#viewsScreen sends the cell here.
//
// NO ADAPTER: an AutoCompleteTextView filters, and opens its suggestion popup, only through its adapter's filter, so
// with none the popup never opens — a window over the field that would take the read is no part of this cell.

import android.app.Activity
import android.graphics.Color
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.widget.AutoCompleteTextView
import android.widget.FrameLayout

/** A views cell of one classic text field, keyed by its cell `id`: which class the field is. Another is another entry. */
internal enum class FieldCell(val id: String) {
    AUTO_COMPLETE("views-autocomplete");

    companion object {
        /** The field cell `id` is; null for any other cell. */
        fun of(id: String): FieldCell? = entries.firstOrNull { it.id == id }
    }
}

/** The field's tag (lab.<cell>.name, the state's `fields.name`) and the hint it shows while empty. */
private const val FIELD = "name"
private const val HINT = "Name"

/**
 * A field cell's screen: its field at Base's slot 0 (Base.kt: 300x64 dp, centred, the centre 142 dp down), empty,
 * showing its hint, identified lab.<cell>.name, on a white screen. No suggestions or capitals from the IME, as
 * Forms.kt's fields (no autocorrect, no capitalization): the model holds what was typed. Every change of its text or
 * focus is reported to the state's `fields.name` (Lab.kt#field) and the focus as a form's (Lab.kt#focused) — what the
 * MODEL holds, never what a tree reports.
 */
internal fun fieldScreen(activity: Activity, cell: Cell, field: FieldCell, lab: Lab): View {
    val px = Px(activity)
    val input = when (field) {
        FieldCell.AUTO_COMPLETE -> AutoCompleteTextView(activity)
    }
    input.apply {
        hint = HINT
        textSize = 18f
        // A class-text input with no multi-line flag is one line.
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        identifiedAs(this, "lab.${cell.id}.$FIELD")
    }
    val report = { lab.field(FIELD, input.text.toString(), input.hasFocus(), null) }
    input.addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
        override fun afterTextChanged(s: Editable?) = report()
    })
    input.setOnFocusChangeListener { _, focused ->
        report()
        lab.focused(if (focused) FIELD else null)
    }
    val screen = FrameLayout(activity).apply { setBackgroundColor(Color.WHITE) }
    screen.addView(input, FrameLayout.LayoutParams(px(SLOT_WIDTH), px(SLOT_HEIGHT)).apply {
        gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
        topMargin = px(slotTop(0))
    })
    report()
    // Ready once laid out and drawn, as Views.kt#viewsScreen's run; never for a screen another cell has replaced.
    screen.postDelayed({ if (screen.isAttachedToWindow) lab.settled() }, 600)
    return screen
}
