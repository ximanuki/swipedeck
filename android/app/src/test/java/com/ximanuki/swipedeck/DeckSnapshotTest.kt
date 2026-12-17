package com.ximanuki.swipedeck

import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** #411: size and value limits on what the page can report through the bridge. */
@RunWith(RobolectricTestRunner::class)
class DeckSnapshotTest {

    private val now = 1_800_000_000_000L
    private val key = "0123456789abcdef0123456789abcdef"

    @Before
    @After
    fun reset() = DeckSnapshot.clear()

    private fun cards(vararg ids: String) =
        DeckSnapshot.reportCards(JSONArray(ids.asList()).toString())

    private fun replies(times: Map<String, Long>) =
        DeckSnapshot.reportReplies(JSONObject(times).toString(), now)

    @Test
    fun keepsTheFrontOfTheQueueUpToTheNotifiedSetSize() {
        cards(*Array(1_000) { "inbox:q$it" })
        assertEquals(List(NotificationPrefsStore.MAX_NOTIFIED_IDS) { "inbox:q$it" }, DeckSnapshot.cardIds)
    }

    @Test
    fun dropsIdsOverTheLengthLimitWithoutCuttingThem() {
        val longest = "a".repeat(DeckSnapshot.MAX_CARD_ID_LENGTH)
        cards(longest, longest + "b", "inbox:ok")
        assertEquals(listOf(longest, "inbox:ok"), DeckSnapshot.cardIds)
    }

    @Test
    fun dropsIdsWithControlCharacters() {
        cards("inbox:a\u0000b", "inbox:a\nb", "inbox:a\u0085b", "inbox:ok")
        assertEquals(listOf("inbox:ok"), DeckSnapshot.cardIds)
    }

    @Test
    fun anEmptyReportIsAReport() {
        cards()
        assertEquals(emptyList<String>(), DeckSnapshot.cardIds)
    }

    @Test
    fun oversizedReportsAreNotParsed() {
        cards("inbox:a")
        replies(mapOf(key to 1_000L))
        val padding = " ".repeat(DeckSnapshot.MAX_REPORT_LENGTH)
        DeckSnapshot.reportCards("""["inbox:b"$padding]""")
        DeckSnapshot.reportReplies("""{"$key":2000$padding}""", now)
        assertEquals(listOf("inbox:a"), DeckSnapshot.cardIds)
        assertEquals(mapOf(key to 1_000L), DeckSnapshot.replies)
    }

    @Test
    fun aFullSetOfLongestIdsFitsInOneReport() {
        val ids = Array(NotificationPrefsStore.MAX_NOTIFIED_IDS) {
            "$it".padStart(DeckSnapshot.MAX_CARD_ID_LENGTH, 'a')
        }
        cards(*ids)
        assertEquals(ids.toList(), DeckSnapshot.cardIds)
    }

    @Test
    fun keepsTheNewestReplyChannelsUpToTheTrackedChannelLimit() {
        val all = (1..5_000).associate { "%032x".format(it) to it.toLong() }
        replies(all.filterValues { it <= 1_500 })
        val kept = DeckSnapshot.replies!!
        assertEquals(ChatNotificationDeduper.MAX_TRACKED_CHANNELS, kept.size)
        assertEquals((1_301L..1_500L).toSet(), kept.values.toSet())
    }

    @Test
    fun acceptsReplyTimesUpToTheClockSkew() {
        replies(mapOf(key to now + DeckSnapshot.MAX_CLOCK_SKEW_MS))
        assertEquals(mapOf(key to now + DeckSnapshot.MAX_CLOCK_SKEW_MS), DeckSnapshot.replies)
    }

    @Test
    fun dropsReplyTimesOutsideTheRange() {
        for (at in listOf(Long.MIN_VALUE, -1L, 0L, now + DeckSnapshot.MAX_CLOCK_SKEW_MS + 1, Long.MAX_VALUE)) {
            replies(mapOf(key to at))
            assertEquals("$at", emptyMap<String, Long>(), DeckSnapshot.replies)
        }
        DeckSnapshot.reportReplies("""{"$key":1e300}""", now)
        assertEquals(emptyMap<String, Long>(), DeckSnapshot.replies)
    }

    @Test
    fun aMalformedFirstReportLeavesNothingReported() {
        DeckSnapshot.reportCards("nope")
        DeckSnapshot.reportReplies(null, now)
        assertNull(DeckSnapshot.cardIds)
        assertNull(DeckSnapshot.replies)
    }
}
