package com.ximanuki.swipedeck

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONObject
import java.security.SecureRandom

/**
 * SharedPreferences store for notification toggles, bounded notified-card deduplication IDs,
 * and cached `/api/summary` state for home-screen widget rendering.
 */
class NotificationPrefsStore(context: Context) {

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun SharedPreferences.Editor.persist(sync: Boolean) {
        if (sync) commit() else apply()
    }

    fun isNotificationsEnabled(): Boolean = prefs.getBoolean(KEY_NOTIFICATIONS_ENABLED, false)

    fun setNotificationsEnabled(enabled: Boolean, sync: Boolean = false) {
        val wasEnabled = isNotificationsEnabled()
        prefs.edit().apply {
            putBoolean(KEY_NOTIFICATIONS_ENABLED, enabled)
            if (!enabled) {
                putBoolean(KEY_LIVE_MONITOR_ENABLED, false)
            } else if (!wasEnabled) {
                // Re-enabling after OFF must re-baseline on the next check without bursting offline replies.
                clearChatDedupKeys()
            }
        }.persist(sync)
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

    fun clearNotifiedCardIds(sync: Boolean = true) {
        prefs.edit().remove(KEY_NOTIFIED_CARD_IDS).remove(KEY_NOTIFIED_IDS_COVER_ALL).persist(sync)
    }

    fun isCardsNeedRebaseline(): Boolean = prefs.getBoolean(KEY_CARDS_NEED_REBASELINE, false)

    fun setCardsNeedRebaseline(needed: Boolean, sync: Boolean = true) {
        if (needed == isCardsNeedRebaseline()) return
        prefs.edit().putBoolean(KEY_CARDS_NEED_REBASELINE, needed).persist(sync)
    }

    fun hasRequestedNotificationPermission(): Boolean =
        prefs.getBoolean(KEY_PERMISSION_ASKED, false)

    fun setRequestedNotificationPermission(asked: Boolean, sync: Boolean = false) {
        if (asked == hasRequestedNotificationPermission()) return
        prefs.edit().putBoolean(KEY_PERMISSION_ASKED, asked).persist(sync)
    }

    fun getLastEffectivePermission(): Boolean? =
        if (prefs.contains(KEY_LAST_EFFECTIVE_PERMISSION)) {
            prefs.getBoolean(KEY_LAST_EFFECTIVE_PERMISSION, false)
        } else {
            null
        }

    fun setLastEffectivePermission(effective: Boolean, sync: Boolean = false) {
        if (getLastEffectivePermission() == effective) return
        prefs.edit().putBoolean(KEY_LAST_EFFECTIVE_PERMISSION, effective).persist(sync)
    }

    /** Per-device 256-bit random hex token minted once and attached only to our notification PendingIntents. */
    fun getOrCreateTapToken(): String {
        val existing = prefs.getString(KEY_TAP_TOKEN, null)
        if (!existing.isNullOrEmpty() && existing.length == 64) return existing
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        val hex = bytes.joinToString("") { "%02x".format(it) }
        prefs.edit().putString(KEY_TAP_TOKEN, hex).commit()
        return hex
    }

    fun getLastServerUrl(): String? = prefs.getString(KEY_LAST_SERVER_URL, null)

    fun saveLastServerUrl(url: String, sync: Boolean = true) {
        if (url == getLastServerUrl()) return
        prefs.edit().putString(KEY_LAST_SERVER_URL, url).persist(sync)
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
        val notifiedSeq = LinkedHashMap<String, Long>()
        runCatching {
            val json = JSONObject(prefs.getString(KEY_CHAT_NOTIFIED_SEQ, null) ?: "{}")
            for (key in json.keys()) {
                val seq = json.optLong(key, 0L)
                if (seq > 0L) notifiedSeq[key] = seq
            }
        }
        val posted = LinkedHashMap<String, Long>()
        val rawPosted = prefs.getString(KEY_CHAT_POSTED_MAP, null)
        if (rawPosted != null) {
            runCatching {
                val json = JSONObject(rawPosted)
                for (key in json.keys()) {
                    val at = json.optLong(key, 0L)
                    if (at > 0L) posted[key] = at
                }
            }
        } else {
            val legacyKey = prefs.getString(KEY_CHAT_POSTED_CHANNEL, null)
            val legacyAt = prefs.getLong(KEY_CHAT_POSTED_AT, 0L)
            if (legacyKey != null && legacyAt > 0L) posted[legacyKey] = legacyAt
        }
        val baselineAt = when {
            prefs.contains(KEY_CHAT_BASELINE_AT) -> prefs.getLong(KEY_CHAT_BASELINE_AT, 0L)
            prefs.contains(KEY_CHAT_NOTIFIED_AT) -> 0L
            else -> null
        }
        val baselineSeq = if (prefs.contains(KEY_CHAT_BASELINE_SEQ)) {
            prefs.getLong(KEY_CHAT_BASELINE_SEQ, -1L).takeIf { it >= 0L }
        } else {
            null
        }
        return ChatDedupState(
            notifiedAt = notifiedAt,
            posted = posted,
            baselineAt = baselineAt,
            notifiedSeq = notifiedSeq,
            baselineSeq = baselineSeq,
        )
    }

    /** Persists chat dedup state. Uses synchronous `commit()` on background checks (`sync = true`). */
    fun saveChatDedupState(state: ChatDedupState, sync: Boolean = true) {
        // No baseline yet (neither seq nor legacy): writing anything would make the next check look like a later one.
        if (state.baselineAt == null && state.baselineSeq == null) return
        val protectedKeys = state.posted.keys + ChatNotificationDeduper.OVERFLOW_CHANNEL_KEY
        val postedJson = JSONObject()
        for ((key, at) in ChatNotificationDeduper.boundChannels(state.posted, protectedKeys)) postedJson.put(key, at)
        prefs.edit().apply {
            if (state.baselineAt != null) {
                val notifiedJson = JSONObject()
                for ((key, at) in ChatNotificationDeduper.boundChannels(state.notifiedAt, protectedKeys)) notifiedJson.put(key, at)
                putString(KEY_CHAT_NOTIFIED_AT, notifiedJson.toString())
                putLong(KEY_CHAT_BASELINE_AT, state.baselineAt)
            }
            if (state.baselineSeq != null) {
                val notifiedSeqJson = JSONObject()
                for ((key, seq) in ChatNotificationDeduper.boundChannels(state.notifiedSeq, protectedKeys)) notifiedSeqJson.put(key, seq)
                putString(KEY_CHAT_NOTIFIED_SEQ, notifiedSeqJson.toString())
                putLong(KEY_CHAT_BASELINE_SEQ, state.baselineSeq)
            }
            putString(KEY_CHAT_POSTED_MAP, postedJson.toString())
            remove(KEY_CHAT_POSTED_CHANNEL)
            remove(KEY_CHAT_POSTED_AT)
        }.persist(sync)
    }

    private fun SharedPreferences.Editor.clearChatDedupKeys(): SharedPreferences.Editor = this
        .remove(KEY_CHAT_NOTIFIED_AT)
        .remove(KEY_CHAT_BASELINE_AT)
        .remove(KEY_CHAT_NOTIFIED_SEQ)
        .remove(KEY_CHAT_BASELINE_SEQ)
        .remove(KEY_CHAT_POSTED_MAP)
        .remove(KEY_CHAT_POSTED_CHANNEL)
        .remove(KEY_CHAT_POSTED_AT)

    fun clearChatDedupState(sync: Boolean = true) {
        prefs.edit().clearChatDedupKeys().persist(sync)
    }

    fun clearLastSummary(sync: Boolean = true) {
        prefs.edit().remove(KEY_LAST_SUMMARY_JSON).remove(KEY_LAST_UPDATED_AT).persist(sync)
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
        private const val KEY_CARDS_NEED_REBASELINE = "cards_need_rebaseline"
        private const val KEY_PERMISSION_ASKED = "notification_permission_asked"
        private const val KEY_LAST_EFFECTIVE_PERMISSION = "last_effective_permission"
        private const val KEY_CHAT_NOTIFIED_AT = "chat_notified_at"
        private const val KEY_CHAT_BASELINE_AT = "chat_baseline_at"
        private const val KEY_CHAT_NOTIFIED_SEQ = "chat_notified_seq"
        private const val KEY_CHAT_BASELINE_SEQ = "chat_baseline_seq"
        private const val KEY_CHAT_POSTED_MAP = "chat_posted_map"
        private const val KEY_CHAT_POSTED_CHANNEL = "chat_posted_channel"
        private const val KEY_CHAT_POSTED_AT = "chat_posted_at"
        private const val KEY_LAST_SERVER_URL = "last_server_url"
        private const val KEY_TAP_TOKEN = "tap_token"
        private const val KEY_LAST_SUMMARY_JSON = "last_summary_json"
        private const val KEY_LAST_UPDATED_AT = "last_updated_at"
        const val MAX_NOTIFIED_IDS = 200
    }
}
