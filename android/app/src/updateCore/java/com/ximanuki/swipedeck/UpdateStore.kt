package com.ximanuki.swipedeck

import android.content.SharedPreferences
import androidx.core.content.edit
import java.util.concurrent.TimeUnit

internal class UpdateStore(private val prefs: SharedPreferences, origin: String, version: Long) {
    private val key = "$origin/$version"
    private val day = TimeUnit.DAYS.toMillis(1)
    private val minute = TimeUnit.MINUTES.toMillis(1)

    fun due(now: Long): Boolean = prefs.getLong("$key/next", 0) - now !in 1..day

    fun checked(now: Long, success: Boolean) {
        val delay = if (success) day else
            (prefs.getLong("$key/retry", minute / 2) * 2).coerceAtMost(day)
        prefs.edit {
            putLong("$key/next", now + delay)
            putLong("$key/retry", if (success) minute / 2 else delay)
        }
    }

    fun dismiss(code: Long) = prefs.edit { putLong("$key/skipped", code) }
    fun dismissed(code: Long) = prefs.getLong("$key/skipped", 0) == code
}
