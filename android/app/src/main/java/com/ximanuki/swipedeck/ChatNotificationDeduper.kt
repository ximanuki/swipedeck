package com.ximanuki.swipedeck

data class ChatDedupState(
    /** Newest reply timestamp already handled, per channel key. */
    val notifiedAt: Map<String, Long> = emptyMap(),
    /** Currently posted per-channel notifications (`channelKey -> at`). */
    val posted: Map<String, Long> = emptyMap(),
    /**
     * Replies at or before this time were already waiting at the first check (or server switch)
     * and are never announced. Null until that first check has happened.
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
    /** Every channel with a new reply since the previous check. */
    val alerts: List<ChatAlert>,
    /** Updated dedup state (`posted` has cancelled keys removed; caller records newly posted alerts). */
    val state: ChatDedupState,
    /** Individual posted channel keys that were read/muted and should be cancelled. */
    val cancelChannelKeys: Set<String> = emptySet(),
    /** True when totalUnread == 0 and all posted chat notifications should be cancelled. */
    val cancelAll: Boolean = false,
)

/**
 * Pure deduplication for agent-reply notifications, keyed per channel and reply timestamp.
 *
 * - Evaluates every channel in [SummaryChat.channels] so multiple bots/channels replying between
 *   checks are all announced without hiding or overwriting one another.
 * - Falls back to [SummaryChat.latest] on older servers that do not send `channels`.
 * - Cancels only channels that disappeared from a complete unread list (never prematurely cancels
 *   channels omitted from a truncated list when `complete == false`).
 * - The very first check (install, upgrade, or server switch) only records a baseline covering
 *   every channel in the snapshot so old unread replies never burst.
 */
object ChatNotificationDeduper {

    const val MAX_TRACKED_CHANNELS = NotificationPrefsStore.MAX_NOTIFIED_IDS
    private const val TEXT_MAX_CODE_POINTS = 80

    fun evaluate(chat: SummaryChat?, state: ChatDedupState): ChatDedupOutcome {
        if (chat == null) return ChatDedupOutcome(emptyList(), state)

        if (chat.totalUnread <= 0) {
            return ChatDedupOutcome(
                alerts = emptyList(),
                state = state.copy(posted = emptyMap(), baselineAt = state.baselineAt ?: 0L),
                cancelChannelKeys = state.posted.keys,
                cancelAll = true,
            )
        }

        val rawItems = chat.channels ?: listOfNotNull(chat.latest)
        val validItems = LinkedHashMap<String, SummaryChatReply>()
        for (item in rawItems) {
            if (!OpenTarget.isChannelKey(item.channelKey)) continue
            val existing = validItems[item.channelKey]
            if (existing == null || item.at > existing.at) validItems[item.channelKey] = item
        }
        if (validItems.isEmpty()) return ChatDedupOutcome(emptyList(), state)

        // First check (fresh install, update, or server switch): baseline covers all unread channels.
        val baselineAt = state.baselineAt
            ?: return ChatDedupOutcome(
                alerts = emptyList(),
                state = state.copy(baselineAt = validItems.values.maxOf { it.at }),
            )

        val mergedNotified = LinkedHashMap(state.notifiedAt)
        val alerts = ArrayList<ChatAlert>()
        for (item in validItems.values) {
            val seenAt = maxOf(state.notifiedAt[item.channelKey] ?: 0L, baselineAt)
            if (item.at <= seenAt) continue
            mergedNotified[item.channelKey] = item.at
            val body = clip(item.text.orEmpty())
                .ifEmpty { clip(item.channelLabel.orEmpty()) }
                .ifEmpty { "新しい返信が届きました" }
            alerts += ChatAlert(
                channelKey = item.channelKey,
                // Keep raw sender name for deep-link matching; only tidy whitespace for the title.
                target = OpenTarget.chat(item.agent, item.channelKey),
                at = item.at,
                title = "${clip(item.agent)} から返信",
                body = body,
            )
        }

        val cancelKeys = LinkedHashSet<String>()
        val remainingPosted = LinkedHashMap(state.posted)
        if (chat.channels != null) {
            for ((channelKey, postedAt) in state.posted) {
                val current = validItems[channelKey]
                val gone = if (chat.complete) current == null || current.at < postedAt else current != null && current.at < postedAt
                if (gone) {
                    cancelKeys += channelKey
                    remainingPosted.remove(channelKey)
                }
            }
        } else {
            // Older server sending only `latest`: cancel a posted channel once latest moves past it.
            val latest = validItems.values.first()
            for ((channelKey, postedAt) in state.posted) {
                if (postedAt > latest.at || (postedAt == latest.at && channelKey != latest.channelKey)) {
                    cancelKeys += channelKey
                    remainingPosted.remove(channelKey)
                }
            }
        }

        val boundedNotified = if (alerts.isNotEmpty()) boundChannels(mergedNotified) else state.notifiedAt
        return ChatDedupOutcome(
            alerts = alerts,
            state = state.copy(notifiedAt = boundedNotified, posted = remainingPosted),
            cancelChannelKeys = cancelKeys,
            cancelAll = false,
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
