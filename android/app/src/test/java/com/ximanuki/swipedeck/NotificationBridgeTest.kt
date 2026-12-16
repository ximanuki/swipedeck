package com.ximanuki.swipedeck

import android.app.Application
import android.os.Looper
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import kotlin.concurrent.thread

/** #411: the notification methods of `window.SwipedeckAndroid` only work for the configured server. */
@RunWith(RobolectricTestRunner::class)
class NotificationBridgeTest {

    private class FakeHost : NotificationSettingsHost {
        val calls = mutableListOf<String>()
        var json = """{"enabled":true,"permission":"granted","live":false,"chat":true}"""
        override fun stateJson(): String = json
        override fun setNotificationsEnabled(enabled: Boolean) {
            calls += "enabled:$enabled"
        }
        override fun setLiveMonitorEnabled(enabled: Boolean) {
            calls += "live:$enabled"
        }
    }

    private val server = "https://deck.example.ts.net:7443"
    private val host = FakeHost()
    private var webView: WebView? = null
    private var configured: String? = server
    private lateinit var bridge: AndroidVoiceBridge

    @Before
    fun setUp() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        webView = WebView(app)
        bridge = AndroidVoiceBridge(
            context = app,
            webViewProvider = { webView },
            configuredServerUrlProvider = { configured },
            onLaunchVoiceIntent = {},
            onStopVoice = {},
            onThemeModeChanged = {},
            notificationSettings = host,
        )
    }

    private fun showing(url: String) {
        webView!!.loadUrl(url)
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun callSetters() {
        bridge.setNotificationsEnabled(true)
        bridge.setLiveMonitorEnabled(true)
        shadowOf(Looper.getMainLooper()).idle()
    }

    @Test
    fun sameOriginReadsStateAndChangesSettings() {
        showing("$server/?theme=dark")
        assertEquals(host.json, bridge.getNotificationState())
        callSetters()
        assertEquals(listOf("enabled:true", "live:true"), host.calls)
    }

    @Test
    fun otherOriginsGetNothingAndChangeNothing() {
        val foreign = listOf(
            "https://evil.example/",
            "http://deck.example.ts.net:7443/",
            "https://deck.example.ts.net:8443/",
            "https://deck.example.ts.net.evil.example:7443/",
            "about:blank",
            "data:text/html,hi",
        )
        for (url in foreign) {
            showing(url)
            assertEquals(url, "", bridge.getNotificationState())
            callSetters()
            assertEquals(url, emptyList<String>(), host.calls)
        }
    }

    @Test
    fun noWebViewOrNoConfiguredServerDoesNothing() {
        showing("$server/")
        configured = null
        assertEquals("", bridge.getNotificationState())
        callSetters()
        assertEquals(emptyList<String>(), host.calls)

        configured = server
        webView = null
        assertEquals("", bridge.getNotificationState())
        callSetters()
        assertEquals(emptyList<String>(), host.calls)
    }

    @Test
    fun originIsCheckedWhenTheCallRunsNotWhenItWasQueued() {
        showing("$server/")
        bridge.setNotificationsEnabled(true)
        webView!!.loadUrl("https://evil.example/")
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(emptyList<String>(), host.calls)
    }

    private fun reportSeen(cards: String, replies: String) {
        bridge.reportSeenCards(cards)
        bridge.reportSeenReplies(replies)
        shadowOf(Looper.getMainLooper()).idle()
    }

    @Test
    fun onlyTheServerPageCanReportWhatIsOnScreen() {
        val key = "0123456789abcdef0123456789abcdef"
        DeckSnapshot.clear()
        try {
            showing("https://evil.example/")
            reportSeen("""["inbox:evil"]""", """{"$key":1000}""")
            assertEquals(emptyList<String>(), DeckSnapshot.cardIds)
            assertNull(DeckSnapshot.replies)

            showing("$server/")
            reportSeen("""["inbox:a","orca:Forge:1",7,""]""", """{"$key":1000,"not-a-key":5}""")
            assertEquals(listOf("inbox:a", "orca:Forge:1"), DeckSnapshot.cardIds)
            assertEquals(mapOf(key to 1_000L), DeckSnapshot.replies)

            reportSeen("nope", "nope")
            assertEquals(listOf("inbox:a", "orca:Forge:1"), DeckSnapshot.cardIds)
            assertEquals(mapOf(key to 1_000L), DeckSnapshot.replies)
        } finally {
            DeckSnapshot.clear()
        }
    }

    @Test
    fun stateReadFromTheBridgeThreadHopsToTheMainThread() {
        showing("$server/")
        var result: String? = null
        val worker = thread { result = bridge.getNotificationState() }
        val deadline = System.currentTimeMillis() + 5_000L
        while (worker.isAlive && System.currentTimeMillis() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        worker.join(1_000L)
        assertEquals(host.json, result)
    }

    @Test
    fun pushedStateIsDeliveredAsAQuotedStringOnlyToTheServerPage() {
        showing("https://evil.example/")
        bridge.deliverNotificationState()
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(shadowOf(webView!!).lastEvaluatedJavascript)

        showing("$server/")
        host.json = """{"note":"a\"); alert(1); (\""}"""
        bridge.deliverNotificationState()
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(
            "window.__swipedeckAndroidNotifyState?.(${org.json.JSONObject.quote(host.json)})",
            shadowOf(webView!!).lastEvaluatedJavascript,
        )
    }
}
