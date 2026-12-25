package com.ximanuki.swipedeck

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkManager
import com.sun.net.httpserver.HttpServer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.net.InetSocketAddress

/** Android reply notifications, deep-link tap targets, upgrade/restart baseline, and compatibility. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ChatNotificationFlowTest {

    private lateinit var app: Application
    private lateinit var server: HttpServer
    private val url get() = "http://127.0.0.1:${server.address.port}"
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    private val stored get() = app.getSharedPreferences("swipedeck_notification_prefs", Context.MODE_PRIVATE)
    private val chA = "a".repeat(32)
    private val chB = "b".repeat(32)

    @Volatile
    private var summaryBody: String = """{"ok":true,"pendingCount":0,"urgentCount":0,"topCards":[],"pending":{"cards":[],"complete":true},"chat":{"totalUnread":0,"latest":null},"serverTime":1000}"""

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        if (!WorkManager.isInitialized()) {
            WorkManager.initialize(app, Configuration.Builder().build())
        }
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        NotificationPrefsStore(app).setNotificationsEnabled(true)
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/summary") { ex ->
            val bytes = summaryBody.toByteArray(Charsets.UTF_8)
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server.start()
    }

    @After
    fun tearDown() {
        server.stop(0)
    }

    private fun check() = SwipedeckNotifications.checkAndNotify(app, url)

    private fun shownChat(): Notification? =
        manager.activeNotifications.firstOrNull { it.id == SwipedeckNotifications.NOTIF_ID_CHAT }?.notification

    private fun shownCard(): Notification? =
        manager.activeNotifications.firstOrNull { it.id == SwipedeckNotifications.NOTIF_ID_DECISION }?.notification

    private fun summaryJson(
        cards: List<JSONObject> = emptyList(),
        chat: JSONObject? = JSONObject().put("totalUnread", 0).put("latest", JSONObject.NULL),
        includeChat: Boolean = true,
        includePending: Boolean = true,
    ): String = JSONObject()
        .put("ok", true)
        .put("pendingCount", cards.size)
        .put("urgentCount", 0)
        .put("topCards", JSONArray(cards.take(5)))
        .apply {
            if (includePending) put("pending", JSONObject().put("cards", JSONArray(cards)).put("complete", true))
            if (includeChat && chat != null) put("chat", chat)
        }
        .put("serverTime", 10_000L)
        .toString()

    private fun chatBlock(
        agent: String,
        channelKey: String,
        at: Long,
        unread: Int = 1,
        label: String? = null,
        text: String? = null,
    ): JSONObject {
        val latest = JSONObject()
            .put("agent", agent)
            .put("channelKey", channelKey)
            .put("at", at)
            .apply {
                if (label != null) put("channelLabel", label)
                if (text != null) put("text", text)
            }
        return JSONObject().put("totalUnread", unread).put("latest", latest)
    }

    @Test
    fun freshInstallAndUpgradeFromV061DoNotBurstOldReplies() {
        // Simulate state left by v0.6.1: notified card ids exist, no chat baseline keys exist.
        stored.edit().putStringSet("notified_card_ids", setOf("inbox:old1")).putBoolean("notified_ids_cover_all", true).commit()

        summaryBody = summaryJson(chat = chatBlock("My Bot", chA, at = 5_000L, text = "過去の返信"))
        check()
        assertNull("First check after update must only baseline", shownChat())

        // Repeating the same check or seeing an older unread reply still does not notify.
        summaryBody = summaryJson(chat = chatBlock("Other Bot", chB, at = 4_000L, text = "さらに過去の返信"))
        check()
        assertNull(shownChat())

        // A genuinely new reply arrives -> notified once with deep link for space-containing bot name.
        summaryBody = summaryJson(chat = chatBlock("My Bot", chA, at = 6_000L, label = "相談", text = "確認しました （コード）"))
        check()
        val notif = shownChat()
        assertNotNull(notif)
        assertEquals(SwipedeckNotifications.CHANNEL_CHAT, notif!!.channelId)
        assertEquals("My Bot から返信", notif.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("確認しました （コード）", notif.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        val savedIntent = shadowOf(notif.contentIntent).savedIntent
        assertEquals(OpenTarget.Chat("My Bot", chA), OpenTarget.fromIntent(savedIntent))

        // Duplicate check or server restart returning the same reply does NOT notify again.
        manager.cancelAll()
        check()
        assertNull(shownChat())
    }

    @Test
    fun showPreviewOffPostsFixedFallbackWithoutLeakingContent() {
        // Baseline empty first.
        check()

        // Server with showPreview=false omits channelLabel and text.
        summaryBody = summaryJson(chat = chatBlock("My Bot", chA, at = 2_000L, label = null, text = null))
        check()
        val notif = shownChat()
        assertNotNull(notif)
        assertEquals("My Bot から返信", notif!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("新しい返信が届きました", notif.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    }

    @Test
    fun cardNotificationTapCarriesDeepLinkIncludingBotNameWithSpaces() {
        val card = JSONObject()
            .put("id", "orca:My Bot:42")
            .put("bot", "My Bot")
            .put("title", "確認")
            .put("ask", "進めますか？")
        summaryBody = summaryJson(cards = listOf(card))
        check()
        val notif = shownCard()
        assertNotNull(notif)
        val savedIntent = shadowOf(notif!!.contentIntent).savedIntent
        assertEquals(OpenTarget.Card("orca:My Bot:42"), OpenTarget.fromIntent(savedIntent))
    }

    @Test
    fun olderServerWithoutChatOrTextStillWorksCleanly() {
        // Old server omits chat completely and omits pending.
        val card = JSONObject().put("id", "inbox:abc").put("bot", "Forge").put("title", "T").put("ask", "A")
        summaryBody = summaryJson(cards = listOf(card), includeChat = false, includePending = false)
        check()
        assertNotNull(shownCard())
        assertNull(shownChat())

        // Server with chat block but no `text` field (v0.6.1 server) falls back to channelLabel.
        summaryBody = summaryJson(cards = listOf(card), chat = JSONObject().put("totalUnread", 0).put("latest", JSONObject.NULL))
        check()
        summaryBody = summaryJson(cards = listOf(card), chat = chatBlock("Forge", chA, at = 3_000L, label = "相談部屋", text = null))
        check()
        val notif = shownChat()
        assertNotNull(notif)
        assertEquals("相談部屋", notif!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    }

    @Test
    fun summaryClientIgnoresMalformedChatBlockWithoutBreakingCards() {
        val bad = """{"ok":true,"pendingCount":1,"urgentCount":0,"topCards":[{"id":"inbox:1","bot":"Forge","title":"T","ask":"A"}],"chat":{"totalUnread":-1,"latest":"bad"}}"""
        val parsed = SummaryClient.parseSummaryJson(bad)
        assertNotNull(parsed)
        assertEquals(1, parsed!!.pendingCount)
        assertNull(parsed.chat)
    }

    @Test
    fun disablingNotificationsCancelsChatAlertToo() {
        check()
        summaryBody = summaryJson(chat = chatBlock("Forge", chA, at = 2_000L, text = "届きました"))
        check()
        assertNotNull(shownChat())

        NotificationPrefsStore(app).setNotificationsEnabled(false)
        SwipedeckNotifications.syncBackgroundMonitoring(app)
        assertNull(shownChat())
    }

    private class TrackingWebView(app: Application) : WebView(app) {
        var currentUrl: String? = null
        val loadedUrls = mutableListOf<String>()
        val evaluatedScripts = mutableListOf<String>()
        var reloadCount = 0
        var evalResult = "true"
        override fun getUrl(): String? = currentUrl
        override fun reload() {
            reloadCount++
        }
        override fun loadUrl(url: String) {
            currentUrl = url
            loadedUrls += url
        }
        override fun evaluateJavascript(script: String, resultCallback: android.webkit.ValueCallback<String>?) {
            evaluatedScripts += script
            resultCallback?.onReceiveValue(evalResult)
        }
    }

    private fun tapIntent(extra: String) = Intent(app, MainActivity::class.java)
        .setAction(Intent.ACTION_MAIN)
        .putExtra(OpenTarget.EXTRA_OPEN_TARGET, extra)

    @Test
    fun mainActivityColdStartAndWarmTapHandleValidAndRejectInvalidTargets() {
        // Cold start keeps valid space-containing card target and ignores invalid/replayed ones.
        val coldCard = Robolectric.buildActivity(MainActivity::class.java, tapIntent("card:orca:My Bot:12")).create().get()
        assertEquals(OpenTarget.Card("orca:My Bot:12"), coldCard.pendingOpenTarget)

        val coldBad = Robolectric.buildActivity(MainActivity::class.java, tapIntent("javascript:alert(1)")).create().get()
        assertNull(coldBad.pendingOpenTarget)

        val coldReplay = Robolectric.buildActivity(
            MainActivity::class.java,
            tapIntent("card:inbox:abc").addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY),
        ).create().get()
        assertNull(coldReplay.pendingOpenTarget)

        // Warm tap invokes window.__swipedeckOpen on loaded same-origin deck without reloading.
        val serverOrigin = "https://deck.example.com:7443"
        ServerConfigStore(app).saveUrl(serverOrigin)
        val controller = Robolectric.buildActivity(
            MainActivity::class.java,
            Intent(app, MainActivity::class.java).setAction(MainActivity.ACTION_OPEN_SETUP),
        ).create()
        val activity = controller.get()
        val deck = TrackingWebView(app)
        deck.currentUrl = "$serverOrigin/"
        MainActivity::class.java.getDeclaredField("webView").apply { isAccessible = true }.set(activity, deck)
        MainActivity::class.java.getDeclaredField("lastLoadedUrl").apply { isAccessible = true }.set(activity, serverOrigin)

        // Invalid external target must NOT reload or navigate.
        controller.newIntent(tapIntent("https://evil.example/phish"))
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(0, deck.reloadCount)
        assertTrue(deck.loadedUrls.isEmpty())
        assertTrue(deck.evaluatedScripts.isEmpty())

        // Valid chat target invokes window.__swipedeckOpen with encoded webPath.
        controller.newIntent(tapIntent("chat:My Bot:$chA"))
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(1, deck.evaluatedScripts.size)
        assertTrue(deck.evaluatedScripts.single().contains("__swipedeckOpen"))
        assertTrue(deck.evaluatedScripts.single().contains("/?open=chat&agent=My%20Bot&channel=$chA"))
        assertTrue("handled in place, no reload", deck.loadedUrls.isEmpty())

        // Older server without window.__swipedeckOpen (returns false) falls back to loadUrl on same origin.
        deck.evalResult = "false"
        controller.newIntent(tapIntent("card:orca:My Bot:12"))
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(listOf("$serverOrigin/?open=card&id=orca%3AMy%20Bot%3A12"), deck.loadedUrls)
    }
}
