package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationDeduperTest {

    private fun card(
        id: String,
        bot: String = "Forge",
        title: String = "確認リクエスト",
        ask: String = "実行してよろしいですか？",
        irreversible: Boolean = false,
        expiresAt: Long? = null,
    ) = SummaryCard(
        id = id,
        source = "orca",
        bot = bot,
        title = title,
        ask = ask,
        irreversible = irreversible,
        expiresAt = expiresAt,
        updatedAt = 1_000L,
    )

    @Test
    fun notifiesNewSingleCardOnPendingChannelAndDeduplicatesRepeatPolls() {
        val now = 1_700_000_000_000L
        val payload = SummaryPayload(
            ok = true,
            pendingCount = 1,
            urgentCount = 0,
            topCards = listOf(
                card(
                    id = "189:a1",
                    bot = "Forge",
                    title = "PR #12 マージ",
                    ask = "main へマージしますか？",
                    expiresAt = now + 300_000L, // 5 min away -> not urgent
                ),
            ),
            activeWork = emptyList(),
            serverTime = now,
        )

        val first = NotificationDeduper.evaluate(payload, emptySet(), now)
        val firstAlert = first.alert
        assertNotNull(firstAlert)
        firstAlert!!
        assertEquals(NotificationChannelKind.PENDING, firstAlert.channel)
        assertTrue(firstAlert.title.contains("Forge"))
        assertTrue(firstAlert.title.contains("PR #12"))
        // Notification text stops at the question title; the question body is not shown (#411).
        assertFalse(firstAlert.title.contains("main へマージしますか？"))
        assertFalse(firstAlert.body.contains("main へマージしますか？"))
        assertEquals("新しい質問が届きました", firstAlert.body)
        assertEquals(setOf("189:a1"), first.updatedNotifiedIds)
        assertFalse(first.shouldCancelNotifications)

        // Second poll with same pending card must NOT notify again
        val second = NotificationDeduper.evaluate(payload, first.updatedNotifiedIds, now + 5_000L)
        assertNull(second.alert)
        assertEquals(setOf("189:a1"), second.updatedNotifiedIds)
        assertFalse(second.shouldCancelNotifications)
    }

    @Test
    fun prunesResolvedCardsAndClearsAllWhenPendingReachesZero() {
        val now = 1_700_000_000_000L
        val card1 = card(id = "c1", title = "Task 1")
        val card2 = card(id = "c2", title = "Task 2")

        // Previously saw c1 and c2; now c1 is resolved and only c2 remains
        val onlyCard2 = SummaryPayload(
            ok = true,
            pendingCount = 1,
            urgentCount = 0,
            topCards = listOf(card2),
            activeWork = emptyList(),
            serverTime = now,
        )
        val afterResolve = NotificationDeduper.evaluate(onlyCard2, setOf("c1", "c2"), now)
        assertNull(afterResolve.alert)
        assertEquals(setOf("c2"), afterResolve.updatedNotifiedIds)

        // When pendingCount reaches 0, cancel notification and clear tracked IDs
        val empty = SummaryPayload(
            ok = true,
            pendingCount = 0,
            urgentCount = 0,
            topCards = emptyList(),
            activeWork = emptyList(),
            serverTime = now,
        )
        val cleared = NotificationDeduper.evaluate(empty, afterResolve.updatedNotifiedIds, now)
        assertNull(cleared.alert)
        assertTrue(cleared.shouldCancelNotifications)
        assertEquals(emptySet<String>(), cleared.updatedNotifiedIds)

        // If c1 appears again later as a fresh pending card, it notifies cleanly
        val reappeared = SummaryPayload(
            ok = true,
            pendingCount = 1,
            urgentCount = 0,
            topCards = listOf(card1),
            activeWork = emptyList(),
            serverTime = now + 10_000L,
        )
        val notifiedAgain = NotificationDeduper.evaluate(reappeared, cleared.updatedNotifiedIds, now + 10_000L)
        assertNotNull(notifiedAgain.alert)
    }

    @Test
    fun selectsUrgentChannelForIrreversibleOrExpiringWithin60Seconds() {
        val now = 1_700_000_000_000L

        val irreversiblePayload = SummaryPayload(
            ok = true,
            pendingCount = 2,
            urgentCount = 1,
            topCards = listOf(
                card(id = "normal-1", title = "Regular"),
                card(id = "danger-1", bot = "Ops", title = "本番削除", ask = "テーブルを削除しますか？", irreversible = true),
            ),
            activeWork = emptyList(),
            serverTime = now,
        )
        val irreversibleOutcome = NotificationDeduper.evaluate(irreversiblePayload, emptySet(), now)
        val urgentAlert = irreversibleOutcome.alert
        assertNotNull(urgentAlert)
        urgentAlert!!
        assertEquals(NotificationChannelKind.URGENT, urgentAlert.channel)
        assertTrue(urgentAlert.title.contains("2"))
        assertTrue(urgentAlert.body.contains("Ops"))

        val expiringSoonPayload = SummaryPayload(
            ok = true,
            pendingCount = 1,
            urgentCount = 1,
            topCards = listOf(
                card(id = "exp-1", irreversible = false, expiresAt = now + 45_000L),
            ),
            activeWork = emptyList(),
            serverTime = now,
        )
        val expiringOutcome = NotificationDeduper.evaluate(expiringSoonPayload, emptySet(), now)
        assertNotNull(expiringOutcome.alert)
        assertEquals(NotificationChannelKind.URGENT, expiringOutcome.alert!!.channel)
    }

    @Test
    fun keepsTrackedNotifiedIdsBounded() {
        val now = 1_700_000_000_000L
        val cards = (1..250).map { idx -> card(id = "card-$idx", title = "Card $idx") }
        val payload = SummaryPayload(
            ok = true,
            pendingCount = cards.size,
            urgentCount = 0,
            topCards = cards,
            activeWork = emptyList(),
            serverTime = now,
        )
        val outcome = NotificationDeduper.evaluate(payload, emptySet(), now)
        assertEquals(NotificationDeduper.MAX_TRACKED_IDS, outcome.updatedNotifiedIds.size)
    }
}
