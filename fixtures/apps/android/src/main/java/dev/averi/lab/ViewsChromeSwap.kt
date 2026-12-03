package dev.averi.lab

// The views family's kept-chrome swap cell (fixtures/apps/cells/views.json, backlog A139; ADR 0018 residual 22):
// views-chrome-swap's pages (Views.kt#swapScreen, a `SwapCell` whose window is KEPT_CHROME) inside the chrome an app keeps across a
// fragment swap — a Material Toolbar over the container whose one child the swap replaces, over a Material
// BottomNavigationView — each with an id of the app's own package (res/values/ids.xml: dev.averi.lab:id/toolbar,
// fragment_container, bottom_navigation). A fragment swap without Fragments: the container keeps its id and its place,
// only its child is another. The activity's window stays edge to edge, as every other views cell's.

import android.app.Activity
import android.graphics.Color
import android.view.ContextThemeWrapper
import android.view.Menu
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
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
