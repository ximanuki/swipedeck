package com.ximanuki.swipedeck

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import javax.net.ssl.SSLException

data class SummaryCard(
    val id: String,
    val source: String,
    val bot: String,
    val title: String,
    val ask: String,
    val irreversible: Boolean,
    val expiresAt: Long?,
    val updatedAt: Long,
)

data class ActiveWorkItem(
    val id: String,
    val source: String,
    val bot: String,
    val title: String,
    val status: String,
    val updatedAt: Long,
)

data class SummaryChatReply(
    val agent: String,
    val channelKey: String,
    val channelLabel: String?,
    /** Opening of the newest reply as plain text; omitted when previews are off or on older servers. */
    val text: String?,
    val at: Long,
    /** Monotonic reply sequence from seq-capable servers (`>= 0L`); null on older v0.6.1 servers. */
    val seq: Long? = null,
)

data class SummaryChat(
    val totalUnread: Int,
    val latest: SummaryChatReply?,
    /** Every eligible unread channel (newest first); null on older servers that only send [latest]. */
    val channels: List<SummaryChatReply>? = null,
    /** False when the server truncated [channels] due to size/count limits (or omitted [channels]). */
    val complete: Boolean = false,
    /** Eligible unread channel count (distinct from [totalUnread] message count); null on older servers. */
    val totalChannels: Int? = null,
    /** Newest reply timestamp among channels omitted when [complete] is false; null when complete or older server. */
    val overflowLatestAt: Long? = null,
    /** Current monotonic server reply counter (`>= 0L`, sent even when [totalUnread] == 0); null on older servers. */
    val serverSeq: Long? = null,
    /** Highest `seq` among channels omitted when [complete] is false (`>= 0L`); null when complete or older server. */
    val overflowLatestSeq: Long? = null,
)

data class SummaryPayload(
    val ok: Boolean,
    val pendingCount: Int,
    val urgentCount: Int,
    val topCards: List<SummaryCard>,
    val activeWork: List<ActiveWorkItem>,
    val serverTime: Long,
    /** Every card the owner may be notified about; `null` from a server that sends only [topCards]. */
    val pending: PendingCards? = null,
    /** Null on servers without chat notifications (or when the block is malformed). */
    val chat: SummaryChat? = null,
)

/**
 * `complete` is false when a card source did not answer: a card missing from the list may still be
 * waiting. Only the fields the server sends are filled in (title and ask are blank when it hides them).
 */
data class PendingCards(val cards: List<SummaryCard>, val complete: Boolean)

sealed class SummaryFetchResult {
    data class Success(val payload: SummaryPayload, val rawJson: String) : SummaryFetchResult()
    data class NotSupported(val httpCode: Int) : SummaryFetchResult()
    data class Failure(val message: String) : SummaryFetchResult()
}

/**
 * Fetches `<serverUrl>/api/summary` using built-in `HttpURLConnection` + `org.json.JSONObject`,
 * matching [HealthChecker] safety boundaries (strict URL validation, bounded body, no redirects).
 */
object SummaryClient {

    private const val CONNECT_TIMEOUT_MS = 6_000
    private const val READ_TIMEOUT_MS = 6_000
    private const val MAX_BODY_BYTES = 128 * 1024

    fun fetch(rawServerUrl: String): SummaryFetchResult {
        val validated = when (val res = ServerUrlValidator.validate(rawServerUrl.trim())) {
            is ServerUrlResult.Valid -> res
            is ServerUrlResult.Invalid -> return SummaryFetchResult.Failure(res.message)
        }

        val summaryUrl = "${validated.normalizedUrl}/api/summary"
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(summaryUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Accept", "application/json")
                setRequestProperty("User-Agent", "SWIPEDECK-Android/${BuildConfig.VERSION_NAME}")
            }

            val code = conn.responseCode
            if (code == HttpURLConnection.HTTP_NOT_FOUND || code == 501) {
                return SummaryFetchResult.NotSupported(code)
            }
            if (code != HttpURLConnection.HTTP_OK) {
                return SummaryFetchResult.Failure("HTTP $code")
            }

            val body = readBounded(conn)
            val payload = parseSummaryJson(body)
                ?: return SummaryFetchResult.Failure("Invalid /api/summary JSON payload")
            if (!payload.ok) {
                return SummaryFetchResult.Failure("Server reported ok=false")
            }
            SummaryFetchResult.Success(payload = payload, rawJson = body)
        } catch (e: SSLException) {
            SummaryFetchResult.Failure("TLS error: ${e.message ?: "SSL"}")
        } catch (e: Exception) {
            SummaryFetchResult.Failure(e.message ?: e.javaClass.simpleName)
        } finally {
            conn?.disconnect()
        }
    }

    fun parseSummaryJson(body: String): SummaryPayload? {
        if (body.isBlank()) return null
        val json = try {
            JSONObject(body)
        } catch (_: Exception) {
            return null
        }

        if (!json.has("ok") || json.isNull("ok")) return null
        val ok = json.opt("ok") as? Boolean ?: return null
        if (!ok) return null

        val pendingCount = parseNonNegativeInt(json, "pendingCount") ?: return null
        if (!json.has("topCards") || json.isNull("topCards")) return null
        val topCardsArray = json.optJSONArray("topCards") ?: return null

        val topCards = parseTopCards(topCardsArray)
        val activeWork = parseActiveWork(json.optJSONArray("activeWork"))
        val urgentCount = parseNonNegativeInt(json, "urgentCount") ?: topCards.count { it.irreversible }
        val serverTime = json.optLong("serverTime", 0L)

        return SummaryPayload(
            ok = ok,
            pendingCount = pendingCount,
            urgentCount = urgentCount,
            topCards = topCards,
            activeWork = activeWork,
            serverTime = serverTime,
            pending = json.optJSONObject("pending")?.let { pending ->
                val cards = pending.optJSONArray("cards") ?: return@let null
                PendingCards(cards = parseTopCards(cards), complete = pending.optBoolean("complete", false))
            },
            chat = parseChat(json.optJSONObject("chat")),
        )
    }

    /** A missing or malformed chat block never invalidates the card part of the summary. */
    private fun parseChat(obj: JSONObject?): SummaryChat? {
        if (obj == null) return null
        val totalUnread = parseNonNegativeInt(obj, "totalUnread") ?: return null
        val latest = parseChatReply(obj.optJSONObject("latest"))
        val channelsArray = obj.optJSONArray("channels")
        val channels = channelsArray?.let { arr ->
            val list = ArrayList<SummaryChatReply>(arr.length())
            for (i in 0 until arr.length()) {
                parseChatReply(arr.optJSONObject(i))?.let { list += it }
            }
            list
        }
        val complete = if (channels != null) obj.optBoolean("complete", false) else false
        val totalChannels = parseNonNegativeInt(obj, "totalChannels")
        val rawOverflowAt = obj.opt("overflowLatestAt")
        val overflowLatestAt = ((rawOverflowAt as? Long) ?: (rawOverflowAt as? Int)?.toLong())?.takeIf { it > 0L }
        val serverSeq = parseNonNegativeLong(obj, "serverSeq")
        val overflowLatestSeq = parseNonNegativeLong(obj, "overflowLatestSeq")
        return SummaryChat(
            totalUnread = totalUnread,
            latest = latest,
            channels = channels,
            complete = complete,
            totalChannels = totalChannels,
            overflowLatestAt = overflowLatestAt,
            serverSeq = serverSeq,
            overflowLatestSeq = overflowLatestSeq,
        )
    }

    private fun parseChatReply(item: JSONObject?): SummaryChatReply? {
        if (item == null) return null
        val agent = (item.opt("agent") as? String)?.trim().orEmpty()
        val channelKey = item.opt("channelKey") as? String ?: ""
        val rawAt = item.opt("at")
        val at = (rawAt as? Long) ?: (rawAt as? Int)?.toLong() ?: 0L
        if (agent.isEmpty() || channelKey.isEmpty() || at <= 0L) return null
        return SummaryChatReply(
            agent = agent,
            channelKey = channelKey,
            channelLabel = (item.opt("channelLabel") as? String)?.trim()?.takeIf { it.isNotEmpty() },
            text = (item.opt("text") as? String)?.trim()?.takeIf { it.isNotEmpty() },
            at = at,
            seq = parseNonNegativeLong(item, "seq"),
        )
    }

    private fun parseNonNegativeLong(obj: JSONObject, key: String): Long? {
        if (!obj.has(key) || obj.isNull(key)) return null
        val raw = obj.opt(key) ?: return null
        return when (raw) {
            is Int -> raw.toLong().takeIf { it >= 0L }
            is Long -> raw.takeIf { it >= 0L }
            else -> null
        }
    }

    private fun parseNonNegativeInt(obj: JSONObject, key: String): Int? {
        if (!obj.has(key) || obj.isNull(key)) return null
        val raw = obj.opt(key) ?: return null
        return when (raw) {
            is Int -> raw.takeIf { it >= 0 }
            is Long -> raw.takeIf { it in 0L..Int.MAX_VALUE.toLong() }?.toInt()
            else -> null
        }
    }

    private fun parseTopCards(array: JSONArray?): List<SummaryCard> {
        if (array == null) return emptyList()
        val list = ArrayList<SummaryCard>(array.length())
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            val id = item.optString("id", "").trim()
            if (id.isEmpty()) continue
            val expiresAt = parseNullableLong(item, "expiresAt")
            list += SummaryCard(
                id = id,
                source = item.optString("source", "").trim(),
                bot = item.optString("bot", "").trim(),
                title = item.optString("title", "").trim(),
                ask = item.optString("ask", "").trim(),
                irreversible = item.optBoolean("irreversible", false),
                expiresAt = expiresAt,
                updatedAt = item.optLong("updatedAt", 0L),
            )
        }
        return list
    }

    private fun parseActiveWork(array: JSONArray?): List<ActiveWorkItem> {
        if (array == null) return emptyList()
        val list = ArrayList<ActiveWorkItem>(array.length())
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            val id = item.optString("id", "").trim()
            val title = item.optString("title", "").trim()
            if (id.isEmpty() && title.isEmpty()) continue
            list += ActiveWorkItem(
                id = id,
                source = item.optString("source", "").trim(),
                bot = item.optString("bot", "").trim(),
                title = title,
                status = item.optString("status", "").trim(),
                updatedAt = item.optLong("updatedAt", 0L),
            )
        }
        return list
    }

    private fun parseNullableLong(obj: JSONObject, key: String): Long? {
        if (!obj.has(key) || obj.isNull(key)) return null
        val raw = obj.opt(key) ?: return null
        return when (raw) {
            is Number -> raw.toLong()
            is String -> raw.trim().toLongOrNull()
            else -> null
        }
    }

    private fun readBounded(conn: HttpURLConnection): String {
        val stream = BufferedInputStream(conn.inputStream)
        val out = ByteArrayOutputStream()
        val buf = ByteArray(4096)
        var total = 0
        stream.use { input ->
            while (total < MAX_BODY_BYTES) {
                val read = input.read(buf, 0, minOf(buf.size, MAX_BODY_BYTES - total))
                if (read <= 0) break
                out.write(buf, 0, read)
                total += read
            }
        }
        return out.toString(Charsets.UTF_8.name())
    }
}
