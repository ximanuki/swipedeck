package com.ximanuki.swipedeck

import android.content.Context
import org.json.JSONObject

/**
 * SharedPreferences store for notification toggles, bounded notified-card deduplication IDs,
 * and cached `/api/summary` state for home-screen widget rendering.
 */
class NotificationPrefsStore(context: Context) {

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun isNotificationsEnabled(): Boolean = prefs.getBoolean(KEY_NOTIFICATIONS_ENABLED, false)

    fun setNotificationsEnabled(enabled: Boolean) {
        prefs.edit().apply {
            putBoolean(KEY_NOTIFICATIONS_ENABLED, enabled)
            if (!enabled) {
                putBoolean(KEY_LIVE_MONITOR_ENABLED, false)
            }
        }.apply()
    }

    fun isLiveMonitorEnabled(): Boolean =
        isNotificationsEnabled() && prefs.getBoolean(KEY_LIVE_MONITOR_ENABLED, false)

    fun setLiveMonitorEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_LIVE_MONITOR_ENABLED, enabled).apply()
    }

    fun getNotifiedCardIds(): Set<String> {
        val stored = prefs.getStringSet(KEY_NOTIFIED_CARD_IDS, null) ?: return emptySet()
        return LinkedHashSet(stored)
    }

    fun saveNotifiedCardIds(ids: Set<String>) {
        val bounded = if (ids.size <= MAX_NOTIFIED_IDS) {
            LinkedHashSet(ids)
        } else {
            LinkedHashSet(ids.toList().takeLast(MAX_NOTIFIED_IDS))
        }
        prefs.edit().putStringSet(KEY_NOTIFIED_CARD_IDS, bounded).apply()
    }

    fun clearNotifiedCardIds() {
        prefs.edit().remove(KEY_NOTIFIED_CARD_IDS).apply()
    }

    /** Waiting cards that were loaded in the deck when the owner last left it. */
    fun getSeenCardIds(): Set<String> =
        prefs.getStringSet(KEY_SEEN_CARD_IDS, null)?.toSet() ?: emptySet()

    fun saveSeenCardIds(ids: Collection<String>) {
        prefs.edit().apply {
            if (ids.isEmpty()) {
                remove(KEY_SEEN_CARD_IDS)
            } else {
                putStringSet(KEY_SEEN_CARD_IDS, ids.take(MAX_NOTIFIED_IDS).toCollection(LinkedHashSet()))
            }
        }.apply()
    }

    /** Card ids behind the decision notification currently shown (empty when none). */
    fun getPostedDecisionCardIds(): Set<String> =
        prefs.getStringSet(KEY_POSTED_CARD_IDS, null)?.toSet() ?: emptySet()

    fun savePostedDecisionCardIds(ids: Set<String>) {
        prefs.edit().apply {
            if (ids.isEmpty()) remove(KEY_POSTED_CARD_IDS) else putStringSet(KEY_POSTED_CARD_IDS, LinkedHashSet(ids))
        }.apply()
    }

    fun getChatDedupState(): ChatDedupState {
        val notifiedAt = LinkedHashMap<String, Long>()
        runCatching {
            val json = JSONObject(prefs.getString(KEY_CHAT_NOTIFIED_AT, null) ?: "{}")
            for (key in json.keys()) {
                val at = json.optLong(key, 0L)
                if (at > 0L) notifiedAt[key] = at
            }
        }
        val postedKey = prefs.getString(KEY_CHAT_POSTED_CHANNEL, null)
        val postedAt = prefs.getLong(KEY_CHAT_POSTED_AT, 0L)
        val posted = if (postedKey != null && postedAt > 0L) ChatPosted(postedKey, postedAt) else null
        val baselineAt = when {
            prefs.contains(KEY_CHAT_BASELINE_AT) -> prefs.getLong(KEY_CHAT_BASELINE_AT, 0L)
            prefs.contains(KEY_CHAT_NOTIFIED_AT) -> 0L
            else -> null
        }
        return ChatDedupState(notifiedAt = notifiedAt, posted = posted, baselineAt = baselineAt)
    }

    fun saveChatDedupState(state: ChatDedupState) {
        // No baseline yet: writing anything would make the next check look like a later one.
        val baselineAt = state.baselineAt ?: return
        val json = JSONObject()
        for ((key, at) in ChatNotificationDeduper.boundChannels(state.notifiedAt)) json.put(key, at)
        prefs.edit().apply {
            putString(KEY_CHAT_NOTIFIED_AT, json.toString())
            putLong(KEY_CHAT_BASELINE_AT, baselineAt)
            val posted = state.posted
            if (posted == null) {
                remove(KEY_CHAT_POSTED_CHANNEL)
                remove(KEY_CHAT_POSTED_AT)
            } else {
                putString(KEY_CHAT_POSTED_CHANNEL, posted.channelKey)
                putLong(KEY_CHAT_POSTED_AT, posted.at)
            }
        }.apply()
    }

    fun getLastSummaryJson(): String? = prefs.getString(KEY_LAST_SUMMARY_JSON, null)

    fun getLastUpdatedAt(): Long = prefs.getLong(KEY_LAST_UPDATED_AT, 0L)

    fun saveLastSummary(rawJson: String, updatedAtMs: Long) {
        prefs.edit()
            .putString(KEY_LAST_SUMMARY_JSON, rawJson)
            .putLong(KEY_LAST_UPDATED_AT, updatedAtMs)
            .apply()
    }

    fun getLastSummaryPayload(): SummaryPayload? {
        val raw = getLastSummaryJson() ?: return null
        return SummaryClient.parseSummaryJson(raw)
    }

    companion object {
        private const val PREFS_NAME = "swipedeck_notification_prefs"
        private const val KEY_NOTIFICATIONS_ENABLED = "notifications_enabled"
        private const val KEY_LIVE_MONITOR_ENABLED = "live_monitor_enabled"
        private const val KEY_NOTIFIED_CARD_IDS = "notified_card_ids"
        private const val KEY_SEEN_CARD_IDS = "seen_card_ids"
        private const val KEY_POSTED_CARD_IDS = "posted_decision_card_ids"
        private const val KEY_CHAT_NOTIFIED_AT = "chat_notified_at"
        private const val KEY_CHAT_BASELINE_AT = "chat_baseline_at"
        private const val KEY_CHAT_POSTED_CHANNEL = "chat_posted_channel"
        private const val KEY_CHAT_POSTED_AT = "chat_posted_at"
        private const val KEY_LAST_SUMMARY_JSON = "last_summary_json"
        private const val KEY_LAST_UPDATED_AT = "last_updated_at"
        const val MAX_NOTIFIED_IDS = 200
    }
}
