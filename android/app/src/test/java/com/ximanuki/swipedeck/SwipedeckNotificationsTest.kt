package com.ximanuki.swipedeck

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkManager
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf

/** #411: what reaches the notification shade for a given `/api/summary` result. */
@RunWith(RobolectricTestRunner::class)
class SwipedeckNotificationsTest {

    private val app = ApplicationProvider.getApplicationContext<Application>()
    private val manager = app.getSystemService(NotificationManager::class.java)
    private val prefs = NotificationPrefsStore(app)
    private val key = "0123456789abcdef0123456789abcdef"

    @Before
    fun setUp() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        // The App Startup provider does not run under Robolectric.
        runCatching { WorkManager.initialize(app, Configuration.Builder().build()) }
        prefs.setNotificationsEnabled(true)
        // The first chat check has already happened.
        prefs.saveChatDedupState(ChatDedupState())
        AppVisibility.foreground = false
    }

    private fun forgetChatState() {
        app.getSharedPreferences("swipedeck_notification_prefs", Context.MODE_PRIVATE).edit()
            .remove("chat_notified_at").remove("chat_baseline_at").commit()
    }

    private fun background(deckOnScreen: Boolean = false) =
        SwipedeckNotifications.onAppBackgrounded(app, deckOnScreen)

    private fun markSeenWorkIds() = WorkManager.getInstance(app)
        .getWorkInfosForUniqueWork(PendingCheckWorker.UNIQUE_MARK_SEEN_WORK).get()
        .mapTo(HashSet()) { it.id }

    /** WorkManager is a process-wide singleton, so compare against what earlier tests left behind. */
    private fun queuesMarkSeenCheck(deckOnScreen: Boolean): Boolean {
        val before = markSeenWorkIds()
        background(deckOnScreen)
        return (markSeenWorkIds() - before).isNotEmpty()
    }

    @After
    fun tearDown() {
        AppVisibility.foreground = false
    }

    private fun summary(
        cardIds: List<String> = emptyList(),
        chatAt: Long? = null,
        unread: Int = if (chatAt == null) 0 else 1,
        withChatBlock: Boolean = true,
        pendingCount: Int = cardIds.size,
    ): SummaryFetchResult.Success {
        val cards = cardIds.joinToString(",") {
            """{"id":"$it","source":"inbox","bot":"Forge","title":"本番に反映してよいですか","ask":"秘密の詳細な本文","irreversible":false}"""
        }
        val latest = chatAt?.let {
            """{"agent":"Relay","channelKey":"$key","channelLabel":"相談","text":"完了しました","at":$it}"""
        } ?: "null"
        val chat = if (withChatBlock) ""","chat":{"totalUnread":$unread,"latest":$latest}""" else ""
        val raw = """{"ok":true,"pendingCount":$pendingCount,"urgentCount":0,"topCards":[$cards]$chat}"""
        return SummaryFetchResult.Success(SummaryClient.parseSummaryJson(raw)!!, raw)
    }

    private fun process(result: SummaryFetchResult) =
        SwipedeckNotifications.processSummaryAndNotify(app, result)

    private fun shown(id: Int): Notification? = shadowOf(manager).getNotification(id)

    private fun decision() = shown(SwipedeckNotifications.NOTIF_ID_DECISION)
    private fun chat() = shown(SwipedeckNotifications.NOTIF_ID_CHAT)

    private fun tapIntent(notification: Notification): Intent =
        shadowOf(notification.contentIntent).savedIntent

    @Test
    fun chatChannelIsCreatedAndExistingChannelsAreUnchanged() {
        SwipedeckNotifications.ensureChannels(app)
        val chatChannel = manager.getNotificationChannel("swipedeck_chat")
        assertNotNull(chatChannel)
        assertEquals("エージェントからの返信", chatChannel.name.toString())
        assertEquals(NotificationManager.IMPORTANCE_DEFAULT, chatChannel.importance)
        assertFalse("icon number counts waiting questions only", chatChannel.canShowBadge())

        assertEquals(NotificationManager.IMPORTANCE_DEFAULT, manager.getNotificationChannel("swipedeck_pending").importance)
        assertEquals(NotificationManager.IMPORTANCE_HIGH, manager.getNotificationChannel("swipedeck_urgent").importance)
        assertEquals(NotificationManager.IMPORTANCE_LOW, manager.getNotificationChannel("swipedeck_live_status").importance)
        assertEquals(4, manager.notificationChannels.size)
    }

    @Test
    fun questionNotificationShowsTheTitleButNotTheQuestionBody() {
        process(summary(cardIds = listOf("inbox:abc")))
        val notification = decision()!!
        val extras = notification.extras
        assertEquals("Forge: 本番に反映してよいですか", extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        for (field in listOf(Notification.EXTRA_TITLE, Notification.EXTRA_TEXT, Notification.EXTRA_BIG_TEXT)) {
            assertFalse(field, extras.getCharSequence(field)?.contains("秘密の詳細な本文") == true)
        }
    }

    @Test
    fun severalQuestionsStillHideTheQuestionBody() {
        process(summary(cardIds = listOf("inbox:a", "inbox:b")))
        val text = decision()!!.extras.getCharSequence(Notification.EXTRA_TEXT).toString()
        assertEquals("Forge: 本番に反映してよいですか", text)
    }

    @Test
    fun tappingASingleQuestionTargetsThatCard() {
        process(summary(cardIds = listOf("orca:Forge:12")))
        val intent = tapIntent(decision()!!)
        assertEquals("card:orca:Forge:12", intent.getStringExtra(OpenTarget.EXTRA_OPEN_TARGET))
        assertFalse(intent.hasExtra(MainActivity.EXTRA_REFRESH_WEBVIEW))
        assertEquals(MainActivity::class.java.name, intent.component!!.className)
    }

    @Test
    fun tappingSeveralQuestionsOrAnUnknownIdOpensTheDeck() {
        process(summary(cardIds = listOf("inbox:a", "inbox:b")))
        var intent = tapIntent(decision()!!)
        assertNull(intent.getStringExtra(OpenTarget.EXTRA_OPEN_TARGET))
        assertTrue(intent.getBooleanExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, false))

        process(summary())
        process(summary(cardIds = listOf("189:legacy")))
        intent = tapIntent(decision()!!)
        assertNull(intent.getStringExtra(OpenTarget.EXTRA_OPEN_TARGET))
        assertTrue(intent.getBooleanExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, false))
    }

    @Test
    fun replyNotificationShowsSenderAndOpeningAndTargetsTheChat() {
        process(summary(chatAt = 1_000L))
        val notification = chat()!!
        assertEquals("swipedeck_chat", notification.channelId)
        assertEquals("Relay から返信", notification.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals("完了しました", notification.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertEquals("chat:Relay:$key", tapIntent(notification).getStringExtra(OpenTarget.EXTRA_OPEN_TARGET))
        assertNull(decision())
    }

    @Test
    fun replyNotificationHidesTheOpeningInItsPublicVersion() {
        process(summary(chatAt = 1_000L))
        val notification = chat()!!
        assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility)
        val public = notification.publicVersion!!
        assertEquals("Relay から返信", public.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertNull(public.extras.getCharSequence(Notification.EXTRA_TEXT))
        assertNull(public.extras.getCharSequence(Notification.EXTRA_BIG_TEXT))
        assertNull(public.extras.getCharSequence(Notification.EXTRA_SUB_TEXT))
    }

    @Test
    fun replyFromASenderTooLongForADeepLinkIsStillAnnounced() {
        val agent = "a".repeat(70)
        val raw = """{"ok":true,"pendingCount":0,"topCards":[],"chat":{"totalUnread":1,"latest":{"agent":"$agent","channelKey":"$key","text":"完了","at":1000}}}"""
        process(SummaryFetchResult.Success(SummaryClient.parseSummaryJson(raw)!!, raw))
        val intent = tapIntent(chat()!!)
        assertNull(intent.getStringExtra(OpenTarget.EXTRA_OPEN_TARGET))
        assertTrue(intent.getBooleanExtra(MainActivity.EXTRA_REFRESH_WEBVIEW, false))
        assertEquals(ChatPosted(key, 1_000L), prefs.getChatDedupState().posted)
    }

    @Test
    fun firstCheckAfterAnUpdateDoesNotAnnounceOldReplies() {
        forgetChatState()
        process(summary(chatAt = 1_000L))
        assertNull(chat())
        assertEquals(1_000L, prefs.getChatDedupState().baselineAt)
        process(summary(chatAt = 1_000L))
        assertNull(chat())
        process(summary(chatAt = 2_000L))
        assertNotNull(chat())
    }

    @Test
    fun firstReplyAfterAnEmptyFirstCheckIsAnnounced() {
        forgetChatState()
        process(summary(unread = 0))
        process(summary(chatAt = 1_000L))
        assertNotNull(chat())
    }

    @Test
    fun serverWithoutChatBlockOrAForegroundingDoesNotEstablishTheBaseline() {
        forgetChatState()
        process(summary(withChatBlock = false))
        SwipedeckNotifications.onAppForegrounded(app)
        background()
        assertNull(prefs.getChatDedupState().baselineAt)
    }

    @Test
    fun whatWasSeenOnScreenIsMarkedByTheCheckQueuedOnPause() {
        SwipedeckNotifications.processSummaryAndNotify(
            app, summary(cardIds = listOf("inbox:abc"), chatAt = 1_000L), markSeenOnly = true,
        )
        assertNull(decision())
        assertNull(chat())

        process(summary(cardIds = listOf("inbox:abc"), chatAt = 1_000L))
        assertNull(decision())
        assertNull(chat())

        process(summary(cardIds = listOf("inbox:abc", "inbox:def"), chatAt = 2_000L))
        assertNotNull(decision())
        assertNotNull(chat())
    }

    @Test
    fun leavingTheDeckQueuesTheMarkSeenCheck() {
        assertTrue(queuesMarkSeenCheck(deckOnScreen = true))
    }

    @Test
    fun noMarkSeenCheckWhenTheDeckWasNotOnScreen() {
        assertFalse(queuesMarkSeenCheck(deckOnScreen = false))
    }

    @Test
    fun noMarkSeenCheckWithTheLiveMonitorOn() {
        prefs.setLiveMonitorEnabled(true)
        assertFalse(queuesMarkSeenCheck(deckOnScreen = true))
    }

    @Test
    fun noMarkSeenCheckWithNotificationsOff() {
        prefs.setNotificationsEnabled(false)
        assertFalse(queuesMarkSeenCheck(deckOnScreen = true))
    }

    @Test
    fun aLateMarkSeenResultIsDropped() {
        assertTrue(PendingCheckWorker.isMarkSeenFresh(10_000L, 10_000L))
        assertTrue(PendingCheckWorker.isMarkSeenFresh(10_000L, 25_000L))
        assertFalse(PendingCheckWorker.isMarkSeenFresh(10_000L, 25_001L))
        // Elapsed time restarted: the device rebooted in between.
        assertFalse(PendingCheckWorker.isMarkSeenFresh(10_000L, 9_999L))
    }

    @Test
    fun replyIsAnnouncedOncePerTimestamp() {
        process(summary(chatAt = 1_000L))
        manager.cancel(SwipedeckNotifications.NOTIF_ID_CHAT)
        process(summary(chatAt = 1_000L))
        assertNull(chat())
        process(summary(chatAt = 2_000L))
        assertNotNull(chat())
    }

    @Test
    fun readingEverythingCancelsTheReplyNotification() {
        process(summary(chatAt = 1_000L))
        assertNotNull(chat())
        process(summary(unread = 0))
        assertNull(chat())
        assertNull(prefs.getChatDedupState().posted)
    }

    @Test
    fun oldServerWithoutChatBlockDoesNothingForChat() {
        process(summary(withChatBlock = false))
        assertNull(chat())
        assertEquals(ChatDedupState(), prefs.getChatDedupState())
        assertNull(decision())
    }

    @Test
    fun foregroundPostsNothingButAdvancesBothDedupeStates() {
        AppVisibility.foreground = true
        process(summary(cardIds = listOf("inbox:abc"), chatAt = 1_000L))
        assertNull(decision())
        assertNull(chat())
        assertEquals(setOf("inbox:abc"), prefs.getNotifiedCardIds())
        assertEquals(mapOf(key to 1_000L), prefs.getChatDedupState().notifiedAt)
        assertNull(prefs.getChatDedupState().posted)

        // What was seen on screen is not announced after leaving the app.
        background()
        process(summary(cardIds = listOf("inbox:abc"), chatAt = 1_000L))
        assertNull(decision())
        assertNull(chat())

        // Something newer is.
        process(summary(cardIds = listOf("inbox:abc", "inbox:def"), chatAt = 2_000L))
        assertNotNull(decision())
        assertNotNull(chat())
    }

    @Test
    fun comingToTheForegroundCancelsShownQuestionAndReplyNotifications() {
        process(summary(cardIds = listOf("inbox:abc"), chatAt = 1_000L))
        assertNotNull(decision())
        assertNotNull(chat())

        SwipedeckNotifications.onAppForegrounded(app)
        assertTrue(AppVisibility.foreground)
        assertNull(decision())
        assertNull(chat())
        assertEquals(emptySet<String>(), prefs.getPostedDecisionCardIds())
        assertNull(prefs.getChatDedupState().posted)
    }

    @Test
    fun cardAnsweredElsewhereCancelsItsNotification() {
        process(summary(cardIds = listOf("inbox:old")))
        SwipedeckNotifications.onAppForegrounded(app)
        background()
        process(summary(cardIds = listOf("inbox:old", "inbox:new")))
        assertNotNull(decision())
        assertEquals(setOf("inbox:new"), prefs.getPostedDecisionCardIds())

        process(summary(cardIds = listOf("inbox:old")))
        assertNull(decision())
    }

    @Test
    fun cardThatOnlyFellOutOfTheTopListKeepsItsNotification() {
        process(summary(cardIds = listOf("inbox:abc")))
        process(summary(cardIds = emptyList(), pendingCount = 8))
        assertNotNull(decision())
    }

    @Test
    fun disabledNotificationsPostNothing() {
        prefs.setNotificationsEnabled(false)
        process(summary(cardIds = listOf("inbox:abc"), chatAt = 1_000L))
        assertNull(decision())
        assertNull(chat())
    }

    @Test
    fun turningTheSwitchOffCancelsTheReplyNotification() {
        process(summary(chatAt = 1_000L))
        assertNotNull(chat())
        prefs.setNotificationsEnabled(false)
        SwipedeckNotifications.syncBackgroundMonitoring(app)
        assertNull(chat())
    }
}
