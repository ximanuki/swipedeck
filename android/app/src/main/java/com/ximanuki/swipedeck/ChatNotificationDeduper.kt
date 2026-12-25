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
    /** Synthetic channel key for the aggregate overflow notification (never matches a 32-hex channel key). */
    const val OVERFLOW_CHANNEL_KEY = "__overflow__"
    /** Synthetic key holding the highest pre-rollback future watermark until the clock catches up. */
    const val ROLLBACK_CAP_KEY = "__rollback_cap__"
    private const val TEXT_MAX_CODE_POINTS = 80

    fun evaluate(chat: SummaryChat?, state: ChatDedupState, serverTime: Long = 0L): ChatDedupOutcome {
        if (chat == null) return ChatDedupOutcome(emptyList(), state)

        if (chat.totalUnread <= 0) {
            val prevBaseline = state.baselineAt
            val nextBaseline = prevBaseline?.let { prev ->
                if (serverTime > 0L) minOf(prev, serverTime) else prev
            } ?: serverTime.coerceAtLeast(0L)
            val nextNotified = if (serverTime > 0L && prevBaseline != null) {
                val prevOv = state.notifiedAt[OVERFLOW_CHANNEL_KEY] ?: 0L
                if (prevBaseline > serverTime || prevOv > serverTime) {
                    LinkedHashMap(state.notifiedAt).apply {
                        val cap = maxOf(
                            this[ROLLBACK_CAP_KEY] ?: 0L,
                            if (prevBaseline > serverTime) prevBaseline else 0L,
                            if (prevOv > serverTime) prevOv else 0L,
                        )
                        if (cap > 0L) this[ROLLBACK_CAP_KEY] = cap
                        if (prevOv > serverTime) remove(OVERFLOW_CHANNEL_KEY)
                    }
                } else {
                    state.notifiedAt
                }
            } else {
                state.notifiedAt
            }
            return ChatDedupOutcome(
                alerts = emptyList(),
                state = state.copy(notifiedAt = nextNotified, posted = emptyMap(), baselineAt = nextBaseline),
                cancelChannelKeys = state.posted.keys + OVERFLOW_CHANNEL_KEY,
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

        val overflowCount = if (chat.channels != null && !chat.complete) {
            ((chat.totalChannels ?: chat.totalUnread) - validItems.size).coerceAtLeast(0)
        } else {
            0
        }
        val overflowAt = if (overflowCount > 0) {
            chat.overflowLatestAt ?: validItems.values.minOfOrNull { it.at } ?: 0L
        } else {
            0L
        }

        // First check (fresh install, update, re-enable, or server switch): baseline covers every unread channel
        // and any already-overflowed channels without bursting. Future-dated overflow (> baseline) goes into
        // ROLLBACK_CAP_KEY so it auto-expires once the clock catches up; normal overflow goes into OVERFLOW_CHANNEL_KEY.
        val storedBaseline = state.baselineAt
        if (storedBaseline == null) {
            val rawMax = maxOf(validItems.values.maxOf { it.at }, overflowAt)
            val baseline = if (serverTime > 0L) minOf(rawMax, serverTime) else rawMax
            val initialNotified = LinkedHashMap(state.notifiedAt)
            for (item in validItems.values) {
                if (item.at > baseline) {
                    initialNotified[item.channelKey] = maxOf(initialNotified[item.channelKey] ?: 0L, item.at)
                }
            }
            if (overflowCount > 0 && overflowAt > 0L) {
                if (serverTime > 0L && overflowAt > baseline) {
                    initialNotified[ROLLBACK_CAP_KEY] = maxOf(initialNotified[ROLLBACK_CAP_KEY] ?: 0L, overflowAt)
                } else {
                    initialNotified[OVERFLOW_CHANNEL_KEY] = maxOf(initialNotified[OVERFLOW_CHANNEL_KEY] ?: 0L, overflowAt)
                }
            }
            val bounded = boundChannels(initialNotified, validItems.keys + OVERFLOW_CHANNEL_KEY + ROLLBACK_CAP_KEY)
            return ChatDedupOutcome(
                alerts = emptyList(),
                state = state.copy(notifiedAt = bounded, baselineAt = baseline),
            )
        }

        val mergedNotified = LinkedHashMap(state.notifiedAt)
        val oldOverflowAt = state.notifiedAt[OVERFLOW_CHANNEL_KEY] ?: 0L

        // Clock rollback recovery: move future baseline/overflow watermarks into ROLLBACK_CAP_KEY,
        // clear future OVERFLOW_CHANNEL_KEY so normal overflow tracks post-rollback traffic cleanly,
        // and record visible future items individually so they never burst as "new".
        val effectiveBaseline = if (serverTime > 0L && (storedBaseline > serverTime || oldOverflowAt > serverTime)) {
            val prevRollbackCap = mergedNotified[ROLLBACK_CAP_KEY] ?: 0L
            val newRollbackCap = maxOf(
                prevRollbackCap,
                if (storedBaseline > serverTime) storedBaseline else 0L,
                if (oldOverflowAt > serverTime) oldOverflowAt else 0L,
            )
            if (newRollbackCap > 0L) {
                mergedNotified[ROLLBACK_CAP_KEY] = newRollbackCap
            }
            if (oldOverflowAt > serverTime) {
                mergedNotified.remove(OVERFLOW_CHANNEL_KEY)
            }
            for (item in validItems.values) {
                if (item.at > serverTime && item.at <= newRollbackCap) {
                    mergedNotified[item.channelKey] = maxOf(mergedNotified[item.channelKey] ?: 0L, item.at)
                }
            }
            minOf(storedBaseline, serverTime)
        } else {
            storedBaseline
        }

        // Highest already-notified individual timestamp prior to this poll (excluding future pre-rollback stamps).
        val prevNotifiedMax = state.notifiedAt.entries
            .filter {
                it.key != OVERFLOW_CHANNEL_KEY &&
                    it.key != ROLLBACK_CAP_KEY &&
                    (serverTime <= 0L || it.value <= serverTime)
            }
            .maxOfOrNull { it.value } ?: 0L
        val prevOverflowNotifiedAt = mergedNotified[OVERFLOW_CHANNEL_KEY] ?: 0L
        val activeRollbackCap = mergedNotified[ROLLBACK_CAP_KEY] ?: 0L

        val alerts = ArrayList<ChatAlert>()
        for (item in validItems.values) {
            val seenAt = maxOf(mergedNotified[item.channelKey] ?: 0L, effectiveBaseline)
            if (item.at <= seenAt) continue
            if (
                isCoveredByOverflow(item.at, prevOverflowNotifiedAt, serverTime) ||
                isSuppressedByRollbackCap(item.at, activeRollbackCap, serverTime)
            ) {
                // Record suppressed items individually so later overflow/rollback changes can never re-alert them.
                mergedNotified[item.channelKey] = maxOf(mergedNotified[item.channelKey] ?: 0L, item.at)
                continue
            }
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

        if (
            overflowCount > 0 &&
            overflowAt > 0L &&
            overflowAt > maxOf(effectiveBaseline, prevNotifiedMax) &&
            !isCoveredByOverflow(overflowAt, prevOverflowNotifiedAt, serverTime) &&
            !isSuppressedByRollbackCap(overflowAt, activeRollbackCap, serverTime)
        ) {
            mergedNotified[OVERFLOW_CHANNEL_KEY] = overflowAt
            alerts += ChatAlert(
                channelKey = OVERFLOW_CHANNEL_KEY,
                target = null,
                at = overflowAt,
                title = "ほか $overflowCount 件の返信",
                body = "SWIPEDECK で確認してください",
            )
        }

        val cancelKeys = LinkedHashSet<String>()
        val remainingPosted = LinkedHashMap(state.posted)
        if (OVERFLOW_CHANNEL_KEY in state.posted && overflowCount <= 0) {
            cancelKeys += OVERFLOW_CHANNEL_KEY
            remainingPosted.remove(OVERFLOW_CHANNEL_KEY)
        }
        if (chat.channels != null) {
            for ((channelKey, postedAt) in state.posted) {
                if (channelKey == OVERFLOW_CHANNEL_KEY) continue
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
                if (channelKey == OVERFLOW_CHANNEL_KEY) continue
                if (postedAt > latest.at || (postedAt == latest.at && channelKey != latest.channelKey)) {
                    cancelKeys += channelKey
                    remainingPosted.remove(channelKey)
                }
            }
        }

        val protectedKeys = validItems.keys + remainingPosted.keys + OVERFLOW_CHANNEL_KEY + ROLLBACK_CAP_KEY
        val boundedNotified = if (mergedNotified != state.notifiedAt || mergedNotified.size > MAX_TRACKED_CHANNELS) {
            boundChannels(mergedNotified, protectedKeys)
        } else {
            state.notifiedAt
        }
        return ChatDedupOutcome(
            alerts = alerts,
            state = state.copy(
                notifiedAt = boundedNotified,
                posted = remainingPosted,
                baselineAt = effectiveBaseline,
            ),
            cancelChannelKeys = cancelKeys,
            cancelAll = false,
        )
    }

    /** Returns true when [itemAt] is already covered by a previously recorded aggregate overflow watermark. */
    private fun isCoveredByOverflow(itemAt: Long, overflowNotifiedAt: Long, serverTime: Long): Boolean {
        if (overflowNotifiedAt <= 0L) return false
        return if (serverTime <= 0L || overflowNotifiedAt <= serverTime) {
            itemAt <= overflowNotifiedAt
        } else {
            itemAt > serverTime && itemAt <= overflowNotifiedAt
        }
    }

    /**
     * Suppresses pre-rollback future replies (`serverTime < itemAt <= rollbackCap`) while the server
     * clock has not yet caught up. Auto-expires once `serverTime >= rollbackCap` so replies arriving
     * just before the clock catches up are never swallowed.
     */
    private fun isSuppressedByRollbackCap(itemAt: Long, rollbackCap: Long, serverTime: Long): Boolean {
        return rollbackCap > 0L &&
            serverTime > 0L &&
            rollbackCap > serverTime &&
            itemAt > serverTime &&
            itemAt <= rollbackCap
    }

    /**
     * At most [MAX_TRACKED_CHANNELS] entries (unless [protectedKeys] itself exceeds the cap).
     * Active/protected keys are always retained first so currently unread or posted channels are
     * never evicted and re-announced on the next poll.
     */
    internal fun boundChannels(
        times: Map<String, Long>,
        protectedKeys: Set<String> = emptySet(),
    ): Map<String, Long> {
        if (times.size <= MAX_TRACKED_CHANNELS) return times
        val active = LinkedHashMap<String, Long>()
        val inactive = ArrayList<Map.Entry<String, Long>>()
        for (entry in times.entries) {
            if (entry.key in protectedKeys) active[entry.key] = entry.value
            else inactive += entry
        }
        val remaining = (MAX_TRACKED_CHANNELS - active.size).coerceAtLeast(0)
        val keptInactive = inactive.sortedByDescending { it.value }.take(remaining)
        val out = LinkedHashMap<String, Long>(active.size + keptInactive.size)
        out.putAll(active)
        for (entry in keptInactive) out[entry.key] = entry.value
        return out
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
