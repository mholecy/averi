package dev.averi.lab

// The views family (fixtures/apps/cells/views.json, backlog D77): classic Android Views, the native twin of the React
// Native app's rn-banner (lab note LR4) and a target drawn over a later-listed control (D75). AOSP sorts a classic
// ViewGroup's accessibility children by LOCATION (ViewGroup.ChildListForAccessibility's stripe comparator), so
// uiautomator lists each run below by where its children lie, never by the order they are drawn in: what averi's
// reading-order mark reads (src/adapters/android-accessibility-order.ts; docs/adr/0015-flat-list-reading-
// order-break.md, its amendment "Android Views list children by location").
//
// HOSTED BY THE ACTIVITY'S setContentView (MainActivity#host), NOT in Compose: an AndroidView sits under the node
// provider's host (AndroidComposeView, dumped as `android.view.View`), whose subtree the mark never reaches (ADR 0015's
// residual "Compose, and anything not location-sorted, stay on draw order") — hosted there, these cells would measure
// that residual instead of the mark (tests/ui-tree/draw-order-android-views-twin.test.ts, P2).
//
// Laid out in PIXELS from Base's slots (Base.kt: 300x64 dp, centred, the centre 142 + 180·slot dp down), each view at a
// fixed place in one full-screen FrameLayout; the predictions' geometry (1080x2220 at density 2.75) is in that test.
//
// Also the screen-change cells (backlog A136, `swapScreen`; a `SwapCell` each): a drag on a list that replaces the
// screen, the live golden's `changed:` cases (scripts/truth/live-changed.ts) — edge to edge, under the framework
// ActionBar, in a dialog; and (backlog A139) under AppCompat's chrome (ViewsAppCompat.kt) and inside an app's kept
// chrome (ViewsChromeSwap.kt); and (backlog A143) in a real AppCompatActivity under its own Toolbar, with and without an
// action mode (ViewsAppCompat.kt#AppCompatCellActivity). Beside them (backlog A141) two scroll cells inside that kept chrome whose drag replaces
// every row the list showed but not the screen (ViewsChromeSwap.kt#ChromeScrollCell): what a scoped screen-change rule
// must still read as a scroll. And (backlog A145) a pair edge to edge: one more such scroll cell, its header collapsing
// (views-edge-collapse), and its counter, views-list-swap, whose page two is another list.
// They are not laid out from the slots: a ScrollView of rows as wide as their window, predicted nothing (their cells list no target).
// Where their pages lie is each cell's SwapWindow: views-dialog-swap's are not hosted by the activity's setContentView
// either, but live in a framework Dialog's window (`dialogOver`), over a bare screen the activity hosts;
// views-appcompat-swap's are set through AppCompat's delegate (MainActivity#host); views-appcompat-toolbar's and
// views-appcompat-actionmode's are another activity's content (ViewsAppCompat.kt#AppCompatCellActivity).
//
// And views-autocomplete (backlog A83b): one classic text field, built in its own file (ViewsAutoComplete.kt); and
// views-password-reveal (backlog A163): password fields with a show-password toggle, a Material one and a Compose one
// (ViewsPassword.kt).

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.Window
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.compose.ui.unit.Dp
import kotlin.math.roundToInt

/**
 * dp to px at `activity`'s density, rounded as Kotlin's roundToInt (half up): `px(16)` for whole dp, `px(SLOT_WIDTH)`
 * for a Dp.
 */
internal class Px(activity: Activity) {
    val density = activity.resources.displayMetrics.density
    operator fun invoke(dp: Int): Int = (dp * density).roundToInt()
    operator fun invoke(dp: Dp): Int = (dp.value * density).roundToInt()
}

/** How far an edge-to-edge page's first view lies below the screen's top, in dp: clear of the status bar. */
internal const val STATUS_BAR_CLEARANCE = 40

/**
 * Marks `lab` ready once `screen` is laid out and drawn, as the Compose cells are (Presented.kt#PresentedLayer: 600 ms
 * for a cell of no layer); never for a screen another cell has replaced.
 */
internal fun settleWhenDrawn(screen: View, lab: Lab) {
    screen.postDelayed({ if (screen.isAttachedToWindow) lab.settled() }, 600)
}

/** The views family's layout, in dp, beside Base.kt's slot (SLOT_WIDTH, SLOT_HEIGHT, slotTop). */
private object ViewsLayout {
    /**
     * views-banner's cover: 340x52, its offset from its target's top-left corner — 20 dp LEFT (listed first), and
     * 10 dp above its top (T, U) or below it (C), as rn-banner's COVERS (fixtures/apps/rn/src/ReactNative.tsx).
     */
    const val COVER_WIDTH = 340
    const val COVER_HEIGHT = 52
    const val COVER_LEFT = -20
    val COVER_TOP = mapOf("T" to -10, "U" to -10, "C" to 10)
    const val COVER_COLOR = 0xFF263238

    /** views-drawn-over's B: 300x44, 20 dp right of A and 10 dp below its top — each holding the other's centre. */
    const val UNDER_RIGHT = 20
    const val UNDER_TOP = 10
    const val UNDER_HEIGHT = 44

    /** A2's translationZ over B2. */
    const val RAISE = 8
}

/**
 * The views family's screen for `cell`: its run of classic Views, each target's frame (and each cover's) reported. A
 * screen-change cell or its twin is `swapScreen`'s instead, laid out by its own rule; a scroll cell (kept-chrome or edge to edge) or its
 * twin ViewsChromeSwap.kt#chromeScrollScreen's; a field cell ViewsAutoComplete.kt#fieldScreen's; the password cells ViewsPassword.kt#passwordScreen's and
 * ViewsPassword.kt#secureScreen's; the nested-control cell ViewsNested.kt#nestedScreen's. A cell this file does not build, or one whose declared target it does not place (a renamed tag), is said on screen and
 * NEVER marked ready, as MainActivity's UnbuiltCell: a capture of it times out naming the cell.
 */
fun viewsScreen(activity: Activity, cell: Cell, lab: Lab): View {
    SwapCell.of(cell.id)?.let { return swapScreen(activity, cell, it, lab) }
    ChromeScrollCell.of(cell.id)?.let { return chromeScrollScreen(activity, cell, it, lab) }
    FieldCell.of(cell.id)?.let { return fieldScreen(activity, cell, it, lab) }
    if (cell.id == PASSWORD_CELL) return passwordScreen(activity, cell, lab)
    if (cell.id == SECURE_CELL) return secureScreen(activity, cell, lab)
    if (cell.id == NESTED_CELL) return nestedScreen(activity, cell, lab)
    val px = Px(activity)
    val density = px.density
    val screenWidth = activity.windowManager.maximumWindowMetrics.bounds.width()
    // Centred as Base.kt centres a slot — in dp, then rounded: 127 px on averi_lab (1080 px at density 2.75; in Float
    // 127.49998), where Base's targets lie (tests/fixtures/truth/android-averi_lab-api33/open.state.json); React
    // Native's rn-banner, rounding its own way, lies at 128.
    val left = ((screenWidth / density - SLOT_WIDTH.value) / 2 * density).roundToInt()
    val slotWidth = px(SLOT_WIDTH)
    val run = FrameLayout(activity).apply { setBackgroundColor(Color.WHITE) }
    identifiedAs(run, "lab.${cell.id}.run")
    val reported = linkedMapOf<String, View>()
    val place = { v: View, x: Int, y: Int, w: Int, h: Int ->
        run.addView(v, FrameLayout.LayoutParams(w, h).apply { gravity = Gravity.TOP or Gravity.START; leftMargin = x; topMargin = y })
    }
    val target = { t: Target ->
        FrameLayout(activity).apply {
            setBackgroundColor(t.color.toInt())
            setOnClickListener { lab.event("tap", t.tag) }
            identifiedAs(this, "lab.${cell.id}.${t.tag}")
            reported[t.tag] = this
        }
    }
    when (cell.id) {
        "views-banner" -> for (t in cell.targets) {
            // A tag with no cover offset is placed by no view: the cell is then unbuilt (the unplaced check below).
            val coverOffset = ViewsLayout.COVER_TOP[t.tag] ?: continue
            // The target, then its cover as the LATER child: drawn over it.
            val top = px(slotTop(t.slot))
            place(target(t), left, top, slotWidth, px(SLOT_HEIGHT))
            val cover = bannerCover(activity, cell, t, px)
            reported["${t.tag}.cover"] = cover
            // In px each side rounded half up, as Kotlin's roundToInt: -27.5 → -27 (276, 771 on averi_lab, where
            // rn-banner.xml has its covers), 27.5 → 28 (1321).
            val coverTop = top + px(coverOffset)
            place(cover, left + px(ViewsLayout.COVER_LEFT), coverTop, px(ViewsLayout.COVER_WIDTH), px(ViewsLayout.COVER_HEIGHT))
        }
        "views-drawn-over" -> {
            val byTag = cell.targets.associateBy { it.tag }
            for ((over, under, raised) in listOf(Triple("A", "B", false), Triple("A2", "B2", true))) {
                val a = byTag[over] ?: continue
                val b = byTag[under] ?: continue
                val top = px(slotTop(a.slot))
                val aView = target(a)
                val bView = target(b)
                val placeA = { place(aView, left, top, slotWidth, px(SLOT_HEIGHT)) }
                val placeB = { place(bView, left + px(ViewsLayout.UNDER_RIGHT), top + px(ViewsLayout.UNDER_TOP), slotWidth, px(ViewsLayout.UNDER_HEIGHT)) }
                if (raised) {
                    // A2 the EARLIER child, drawn (and touched) over B2 by its Z: ViewGroup orders drawing and touch
                    // dispatch by Z first. No outline, so no shadow pixels around it.
                    aView.translationZ = px(ViewsLayout.RAISE).toFloat()
                    aView.outlineProvider = null
                    placeA()
                    placeB()
                } else {
                    // A the LATER child: drawn over B by child order.
                    placeB()
                    placeA()
                }
            }
        }
        else -> return unbuilt(activity, cell)
    }
    val unplaced = cell.targets.map { it.tag }.filter { it !in reported }
    if (unplaced.isNotEmpty()) return unbuilt(activity, cell, "its ${unplaced.joinToString()} placed by no view")
    // Per view, not the window's ViewTreeObserver (which outlives this cell's views in the process).
    run.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> for ((tag, v) in reported) lab.frame(tag, onScreen(v)) }
    settleWhenDrawn(run, lab)
    return run
}

// --- the screen-change cells (backlog A136; ADR 0018 residual 22) ---

/**
 * The window a screen-change cell's pages lie in. MainActivity#onCreate sets the activity's theme by it (a bar's, or
 * edge to edge); swapScreen wraps the pages by it and pads them clear of the status bar where nothing else does.
 */
internal enum class SwapWindow {
    /** The activity's own window, edge to edge, no bar over it: the page itself clears the status bar. */
    EDGE_TO_EDGE,

    /** The activity's window under the framework ActionBar (Theme.Material.Light.DarkActionBar): `content` below it. */
    FRAMEWORK_BAR,

    /** The activity's window under AppCompat's ActionBar and sub-decor (ViewsAppCompat.kt#AppCompatWindow). */
    APP_COMPAT_BAR,

    /** A framework Dialog's window (`dialogOver`), over the activity's edge-to-edge window. */
    DIALOG,

    /** The activity's window, edge to edge, inside an app's kept chrome (ViewsChromeSwap.kt#keptChrome). */
    KEPT_CHROME,

    /**
     * Another activity's window: ViewsAppCompat.kt#AppCompatCellActivity, a real AppCompatActivity under AppCompat's
     * NoActionBar theme, not edge to edge, its own Toolbar the support ActionBar over the page (ViewsAppCompat.kt#toolbarOver).
     */
    APP_COMPAT_ACTIVITY,
}

/**
 * A cell whose first drag on its list replaces the screen (`swapScreen`), keyed by its cell `id`; each has a `-two`
 * twin, launched on page two. They differ by the `window` their pages lie in, by whether page two holds a
 * `listAfter` — another list under the drag's touch-down (backlog A145) — rather than the goal alone, and by whether
 * each page starts an `actionMode` (backlog A143; APP_COMPAT_ACTIVITY's alone). Another screen-change cell is another
 * entry.
 */
internal enum class SwapCell(val id: String, val window: SwapWindow, val listAfter: Boolean = false, val actionMode: Boolean = false) {
    EDGE_TO_EDGE("views-swap", SwapWindow.EDGE_TO_EDGE),
    ACTION_BAR("views-actionbar-swap", SwapWindow.FRAMEWORK_BAR),
    DIALOG("views-dialog-swap", SwapWindow.DIALOG),
    APP_COMPAT("views-appcompat-swap", SwapWindow.APP_COMPAT_BAR),
    KEPT_CHROME("views-chrome-swap", SwapWindow.KEPT_CHROME),
    LIST("views-list-swap", SwapWindow.EDGE_TO_EDGE, listAfter = true),
    APP_COMPAT_TOOLBAR("views-appcompat-toolbar", SwapWindow.APP_COMPAT_ACTIVITY),
    APP_COMPAT_ACTION_MODE("views-appcompat-actionmode", SwapWindow.APP_COMPAT_ACTIVITY, actionMode = true);

    init {
        require(!actionMode || window == SwapWindow.APP_COMPAT_ACTIVITY) {
            "$id: an actionMode needs APP_COMPAT_ACTIVITY's window, not $window"
        }
    }

    companion object {
        /** The screen-change cell `id` is, or is the twin of; null for any other cell, or for none. */
        fun of(id: String?): SwapCell? = id?.removeSuffix(TWIN)?.let { base -> entries.firstOrNull { it.id == base } }
    }
}

/** The suffix of a screen-change or scroll cell's twin's id: the cell launched in its after state. */
internal const val TWIN = "-two"

/** How many rows a screen-change or scroll cell's list holds. */
internal const val ROWS = 30

/** A `listAfter` page two's list's inset from each side of the screen, in dp. */
private const val LIST_AFTER_INSET = 24

/** The row of a `listAfter` page two's list that is the goal: whole under its title, the list unscrolled. */
private const val LIST_AFTER_GOAL = 3

/**
 * A screen-change cell (`swap` its entry, the twin's own cell's): page one — a title over a ScrollView of ROWS rows,
 * each identified — whose first drag that MOVES the list (its scrollY at the drag's ACTION_UP not where the drag began)
 * replaces it, once the up has been dispatched, with page two: a title over the goal, plainly visible, no scroll view,
 * no id or label of page one's. Where the entry has a `listAfter`, page two is instead a title `Page two` 120 dp tall
 * over another ScrollView, with no id, inset LIST_AFTER_INSET on both sides — so that its rect differs from page one's
 * list on the top and both sides — of ROWS rows `Item <N>` (lab.<cell>.item<N>), row LIST_AFTER_GOAL the goal, plainly
 * visible. The swap logs `screen` `two`. A `-two` twin starts on page two and logs nothing. Every
 * id is the swap cell's (`lab.views-swap.goal` on views-swap-two too), so a twin's dump is the read after the swap.
 * By the cell's SwapWindow: in a DIALOG the pages are a plain framework Dialog's content (320x560 dp, centred, not
 * cancelable) over a bare white screen, dismissed when that screen leaves the window; in KEPT_CHROME they lie inside
 * the kept chrome, the page's holder its container (ViewsChromeSwap.kt#keptChrome); in APP_COMPAT_ACTIVITY under the
 * activity's own Toolbar (ViewsAppCompat.kt#toolbarOver); in any other the holder is the activity's own content
 * (MainActivity#host). Where the entry has an `actionMode`, each page, once in the holder, starts an action mode
 * (ViewsAppCompat.kt#AppCompatCellActivity.select), page two's in place of page one's.
 */
@SuppressLint("ClickableViewAccessibility")
private fun swapScreen(activity: Activity, cell: Cell, swap: SwapCell, lab: Lab): View {
    val px = Px(activity)
    // What holds the page: its one child replaced by the swap.
    val holder = FrameLayout(activity).apply { setBackgroundColor(Color.WHITE) }
    fun text(label: String, tag: String, heightDp: Int, color: Int) = TextView(activity).apply {
        text = label
        textSize = 18f
        gravity = Gravity.CENTER_VERTICAL
        setPadding(px(16), 0, px(16), 0)
        setBackgroundColor(color)
        identifiedAs(this, "lab.${swap.id}.$tag")
        layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, px(heightDp))
    }
    fun page(vararg views: View) = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        // Clear of the status bar where the page itself meets it.
        val top = when (swap.window) {
            SwapWindow.EDGE_TO_EDGE -> px(STATUS_BAR_CLEARANCE)
            SwapWindow.FRAMEWORK_BAR, SwapWindow.APP_COMPAT_BAR, SwapWindow.DIALOG, SwapWindow.KEPT_CHROME, SwapWindow.APP_COMPAT_ACTIVITY -> 0
        }
        setPadding(0, top, 0, 0)
        views.forEach(::addView)
    }
    val pageTwo = {
        val goal = text("Goal", "goal", 64, 0xFF43A047.toInt()).apply {
            setTextColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(px(SLOT_WIDTH), px(64)).apply { gravity = Gravity.CENTER_HORIZONTAL; topMargin = px(120) }
        }
        page(text("Page two", "page2", 64, 0xFFFFF59D.toInt()), goal)
    }
    val pageTwoList = {
        val list = ScrollView(activity).apply {
            layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f).apply {
                leftMargin = px(LIST_AFTER_INSET)
                rightMargin = px(LIST_AFTER_INSET)
            }
        }
        list.addView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            for (n in 1..ROWS) {
                val row = if (n == LIST_AFTER_GOAL) text("Goal", "goal", 64, 0xFF43A047.toInt()).apply { setTextColor(Color.WHITE) }
                else text("Item $n", "item$n", 64, if (n % 2 == 0) 0xFFF3E5F5.toInt() else 0xFFE1BEE7.toInt())
                addView(row)
            }
        })
        page(text("Page two", "page2", 120, 0xFFFFF59D.toInt()), list)
    }
    val pageOne = {
        val list = object : ScrollView(activity) {
            private var downAt = 0
            private var swapped = false
            override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
                if (ev.actionMasked == MotionEvent.ACTION_DOWN) downAt = scrollY
                val handled = super.dispatchTouchEvent(ev)
                if (ev.actionMasked == MotionEvent.ACTION_UP && scrollY != downAt && !swapped) {
                    swapped = true
                    holder.post {
                        holder.removeAllViews()
                        holder.addView(if (swap.listAfter) pageTwoList() else pageTwo())
                        selectOn(activity, swap, holder)
                        lab.event("screen", "two")
                    }
                }
                return handled
            }
        }
        identifiedAs(list, "lab.${swap.id}.list")
        list.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
        list.addView(LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            for (n in 1..ROWS) addView(text("Row $n", "row$n", 64, if (n % 2 == 0) 0xFFE3F2FD.toInt() else 0xFFBBDEFB.toInt()))
        })
        page(text("Page one", "page1", 64, 0xFFFFCC80.toInt()), list)
    }
    holder.addView(if (!cell.id.endsWith(TWIN)) pageOne() else if (swap.listAfter) pageTwoList() else pageTwo())
    selectOn(activity, swap, holder)
    val screen: View = when (swap.window) {
        SwapWindow.DIALOG -> dialogOver(activity, holder, lab, px)
        SwapWindow.KEPT_CHROME -> keptChrome(activity, holder, px)
        SwapWindow.APP_COMPAT_ACTIVITY -> toolbarOver(activity, holder, px)
        SwapWindow.EDGE_TO_EDGE, SwapWindow.FRAMEWORK_BAR, SwapWindow.APP_COMPAT_BAR -> holder
    }
    settleWhenDrawn(screen, lab)
    return screen
}

/**
 * A DIALOG swap cell's window (views-dialog-swap's): a plain framework Dialog holding `content`, over the bare white
 * screen this returns — dismissed when that screen leaves the window (another cell shown). Its touches logged as the
 * presented cells' are (Presented.kt#recordTouches): a dialog is a window of its own, which the activity's
 * dispatchTouchEvent never sees.
 */
private fun dialogOver(activity: Activity, content: View, lab: Lab, px: Px): View {
    val screen = FrameLayout(activity).apply { setBackgroundColor(Color.WHITE) }
    val dialog = Dialog(activity).apply {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        setCancelable(false)
        setContentView(content)
    }
    screen.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
        override fun onViewAttachedToWindow(v: View) {
            val restore = dialog.window?.let { recordTouches(it, lab) }
            dialog.show()
            dialog.window?.apply {
                setBackgroundDrawable(ColorDrawable(Color.WHITE))
                setLayout(px(320), px(560))
            }
            dialog.setOnDismissListener { restore?.invoke() }
        }

        override fun onViewDetachedFromWindow(v: View) = dialog.dismiss()
    })
    return screen
}

/** A views cell this file cannot build, said on screen and never ready (MainActivity's UnbuiltCell). */
private fun unbuilt(activity: Activity, cell: Cell, why: String = "no view of family ${cell.family} builds it yet"): View =
    TextView(activity).apply {
        text = "Cell ${cell.id}: $why"
        setBackgroundColor(Color.WHITE)
        setPadding(48, 160, 48, 0)
    }

/**
 * views-banner's cover of `t`: opaque, no clickable node, swallowing every touch (a touch on it reaches no target, as
 * rn-banner's cover reaches no Pressable). T's a TextView `Saved` (a toast), the others a bare FrameLayout with an
 * identifier only.
 */
@SuppressLint("ClickableViewAccessibility")
private fun bannerCover(activity: Activity, cell: Cell, t: Target, px: Px): View {
    val cover = if (t.tag == "T") {
        TextView(activity).apply {
            text = "Saved"
            setTextColor(Color.WHITE)
            textSize = 15f
            gravity = Gravity.CENTER_VERTICAL
            setPadding(px(16), 0, 0, 0)
        }
    } else {
        FrameLayout(activity)
    }
    cover.setBackgroundColor(ViewsLayout.COVER_COLOR.toInt())
    cover.setOnTouchListener { _, _ -> true }
    identifiedAs(cover, "lab.${cell.id}.${t.tag}.cover")
    return cover
}
