package dev.averi.lab

// The views family's AppCompat window (fixtures/apps/cells/views.json, backlog A139; ADR 0018 residual 22):
// views-appcompat-swap's pages (Views.kt#swapScreen, a `SwapCell` whose `actionBar` is APP_COMPAT) laid out under
// AppCompat's chrome — its sub-decor, whose ids are the app's own package's (dev.averi.lab:id/action_bar_root,
// decor_content_parent, action_bar_container, action_bar, …), not the platform's.
//
// MainActivity stays a ComponentActivity: made an AppCompatActivity, every cell's decor would be AppCompat's. An
// AppCompatDelegate gives this one cell's activity the decor an AppCompatActivity has (`AppCompatWindow`), on the path
// that already creates the activity again for another theme (MainActivity#show).

import android.os.Bundle
import android.view.View
import androidx.activity.ComponentActivity
import androidx.annotation.StyleRes
import androidx.appcompat.app.AppCompatDelegate
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner

/**
 * The ActionBar a swap cell's activity is created under, by its theme (MainActivity#onCreate): the framework's
 * (views-actionbar-swap), or AppCompat's (views-appcompat-swap: its theme an AppCompat one, which AppCompat's
 * sub-decor requires). Neither is edge to edge: the decor's `content` lies below the bar.
 */
internal enum class SwapBar(@StyleRes val theme: Int) {
    FRAMEWORK(android.R.style.Theme_Material_Light_DarkActionBar),
    APP_COMPAT(androidx.appcompat.R.style.Theme_AppCompat_Light_DarkActionBar),
}

/**
 * AppCompat's decor for `activity`, created under SwapBar.APP_COMPAT's theme before its super.onCreate (as
 * AppCompatActivity creates its delegate): the delegate told of the activity's start, stop and destruction through its
 * lifecycle, and the content view set through it (`setContentView`), which lays AppCompat's sub-decor into the
 * window and the view into the sub-decor's content.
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
