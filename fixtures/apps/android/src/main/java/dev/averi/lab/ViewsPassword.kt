package dev.averi.lab

// The views family's password cell (fixtures/apps/cells/views.json, backlog A163): a password field with a
// show-password toggle in each of three states at once, in each of Android's two widget kinds — a Material
// TextInputLayout (endIconMode password_toggle over a TextInputEditText, classic Views) and a Compose TextField
// whose trailing button swaps PasswordVisualTransformation for none. Rows, top to bottom: the View field empty,
// holding SECRET masked, holding SECRET shown (its end icon clicked, the toggle's own path); then the same three of
// the Compose field. What it answers: whether a revealed password's node keeps `password="true"` over its plain text
// — neither kind's does, and Material's hidden one is dumped `password="true"` over its plain text (ADR 0043's A163
// amendment), which averi prints as bullets (ADR 0043's A189 amendment). All three states are built, none typed: for these two kinds a node's password mark and text are the widget's state, not how the text
// came (INFERRED from their sources: Material's delegate reads the text raw, Compose's PasswordVisualTransformation
// echoes no last character) — so one launch and one dump read them all, as the capture
// (scripts/truth/capture-android.ts) does.
//
// Hosted as every views cell is (MainActivity#host); the Compose rows in a ComposeView inside that run. Each field
// reports its text to the state's `fields.<tag>` (Lab.kt#field): a View row once, at build; a Compose row on each
// composition and each edit. The View field's node is TextInputLayout's to describe (its own accessibility delegate
// on the edit text): `identifiedOver` adds the identifier and keeps that delegate.

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import android.widget.EditText
import android.widget.FrameLayout
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.google.android.material.textfield.TextInputEditText
import com.google.android.material.textfield.TextInputLayout

/** The password cell's id. */
internal const val PASSWORD_CELL = "views-password-reveal"

/** The secure-hints cell's id (backlog A192): the Android twin of iOS's secure-fields. */
internal const val SECURE_CELL = "views-secure"

/** The secure-hints cell's rows: a plain EditText of the framework's, by the hint it names — a word, four bullets, none. */
private val SECURE_HINTS = listOf("word" to "Password", "dots" to "\u2022\u2022\u2022\u2022", "none" to null)

/** What the filled rows hold, and the label every field shows. */
private const val SECRET = "Secret42"
private const val HINT = "Password"

/** A row: its tag (lab.<cell>.<tag>), what it holds, and whether its toggle has shown it. */
private data class PasswordRow(val tag: String, val text: String, val shown: Boolean)

private val PASSWORD_ROWS = listOf(PasswordRow("empty", "", false), PasswordRow("hidden", SECRET, false), PasswordRow("shown", SECRET, true))

/** Each row's height and the first row's top, in dp; the View rows first, the Compose rows below them. */
private const val ROW_HEIGHT = 80
private const val FIRST_TOP = 60

/** The password cell's screen (see the file's head). */
@OptIn(ExperimentalComposeUiApi::class)
internal fun passwordScreen(activity: Activity, cell: Cell, lab: Lab): View {
    val px = Px(activity)
    val screen = FrameLayout(activity).apply { setBackgroundColor(Color.WHITE) }
    // TextInputLayout refuses a theme that is not a MaterialComponents one; the app's is the framework's Material.
    val material = ContextThemeWrapper(activity, com.google.android.material.R.style.Theme_MaterialComponents_Light_NoActionBar)
    PASSWORD_ROWS.forEachIndexed { i, row ->
        val tag = "view.${row.tag}"
        val layout = TextInputLayout(material).apply {
            hint = HINT
            endIconMode = TextInputLayout.END_ICON_PASSWORD_TOGGLE
        }
        val edit = TextInputEditText(layout.context).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setText(row.text)
        }
        layout.addView(edit)
        // The toggle's own click: the end icon TextInputLayout made (its id is Material's), as a user's tap runs it.
        if (row.shown) layout.findViewById<View>(com.google.android.material.R.id.text_input_end_icon).performClick()
        identifiedOver(edit, "lab.${cell.id}.$tag")
        lab.field(tag, edit.text.toString(), false, null)
        screen.addView(layout, FrameLayout.LayoutParams(px(SLOT_WIDTH), FrameLayout.LayoutParams.WRAP_CONTENT).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            topMargin = px(FIRST_TOP + ROW_HEIGHT * i)
        })
    }
    val compose = ComposeView(activity).apply {
        setContent {
            Column(Modifier.background(androidx.compose.ui.graphics.Color.White).semantics { testTagsAsResourceId = true }) {
                for (row in PASSWORD_ROWS) {
                    val tag = "compose.${row.tag}"
                    var text by remember { mutableStateOf(row.text) }
                    var shown by remember { mutableStateOf(row.shown) }
                    TextField(
                        value = text,
                        onValueChange = { text = it; lab.field(tag, it, false, null) },
                        label = { Text(HINT) },
                        singleLine = true,
                        visualTransformation = if (shown) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                        trailingIcon = { TextButton(onClick = { shown = !shown }) { Text(if (shown) "Hide" else "Show") } },
                        modifier = Modifier.fillMaxWidth().height(ROW_HEIGHT.dp - 8.dp).testTag("lab.${cell.id}.$tag"),
                    )
                    lab.field(tag, text, false, null)
                }
            }
        }
    }
    screen.addView(compose, FrameLayout.LayoutParams(px(SLOT_WIDTH), FrameLayout.LayoutParams.WRAP_CONTENT).apply {
        gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
        topMargin = px(FIRST_TOP + ROW_HEIGHT * PASSWORD_ROWS.size + 20)
    })
    settleWhenDrawn(screen, lab)
    return screen
}

/**
 * The secure-hints cell's screen: a classic EditText for a password per hint (lab.<cell>.<tag>), each empty at first and
 * its text and focus reported to the state's `fields.<tag>`. The measurement types into it; it answers how a
 * dump tells an empty secure field from a typed one.
 */
internal fun secureScreen(activity: Activity, cell: Cell, lab: Lab): View {
    val px = Px(activity)
    val screen = FrameLayout(activity).apply { setBackgroundColor(Color.WHITE) }
    SECURE_HINTS.forEachIndexed { i, (tag, hinted) ->
        val field = EditText(activity).apply {
            hint = hinted
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        val report = { lab.field(tag, field.text.toString(), field.hasFocus(), null) }
        field.setOnFocusChangeListener { _, _ -> report() }
        field.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) = report()
        })
        identifiedOver(field, "lab.${cell.id}.$tag")
        report()
        screen.addView(field, FrameLayout.LayoutParams(px(SLOT_WIDTH), px(SLOT_HEIGHT)).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            topMargin = px(FIRST_TOP + ROW_HEIGHT * i)
        })
    }
    settleWhenDrawn(screen, lab)
    return screen
}

/**
 * Gives `v`'s node the identifier `id` over the accessibility delegate it already has (TextInputLayout's, which
 * writes the edit text's node: its text, hint and password mark), the node calls passed on to that one —
 * Lab.kt#identifiedAs would replace it, and the node read would be the bare EditText's, not the Material field's.
 */
private fun identifiedOver(v: View, id: String) {
    val inner = v.accessibilityDelegate ?: View.AccessibilityDelegate()
    v.accessibilityDelegate = object : View.AccessibilityDelegate() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
            inner.onInitializeAccessibilityNodeInfo(host, info)
            info.viewIdResourceName = id
        }
        override fun performAccessibilityAction(host: View, action: Int, args: Bundle?): Boolean = inner.performAccessibilityAction(host, action, args)
        override fun getAccessibilityNodeProvider(host: View): AccessibilityNodeProvider? = inner.getAccessibilityNodeProvider(host)
    }
}
