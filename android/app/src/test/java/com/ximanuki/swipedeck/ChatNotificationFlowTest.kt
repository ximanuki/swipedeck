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

/** Android reply notifications, deep-link tap targets, retry/trust, upgrade/restart/server-switch baseline, and compatibility. */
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
    private var summaryBody: String = """{"ok":true,"pendingCount":0,"urgentCount":0,"topCards":[],"pending":{"cards":[],"complete":true},"chat":{"totalUnread":0,"latest":null,"channels":[],"complete":true},"serverTime":1000}"""

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        if (!WorkManager.isInitialized()) {
            WorkManager.initialize(app, Configuration.Builder().build())
        }
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        NotificationPrefsStore(app).setNotificationsEnabled(true)
        SwipedeckNotifications.resetTestHooks()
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
        SwipedeckNotifications.resetTestHooks()
        server.stop(0)
    }

    private fun check(targetUrl: String = url) = SwipedeckNotifications.checkAndNotify(app, targetUrl)

    private fun shownChats(): Map<String?, Notification> =
        manager.activeNotifications
            .filter { it.id == SwipedeckNotifications.NOTIF_ID_CHAT }
            .associate { it.tag to it.notification }

    private fun shownChat(channelKey: String): Notification? = shownChats()["chat:$channelKey"]

    private fun shownCard(): Notification? =
        manager.activeNotifications.firstOrNull { it.id == SwipedeckNotifications.NOTIF_ID_DECISION }?.notification

    private fun summaryJson(
        cards: List<JSONObject> = emptyList(),
        chat: JSONObject? = JSONObject().put("totalUnread", 0).put("latest", JSONObject.NULL).put("channels", JSONArray()).put("complete", true),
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

    private fun replyObj(
        agent: String,
        channelKey: String,
        at: Long,
        label: String? = null,
        text: String? = null,
    ): JSONObject = JSONObject()
        .put("agent", agent)
        .put("channelKey", channelKey)
        .put("at", at)
        .apply {
            if (label != null) put("channelLabel", label)
            if (text != null) put("text", text)
        }

    private fun chatBlock(
        replies: List<JSONObject>,
        unread: Int = replies.size,
        complete: Boolean = true,
        includeChannels: Boolean = true,
    ): JSONObject {
        val newest = replies.maxByOrNull { it.optLong("at", 0L) }
        return JSONObject()
            .put("totalUnread", unread)
            .put("latest", newest ?: JSONObject.NULL)
            .apply {
                if (includeChannels) {
                    put("channels", JSONArray(replies))
                    put("complete", complete)
                }
            }
    }

    @Test
    fun freshInstallAndUpgradeFromV061DoNotBurstOldReplies() {
        // Simulate state left by v0.6.1: notified card ids exist, no chat baseline keys exist.
        stored.edit().putStringSet("notified_card_ids", setOf("inbox:old1")).putBoolean("notified_ids_cover_all", true).commit()

        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("My Bot", chA, at = 5_000L, text = "過去の返信"))))
        check()
        assertTrue("First check after update must only baseline", shownChats().isEmpty())

        // Repeating the same check or seeing an older unread reply still does not notify.
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("Other Bot", chB, at = 4_000L, text = "さらに過去の返信"))))
        check()
        assertTrue(shownChats().isEmpty())

        // A genuinely new reply arrives -> notified once with trusted deep link for space-containing bot name.
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("My Bot", chA, at = 6_000L, label = "相談", text = "確認しました （コード）"))))
        check()
        val notif = shownChat(chA)
        assertNotNull(notif)
        assertEquals(SwipedeckNotifications.CHANNEL_CHAT, notif!!.channelId)
        assertEquals("My Bot から返信", notif.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("確認しました （コード）", notif.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        val savedIntent = shadowOf(notif.contentIntent).savedIntent
        val parsed = OpenTarget.fromIntentWithTrust(savedIntent, NotificationPrefsStore(app).getOrCreateTapToken())
        assertEquals(OpenTarget.IntentOpen(OpenTarget.Chat("My Bot", chA), trusted = true), parsed)

        // Duplicate check or server restart returning the same reply does NOT notify again.
        manager.cancelAll()
        check()
        assertTrue(shownChats().isEmpty())
    }

    @Test
    fun multipleBotsReplyingBetweenChecksBothNotifyWithDistinctTargetsAndIndependentCancel() {
        // Baseline empty first.
        check()

        // Both Bot A and Bot B reply before the next check.
        val rB = replyObj("Bot B", chB, at = 2_000L, text = "B の返信")
        val rA = replyObj("Bot A", chA, at = 1_500L, text = "A の返信")
        summaryBody = summaryJson(chat = chatBlock(listOf(rB, rA)))
        check()

        val notifA = shownChat(chA)
        val notifB = shownChat(chB)
        assertNotNull("Bot A notification must stay shown alongside Bot B", notifA)
        assertNotNull("Bot B notification must be shown", notifB)
        assertEquals("Bot A から返信", notifA!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("Bot B から返信", notifB!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())

        // Each notification has its own distinct PendingIntent target.
        val token = NotificationPrefsStore(app).getOrCreateTapToken()
        assertEquals(
            OpenTarget.IntentOpen(OpenTarget.Chat("Bot A", chA), trusted = true),
            OpenTarget.fromIntentWithTrust(shadowOf(notifA.contentIntent).savedIntent, token),
        )
        assertEquals(
            OpenTarget.IntentOpen(OpenTarget.Chat("Bot B", chB), trusted = true),
            OpenTarget.fromIntentWithTrust(shadowOf(notifB.contentIntent).savedIntent, token),
        )

        // Reading Bot B cancels ONLY Bot B; Bot A stays shown.
        summaryBody = summaryJson(chat = chatBlock(listOf(rA)))
        check()
        assertNotNull("Bot A must remain after Bot B is read", shownChat(chA))
        assertNull("Bot B must be cancelled after it is read", shownChat(chB))
    }

    @Test
    fun crashDuringNotifyDoesNotAnnounceSameReplyTwice() {
        // P2-2 #3: dedup state MUST be persisted to disk BEFORE posting to the OS.
        check()
        var persistedBeforePost: Long? = null
        SwipedeckNotifications.chatNotifyPoster = { ctx, alert ->
            persistedBeforePost = NotificationPrefsStore(ctx).getChatDedupState().notifiedAt[alert.channelKey]
            throw RuntimeException("simulated process death during notify")
        }

        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("Forge", chA, at = 6_000L, text = "重要な返信"))))
        val caught = runCatching { check() }.exceptionOrNull()
        assertNotNull(caught)
        assertEquals("notifiedAt must be committed before posting", 6_000L, persistedBeforePost)

        // After restart, checking the same summary does NOT announce again.
        SwipedeckNotifications.resetTestHooks()
        check()
        assertTrue(shownChats().isEmpty())
    }

    @Test
    fun changingServerUrlRebaselinesChatAndDoesNotBurstNewServersOldUnread() {
        // P3-4: first server starts with empty baseline (baselineAt = 0).
        check()
        assertEquals(0L, NotificationPrefsStore(app).getChatDedupState().baselineAt)

        // Start a second server with an old unread reply from before the user switched.
        val server2 = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val oldUnreadOnServer2 = summaryJson(chat = chatBlock(listOf(replyObj("OtherServerBot", chB, at = 3_000L, text = "別サーバーの過去返信"))))
        server2.createContext("/api/summary") { ex ->
            val bytes = oldUnreadOnServer2.toByteArray(Charsets.UTF_8)
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        server2.start()
        try {
            val url2 = "http://127.0.0.1:${server2.address.port}"
            check(url2)
            assertTrue("Switching server must baseline instead of bursting old replies", shownChats().isEmpty())
            assertEquals(3_000L, NotificationPrefsStore(app).getChatDedupState().baselineAt)
        } finally {
            server2.stop(0)
        }
    }

    @Test
    fun showPreviewOffPostsFixedFallbackWithoutLeakingContent() {
        check()
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("My Bot", chA, at = 2_000L, label = null, text = null))))
        check()
        val notif = shownChat(chA)
        assertNotNull(notif)
        assertEquals("My Bot から返信", notif!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("新しい返信が届きました", notif.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    }

    @Test
    fun cardNotificationTapCarriesTrustedDeepLinkIncludingBotNameWithSpaces() {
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
        val parsed = OpenTarget.fromIntentWithTrust(savedIntent, NotificationPrefsStore(app).getOrCreateTapToken())
        assertEquals(OpenTarget.IntentOpen(OpenTarget.Card("orca:My Bot:42"), trusted = true), parsed)
    }

    @Test
    fun olderServerWithoutChatOrChannelsOrTextStillWorksCleanly() {
        // Old server omits chat completely and omits pending.
        val card = JSONObject().put("id", "inbox:abc").put("bot", "Forge").put("title", "T").put("ask", "A")
        summaryBody = summaryJson(cards = listOf(card), includeChat = false, includePending = false)
        check()
        assertNotNull(shownCard())
        assertTrue(shownChats().isEmpty())

        // Older server with chat.latest only (no `channels`, no `text`) falls back to channelLabel.
        summaryBody = summaryJson(
            cards = listOf(card),
            chat = JSONObject().put("totalUnread", 0).put("latest", JSONObject.NULL),
        )
        check()
        summaryBody = summaryJson(
            cards = listOf(card),
            chat = chatBlock(listOf(replyObj("Forge", chA, at = 3_000L, label = "相談部屋", text = null)), includeChannels = false),
        )
        check()
        val notif = shownChat(chA)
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
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("Forge", chA, at = 2_000L, text = "届きました"))))
        check()
        assertNotNull(shownChat(chA))

        NotificationPrefsStore(app).setNotificationsEnabled(false)
        SwipedeckNotifications.syncBackgroundMonitoring(app)
        assertTrue(shownChats().isEmpty())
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

    private fun tapIntent(extra: String, withValidToken: Boolean = true) = Intent(app, MainActivity::class.java)
        .setAction(Intent.ACTION_MAIN)
        .putExtra(OpenTarget.EXTRA_OPEN_TARGET, extra)
        .apply {
            if (withValidToken) {
                putExtra(OpenTarget.EXTRA_TAP_TOKEN, NotificationPrefsStore(app).getOrCreateTapToken())
            }
        }

    @Test
    fun coldStartFailureRetainsTargetAcrossRetryDeliversOnceWithTrustAndNeverLeaksTokenToUrl() {
        // P2-1, P2-2 #1, P3-2, P3-3
        val serverOrigin = "https://deck.example.com:7443"
        ServerConfigStore(app).saveUrl(serverOrigin)
        val token = NotificationPrefsStore(app).getOrCreateTapToken()

        val controller = Robolectric.buildActivity(
            MainActivity::class.java,
            tapIntent("chat:My Bot:$chA", withValidToken = true),
        ).create()
        val activity = controller.get()
        assertEquals(OpenTarget.IntentOpen(OpenTarget.Chat("My Bot", chA), trusted = true), activity.pendingOpenTarget)

        val deck = TrackingWebView(app)
        MainActivity::class.java.getDeclaredField("webView").apply { isAccessible = true }.set(activity, deck)
        MainActivity::class.java.getDeclaredField("lastLoadedUrl").apply { isAccessible = true }.set(activity, serverOrigin)

        // Initial load fails (offline / VPN not ready): target must NOT be cleared.
        activity.onMainFramePageFinished(deck, "$serverOrigin/", succeeded = false)
        shadowOf(Looper.getMainLooper()).idle()
        assertNotNull("target must survive failed initial load for Retry", activity.pendingOpenTarget)
        assertTrue(deck.evaluatedScripts.isEmpty())

        // Retry succeeds -> delivers via __swipedeckOpen(webPath, true), clears target, and never puts token in URL.
        deck.currentUrl = "$serverOrigin/"
        activity.onMainFramePageFinished(deck, "$serverOrigin/", succeeded = true)
        shadowOf(Looper.getMainLooper()).idle()
        assertNull("target must be cleared after delivery", activity.pendingOpenTarget)
        assertEquals(1, deck.evaluatedScripts.size)
        val call = deck.evaluatedScripts.single()
        assertTrue(call, call.contains("__swipedeckOpen"))
        assertTrue(call, call.contains("/?open=chat&agent=My%20Bot&channel=$chA"))
        assertTrue("trusted self-app tap passes true", call.contains(",true)"))
        assertFalse("tap token must never enter script or URL", call.contains(token))
        assertTrue(deck.loadedUrls.none { it.contains(token) })

        // Subsequent page finish/reload must NOT open a second time.
        activity.onMainFramePageFinished(deck, "$serverOrigin/", succeeded = true)
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals("must not double-open on later reload", 1, deck.evaluatedScripts.size)
    }

    @Test
    fun coldStartOnOlderServerFallsBackToBuildUrlWithoutLeakingToken() {
        val serverOrigin = "https://deck.example.com:7443"
        ServerConfigStore(app).saveUrl(serverOrigin)
        val token = NotificationPrefsStore(app).getOrCreateTapToken()

        val controller = Robolectric.buildActivity(
            MainActivity::class.java,
            tapIntent("card:orca:My Bot:12", withValidToken = true),
        ).create()
        val activity = controller.get()
        val deck = TrackingWebView(app)
        deck.currentUrl = "$serverOrigin/"
        deck.evalResult = "false" // Older server has no window.__swipedeckOpen
        MainActivity::class.java.getDeclaredField("webView").apply { isAccessible = true }.set(activity, deck)
        MainActivity::class.java.getDeclaredField("lastLoadedUrl").apply { isAccessible = true }.set(activity, serverOrigin)

        activity.onMainFramePageFinished(deck, "$serverOrigin/", succeeded = true)
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(activity.pendingOpenTarget)
        assertEquals(listOf("$serverOrigin/?open=card&id=orca%3AMy%20Bot%3A12"), deck.loadedUrls)
        assertFalse(deck.loadedUrls.single().contains(token))
    }

    @Test
    fun externalAppIntentWithoutTapTokenIsUntrustedAndInvalidTargetsNeverNavigate() {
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
        activity.waitingForFrame = false

        // Invalid external target must NOT reload or navigate.
        controller.newIntent(tapIntent("https://evil.example/phish", withValidToken = false))
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(0, deck.reloadCount)
        assertTrue(deck.loadedUrls.isEmpty())
        assertTrue(deck.evaluatedScripts.isEmpty())

        // External app sending a valid card ID WITHOUT tap token is marked untrusted (passes false).
        controller.newIntent(tapIntent("card:orca:My Bot:12", withValidToken = false))
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(1, deck.evaluatedScripts.size)
        assertTrue("external intent must pass trusted=false", deck.evaluatedScripts.single().contains(",false)"))

        // External app sending a forged wrong token is also untrusted.
        val forged = tapIntent("chat:My Bot:$chA", withValidToken = false)
            .putExtra(OpenTarget.EXTRA_TAP_TOKEN, "0".repeat(64))
        controller.newIntent(forged)
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(2, deck.evaluatedScripts.size)
        assertTrue("forged token must pass trusted=false", deck.evaluatedScripts.last().contains(",false)"))

        // Replayed recents intent is ignored even with a valid token.
        val replay = tapIntent("card:inbox:abc", withValidToken = true)
            .addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
        assertNull(OpenTarget.fromIntentWithTrust(replay, NotificationPrefsStore(app).getOrCreateTapToken()))
    }
}
