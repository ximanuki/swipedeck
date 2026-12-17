package com.ximanuki.swipedeck

import android.Manifest
import android.app.Application
import android.content.Intent
import android.os.Looper
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/**
 * #411: activity wiring — foreground tracking and which notification taps are accepted. No server
 * is configured here, so the activity shows its setup screen and never creates a WebView.
 */
@RunWith(RobolectricTestRunner::class)
class MainActivityNotificationTest {

    private val app = ApplicationProvider.getApplicationContext<Application>()

    @Before
    fun setUp() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        AppVisibility.foreground = false
    }

    @After
    fun tearDown() {
        AppVisibility.foreground = false
    }

    private fun launch(intent: Intent) =
        Robolectric.buildActivity(MainActivity::class.java, intent).create()

    private fun tap(extra: String) = Intent(app, MainActivity::class.java)
        .setAction(Intent.ACTION_MAIN)
        .putExtra(OpenTarget.EXTRA_OPEN_TARGET, extra)

    @Test
    fun foregroundFollowsResumeAndPause() {
        val controller = launch(Intent(app, MainActivity::class.java))
        assertFalse(AppVisibility.foreground)
        controller.start().resume()
        assertTrue(AppVisibility.foreground)
        controller.pause()
        assertFalse(AppVisibility.foreground)
        controller.resume()
        assertTrue(AppVisibility.foreground)
        controller.pause().stop().destroy()
        assertFalse(AppVisibility.foreground)
    }

    @Test
    fun coldStartKeepsAValidTargetForTheFirstLoad() {
        val activity = launch(tap("card:inbox:abc")).get()
        assertEquals(OpenTarget.Card("inbox:abc"), activity.pendingOpenTarget)
    }

    @Test
    fun coldStartIgnoresInvalidTargets() {
        for (extra in listOf("card:../../x", "chat:Forge:XYZ", "javascript:alert(1)", "", "a".repeat(3000))) {
            assertNull(extra, launch(tap(extra)).get().pendingOpenTarget)
        }
    }

    @Test
    fun coldStartIgnoresATargetReplayedFromRecents() {
        val replay = tap("card:inbox:abc").addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
        assertNull(launch(replay).get().pendingOpenTarget)
    }

    @Test
    fun warmTapWithoutAConfiguredServerQueuesNothing() {
        val controller = launch(Intent(app, MainActivity::class.java)).start().resume()
        controller.newIntent(tap("card:inbox:abc"))
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(controller.get().pendingOpenTarget)
    }

    private class CountingWebView(app: Application) : WebView(app) {
        var loads = 0
        override fun reload() {
            loads++
        }
        override fun loadUrl(url: String) {
            loads++
        }
    }

    /** How often a loaded deck is reloaded or navigated when `intent` reaches the running activity. */
    private fun loadsCausedBy(intent: Intent): Int {
        val server = "https://deck.example.ts.net:7443"
        ServerConfigStore(app).saveUrl(server)
        val controller = launch(Intent(app, MainActivity::class.java).setAction(MainActivity.ACTION_OPEN_SETUP))
        val activity = controller.get()
        val deck = CountingWebView(app)
        fun set(name: String, value: Any) =
            MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }.set(activity, value)
        set("webView", deck)
        set("lastLoadedUrl", ServerConfigStore(app).getEffectiveUrl()!!)
        controller.newIntent(intent)
        shadowOf(Looper.getMainLooper()).idle()
        return deck.loads
    }

    @Test
    fun aTargetWithAnUnpairedSurrogateDoesNotReloadTheDeck() {
        assertEquals(0, loadsCausedBy(tap("card:orca:a\uD800b:1")))
        assertEquals(0, loadsCausedBy(tap("chat:a\uDC00b:0123456789abcdef0123456789abcdef")))
    }

    @Test
    fun anExplicitRefreshStillReloadsTheDeck() {
        val refresh = Intent(app, MainActivity::class.java).putExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, true)
        assertEquals(1, loadsCausedBy(refresh))
    }

    @Test
    fun warmTapWithAServerQueuesTheTargetUntilAWebViewExists() {
        ServerConfigStore(app).saveUrl("https://deck.example.ts.net:7443")
        // Start on the setup screen (shortcut intent), where no WebView is composed yet.
        val setup = Intent(app, MainActivity::class.java).setAction(MainActivity.ACTION_OPEN_SETUP)
        val controller = launch(setup)
        controller.newIntent(tap("chat:Forge:0123456789abcdef0123456789abcdef"))
        assertEquals(
            OpenTarget.Chat("Forge", "0123456789abcdef0123456789abcdef"),
            controller.get().pendingOpenTarget,
        )
    }
}
