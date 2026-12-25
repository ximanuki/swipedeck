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
        // List truncated (`complete = false`) so already-notified keyA fell off the tail while still unread.
        // No new overflow arrived, and omitted keyA must NEVER be cancelled.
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
        assertEquals(8_000L, base.state.notifiedAt[ChatNotificationDeduper.ROLLBACK_CAP_KEY])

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

    private fun hexKey(index: Int): String = index.toString(16).padStart(32, '0')

    private fun serverSnapshot(allUnread: List<SummaryChatReply>, limit: Int = 32, serverTime: Long = 0L): SummaryChat {
        val sorted = allUnread.sortedWith(
            Comparator { a, b ->
                val aFuture = serverTime > 0L && a.at > serverTime
                val bFuture = serverTime > 0L && b.at > serverTime
                when {
                    aFuture != bFuture -> if (aFuture) 1 else -1
                    else -> b.at.compareTo(a.at)
                }
            },
        )
        val top = sorted.take(limit)
        val overflow = sorted.drop(limit)
        return SummaryChat(
            totalUnread = sorted.size,
            totalChannels = sorted.size,
            latest = top.firstOrNull(),
            channels = top,
            complete = overflow.isEmpty(),
            overflowLatestAt = overflow.firstOrNull()?.at,
        )
    }

    @Test
    fun overflowPushOutOfAlreadyNotifiedChatsDoesNotAlertOverflow() {
        // P2-1 Condition A: 32 already-notified chats pushed to 33rd+ by new replies must NOT fire overflow.
        var state = ChatDedupState(baselineAt = 0L)
        val unread = ArrayList<SummaryChatReply>()
        for (i in 1..32) {
            unread += reply(key = hexKey(i), at = 1_000L + i * 10L, agent = "Bot$i")
        }
        val initial = ChatNotificationDeduper.evaluate(serverSnapshot(unread), state, serverTime = 2_000L)
        assertEquals(32, initial.alerts.size)
        state = initial.state.copy(posted = initial.alerts.associate { it.channelKey to it.at })

        for (i in 33..35) {
            val newKey = hexKey(i)
            val newAt = 2_000L + (i - 32) * 100L
            unread += reply(key = newKey, at = newAt, agent = "Bot$i")
            val outcome = ChatNotificationDeduper.evaluate(serverSnapshot(unread), state, serverTime = newAt)
            assertEquals("Only Bot$i should alert (no overflow alert)", listOf(newKey), outcome.alerts.map { it.channelKey })
            state = outcome.state.copy(posted = outcome.state.posted + outcome.alerts.associate { it.channelKey to it.at })
        }
    }

    @Test
    fun overflowAlertedChatsSurfacingAfterReadsDoNotReAlertAndStillNotifyNewReplies() {
        // P2-1 Condition B: 36 simultaneous new replies -> top 32 + 1 overflow, then reading newest 4 surfaces Bot4..Bot1 with 0 re-alerts.
        val ov = ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY
        var state = ChatDedupState(baselineAt = 1_000L)
        val unread = (1..36).map { i ->
            reply(key = hexKey(i), at = 2_000L + i * 10L, agent = "Bot$i")
        }.toMutableList()

        val burst = ChatNotificationDeduper.evaluate(serverSnapshot(unread), state, serverTime = 3_000L)
        assertEquals(33, burst.alerts.size)
        val ovAlert = burst.alerts.single { it.channelKey == ov }
        assertEquals("ほか 4 件の返信", ovAlert.title)
        assertEquals(2_040L, ovAlert.at)
        state = burst.state.copy(posted = burst.alerts.associate { it.channelKey to it.at })

        // Read newest 4 (Bot36..Bot33) one by one so Bot4..Bot1 resurface into top 32.
        for (readIndex in 36 downTo 33) {
            unread.removeAll { it.channelKey == hexKey(readIndex) }
            val outcome = ChatNotificationDeduper.evaluate(serverSnapshot(unread), state, serverTime = 3_100L)
            assertTrue("Surfacing overflowed chat after reading Bot$readIndex must not re-alert", outcome.alerts.isEmpty())
            if (unread.size <= 32) {
                assertTrue("Overflow notification must cancel when complete=true", ov in outcome.cancelChannelKeys)
                assertFalse(ov in outcome.state.posted)
                assertEquals("notifiedAt[OVERFLOW] must stay retained after complete=true", 2_040L, outcome.state.notifiedAt[ov])
            }
            state = outcome.state
        }

        // Another read while complete=true keeps Bot1..Bot4 quiet.
        unread.removeAll { it.channelKey == hexKey(32) }
        val afterComplete = ChatNotificationDeduper.evaluate(serverSnapshot(unread), state, serverTime = 3_200L)
        assertTrue(afterComplete.alerts.isEmpty())
        state = afterComplete.state

        // A genuinely newer reply on Bot1 alerts normally once.
        unread.removeAll { it.channelKey == hexKey(1) }
        unread += reply(key = hexKey(1), at = 3_500L, agent = "Bot1", text = "新しい返信")
        val freshOnBot1 = ChatNotificationDeduper.evaluate(serverSnapshot(unread), state, serverTime = 3_500L)
        assertEquals(listOf(hexKey(1)), freshOnBot1.alerts.map { it.channelKey })
    }

    @Test
    fun subsequentOverflowBurstAfterPreviousOverflowAlertsOnce() {
        val ov = ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY
        val firstBatch = (1..36).map { i ->
            reply(key = hexKey(i), at = 2_000L + i * 10L, agent = "Bot$i")
        }
        val first = ChatNotificationDeduper.evaluate(serverSnapshot(firstBatch), ChatDedupState(baselineAt = 1_000L), serverTime = 3_000L)
        assertEquals(1, first.alerts.count { it.channelKey == ov })
        var state = first.state.copy(posted = first.alerts.associate { it.channelKey to it.at })

        // Later, 35 brand-new replies arrive at newer timestamps -> overflow alerts once.
        val secondBatch = (101..135).map { i ->
            reply(key = hexKey(i), at = 5_000L + (i - 100) * 10L, agent = "Bot$i")
        }
        val second = ChatNotificationDeduper.evaluate(serverSnapshot(secondBatch), state, serverTime = 6_000L)
        assertEquals(1, second.alerts.count { it.channelKey == ov })
        assertEquals("ほか 3 件の返信", second.alerts.single { it.channelKey == ov }.title)
        state = second.state.copy(posted = second.state.posted + second.alerts.associate { it.channelKey to it.at })

        // Repeating the same snapshot does not alert again.
        assertTrue(ChatNotificationDeduper.evaluate(serverSnapshot(secondBatch), state, serverTime = 6_100L).alerts.isEmpty())
    }

    @Test
    fun clockRollbackDoesNotRealertBaselinedUnreadAndStillNotifiesNewPostRollbackReply() {
        // P2-3: 5 unread replies (1000..5000) baselined at serverTime=5000 -> rollback to 900 -> 0 alerts -> Bot6 at 905 -> ONLY Bot6.
        val initialReplies = (1..5).map { i ->
            reply(key = hexKey(i), at = i * 1_000L, agent = "Bot$i")
        }
        val baseline = ChatNotificationDeduper.evaluate(chat(initialReplies), ChatDedupState(baselineAt = null), serverTime = 5_000L)
        assertTrue(baseline.alerts.isEmpty())
        assertEquals(5_000L, baseline.state.baselineAt)

        // Repeat poll before rollback -> 0 alerts.
        val repeat = ChatNotificationDeduper.evaluate(chat(initialReplies), baseline.state, serverTime = 5_000L)
        assertTrue(repeat.alerts.isEmpty())

        // Server clock rolls back to 900 -> MUST NOT alert the 5 baselined replies.
        val rolledBack = ChatNotificationDeduper.evaluate(chat(initialReplies), repeat.state, serverTime = 900L)
        assertTrue("Clock rollback must not burst previously baselined replies", rolledBack.alerts.isEmpty())
        assertEquals(900L, rolledBack.state.baselineAt)
        for (i in 1..5) {
            assertEquals(i * 1_000L, rolledBack.state.notifiedAt[hexKey(i)])
        }

        // Next poll at serverTime=905 with a new reply from Bot6 at 905 -> ONLY Bot6 alerts.
        val bot6Key = hexKey(6)
        val afterRollback = ChatNotificationDeduper.evaluate(
            chat(initialReplies + reply(key = bot6Key, at = 905L, agent = "Bot6")),
            rolledBack.state,
            serverTime = 905L,
        )
        assertEquals(listOf(bot6Key), afterRollback.alerts.map { it.channelKey })
    }

    @Test
    fun clockRollbackWith35UnreadOverflowDoesNotBurstAndNotifiesPostRollbackReply() {
        // P2-3 + P2-1 interaction: 35 unread baselined at serverTime=5000 -> rollback to 900 -> 0 alerts -> new reply at 905 alerts cleanly.
        val unread = (1..35).map { i ->
            reply(key = hexKey(i), at = 1_000L + i * 100L, agent = "Bot$i")
        }.toMutableList()
        val baseline = ChatNotificationDeduper.evaluate(serverSnapshot(unread), ChatDedupState(baselineAt = null), serverTime = 5_000L)
        assertTrue(baseline.alerts.isEmpty())

        val rolledBack = ChatNotificationDeduper.evaluate(serverSnapshot(unread), baseline.state, serverTime = 900L)
        assertTrue("Clock rollback with 35 unread overflow must produce 0 alerts", rolledBack.alerts.isEmpty())
        assertEquals(900L, rolledBack.state.baselineAt)

        // Read 5 top chats so pre-rollback overflowed chats (Bot1..Bot3) and a brand-new post-rollback Bot36 (at=905) are all in view.
        for (i in 35 downTo 31) unread.removeAll { it.channelKey == hexKey(i) }
        val bot36Key = hexKey(36)
        unread += reply(key = bot36Key, at = 905L, agent = "Bot36", text = "後戻り後の新着")
        val after = ChatNotificationDeduper.evaluate(serverSnapshot(unread, serverTime = 905L), rolledBack.state, serverTime = 905L)
        assertEquals("Only post-rollback Bot36 should alert", listOf(bot36Key), after.alerts.map { it.channelKey })
    }

    @Test
    fun clockRollbackWith35FutureUnreadAlertsAll10NewRepliesAndSubsequent35NewOverflow() {
        val ov = ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY
        val unread = (1..35).map { i ->
            reply(key = hexKey(i), at = 5_000L + i * 10L, agent = "FutureBot$i")
        }.toMutableList()
        val baseline = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 6_000L),
            ChatDedupState(baselineAt = null),
            serverTime = 6_000L,
        )
        assertTrue(baseline.alerts.isEmpty())

        // Clock rolls back to 1_000: 0 alerts, future watermark stored in ROLLBACK_CAP_KEY.
        var state = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 1_000L),
            baseline.state,
            serverTime = 1_000L,
        ).also { assertTrue(it.alerts.isEmpty()) }.state

        // 10 post-rollback replies arrive 1 by 1 while all 35 future unread remain:
        // server prioritizes non-future replies at the front -> ALL 10 alert with 0 bogus overflow alerts.
        for (i in 1..10) {
            val freshKey = hexKey(100 + i)
            val at = 1_000L + i * 10L
            unread += reply(key = freshKey, at = at, agent = "FreshBot$i")
            val outcome = ChatNotificationDeduper.evaluate(serverSnapshot(unread, serverTime = at), state, serverTime = at)
            assertEquals("FreshBot$i must alert without false overflow", listOf(freshKey), outcome.alerts.map { it.channelKey })
            state = outcome.state.copy(posted = outcome.state.posted + outcome.alerts.associate { it.channelKey to it.at })
        }

        // Next, 35 brand-new post-rollback replies arrive simultaneously -> 32 individual + 1 overflow alert.
        for (i in 1..35) {
            unread += reply(key = hexKey(200 + i), at = 1_500L + i * 10L, agent = "BurstBot$i")
        }
        val burst = ChatNotificationDeduper.evaluate(serverSnapshot(unread, serverTime = 2_000L), state, serverTime = 2_000L)
        assertEquals(33, burst.alerts.size)
        assertEquals(1, burst.alerts.count { it.channelKey == ov })
        assertEquals(1_530L, burst.alerts.single { it.channelKey == ov }.at)
    }

    @Test
    fun clockRollbackSuppressedOverflowItemsRecordedIndividuallyNeverRealertAfterNewOverflowAndClockCatchup() {
        val unread = (1..35).map { i ->
            reply(key = hexKey(i), at = 1_000L + i * 100L, agent = "Bot$i")
        }.toMutableList()
        val baseline = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 5_000L),
            ChatDedupState(baselineAt = null),
            serverTime = 5_000L,
        )
        assertTrue(baseline.alerts.isEmpty())

        // Rollback to 900 -> 0 alerts.
        val rolledBack = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 900L),
            baseline.state,
            serverTime = 900L,
        )
        assertTrue(rolledBack.alerts.isEmpty())

        // Read top 5 (Bot35..Bot31) so Bot3..Bot1 surface into top 32: 0 alerts AND recorded individually in notifiedAt.
        for (i in 35 downTo 31) unread.removeAll { it.channelKey == hexKey(i) }
        val surfaced = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 905L),
            rolledBack.state,
            serverTime = 905L,
        )
        assertTrue("Surfaced Bot3..Bot1 must not alert", surfaced.alerts.isEmpty())
        assertEquals(1_300L, surfaced.state.notifiedAt[hexKey(3)])
        assertEquals(1_200L, surfaced.state.notifiedAt[hexKey(2)])
        assertEquals(1_100L, surfaced.state.notifiedAt[hexKey(1)])

        // 5 new replies arrive at 910..914 -> overflow again, only the 5 new replies alert.
        val newKeys = (36..40).map { hexKey(it) }
        for (i in 36..40) {
            unread += reply(key = hexKey(i), at = 900L + (i - 26), agent = "NewBot$i")
        }
        val withNew5 = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 915L),
            surfaced.state,
            serverTime = 915L,
        )
        assertEquals(newKeys.toSet(), withNew5.alerts.map { it.channelKey }.toSet())

        // Next check with no new replies -> 0 alerts (Bot3..Bot1 do not re-alert).
        val quietNext = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 920L),
            withNew5.state,
            serverTime = 920L,
        )
        assertTrue("No re-alerts on subsequent poll", quietNext.alerts.isEmpty())

        // Even after reading the 5 new replies and clock catching up past rollbackCap (5000), Bot3..Bot1 NEVER re-alert.
        for (k in newKeys) unread.removeAll { it.channelKey == k }
        val afterCatchup = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 5_000L),
            quietNext.state,
            serverTime = 5_000L,
        )
        assertTrue("Previously suppressed Bot3..Bot1 must never re-alert after clock catch-up", afterCatchup.alerts.isEmpty())
    }

    @Test
    fun clockRollbackPersistsRollbackCapFor35UnreadOverflow() {
        val unread = (1..35).map { i ->
            reply(key = hexKey(i), at = 1_000L + i * 100L, agent = "Bot$i")
        }.toMutableList()
        val baseline = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 5_000L),
            ChatDedupState(baselineAt = null),
            serverTime = 5_000L,
        )
        val rolledBack = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 900L),
            baseline.state,
            serverTime = 900L,
        )
        assertEquals(4_500L, rolledBack.state.notifiedAt[ChatNotificationDeduper.ROLLBACK_CAP_KEY])
        assertFalse(ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY in rolledBack.state.notifiedAt)

        // When top 5 are read so Bot3..Bot1 surface, ROLLBACK_CAP_KEY suppresses them (fails if ROLLBACK_CAP_KEY is not saved).
        for (i in 35 downTo 31) unread.removeAll { it.channelKey == hexKey(i) }
        val surfaced = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 905L),
            rolledBack.state,
            serverTime = 905L,
        )
        assertTrue("ROLLBACK_CAP_KEY must suppress resurfaced pre-rollback overflow items", surfaced.alerts.isEmpty())
    }

    @Test
    fun replyJustBeforeClockCatchesUpToRollbackCapIsNotSwallowed() {
        // P3-2: rollbackCap=5000, new reply arrives at 4995 just before clock crosses 5000, check runs at serverTime=5005.
        val unread = (1..35).map { i ->
            reply(key = hexKey(i), at = 1_500L + i * 100L, agent = "Bot$i")
        }.toMutableList()
        val baseline = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 5_000L),
            ChatDedupState(baselineAt = null),
            serverTime = 5_000L,
        )
        val rolledBack = ChatNotificationDeduper.evaluate(
            serverSnapshot(unread, serverTime = 900L),
            baseline.state,
            serverTime = 900L,
        )
        assertEquals(5_000L, rolledBack.state.notifiedAt[ChatNotificationDeduper.ROLLBACK_CAP_KEY])

        // Clock catches up to 5_005; Bot40 replied at 4_995 just before catch-up.
        val bot40Key = hexKey(40)
        val freshList = listOf(reply(key = bot40Key, at = 4_995L, agent = "Bot40", text = "追いつき直前の返信"))
        val outcome = ChatNotificationDeduper.evaluate(
            serverSnapshot(freshList, serverTime = 5_005L),
            rolledBack.state,
            serverTime = 5_005L,
        )
        assertEquals("Reply just before clock catch-up must NOT be swallowed by rollbackCap", listOf(bot40Key), outcome.alerts.map { it.channelKey })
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
