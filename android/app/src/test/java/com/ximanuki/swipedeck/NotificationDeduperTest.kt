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
        assertEquals("main へマージしますか？", firstAlert.body)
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

    /** What this server sends: the first five as `topCards`, and every card as `pending`. */
    private fun summary(cards: List<SummaryCard>, complete: Boolean = true) = SummaryPayload(
        ok = true,
        pendingCount = cards.size,
        urgentCount = 0,
        topCards = cards.take(5),
        activeWork = emptyList(),
        serverTime = 1L,
        pending = PendingCards(cards, complete),
    )

    private fun waiting(count: Int) = (1..count).map { card(id = "inbox:$it", title = "Card $it") }

    @Test
    fun oneMoreCardIsNewHoweverManyAreWaiting() {
        for (count in listOf(0, 4, 5, 6, 30, 250)) {
            val before = NotificationDeduper.evaluate(summary(waiting(count)), emptySet(), 1L).updatedNotifiedIds
            assertNull("$count waiting: nothing new", NotificationDeduper.evaluate(summary(waiting(count)), before, 2L).alert)

            val added = summary(waiting(count + 1))
            val outcome = NotificationDeduper.evaluate(added, before, 3L)
            assertEquals("$count waiting", listOf("inbox:${count + 1}"), outcome.alert?.newCards?.map { it.id })
            assertTrue("about the new card", "Card ${count + 1}" in outcome.alert!!.let { it.title + it.body })
            assertNull("$count waiting: told once", NotificationDeduper.evaluate(added, outcome.updatedNotifiedIds, 4L).alert)
        }
    }

    @Test
    fun anOlderServerIsJudgedByItsFirstCardsAsBefore() {
        fun legacy(count: Int) = summary(waiting(count)).copy(pending = null)
        val five = NotificationDeduper.evaluate(legacy(5), emptySet(), 1L).updatedNotifiedIds
        assertNull(NotificationDeduper.evaluate(legacy(6), five, 2L).alert)
        val movedUp = summary(waiting(6).drop(1)).copy(pending = null)
        assertEquals(listOf("inbox:6"), NotificationDeduper.evaluate(movedUp, five, 3L).alert?.newCards?.map { it.id })
    }

    /** What the app remembers between checks. */
    private var remembered = emptySet<String>()
    private var coversAll = false

    private fun remember(ids: List<String>, coverAll: Boolean) {
        remembered = ids.toSet()
        coversAll = coverAll
    }

    /** The ids of the cards one check announces: empty when it stays silent. */
    private fun announced(payload: SummaryPayload): List<String> {
        val outcome = NotificationDeduper.evaluate(payload, remembered, 1L, coversAll)
        remember(outcome.updatedNotifiedIds.toList(), outcome.idsCoverAll)
        return outcome.alert?.newCards.orEmpty().map { it.id }
    }

    private val none = emptyList<String>()
    private fun ids(range: IntRange) = range.map { "inbox:$it" }
    private fun legacy(cards: List<SummaryCard>) = summary(cards).copy(pending = null)

    @Test
    fun theFirstCheckAfterAnUpdateSaysNothingAboutCardsThatWereAlreadyWaiting() {
        remember(ids(1..5), coverAll = false) // v0.6.0 remembered only the first five
        assertEquals(none, announced(summary(waiting(30))))
        assertEquals(ids(1..30).toSet(), remembered)
        assertTrue(coversAll)
        assertEquals("one more", ids(31..31), announced(summary(waiting(31))))
    }

    @Test
    fun afterAnUpdateOneUnknownCardAmongTheFirstIsAnnouncedOnce() {
        remember(ids(1..4) + "answered", coverAll = false)
        assertEquals(ids(5..5), announced(summary(waiting(30))))
        assertEquals(ids(1..30).toSet(), remembered)
        assertEquals(none, announced(summary(waiting(30))))
    }

    @Test
    fun aCardThatCameDuringTheUpdateIsAnnouncedOnce() {
        remember(ids(1..3), coverAll = false)
        assertEquals(ids(4..4), announced(summary(waiting(4))))
        assertEquals(none, announced(summary(waiting(4))))
    }

    @Test
    fun withNothingRememberedAllWaitingCardsAreOneAlert() {
        remember(none, coverAll = false)
        assertEquals("確認待ち 30 件", NotificationDeduper.evaluate(summary(waiting(30)), emptySet(), 1L, false).alert?.title)
        assertEquals(ids(1..30), announced(summary(waiting(30))))
        assertEquals(none, announced(summary(waiting(30))))
    }

    @Test
    fun anIncompleteFirstAnswerAfterAnUpdateIsJudgedByTheFirstCardsAndForgetsNothing() {
        remember(ids(1..5), coverAll = false)
        val some = waiting(12).drop(2) // a source with the first two cards did not answer
        assertEquals("6 and 7 are among the first five now", ids(6..7), announced(summary(some, complete = false)))
        assertEquals(ids(1..12).toSet(), remembered)
        assertFalse("still not known to be everything", coversAll)
        assertEquals("later cards stay silent", none, announced(summary(waiting(30))))
        assertTrue(coversAll)
    }

    @Test
    fun withACompleteListOneOrTwoMoreCardsAreOneAlertHoweverManyWait() {
        for (count in listOf(0, 4, 5, 6, 30, 250)) {
            remember(none, coverAll = false)
            announced(summary(waiting(count)))
            assertTrue(coversAll)
            assertEquals("$count waiting", ids(count + 1..count + 1), announced(summary(waiting(count + 1))))
            assertEquals("$count waiting", ids(count + 2..count + 3), announced(summary(waiting(count + 3))))
            assertEquals("$count waiting", none, announced(summary(waiting(count + 3))))
        }
    }

    @Test
    fun goingToAnOlderServerAndBackAnnouncesNothing() {
        remember(none, coverAll = false)
        announced(summary(waiting(30)))
        assertEquals(none, announced(legacy(waiting(30))))
        assertFalse("an older server names only the first", coversAll)
        assertEquals(none, announced(summary(waiting(30))))
        assertTrue(coversAll)
        assertEquals(ids(31..31), announced(summary(waiting(31))))
    }

    @Test
    fun anEmptyListIsRememberedAsWhatItWas() {
        fun after(payload: SummaryPayload, coverAll: Boolean): Boolean {
            remember(ids(1..5), coverAll)
            announced(payload)
            return coversAll
        }
        for (before in listOf(true, false)) {
            assertTrue("complete", after(summary(emptyList()), before))
            assertFalse("older server", after(legacy(emptyList()), before))
            assertEquals("incomplete", before, after(summary(emptyList(), complete = false), before))
            assertEquals("incomplete forgets nothing", ids(1..5).toSet(), remembered)
        }
    }

    @Test
    fun aSourceThatDidNotAnswerMakesNoCardNewAgain() {
        val all = NotificationDeduper.evaluate(summary(waiting(8)), emptySet(), 1L).updatedNotifiedIds
        val some = NotificationDeduper.evaluate(summary(waiting(2), complete = false), all, 2L)
        assertNull(some.alert)
        val none = NotificationDeduper.evaluate(summary(emptyList(), complete = false), some.updatedNotifiedIds, 3L)
        assertNull(none.alert)
        assertNull("back again", NotificationDeduper.evaluate(summary(waiting(8)), none.updatedNotifiedIds, 4L).alert)

        val answered = NotificationDeduper.evaluate(summary(waiting(2)), all, 5L)
        assertEquals("a complete list does forget", setOf("inbox:1", "inbox:2"), answered.updatedNotifiedIds)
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
