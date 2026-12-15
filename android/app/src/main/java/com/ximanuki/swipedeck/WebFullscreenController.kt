package com.ximanuki.swipedeck

import android.app.Activity
import android.graphics.Color
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/**
 * Abstraction over system bar visibility so [WebFullscreenController] uses
 * [WindowInsetsControllerCompat] in production and stays deterministically verifiable in tests.
 */
internal interface FullscreenSystemBarsDelegate {
    fun enterImmersive()
    fun exitImmersive()
}

internal class WindowInsetsFullscreenDelegate(
    private val window: Window,
    private val onRestoreAppearance: () -> Unit,
) : FullscreenSystemBarsDelegate {
    private var previousBehavior: Int? = null
    private var immersiveActive = false

    override fun enterImmersive() {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        if (!immersiveActive) {
            previousBehavior = controller.systemBarsBehavior
            immersiveActive = true
        }
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    override fun exitImmersive() {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        previousBehavior?.let { controller.systemBarsBehavior = it }
        previousBehavior = null
        immersiveActive = false
        controller.show(WindowInsetsCompat.Type.systemBars())
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        onRestoreAppearance()
    }
}

/**
 * Manages HTML5 Fullscreen (`WebChromeClient.onShowCustomView` / `onHideCustomView`) inside
 * [MainActivity]:
 * - Hosts the WebView's custom fullscreen view in a full-bleed overlay container.
 * - Hides status & navigation bars with [WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE]
 *   and restores them cleanly on exit.
 * - Handles duplicate hide calls, overlapping show calls, Back-button interception, and
 *   Activity/WebView teardown without leaking views or double-invoking [WebChromeClient.CustomViewCallback].
 */
class WebFullscreenController internal constructor(
    private val hostContainer: ViewGroup,
    private val systemBars: FullscreenSystemBarsDelegate,
    private val onFullscreenChanged: ((Boolean) -> Unit)? = null,
) {
    constructor(
        activity: Activity,
        onRestoreAppearance: () -> Unit,
        onFullscreenChanged: ((Boolean) -> Unit)? = null,
    ) : this(
        hostContainer = activity.findViewById(android.R.id.content),
        systemBars = WindowInsetsFullscreenDelegate(activity.window, onRestoreAppearance),
        onFullscreenChanged = onFullscreenChanged,
    )

    internal val fullscreenContainer: FrameLayout = FrameLayout(hostContainer.context).apply {
        setBackgroundColor(Color.BLACK)
        visibility = View.GONE
        isClickable = true
        isFocusable = true
        isFocusableInTouchMode = true
        layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
    }

    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null

    val isInFullscreen: Boolean
        get() = customView != null

    fun onShowCustomView(view: View?, callback: WebChromeClient.CustomViewCallback?) {
        if (view == null) {
            runCatching { callback?.onCustomViewHidden() }
            return
        }
        if (customView === view) {
            // Same view already mounted; update callback only if different without double-mounting.
            if (callback != null && callback !== customViewCallback) {
                val previous = customViewCallback
                customViewCallback = callback
                runCatching { previous?.onCustomViewHidden() }
            }
            return
        }
        if (customView != null) {
            // Cleanly release any prior fullscreen view & callback before attaching the new one.
            onHideCustomView()
        }

        customView = view
        customViewCallback = callback

        (view.parent as? ViewGroup)?.removeView(view)
        if (fullscreenContainer.parent !== hostContainer) {
            (fullscreenContainer.parent as? ViewGroup)?.removeView(fullscreenContainer)
            hostContainer.addView(
                fullscreenContainer,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )
        }
        fullscreenContainer.removeAllViews()
        fullscreenContainer.addView(
            view,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        fullscreenContainer.visibility = View.VISIBLE
        fullscreenContainer.bringToFront()
        fullscreenContainer.requestFocus()

        systemBars.enterImmersive()
        onFullscreenChanged?.invoke(true)
    }

    fun onHideCustomView() {
        val activeView = customView
        val activeCallback = customViewCallback
        if (activeView == null && activeCallback == null) {
            return
        }
        // Clear state before invoking callback so re-entrant WebView calls remain idempotent.
        customView = null
        customViewCallback = null

        fullscreenContainer.removeView(activeView)
        fullscreenContainer.removeAllViews()
        fullscreenContainer.visibility = View.GONE

        systemBars.exitImmersive()
        runCatching { activeCallback?.onCustomViewHidden() }
        onFullscreenChanged?.invoke(false)
    }

    /**
     * Intercepts Android Back when fullscreen is active.
     * @return `true` if fullscreen was active and dismissed; `false` otherwise.
     */
    fun onBackPressed(): Boolean {
        if (!isInFullscreen) return false
        onHideCustomView()
        return true
    }

    /** Releases any active fullscreen view and detaches the overlay container during teardown. */
    fun destroy() {
        onHideCustomView()
        (fullscreenContainer.parent as? ViewGroup)?.removeView(fullscreenContainer)
    }
}
