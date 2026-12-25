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
        // An overflow alert is produced, and omitted keyA must NEVER be cancelled.
        val outcome = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(key = keyB, at = 2_000L, agent = "Bot B")), unread = 40, complete = false),
            state,
        )
        assertEquals(listOf(ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY), outcome.alerts.map { it.channelKey })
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
    fun firstCheckWithNothingUnreadUsesServerTimeBaseline() {
        val withServerTime = ChatNotificationDeduper.evaluate(
            SummaryChat(0, null, emptyList(), true),
            ChatDedupState(baselineAt = null),
            serverTime = 10_000L,
        )
        assertEquals(10_000L, withServerTime.state.baselineAt)
        // Old replies from before serverTime are suppressed (e.g. corrupted read state).
        assertTrue(ChatNotificationDeduper.evaluate(chat(listOf(reply(at = 5_000L))), withServerTime.state, serverTime = 10_500L).alerts.isEmpty())
        // Newer replies after serverTime alert normally.
        assertEquals(1, ChatNotificationDeduper.evaluate(chat(listOf(reply(at = 11_000L))), withServerTime.state, serverTime = 11_000L).alerts.size)

        // Legacy server omitting serverTime (0L) still starts from 0L.
        val legacy = ChatNotificationDeduper.evaluate(
            SummaryChat(0, null, emptyList(), true),
            ChatDedupState(baselineAt = null),
            serverTime = 0L,
        )
        assertEquals(0L, legacy.state.baselineAt)
        assertEquals(1, ChatNotificationDeduper.evaluate(chat(listOf(reply())), legacy.state).alerts.size)
    }

    @Test
    fun overflowLifecycleUsesTotalChannelsAndNeverPrematurelyCancelsOmitted() {
        val ov = ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY
        // Initial baseline while already overflowing does NOT alert individual or overflow.
        val initialChat = SummaryChat(
            totalUnread = 40,
            totalChannels = 35,
            latest = reply(key = keyB, at = 5_000L, agent = "Bot B"),
            channels = listOf(reply(key = keyB, at = 5_000L, agent = "Bot B")),
            complete = false,
            overflowLatestAt = 4_000L,
        )
        val first = ChatNotificationDeduper.evaluate(initialChat, ChatDedupState(baselineAt = null), serverTime = 6_000L)
        assertTrue(first.alerts.isEmpty())
        assertEquals(5_000L, first.state.baselineAt)

        // Second check with same overflowing payload still does not alert.
        assertTrue(ChatNotificationDeduper.evaluate(initialChat, first.state, serverTime = 6_500L).alerts.isEmpty())

        // New overflow arrives: 1 listed channel (with 8 unread msgs) + 3 omitted channels (totalChannels=4, totalUnread=11).
        val overflowChat = SummaryChat(
            totalUnread = 11,
            totalChannels = 4,
            latest = reply(key = keyB, at = 7_000L, agent = "Bot B"),
            channels = listOf(reply(key = keyB, at = 7_000L, agent = "Bot B")),
            complete = false,
            overflowLatestAt = 6_500L,
        )
        val stateWithOldPosted = first.state.copy(posted = mapOf(keyA to 4_500L))
        val alerted = ChatNotificationDeduper.evaluate(overflowChat, stateWithOldPosted, serverTime = 7_500L)
        val ovAlert = alerted.alerts.firstOrNull { it.channelKey == ov }
        assertNotNull(ovAlert)
        assertEquals("ほか 3 件の返信", ovAlert!!.title)
        assertEquals("SWIPEDECK で確認してください", ovAlert.body)
        assertEquals(null, ovAlert.target)
        // Omitted previously-posted keyA must NOT be cancelled while complete=false.
        assertFalse(keyA in alerted.cancelChannelKeys)
        assertTrue(keyA in alerted.state.posted)

        // Same response again does not re-alert overflow.
        val postedState = alerted.state.copy(posted = alerted.state.posted + mapOf(ov to 6_500L, keyB to 7_000L))
        val repeat = ChatNotificationDeduper.evaluate(overflowChat, postedState, serverTime = 8_000L)
        assertTrue(repeat.alerts.isEmpty())
        assertFalse(ov in repeat.cancelChannelKeys)

        // Once list becomes complete, overflow tag is cancelled.
        val resolved = ChatNotificationDeduper.evaluate(
            SummaryChat(
                totalUnread = 1,
                totalChannels = 1,
                latest = reply(key = keyB, at = 7_000L, agent = "Bot B"),
                channels = listOf(reply(key = keyB, at = 7_000L, agent = "Bot B")),
                complete = true,
            ),
            postedState,
            serverTime = 8_500L,
        )
        assertTrue(ov in resolved.cancelChannelKeys)
        assertFalse(ov in resolved.state.posted)
    }

    @Test
    fun firstCheckWithClockSkewClampsBaselineAndRecordsFutureItemsAndOverflow() {
        val skewedChat = SummaryChat(
            totalUnread = 5,
            totalChannels = 3,
            latest = reply(key = keyA, at = 9_000L),
            channels = listOf(reply(key = keyA, at = 9_000L)),
            complete = false,
            overflowLatestAt = 8_000L,
        )
        val base = ChatNotificationDeduper.evaluate(skewedChat, ChatDedupState(baselineAt = null), serverTime = 5_000L)
        assertTrue(base.alerts.isEmpty())
        assertEquals(5_000L, base.state.baselineAt)
        assertEquals(9_000L, base.state.notifiedAt[keyA])
        assertEquals(8_000L, base.state.notifiedAt[ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY])

        // Check #2 with the same payload must NOT false-alert.
        assertTrue(ChatNotificationDeduper.evaluate(skewedChat, base.state, serverTime = 5_100L).alerts.isEmpty())
        // A genuinely new reply at 5_200 (> clamped baseline 5_000) DOES alert.
        val next = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(key = keyB, at = 5_200L), reply(key = keyA, at = 9_000L))),
            base.state,
            serverTime = 5_200L,
        )
        assertEquals(listOf(keyB), next.alerts.map { it.channelKey })
    }

    @Test
    fun clockRollbackShrinksFutureBaselineWithoutRealertingActiveFutureItem() {
        val state = ChatDedupState(
            notifiedAt = mapOf(keyA to 9_000L),
            posted = mapOf(keyA to 9_000L),
            baselineAt = 9_000L,
        )
        // Server clock rolls back to 5_000 while keyA (at=9_000) is still unread.
        val shrunk = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(key = keyA, at = 9_000L))),
            state,
            serverTime = 5_000L,
        )
        assertTrue("Active future item already in notifiedAt must not re-alert", shrunk.alerts.isEmpty())
        assertEquals(5_000L, shrunk.state.baselineAt)
        assertEquals(9_000L, shrunk.state.notifiedAt[keyA])

        // Next poll at 5_100: new reply on keyB alerts while keyA stays silent.
        val after = ChatNotificationDeduper.evaluate(
            chat(listOf(reply(key = keyB, at = 5_100L), reply(key = keyA, at = 9_000L))),
            shrunk.state,
            serverTime = 5_100L,
        )
        assertEquals(listOf(keyB), after.alerts.map { it.channelKey })
    }

    @Test
    fun trackedChannelsKeepActiveUnreadKeyOverOlderEviction() {
        val oldestActive = "1".padStart(32, '0')
        val full = (1..ChatNotificationDeduper.MAX_TRACKED_CHANNELS).associate {
            it.toString(16).padStart(32, '0') to it.toLong()
        }
        var currentState = ChatDedupState(notifiedAt = full, baselineAt = 0L)
        // A new reply arrives while the oldest channel (`oldestActive`, at=1L) is still unread.
        val items = listOf(reply(key = keyA, at = 1_000_000L), reply(key = oldestActive, at = 1L))
        val first = ChatNotificationDeduper.evaluate(chat(items), currentState)
        assertEquals(listOf(keyA), first.alerts.map { it.channelKey })
        assertTrue("Active oldest unread key must not be evicted", oldestActive in first.state.notifiedAt)

        // Repeating the same response must NEVER re-announce `oldestActive`.
        currentState = first.state
        repeat(5) {
            val poll = ChatNotificationDeduper.evaluate(chat(items), currentState)
            assertTrue("Poll #$it must not re-alert protected active key", poll.alerts.isEmpty())
            currentState = poll.state
        }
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
