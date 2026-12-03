package dev.averi.lab

// The views family's kept-chrome swap cell (fixtures/apps/cells/views.json, backlog A139; ADR 0018 residual 22):
// views-chrome-swap's pages (Views.kt#swapScreen, a `SwapCell` whose window is KEPT_CHROME) inside the chrome an app keeps across a
// fragment swap — a Material Toolbar over the container whose one child the swap replaces, over a Material
// BottomNavigationView — each with an id of the app's own package (res/values/ids.xml: dev.averi.lab:id/toolbar,
// fragment_container, bottom_navigation). A fragment swap without Fragments: the container keeps its id and its place,
// only its child is another. The activity's window stays edge to edge, as every other views cell's.
//
// And the same chrome's counter-cells (backlog A141, `ChromeScrollCell`): a list inside the container whose first drag
// carries every row it showed out of the tree, the screen not replaced — what a screen-change rule scoped to the
// container must still read as a scroll. One more such list lies in no chrome at all (backlog A145): edge to edge, its
// header collapsing, so neither a kept container nor the whole screen's ids keep its two reads one.

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.Menu
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.bottomnavigation.BottomNavigationView

/**
 * `container`, the page's holder, inside the kept chrome: identified dev.averi.lab:id/fragment_container, between the
 * toolbar (56 dp, its title `Chrome`, clear of the status bar) and the bottom navigation (three items: Home, Search,
 * Profile, each identified by its menu id). The chrome's views are Material's, so they are built under a Material 3
 * theme, as Edges.kt's collapsing list is; the window's theme is left as it is.
 */
internal fun keptChrome(activity: Activity, container: FrameLayout, px: Px): View {
    val material = ContextThemeWrapper(activity, com.google.android.material.R.style.Theme_Material3_Light_NoActionBar)
    container.id = R.id.fragment_container
    val toolbar = MaterialToolbar(material).apply {
        id = R.id.toolbar
        title = "Chrome"
        setBackgroundColor(0xFFCE93D8.toInt())
    }
    val navigation = BottomNavigationView(material).apply {
        id = R.id.bottom_navigation
        for ((order, item) in listOf(
            Triple(R.id.nav_home, "Home", android.R.drawable.ic_menu_view),
            Triple(R.id.nav_search, "Search", android.R.drawable.ic_menu_search),
            Triple(R.id.nav_profile, "Profile", android.R.drawable.ic_menu_myplaces),
        ).withIndex()) {
            menu.add(Menu.NONE, item.first, order, item.second).setIcon(item.third)
        }
    }
    return LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        setBackgroundColor(Color.WHITE)
        // Edge to edge: the toolbar clear of the status bar, as swapScreen's edge-to-edge title is.
        setPadding(0, px(STATUS_BAR_CLEARANCE), 0, 0)
        addView(toolbar, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, px(56)))
        addView(container, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        addView(navigation, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    }
}

/**
 * A scroll that carries every row its list showed out of the tree and does not replace the screen (backlog A141, A145;
 * ADR 0018 residual 22), keyed by its cell `id`; each has a `-two` twin, launched in the after state. They differ by
 * whether a header above the list `collapses` on the jump, so that the list's rect changes with it, and by the `window`
 * the page lies in: KEPT_CHROME inside the kept chrome (`keptChrome`), EDGE_TO_EDGE the activity's own content, clear of
 * the status bar, with no identified container around the list — no other window builds one. The name is the kept
 * chrome's, whose counters these scrolls are: EDGE_COLLAPSE is COLLAPSE's scroll with that chrome taken away.
 */
internal enum class ChromeScrollCell(val id: String, val collapses: Boolean, val window: SwapWindow) {
    FLING("views-chrome-fling", false, SwapWindow.KEPT_CHROME),
    COLLAPSE("views-chrome-collapse", true, SwapWindow.KEPT_CHROME),
    EDGE_COLLAPSE("views-edge-collapse", true, SwapWindow.EDGE_TO_EDGE);

    init {
        require(window == SwapWindow.KEPT_CHROME || window == SwapWindow.EDGE_TO_EDGE) {
            "$id: a scroll cell lies in KEPT_CHROME or EDGE_TO_EDGE, not $window"
        }
    }

    companion object {
        /** The scroll cell `id` is, or is the twin of; null for any other cell, or for none. */
        fun of(id: String?): ChromeScrollCell? = id?.removeSuffix(TWIN)?.let { base -> entries.firstOrNull { it.id == base } }
    }
}

/** How many rows the jump carries the list down: the first row listed after it is the next one. */
private const val JUMP_ROWS = 13

/** The row that carries the goal's id: below every row listed before the jump, whole after it. */
private const val GOAL_ROW = 20

/**
 * A scroll cell's screen (`scroll` its entry, the twin's own cell's), inside `keptChrome`'s container where the entry's
 * window is KEPT_CHROME, else the activity's own content padded STATUS_BAR_CLEARANCE clear of the status bar: a
 * title `List` with no id; where it `collapses` a header `Summary` (120 dp) with no id; and a ScrollView with no id of ROWS rows
 * of 64 dp, each identified `lab.<cell>.row<N>` but row GOAL_ROW, a `Goal` identified `lab.<cell>.goal`. The first drag
 * that MOVES the list (its scrollY at the ACTION_UP not where the drag began) starts no fling: once that up has been
 * dispatched, the header (if any) collapses, the list jumps JUMP_ROWS rows down — where no row listed before the drag
 * is listed and the goal lies whole — and the cell logs `jump` `list`. Without the header the list keeps its rect; with
 * it the list grows up into the header's place. A `-two` twin starts there, its header gone, and logs nothing; every
 * id is its cell's (`lab.views-chrome-fling.goal` on views-chrome-fling-two too).
 */
@SuppressLint("ClickableViewAccessibility")
internal fun chromeScrollScreen(activity: Activity, cell: Cell, scroll: ChromeScrollCell, lab: Lab): View {
    val px = Px(activity)
    val twin = cell.id.endsWith(TWIN)
    fun text(label: String, heightDp: Int, color: Int) = TextView(activity).apply {
        text = label
        textSize = 18f
        gravity = Gravity.CENTER_VERTICAL
        setPadding(px(16), 0, px(16), 0)
        setBackgroundColor(color)
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, px(heightDp))
    }
    val header = if (scroll.collapses) text("Summary", 120, 0xFFC5E1A5.toInt()).apply { if (twin) visibility = View.GONE } else null
    val jumpTo = JUMP_ROWS * px(64)
    val list = object : ScrollView(activity) {
        private var downAt = 0
        private var jumped = twin
        /** True while the jump's ACTION_UP is dispatched: the fling ScrollView would start on it is not started. */
        private var holdFling = false

        override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
            if (ev.actionMasked == MotionEvent.ACTION_DOWN) downAt = scrollY
            val jump = ev.actionMasked == MotionEvent.ACTION_UP && !jumped && scrollY != downAt
            if (jump) {
                jumped = true
                holdFling = true
            }
            val handled = super.dispatchTouchEvent(ev)
            holdFling = false
            if (jump) post {
                header?.visibility = View.GONE
                scrollTo(0, jumpTo)
                lab.event("jump", "list")
            }
            return handled
        }

        override fun fling(velocityY: Int) {
            if (!holdFling) super.fling(velocityY)
        }
    }
    list.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
    list.addView(LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        for (n in 1..ROWS) {
            val goal = n == GOAL_ROW
            val row = if (goal) text("Goal", 64, 0xFF43A047.toInt()).apply { setTextColor(Color.WHITE) } else text("Row $n", 64, if (n % 2 == 0) 0xFFE3F2FD.toInt() else 0xFFBBDEFB.toInt())
            identifiedAs(row, "lab.${scroll.id}.${if (goal) "goal" else "row$n"}")
            addView(row)
        }
    })
    // The twin's list at the jump's offset once laid out: a ScrollView clamps a scroll asked before it has a height to 0.
    if (twin) list.post { list.scrollTo(0, jumpTo) }
    val page = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        if (scroll.window == SwapWindow.EDGE_TO_EDGE) setPadding(0, px(STATUS_BAR_CLEARANCE), 0, 0)
        addView(text("List", 64, 0xFFFFCC80.toInt()))
        header?.let(::addView)
        addView(list)
    }
    val holder = FrameLayout(activity).apply {
        setBackgroundColor(Color.WHITE)
        addView(page)
    }
    val screen = if (scroll.window == SwapWindow.KEPT_CHROME) keptChrome(activity, holder, px) else holder
    settleWhenDrawn(screen, lab)
    return screen
}
