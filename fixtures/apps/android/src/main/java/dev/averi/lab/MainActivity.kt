@file:OptIn(ExperimentalMaterial3Api::class, ExperimentalComposeUiApi::class)

package dev.averi.lab

import android.content.Intent
import android.os.Bundle
import android.view.MotionEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

// The Android lab app (docs/plans/2026-10-15-ground-truth-lab-app.md): the iOS app's cells (fixtures/apps/ios/AveriLab)
// in Compose. One cell per launch — the intent extra `cell` or averilab://cell/<id>; with neither, the catalog as a
// list, for a person poking at the app. One file per cell family (fixtures/apps/cells/<family>.json): Base.kt,
// Presented.kt, Forms.kt, Edges.kt, Bars.kt, FalseCovers.kt, Text.kt, Held.kt, Keypad.kt; CellRouter below sends a cell
// to its family's screen — but the views family (Views.kt, its field cell ViewsAutoComplete.kt, its swap cells'
// windows ViewsAppCompat.kt and ViewsChromeSwap.kt), whose classic Views the activity hosts itself (`host`), outside
// Compose; and a views cell whose window is another activity's (SwapWindow.APP_COMPAT_ACTIVITY), which `show` starts.

class MainActivity : ComponentActivity() {
    private lateinit var lab: Lab
    private lateinit var catalog: List<Cell>
    private var cell by mutableStateOf<Cell?>(null)
    /** Bumped per `show`: the same cell asked again (a deep link) is built afresh, its layer raised again. */
    private var generation by mutableIntStateOf(0)
    /** Whether the content view is the Compose root (`compose`), not a views cell's run (Views.kt). */
    private var composing = false
    /**
     * The bar this activity was created under (`barOf`): FRAMEWORK_BAR for views-actionbar-swap, APP_COMPAT_BAR for
     * views-appcompat-swap, and their twins; null, edge to edge, for every other cell. A window's theme is set once,
     * before its decor exists, so `show` creates the activity again for a cell that wants another.
     */
    private var bar: SwapWindow? = null
    /**
     * AppCompat's decor (ViewsAppCompat.kt), made when `bar` is APP_COMPAT_BAR and read only then: a views cell's run
     * is set through it.
     */
    private lateinit var appCompat: AppCompatWindow

    override fun onCreate(savedInstanceState: Bundle?) {
        bar = barOf(cellOf(intent))
        when (bar) {
            // An ActionBar over the content, not edge to edge: the decor's `content` lies below the bar.
            SwapWindow.FRAMEWORK_BAR -> setTheme(android.R.style.Theme_Material_Light_DarkActionBar)
            SwapWindow.APP_COMPAT_BAR -> {
                setTheme(androidx.appcompat.R.style.Theme_AppCompat_Light_DarkActionBar)
                appCompat = AppCompatWindow(this, savedInstanceState)
            }
            // Edge to edge: the activity's window is the whole screen, so the cell lays its slots out from the
            // screen's top as the iOS app does (`ignoresSafeArea`).
            else -> enableEdgeToEdge()
        }
        super.onCreate(savedInstanceState)
        catalog = Catalog.load(this)
        lab = Lab(this, windowManager.maximumWindowMetrics.bounds)
        if (!open(intent)) {
            lab.none()
            compose()
        }
    }

    /** The Compose root: the catalog, an unsupported cell, or a cell's screen by its family (CellRouter). */
    private fun compose() {
        composing = true
        setContent {
            MaterialTheme(colorScheme = lightColorScheme()) {
                val c = cell
                when {
                    // Shown after Compose's click dispatch returns: a views cell replaces the content view (`host`).
                    c == null -> CellList(catalog) { id -> window.decorView.post { show(id) } }
                    !c.supported -> Unsupported(c)
                    else -> key(c.id, generation) { CellRouter(c, lab) }
                }
            }
        }
    }

    /** Every touch the activity's window receives, before anything handles it (the probe's positive control). */
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) lab.touched(ev.rawX, ev.rawY)
        return super.dispatchTouchEvent(ev)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        open(intent)
    }

    private fun open(intent: Intent?): Boolean {
        val id = cellOf(intent) ?: return false
        show(id)
        return true
    }

    /** The cell an intent asks for: its extra `cell`, else averilab://cell/<id>; null for neither. */
    private fun cellOf(intent: Intent?): String? =
        intent?.getStringExtra("cell")
            ?: intent?.data?.takeIf { it.scheme == "averilab" && it.host == "cell" }?.pathSegments?.firstOrNull()

    /** The bar cell `id`'s activity is created under: its SwapWindow if that is a bar's, null for any other cell. */
    private fun barOf(id: String?): SwapWindow? = when (val window = SwapCell.of(id)?.window) {
        SwapWindow.FRAMEWORK_BAR, SwapWindow.APP_COMPAT_BAR -> window
        SwapWindow.EDGE_TO_EDGE, SwapWindow.DIALOG, SwapWindow.KEPT_CHROME, SwapWindow.APP_COMPAT_ACTIVITY, null -> null
    }

    private fun show(id: String) {
        if (SwapCell.of(id)?.window == SwapWindow.APP_COMPAT_ACTIVITY) {
            // Another activity's cell (ViewsAppCompat.kt#AppCompatCellActivity): started, its Lab the state file's
            // writer. Launched for it (nothing of this activity's shown yet), this one finishes, so that the cell's
            // activity is the task's one, as an AppCompat app's own is.
            startActivity(Intent(this, AppCompatCellActivity::class.java).putExtra("cell", id))
            if (cell == null && !composing) finish()
            return
        }
        if (barOf(id) != bar) {
            // The other theme: the activity created again for `id` (onCreate reads it from the intent, the extra first).
            setIntent(Intent(intent).putExtra("cell", id))
            recreate()
            return
        }
        val found = catalog.firstOrNull { it.id == id }
        lab.show(id, found)
        cell = found ?: Cell(id, "unknown", emptyList())
        generation++
        host()
    }

    /**
     * A views cell's run as the content view itself (setContentView), every other cell in the Compose root. NOT in a
     * Compose AndroidView: interop Views sit under the node provider's host (`android.view.View`), whose subtree
     * averi's reading-order mark never reaches (docs/adr/0015-flat-list-reading-order-break.md, the D75 residual
     * "Compose, and anything not location-sorted, stay on draw order") — the views cells measure the mark on classic
     * Views (backlog D77), so their run hangs from the decor's content view as a plain Views app's does.
     */
    private fun host() {
        val c = cell
        if (c != null && c.supported && c.family == "views") {
            composing = false
            val run = viewsScreen(this, c, lab)
            if (bar == SwapWindow.APP_COMPAT_BAR) appCompat.setContentView(run) else setContentView(run)
        } else if (!composing) {
            compose()
        }
    }
}

@Composable
private fun CellList(catalog: List<Cell>, show: (String) -> Unit) {
    Column(Modifier.fillMaxSize().background(Color.White).safeDrawingPadding().padding(16.dp)) {
        Text("AveriLab", style = MaterialTheme.typography.headlineMedium)
        for (c in catalog) {
            TextButton({ show(c.id) }) { Text(if (c.supported) c.id else "${c.id} (unsupported: ${c.layer})") }
        }
    }
}

/**
 * A cell this app cannot build (a layer only the iOS app has yet, or an id not in the catalog): said, never crashed on.
 */
@Composable
private fun Unsupported(cell: Cell) {
    Box(Modifier.fillMaxSize().background(Color.White).safeDrawingPadding().padding(16.dp)) {
        Text("Unsupported cell ${cell.id} (layer ${cell.layer})")
    }
}

/**
 * A cell's screen, by its family (the catalog stamps each cell with it, scripts/truth/catalog.ts). A family adds its
 * cells in its own file; this `when` names every family of scripts/truth/schema.ts#FAMILIES the native apps build (all
 * but react-native) once, so a new cell never edits it. A family it does not name (or none) shows an UnbuiltCell, never
 * ready: a capture of it times out naming the cell.
 */
@Composable
private fun CellRouter(cell: Cell, lab: Lab) {
    when (cell.family) {
        "forms" -> FormsScreen(cell, lab)
        "edges" -> EdgesScreen(cell, lab)
        "bars" -> BarsScreen(cell, lab)
        "false-covers" -> FalseCoversScreen(cell, lab)
        "text" -> TextScreen(cell, lab)
        "held" -> HeldScreen(cell, lab)
        "keypad" -> KeypadScreen(cell, lab)
        // Never routed here: MainActivity#host lays a views cell out as the content view, outside Compose (Views.kt).
        "views" -> UnbuiltCell(cell)
        // The coloured-target host with the cell's layer (Base.kt, Presented.kt), or open-disabled's buttons (Base.kt).
        "base" -> BaseScreen(cell, lab)
        "presented" -> CellScreen(cell, lab)
        else -> UnbuiltCell(cell)
    }
}

/** A cell of a family whose screen does not build it yet: said on screen, never `ready`. */
@Composable
internal fun UnbuiltCell(cell: Cell) {
    Box(Modifier.fillMaxSize().background(Color.White).safeDrawingPadding().padding(16.dp)) {
        Text("Cell ${cell.id}: no view of family ${cell.family} builds it yet")
    }
}
