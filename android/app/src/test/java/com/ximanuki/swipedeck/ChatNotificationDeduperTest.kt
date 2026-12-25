package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatNotificationDeduperTest {

    private val keyA = "a".repeat(32)
    private val keyB = "b".repeat(32)

    private fun chat(
        key: String = keyA,
        at: Long = 1_000L,
        unread: Int = 1,
        text: String? = "マージしておきました",
        label: String? = "相談",
        agent: String = "Forge",
    ) = SummaryChat(
        totalUnread = unread,
        latest = SummaryChatReply(agent = agent, channelKey = key, channelLabel = label, text = text, at = at),
    )

    @Test
    fun sameReplyIsAnnouncedOnce() {
        val first = ChatNotificationDeduper.evaluate(chat(), ChatDedupState())
        val alert = first.alert
        assertNotNull(alert)
        assertEquals("Forge から返信", alert!!.title)
        assertEquals("マージしておきました", alert.body)
        assertEquals(OpenTarget.Chat("Forge", keyA), alert.target)
        assertEquals(keyA, alert.channelKey)

        val second = ChatNotificationDeduper.evaluate(chat(), first.state)
        assertNull(second.alert)
        assertFalse(second.shouldCancel)
    }

    @Test
    fun aNewerReplyInTheSameChannelIsAnnouncedAgain() {
        val first = ChatNotificationDeduper.evaluate(chat(at = 1_000L), ChatDedupState())
        val second = ChatNotificationDeduper.evaluate(chat(at = 2_000L, unread = 2), first.state)
        assertNotNull(second.alert)
        val third = ChatNotificationDeduper.evaluate(chat(at = 2_000L, unread = 2), second.state)
        assertNull(third.alert)
    }

    @Test
    fun noUnreadCancelsButRemembersWhatWasAnnounced() {
        val first = ChatNotificationDeduper.evaluate(chat(), ChatDedupState())
        val posted = first.state.copy(posted = ChatPosted(keyA, 1_000L))

        val read = ChatNotificationDeduper.evaluate(SummaryChat(totalUnread = 0, latest = null), posted)
        assertTrue(read.shouldCancel)
        assertNull(read.alert)
        assertNull(read.state.posted)

        val replay = ChatNotificationDeduper.evaluate(chat(), read.state)
        assertNull(replay.alert)
    }

    @Test
    fun serverWithoutChatBlockChangesNothing() {
        val state = ChatDedupState(mapOf(keyA to 500L), ChatPosted(keyA, 500L))
        val outcome = ChatNotificationDeduper.evaluate(null, state)
        assertNull(outcome.alert)
        assertFalse(outcome.shouldCancel)
        assertEquals(state, outcome.state)
    }

    @Test
    fun firstCheckOnlyRecordsABaselineForEveryChannel() {
        val first = ChatNotificationDeduper.evaluate(chat(keyA, at = 5_000L, unread = 2), ChatDedupState(baselineAt = null))
        assertNull(first.alert)
        assertFalse(first.shouldCancel)
        assertEquals(5_000L, first.state.baselineAt)

        // Older unread replies from before the baseline are never announced.
        assertNull(ChatNotificationDeduper.evaluate(chat(keyB, at = 4_000L), first.state).alert)
        // A newer reply after the baseline IS announced.
        assertNotNull(ChatNotificationDeduper.evaluate(chat(keyB, at = 6_000L), first.state).alert)
    }

    @Test
    fun firstCheckWithNothingUnreadStartsFromZero() {
        val first = ChatNotificationDeduper.evaluate(SummaryChat(0, null), ChatDedupState(baselineAt = null))
        assertEquals(0L, first.state.baselineAt)
        assertNotNull(ChatNotificationDeduper.evaluate(chat(), first.state).alert)
    }

    @Test
    fun readingOrMutingShownChannelCancelsItsNotificationWhileOlderUnreadRemains() {
        val state = ChatDedupState(mapOf(keyA to 1_000L, keyB to 9_000L), ChatPosted(keyB, 9_000L))
        val outcome = ChatNotificationDeduper.evaluate(chat(keyA, at = 1_000L), state)
        assertNull(outcome.alert)
        assertTrue(outcome.shouldCancel)
        assertNull(outcome.state.posted)
    }

    @Test
    fun botNameWithSpacesKeepsRawTargetAndTidiedTitle() {
        val alert = ChatNotificationDeduper.evaluate(chat(agent = "My  Bot"), ChatDedupState()).alert!!
        assertEquals(OpenTarget.Chat("My  Bot", keyA), alert.target)
        assertEquals("My Bot から返信", alert.title)
    }

    @Test
    fun showPreviewOffFallsBackToFixedCopyWithoutLeakingContent() {
        val outcome = ChatNotificationDeduper.evaluate(chat(text = null, label = null, agent = "My Bot"), ChatDedupState())
        val alert = outcome.alert!!
        assertEquals("My Bot から返信", alert.title)
        assertEquals("新しい返信が届きました", alert.body)
        assertEquals(OpenTarget.Chat("My Bot", keyA), alert.target)
    }

    @Test
    fun bodyFallsBackFromTextToChannelLabelToFixedText() {
        assertEquals("相談", ChatNotificationDeduper.evaluate(chat(text = null, label = "相談"), ChatDedupState()).alert!!.body)
        assertEquals("新しい返信が届きました", ChatNotificationDeduper.evaluate(chat(text = null, label = null), ChatDedupState()).alert!!.body)
    }

    @Test
    fun invalidChannelKeyIsIgnored() {
        assertNull(ChatNotificationDeduper.evaluate(chat(key = "../../etc"), ChatDedupState()).alert)
    }

    @Test
    fun trackedChannelsStayBounded() {
        val full = (1..ChatNotificationDeduper.MAX_TRACKED_CHANNELS).associate {
            it.toString(16).padStart(32, '0') to it.toLong()
        }
        val outcome = ChatNotificationDeduper.evaluate(chat(at = 1_000_000L), ChatDedupState(full))
        assertEquals(ChatNotificationDeduper.MAX_TRACKED_CHANNELS, outcome.state.notifiedAt.size)
        assertEquals(1_000_000L, outcome.state.notifiedAt[keyA])
        assertFalse(outcome.state.notifiedAt.containsKey("1".padStart(32, '0')))
    }

    @Test
    fun replyTextIsSingleLineAndClippedToEightyCodePoints() {
        val outcome = ChatNotificationDeduper.evaluate(chat(text = "一行目\n\n二行目 " + "🦆".repeat(200)), ChatDedupState())
        val body = outcome.alert!!.body
        assertTrue(body.startsWith("一行目 二行目 🦆"))
        assertTrue(body.endsWith("…"))
        assertEquals(80, body.codePointCount(0, body.length))
    }
}
