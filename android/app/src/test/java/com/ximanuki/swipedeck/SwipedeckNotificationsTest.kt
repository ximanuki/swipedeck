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
        DeckSnapshot.clear()
    }

    private fun forgetChatState() {
        app.getSharedPreferences("swipedeck_notification_prefs", Context.MODE_PRIVATE).edit()
            .remove("chat_notified_at").remove("chat_baseline_at").commit()
    }

    private fun background(deckOnScreen: Boolean = false) =
        SwipedeckNotifications.onAppBackgrounded(app, deckOnScreen)

    /** What the page reported while the deck was on screen. */
    private fun pageShows(cardIds: List<String> = emptyList(), replyAt: Long? = null) {
        DeckSnapshot.reportCards(cardIds.joinToString(",", "[", "]") { "\"$it\"" })
        DeckSnapshot.reportReplies(if (replyAt == null) "{}" else """{"$key":$replyAt}""")
    }

    @After
    fun tearDown() {
        AppVisibility.foreground = false
        DeckSnapshot.clear()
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
    fun whatWasOnScreenWhenLeavingIsNotAnnounced() {
        AppVisibility.foreground = true
        pageShows(listOf("inbox:abc", "orca:Forge:12"), replyAt = 1_000L)
        background(deckOnScreen = true)
        assertFalse(AppVisibility.foreground)

        process(summary(cardIds = listOf("inbox:abc", "orca:Forge:12"), chatAt = 1_000L))
        assertNull(decision())
        assertNull(chat())
    }

    /** Regression: these used to be marked by a summary fetched after leaving, and never announced. */
    @Test
    fun aQuestionArrivingAfterLeavingIsAnnouncedByTheFirstCheck() {
        pageShows(listOf("inbox:abc"))
        background(deckOnScreen = true)

        process(summary(cardIds = listOf("inbox:abc", "orca:Forge:13")))
        assertEquals("card:orca:Forge:13", tapIntent(decision()!!).getStringExtra(OpenTarget.EXTRA_OPEN_TARGET))
        assertEquals(setOf("orca:Forge:13"), prefs.getPostedDecisionCardIds())
    }

    @Test
    fun aReplyArrivingAfterLeavingIsAnnouncedByTheFirstCheck() {
        pageShows(replyAt = 1_000L)
        background(deckOnScreen = true)

        process(summary(chatAt = 1_001L))
        assertNotNull(chat())
    }

    @Test
    fun whatThePageLoadsAfterLeavingDoesNotCountAsSeen() {
        pageShows(listOf("inbox:abc"), replyAt = 1_000L)
        background(deckOnScreen = true)
        pageShows(listOf("inbox:abc", "inbox:def"), replyAt = 2_000L)

        process(summary(cardIds = listOf("inbox:abc", "inbox:def"), chatAt = 2_000L))
        assertEquals(setOf("inbox:def"), prefs.getPostedDecisionCardIds())
        assertNotNull(chat())
    }

    @Test
    fun nothingIsMarkedBeforeThePageHasReported() {
        background(deckOnScreen = true)
        process(summary(cardIds = listOf("inbox:abc"), chatAt = 1_000L))
        assertNotNull(decision())
        assertNotNull(chat())
    }

    @Test
    fun nothingIsMarkedWhenTheDeckWasNotOnScreen() {
        pageShows(listOf("inbox:abc"), replyAt = 1_000L)
        background(deckOnScreen = false)
        assertEquals(emptySet<String>(), prefs.getNotifiedCardIds())
        assertEquals(ChatDedupState(), prefs.getChatDedupState())
    }

    @Test
    fun nothingIsMarkedWithTheLiveMonitorOn() {
        prefs.setLiveMonitorEnabled(true)
        pageShows(listOf("inbox:abc"), replyAt = 1_000L)
        background(deckOnScreen = true)
        assertEquals(emptySet<String>(), prefs.getNotifiedCardIds())
        assertEquals(ChatDedupState(), prefs.getChatDedupState())
    }

    @Test
    fun nothingIsMarkedWithNotificationsOff() {
        prefs.setNotificationsEnabled(false)
        pageShows(listOf("inbox:abc"), replyAt = 1_000L)
        background(deckOnScreen = true)
        assertEquals(emptySet<String>(), prefs.getNotifiedCardIds())
        assertEquals(ChatDedupState(), prefs.getChatDedupState())
    }

    @Test
    fun leavingBeforeTheFirstChatCheckTakesTheBaselineFromThePage() {
        forgetChatState()
        pageShows(replyAt = 1_000L)
        background(deckOnScreen = true)
        assertEquals(1_000L, prefs.getChatDedupState().baselineAt)
        process(summary(chatAt = 2_000L))
        assertNotNull(chat())
    }

    @Test
    fun leavingWithNothingUnreadBeforeTheFirstChatCheckAnnouncesTheNextReply() {
        forgetChatState()
        pageShows()
        background(deckOnScreen = true)
        process(summary(chatAt = 1_000L))
        assertNotNull(chat())
    }

    @Test
    fun theFrontOfALongQueueStaysMarked() {
        pageShows((1..300).map { "inbox:q$it" })
        background(deckOnScreen = true)
        assertEquals(
            (1..NotificationPrefsStore.MAX_NOTIFIED_IDS).mapTo(HashSet()) { "inbox:q$it" },
            prefs.getSeenCardIds(),
        )
    }

    private fun queue(range: IntRange) = range.map { "inbox:q$it" }

    /** Regression: the check after leaving used to drop the marks of everything behind the top 5. */
    @Test
    fun aSeenQuestionFromBehindTheTopFiveIsNotAnnouncedWhenItMovesUp() {
        pageShows(queue(1..8))
        background(deckOnScreen = true)

        process(summary(cardIds = queue(1..5), pendingCount = 8))
        process(summary(cardIds = queue(2..6), pendingCount = 7))
        process(summary(cardIds = queue(4..8), pendingCount = 5))
        assertNull(decision())
    }

    @Test
    fun aSeenQuestionPushedOutOfTheTopFiveIsNotAnnouncedWhenItComesBack() {
        pageShows(queue(1..5))
        background(deckOnScreen = true)

        process(summary(cardIds = listOf("inbox:new") + queue(1..4), pendingCount = 6))
        assertEquals(setOf("inbox:new"), prefs.getPostedDecisionCardIds())
        manager.cancel(SwipedeckNotifications.NOTIF_ID_DECISION)

        process(summary(cardIds = queue(1..5)))
        assertNull(decision())
    }

    @Test
    fun anUnseenQuestionMovingUpIsStillAnnounced() {
        pageShows(queue(1..6))
        background(deckOnScreen = true)

        process(summary(cardIds = queue(3..7), pendingCount = 5))
        assertEquals(setOf("inbox:q7"), prefs.getPostedDecisionCardIds())
    }

    @Test
    fun aSeenIdIsForgottenOnceTheWholeQueueNoLongerHasIt() {
        pageShows(queue(1..2))
        background(deckOnScreen = true)

        process(summary(cardIds = queue(2..2)))
        assertEquals(setOf("inbox:q2"), prefs.getSeenCardIds())
        // The same id asked again later is a new question.
        process(summary(cardIds = queue(1..2)))
        assertEquals(setOf("inbox:q1"), prefs.getPostedDecisionCardIds())
    }

    @Test
    fun anEmptyQueueForgetsEverySeenId() {
        pageShows(queue(1..8))
        background(deckOnScreen = true)
        process(summary())
        assertEquals(emptySet<String>(), prefs.getSeenCardIds())
    }

    @Test
    fun theNextReportReplacesTheSeenIds() {
        pageShows(queue(1..8))
        background(deckOnScreen = true)
        pageShows(queue(7..8))
        background(deckOnScreen = true)
        assertEquals(queue(7..8).toSet(), prefs.getSeenCardIds())
    }

    @Test
    fun withTheLiveMonitorOnASeenQuestionFromBehindTheTopFiveIsNotAnnounced() {
        prefs.setLiveMonitorEnabled(true)
        pageShows(queue(1..8))
        AppVisibility.foreground = true
        process(summary(cardIds = queue(1..5), pendingCount = 8))
        background(deckOnScreen = true)

        process(summary(cardIds = queue(2..6), pendingCount = 7))
        assertNull(decision())
    }

    @Test
    fun repliesMarkedOverSeveralVisitsStayBounded() {
        fun keys(range: IntRange) = range.associate { "%032x".format(it) to it.toLong() }
        prefs.saveChatDedupState(ChatDedupState(notifiedAt = keys(1..150)))
        DeckSnapshot.reportReplies(org.json.JSONObject(keys(151..300)).toString())
        background(deckOnScreen = true)
        assertEquals(keys(101..300), prefs.getChatDedupState().notifiedAt)
    }

    @Test
    fun aReplyTimeFromTheFarFutureDoesNotSilenceTheChannel() {
        pageShows(replyAt = Long.MAX_VALUE)
        background(deckOnScreen = true)
        process(summary(chatAt = 1_000L))
        assertNotNull(chat())
    }

    private fun assertNothingRemembered() {
        assertNull(DeckSnapshot.cardIds)
        assertNull(DeckSnapshot.replies)
        assertEquals(emptySet<String>(), prefs.getSeenCardIds())
    }

    @Test
    fun switchingServersForgetsWhatThePreviousOneShowed() {
        pageShows(listOf("orca:Forge:12"), replyAt = 1_000L)
        background(deckOnScreen = true)
        ServerConfigStore(app).saveUrl("https://other.example.ts.net:7443")
        assertNothingRemembered()

        // Leaving before the new page has reported marks nothing, so the same id is announced.
        background(deckOnScreen = true)
        process(summary(cardIds = listOf("orca:Forge:12")))
        assertEquals(setOf("orca:Forge:12"), prefs.getPostedDecisionCardIds())
    }

    @Test
    fun aRejectedServerUrlKeepsWhatWasSeen() {
        pageShows(listOf("inbox:abc"))
        background(deckOnScreen = true)
        ServerConfigStore(app).saveUrl("not a url")
        assertEquals(listOf("inbox:abc"), DeckSnapshot.cardIds)
        assertEquals(setOf("inbox:abc"), prefs.getSeenCardIds())
    }

    @Test
    fun clearingTheConnectionSettingsForgetsWhatWasSeen() {
        pageShows(listOf("inbox:abc"), replyAt = 1_000L)
        background(deckOnScreen = true)
        ServerConfigStore(app).clearUrl()
        assertNothingRemembered()
    }

    @Test
    fun turningTheSwitchOffForgetsWhatWasSeen() {
        pageShows(listOf("inbox:abc"), replyAt = 1_000L)
        background(deckOnScreen = true)
        prefs.setNotificationsEnabled(false)
        SwipedeckNotifications.syncBackgroundMonitoring(app)
        assertNothingRemembered()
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
