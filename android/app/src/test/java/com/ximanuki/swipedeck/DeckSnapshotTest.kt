package com.ximanuki.swipedeck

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
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Bounded foreground seen-state parsing, validation, clock-skew guard, and reset tests. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DeckSnapshotTest {

    private val chA = "a".repeat(32)
    private val chB = "b".repeat(32)

    @Before
    fun setUp() {
        DeckSnapshot.clear()
    }

    @After
    fun tearDown() {
        DeckSnapshot.clear()
    }

    @Test
    fun parsesCardsObjectAndRejectsOversizedMalformedAndUnsafeIds() {
        val valid = JSONObject()
            .put("ids", JSONArray(listOf("inbox:1", "orca:Forge:2", "bad\nid", "", "x".repeat(600))))
            .put("complete", true)
            .toString()
        DeckSnapshot.reportCards(valid)
        assertEquals(DeckSnapshot.SeenCards(listOf("inbox:1", "orca:Forge:2"), complete = true), DeckSnapshot.cards)

        // Malformed or oversized payloads preserve the previous snapshot.
        DeckSnapshot.reportCards("{broken")
        DeckSnapshot.reportCards("[" + "\"a\",".repeat(40_000) + "]")
        assertEquals(listOf("inbox:1", "orca:Forge:2"), DeckSnapshot.cards?.ids)
    }

    @Test
    fun completeCardReportBecomesPartialOnlyWhenTruncated() {
        fun report(count: Int) {
            val ids = JSONArray((1..count).map { "inbox:$it" })
            DeckSnapshot.reportCards(JSONObject().put("ids", ids).put("complete", true).toString())
        }
        report(NotificationPrefsStore.MAX_NOTIFIED_IDS)
        assertTrue(DeckSnapshot.cards!!.complete)
        report(250)
        assertEquals(NotificationPrefsStore.MAX_NOTIFIED_IDS, DeckSnapshot.cards?.ids?.size)
        assertFalse(DeckSnapshot.cards!!.complete)
    }

    @Test
    fun parsesRepliesWithServerSeqAndRejectsInvalidKeysOrFutureClockSkew() {
        val now = 1_700_000_000_000L
        val payload = JSONObject()
            .put("serverSeq", 42L)
            .put(
                "channels",
                JSONObject()
                    .put(chA, JSONObject().put("at", now - 1_000L).put("seq", 42L))
                    .put(chB, JSONObject().put("at", now + DeckSnapshot.MAX_CLOCK_SKEW_MS + 60_000L).put("seq", 41L))
                    .put("not-a-channel-key", JSONObject().put("at", now).put("seq", 99L)),
            )
            .toString()
        DeckSnapshot.reportReplies(payload, nowMs = now)
        val snap = DeckSnapshot.replies
        assertNotNull(snap)
        snap!!
        assertEquals(42L, snap.serverSeq)
        assertEquals(mapOf(chA to (now - 1_000L)), snap.replyAt)
        assertEquals(mapOf(chA to 42L, chB to 41L), snap.replySeq)

        // Oversized payload is ignored without clearing previous state.
        DeckSnapshot.reportReplies("{\"channels\":{" + " ".repeat(DeckSnapshot.MAX_REPORT_LENGTH + 10) + "}}", nowMs = now)
        assertEquals(42L, DeckSnapshot.replies?.serverSeq)

        DeckSnapshot.clear()
        assertNull(DeckSnapshot.cards)
        assertNull(DeckSnapshot.replies)
    }

    @Test
    fun supportsLegacyFlatReplyMapAndCapsChannelCount() {
        val now = 1_700_000_000_000L
        val obj = JSONObject()
        for (i in 1..250) {
            obj.put(i.toString(16).padStart(32, '0'), now - i * 1_000L)
        }
        DeckSnapshot.reportReplies(obj.toString(), nowMs = now)
        val snap = DeckSnapshot.replies!!
        assertNull(snap.serverSeq)
        assertEquals(NotificationPrefsStore.MAX_NOTIFIED_IDS, snap.replyAt.size)
        assertTrue(snap.replySeq.isEmpty())
    }
}
