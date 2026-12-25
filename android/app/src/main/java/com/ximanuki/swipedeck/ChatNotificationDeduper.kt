package com.ximanuki.swipedeck

/** The chat notification currently shown in the shade. */
data class ChatPosted(val channelKey: String, val at: Long)

data class ChatDedupState(
    /** Newest reply timestamp already handled, per channel key. */
    val notifiedAt: Map<String, Long> = emptyMap(),
    val posted: ChatPosted? = null,
    /**
     * Replies at or before this time were already waiting at the first check and are never announced.
     * Null until that first check has happened (fresh install, or update from an older APK).
     */
    val baselineAt: Long? = 0L,
)

data class ChatAlert(
    val channelKey: String,
    /** Null when the sender name cannot be a deep link: tapping then opens the deck. */
    val target: OpenTarget.Chat?,
    val at: Long,
    val title: String,
    val body: String,
)

data class ChatDedupOutcome(
    val alert: ChatAlert?,
    /** `posted` is only carried over or cleared here; the caller sets it once it really posts. */
    val state: ChatDedupState,
    val shouldCancel: Boolean,
)

/**
 * Pure deduplication for agent-reply notifications, keyed by channel and reply time.
 *
 * - The same `latest.at` of a channel is announced once; a newer one is announced again.
 * - `totalUnread == 0`, or the posted channel leaving `latest` (read or muted), cancels the shown
 *   notification without forgetting what was already announced.
 * - A server without the `chat` block changes nothing.
 * - The very first check only records a baseline, so old unread replies never burst on install or update.
 */
object ChatNotificationDeduper {

    const val MAX_TRACKED_CHANNELS = NotificationPrefsStore.MAX_NOTIFIED_IDS
    private const val TEXT_MAX_CODE_POINTS = 80

    fun evaluate(chat: SummaryChat?, state: ChatDedupState): ChatDedupOutcome {
        if (chat == null) return ChatDedupOutcome(null, state, shouldCancel = false)

        if (chat.totalUnread <= 0) {
            return ChatDedupOutcome(
                null,
                state.copy(posted = null, baselineAt = state.baselineAt ?: 0L),
                shouldCancel = true,
            )
        }

        val latest = chat.latest ?: return ChatDedupOutcome(null, state, shouldCancel = false)
        if (!OpenTarget.isChannelKey(latest.channelKey)) {
            return ChatDedupOutcome(null, state, shouldCancel = false)
        }
        // `latest` is the newest unread reply, so its timestamp covers older unread channels too.
        val baselineAt = state.baselineAt
            ?: return ChatDedupOutcome(null, state.copy(baselineAt = latest.at), shouldCancel = false)

        val seenAt = maxOf(state.notifiedAt[latest.channelKey] ?: 0L, baselineAt)
        if (latest.at <= seenAt) {
            val posted = state.posted
            val postedGone = posted != null && (
                posted.at > latest.at ||
                    (posted.at == latest.at && posted.channelKey != latest.channelKey)
                )
            return if (postedGone) {
                ChatDedupOutcome(null, state.copy(posted = null), shouldCancel = true)
            } else {
                ChatDedupOutcome(null, state, shouldCancel = false)
            }
        }

        val merged = LinkedHashMap(state.notifiedAt)
        merged[latest.channelKey] = latest.at
        val bounded = boundChannels(merged)

        val body = clip(latest.text.orEmpty())
            .ifEmpty { clip(latest.channelLabel.orEmpty()) }
            .ifEmpty { "新しい返信が届きました" }
        return ChatDedupOutcome(
            alert = ChatAlert(
                channelKey = latest.channelKey,
                // Keep the raw sender name for the deep link; only tidy whitespace for the title.
                target = OpenTarget.chat(latest.agent, latest.channelKey),
                at = latest.at,
                title = "${clip(latest.agent)} から返信",
                body = body,
            ),
            state = state.copy(notifiedAt = bounded),
            shouldCancel = false,
        )
    }

    /** At most [MAX_TRACKED_CHANNELS] entries, keeping the channels with the newest times. */
    internal fun boundChannels(times: Map<String, Long>): Map<String, Long> =
        if (times.size <= MAX_TRACKED_CHANNELS) {
            times
        } else {
            times.entries.sortedByDescending { it.value }
                .take(MAX_TRACKED_CHANNELS)
                .associate { it.key to it.value }
        }

    /** Single-line display text, at most 80 code points (matching server-side `clipNotifyText`). */
    internal fun clip(raw: String): String {
        val clean = buildString {
            var pendingSpace = false
            for (ch in raw) {
                if (ch.isWhitespace() || ch.isISOControl()) {
                    pendingSpace = isNotEmpty()
                } else {
                    if (pendingSpace) append(' ')
                    pendingSpace = false
                    append(ch)
                }
            }
        }
        if (clean.codePointCount(0, clean.length) <= TEXT_MAX_CODE_POINTS) return clean
        val end = clean.offsetByCodePoints(0, TEXT_MAX_CODE_POINTS - 1)
        return clean.substring(0, end).trimEnd() + "…"
    }
}
