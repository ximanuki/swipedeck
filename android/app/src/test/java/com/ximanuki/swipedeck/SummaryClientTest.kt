package com.ximanuki.swipedeck

import com.sun.net.httpserver.HttpServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.net.InetSocketAddress

@RunWith(RobolectricTestRunner::class)
class SummaryClientTest {

    @Test
    fun parsesFullSummaryPayloadIncludingUrgentAndActiveWork() {
        val json = """
            {
              "ok": true,
              "pendingCount": 2,
              "urgentCount": 1,
              "topCards": [
                {
                  "id": "189:e4068",
                  "source": "orca",
                  "bot": "Forge",
                  "title": "本番 DB マイグレーション実行",
                  "ask": "DROP COLUMN を含むマイグレーションを適用しますか？",
                  "irreversible": true,
                  "expiresAt": 1796715000000,
                  "updatedAt": 1796714900000
                },
                {
                  "id": "189:e4069",
                  "source": "linear",
                  "bot": "Review",
                  "title": "PR #42 マージ承認",
                  "ask": "main ブランチへマージしてよろしいですか？",
                  "irreversible": false,
                  "expiresAt": null,
                  "updatedAt": 1796714850000
                }
              ],
              "activeWork": [
                {
                  "id": "work-1",
                  "source": "orca",
                  "bot": "Builder",
                  "title": "Android APK ビルド中",
                  "status": "running",
                  "updatedAt": 1796714880000
                }
              ],
              "serverTime": 1796714950000
            }
        """.trimIndent()

        val payload = SummaryClient.parseSummaryJson(json)
        assertNotNull(payload)
        payload!!
        assertTrue(payload.ok)
        assertEquals(2, payload.pendingCount)
        assertEquals(1, payload.urgentCount)
        assertEquals(1796714950000L, payload.serverTime)
        assertEquals(2, payload.topCards.size)
        assertEquals("189:e4068", payload.topCards[0].id)
        assertEquals("Forge", payload.topCards[0].bot)
        assertTrue(payload.topCards[0].irreversible)
        assertEquals(1796715000000L, payload.topCards[0].expiresAt)
        assertFalse(payload.topCards[1].irreversible)
        assertNull(payload.topCards[1].expiresAt)
        assertEquals(1, payload.activeWork.size)
        assertEquals("Builder", payload.activeWork[0].bot)
    }

    @Test
    fun readsEveryPendingCardAndDoesWithoutThemOnOlderServers() {
        val cards = """[{"id":"inbox:1","bot":"Forge","title":"T","ask":"A","irreversible":true,"expiresAt":5},{"id":"inbox:2","bot":"Muse"}]"""
        fun parse(extra: String) = SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":2,"topCards":[]$extra}""")!!

        val pending = parse(""","pending":{"cards":$cards,"complete":true}""").pending!!
        assertTrue(pending.complete)
        assertEquals(listOf("inbox:1", "inbox:2"), pending.cards.map { it.id })
        assertTrue(pending.cards[0].irreversible)
        assertEquals(5L, pending.cards[0].expiresAt)
        assertEquals("previews are off: nothing but the agent", listOf("Muse", "", ""), pending.cards[1].let { listOf(it.bot, it.title, it.ask) })
        assertNull(pending.cards[1].expiresAt)

        assertFalse("unknown is not complete", parse(""","pending":{"cards":[]}""").pending!!.complete)
        for (none in listOf("", ""","pending":null""", ""","pending":[]""", ""","pending":{"cards":null}""")) assertNull(none, parse(none).pending)
    }

    @Test
    fun returnsNullOnMalformedOrUnrelatedJson() {
        assertNull(SummaryClient.parseSummaryJson(""))
        assertNull(SummaryClient.parseSummaryJson("{not json"))
        assertNull(SummaryClient.parseSummaryJson("""{"hello":"world"}"""))
    }

    @Test
    fun rejectsPartialOrSchemaInvalidPayloadsInsteadOfTreatingAsAllClear() {
        // Must never treat {"ok":true} or missing required fields as pendingCount = 0 ("All clear").
        assertNull(SummaryClient.parseSummaryJson("""{"ok":true}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":0}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":true,"topCards":[]}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"pendingCount":0,"topCards":[]}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":false,"pendingCount":0,"topCards":[]}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":"true","pendingCount":0,"topCards":[]}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":null,"topCards":[]}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":-1,"topCards":[]}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":1.5,"topCards":[]}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":"0","topCards":[]}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":0,"topCards":null}"""))
        assertNull(SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":0,"topCards":{}}"""))

        // Explicit valid empty summary must still succeed.
        val validEmpty = SummaryClient.parseSummaryJson("""{"ok":true,"pendingCount":0,"topCards":[]}""")
        assertNotNull(validEmpty)
        assertTrue(validEmpty!!.ok)
        assertEquals(0, validEmpty.pendingCount)
        assertEquals(0, validEmpty.urgentCount)
        assertTrue(validEmpty.topCards.isEmpty())
    }

    @Test
    fun fetchRejectsPartialOkOnlyResponseAsFailure() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/summary") { exchange ->
            val bytes = """{"ok":true}""".toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val baseUrl = "http://127.0.0.1:${server.address.port}"
            val result = SummaryClient.fetch(baseUrl)
            assertTrue("Expected Failure on partial {\"ok\":true}, got $result", result is SummaryFetchResult.Failure)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun fetchesSummaryOverHttpAndHandles404And500Gracefully() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        var statusCode = 200
        var responseBody = """{"ok":true,"pendingCount":1,"urgentCount":0,"topCards":[{"id":"c1","source":"orca","bot":"Forge","title":"Confirm deploy","ask":"Deploy build?","irreversible":false,"expiresAt":null,"updatedAt":100}],"activeWork":[],"serverTime":123}"""
        server.createContext("/api/summary") { exchange ->
            val bytes = responseBody.toByteArray(Charsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(statusCode, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val baseUrl = "http://127.0.0.1:${server.address.port}"

            // 200 OK
            val okResult = SummaryClient.fetch(baseUrl)
            assertTrue("Expected Success, got $okResult", okResult is SummaryFetchResult.Success)
            okResult as SummaryFetchResult.Success
            assertEquals(1, okResult.payload.pendingCount)
            assertEquals("c1", okResult.payload.topCards.single().id)

            // 404 Not Found (older server fallback)
            statusCode = 404
            responseBody = """{"error":"not found"}"""
            val notSupported = SummaryClient.fetch(baseUrl)
            assertTrue("Expected NotSupported, got $notSupported", notSupported is SummaryFetchResult.NotSupported)
            assertEquals(404, (notSupported as SummaryFetchResult.NotSupported).httpCode)

            // 500 Internal Server Error
            statusCode = 500
            responseBody = """{"error":"boom"}"""
            val failure = SummaryClient.fetch(baseUrl)
            assertTrue("Expected Failure, got $failure", failure is SummaryFetchResult.Failure)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun rejectsInvalidServerUrlBeforeOpeningSocket() {
        val result = SummaryClient.fetch("javascript:alert(1)")
        assertTrue(result is SummaryFetchResult.Failure)
    }

    @Test
    fun parsesChatSeqFieldsIncludingZeroAndRejectsInvalidTypes() {
        val key = "a".repeat(32)
        // Empty server with serverSeq=0 MUST parse 0L (not null) so Android knows it is seq-capable.
        val emptyZero = SummaryClient.parseSummaryJson(
            """{"ok":true,"pendingCount":0,"topCards":[],"chat":{"totalUnread":0,"latest":null,"serverSeq":0}}""",
        )!!.chat!!
        assertEquals(0L, emptyZero.serverSeq)
        assertNull(emptyZero.overflowLatestSeq)

        // Non-zero seq, overflowLatestSeq, and item.seq=0 (v0.6.1 legacy row) all parse cleanly.
        val populated = SummaryClient.parseSummaryJson(
            """{"ok":true,"pendingCount":0,"topCards":[],"chat":{"totalUnread":2,"totalChannels":35,"complete":false,"serverSeq":42,"overflowLatestSeq":10,"latest":{"agent":"Forge","channelKey":"$key","at":1000,"seq":0},"channels":[{"agent":"Forge","channelKey":"$key","at":1000,"seq":0}]}}""",
        )!!.chat!!
        assertEquals(42L, populated.serverSeq)
        assertEquals(10L, populated.overflowLatestSeq)
        assertEquals(0L, populated.latest?.seq)
        assertEquals(0L, populated.channels?.single()?.seq)

        // Legacy v0.6.1 server omits seq fields -> null.
        val legacy = SummaryClient.parseSummaryJson(
            """{"ok":true,"pendingCount":0,"topCards":[],"chat":{"totalUnread":1,"latest":{"agent":"Forge","channelKey":"$key","at":1000}}}""",
        )!!.chat!!
        assertNull(legacy.serverSeq)
        assertNull(legacy.overflowLatestSeq)
        assertNull(legacy.latest?.seq)

        // Negative, float, and string values are rejected as null.
        val malformed = SummaryClient.parseSummaryJson(
            """{"ok":true,"pendingCount":0,"topCards":[],"chat":{"totalUnread":1,"serverSeq":-1,"overflowLatestSeq":"10","latest":{"agent":"Forge","channelKey":"$key","at":1000,"seq":1.5}}}""",
        )!!.chat!!
        assertNull(malformed.serverSeq)
        assertNull(malformed.overflowLatestSeq)
        assertNull(malformed.latest?.seq)
    }
}
