package com.ximanuki.swipedeck

/** The chat notification currently shown in the shade. */
data class ChatPosted(val channelKey: String, val at: Long)

data class ChatDedupState(
    /** Newest reply timestamp already handled, per channel key. */
    val notifiedAt: Map<String, Long> = emptyMap(),
    val posted: ChatPosted? = null,
)

data class ChatAlert(
    val target: OpenTarget.Chat,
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
 * Pure deduplication for agent-reply notifications (#411), keyed by channel and reply time.
 *
 * - The same `latest.at` of a channel is announced once; a newer one is announced again.
 * - `totalUnread == 0`, or the newest unread reply becoming older than the one on screen (that
 *   channel was read elsewhere), cancels the shown notification.
 * - A server without the `chat` block changes nothing.
 */
object ChatNotificationDeduper {

    const val MAX_TRACKED_CHANNELS = NotificationPrefsStore.MAX_NOTIFIED_IDS
    private const val TEXT_MAX_CODE_POINTS = 80

    fun evaluate(chat: SummaryChat?, state: ChatDedupState): ChatDedupOutcome {
        if (chat == null) return ChatDedupOutcome(null, state, shouldCancel = false)

        if (chat.totalUnread <= 0) {
            return ChatDedupOutcome(null, state.copy(posted = null), shouldCancel = true)
        }

        val latest = chat.latest ?: return ChatDedupOutcome(null, state, shouldCancel = false)
        val target = OpenTarget.chat(clip(latest.agent), latest.channelKey)
            ?: return ChatDedupOutcome(null, state, shouldCancel = false)

        val seenAt = state.notifiedAt[latest.channelKey] ?: 0L
        if (latest.at <= seenAt) {
            val posted = state.posted
            val postedWasRead = posted != null && posted.at > latest.at
            return if (postedWasRead) {
                ChatDedupOutcome(null, state.copy(posted = null), shouldCancel = true)
            } else {
                ChatDedupOutcome(null, state, shouldCancel = false)
            }
        }

        val merged = LinkedHashMap(state.notifiedAt)
        merged[latest.channelKey] = latest.at
        val bounded = if (merged.size <= MAX_TRACKED_CHANNELS) {
            merged
        } else {
            merged.entries.sortedByDescending { it.value }
                .take(MAX_TRACKED_CHANNELS)
                .associate { it.key to it.value }
        }

        val body = clip(latest.text.orEmpty())
            .ifEmpty { clip(latest.channelLabel.orEmpty()) }
            .ifEmpty { "新しい返信が届きました" }
        return ChatDedupOutcome(
            alert = ChatAlert(
                target = target,
                at = latest.at,
                title = "${target.agent} から返信",
                body = body,
            ),
            state = state.copy(notifiedAt = bounded),
            shouldCancel = false,
        )
    }

    /** Single-line display text, at most 80 code points (the server clips the same way). */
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
