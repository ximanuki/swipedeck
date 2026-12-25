package com.ximanuki.swipedeck

import android.content.Context

class ServerConfigStore(context: Context) {

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun getSavedUrl(): String? {
        val raw = prefs.getString(KEY_SERVER_URL, null)?.trim().orEmpty()
        if (raw.isEmpty()) return null
        return when (val result = ServerUrlValidator.validate(raw)) {
            is ServerUrlResult.Valid -> result.normalizedUrl
            is ServerUrlResult.Invalid -> null
        }
    }

    fun getBuildDefaultUrl(): String? {
        val raw = BuildConfig.DEFAULT_SERVER_URL.trim()
        if (raw.isEmpty()) return null
        return when (val result = ServerUrlValidator.validate(raw)) {
            is ServerUrlResult.Valid -> result.normalizedUrl
            is ServerUrlResult.Invalid -> null
        }
    }

    fun lastDarkTone(fallback: Boolean): Boolean = prefs.getBoolean("last_dark", fallback)

    fun lastCanvas(): String? = prefs.getString("last_canvas", null)

    fun saveCanvas(dark: Boolean, hex: String?) {
        val color = hex?.takeIf { Regex("^#[0-9a-fA-F]{6}$").matches(it) }
        prefs.edit().putBoolean("last_dark", dark).putString("last_canvas", color).apply()
    }

    /** The language the deck was last shown in ("ja" / "en"), for a notice given while no page is there to ask. */
    fun lastLanguage(fallback: String): String = prefs.getString("last_language", null) ?: fallback

    fun saveLanguage(language: String) {
        if (language in setOf("ja", "en")) prefs.edit().putString("last_language", language).apply()
    }

    fun getEffectiveUrl(): String? = getSavedUrl() ?: getBuildDefaultUrl()

    fun saveUrl(rawInput: String): ServerUrlResult {
        val result = ServerUrlValidator.validate(rawInput.trim())
        if (result is ServerUrlResult.Valid) {
            prefs.edit().putString(KEY_SERVER_URL, result.normalizedUrl).apply()
        }
        return result
    }

    fun clearUrl() {
        prefs.edit().remove(KEY_SERVER_URL).apply()
    }

    companion object {
        private const val PREFS_NAME = "swipedeck_prefs"
        private const val KEY_SERVER_URL = "server_url"
    }
}
