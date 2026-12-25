package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatNotificationDeduperTest {

    private val keyA = "a".repeat(32)
    private val keyB = "b".repeat(32)
    private val keyC = "c".repeat(32)

    private fun reply(
        key: String = keyA,
        at: Long = 1_000L,
        text: String? = "マージしておきました",
        label: String? = "相談",
        agent: String = "Forge",
    ) = SummaryChatReply(agent = agent, channelKey = key, channelLabel = label, text = text, at = at)

    private fun chat(
        items: List<SummaryChatReply>,
        unread: Int = items.size,
        complete: Boolean = true,
        legacyOnlyLatest: Boolean = false,
    ) = SummaryChat(
        totalUnread = unread,
        latest = items.maxByOrNull { it.at },
        channels = if (legacyOnlyLatest) null else items,
        complete = if (legacyOnlyLatest) false else complete,
    )

    @Test
    fun sameReplyIsAnnouncedOnce() {
        val first = ChatNotificationDeduper.evaluate(chat(listOf(reply())), ChatDedupState())
        assertEquals(1, first.alerts.size)
        val alert = first.alerts.single()
        assertEquals("Forge から返信", alert.title)
        assertEquals("マージしておきました", alert.body)
        assertEquals(OpenTarget.Chat("Forge", keyA), alert.target)
        assertEquals(keyA, alert.channelKey)

        val second = ChatNotificationDeduper.evaluate(chat(listOf(reply())), first.state)
        assertTrue(second.alerts.isEmpty())
        assertFalse(second.cancelAll)
        assertTrue(second.cancelChannelKeys.isEmpty())
    }

    @Test
    fun multipleBotsAndChannelsInSamePollAreAllAnnouncedWithoutDroppingOlderOne() {
        val rA = reply(key = keyA, at = 1_000L, agent = "Bot A", text = "A です")
        val rB = reply(key = keyB, at = 2_000L, agent = "Bot B", text = "B です")
        val outcome = ChatNotificationDeduper.evaluate(chat(listOf(rB, rA)), ChatDedupState())
        assertEquals(listOf(keyA, keyB), outcome.alerts.map { it.channelKey }.sorted())
        assertEquals(mapOf(keyA to 1_000L, keyB to 2_000L), outcome.state.notifiedAt)

        // Second check with same list announces neither.
        val again = ChatNotificationDeduper.evaluate(chat(listOf(rB, rA)), outcome.state)
        assertTrue(again.alerts.isEmpty())
    }

    @Test
    fun readingOneChannelCancelsOnlyThatChannelWhenListIsComplete() {
        val state = ChatDedupState(
            notifiedAt = mapOf(keyA to 1_000L, keyB to 2_000L),
            posted = mapOf(keyA to 1_000L, keyB to 2_000L),
            baselineAt = 0L,
        )
        // Bot B was read; Bot A is still unread.
        val outcome = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(key = keyA, at = 1_000L, agent = "Bot A")), complete = true),
            state,
        )
        assertTrue(outcome.alerts.isEmpty())
        assertFalse(outcome.cancelAll)
        assertEquals(setOf(keyB), outcome.cancelChannelKeys)
        assertEquals(mapOf(keyA to 1_000L), outcome.state.posted)
    }

    @Test
    fun truncatedChannelListDoesNotPrematurelyCancelOmittedPostedChannel() {
        val state = ChatDedupState(
            notifiedAt = mapOf(keyA to 1_000L, keyB to 2_000L),
            posted = mapOf(keyA to 1_000L, keyB to 2_000L),
            baselineAt = 0L,
        )
        // List truncated (`complete = false`) so keyA fell off the tail while still unread.
        val outcome = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(key = keyB, at = 2_000L, agent = "Bot B")), unread = 40, complete = false),
            state,
        )
        assertTrue(outcome.alerts.isEmpty())
        assertFalse(outcome.cancelAll)
        assertTrue(outcome.cancelChannelKeys.isEmpty())
        assertEquals(mapOf(keyA to 1_000L, keyB to 2_000L), outcome.state.posted)
    }

    @Test
    fun aNewerReplyInTheSameChannelIsAnnouncedAgain() {
        val first = ChatNotificationDeduper.evaluate(chat(listOf(reply(at = 1_000L))), ChatDedupState())
        val second = ChatNotificationDeduper.evaluate(chat(listOf(reply(at = 2_000L)), unread = 2), first.state)
        assertEquals(1, second.alerts.size)
        val third = ChatNotificationDeduper.evaluate(chat(listOf(reply(at = 2_000L)), unread = 2), second.state)
        assertTrue(third.alerts.isEmpty())
    }

    @Test
    fun noUnreadCancelsAllButRemembersWhatWasAnnounced() {
        val first = ChatNotificationDeduper.evaluate(chat(listOf(reply())), ChatDedupState())
        val posted = first.state.copy(posted = mapOf(keyA to 1_000L))

        val read = ChatNotificationDeduper.evaluate(SummaryChat(totalUnread = 0, latest = null, channels = emptyList(), complete = true), posted)
        assertTrue(read.cancelAll)
        assertTrue(read.alerts.isEmpty())
        assertTrue(read.state.posted.isEmpty())

        val replay = ChatNotificationDeduper.evaluate(chat(listOf(reply())), read.state)
        assertTrue(replay.alerts.isEmpty())
    }

    @Test
    fun serverWithoutChatBlockChangesNothing() {
        val state = ChatDedupState(mapOf(keyA to 500L), mapOf(keyA to 500L), 0L)
        val outcome = ChatNotificationDeduper.evaluate(null, state)
        assertTrue(outcome.alerts.isEmpty())
        assertFalse(outcome.cancelAll)
        assertTrue(outcome.cancelChannelKeys.isEmpty())
        assertEquals(state, outcome.state)
    }

    @Test
    fun legacyServerWithoutChannelsFallsBackToLatest() {
        val first = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(key = keyA, at = 1_000L)), legacyOnlyLatest = true),
            ChatDedupState(),
        )
        assertEquals(listOf(keyA), first.alerts.map { it.channelKey })

        // Reading keyB when posted on legacy server cancels keyB when older keyA becomes latest.
        val state = ChatDedupState(
            notifiedAt = mapOf(keyA to 1_000L, keyB to 9_000L),
            posted = mapOf(keyB to 9_000L),
            baselineAt = 0L,
        )
        val outcome = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(key = keyA, at = 1_000L)), legacyOnlyLatest = true),
            state,
        )
        assertTrue(outcome.alerts.isEmpty())
        assertEquals(setOf(keyB), outcome.cancelChannelKeys)
        assertTrue(outcome.state.posted.isEmpty())
    }

    @Test
    fun firstCheckOnlyRecordsABaselineForEveryChannel() {
        val first = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(key = keyB, at = 5_000L), reply(key = keyA, at = 3_000L))),
            ChatDedupState(baselineAt = null),
        )
        assertTrue(first.alerts.isEmpty())
        assertFalse(first.cancelAll)
        assertEquals(5_000L, first.state.baselineAt)

        // Older unread replies from before the baseline are never announced.
        assertTrue(ChatNotificationDeduper.evaluate(chat(listOf(reply(key = keyC, at = 4_000L))), first.state).alerts.isEmpty())
        // A newer reply after the baseline IS announced.
        assertEquals(1, ChatNotificationDeduper.evaluate(chat(listOf(reply(key = keyC, at = 6_000L))), first.state).alerts.size)
    }

    @Test
    fun firstCheckWithNothingUnreadStartsFromZero() {
        val first = ChatNotificationDeduper.evaluate(SummaryChat(0, null, emptyList(), true), ChatDedupState(baselineAt = null))
        assertEquals(0L, first.state.baselineAt)
        assertEquals(1, ChatNotificationDeduper.evaluate(chat(listOf(reply())), first.state).alerts.size)
    }

    @Test
    fun botNameWithSpacesKeepsRawTargetAndTidiedTitle() {
        val alert = ChatNotificationDeduper.evaluate(chat(listOf(reply(agent = "My  Bot"))), ChatDedupState()).alerts.single()
        assertEquals(OpenTarget.Chat("My  Bot", keyA), alert.target)
        assertEquals("My Bot から返信", alert.title)
    }

    @Test
    fun showPreviewOffFallsBackToFixedCopyWithoutLeakingContent() {
        val alert = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(text = null, label = null, agent = "My Bot"))),
            ChatDedupState(),
        ).alerts.single()
        assertEquals("My Bot から返信", alert.title)
        assertEquals("新しい返信が届きました", alert.body)
        assertEquals(OpenTarget.Chat("My Bot", keyA), alert.target)
    }

    @Test
    fun bodyFallsBackFromTextToChannelLabelToFixedText() {
        assertEquals(
            "相談",
            ChatNotificationDeduper.evaluate(chat(listOf(reply(text = null, label = "相談"))), ChatDedupState()).alerts.single().body,
        )
        assertEquals(
            "新しい返信が届きました",
            ChatNotificationDeduper.evaluate(chat(listOf(reply(text = null, label = null))), ChatDedupState()).alerts.single().body,
        )
    }

    @Test
    fun invalidChannelKeyIsIgnored() {
        assertTrue(ChatNotificationDeduper.evaluate(chat(listOf(reply(key = "../../etc"))), ChatDedupState()).alerts.isEmpty())
    }

    @Test
    fun trackedChannelsStayBounded() {
        val full = (1..ChatNotificationDeduper.MAX_TRACKED_CHANNELS).associate {
            it.toString(16).padStart(32, '0') to it.toLong()
        }
        val outcome = ChatNotificationDeduper.evaluate(chat(listOf(reply(at = 1_000_000L))), ChatDedupState(full))
        assertEquals(ChatNotificationDeduper.MAX_TRACKED_CHANNELS, outcome.state.notifiedAt.size)
        assertEquals(1_000_000L, outcome.state.notifiedAt[keyA])
        assertFalse(outcome.state.notifiedAt.containsKey("1".padStart(32, '0')))
    }

    @Test
    fun replyTextIsSingleLineAndClippedToEightyCodePoints() {
        val outcome = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(text = "一行目\n\n二行目 " + "🦆".repeat(200)))),
            ChatDedupState(),
        )
        val body = outcome.alerts.single().body
        assertNotNull(body)
        assertTrue(body.startsWith("一行目 二行目 🦆"))
        assertTrue(body.endsWith("…"))
        assertEquals(80, body.codePointCount(0, body.length))
    }
}
