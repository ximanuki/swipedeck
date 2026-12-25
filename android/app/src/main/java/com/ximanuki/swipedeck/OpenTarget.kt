package com.ximanuki.swipedeck

import android.content.Intent
import android.net.Uri
import java.security.MessageDigest

/**
 * Validated deep-link target carried by a notification tap.
 *
 * Wire format in [EXTRA_OPEN_TARGET]: `card:<cardId>`, `chat:<agent>:<channelKey>`, `cards`, or `chats`.
 * `MainActivity` is exported, so every incoming extra is re-validated against the same rules as
 * `NOTIFY_CARD_ID_RE` / `NOTIFY_CHANNEL_RE` in `src/shared/notify.ts` and only ever becomes query
 * parameters on the configured server URL.
 */
sealed class OpenTarget {
    data class Card(val cardId: String) : OpenTarget()
    data class Chat(val agent: String, val channelKey: String) : OpenTarget()
    data object Cards : OpenTarget()
    data object Chats : OpenTarget()
    /** Validated target paired with whether it came from this app's own notification PendingIntent. */
    data class IntentOpen(val target: OpenTarget, val trusted: Boolean)

    /** True for aggregate summary notifications (`cards` / `chats`) that require a trusted tap token. */
    val isAggregate: Boolean get() = this is Cards || this is Chats

    fun toExtra(): String = when (this) {
        is Card -> "$CARD_PREFIX$cardId"
        is Chat -> "$CHAT_PREFIX$agent:$channelKey"
        Cards -> CARDS_EXTRA
        Chats -> CHATS_EXTRA
    }

    private fun queryParameters(): List<Pair<String, String>> = when (this) {
        is Card -> listOf("open" to "card", "id" to cardId)
        is Chat -> listOf("open" to "chat", "agent" to agent, "channel" to channelKey)
        Cards -> listOf("open" to "cards")
        Chats -> listOf("open" to "chats")
    }

    /** `/?open=…` handed to an already loaded page via `window.__swipedeckOpen`. */
    fun webPath(): String =
        "/?" + queryParameters().joinToString("&") { (key, value) -> "$key=${Uri.encode(value)}" }

    /** Full same-origin URL on the configured server, or null when missing or invalid. */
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
        /** Per-device random secret stamped only onto this app's immutable notification PendingIntents. */
        const val EXTRA_TAP_TOKEN = "com.ximanuki.swipedeck.EXTRA_TAP_TOKEN"

        private const val CARD_PREFIX = "card:"
        private const val CHAT_PREFIX = "chat:"
        private const val CARDS_EXTRA = "cards"
        private const val CHATS_EXTRA = "chats"
        private const val ORCA_PREFIX = "orca:"

        internal const val MAX_RAW_LENGTH = 512

        /** Matches `NOTIFY_AGENT_MAX` and the bot-segment limit of `NOTIFY_CARD_ID_RE`. */
        private const val MAX_AGENT_LENGTH = 64

        // Matches NOTIFY_CARD_ID_RE in src/shared/notify.ts (allows spaces inside Orca bot names;
        // control characters, unpaired surrogates, and all-whitespace bot names are rejected below).
        private val cardIdRegex =
            Regex("^(?:inbox:[A-Za-z0-9_-]{1,64}|orca:[^/?#:]+:[0-9]{1,9})$")
        private val channelRegex = Regex("^[0-9a-f]{32}$")

        fun card(cardId: String?): Card? {
            if (cardId == null || !cardIdRegex.matches(cardId)) return null
            if (cardId.any(::isUnsafeChar) || hasUnpairedSurrogate(cardId)) return null
            if (cardId.startsWith(ORCA_PREFIX)) {
                val bot = cardId.substring(ORCA_PREFIX.length, cardId.lastIndexOf(':'))
                // JS counts UTF-16 code units; reject empty, >64 units, or all-whitespace bot names.
                if (bot.isEmpty() || bot.length > MAX_AGENT_LENGTH || bot.all(::isJsWhitespace)) return null
            }
            return Card(cardId)
        }

        fun chat(agent: String?, channelKey: String?): Chat? {
            if (agent == null || channelKey == null) return null
            if (agent.isEmpty() || agent.all(::isJsWhitespace) || agent.length > MAX_AGENT_LENGTH || agent.any(::isUnsafeChar)) {
                return null
            }
            if (hasUnpairedSurrogate(agent) || !isChannelKey(channelKey)) return null
            return Chat(agent, channelKey)
        }

        fun isChannelKey(value: String): Boolean = channelRegex.matches(value)

        fun parse(raw: String?): OpenTarget? {
            if (raw.isNullOrEmpty() || raw.length > MAX_RAW_LENGTH) return null
            return when {
                raw == CARDS_EXTRA -> Cards
                raw == CHATS_EXTRA -> Chats
                raw.startsWith(CARD_PREFIX) -> card(raw.substring(CARD_PREFIX.length))
                raw.startsWith(CHAT_PREFIX) -> {
                    val rest = raw.substring(CHAT_PREFIX.length)
                    // Channel keys are 32 hex chars (never contain ':'), so an agent name may contain ':'.
                    val split = rest.lastIndexOf(':')
                    if (split <= 0) null else chat(rest.substring(0, split), rest.substring(split + 1))
                }
                else -> null
            }
        }

        /**
         * Returns the validated target of a fresh tap. Replayed recents intents are ignored so
         * reopening the app later does not jump back to an old card or chat.
         */
        fun fromIntent(intent: Intent?): OpenTarget? {
            if (intent == null) return null
            if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
            return parse(runCatching { intent.getStringExtra(EXTRA_OPEN_TARGET) }.getOrNull())
        }

        /**
         * Parses an incoming Intent target and checks whether it carries this device's private tap
         * token. External apps can still pass a validated target, but only this app's own notification
         * PendingIntent gets `trusted = true`.
         */
        fun fromIntentWithTrust(intent: Intent?, expectedTapToken: String?): IntentOpen? {
            val target = fromIntent(intent) ?: return null
            val supplied = runCatching { intent?.getStringExtra(EXTRA_TAP_TOKEN) }.getOrNull()
            val trusted = !expectedTapToken.isNullOrEmpty() &&
                !supplied.isNullOrEmpty() &&
                MessageDigest.isEqual(
                    expectedTapToken.toByteArray(Charsets.UTF_8),
                    supplied.toByteArray(Charsets.UTF_8),
                )
            return IntentOpen(target = target, trusted = trusted)
        }

        private fun isJsWhitespace(ch: Char): Boolean = when (ch) {
            '\t', '\n', '\u000B', '\u000C', '\r', ' ', '\u00A0', '\u1680', in '\u2000'..'\u200A',
            '\u2028', '\u2029', '\u202F', '\u205F', '\u3000', '\uFEFF',
            -> true
            else -> false
        }

        private fun hasUnpairedSurrogate(value: String): Boolean =
            value.codePoints().anyMatch { it in 0xD800..0xDFFF }

        private fun isUnsafeChar(ch: Char): Boolean =
            ch.isISOControl() || ch == '\u2028' || ch == '\u2029'
    }
}
