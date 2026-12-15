package com.ximanuki.swipedeck

import android.app.Activity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import androidx.core.view.WindowInsetsControllerCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WebFullscreenControllerTest {

    private class RecordingBarsDelegate : FullscreenSystemBarsDelegate {
        var enterCalls = 0
        var exitCalls = 0
        var isImmersive = false

        override fun enterImmersive() {
            enterCalls++
            isImmersive = true
        }

        override fun exitImmersive() {
            exitCalls++
            isImmersive = false
        }
    }

    @Test
    fun showHideAndBackPressCycleManagesContainerBarsAndCallbackOnce() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val host = activity.findViewById<ViewGroup>(android.R.id.content)
        val bars = RecordingBarsDelegate()
        val states = mutableListOf<Boolean>()
        val controller = WebFullscreenController(
            hostContainer = host,
            systemBars = bars,
            onFullscreenChanged = { states += it },
        )

        assertFalse(controller.isInFullscreen)
        assertFalse(controller.onBackPressed())

        val customView = View(activity)
        val hiddenCount = AtomicInteger(0)
        val callback = WebChromeClient.CustomViewCallback { hiddenCount.incrementAndGet() }

        // Enter fullscreen
        controller.onShowCustomView(customView, callback)
        assertTrue(controller.isInFullscreen)
        assertTrue(bars.isImmersive)
        assertEquals(1, bars.enterCalls)
        assertEquals(View.VISIBLE, controller.fullscreenContainer.visibility)
        assertSame(controller.fullscreenContainer, customView.parent)
        assertSame(host, controller.fullscreenContainer.parent)
        assertEquals(listOf(true), states)

        // Back button intercepts with highest priority and dismisses fullscreen
        assertTrue(controller.onBackPressed())
        assertFalse(controller.isInFullscreen)
        assertFalse(bars.isImmersive)
        assertEquals(1, bars.exitCalls)
        assertEquals(1, hiddenCount.get())
        assertEquals(View.GONE, controller.fullscreenContainer.visibility)
        assertNull(customView.parent)
        assertEquals(listOf(true, false), states)

        // Subsequent Back press is NOT consumed
        assertFalse(controller.onBackPressed())
        assertEquals(1, hiddenCount.get())
        assertEquals(1, bars.exitCalls)
    }

    @Test
    fun duplicateAndReentrantHideCallsAreIdempotent() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val host = activity.findViewById<ViewGroup>(android.R.id.content)
        val bars = RecordingBarsDelegate()
        val controller = WebFullscreenController(hostContainer = host, systemBars = bars)

        val customView = View(activity)
        val hiddenCount = AtomicInteger(0)
        lateinit var reentrantCallback: WebChromeClient.CustomViewCallback
        reentrantCallback = WebChromeClient.CustomViewCallback {
            hiddenCount.incrementAndGet()
            // Simulate Chromium synchronously calling onHideCustomView() inside onCustomViewHidden().
            controller.onHideCustomView()
        }

        controller.onShowCustomView(customView, reentrantCallback)
        controller.onHideCustomView()
        controller.onHideCustomView()
        controller.onHideCustomView()

        assertFalse(controller.isInFullscreen)
        assertEquals(1, hiddenCount.get())
        assertEquals(1, bars.exitCalls)
        assertEquals(View.GONE, controller.fullscreenContainer.visibility)
    }

    @Test
    fun overlappingShowReplacesPreviousViewAndReleasesPriorCallbackOnce() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val host = activity.findViewById<ViewGroup>(android.R.id.content)
        val bars = RecordingBarsDelegate()
        val controller = WebFullscreenController(hostContainer = host, systemBars = bars)

        val firstView = View(activity)
        val secondView = View(activity)
        val firstHidden = AtomicInteger(0)
        val secondHidden = AtomicInteger(0)

        controller.onShowCustomView(firstView, WebChromeClient.CustomViewCallback { firstHidden.incrementAndGet() })
        controller.onShowCustomView(secondView, WebChromeClient.CustomViewCallback { secondHidden.incrementAndGet() })

        assertTrue(controller.isInFullscreen)
        assertEquals(1, firstHidden.get())
        assertEquals(0, secondHidden.get())
        assertNull(firstView.parent)
        assertSame(controller.fullscreenContainer, secondView.parent)

        controller.onHideCustomView()
        assertEquals(1, secondHidden.get())
        assertFalse(controller.isInFullscreen)
    }

    @Test
    fun destroyReleasesActiveFullscreenAndDetachesContainerCleanly() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val host = activity.findViewById<ViewGroup>(android.R.id.content)
        val bars = RecordingBarsDelegate()
        val controller = WebFullscreenController(hostContainer = host, systemBars = bars)

        val customView = View(activity)
        val hiddenCount = AtomicInteger(0)
        controller.onShowCustomView(customView, WebChromeClient.CustomViewCallback { hiddenCount.incrementAndGet() })
        assertSame(host, controller.fullscreenContainer.parent)

        controller.destroy()
        assertFalse(controller.isInFullscreen)
        assertEquals(1, hiddenCount.get())
        assertEquals(1, bars.exitCalls)
        assertNull(customView.parent)
        assertNull(controller.fullscreenContainer.parent)

        // Calling destroy again is safe and idempotent.
        controller.destroy()
        assertEquals(1, hiddenCount.get())
    }

    @Test
    fun windowInsetsDelegateConfiguresTransientBarsKeepScreenOnAndRestoresAppearance() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val restoreCount = AtomicInteger(0)
        val controller = WebFullscreenController(
            activity = activity,
            onRestoreAppearance = { restoreCount.incrementAndGet() },
        )

        val customView = FrameLayout(activity)
        val hiddenCount = AtomicInteger(0)
        controller.onShowCustomView(customView, WebChromeClient.CustomViewCallback { hiddenCount.incrementAndGet() })

        assertTrue(controller.isInFullscreen)
        val insetsController = WindowInsetsControllerCompat(activity.window, activity.window.decorView)
        assertEquals(
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE,
            insetsController.systemBarsBehavior,
        )
        assertTrue((activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0)

        assertTrue(controller.onBackPressed())
        assertFalse(controller.isInFullscreen)
        assertEquals(1, hiddenCount.get())
        assertEquals(1, restoreCount.get())
        assertEquals(0, activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    @Test
    fun webViewChromeClientForwardsCustomViewLifecycleToCallbacks() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        var shownView: View? = null
        var hideCount = 0
        val voiceBridge = AndroidVoiceBridge(
            context = activity.applicationContext,
            webViewProvider = { null },
            configuredServerUrlProvider = { "https://deck.example.test" },
            onLaunchVoiceIntent = {},
            onStopVoice = {},
            onThemeModeChanged = {},
            onOpenSettings = {},
        )
        val webView = SwipedeckWebView.create(
            context = activity,
            voiceBridge = voiceBridge,
            configuredServerUrlProvider = { "https://deck.example.test" },
            callbacks = WebViewCallbacks(
                onOpenExternalUrl = {},
                onShowCustomView = { view, _ -> shownView = view },
                onHideCustomView = { hideCount++ },
                onMainFrameError = {},
                onMainFrameReady = {},
                onThemeDetected = { _, _ -> },
            ),
        )

        val chromeClient = webView.webChromeClient
        assertNotNull(chromeClient)
        val videoView = View(activity)
        chromeClient!!.onShowCustomView(videoView, WebChromeClient.CustomViewCallback {})
        assertSame(videoView, shownView)
        chromeClient.onHideCustomView()
        assertEquals(1, hideCount)
        webView.destroy()
    }
}
