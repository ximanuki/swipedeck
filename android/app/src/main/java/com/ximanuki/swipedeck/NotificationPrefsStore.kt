package com.ximanuki.swipedeck

import android.content.Context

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

    /** [DedupeOutcome.idsCoverAll] of the stored ids. v0.6.0 and earlier left ids without it. */
    fun notifiedIdsCoverAll(): Boolean = prefs.getBoolean(KEY_NOTIFIED_IDS_COVER_ALL, false)

    /**
     * Written to disk at once, before the notification is shown: a process killed in between must not
     * announce the same cards again. Both values go in one write, so they always belong together.
     * [NotificationDeduper] keeps the set bounded.
     */
    fun saveNotifiedCardIds(ids: Set<String>, coverAll: Boolean) {
        if (ids == getNotifiedCardIds() && coverAll == notifiedIdsCoverAll()) return
        prefs.edit()
            .putStringSet(KEY_NOTIFIED_CARD_IDS, LinkedHashSet(ids))
            .putBoolean(KEY_NOTIFIED_IDS_COVER_ALL, coverAll)
            .commit()
    }

    fun clearNotifiedCardIds() {
        prefs.edit().remove(KEY_NOTIFIED_CARD_IDS).remove(KEY_NOTIFIED_IDS_COVER_ALL).apply()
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
        private const val KEY_NOTIFIED_IDS_COVER_ALL = "notified_ids_cover_all"
        private const val KEY_LAST_SUMMARY_JSON = "last_summary_json"
        private const val KEY_LAST_UPDATED_AT = "last_updated_at"
        const val MAX_NOTIFIED_IDS = 200
    }
}
