package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class SummaryChatParsingTest {

    private fun parse(chatField: String): SummaryPayload =
        SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":0,"topCards":[]$chatField}""")!!

    @Test
    fun parsesChatBlockWithReplyOpening() {
        val payload = parse(
            ""","chat":{"totalUnread":2,"latest":{"agent":"Forge","channelKey":"${"a".repeat(32)}","channelLabel":"相談","text":"完了です","at":1796715000000}}""",
        )
        val chat = payload.chat
        assertNotNull(chat)
        assertEquals(2, chat!!.totalUnread)
        assertEquals(
            SummaryChatReply("Forge", "a".repeat(32), "相談", "完了です", 1796715000000L),
            chat.latest,
        )
    }

    @Test
    fun optionalFieldsMayBeAbsent() {
        val payload = parse(""","chat":{"totalUnread":1,"latest":{"agent":"Forge","channelKey":"k","at":5}}""")
        val latest = payload.chat!!.latest!!
        assertNull(latest.channelLabel)
        assertNull(latest.text)
    }

    @Test
    fun emptyUnreadStateParses() {
        assertEquals(SummaryChat(0, null), parse(""","chat":{"totalUnread":0,"latest":null}""").chat)
    }

    @Test
    fun oldServerWithoutChatBlockParsesAsNull() {
        assertNull(parse("").chat)
    }

    @Test
    fun malformedChatBlockDoesNotBreakTheCardSummary() {
        assertNull(parse(""","chat":"nope"""").chat)
        assertNull(parse(""","chat":null""").chat)
        assertNull(parse(""","chat":{"totalUnread":-1}""").chat)
        assertNull(parse(""","chat":{"latest":{}}""").chat)
        assertNull(parse(""","chat":{"totalUnread":1,"latest":{"agent":"","channelKey":"k","at":5}}""").chat!!.latest)
        assertNull(parse(""","chat":{"totalUnread":1,"latest":{"agent":"Forge","channelKey":"k","at":"soon"}}""").chat!!.latest)
    }
}
