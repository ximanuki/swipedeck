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
        seq: Long? = null,
    ) = SummaryChatReply(agent = agent, channelKey = key, channelLabel = label, text = text, at = at, seq = seq)

    private fun chat(
        items: List<SummaryChatReply>,
        unread: Int = items.size,
        complete: Boolean = true,
        legacyOnlyLatest: Boolean = false,
        serverSeq: Long? = null,
        overflowLatestSeq: Long? = null,
    ) = SummaryChat(
        totalUnread = unread,
        latest = if (serverSeq != null) items.maxByOrNull { it.seq ?: 0L } else items.maxByOrNull { it.at },
        channels = if (legacyOnlyLatest) null else items,
        complete = if (legacyOnlyLatest) false else complete,
        serverSeq = serverSeq,
        overflowLatestSeq = overflowLatestSeq,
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
        assertEquals("SwipeDuck で確認してください", ovAlert.body)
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

    private fun hexKey(index: Int): String = index.toString(16).padStart(32, '0')

    private fun serverSnapshot(allUnread: List<SummaryChatReply>, limit: Int = 32): SummaryChat {
        val sorted = allUnread.sortedByDescending { it.at }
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

    private fun seqSnapshot(allUnread: List<SummaryChatReply>, serverSeq: Long, limit: Int = 32): SummaryChat {
        if (allUnread.isEmpty()) {
            return SummaryChat(totalUnread = 0, latest = null, serverSeq = serverSeq)
        }
        val sorted = allUnread.sortedWith(
            compareByDescending<SummaryChatReply> { it.seq ?: 0L }
                .thenByDescending { it.at }
                .thenBy { it.channelKey },
        )
        val top = sorted.take(limit)
        val overflow = sorted.drop(limit)
        return SummaryChat(
            totalUnread = sorted.size,
            totalChannels = sorted.size,
            latest = top.firstOrNull(),
            channels = top,
            complete = overflow.isEmpty(),
            overflowLatestAt = overflow.maxOfOrNull { it.at },
            serverSeq = serverSeq,
            overflowLatestSeq = overflow.firstOrNull()?.seq,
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
    fun seqModeEmptyServerBaselineZeroAlertsFirstReply() {
        val base = ChatNotificationDeduper.evaluate(
            SummaryChat(totalUnread = 0, latest = null, serverSeq = 0L),
            ChatDedupState(baselineAt = null, baselineSeq = null),
            serverTime = 1_000L,
        )
        assertEquals(0L, base.state.baselineSeq)
        assertTrue(base.alerts.isEmpty())

        val first = ChatNotificationDeduper.evaluate(
            seqSnapshot(listOf(reply(key = keyA, at = 500L, seq = 1L)), serverSeq = 1L),
            base.state,
            serverTime = 500L,
        )
        assertEquals(listOf(keyA), first.alerts.map { it.channelKey })
        assertEquals(1L, first.state.notifiedSeq[keyA])
    }

    @Test
    fun seqModeLegacyToNewServerUpgradeBaselinesSilentlyWithoutBurst() {
        // Previously connected to v0.6.1 server (baselineAt set, baselineSeq null).
        val legacyState = ChatDedupState(
            notifiedAt = mapOf(keyA to 1_000L),
            baselineAt = 1_000L,
            baselineSeq = null,
        )
        val upgraded = ChatNotificationDeduper.evaluate(
            seqSnapshot(
                listOf(reply(key = keyA, at = 1_000L, seq = 10L), reply(key = keyB, at = 2_000L, seq = 11L)),
                serverSeq = 11L,
            ),
            legacyState,
            serverTime = 2_000L,
        )
        assertTrue("First seq-capable poll after upgrade must not burst old unread", upgraded.alerts.isEmpty())
        assertEquals(11L, upgraded.state.baselineSeq)

        val next = ChatNotificationDeduper.evaluate(
            seqSnapshot(
                listOf(
                    reply(key = keyA, at = 1_000L, seq = 10L),
                    reply(key = keyB, at = 2_000L, seq = 11L),
                    reply(key = keyC, at = 500L, seq = 12L),
                ),
                serverSeq = 12L,
            ),
            upgraded.state,
            serverTime = 500L,
        )
        assertEquals(listOf(keyC), next.alerts.map { it.channelKey })
    }

    @Test
    fun seqModeServerDataWipeRebaselinesSilentlyAndRecoversOnNextReply() {
        var state = ChatDedupState(
            notifiedSeq = mapOf(keyA to 50L),
            posted = mapOf(keyA to 5_000L),
            baselineAt = null,
            baselineSeq = 40L,
        )
        // Server ledger wiped -> serverSeq drops to 2 (< baselineSeq 40).
        val wiped = ChatNotificationDeduper.evaluate(
            seqSnapshot(listOf(reply(key = keyB, at = 6_000L, seq = 2L)), serverSeq = 2L),
            state,
            serverTime = 6_000L,
        )
        assertTrue("Data wipe must re-baseline silently without bursting", wiped.alerts.isEmpty())
        assertEquals(2L, wiped.state.baselineSeq)
        assertTrue(wiped.state.notifiedSeq.isEmpty())
        assertTrue(wiped.cancelAll)
        state = wiped.state

        // Next reply after wipe (seq=3) alerts immediately (no permanent silence).
        val recovered = ChatNotificationDeduper.evaluate(
            seqSnapshot(
                listOf(reply(key = keyB, at = 6_000L, seq = 2L), reply(key = keyC, at = 6_100L, seq = 3L)),
                serverSeq = 3L,
            ),
            state,
            serverTime = 6_100L,
        )
        assertEquals(listOf(keyC), recovered.alerts.map { it.channelKey })
    }

    @Test
    fun p3_1ServerDataWipeAfterNotifyingFromBaselineZeroResetsNotifiedSeqAndAlertsNewReplies() {
        // Start with baselineSeq=0 and notify 20 replies on keyA without ever seeing totalUnread=0.
        var state = ChatNotificationDeduper.evaluate(
            SummaryChat(totalUnread = 0, latest = null, serverSeq = 0L),
            ChatDedupState(baselineAt = null, baselineSeq = null),
            serverTime = 1_000L,
        ).state
        assertEquals(0L, state.baselineSeq)

        for (s in 1L..20L) {
            val out = ChatNotificationDeduper.evaluate(
                seqSnapshot(listOf(reply(key = keyA, at = 1_000L + s * 100L, seq = s)), serverSeq = s),
                state,
                serverTime = 1_000L + s * 100L,
            )
            assertEquals(listOf(keyA), out.alerts.map { it.channelKey })
            state = out.state.copy(posted = out.state.posted + out.alerts.associate { it.channelKey to it.at })
        }
        assertEquals(0L, state.baselineSeq)
        assertEquals(20L, state.notifiedSeq[keyA])

        // Path A: server ledger wiped and first poll sees totalUnread=1, serverSeq=1 (< prevNotifiedMax=20).
        val wipedNonEmpty = ChatNotificationDeduper.evaluate(
            seqSnapshot(listOf(reply(key = keyA, at = 5_000L, seq = 1L)), serverSeq = 1L),
            state,
            serverTime = 5_000L,
        )
        assertTrue("Wipe with unread=1 must re-baseline silently", wipedNonEmpty.alerts.isEmpty())
        assertEquals(1L, wipedNonEmpty.state.baselineSeq)
        assertTrue("Stale notifiedSeq must be cleared on wipe even when baselineSeq was 0", wipedNonEmpty.state.notifiedSeq.isEmpty())
        assertTrue(wipedNonEmpty.cancelAll)
        val afterWipeNonEmpty = ChatNotificationDeduper.evaluate(
            seqSnapshot(listOf(reply(key = keyA, at = 5_100L, seq = 2L)), serverSeq = 2L),
            wipedNonEmpty.state,
            serverTime = 5_100L,
        )
        assertEquals("2nd reply on same channel after wipe must alert immediately", listOf(keyA), afterWipeNonEmpty.alerts.map { it.channelKey })

        // Path B: server ledger wiped and first poll sees totalUnread=0, serverSeq=0 (< prevNotifiedMax=20).
        val wipedEmpty = ChatNotificationDeduper.evaluate(
            SummaryChat(totalUnread = 0, latest = null, serverSeq = 0L),
            state,
            serverTime = 6_000L,
        )
        assertEquals(0L, wipedEmpty.state.baselineSeq)
        assertTrue("totalUnread=0 wipe must also clear stale notifiedSeq when baselineSeq was 0", wipedEmpty.state.notifiedSeq.isEmpty())
        val firstAfterEmptyWipe = ChatNotificationDeduper.evaluate(
            seqSnapshot(listOf(reply(key = keyA, at = 6_100L, seq = 1L)), serverSeq = 1L),
            wipedEmpty.state,
            serverTime = 6_100L,
        )
        assertEquals("1st reply on same channel after empty wipe must alert immediately", listOf(keyA), firstAfterEmptyWipe.alerts.map { it.channelKey })
        val secondAfterEmptyWipe = ChatNotificationDeduper.evaluate(
            seqSnapshot(listOf(reply(key = keyA, at = 6_200L, seq = 2L)), serverSeq = 2L),
            firstAfterEmptyWipe.state,
            serverTime = 6_200L,
        )
        assertEquals("2nd reply on same channel after empty wipe must alert immediately", listOf(keyA), secondAfterEmptyWipe.alerts.map { it.channelKey })
    }

    @Test
    fun r5Blocking3Notified45ChannelsThenRollbackAnd5NewRepliesNeverFiresOverflow() {
        val ov = ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY
        var state = ChatDedupState(baselineAt = null, baselineSeq = 0L)
        val unread = ArrayList<SummaryChatReply>()
        // Notify 45 channels one by one at +1h clock (seq 1..45).
        for (i in 1..45) {
            val k = hexKey(i)
            val at = 3_600_000L + i * 1_000L
            unread += reply(key = k, at = at, agent = "Bot$i", seq = i.toLong())
            val out = ChatNotificationDeduper.evaluate(seqSnapshot(unread, serverSeq = i.toLong()), state, serverTime = at)
            assertEquals("Bot$i must alert once without overflow", listOf(k), out.alerts.map { it.channelKey })
            state = out.state.copy(posted = out.state.posted + out.alerts.associate { it.channelKey to it.at })
        }

        // Roll server clock back 59 minutes; 5 brand-new replies arrive one by one (seq 46..50).
        for (j in 1..5) {
            val seq = 45L + j
            val k = hexKey(100 + j)
            val at = 60_000L + j * 1_000L
            unread += reply(key = k, at = at, agent = "Fresh$j", seq = seq)
            val out = ChatNotificationDeduper.evaluate(seqSnapshot(unread, serverSeq = seq), state, serverTime = at)
            assertEquals("Only Fresh$j must alert (0 overflow re-alerts)", listOf(k), out.alerts.map { it.channelKey })
            assertFalse("Overflow must never fire for already-notified pushed-out items", out.alerts.any { it.channelKey == ov })
            state = out.state.copy(posted = out.state.posted + out.alerts.associate { it.channelKey to it.at })
        }
    }

    @Test
    fun r5Blocking4Baselined45ChannelsRollbackCatchupAndReadTop15AlertsZero() {
        val unread = (1..45).map { i ->
            reply(key = hexKey(i), at = 3_600_000L + i * 1_000L, agent = "Bot$i", seq = i.toLong())
        }.toMutableList()

        // First check baselines 45 unread at serverSeq=45.
        var state = ChatNotificationDeduper.evaluate(
            seqSnapshot(unread, serverSeq = 45L),
            ChatDedupState(baselineAt = null, baselineSeq = null),
            serverTime = 3_650_000L,
        ).also { assertTrue(it.alerts.isEmpty()) }.state

        // Clock rolls back 59m, then catches up +70m.
        state = ChatNotificationDeduper.evaluate(seqSnapshot(unread, serverSeq = 45L), state, serverTime = 60_000L)
            .also { assertTrue(it.alerts.isEmpty()) }.state
        state = ChatNotificationDeduper.evaluate(seqSnapshot(unread, serverSeq = 45L), state, serverTime = 4_260_000L)
            .also { assertTrue(it.alerts.isEmpty()) }.state

        // Mark top 15 read (seq 45..31) -> remaining 30 (seq 30..1) surface -> 0 alerts!
        for (i in 45 downTo 31) unread.removeAll { it.channelKey == hexKey(i) }
        val afterRead = ChatNotificationDeduper.evaluate(seqSnapshot(unread, serverSeq = 45L), state, serverTime = 4_261_000L)
        assertTrue("Reading top 15 after rollback+catchup must alert 0 old replies", afterRead.alerts.isEmpty())

        // Also verify 35 simultaneous burst (3 overflow notified) -> rollback -59m -> +70m -> read top 15 -> 0 re-alerts!
        val burstUnread = (1..35).map { i ->
            reply(key = hexKey(200 + i), at = 5_000_000L + i * 100L, agent = "Burst$i", seq = 45L + i)
        }.toMutableList()
        val burst = ChatNotificationDeduper.evaluate(seqSnapshot(burstUnread, serverSeq = 80L), afterRead.state, serverTime = 5_010_000L)
        assertEquals(33, burst.alerts.size) // 32 individual + 1 overflow (covering seq 46..48)
        var bState = burst.state.copy(posted = burst.alerts.associate { it.channelKey to it.at })
        bState = ChatNotificationDeduper.evaluate(seqSnapshot(burstUnread, serverSeq = 80L), bState, serverTime = 100_000L)
            .also { assertTrue(it.alerts.isEmpty()) }.state
        bState = ChatNotificationDeduper.evaluate(seqSnapshot(burstUnread, serverSeq = 80L), bState, serverTime = 5_500_000L)
            .also { assertTrue(it.alerts.isEmpty()) }.state
        for (i in 35 downTo 21) burstUnread.removeAll { it.channelKey == hexKey(200 + i) }
        val resurfaced = ChatNotificationDeduper.evaluate(seqSnapshot(burstUnread, serverSeq = 80L), bState, serverTime = 5_501_000L)
        assertTrue("Overflow-covered 3 chats resurfacing after rollback+catchup must alert 0", resurfaced.alerts.isEmpty())
    }

    @Test
    fun r5Blocking5ExistingUnreadChannelNewReplyAfterRollbackAlertsImmediately() {
        // Baseline with 2 unread channels: ch1 at T-5m (seq=1), ch2 at T-1s (seq=2).
        val t = 3_600_000L
        val ch1 = reply(key = keyA, at = t - 300_000L, agent = "Bot1", seq = 1L)
        val ch2 = reply(key = keyB, at = t - 1_000L, agent = "Bot2", seq = 2L)
        val base = ChatNotificationDeduper.evaluate(
            seqSnapshot(listOf(ch1, ch2), serverSeq = 2L),
            ChatDedupState(baselineAt = null, baselineSeq = null),
            serverTime = t,
        )
        assertTrue(base.alerts.isEmpty())
        assertEquals(2L, base.state.baselineSeq)

        // Clock rolls back 29m; ch1 gets a new reply whose `at = max(now, lastAt+1) = (T-5m)+1 < ch2.at`, but seq = 3!
        val ch1New = reply(key = keyA, at = t - 299_999L, agent = "Bot1", text = "新着です", seq = 3L)
        val outcome = ChatNotificationDeduper.evaluate(
            seqSnapshot(listOf(ch1New, ch2), serverSeq = 3L),
            base.state,
            serverTime = t - 1_740_000L,
        )
        assertEquals("Existing unread channel with seq=3 > baselineSeq=2 must alert immediately", listOf(keyA), outcome.alerts.map { it.channelKey })
    }

    @Test
    fun p3_1OverflowKeyRetainedAndEvictedChannelsNeverRealertAbove200TrackedChannels() {
        val ov = ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY
        // Build 220 tracked channels + OVERFLOW_CHANNEL_KEY with a low seq (5L) that would be evicted if unprotected.
        val bigMap = LinkedHashMap<String, Long>()
        bigMap[ov] = 5L
        for (i in 1..220) {
            bigMap[hexKey(i)] = 10L + i
        }
        var state = ChatDedupState(notifiedSeq = bigMap, baselineAt = null, baselineSeq = 1L)

        // Poll with 1 new channel (seq=500): triggers boundChannelsWithEviction (> 200 entries).
        val freshKey = hexKey(500)
        val out = ChatNotificationDeduper.evaluate(
            seqSnapshot(listOf(reply(key = freshKey, at = 10_000L, seq = 500L)), serverSeq = 500L),
            state,
            serverTime = 10_000L,
        )
        assertEquals(listOf(freshKey), out.alerts.map { it.channelKey })
        assertEquals("OVERFLOW_CHANNEL_KEY must survive >200 channel cap", 5L, out.state.notifiedSeq[ov])
        assertTrue("Eviction must raise baselineSeq to cover evicted channels", (out.state.baselineSeq ?: 0L) >= 30L)
        state = out.state

        // Even if an evicted old channel (hexKey(1), seq=11) or overflow-covered channel (seq=4) reappears, 0 alerts!
        val replay = ChatNotificationDeduper.evaluate(
            seqSnapshot(
                listOf(
                    reply(key = freshKey, at = 10_000L, seq = 500L),
                    reply(key = hexKey(1), at = 1_000L, seq = 11L),
                    reply(key = hexKey(999), at = 500L, seq = 4L),
                ),
                serverSeq = 500L,
            ),
            state,
            serverTime = 10_100L,
        )
        assertTrue("Neither evicted channel nor overflow-covered channel may re-alert", replay.alerts.isEmpty())
    }

    @Test
    fun seqModeRandomizedClockJumpFuzz60ChannelsZeroDuplicatesZeroMisses() {
        val rng = java.util.Random(457_2026L)
        val channels = (1..60).map { hexKey(it) }
        val unread = LinkedHashMap<String, SummaryChatReply>()
        var serverSeq = 0L
        var clock = 10_000_000L

        // Initial random unread state before enabling notifications.
        repeat(40) {
            val k = channels[rng.nextInt(channels.size)]
            serverSeq += 1L
            clock += 100L
            unread[k] = reply(key = k, at = clock, agent = "Bot${k.takeLast(2)}", seq = serverSeq)
        }

        // First poll baselines everything.
        var state = ChatNotificationDeduper.evaluate(
            seqSnapshot(unread.values.toList(), serverSeq),
            ChatDedupState(baselineAt = null, baselineSeq = null),
            serverTime = clock,
        ).also { assertTrue(it.alerts.isEmpty()) }.state

        // Track every reply seq generated after baseline that is NOT hidden behind an overflow burst.
        val alertedChannelSeqs = HashSet<Pair<String, Long>>()
        var maxAlertedOverflowSeq = 0L
        val pendingExpected = LinkedHashMap<String, Long>() // channelKey -> newest seq generated since baseline

        repeat(20_000) {
            // Randomly jump server clock backward or forward by up to 2 hours.
            if (rng.nextInt(8) == 0) {
                clock = (clock + rng.nextInt(14_400_000) - 7_200_000).coerceAtLeast(1_000L)
            } else {
                clock += rng.nextInt(1_000) + 1
            }

            // Randomly generate 0..3 new replies (sometimes a 35-channel burst).
            val count = if (rng.nextInt(250) == 0) 35 else rng.nextInt(3)
            repeat(count) {
                val k = channels[rng.nextInt(channels.size)]
                serverSeq += 1L
                val prevAt = unread[k]?.at ?: 0L
                val at = maxOf(clock, prevAt + 1L)
                unread[k] = reply(key = k, at = at, agent = "Bot${k.takeLast(2)}", seq = serverSeq)
                pendingExpected[k] = serverSeq
            }

            // Randomly mark 0..4 channels read (only ones already handled so we can verify zero misses).
            repeat(rng.nextInt(4)) {
                val handled = unread.keys.filter { k ->
                    val s = unread[k]?.seq ?: 0L
                    val expected = pendingExpected[k]
                    expected == null || s <= maxAlertedOverflowSeq || (k to s) in alertedChannelSeqs
                }
                if (handled.isNotEmpty()) {
                    val drop = handled[rng.nextInt(handled.size)]
                    unread.remove(drop)
                    pendingExpected.remove(drop)
                }
            }

            val snap = seqSnapshot(unread.values.toList(), serverSeq)
            val outcome = ChatNotificationDeduper.evaluate(snap, state, serverTime = clock)
            for (alert in outcome.alerts) {
                if (alert.channelKey == ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY) {
                    val ovSeq = snap.overflowLatestSeq!!
                    assertTrue("Overflow must never re-alert older/same seq ($ovSeq <= $maxAlertedOverflowSeq)", ovSeq > maxAlertedOverflowSeq)
                    maxAlertedOverflowSeq = ovSeq
                } else {
                    val itemSeq = snap.channels!!.first { it.channelKey == alert.channelKey }.seq!!
                    assertTrue(
                        "Duplicate alert for ${alert.channelKey} seq=$itemSeq",
                        alertedChannelSeqs.add(alert.channelKey to itemSeq),
                    )
                }
            }
            state = outcome.state.copy(posted = outcome.state.posted + outcome.alerts.associate { it.channelKey to it.at })

            // Every reply still in unread must now be either baselined, individually alerted, or covered by overflow.
            for ((k, expectedSeq) in pendingExpected) {
                val covered = (k to expectedSeq) in alertedChannelSeqs || expectedSeq <= maxAlertedOverflowSeq
                assertTrue("Missed reply on $k seq=$expectedSeq (maxOv=$maxAlertedOverflowSeq)", covered)
            }
        }
        assertTrue("Fuzz must exercise real alerts", alertedChannelSeqs.size > 1_000)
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
