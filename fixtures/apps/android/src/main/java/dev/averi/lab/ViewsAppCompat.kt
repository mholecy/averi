package dev.averi.lab

// The views family's AppCompat windows (fixtures/apps/cells/views.json; ADR 0018 residual 22).
//
// views-appcompat-swap (backlog A139): its pages (Views.kt#swapScreen, a `SwapCell` whose window is APP_COMPAT_BAR) laid
// out under AppCompat's chrome — its sub-decor, whose ids are the app's own package's, not the platform's: under this
// DarkActionBar theme the dumps hold dev.averi.lab:id/decor_content_parent, action_bar_container and action_bar
// (tests/fixtures/truth/android-averi_lab-api33/views-appcompat-swap.xml). MainActivity stays a ComponentActivity: made
// an AppCompatActivity, every cell's decor would be AppCompat's. An AppCompatDelegate gives this one cell's activity the
// decor an AppCompatActivity has (`AppCompatWindow`), on the path that already creates the activity again for another
// theme (MainActivity#show).
//
// views-appcompat-toolbar and views-appcompat-actionmode (backlog A143; their window APP_COMPAT_ACTIVITY): the same
// pages in a real AppCompatActivity, `AppCompatCellActivity`, as an app built on AppCompat is — the manifest's
// Theme.AppCompat.Light.NoActionBar, its own Toolbar (dev.averi.lab:id/toolbar) made the support ActionBar
// (`toolbarOver`); views-appcompat-actionmode's pages each start an action mode (startSupportActionMode, `select`).
// A second activity, started by MainActivity#show, which carries the lab's plumbing itself (Lab.kt: the catalog, the
// state file, every touch).

import android.app.Activity
import android.os.Bundle
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.activity.ComponentActivity
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.app.AppCompatDelegate
import androidx.appcompat.view.ActionMode
import androidx.appcompat.widget.Toolbar
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner

/**
 * AppCompat's decor for `activity` (Views.kt#SwapWindow.APP_COMPAT_BAR), created under an AppCompat theme, which
 * AppCompat's sub-decor requires (MainActivity#onCreate), before its super.onCreate (as AppCompatActivity creates its
 * delegate): the delegate told of the activity's start, stop and destruction through its lifecycle, and the content
 * view set through it (`setContentView`), which lays AppCompat's sub-decor into the window and the view into the
 * sub-decor's content.
 */
internal class AppCompatWindow(activity: ComponentActivity, savedInstanceState: Bundle?) {
    private val delegate = AppCompatDelegate.create(activity, null)

    init {
        delegate.onCreate(savedInstanceState)
        activity.lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) = delegate.onStart()
            override fun onStop(owner: LifecycleOwner) = delegate.onStop()
            override fun onDestroy(owner: LifecycleOwner) = delegate.onDestroy()
        })
    }

    fun setContentView(view: View) = delegate.setContentView(view)
}

/**
 * The activity of a views cell whose window is APP_COMPAT_ACTIVITY (Views.kt#SwapWindow), started by MainActivity#show
 * with the cell's id as its extra `cell`: a real AppCompatActivity, under the manifest's
 * Theme.AppCompat.Light.NoActionBar, so AppCompat lays its own sub-decor into the window. Its own Lab, as MainActivity's
 * (the state file's writer, a fresh state for the cell, every touch its window receives); its content the cell's views
 * screen, whose Toolbar (`toolbarOver`) it makes its support ActionBar.
 */
class AppCompatCellActivity : AppCompatActivity() {
    private lateinit var lab: Lab
    /** The action mode a page started (`select`), until the next page's replaces it. */
    private var mode: ActionMode? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getStringExtra("cell").orEmpty()
        lab = Lab(this, windowManager.maximumWindowMetrics.bounds)
        val found = Catalog.load(this).firstOrNull { it.id == id }
        lab.show(id, found)
        setContentView(viewsScreen(this, found ?: Cell(id, "unknown", emptyList()), lab))
        findViewById<Toolbar>(R.id.toolbar)?.let(::setSupportActionBar)
    }

    /** Every touch the activity's window receives, before anything handles it (MainActivity#dispatchTouchEvent's). */
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_DOWN) lab.touched(ev.rawX, ev.rawY)
        return super.dispatchTouchEvent(ev)
    }

    /**
     * An action mode titled `1 selected`, with no menu item of its own (so that what it adds to the screen is
     * AppCompat's alone), started through AppCompat (startSupportActionMode) in place of the one running, if any.
     */
    fun select() {
        mode?.finish()
        mode = startSupportActionMode(object : ActionMode.Callback {
            override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
                mode.title = "1 selected"
                return true
            }

            override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false
            override fun onActionItemClicked(mode: ActionMode, item: MenuItem) = false
            override fun onDestroyActionMode(mode: ActionMode) {}
        })
    }
}

/**
 * An APP_COMPAT_ACTIVITY page's window (Views.kt#swapScreen): `holder` below the activity's own Toolbar (56 dp,
 * identified dev.averi.lab:id/toolbar), which AppCompatCellActivity makes its support ActionBar — the window not edge
 * to edge, so nothing here clears the status bar.
 */
internal fun toolbarOver(activity: Activity, holder: FrameLayout, px: Px): View {
    val toolbar = Toolbar(activity).apply {
        id = R.id.toolbar
        setBackgroundColor(0xFF90CAF9.toInt())
    }
    return LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        addView(toolbar, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, px(56)))
        addView(holder, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
    }
}

/**
 * Where `swap` has an `actionMode` (Views.kt#SwapCell), the page now in `holder` starts one, once it is laid in the
 * window (AppCompatCellActivity.select) — and fails at once, naming the cell, where `activity` is not an
 * AppCompatCellActivity; nothing for any other cell.
 */
internal fun selectOn(activity: Activity, swap: SwapCell, holder: View) {
    if (!swap.actionMode) return
    val host = checkNotNull(activity as? AppCompatCellActivity) {
        "${swap.id}: an actionMode page needs AppCompatCellActivity, not ${activity.javaClass.name}"
    }
    holder.post { host.select() }
}
