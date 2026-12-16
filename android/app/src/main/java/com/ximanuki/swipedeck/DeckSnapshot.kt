package com.ximanuki.swipedeck

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the loaded page last reported through `window.SwipedeckAndroid`: the waiting cards it loaded
 * and the unread replies it knows of (#411). Read once in `MainActivity.onPause`, so that only what
 * the deck had at that moment counts as seen; anything arriving later is announced as usual.
 * Process-local on purpose.
 *
 * Reports come from a web page and end up in SharedPreferences, so their size and values are bounded
 * here. Whatever is dropped is simply not treated as seen, i.e. it may be announced later.
 */
object DeckSnapshot {

    /**
     * Longer reports are dropped before they are parsed on the main thread. Same size as the largest
     * `/api/summary` body [SummaryClient] reads, and enough for a full set of
     * [NotificationPrefsStore.MAX_NOTIFIED_IDS] ids of [MAX_CARD_ID_LENGTH] each (about 101 Ki).
     */
    internal const val MAX_REPORT_LENGTH = 128 * 1024

    /**
     * Same limit as a whole deep-link target in [OpenTarget]; real ids (`inbox:<id>`,
     * `orca:<bot>:<n>`) stay under 100. A longer id is dropped, not cut: a cut id is another card.
     */
    internal const val MAX_CARD_ID_LENGTH = OpenTarget.MAX_RAW_LENGTH

    /**
     * Reply times are stamped by the server and compared with this device's clock. Five minutes
     * absorbs ordinary drift between the two. Kept short because an accepted future time silences
     * its channel until then, while a wrongly dropped one only costs a repeated notification.
     */
    internal const val MAX_CLOCK_SKEW_MS = 5 * 60_000L

    /** In queue order; null until the page has reported once. */
    @Volatile
    var cardIds: List<String>? = null
        private set

    /** Newest unread reply time per channel key; null until the page has reported once. */
    @Volatile
    var replies: Map<String, Long>? = null
        private set

    /** `json`: array of card ids. A malformed or oversized report keeps the previous one. */
    fun reportCards(json: String?) {
        if (json == null || json.length > MAX_REPORT_LENGTH) return
        val array = runCatching { JSONArray(json) }.getOrNull() ?: return
        val ids = LinkedHashSet<String>()
        for (i in 0 until array.length()) {
            // As many as the notified-card set holds; the front of the queue wins.
            if (ids.size >= NotificationPrefsStore.MAX_NOTIFIED_IDS) break
            val id = (array.opt(i) as? String)?.trim()
            if (id.isNullOrEmpty() || id.length > MAX_CARD_ID_LENGTH || id.any(Char::isISOControl)) continue
            ids += id
        }
        cardIds = ids.toList()
    }

    /** `json`: object of channel key to newest unread reply time (ms). */
    fun reportReplies(json: String?, nowMs: Long = System.currentTimeMillis()) {
        if (json == null || json.length > MAX_REPORT_LENGTH) return
        val obj = runCatching { JSONObject(json) }.getOrNull() ?: return
        val latestAllowed = nowMs + MAX_CLOCK_SKEW_MS
        val next = LinkedHashMap<String, Long>()
        for (key in obj.keys()) {
            val at = (obj.opt(key) as? Number)?.toLong() ?: continue
            if (at in 1L..latestAllowed && OpenTarget.isChannelKey(key)) next[key] = at
        }
        replies = ChatNotificationDeduper.boundChannels(next)
    }

    internal fun clear() {
        cardIds = null
        replies = null
    }
}
