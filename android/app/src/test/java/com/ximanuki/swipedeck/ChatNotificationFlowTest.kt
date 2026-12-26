package com.ximanuki.swipedeck

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Looper
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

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

    @Volatile
    private var summaryDelayMs: Long = 0L

    @Volatile
    private var fetchStartedLatch: CountDownLatch? = null

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        if (!WorkManager.isInitialized()) {
            WorkManager.initialize(app, Configuration.Builder().build())
        }
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        NotificationPrefsStore(app).setNotificationsEnabled(true)
        SwipedeckNotifications.resetTestHooks()
        summaryDelayMs = 0L
        fetchStartedLatch = null
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/summary") { ex ->
            fetchStartedLatch?.countDown()
            val delay = summaryDelayMs
            if (delay > 0L) Thread.sleep(delay)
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
        // First server starts with empty unread -> baselineAt anchored to serverTime (1000L).
        check()
        assertEquals(1_000L, NotificationPrefsStore(app).getChatDedupState().baselineAt)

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
            chat = chatBlock(listOf(replyObj("Forge", chA, at = 11_000L, label = "相談部屋", text = null)), includeChannels = false),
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

    @Test
    fun readingAllRepliesCancelsEveryShownChatNotification() {
        // P1-1: unread 0 -> 1 reply notified -> unread 0 must cancel the OS notification.
        check()
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("Forge", chA, at = 2_000L, text = "返信です"))))
        check()
        assertNotNull(shownChat(chA))

        summaryBody = summaryJson(chat = chatBlock(emptyList(), unread = 0, complete = true))
        check()
        assertTrue("All chat notifications must be cancelled when unread reaches 0", shownChats().isEmpty())
        assertTrue(NotificationPrefsStore(app).getChatDedupState().posted.isEmpty())
    }

    @Test
    fun mutingOnlyUnreadBotCancelsShownChatNotification() {
        // P1-1: when the only unread bot is muted, /api/summary returns totalUnread=0, latest=null (no channels).
        check()
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("MutedBot", chA, at = 2_000L, text = "返信"))))
        check()
        assertNotNull(shownChat(chA))

        summaryBody = summaryJson(chat = JSONObject().put("totalUnread", 0).put("latest", JSONObject.NULL))
        check()
        assertTrue("Muting the only unread bot must cancel its shown notification", shownChats().isEmpty())
    }

    @Test
    fun orphanShownNotificationWithoutPostedPrefsIsStillCancelled() {
        // Simulates a crash after OS notify before `posted` was persisted: activeNotifications sweep still cancels it.
        check()
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("Forge", chA, at = 2_000L, text = "返信"))))
        check()
        assertNotNull(shownChat(chA))
        val prefs = NotificationPrefsStore(app)
        prefs.saveChatDedupState(prefs.getChatDedupState().copy(posted = emptyMap()), sync = true)

        summaryBody = summaryJson(chat = chatBlock(emptyList(), unread = 0, complete = true))
        check()
        assertTrue("Orphan OS notification must still be cancelled", shownChats().isEmpty())
    }

    @Test
    fun disableDuringSlowFetchReturnsFastAndDiscardsResult() {
        // P2-1: disabling notifications while /api/summary is slow must return <200ms and discard the late response.
        check()
        val initialSummary = NotificationPrefsStore(app).getLastSummaryJson()
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("Forge", chA, at = 2_000L, text = "先着"))))
        check()
        assertNotNull(shownChat(chA))
        val summaryBeforeSlow = NotificationPrefsStore(app).getLastSummaryJson()

        val started = CountDownLatch(1)
        fetchStartedLatch = started
        summaryDelayMs = 2_500L
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("SlowBot", chB, at = 3_000L, text = "遅延返信"))))

        val executor = Executors.newSingleThreadExecutor()
        try {
            val future = executor.submit<SummaryFetchResult> { check() }
            assertTrue("Background fetch should reach server", started.await(5, TimeUnit.SECONDS))

            val t0 = System.nanoTime()
            NotificationPrefsStore(app).setNotificationsEnabled(false)
            SwipedeckNotifications.syncBackgroundMonitoring(app, triggerImmediateCheck = false)
            val elapsedMs = (System.nanoTime() - t0) / 1_000_000L

            assertTrue("UI disable took ${elapsedMs}ms (must be < 200ms)", elapsedMs < 200L)
            assertTrue("Shown chat notification must cancel immediately", shownChats().isEmpty())

            future.get(10, TimeUnit.SECONDS)
            assertTrue("Late response must NOT post notifications", shownChats().isEmpty())
            assertEquals("Late response must NOT overwrite lastSummary", summaryBeforeSlow, NotificationPrefsStore(app).getLastSummaryJson())
            assertNull("Late response must NOT advance dedup for SlowBot", NotificationPrefsStore(app).getChatDedupState().notifiedAt[chB])
            assertTrue(initialSummary != summaryBeforeSlow)
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun switchUrlDuringSlowFetchReturnsFastAndDiscardsOldServer() {
        // P2-1: switching server URL while /api/summary is slow must return <200ms and discard the old server's answer.
        check()
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("OldBot", chA, at = 2_000L, text = "旧サーバー"))))
        check()
        assertNotNull(shownChat(chA))

        val started = CountDownLatch(1)
        fetchStartedLatch = started
        summaryDelayMs = 2_500L
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("OldBot", chB, at = 3_000L, text = "旧遅延"))))

        val executor = Executors.newSingleThreadExecutor()
        try {
            val future = executor.submit<SummaryFetchResult> { check() }
            assertTrue(started.await(5, TimeUnit.SECONDS))

            val t0 = System.nanoTime()
            SwipedeckNotifications.onServerUrlChanged(app)
            val elapsedMs = (System.nanoTime() - t0) / 1_000_000L

            assertTrue("onServerUrlChanged took ${elapsedMs}ms (must be < 200ms)", elapsedMs < 200L)
            assertTrue(shownChats().isEmpty())

            future.get(10, TimeUnit.SECONDS)
            assertTrue("Old server late response must NOT post", shownChats().isEmpty())
            assertNull("Old server late response must NOT write lastSummary", NotificationPrefsStore(app).getLastSummaryJson())
            assertNull("Old server late response must NOT re-populate baselineAt", NotificationPrefsStore(app).getChatDedupState().baselineAt)
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun reenablingNotificationsRebaselinesWithoutBurstingOfflineReplies() {
        // P2-2: replies arriving while notifications are OFF must be baselined on re-enable, never burst.
        check()
        SwipedeckNotifications.applyNotificationsEnabled(app, false)

        val offlineReplies = (1..10).map { i ->
            replyObj("Bot $i", i.toString(16).padStart(32, '0'), at = 2_000L + i * 100L, text = "オフ中の返信$i")
        }
        summaryBody = summaryJson(chat = chatBlock(offlineReplies))

        SwipedeckNotifications.applyNotificationsEnabled(app, true)
        check()
        assertTrue("Re-enabling must baseline offline replies without bursting", shownChats().isEmpty())

        // A genuinely new reply arriving AFTER re-enable notifies once.
        val freshKey = "f".repeat(32)
        summaryBody = summaryJson(chat = chatBlock(offlineReplies + replyObj("FreshBot", freshKey, at = 5_000L, text = "復帰後の返信")))
        check()
        assertEquals(setOf("chat:$freshKey"), shownChats().keys)
    }

    @Test
    fun syncingAlreadyEnabledNotificationsPreservesExistingChatDedupState() {
        // Re-syncing while already enabled (restart / BootReceiver) must NOT wipe dedup state.
        ServerConfigStore(app).saveUrl(url)
        check()
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("Forge", chA, at = 2_000L, text = "既知"))))
        check()
        assertNotNull(shownChat(chA))
        val before = NotificationPrefsStore(app).getChatDedupState()

        SwipedeckNotifications.applyNotificationsEnabled(app, true)
        SwipedeckNotifications.syncBackgroundMonitoring(app, triggerImmediateCheck = true)
        assertEquals(before, NotificationPrefsStore(app).getChatDedupState())
    }

    @Test
    fun togglingOffThenOnDuringInFlightFetchDiscardsStaleResponse() {
        check()
        val started = CountDownLatch(1)
        fetchStartedLatch = started
        summaryDelayMs = 2_000L
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("StaleBot", chA, at = 2_000L, text = "古い応答"))))

        val executor = Executors.newSingleThreadExecutor()
        try {
            val future = executor.submit<SummaryFetchResult> { check() }
            assertTrue(started.await(5, TimeUnit.SECONDS))
            SwipedeckNotifications.applyNotificationsEnabled(app, false)
            SwipedeckNotifications.applyNotificationsEnabled(app, true)
            future.get(10, TimeUnit.SECONDS)
            assertTrue("Stale pre-toggle response must not post", shownChats().isEmpty())
            assertNull("Baseline must stay unset until post-toggle fetch runs", NotificationPrefsStore(app).getChatDedupState().baselineAt)
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun overflowPostsOnceClearsOnCompleteAndCancelsOnDisable() {
        // Overflow aggregate notification copy, privacy, tap target, dedup, and cancellation.
        check()
        val listed = replyObj("SecretBot", chA, at = 6_000L, label = "秘密部屋", text = "秘密本文")
        val overflowBlock = JSONObject()
            .put("totalUnread", 40)
            .put("totalChannels", 35)
            .put("latest", listed)
            .put("channels", JSONArray(listOf(listed)))
            .put("complete", false)
            .put("overflowLatestAt", 5_003L)
        summaryBody = summaryJson(chat = overflowBlock)
        check()

        val ovTag = "chat:${ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY}"
        val ovNotif = shownChats()[ovTag]
        assertNotNull("Overflow aggregate notification must be posted", ovNotif)
        assertEquals("ほか 34 件の返信", ovNotif!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("SWIPEDECK で確認してください", ovNotif.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertNotNull(ovNotif.publicVersion)
        assertEquals("ほか 34 件の返信", ovNotif.publicVersion.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertTrue(ovNotif.flags and Notification.FLAG_AUTO_CANCEL != 0)
        // Must not leak bot/channel/text and tap carries trusted aggregate chats target (never unconditional reload).
        val ovIntent = shadowOf(ovNotif.contentIntent).savedIntent
        assertFalse(ovIntent.getBooleanExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, false))
        assertEquals("chats", ovIntent.getStringExtra(OpenTarget.EXTRA_OPEN_TARGET))
        assertEquals(NotificationPrefsStore(app).getOrCreateTapToken(), ovIntent.getStringExtra(OpenTarget.EXTRA_TAP_TOKEN))
        assertFalse(ovNotif.extras.getCharSequence(Notification.EXTRA_TITLE).toString().contains("Secret"))
        assertFalse(ovNotif.extras.getCharSequence(Notification.EXTRA_TEXT).toString().contains("秘密"))

        // Repeating same response does not re-post overflow.
        manager.cancel(ovTag, SwipedeckNotifications.NOTIF_ID_CHAT)
        check()
        assertNull("Duplicate overflow must not re-alert", shownChats()[ovTag])

        // Newer overflow burst (> previously notified chA=6_000) alerts again, then disabling notifications cancels it.
        val newerListed = replyObj("SecretBot", chA, at = 7_000L, label = "秘密部屋", text = "秘密本文")
        val newerOverflowBlock = JSONObject(overflowBlock.toString())
            .put("latest", newerListed)
            .put("channels", JSONArray(listOf(newerListed)))
            .put("overflowLatestAt", 6_500L)
        summaryBody = summaryJson(chat = newerOverflowBlock)
        check()
        assertNotNull(shownChats()[ovTag])
        SwipedeckNotifications.applyNotificationsEnabled(app, false)
        assertTrue("Disabling notifications must cancel overflow tag too", shownChats().isEmpty())

        // Re-enable, baseline, trigger overflow, then resolve (complete=true) -> overflow tag cancelled while listed stays.
        SwipedeckNotifications.applyNotificationsEnabled(app, true)
        summaryBody = summaryJson(chat = chatBlock(emptyList(), unread = 0, complete = true))
        check()
        summaryBody = summaryJson(chat = JSONObject(overflowBlock.toString()).put("overflowLatestAt", 15_000L))
        check()
        assertNotNull(shownChats()[ovTag])
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("SecretBot", chA, at = 16_000L)), unread = 1, complete = true))
        check()
        assertNull("Overflow tag must be cancelled when list becomes complete", shownChats()[ovTag])
        assertNotNull(shownChat(chA))
    }

    @Test
    fun zeroUnreadBaselineUsesServerTimeAndSuppressesCorruptedReadStateReplay() {
        // P3-3: starting with 0 unread at serverTime=10_000 suppresses older replayed replies (at=5_000).
        summaryBody = summaryJson(chat = chatBlock(emptyList(), unread = 0, complete = true))
        check()
        assertEquals(10_000L, NotificationPrefsStore(app).getChatDedupState().baselineAt)

        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("OldBot", chA, at = 5_000L, text = "過去の再浮上"))))
        check()
        assertTrue("Replies older than initial serverTime baseline must not burst", shownChats().isEmpty())

        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("NewBot", chB, at = 11_000L, text = "新着"))))
        check()
        assertNotNull(shownChat(chB))
    }

    @Test
    fun withoutNotificationPermissionAdvancesDedupWithoutPostingOrBurstingLater() {
        check()
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("Forge", chA, at = 2_000L, text = "権限なし中"))))
        check()
        assertTrue(shownChats().isEmpty())
        assertEquals(2_000L, NotificationPrefsStore(app).getChatDedupState().notifiedAt[chA])
        assertTrue(NotificationPrefsStore(app).getChatDedupState().posted.isEmpty())

        // Granting permission later does NOT burst the older reply, but announces a newer one.
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        check()
        assertTrue(shownChats().isEmpty())
        summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("Forge", chA, at = 3_000L, text = "許可後の返信"))))
        check()
        assertNotNull(shownChat(chA))
    }

    private class TrackingWebView(ctx: Context) : WebView(ctx) {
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

    private fun webRequest(targetUrl: String, forMainFrame: Boolean = true): WebResourceRequest = object : WebResourceRequest {
        override fun getUrl(): Uri = Uri.parse(targetUrl)
        override fun isForMainFrame(): Boolean = forMainFrame
        override fun isRedirect(): Boolean = false
        override fun hasGesture(): Boolean = false
        override fun getMethod(): String = "GET"
        override fun getRequestHeaders(): MutableMap<String, String> = mutableMapOf()
    }

    private fun mainFrameRequest(targetUrl: String): WebResourceRequest = webRequest(targetUrl, forMainFrame = true)

    @Test
    fun coldStartWebViewClientWiringSurvivesNetworkAndHttpErrorsThenDeliversOnce() {
        // Exercises real SwipedeckWebView.create -> webViewClient -> MainActivity.onMainFramePageFinished wiring.
        val serverOrigin = "https://deck.example.com:7443"
        ServerConfigStore(app).saveUrl(serverOrigin)
        val token = NotificationPrefsStore(app).getOrCreateTapToken()

        val controller = Robolectric.buildActivity(
            MainActivity::class.java,
            tapIntent("chat:My Bot:$chA", withValidToken = true),
        ).create()
        val activity = controller.get()
        lateinit var deck: TrackingWebView
        activity.createDeckWebView(app, serverOrigin) { ctx ->
            TrackingWebView(ctx).also { deck = it }
        }
        val client = deck.webViewClient
        assertNotNull(client)

        fun openCalls(): List<String> = deck.evaluatedScripts.filter { it.contains("__swipedeckOpen") }

        // 1) Network error order: onPageStarted -> onReceivedError(mainFrame=true) -> onPageFinished.
        client.onPageStarted(deck, "$serverOrigin/", null)
        client.onReceivedError(deck, mainFrameRequest("$serverOrigin/"), null)
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()
        client.onPageFinished(deck, "$serverOrigin/")
        assertNotNull("target must survive duplicate finishes of an error document", activity.pendingOpenTarget)
        assertTrue("must not deliver on network error", openCalls().isEmpty())

        // 2) Real Chromium 5xx order: onReceivedHttpError(mainFrame=true, 502) -> onPageStarted -> onPageFinished.
        client.onReceivedHttpError(
            deck,
            mainFrameRequest("$serverOrigin/"),
            WebResourceResponse("text/plain", "utf-8", 502, "Bad Gateway", emptyMap(), null),
        )
        client.onPageStarted(deck, "$serverOrigin/", null)
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()
        assertNotNull("target must survive Chromium 5xx callback order", activity.pendingOpenTarget)
        assertTrue("must not deliver on HTTP 5xx error", openCalls().isEmpty())

        val beforeRetry = deck.loadedUrls.size
        activity.retryFailedPage()
        activity.retryFailedPage()
        assertEquals(beforeRetry + 1, deck.loadedUrls.size)
        assertNotNull(activity.pendingOpenTarget)
        // 3) Retry succeeds -> delivers via __swipedeckOpen ONCE with trusted=true and never leaks tapToken.
        client.onPageStarted(deck, "$serverOrigin/", null)
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()
        assertNull("target must be cleared after delivery", activity.pendingOpenTarget)
        assertEquals(1, openCalls().size)
        val call = openCalls().single()
        assertTrue(call, call.contains("/?open=chat&agent=My%20Bot&channel=$chA"))
        assertTrue(call, call.contains(",true)"))
        assertFalse("tapToken must never enter script", call.contains(token))

        // 4) Later onPageFinished must NOT double-deliver.
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals("must not double-deliver on subsequent page finish", 1, openCalls().size)
    }

    @Test
    fun coldStartWebViewClientSurvivesChromiumHttp5xxCallbackOrder() {
        // P2-2: real Chromium order for 5xx is onReceivedHttpError -> onPageStarted -> onPageFinished.
        val serverOrigin = "https://deck.example.com:7443"
        ServerConfigStore(app).saveUrl(serverOrigin)

        val controller = Robolectric.buildActivity(
            MainActivity::class.java,
            tapIntent("card:orca:My Bot:77", withValidToken = true),
        ).create()
        val activity = controller.get()
        lateinit var deck: TrackingWebView
        activity.createDeckWebView(app, serverOrigin) { ctx ->
            TrackingWebView(ctx).also { deck = it }
        }
        val client = deck.webViewClient
        fun openCalls(): List<String> = deck.evaluatedScripts.filter { it.contains("__swipedeckOpen") }

        client.onReceivedHttpError(
            deck,
            mainFrameRequest("$serverOrigin/"),
            WebResourceResponse("text/plain", "utf-8", 502, "Bad Gateway", emptyMap(), null),
        )
        client.onPageStarted(deck, "$serverOrigin/", null)
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()

        assertNotNull("pendingOpenTarget must be preserved after 502 in real Chromium order", activity.pendingOpenTarget)
        assertTrue("must not deliver to error page", openCalls().isEmpty())

        // Retry succeeds -> delivers once, and a second onPageFinished does not re-fire.
        client.onPageStarted(deck, "$serverOrigin/", null)
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(activity.pendingOpenTarget)
        assertEquals(1, openCalls().size)

        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(1, openCalls().size)
    }

    @Test
    fun coldStartWebViewClientIgnoresSubresourceHttp500() {
        // P2-2: subresource 500 (isForMainFrame=false) must NOT block pendingOpenTarget delivery.
        val serverOrigin = "https://deck.example.com:7443"
        ServerConfigStore(app).saveUrl(serverOrigin)

        val controller = Robolectric.buildActivity(
            MainActivity::class.java,
            tapIntent("chat:My Bot:$chA", withValidToken = true),
        ).create()
        val activity = controller.get()
        lateinit var deck: TrackingWebView
        activity.createDeckWebView(app, serverOrigin) { ctx ->
            TrackingWebView(ctx).also { deck = it }
        }
        val client = deck.webViewClient
        fun openCalls(): List<String> = deck.evaluatedScripts.filter { it.contains("__swipedeckOpen") }

        client.onReceivedHttpError(
            deck,
            webRequest("$serverOrigin/favicon.ico", forMainFrame = false),
            WebResourceResponse("text/plain", "utf-8", 500, "Internal Server Error", emptyMap(), null),
        )
        client.onPageStarted(deck, "$serverOrigin/", null)
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()

        assertNull("subresource 500 must not block target delivery", activity.pendingOpenTarget)
        assertEquals(1, openCalls().size)
    }

    @Test
    fun coldStartWebViewClientResetAllowsRetryAfterAbortedErrorLoad() {
        // P2-2: if a failed navigation is interrupted before onPageFinished, explicit reset allows Retry to deliver.
        val serverOrigin = "https://deck.example.com:7443"
        ServerConfigStore(app).saveUrl(serverOrigin)

        val controller = Robolectric.buildActivity(
            MainActivity::class.java,
            tapIntent("card:orca:My Bot:88", withValidToken = true),
        ).create()
        val activity = controller.get()
        lateinit var deck: TrackingWebView
        activity.createDeckWebView(app, serverOrigin) { ctx ->
            TrackingWebView(ctx).also { deck = it }
        }
        val client = deck.webViewClient
        fun openCalls(): List<String> = deck.evaluatedScripts.filter { it.contains("__swipedeckOpen") }

        // Main frame 502 arrives, user immediately taps Retry before onPageFinished ever fires.
        client.onReceivedHttpError(
            deck,
            mainFrameRequest("$serverOrigin/"),
            WebResourceResponse("text/plain", "utf-8", 502, "Bad Gateway", emptyMap(), null),
        )
        SwipedeckWebView.resetMainFrameFailure(deck)
        client.onPageStarted(deck, "$serverOrigin/", null)
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()

        assertNull("explicit reset must allow retry load to deliver target", activity.pendingOpenTarget)
        assertEquals(1, openCalls().size)
    }

    @Test
    fun checkAndNotifyDiscardsStaleUrlBeforeAndDuringFetchWithoutWipingState() {
        // P1-1: stale URL checks are rejected both before HTTP and inside stateLock without touching active URL state.
        val serverB = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val cardB = JSONObject().put("id", "inbox:b1").put("bot", "Forge").put("title", "Card B").put("ask", "Ask B")
        val replyB = replyObj("Bot B", chB, at = 12_000L, text = "B からの返信")
        val bodyB = java.util.concurrent.atomic.AtomicReference(
            summaryJson(cards = listOf(cardB), chat = chatBlock(emptyList(), unread = 0)),
        )
        serverB.createContext("/api/summary") { ex ->
            val bytes = bodyB.get().toByteArray(Charsets.UTF_8)
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        serverB.start()
        try {
            val urlB = "http://127.0.0.1:${serverB.address.port}"
            ServerConfigStore(app).saveUrl(urlB)
            check(urlB)
            bodyB.set(summaryJson(cards = listOf(cardB), chat = chatBlock(listOf(replyB))))
            check(urlB)
            assertNotNull(shownChat(chB))
            val savedSummaryB = NotificationPrefsStore(app).getLastSummaryJson()
            val savedCardsB = NotificationPrefsStore(app).getNotifiedCardIds()
            val savedChatB = NotificationPrefsStore(app).getChatDedupState()

            // 1) Pre-fetch guard: calling checkAndNotify with stale URL A must NOT hit server A or wipe B's state.
            val staleHit = java.util.concurrent.atomic.AtomicInteger(0)
            val serverA = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
            serverA.createContext("/api/summary") { ex ->
                staleHit.incrementAndGet()
                val bytes = summaryBody.toByteArray(Charsets.UTF_8)
                ex.sendResponseHeaders(200, bytes.size.toLong())
                ex.responseBody.use { it.write(bytes) }
            }
            serverA.start()
            try {
                val urlA = "http://127.0.0.1:${serverA.address.port}"
                val staleRes = check(urlA)
                assertTrue("Stale URL check must fail before network I/O", staleRes is SummaryFetchResult.Failure)
                assertEquals("Stale URL must not issue HTTP request", 0, staleHit.get())
                assertNotNull("Active chat alert from B must remain", shownChat(chB))
                assertEquals(savedSummaryB, NotificationPrefsStore(app).getLastSummaryJson())
                assertEquals(savedCardsB, NotificationPrefsStore(app).getNotifiedCardIds())
                assertEquals(savedChatB, NotificationPrefsStore(app).getChatDedupState())
            } finally {
                serverA.stop(0)
            }

            // 2) In-flight (stateLock) guard: URL changes from `url` -> `urlB` while fetch to `url` is in flight,
            // without calling onServerUrlChanged (stateEpoch unchanged).
            ServerConfigStore(app).saveUrl(url)
            val started = CountDownLatch(1)
            fetchStartedLatch = started
            summaryDelayMs = 1_500L
            summaryBody = summaryJson(chat = chatBlock(listOf(replyObj("StaleA", chA, at = 19_000L, text = "旧A遅延"))))

            val executor = Executors.newSingleThreadExecutor()
            try {
                val future = executor.submit<SummaryFetchResult> { check(url) }
                assertTrue("In-flight fetch to old URL should reach server", started.await(5, TimeUnit.SECONDS))
                // Switch configured URL to urlB while old fetch is in flight (no onServerUrlChanged call).
                ServerConfigStore(app).saveUrl(urlB)
                future.get(10, TimeUnit.SECONDS)

                assertNull("In-flight stale URL response must NOT post notification", shownChat(chA))
                assertNotNull("Active chat alert from B must stay intact", shownChat(chB))
                assertEquals(savedSummaryB, NotificationPrefsStore(app).getLastSummaryJson())
                assertEquals(savedCardsB, NotificationPrefsStore(app).getNotifiedCardIds())
                assertEquals(savedChatB, NotificationPrefsStore(app).getChatDedupState())
            } finally {
                executor.shutdownNow()
            }
        } finally {
            serverB.stop(0)
        }
    }

    @Test
    fun liveMonitorServerUrlSwitchPreventsPingPongReAlertsAndMissedReplies() {
        // Real LiveMonitorService + dual-URL server (127.0.0.1 vs localhost) URL switch reproduction.
        val pool = Executors.newCachedThreadPool()
        val dualServer = HttpServer.create(InetSocketAddress(0), 0)
        dualServer.executor = pool
        val port = dualServer.address.port
        val urlA = "http://127.0.0.1:$port"
        val urlB = "http://localhost:$port"

        val ch1 = "1".repeat(32)
        val ch2 = "2".repeat(32)
        val ch3 = "3".repeat(32)
        val card1 = JSONObject().put("id", "inbox:c1").put("bot", "Forge").put("title", "確認カード").put("ask", "承認しますか")

        val currentReplies = java.util.concurrent.atomic.AtomicReference<List<JSONObject>>(emptyList())
        val streamAConnected = CountDownLatch(1)
        val streamBConnected = CountDownLatch(1)
        val afterSwitchPing = CountDownLatch(1)
        val releaseStreams = CountDownLatch(1)
        val streamBWriter = java.util.concurrent.atomic.AtomicReference<java.io.OutputStream?>(null)
        val summaryHitsFromAAfterSwitch = java.util.concurrent.atomic.AtomicInteger(0)
        val summaryFetchedFromB = CountDownLatch(1)
        val switchedToB = java.util.concurrent.atomic.AtomicBoolean(false)

        dualServer.createContext("/api/summary") { ex ->
            val host = ex.requestHeaders.getFirst("Host").orEmpty()
            if (switchedToB.get() && host.startsWith("127.0.0.1")) {
                summaryHitsFromAAfterSwitch.incrementAndGet()
            }
            if (host.startsWith("localhost")) summaryFetchedFromB.countDown()
            val body = summaryJson(cards = listOf(card1), chat = chatBlock(currentReplies.get()))
            val bytes = body.toByteArray(Charsets.UTF_8)
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        dualServer.createContext("/api/events") { ex ->
            val host = ex.requestHeaders.getFirst("Host").orEmpty()
            ex.sendResponseHeaders(200, 0)
            val out = ex.responseBody
            if (host.startsWith("127.0.0.1")) {
                runCatching {
                    // SSE comment lets the monitor park in readLine() without triggering debounce sleep.
                    out.write(": connected\n\n".toByteArray())
                    out.flush()
                    streamAConnected.countDown()
                    // Hold stream A open silently until URL switch, then attempt sending a ping to ensure old stream does not trigger checks.
                    afterSwitchPing.await(15, TimeUnit.SECONDS)
                    out.write("event: ping\ndata: {}\n\n".toByteArray())
                    out.flush()
                    releaseStreams.await(15, TimeUnit.SECONDS)
                }
                runCatching { ex.close() }
            } else {
                streamBWriter.set(out)
                runCatching {
                    out.write("event: ping\ndata: {}\n\n".toByteArray())
                    out.flush()
                    streamBConnected.countDown()
                    releaseStreams.await(20, TimeUnit.SECONDS)
                }
                streamBWriter.compareAndSet(out, null)
                runCatching { ex.close() }
            }
        }
        dualServer.start()

        fun awaitCondition(what: String, condition: () -> Boolean) {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
            while (!condition()) {
                assertTrue("Timed out waiting for $what", System.nanoTime() < deadline)
                Thread.sleep(25)
            }
        }

        val serviceController = Robolectric.buildService(LiveMonitorService::class.java).create()
        try {
            NotificationPrefsStore(app).setNotificationsEnabled(true)
            NotificationPrefsStore(app).setLiveMonitorEnabled(true)
            ServerConfigStore(app).saveUrl(urlA)

            serviceController.startCommand(0, 1)
            assertTrue("SSE should connect to URL A", streamAConnected.await(10, TimeUnit.SECONDS))
            awaitCondition("initial check on A") { shownCard() != null && NotificationPrefsStore(app).getLastServerUrl() == urlA }
            // Wait briefly so the monitor finishes consuming the SSE comment and blocks in readLine() on stream A.
            Thread.sleep(150)

            // Switch server URL A -> B while LiveMonitorService is running.
            ServerConfigStore(app).saveUrl(urlB)
            SwipedeckNotifications.onServerUrlChanged(app)
            switchedToB.set(true)
            // Android forwards LiveMonitorService.start() to onStartCommand on the running service.
            serviceController.get().onStartCommand(Intent(app, LiveMonitorService::class.java), 0, 2)

            assertTrue("LiveMonitorService must reconnect SSE to URL B", streamBConnected.await(5, TimeUnit.SECONDS))
            afterSwitchPing.countDown()
            assertTrue("Summary must reach URL B", summaryFetchedFromB.await(10, TimeUnit.SECONDS))
            val prefs = NotificationPrefsStore(app)
            awaitCondition("initial check on B") {
                prefs.getLastServerUrl() == urlB &&
                    !prefs.isCardsNeedRebaseline() &&
                    "inbox:c1" in prefs.getNotifiedCardIds() &&
                    prefs.getChatDedupState().baselineAt != null
            }
            assertNull("Existing card on B must be baselined silently", shownCard())

            // Even if a stray check for old URL A fires, it must be discarded with zero state reset.
            assertTrue(SwipedeckNotifications.checkAndNotify(app, urlA) is SummaryFetchResult.Failure)
            assertNull("Stray check to A must not re-alert card", shownCard())

            // Reply 1 arrives -> push SSE event on B.
            currentReplies.set(listOf(replyObj("Bot 1", ch1, at = 11_000L, text = "返信 1")))
            streamBWriter.get()!!.apply {
                write("event: chat_message\ndata: {}\n\n".toByteArray())
                flush()
            }
            awaitCondition("Reply 1 notification") { shownChat(ch1) != null }
            assertNull("Card must NOT re-alert on Reply 1", shownCard())

            // Reply 2 arrives -> push SSE event on B.
            currentReplies.set(currentReplies.get() + replyObj("Bot 2", ch2, at = 12_000L, text = "返信 2"))
            streamBWriter.get()!!.apply {
                write("event: chat_message\ndata: {}\n\n".toByteArray())
                flush()
            }
            awaitCondition("Reply 2 notification") { shownChat(ch2) != null }
            assertNotNull("Reply 1 must remain shown", shownChat(ch1))
            assertNull("Card must NOT re-alert on Reply 2", shownCard())

            // Periodic check on B runs -> unread replies must NOT disappear and card must NOT re-alert.
            SwipedeckNotifications.checkAndNotify(app, urlB)
            assertNotNull("Reply 1 must remain after periodic check", shownChat(ch1))
            assertNotNull("Reply 2 must remain after periodic check", shownChat(ch2))
            assertNull("Card must NOT re-alert on periodic check", shownCard())

            // Reply 3 arrives -> push SSE event on B.
            currentReplies.set(currentReplies.get() + replyObj("Bot 3", ch3, at = 13_000L, text = "返信 3"))
            streamBWriter.get()!!.apply {
                write("event: chat_message\ndata: {}\n\n".toByteArray())
                flush()
            }
            awaitCondition("Reply 3 notification") { shownChat(ch3) != null }
            assertNotNull("Reply 1 must still be shown", shownChat(ch1))
            assertNotNull("Reply 2 must still be shown", shownChat(ch2))
            assertNotNull("Reply 3 must be shown", shownChat(ch3))
            assertNull("Card must NEVER re-alert after switching to B", shownCard())
            assertEquals("No /api/summary calls should hit old URL A after switch", 0, summaryHitsFromAAfterSwitch.get())
        } finally {
            NotificationPrefsStore(app).setNotificationsEnabled(false)
            afterSwitchPing.countDown()
            releaseStreams.countDown()
            serviceController.destroy()
            dualServer.stop(0)
            pool.shutdownNow()
        }
    }

    @Test
    fun mainActivityVerifyAndConnectCallsOnServerUrlChangedAndRestartsLiveMonitor() {
        // P3-1 wiring test: deleting SwipedeckNotifications.onServerUrlChanged(...) in MainActivity.verifyAndConnect must fail this test.
        val dualServer = HttpServer.create(InetSocketAddress(0), 0)
        val port = dualServer.address.port
        val urlA = "http://127.0.0.1:$port"
        val urlB = "http://localhost:$port"
        val summaryAvailable = java.util.concurrent.atomic.AtomicBoolean(true)
        val card1 = JSONObject().put("id", "inbox:wire1").put("bot", "Forge").put("title", "Card").put("ask", "Ask")
        val wireBody = java.util.concurrent.atomic.AtomicReference(
            summaryJson(cards = listOf(card1), chat = chatBlock(emptyList(), unread = 0)),
        )

        dualServer.createContext("/api/health") { ex ->
            val bytes = """{"ok":true,"version":"0.6.1"}""".toByteArray(Charsets.UTF_8)
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        dualServer.createContext("/api/summary") { ex ->
            if (!summaryAvailable.get()) {
                ex.sendResponseHeaders(503, -1)
                ex.close()
                return@createContext
            }
            val bytes = wireBody.get().toByteArray(Charsets.UTF_8)
            ex.sendResponseHeaders(200, bytes.size.toLong())
            ex.responseBody.use { it.write(bytes) }
        }
        dualServer.start()
        try {
            // Seed active state on URL A (card + chat notification + dedup + live monitor enabled).
            ServerConfigStore(app).saveUrl(urlA)
            NotificationPrefsStore(app).setNotificationsEnabled(true)
            NotificationPrefsStore(app).setLiveMonitorEnabled(true)
            check(urlA)
            wireBody.set(summaryJson(cards = listOf(card1), chat = chatBlock(listOf(replyObj("Bot A", chA, at = 12_000L, text = "返信")))))
            check(urlA)
            assertNotNull(shownCard())
            assertNotNull(shownChat(chA))
            assertTrue(NotificationPrefsStore(app).getNotifiedCardIds().isNotEmpty())
            assertNotNull(NotificationPrefsStore(app).getChatDedupState().baselineAt)
            assertNotNull(NotificationPrefsStore(app).getLastSummaryJson())

            // Disable /api/summary so only MainActivity -> onServerUrlChanged can clear the old state.
            summaryAvailable.set(false)

            val controller = Robolectric.buildActivity(
                MainActivity::class.java,
                Intent(app, MainActivity::class.java).setAction(MainActivity.ACTION_OPEN_SETUP),
            ).create()
            // Drain any service intents from onCreate before testing URL switch.
            while (shadowOf(app).nextStartedService != null) { /* drain */ }

            controller.get().verifyAndConnect(urlB)

            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
            while (ServerConfigStore(app).getEffectiveUrl() != urlB) {
                assertTrue("Timed out waiting for MainActivity.verifyAndConnect", System.nanoTime() < deadline)
                shadowOf(Looper.getMainLooper()).idle()
                Thread.sleep(20)
            }
            shadowOf(Looper.getMainLooper()).idle()

            assertNull("MainActivity URL switch must cancel active card notification", shownCard())
            assertTrue("MainActivity URL switch must cancel active chat notifications", shownChats().isEmpty())
            assertTrue("MainActivity URL switch must clear notified card IDs", NotificationPrefsStore(app).getNotifiedCardIds().isEmpty())
            assertNull("MainActivity URL switch must clear chat dedup baseline", NotificationPrefsStore(app).getChatDedupState().baselineAt)
            assertNull("MainActivity URL switch must clear cached summary", NotificationPrefsStore(app).getLastSummaryJson())

            val startedServices = mutableListOf<String>()
            while (true) {
                val next = shadowOf(app).nextStartedService ?: break
                startedServices += next.component?.className.orEmpty()
            }
            assertTrue(
                "MainActivity URL switch must trigger LiveMonitorService restart when live monitor is enabled ($startedServices)",
                startedServices.any { it.endsWith("LiveMonitorService") },
            )
            controller.destroy()
        } finally {
            dualServer.stop(0)
        }
    }

    private fun buildSeqSummary(replies: List<JSONObject>, serverSeq: Long, serverTime: Long): String {
        if (replies.isEmpty()) {
            val emptyChat = JSONObject()
                .put("totalUnread", 0)
                .put("latest", JSONObject.NULL)
                .put("serverSeq", serverSeq)
            return JSONObject(summaryJson(chat = emptyChat)).put("serverTime", serverTime).toString()
        }
        val sorted = replies.sortedWith(
            Comparator { a, b ->
                val seqCmp = b.getLong("seq").compareTo(a.getLong("seq"))
                if (seqCmp != 0) seqCmp else b.getLong("at").compareTo(a.getLong("at"))
            },
        )
        val top = sorted.take(32)
        val overflow = sorted.drop(32)
        val chatObj = JSONObject()
            .put("totalUnread", sorted.size)
            .put("totalChannels", sorted.size)
            .put("latest", top.first())
            .put("channels", JSONArray(top))
            .put("complete", overflow.isEmpty())
            .put("serverSeq", serverSeq)
            .apply {
                if (overflow.isNotEmpty()) {
                    put("overflowLatestSeq", overflow.first().getLong("seq"))
                    put("overflowLatestAt", overflow.maxOf { it.getLong("at") })
                }
            }
        return JSONObject(summaryJson(chat = chatObj)).put("serverTime", serverTime).toString()
    }

    private fun processRawJson(rawJson: String, nowMs: Long = 10_000L) {
        val parsed = SummaryClient.parseSummaryJson(rawJson)
        assertNotNull("Expected valid /api/summary JSON", parsed)
        SwipedeckNotifications.processSummaryAndNotify(app, SummaryFetchResult.Success(parsed!!, rawJson), nowMs)
    }

    @Test
    fun r5Blocking1And2UnmuteRollbackRestartCatchupAndSameChannelReplyFlow() {
        // R5 #1: 5 muted bots -> unmute (serverSeq=5) -> -60m rollback -> restart -> +30m -> +70m -> 0 notifications.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 5L, serverTime = 3_605_000L))
        assertEquals(5L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)
        assertTrue(shownChats().isEmpty())

        // Rollback -60m, +30m, +70m: server suppresses seq <= 5 permanently -> totalUnread=0, 0 notifications.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 5L, serverTime = 5_000L))
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 5L, serverTime = 1_805_000L))
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 5L, serverTime = 4_205_000L))
        assertTrue("R5 #1: muted replies must never burst after catch-up", shownChats().isEmpty())

        // R5 #2: after -60m rollback, same channel gets a new reply (at=future maxAt+1, seq=6) -> notifies immediately!
        val sameChannelFresh = replyObj("ClockBot", chA, at = 3_601_001L, text = "同一チャット新着").put("seq", 6L)
        processRawJson(buildSeqSummary(listOf(sameChannelFresh), serverSeq = 6L, serverTime = 65_000L))
        assertEquals(setOf("chat:$chA"), shownChats().keys)
    }

    @Test
    fun r5Blocking3Notified45ChannelsThenRollbackAnd5NewRepliesFlowZeroFalseOverflow() {
        fun keyFor(index: Int): String = index.toString(16).padStart(32, '0')
        // Empty server baseline at serverSeq=0 (also verifies saveChatDedupState persists baselineSeq=0 when baselineAt==null!).
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 0L, serverTime = 3_600_000L))
        assertEquals(0L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)

        val allReplies = ArrayList<JSONObject>()
        for (i in 1..45) {
            val k = keyFor(i)
            val at = 3_600_000L + i * 1_000L
            allReplies += replyObj("Bot$i", k, at = at, text = "返信$i").put("seq", i.toLong())
            processRawJson(buildSeqSummary(allReplies, serverSeq = i.toLong(), serverTime = at))
        }
        assertEquals(45, shownChats().size)
        assertFalse("chat:${ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY}" in shownChats())

        // Rollback 59m, then 5 brand-new replies arrive one by one (seq 46..50).
        for (j in 1..5) {
            val seq = 45L + j
            val k = keyFor(100 + j)
            val at = 60_000L + j * 1_000L
            allReplies += replyObj("Fresh$j", k, at = at, text = "新着$j").put("seq", seq)
            processRawJson(buildSeqSummary(allReplies, serverSeq = seq, serverTime = at))
            assertNotNull("Fresh$j must notify", shownChat(k))
            assertFalse("R5 #3: overflow must NOT fire on pushed-out already-notified chats", "chat:${ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY}" in shownChats())
        }
        assertEquals(50, shownChats().size)
    }

    @Test
    fun r5Blocking4Baselined45ChannelsRollbackCatchupAndReadTop15FlowAlertsZero() {
        fun keyFor(index: Int): String = index.toString(16).padStart(32, '0')
        val allReplies = (1..45).map { i ->
            replyObj("Bot$i", keyFor(i), at = 3_600_000L + i * 1_000L, text = "返信$i").put("seq", i.toLong())
        }.toMutableList()

        // First poll baselines all 45 at serverSeq=45.
        processRawJson(buildSeqSummary(allReplies, serverSeq = 45L, serverTime = 3_650_000L))
        assertTrue(shownChats().isEmpty())
        assertEquals(45L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)

        // Rollback -59m, then +70m catch-up.
        processRawJson(buildSeqSummary(allReplies, serverSeq = 45L, serverTime = 60_000L))
        processRawJson(buildSeqSummary(allReplies, serverSeq = 45L, serverTime = 4_260_000L))
        assertTrue(shownChats().isEmpty())

        // Mark top 15 read (seq 45..31) -> remaining 30 (seq 30..1) surface -> 0 notifications!
        allReplies.removeAll { it.getLong("seq") >= 31L }
        processRawJson(buildSeqSummary(allReplies, serverSeq = 45L, serverTime = 4_261_000L))
        assertTrue("R5 #4: surfacing older 13+ replies after rollback+catchup must produce 0 alerts", shownChats().isEmpty())
    }

    @Test
    fun r5Blocking5ExistingUnreadChannelNewReplyAfterRollbackFlowNotifiesImmediately() {
        val t = 3_600_000L
        val r1 = replyObj("Bot1", chA, at = t - 300_000L, text = "旧返信1").put("seq", 1L)
        val r2 = replyObj("Bot2", chB, at = t - 1_000L, text = "旧返信2").put("seq", 2L)
        processRawJson(buildSeqSummary(listOf(r1, r2), serverSeq = 2L, serverTime = t))
        assertTrue(shownChats().isEmpty())

        // Clock rolls back 29m; chA receives a new reply whose `at = maxAt+1 < r2.at`, but seq=3!
        val r1New = replyObj("Bot1", chA, at = t - 299_999L, text = "既存未読チャットへの新着").put("seq", 3L)
        processRawJson(buildSeqSummary(listOf(r1New, r2), serverSeq = 3L, serverTime = t - 1_740_000L))
        assertEquals("R5 #5: new reply on existing unread channel after rollback must notify", setOf("chat:$chA"), shownChats().keys)
    }

    @Test
    fun p3_1NotificationPrefsStorePreservesOverflowKeyAcross220TrackedChannels() {
        val prefs = NotificationPrefsStore(app)
        val ov = ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY
        val bigSeqMap = LinkedHashMap<String, Long>()
        bigSeqMap[ov] = 5L
        for (i in 1..220) {
            bigSeqMap[i.toString(16).padStart(32, '0')] = 100L + i
        }
        prefs.saveChatDedupState(
            ChatDedupState(notifiedSeq = bigSeqMap, posted = emptyMap(), baselineAt = null, baselineSeq = 1L),
            sync = true,
        )
        val reloaded = prefs.getChatDedupState()
        assertEquals(1L, reloaded.baselineSeq)
        assertEquals("NotificationPrefsStore must protect OVERFLOW_CHANNEL_KEY above 200 entries", 5L, reloaded.notifiedSeq[ov])
        assertEquals(ChatNotificationDeduper.MAX_TRACKED_CHANNELS, reloaded.notifiedSeq.size)
    }

    @Test
    fun seqModeUpgradeFromLegacyServerAndDataWipeRecoveryFlow() {
        // Legacy v0.6.1 server (no serverSeq) -> baselineAt recorded, baselineSeq stays null.
        val legacyJson = JSONObject(summaryJson(chat = chatBlock(listOf(replyObj("OldBot", chA, at = 1_000L, text = "旧")), unread = 1)))
            .put("serverTime", 2_000L).toString()
        processRawJson(legacyJson)
        assertTrue(shownChats().isEmpty())
        assertNull(NotificationPrefsStore(app).getChatDedupState().baselineSeq)

        // Server upgrades to seq-capable with 2 existing unread -> silent baseline (0 burst).
        val up1 = replyObj("OldBot", chA, at = 1_000L, text = "旧").put("seq", 10L)
        val up2 = replyObj("NewBot", chB, at = 3_000L, text = "既にある未読").put("seq", 11L)
        processRawJson(buildSeqSummary(listOf(up1, up2), serverSeq = 11L, serverTime = 3_000L))
        assertTrue("Upgrade from legacy server to seq server must not burst", shownChats().isEmpty())
        assertEquals(11L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)

        // New reply after upgrade (seq=12) notifies!
        val chC = "c".repeat(32)
        val fresh = replyObj("FreshBot", chC, at = 4_000L, text = "昇格後の新着").put("seq", 12L)
        processRawJson(buildSeqSummary(listOf(up1, up2, fresh), serverSeq = 12L, serverTime = 4_000L))
        assertEquals(setOf("chat:$chC"), shownChats().keys)

        // Server ledger wiped (serverSeq drops to 1 < baselineSeq 11) -> cancels stale posted, 0 burst.
        val afterWipe1 = replyObj("WipeBot", chA, at = 5_000L, text = "初期化後1").put("seq", 1L)
        processRawJson(buildSeqSummary(listOf(afterWipe1), serverSeq = 1L, serverTime = 5_000L))
        assertTrue("Data wipe must cancel stale alerts and not burst", shownChats().isEmpty())
        assertEquals(1L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)

        // Next reply after wipe (seq=2) notifies normally!
        val afterWipe2 = replyObj("WipeBot2", chB, at = 5_100L, text = "初期化後2").put("seq", 2L)
        processRawJson(buildSeqSummary(listOf(afterWipe1, afterWipe2), serverSeq = 2L, serverTime = 5_100L))
        assertEquals(setOf("chat:$chB"), shownChats().keys)

        // clearChatDedupState clears baselineSeq and notifiedSeq too.
        NotificationPrefsStore(app).clearChatDedupState(sync = true)
        val cleared = NotificationPrefsStore(app).getChatDedupState()
        assertNull(cleared.baselineSeq)
        assertTrue(cleared.notifiedSeq.isEmpty())
    }

    @Test
    fun r6P2_1ReadThenClockRollbackReply2NotifiesOnceAndClearsOnRead() {
        // Reply 1 (seq=1) -> read (totalUnread=0, serverSeq=1) -> clock -60m -> Reply 2 (seq=2) notifies once -> read clears it.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 0L, serverTime = 3_600_000L))
        val reply1 = replyObj("InboxBot", chA, at = 3_600_100L, text = "返信1").put("seq", 1L)
        processRawJson(buildSeqSummary(listOf(reply1), serverSeq = 1L, serverTime = 3_600_100L))
        assertEquals(setOf("chat:$chA"), shownChats().keys)

        // Read 5m later -> clears notification.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 1L, serverTime = 3_900_000L))
        assertTrue(shownChats().isEmpty())

        // Clock rolls back 60m; server reports Reply 2 (seq=2, at earlier than readAt).
        val reply2 = replyObj("InboxBot", chA, at = 3_600_101L, text = "戻し後の返信2").put("seq", 2L)
        processRawJson(buildSeqSummary(listOf(reply2), serverSeq = 2L, serverTime = 300_000L))
        val notif = shownChat(chA)
        assertNotNull("Reply 2 after read + clock rollback must notify", notif)
        assertEquals("戻し後の返信2", notif!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())

        // Re-reading clears notification.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 2L, serverTime = 301_000L))
        assertTrue("Re-reading Reply 2 must cancel notification", shownChats().isEmpty())
    }

    @Test
    fun r6P3_1BaselineZeroNotified20ThenServerWipeRecoversOnNewReplies() {
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 0L, serverTime = 1_000L))
        assertEquals(0L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)

        for (s in 1L..20L) {
            val r = replyObj("Forge", chA, at = 1_000L + s * 100L, text = "返信$s").put("seq", s)
            processRawJson(buildSeqSummary(listOf(r), serverSeq = s, serverTime = 1_000L + s * 100L))
        }
        assertNotNull(shownChat(chA))
        assertEquals(0L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)
        assertEquals(20L, NotificationPrefsStore(app).getChatDedupState().notifiedSeq[chA])

        // Server ledger wiped -> serverSeq=1 (< prevNotifiedMax=20): cancels stale alert, re-baselines at 1.
        val wipe1 = replyObj("Forge", chA, at = 5_000L, text = "初期化後1").put("seq", 1L)
        processRawJson(buildSeqSummary(listOf(wipe1), serverSeq = 1L, serverTime = 5_000L))
        assertTrue(shownChats().isEmpty())
        assertEquals(1L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)
        assertTrue(NotificationPrefsStore(app).getChatDedupState().notifiedSeq.isEmpty())

        // 2nd reply (seq=2) on the SAME channel notifies immediately!
        val wipe2 = replyObj("Forge", chA, at = 5_100L, text = "初期化後2").put("seq", 2L)
        processRawJson(buildSeqSummary(listOf(wipe2), serverSeq = 2L, serverTime = 5_100L))
        val notif = shownChat(chA)
        assertNotNull("Reply 2 after baseline=0 server wipe must notify", notif)
        assertEquals("初期化後2", notif!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
    }

    @Test
    fun r6P3_2CorruptLedgerOmittingServerSeqPreservesBaselineSeqAcrossBackupRestore() {
        val existing = (1..20).map { i ->
            replyObj("Bot$i", i.toString(16).padStart(32, '0'), at = 1_000L + i * 100L, text = "既存$i").put("seq", i.toLong())
        }
        // Baseline at serverSeq=20.
        processRawJson(buildSeqSummary(existing, serverSeq = 20L, serverTime = 5_000L))
        assertEquals(20L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)
        assertTrue(shownChats().isEmpty())

        // While server ledger is corrupt, /api/summary omits serverSeq.
        val corruptJson = summaryJson(chat = JSONObject().put("totalUnread", 0).put("latest", JSONObject.NULL))
        processRawJson(corruptJson, nowMs = 6_000L)
        assertEquals("Omitting serverSeq during corruption must preserve baselineSeq=20", 20L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)

        // Backup restored with the same 20 unread replies (serverSeq=20) -> 0 burst!
        processRawJson(buildSeqSummary(existing, serverSeq = 20L, serverTime = 7_000L))
        assertTrue("Restoring backup after corruption must NOT burst 20 old unread replies", shownChats().isEmpty())

        // Next genuinely new reply (seq=21) alerts immediately.
        val freshKey = "f".repeat(32)
        val fresh = replyObj("FreshBot", freshKey, at = 7_100L, text = "復旧後新着").put("seq", 21L)
        processRawJson(buildSeqSummary(existing + fresh, serverSeq = 21L, serverTime = 7_100L))
        assertEquals(setOf("chat:$freshKey"), shownChats().keys)
    }

    @Test
    fun r6P3_5SeqModeReenablingNotificationsRebaselinesWithoutBurstingOfflineReplies() {
        // Initial seq-mode baseline at serverSeq=1.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 1L, serverTime = 1_000L))
        assertEquals(1L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)

        // Turn notifications OFF.
        SwipedeckNotifications.applyNotificationsEnabled(app, false)

        // 8 new replies arrive while OFF (seq 2..9).
        val offlineReplies = (1..8).map { i ->
            replyObj("OfflineBot$i", i.toString(16).padStart(32, '0'), at = 2_000L + i * 100L, text = "オフ中$i").put("seq", 1L + i)
        }
        processRawJson(buildSeqSummary(offlineReplies, serverSeq = 9L, serverTime = 3_000L))
        assertTrue(shownChats().isEmpty())

        // Turn notifications ON -> first check must silently re-baseline at seq=9 with 0 notifications!
        SwipedeckNotifications.applyNotificationsEnabled(app, true)
        assertNull("Re-enabling must clear baselineSeq before next check", NotificationPrefsStore(app).getChatDedupState().baselineSeq)
        processRawJson(buildSeqSummary(offlineReplies, serverSeq = 9L, serverTime = 3_100L))
        assertTrue("Seq mode OFF->ON must NOT burst 8 offline replies", shownChats().isEmpty())
        assertEquals(9L, NotificationPrefsStore(app).getChatDedupState().baselineSeq)

        // Next single new reply (seq=10) notifies once.
        val freshKey = "f".repeat(32)
        val fresh = replyObj("FreshBot", freshKey, at = 3_200L, text = "復帰後1件目").put("seq", 10L)
        processRawJson(buildSeqSummary(offlineReplies + fresh, serverSeq = 10L, serverTime = 3_200L))
        assertEquals(setOf("chat:$freshKey"), shownChats().keys)
    }

    @Test
    fun r7P2_1LiveOffRestartPreservingUnmutedSeqKeepsMutedRepliesSilentInAndroidFlow() {
        // Baseline at serverSeq=0 -> OtherBot (seq=4) arrives while MutedB1..3 (seq 1..3) are suppressed by unmutedSeq=4.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 0L, serverTime = 1_000L))
        val otherReply = replyObj("OtherBot", chA, at = 2_000L, text = "other-unread").put("seq", 4L)
        processRawJson(buildSeqSummary(listOf(otherReply), serverSeq = 4L, serverTime = 2_000L))
        assertEquals(setOf("chat:$chA"), shownChats().keys)

        // After SWIPEDECK_LIVE=0 restart and returning to live=1, unmutedSeq stays 4 so /api/summary still returns only OtherBot.
        processRawJson(buildSeqSummary(listOf(otherReply), serverSeq = 4L, serverTime = 3_000L))
        assertEquals(setOf("chat:$chA"), shownChats().keys)
    }

    @Test
    fun r7P3_2OrphanOverflowNotificationWithoutPostedPrefsIsCancelledWhenComplete() {
        val ov = ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY
        val ovTag = "chat:$ov"
        // Baseline empty at serverSeq=0.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 0L, serverTime = 1_000L))

        // Overflow arrives (35 unread -> top 32 + 1 overflow notification).
        val burst = (1..35).map { i ->
            replyObj("Bot$i", i.toString(16).padStart(32, '0'), at = 2_000L + i * 10L, text = "返信$i").put("seq", i.toLong())
        }
        processRawJson(buildSeqSummary(burst, serverSeq = 35L, serverTime = 3_000L))
        assertNotNull("Overflow notification should be shown", shownChats()[ovTag])

        // Simulate crash right after OS notify before `posted` persisted OVERFLOW_CHANNEL_KEY.
        val prefs = NotificationPrefsStore(app)
        val state = prefs.getChatDedupState()
        prefs.saveChatDedupState(state.copy(posted = state.posted - ov), sync = true)
        assertFalse(ov in prefs.getChatDedupState().posted)

        // Next poll has complete=true (only 1 channel remains unread): orphan chat:__overflow__ MUST be cancelled while remaining channel stays.
        val remaining = burst.last()
        val remainingKey = remaining.getString("channelKey")
        processRawJson(buildSeqSummary(listOf(remaining), serverSeq = 35L, serverTime = 4_000L))
        assertNull("Orphan chat:__overflow__ must be cancelled once complete=true", shownChats()[ovTag])
        assertNotNull("Remaining unread channel notification must stay shown", shownChat(remainingKey))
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

    @Test
    fun aggregateOverflowAndMultiCardNotificationsUseOpenHookWithoutReloadingLoadedPage() {
        val serverOrigin = "https://deck.example.com:7443"
        ServerConfigStore(app).saveUrl(serverOrigin)
        val token = NotificationPrefsStore(app).getOrCreateTapToken()

        // 1) Post real overflow chat notification and 2-card decision notification to obtain real PendingIntents.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 0L, serverTime = 1_000L))
        val burst = (1..34).map { i ->
            replyObj("Bot$i", i.toString(16).padStart(32, '0'), at = 2_000L + i * 10L, text = "reply-$i").put("seq", i.toLong())
        }
        val twoCards = listOf(
            JSONObject().put("id", "inbox:c1").put("bot", "Forge").put("title", "Q1").put("ask", "A1"),
            JSONObject().put("id", "inbox:c2").put("bot", "Forge").put("title", "Q2").put("ask", "A2"),
        )
        val raw = JSONObject(buildSeqSummary(burst, serverSeq = 34L, serverTime = 3_000L))
            .put("pendingCount", 2)
            .put("topCards", JSONArray(twoCards))
            .put("pending", JSONObject().put("cards", JSONArray(twoCards)).put("complete", true))
            .toString()
        processRawJson(raw)

        val ovTag = "chat:${ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY}"
        val ovNotif = shownChats()[ovTag]
        assertNotNull("overflow chat notification must be posted", ovNotif)
        val decisionNotif = manager.activeNotifications.firstOrNull { it.id == SwipedeckNotifications.NOTIF_ID_DECISION }?.notification
        assertNotNull("multi-card decision notification must be posted", decisionNotif)

        val ovIntent = shadowOf(ovNotif!!.contentIntent).savedIntent
        val cardsIntent = shadowOf(decisionNotif!!.contentIntent).savedIntent
        assertEquals("chats", ovIntent.getStringExtra(OpenTarget.EXTRA_OPEN_TARGET))
        assertEquals("cards", cardsIntent.getStringExtra(OpenTarget.EXTRA_OPEN_TARGET))
        assertFalse(ovIntent.getBooleanExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, false))
        assertFalse(cardsIntent.getBooleanExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, false))

        // 2) Loaded new server: delivering real PendingIntent intents to MainActivity.onNewIntent never reloads.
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

        controller.newIntent(ovIntent)
        controller.newIntent(cardsIntent)
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals("new server must never call reload() for aggregate taps", 0, deck.reloadCount)
        assertTrue(deck.loadedUrls.isEmpty())
        assertEquals(2, deck.evaluatedScripts.size)
        assertTrue(deck.evaluatedScripts[0], deck.evaluatedScripts[0].contains("/?open=chats") && deck.evaluatedScripts[0].contains(",true)"))
        assertTrue(deck.evaluatedScripts[1], deck.evaluatedScripts[1].contains("/?open=cards") && deck.evaluatedScripts[1].contains(",true)"))
        assertTrue("tapToken must never leak into scripts", deck.evaluatedScripts.none { it.contains(token) })

        // 3) A warm tap never discards the current page even without the open hook.
        deck.evalResult = "false"
        controller.newIntent(ovIntent)
        controller.newIntent(cardsIntent)
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(0, deck.reloadCount)
        assertEquals(2, deck.evaluatedScripts.count { it.contains("__swipedeckRefresh") })
        assertTrue(deck.loadedUrls.isEmpty())

        // 4) Untrusted external intents for aggregate targets execute neither __swipedeckOpen nor reload().
        val scriptsBefore = deck.evaluatedScripts.size
        val reloadsBefore = deck.reloadCount
        deck.evalResult = "true"
        controller.newIntent(tapIntent("chats", withValidToken = false))
        controller.newIntent(tapIntent("cards", withValidToken = false))
        controller.newIntent(
            tapIntent("chats", withValidToken = false)
                .putExtra(OpenTarget.EXTRA_TAP_TOKEN, "f".repeat(64))
                .putExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, true),
        )
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals("untrusted aggregate intent must not invoke __swipedeckOpen", scriptsBefore, deck.evaluatedScripts.size)
        assertEquals("untrusted aggregate intent must not invoke reload()", reloadsBefore, deck.reloadCount)
        assertTrue(deck.loadedUrls.isEmpty())
    }

    @Test
    fun foregroundProbeRecoversOnceAndPreservesTheNotificationUntilPageSuccess() {
        val requests = java.util.concurrent.atomic.AtomicInteger()
        server.createContext("/api/health") { ex ->
            requests.incrementAndGet()
            val body = """{"ok":true}""".toByteArray()
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        ServerConfigStore(app).saveUrl(url)
        val controller = Robolectric.buildActivity(MainActivity::class.java, tapIntent("chat:My Bot:$chA")).setup()
        shadowOf(Looper.getMainLooper()).idle()
        controller.pause()
        val activity = controller.get()
        lateinit var deck: TrackingWebView
        activity.createDeckWebView(app, url) { TrackingWebView(it).also { view -> deck = view } }
        val client = deck.webViewClient
        client.onPageStarted(deck, "$url/", null)
        client.onReceivedError(deck, mainFrameRequest("$url/"), null)
        client.onPageFinished(deck, "$url/")
        assertEquals(0, requests.get())
        controller.resume()
        val main = shadowOf(Looper.getMainLooper())
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (deck.loadedUrls.size < 2 && System.nanoTime() < deadline) {
            Thread.sleep(10)
            main.idle()
        }
        assertEquals(1, requests.get())
        assertEquals(listOf(url, url), deck.loadedUrls)
        assertNotNull(activity.pendingOpenTarget)
        client.onPageStarted(deck, "$url/", null)
        client.onPageFinished(deck, "$url/")
        main.idle()
        assertNull(activity.pendingOpenTarget)
        assertEquals(1, deck.evaluatedScripts.count { it.contains("__swipedeckOpen") })
        controller.pause().stop().destroy()
    }

    @Test
    fun aggregateColdStartSurvivesHttp5xxAndDeliversOnceWithoutExtraReload() {
        val serverOrigin = "https://deck.example.com:7443"
        ServerConfigStore(app).saveUrl(serverOrigin)

        val controller = Robolectric.buildActivity(
            MainActivity::class.java,
            tapIntent("cards", withValidToken = true),
        ).create()
        val activity = controller.get()
        lateinit var deck: TrackingWebView
        activity.createDeckWebView(app, serverOrigin) { ctx ->
            TrackingWebView(ctx).also { deck = it }
        }
        val client = deck.webViewClient
        fun openCalls(): List<String> = deck.evaluatedScripts.filter { it.contains("__swipedeckOpen") }

        client.onReceivedHttpError(
            deck,
            mainFrameRequest("$serverOrigin/"),
            WebResourceResponse("text/plain", "utf-8", 502, "Bad Gateway", emptyMap(), null),
        )
        client.onPageStarted(deck, "$serverOrigin/", null)
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()
        assertNotNull("aggregate target must survive 502 error", activity.pendingOpenTarget)
        assertTrue(openCalls().isEmpty())

        client.onPageStarted(deck, "$serverOrigin/", null)
        client.onPageFinished(deck, "$serverOrigin/")
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(activity.pendingOpenTarget)
        assertEquals(1, openCalls().size)
        assertTrue(openCalls().single().contains("/?open=cards"))
        assertEquals(0, deck.reloadCount)
    }

    @Test
    fun unmuteDuringCorruptLedgerRecoveryDoesNotBurstAccumulatedRepliesAndAlertsNextNewReply() {
        // Initial baseline at seq=0; ActiveBotB gets seq=5 while MutedBotA's 4 chats (seq 1..4) are muted.
        processRawJson(buildSeqSummary(emptyList(), serverSeq = 0L, serverTime = 1_000L))
        val activeB = replyObj("ActiveBotB", chB, at = 2_000L, text = "active-b").put("seq", 5L)
        processRawJson(buildSeqSummary(listOf(activeB), serverSeq = 5L, serverTime = 2_000L))
        assertEquals(setOf("chat:$chB"), shownChats().keys)

        // Ledger becomes corrupt -> server omits serverSeq and returns 0 unread while user unmutes MutedBotA.
        val corruptSummary = summaryJson(chat = JSONObject().put("totalUnread", 0).put("latest", JSONObject.NULL))
        processRawJson(corruptSummary)
        assertTrue(shownChats().isEmpty())

        // Ledger recovers -> server reconciles unmutedSeq[MutedBotA] from MAX_SAFE_INTEGER to 5,
        // so /api/summary returns only ActiveBotB (seq=5) and 0 of MutedBotA's 4 muted chats.
        processRawJson(buildSeqSummary(listOf(activeB), serverSeq = 5L, serverTime = 4_000L))
        assertTrue("recovery must not alert MutedBotA or re-alert ActiveBotB", shownChats().isEmpty())

        // A single new reply to MutedBotA after recovery (seq=6) alerts once.
        val freshA = replyObj("MutedBotA", chA, at = 5_000L, text = "fresh-after-recovery").put("seq", 6L)
        processRawJson(buildSeqSummary(listOf(freshA, activeB), serverSeq = 6L, serverTime = 5_000L))
        assertEquals(setOf("chat:$chA"), shownChats().keys)
    }
}
