package com.ximanuki.swipedeck

import org.json.JSONArray
import org.json.JSONObject

/**
 * What the loaded page last reported through `window.SwipedeckAndroid`: the waiting cards it loaded
 * and the unread replies it knows of (#411). Read once in `MainActivity.onPause`, so that only what
 * the deck had at that moment counts as seen; anything arriving later is announced as usual.
 * Process-local on purpose.
 */
object DeckSnapshot {

    /** In queue order. */
    @Volatile
    var cardIds: List<String> = emptyList()
        private set

    /** Newest unread reply time per channel key; null until the page has reported once. */
    @Volatile
    var replies: Map<String, Long>? = null
        private set

    /** `json`: array of card ids. A malformed report keeps the previous one. */
    fun reportCards(json: String?) {
        val array = runCatching { JSONArray(json.orEmpty()) }.getOrNull() ?: return
        val ids = LinkedHashSet<String>()
        for (i in 0 until array.length()) {
            // The dedupe state holds no more than this.
            if (ids.size >= NotificationPrefsStore.MAX_NOTIFIED_IDS) break
            val id = (array.opt(i) as? String)?.trim()
            if (!id.isNullOrEmpty()) ids += id
        }
        cardIds = ids.toList()
    }

    /** `json`: object of channel key to newest unread reply time (ms). */
    fun reportReplies(json: String?) {
        val obj = runCatching { JSONObject(json.orEmpty()) }.getOrNull() ?: return
        val next = LinkedHashMap<String, Long>()
        for (key in obj.keys()) {
            val at = (obj.opt(key) as? Number)?.toLong() ?: continue
            if (at > 0L && OpenTarget.isChannelKey(key)) next[key] = at
        }
        replies = next
    }

    internal fun clear() {
        cardIds = emptyList()
        replies = null
    }
}
