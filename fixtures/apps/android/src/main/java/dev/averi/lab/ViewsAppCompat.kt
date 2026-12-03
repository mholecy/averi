package dev.averi.lab

// The views family's AppCompat window (fixtures/apps/cells/views.json, backlog A139; ADR 0018 residual 22):
// views-appcompat-swap's pages (Views.kt#swapScreen, a `SwapCell` whose window is APP_COMPAT_BAR) laid out under
// AppCompat's chrome — its sub-decor, whose ids are the app's own package's, not the platform's: under this
// DarkActionBar theme the dumps hold dev.averi.lab:id/decor_content_parent, action_bar_container and action_bar
// (tests/fixtures/truth/android-averi_lab-api33/views-appcompat-swap.xml).
//
// MainActivity stays a ComponentActivity: made an AppCompatActivity, every cell's decor would be AppCompat's. An
// AppCompatDelegate gives this one cell's activity the decor an AppCompatActivity has (`AppCompatWindow`), on the path
// that already creates the activity again for another theme (MainActivity#show).

import android.os.Bundle
import android.view.View
import androidx.activity.ComponentActivity
import androidx.appcompat.app.AppCompatDelegate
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
