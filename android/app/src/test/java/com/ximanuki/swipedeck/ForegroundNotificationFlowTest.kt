package com.ximanuki.swipedeck

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Looper
import android.webkit.WebView
import androidx.core.app.NotificationManagerCompat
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

/**
 * End-to-end Robolectric verification of foreground suppression, foreground-return cleanup
 * (preserving live monitor notification 4102), lock-screen safety, DeckSnapshot backgrounding,
 * OFF->ON and OS-permission recovery re-baselining, and lock-screen privacy metadata.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ForegroundNotificationFlowTest {

    private lateinit var app: Application
    private lateinit var server: HttpServer
    private val url get() = "http://127.0.0.1:${server.address.port}"
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    private val chA = "a".repeat(32)
    private val chB = "b".repeat(32)

    @Volatile
    private var summaryBody: String = ""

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
        SwipedeckNotifications.resetTestHooks()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        summaryBody = summaryJson()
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
        ServerConfigStore(app).saveUrl(url)
        SwipedeckNotifications.applyNotificationsEnabled(app, true)
    }

    @After
    fun tearDown() {
        SwipedeckNotifications.resetTestHooks()
        server.stop(0)
    }

    private fun check() = SwipedeckNotifications.checkAndNotify(app, url)

    private fun cardObj(
        id: String,
        bot: String = "Forge",
        title: String = "Title $id",
        ask: String = "Secret ask $id",
        irreversible: Boolean = false,
    ): JSONObject = JSONObject()
        .put("id", id)
        .put("bot", bot)
        .put("title", title)
        .put("ask", ask)
        .put("irreversible", irreversible)

    private fun replyObj(agent: String, key: String, at: Long, seq: Long, text: String = "Reply $seq"): JSONObject =
        JSONObject().put("agent", agent).put("channelKey", key).put("at", at).put("seq", seq).put("text", text)

    private fun summaryJson(
        cards: List<JSONObject> = emptyList(),
        replies: List<JSONObject> = emptyList(),
        serverSeq: Long = replies.maxOfOrNull { it.optLong("seq", 0L) } ?: 0L,
        complete: Boolean = true,
    ): String {
        val newest = replies.maxByOrNull { it.optLong("seq", 0L) }
        val chat = JSONObject()
            .put("totalUnread", replies.size)
            .put("totalChannels", replies.size)
            .put("latest", newest ?: JSONObject.NULL)
            .put("channels", JSONArray(replies))
            .put("complete", true)
            .put("serverSeq", serverSeq)
        return JSONObject()
            .put("ok", true)
            .put("pendingCount", cards.size)
            .put("urgentCount", cards.count { it.optBoolean("irreversible", false) })
            .put("topCards", JSONArray(cards.take(5)))
            .put("pending", JSONObject().put("cards", JSONArray(cards)).put("complete", complete))
            .put("chat", chat)
            .put("serverTime", 10_000L)
            .toString()
    }

    private fun shownDecision(): Notification? =
        manager.activeNotifications.firstOrNull { it.id == SwipedeckNotifications.NOTIF_ID_DECISION }?.notification

    private fun shownChats(): Map<String?, Notification> =
        manager.activeNotifications
            .filter { it.id == SwipedeckNotifications.NOTIF_ID_CHAT }
            .associate { it.tag to it.notification }

    private fun shownLiveService(): Notification? =
        manager.activeNotifications.firstOrNull { it.id == SwipedeckNotifications.NOTIF_ID_LIVE_FOREGROUND }?.notification

    private fun postFakeLiveMonitorForegroundNotification() {
        val liveNotif = SwipedeckNotifications.buildLiveMonitorNotification(app, "接続中 — 確認待ちなし")
        NotificationManagerCompat.from(app).notify(SwipedeckNotifications.NOTIF_ID_LIVE_FOREGROUND, liveNotif)
    }

    @Test
    fun foregroundSuppressesPostingWhileAdvancingDedupAndBackgroundingDoesNotBurst() {
        // Initial empty baseline.
        check()

        // App is foreground and interactive.
        AppVisibility.resumed = true
        AppVisibility.screenStateOverride = { AppVisibility.ScreenState(interactive = true, keyguardLocked = false) }

        // New card and chat reply arrive while foreground -> dedup advances, NO OS alert posted.
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:fg1")),
            replies = listOf(replyObj("Forge", chA, at = 2_000L, seq = 1L)),
            serverSeq = 1L,
        )
        check()
        assertNull(shownDecision())
        assertTrue(shownChats().isEmpty())

        // User moves app to background -> repeated poll does NOT burst what arrived in foreground.
        SwipedeckNotifications.onAppBackgrounded(app, deckVisible = true)
        check()
        assertNull(shownDecision())
        assertTrue(shownChats().isEmpty())

        // Brand-new card and reply arriving AFTER backgrounding notify once with title-only privacy.
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:fg1"), cardObj("inbox:bg2", title = "Merge PR", ask = "SECRET_ASK")),
            replies = listOf(
                replyObj("Forge", chA, at = 2_000L, seq = 1L),
                replyObj("Nova", chB, at = 3_000L, seq = 2L, text = "Done"),
            ),
            serverSeq = 2L,
        )
        check()
        val decision = shownDecision()
        assertNotNull(decision)
        assertEquals("確認待ち 2 件", decision!!.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("Forge: Merge PR（ほか 1 件）", decision.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertFalse(decision.extras.getCharSequence(Notification.EXTRA_TEXT).toString().contains("SECRET_ASK"))
        assertEquals(Notification.VISIBILITY_PRIVATE, decision.visibility)
        assertNotNull(decision.publicVersion)
        assertEquals("確認待ち 2 件", decision.publicVersion.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertFalse(decision.publicVersion.extras.getCharSequence(Notification.EXTRA_TITLE).toString().contains("Merge PR"))
        assertEquals(setOf("chat:$chB"), shownChats().keys)
    }

    @Test
    fun periodicModeCommitsDeckSnapshotOnPausePreventingBurstAndStillNotifyingNewArrivals() {
        // Baseline empty while background.
        check()

        // User opens app (live monitor OFF): cards and replies arrive and render in WebView without checkAndNotify running.
        AppVisibility.resumed = true
        AppVisibility.screenStateOverride = { AppVisibility.ScreenState(interactive = true, keyguardLocked = false) }
        DeckSnapshot.reportCards("""{"ids":["inbox:seen1"],"complete":true}""")
        DeckSnapshot.reportReplies("""{"serverSeq":5,"channels":{"$chA":{"at":5000,"seq":5}}}""", nowMs = 6_000L)

        // User presses Home -> DeckSnapshot commits to prefs.
        SwipedeckNotifications.onAppBackgrounded(app, deckVisible = true)

        // Periodic worker wakes up -> seen card and reply do NOT burst.
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:seen1")),
            replies = listOf(replyObj("Forge", chA, at = 5_000L, seq = 5L)),
            serverSeq = 5L,
        )
        check()
        assertNull(shownDecision())
        assertTrue(shownChats().isEmpty())

        // A genuinely new card and reply arriving after pause notify immediately.
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:seen1"), cardObj("inbox:fresh2", title = "Fresh card")),
            replies = listOf(
                replyObj("Forge", chA, at = 5_000L, seq = 5L),
                replyObj("Nova", chB, at = 6_000L, seq = 6L, text = "After pause"),
            ),
            serverSeq = 6L,
        )
        check()
        assertNotNull(shownDecision())
        assertEquals(setOf("chat:$chB"), shownChats().keys)
    }

    @Test
    fun pauseFromSetupOrOfflineDoesNotMarkUnseenCards() {
        check()
        DeckSnapshot.reportCards("""{"ids":["inbox:unseen1"],"complete":true}""")
        SwipedeckNotifications.onAppBackgrounded(app, deckVisible = false)

        summaryBody = summaryJson(cards = listOf(cardObj("inbox:unseen1", title = "Must notify")))
        check()
        assertNotNull("Unseen card must notify when pausing from Setup/Offline", shownDecision())
    }

    @Test
    fun screenOffAllowsNotificationEvenBeforeOnPauseAndLockScreenWakeDoesNotCancelShownAlerts() {
        check()
        postFakeLiveMonitorForegroundNotification()

        // Screen turns off while resumed is still true (pre-onPause race window) -> MUST still notify.
        AppVisibility.resumed = true
        AppVisibility.screenStateOverride = { AppVisibility.ScreenState(interactive = false, keyguardLocked = true) }
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:lock1", title = "Urgent check")),
            replies = listOf(replyObj("Forge", chA, at = 2_000L, seq = 1L)),
            serverSeq = 1L,
        )
        check()
        assertNotNull("Screen-off must allow decision notification", shownDecision())
        assertNotNull("Screen-off must allow chat notification", shownChats()["chat:$chA"])

        // User wakes lock screen WITHOUT unlocking (interactive=true, keyguardLocked=true) -> MUST NOT cancel alerts!
        AppVisibility.screenStateOverride = { AppVisibility.ScreenState(interactive = true, keyguardLocked = true) }
        SwipedeckNotifications.onAppForegrounded(app)
        assertNotNull("Lock-screen wake must keep decision alert visible", shownDecision())
        assertNotNull("Lock-screen wake must keep chat alert visible", shownChats()["chat:$chA"])
        assertNotNull("Live monitor notification 4102 must stay alive", shownLiveService())

        // User unlocks -> onAppForegrounded cancels 4101 and 4103 tags, while strictly preserving 4102.
        AppVisibility.screenStateOverride = { AppVisibility.ScreenState(interactive = true, keyguardLocked = false) }
        SwipedeckNotifications.onAppForegrounded(app)
        assertNull("Unlocking to foreground must clear decision alert", shownDecision())
        assertTrue("Unlocking to foreground must clear all chat alerts", shownChats().isEmpty())
        assertNotNull("NOTIF_ID_LIVE_FOREGROUND (4102) must NEVER be cancelled", shownLiveService())
    }

    @Test
    fun mainActivityUnlockWindowFocusClearsAlertsPreserves4102AndDeliversNotificationTapTarget() {
        check()
        postFakeLiveMonitorForegroundNotification()
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:tap1", title = "Tap target")),
            replies = listOf(replyObj("Forge", chA, at = 2_000L, seq = 1L)),
            serverSeq = 1L,
        )
        check()
        assertNotNull(shownDecision())
        assertNotNull(shownChats()["chat:$chA"])

        // Resume while keyguard is still locked -> alerts stay until window gains unlocked focus.
        AppVisibility.screenStateOverride = { AppVisibility.ScreenState(interactive = true, keyguardLocked = true) }
        val tapIntent = Intent(app, MainActivity::class.java)
            .setAction(Intent.ACTION_MAIN)
            .putExtra(OpenTarget.EXTRA_OPEN_TARGET, "card:inbox:tap1")
            .putExtra(OpenTarget.EXTRA_TAP_TOKEN, NotificationPrefsStore(app).getOrCreateTapToken())
        val controller = Robolectric.buildActivity(MainActivity::class.java, tapIntent).create().start().resume()
        val main = controller.get()
        assertNotNull("Keyguard still locked during onResume -> alerts remain", shownDecision())
        assertNotNull("pendingOpenTarget must remain queued for delivery", main.pendingOpenTarget)

        // Unlock completes -> onWindowFocusChanged(true) clears 4101 & 4103, keeps 4102 and pendingOpenTarget.
        AppVisibility.screenStateOverride = { AppVisibility.ScreenState(interactive = true, keyguardLocked = false) }
        main.onWindowFocusChanged(true)
        assertNull(shownDecision())
        assertTrue(shownChats().isEmpty())
        assertNotNull("4102 must survive onWindowFocusChanged(true)", shownLiveService())
        assertEquals(OpenTarget.Card("inbox:tap1"), main.pendingOpenTarget?.target)

        // Deck finishes loading -> delivers deep-link via __swipedeckOpen cleanly.
        val scripts = mutableListOf<String>()
        val targetOrigin = this.url
        val deck = object : WebView(main) {
            override fun getUrl(): String = "$targetOrigin/"
            override fun evaluateJavascript(script: String, resultCallback: android.webkit.ValueCallback<String>?) {
                scripts += script
                resultCallback?.onReceiveValue("true")
            }
        }
        main.createDeckWebView(main, targetOrigin) { deck }
        main.onMainFramePageFinished(deck, "$targetOrigin/", succeeded = true)
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(main.pendingOpenTarget)
        assertTrue(scripts.any { it.contains("__swipedeckOpen") && it.contains("inbox%3Atap1") })
    }

    @Test
    fun serverSwitchSilentlyBaselinesExistingCardsThenNotifiesNewCards() {
        val prefs = NotificationPrefsStore(app)
        check()
        assertFalse(prefs.isCardsNeedRebaseline())
        val urlB = "http://localhost:${server.address.port}"
        ServerConfigStore(app).saveUrl(urlB)
        SwipedeckNotifications.onServerUrlChanged(app)
        val existing = listOf(cardObj("inbox:b1"), cardObj("inbox:b2"))
        summaryBody = summaryJson(cards = existing)
        assertTrue(SwipedeckNotifications.checkAndNotify(app, urlB) is SummaryFetchResult.Success)
        assertNull("Existing cards on B must not alert", shownDecision())
        assertEquals(setOf("inbox:b1", "inbox:b2"), prefs.getNotifiedCardIds())
        assertFalse(prefs.isCardsNeedRebaseline())

        summaryBody = summaryJson(cards = existing + cardObj("inbox:b3", title = "Fresh on B"))
        SwipedeckNotifications.checkAndNotify(app, urlB)
        assertTrue(shownDecision()!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString().contains("Fresh on B"))
    }

    @Test
    fun serverSwitchPreservesPendingRebaselineAfterReenable() {
        val prefs = NotificationPrefsStore(app)
        check()
        SwipedeckNotifications.applyNotificationsEnabled(app, false)
        SwipedeckNotifications.applyNotificationsEnabled(app, true)
        assertTrue(prefs.isCardsNeedRebaseline())
        ServerConfigStore(app).saveUrl("http://localhost:${server.address.port}")
        SwipedeckNotifications.onServerUrlChanged(app)
        assertTrue(prefs.isCardsNeedRebaseline())
    }

    @Test
    fun truncatedDeckDoesNotForgetPendingCardsOnPause() {
        val prefs = NotificationPrefsStore(app)
        val ids = (1..250).map { "inbox:n$it" }
        summaryBody = summaryJson(cards = ids.map { cardObj(it) })
        check()
        assertEquals(ids.toSet(), prefs.getNotifiedCardIds())
        fun pauseWith(visible: List<String>) {
            SwipedeckNotifications.onAppForegrounded(app)
            DeckSnapshot.reportCards(JSONObject().put("ids", JSONArray(visible)).put("complete", true).toString())
            SwipedeckNotifications.onAppBackgrounded(app, deckVisible = true)
        }
        pauseWith(ids)
        assertEquals(ids.toSet(), prefs.getNotifiedCardIds())
        check()
        assertNull(shownDecision())

        // A new ID can be displayed before the next poll. Remember it and the unseen tail.
        val updated = listOf("inbox:seen") + ids
        pauseWith(updated)
        assertEquals(updated.toSet(), prefs.getNotifiedCardIds())
        summaryBody = summaryJson(cards = updated.map { cardObj(it) })
        check()
        assertNull(shownDecision())
    }

    @Test
    fun offToOnRebaselinesBothCardsAndChatWithZeroBurstAndSlowFetchDisableReturnsFast() {
        // Baseline empty, then turn OFF.
        check()
        SwipedeckNotifications.applyNotificationsEnabled(app, false)

        // Cards and replies accumulate while OFF.
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:off1"), cardObj("inbox:off2")),
            replies = listOf(replyObj("Forge", chA, at = 2_000L, seq = 3L)),
            serverSeq = 3L,
        )

        // Turn ON -> first check silently baselines BOTH cards and chat (0 burst).
        SwipedeckNotifications.applyNotificationsEnabled(app, true)
        check()
        assertNull("Offline cards must not burst on OFF->ON", shownDecision())
        assertTrue("Offline replies must not burst on OFF->ON", shownChats().isEmpty())

        // Subsequent new card and reply notify normally.
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:off1"), cardObj("inbox:off2"), cardObj("inbox:after1", title = "After on")),
            replies = listOf(
                replyObj("Forge", chA, at = 2_000L, seq = 3L),
                replyObj("Nova", chB, at = 4_000L, seq = 4L),
            ),
            serverSeq = 4L,
        )
        check()
        assertNotNull(shownDecision())
        assertEquals(setOf("chat:$chB"), shownChats().keys)

        // Slow fetch in flight -> disabling from UI returns in <200ms and discards late response.
        val started = CountDownLatch(1)
        fetchStartedLatch = started
        summaryDelayMs = 2_500L
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:slow1", title = "Slow")),
            replies = listOf(replyObj("SlowBot", "c".repeat(32), at = 9_000L, seq = 9L)),
            serverSeq = 9L,
        )
        val executor = Executors.newSingleThreadExecutor()
        try {
            val future = executor.submit<SummaryFetchResult> { check() }
            assertTrue(started.await(5, TimeUnit.SECONDS))

            val t0 = System.nanoTime()
            SwipedeckNotifications.applyNotificationsEnabled(app, false)
            val elapsedMs = (System.nanoTime() - t0) / 1_000_000L
            assertTrue("Disable took ${elapsedMs}ms (must be < 200ms)", elapsedMs < 200L)
            assertNull(shownDecision())
            assertTrue(shownChats().isEmpty())

            future.get(10, TimeUnit.SECONDS)
            assertNull("Late response after disable must not post decision", shownDecision())
            assertTrue("Late response after disable must not post chat", shownChats().isEmpty())
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun osNotificationSettingsOffToOnRecoveryRebaselinesWithoutBurstingOfflineUnread() {
        verifyPermissionRecovery(resultBeforeResume = false)
    }

    @Test
    fun permissionResultBeforeResumeRebaselinesCardsAndReplies() {
        verifyPermissionRecovery(resultBeforeResume = true)
    }

    private fun verifyPermissionRecovery(resultBeforeResume: Boolean) {
        // Start with notifications ON and effective OS permission granted -> baseline empty.
        check()

        // User turns OFF notifications in Android OS settings (in-app preference remains true).
        SwipedeckNotifications.osNotificationsEnabledProvider = { false }
        SwipedeckNotifications.onAppForegrounded(app)
        SwipedeckNotifications.onAppBackgrounded(app, deckVisible = false)

        // While OS notifications are OFF, NO background check runs and unread cards + replies accumulate.
        summaryBody = summaryJson(
            cards = listOf(cardObj("inbox:osOff1", title = "Offline card 1"), cardObj("inbox:osOff2", title = "Offline card 2")),
            replies = listOf(replyObj("Forge", chA, at = 5_000L, seq = 10L, text = "Offline reply")),
            serverSeq = 10L,
        )

        // Whichever callback sees the grant first must handle the transition exactly once.
        SwipedeckNotifications.osNotificationsEnabledProvider = { true }
        if (resultBeforeResume) {
            SwipedeckNotifications.applyNotificationsEnabled(app, true)
            val prefs = NotificationPrefsStore(app)
            assertTrue(prefs.isCardsNeedRebaseline())
            assertNull(prefs.getChatDedupState().baselineSeq)
            assertEquals(true, prefs.getLastEffectivePermission())
        }
        val recovered = SwipedeckNotifications.onAppForegrounded(app)
        assertEquals(!resultBeforeResume, recovered)
        SwipedeckNotifications.onAppBackgrounded(app, deckVisible = false)

        // Next check baselines silently -> ZERO burst of accumulated offline cards or replies!
        check()
        assertNull("Accumulated offline cards must not burst after OS permission recovery", shownDecision())
        assertTrue("Accumulated offline replies must not burst after OS permission recovery", shownChats().isEmpty())

        // A genuinely new card and reply arriving AFTER recovery notify normally.
        summaryBody = summaryJson(
            cards = listOf(
                cardObj("inbox:osOff1", title = "Offline card 1"),
                cardObj("inbox:osOff2", title = "Offline card 2"),
                cardObj("inbox:osFresh3", title = "Fresh after recovery"),
            ),
            replies = listOf(
                replyObj("Forge", chA, at = 5_000L, seq = 10L, text = "Offline reply"),
                replyObj("Nova", chB, at = 6_000L, seq = 11L, text = "Fresh reply"),
            ),
            serverSeq = 11L,
        )
        check()
        val decision = shownDecision()
        assertNotNull("Fresh card after OS permission recovery must notify", decision)
        assertTrue(decision!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString().contains("Fresh after recovery"))
        assertEquals(setOf("chat:$chB"), shownChats().keys)
    }
}
