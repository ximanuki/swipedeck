package com.ximanuki.swipedeck

import android.content.Intent
import android.net.Uri

/**
 * Where a notification tap should land (#411).
 *
 * The wire form carried in [EXTRA_OPEN_TARGET] is `card:<cardId>` or `chat:<agent>:<channelKey>`.
 * `MainActivity` is exported, so any app can send this extra: every value is re-validated here (same
 * rules as `src/shared/notify.ts`) and only ever becomes query parameters on the configured server URL.
 */
sealed class OpenTarget {
    data class Card(val cardId: String) : OpenTarget()
    data class Chat(val agent: String, val channelKey: String) : OpenTarget()

    fun toExtra(): String = when (this) {
        is Card -> "$CARD_PREFIX$cardId"
        is Chat -> "$CHAT_PREFIX$agent:$channelKey"
    }

    private fun queryParameters(): List<Pair<String, String>> = when (this) {
        is Card -> listOf("open" to "card", "id" to cardId)
        is Chat -> listOf("open" to "chat", "agent" to agent, "channel" to channelKey)
    }

    /** `/?open=…` handed to the already loaded page via `window.__swipedeckOpen`. */
    fun webPath(): String =
        "/?" + queryParameters().joinToString("&") { (key, value) -> "$key=${Uri.encode(value)}" }

    /** Full URL on the configured server, or null when that server URL is missing or invalid. */
    fun buildUrl(serverUrl: String?): String? {
        if (serverUrl == null) return null
        val validated = ServerUrlValidator.validate(serverUrl) as? ServerUrlResult.Valid ?: return null
        val base = Uri.parse(validated.normalizedUrl)
        val builder = base.buildUpon()
            .encodedPath(base.encodedPath.orEmpty().trimEnd('/') + "/")
            .clearQuery()
            .fragment(null)
        for ((key, value) in queryParameters()) builder.appendQueryParameter(key, value)
        val url = builder.build().toString()
        return url.takeIf { OriginGuard.isSameOrigin(it, validated.normalizedUrl) }
    }

    companion object {
        const val EXTRA_OPEN_TARGET = "com.ximanuki.swipedeck.EXTRA_OPEN_TARGET"

        private const val CARD_PREFIX = "card:"
        private const val CHAT_PREFIX = "chat:"

        // The longest valid value is well under this (64-char agent + 32-char key); anything larger
        // is rejected before any parsing.
        internal const val MAX_RAW_LENGTH = 512

        /** Same limit as `NOTIFY_AGENT_MAX` in `src/shared/notify.ts`. */
        private const val MAX_AGENT_LENGTH = 64

        // Whitespace in the bot segment is rejected by [isJsWhitespace]: `\s` means different sets of
        // characters in JS, the JVM and ART.
        private val cardIdRegex =
            Regex("^(?:inbox:[A-Za-z0-9_-]{1,64}|orca:[^/?#:]+:[0-9]{1,9})$")
        private const val ORCA_PREFIX = "orca:"

        /** JS counts UTF-16 units (no `u` flag), JVM regex quantifiers count code points. */
        private const val MAX_BOT_LENGTH = 64
        private val channelRegex = Regex("^[0-9a-f]{32}$")

        fun card(cardId: String?): Card? {
            if (cardId == null || !cardIdRegex.matches(cardId)) return null
            if (cardId.any { isJsWhitespace(it) || isUnsafeChar(it) }) return null
            if (hasUnpairedSurrogate(cardId)) return null
            if (cardId.startsWith(ORCA_PREFIX) &&
                cardId.lastIndexOf(':') - ORCA_PREFIX.length > MAX_BOT_LENGTH
            ) {
                return null
            }
            return Card(cardId)
        }

        fun chat(agent: String?, channelKey: String?): Chat? {
            if (agent == null || channelKey == null) return null
            if (agent.all(::isJsWhitespace) || agent.length > MAX_AGENT_LENGTH || agent.any(::isUnsafeChar)) return null
            if (hasUnpairedSurrogate(agent) || !isChannelKey(channelKey)) return null
            return Chat(agent, channelKey)
        }

        fun isChannelKey(value: String): Boolean = channelRegex.matches(value)

        fun parse(raw: String?): OpenTarget? {
            if (raw.isNullOrEmpty() || raw.length > MAX_RAW_LENGTH) return null
            return when {
                raw.startsWith(CARD_PREFIX) -> card(raw.substring(CARD_PREFIX.length))
                raw.startsWith(CHAT_PREFIX) -> {
                    val rest = raw.substring(CHAT_PREFIX.length)
                    // The channel key never contains ':', so an agent name may.
                    val split = rest.lastIndexOf(':')
                    if (split <= 0) null else chat(rest.substring(0, split), rest.substring(split + 1))
                }
                else -> null
            }
        }

        /** True when the intent claims to carry a target, valid or not. */
        fun isPresentIn(intent: Intent?): Boolean =
            intent != null && runCatching { intent.hasExtra(EXTRA_OPEN_TARGET) }.getOrDefault(false)

        /**
         * The validated target of a fresh notification tap. Intents replayed from the recents list are
         * ignored so reopening the app later does not jump to an old card.
         */
        fun fromIntent(intent: Intent?): OpenTarget? {
            if (intent == null) return null
            if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
            // A hostile extras bundle may fail to unparcel; treat that as "no target".
            return parse(runCatching { intent.getStringExtra(EXTRA_OPEN_TARGET) }.getOrNull())
        }

        /**
         * What JS `\s` and `String.prototype.trim()` treat as whitespace, so this side accepts exactly
         * what the page router accepts. `Char.isWhitespace` differs (it misses U+FEFF, for one).
         */
        private fun isJsWhitespace(ch: Char): Boolean = when (ch) {
            '\t', '\n', '\u000B', '\u000C', '\r', ' ', '\u00A0', '\u1680', in '\u2000'..'\u200A',
            '\u2028', '\u2029', '\u202F', '\u205F', '\u3000', '\uFEFF',
            -> true
            else -> false
        }

        /**
         * A lone surrogate has no UTF-8 form: `Uri.encode` turns it into `?`, so the page router would
         * see (and may reject) a different value than the one validated here.
         */
        private fun hasUnpairedSurrogate(value: String): Boolean =
            value.codePoints().anyMatch { it in 0xD800..0xDFFF }

        private fun isUnsafeChar(ch: Char): Boolean =
            ch.isISOControl() || ch == '\u2028' || ch == '\u2029'
    }
}
