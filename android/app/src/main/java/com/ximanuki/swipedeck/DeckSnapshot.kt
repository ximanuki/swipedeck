package com.ximanuki.swipedeck

import org.json.JSONArray
import org.json.JSONObject

/**
 * Bounded process-local snapshot of waiting cards and unread replies last displayed by the deck
 * WebView while in the foreground.
 *
 * Committed into [NotificationPrefsStore] only when the user leaves a visible deck (`onPause`),
 * preventing background polls from bursting items already seen on screen without hiding arrivals
 * that land after backgrounding.
 */
object DeckSnapshot {

    internal const val MAX_REPORT_LENGTH = 128 * 1024
    internal const val MAX_CARD_ID_LENGTH = OpenTarget.MAX_RAW_LENGTH
    internal const val MAX_CLOCK_SKEW_MS = 5 * 60_000L

    data class SeenCards(
        val ids: List<String>,
        val complete: Boolean,
    )

    data class SeenReplies(
        val serverSeq: Long?,
        val replyAt: Map<String, Long>,
        val replySeq: Map<String, Long>,
    )

    @Volatile
    var cards: SeenCards? = null
        private set

    @Volatile
    var replies: SeenReplies? = null
        private set

    /**
     * Accepts `{"ids":[...],"complete":bool}` or a raw JSON array `[...]` (treated as incomplete).
     * Oversized or malformed payloads are ignored, keeping the previous snapshot intact.
     */
    fun reportCards(json: String?) {
        if (json == null || json.length > MAX_REPORT_LENGTH) return
        val trimmed = json.trim()
        if (trimmed.isEmpty()) return
        val array: JSONArray
        val complete: Boolean
        if (trimmed.startsWith("[")) {
            array = runCatching { JSONArray(trimmed) }.getOrNull() ?: return
            complete = false
        } else {
            val obj = runCatching { JSONObject(trimmed) }.getOrNull() ?: return
            array = obj.optJSONArray("ids") ?: return
            complete = obj.optBoolean("complete", false)
        }
        val ids = LinkedHashSet<String>()
        for (i in 0 until array.length()) {
            if (ids.size >= NotificationPrefsStore.MAX_NOTIFIED_IDS) break
            val id = (array.opt(i) as? String)?.trim()
            if (id.isNullOrEmpty() || id.length > MAX_CARD_ID_LENGTH || id.any(::isUnsafeChar)) continue
            ids += id
        }
        cards = SeenCards(
            ids = ids.toList(),
            complete = complete && array.length() <= NotificationPrefsStore.MAX_NOTIFIED_IDS,
        )
    }

    /**
     * Accepts `{"serverSeq":n?,"channels":{"<32hex>":{"at":ms,"seq":n?}}}` or a flat
     * `{"<32hex>":ms}` map. Invalid keys, negative seqs, and timestamps skewed >5 min ahead
     * of device time are rejected.
     */
    fun reportReplies(json: String?, nowMs: Long = System.currentTimeMillis()) {
        if (json == null || json.length > MAX_REPORT_LENGTH) return
        val obj = runCatching { JSONObject(json) }.getOrNull() ?: return
        val latestAllowed = nowMs + MAX_CLOCK_SKEW_MS
        val serverSeq = parseNonNegativeLong(obj, "serverSeq")
        val channelsObj = obj.optJSONObject("channels")
        val nextAt = LinkedHashMap<String, Long>()
        val nextSeq = LinkedHashMap<String, Long>()
        if (channelsObj != null) {
            for (key in channelsObj.keys()) {
                if (!OpenTarget.isChannelKey(key)) continue
                val entry = channelsObj.optJSONObject(key) ?: continue
                val at = parseNonNegativeLong(entry, "at")
                if (at != null && at in 1L..latestAllowed) {
                    nextAt[key] = at
                }
                val seq = parseNonNegativeLong(entry, "seq")
                if (seq != null && seq >= 1L) {
                    nextSeq[key] = seq
                }
            }
        } else {
            for (key in obj.keys()) {
                if (!OpenTarget.isChannelKey(key)) continue
                val at = parseNonNegativeLong(obj, key)
                if (at != null && at in 1L..latestAllowed) {
                    nextAt[key] = at
                }
            }
        }
        replies = SeenReplies(
            serverSeq = serverSeq,
            replyAt = ChatNotificationDeduper.boundChannels(nextAt),
            replySeq = ChatNotificationDeduper.boundChannels(nextSeq),
        )
    }

    fun clear() {
        cards = null
        replies = null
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

    private fun isUnsafeChar(ch: Char): Boolean =
        ch.isISOControl() || ch == '\u2028' || ch == '\u2029'
}
